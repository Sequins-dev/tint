import type { Module } from "@tint/typescript/syntax";
import type { TargetDataLayout } from "@tint/ts-native/closure/layout";
import type {
  ManagedABIRequest,
  NativeModule,
} from "@tint/codegen/aarch64/scalar";
import type { ModuleIR } from "@tint/ir/scalar";
import type { ManagedSurfaceLayoutRuntime } from "./managed-directory.ts";
import type { ManagedTypeContractCache } from "./managed-contracts.ts";
import type { ManagedCollectionPlanCache } from "./managed-jit-program.ts";
import type { InterfaceResolutionCache } from "@tint/typescript/checker";
import { type ManagedSurfaceDirectoryRead } from "./managed-directory-reader.ts";
import { normalizeManagedSurfaceApplications } from "./managed-applications.ts";
import { adaptManagedSurfaceEntry } from "./managed-entry.ts";
import {
  prepareManagedJitProgram,
  verifyManagedJitFrame,
  lowerManagedJitProgram,
} from "./managed-jit-program.ts";
import { bindManagedJitRecords } from "./managed-jit-records.ts";
import { bindManagedJitSignatures } from "./managed-jit-signatures.ts";
import { managedDirectCallDeclarations } from "./managed-closure-uses.ts";
import {
  managedRuntimeKeysForOptions,
  describeManagedRuntimeUses,
  bindManagedRuntimeImports,
} from "./managed-runtime-selection.ts";
export interface ManagedSurfaceEntryRequest {
  /** Owned by one immutable image surface/compiler, never shared across domains. */
  readonly typeContracts?: ManagedTypeContractCache;
  /** Owned by the same compiler; seeds collection-helper preparation. */
  readonly collectionPlans?: ManagedCollectionPlanCache;
  /** Declared-type resolution shared by entries of one compiler. */
  readonly interfaceCache?: InterfaceResolutionCache | undefined;
  readonly linearAllocation?: boolean;
  readonly generationalBarriers?: boolean;
  /** Service-unit factories initialize private module state on invocation. */
  readonly initialization?: "factory";
  readonly module: Module;
  readonly entry: string;
  readonly specifiers: ReadonlySet<string>;
  readonly instantiations: ReadonlyMap<string, readonly string[]>;
  readonly read: ManagedSurfaceDirectoryRead;
  readonly runtime: ManagedSurfaceLayoutRuntime;
  readonly target?: TargetDataLayout;
}
export interface PreparedManagedSurfaceEntry {
  readonly native: NativeModule;
  readonly entryOffset: number;
  readonly counts: {
    readonly signatures: number;
    readonly memberOnly: number;
    readonly records: number;
    readonly functions: number;
  };
}
export type ManagedSurfaceEntryFailure = {
  readonly ok: false;
  readonly error: {
    readonly stage: "profile" | "prepare" | "lower" | "emit" | "select";
    readonly message: string;
  };
};
export type ManagedSurfaceEntryPreparation =
  | { readonly ok: true; readonly value: PreparedManagedSurfaceEntry }
  | ManagedSurfaceEntryFailure;
interface ManagedSurfaceIR {
  readonly module: ModuleIR;
  readonly entry: number;
  readonly abi: ManagedABIRequest;
  readonly counts: PreparedManagedSurfaceEntry["counts"];
}

export function managedEntryFailure(
  stage: ManagedSurfaceEntryFailure["error"]["stage"],
  message: string,
): ManagedSurfaceEntryFailure {
  return { ok: false, error: { stage, message } };
}

export function prepareManagedSurfaceIR(
  request: ManagedSurfaceEntryRequest,
):
  | { readonly ok: true; readonly value: ManagedSurfaceIR }
  | ManagedSurfaceEntryFailure {
  const read = request.read,
    frame = read.directory.frame,
    surface = read.contracts.surface;
  if (frame === undefined)
    return managedEntryFailure("profile", "surface has no entry frame");
  const normalized = normalizeManagedSurfaceApplications(
    request.module,
    request.specifiers,
    request.instantiations,
    surface,
  );
  if (!normalized.ok) return managedEntryFailure("profile", normalized.error);
  const specifiers: string[] = [];
  for (const specifier of request.specifiers) specifiers.push(specifier);
  const adapted = adaptManagedSurfaceEntry(
    normalized.value.module,
    request.entry,
    specifiers,
    surface,
    { frame },
    request.initialization ?? "none",
  );
  if (!adapted.ok) return managedEntryFailure("profile", adapted.error);
  const view = adapted.value.view;
  if (view === undefined)
    return managedEntryFailure("profile", "managed entry view is missing");
  const aliases: string[] = [];
  for (const declaration of surface.declarations) {
    if (
      declaration === undefined ||
      (declaration.kind !== "type-alias" && declaration.kind !== "interface")
    )
      return managedEntryFailure(
        "profile",
        "surface requires type declarations",
      );
    aliases.push(declaration.name);
  }
  const prepared = prepareManagedJitProgram(
    adapted.value.module,
    adapted.value.entry,
    view,
    aliases,
    request.runtime,
    request.typeContracts,
    request.collectionPlans,
    request.interfaceCache,
  );
  if (!prepared.ok) return managedEntryFailure("prepare", prepared.error);
  const frameExport = surface.types.find(
      (type) => type !== undefined && type.name === frame,
    ),
    table = surface.table;
  const frameType = frameExport?.type;
  if (
    frameType === undefined ||
    frameType.kind !== "named" ||
    table.kind !== "named"
  )
    return managedEntryFailure(
      "profile",
      "surface frame or table alias is missing",
    );
  const frameAlias = frameType.name;
  const agreement = verifyManagedJitFrame(prepared.value, frameAlias);
  if (!agreement.ok) return managedEntryFailure("profile", agreement.error);
  const direct = managedDirectCallDeclarations(
    prepared.value.checked,
    prepared.value.entry,
  );
  if (!direct.ok) return managedEntryFailure("profile", direct.error);
  const lowered = lowerManagedJitProgram(
    prepared.value,
    request.target ?? request.runtime.target,
  );
  if (!lowered.ok) return managedEntryFailure("lower", lowered.error);
  const records = bindManagedJitRecords(
    prepared.value,
    lowered.value,
    read.directory,
    [table.name, frameAlias],
  );
  if (!records.ok) return managedEntryFailure("profile", records.error);
  let jitModule = lowered.value.module;
  const variantUpdates = records.variantUpdates;
  if (
    variantUpdates !== undefined &&
    variantUpdates.length > 0 &&
    jitModule.records !== undefined
  ) {
    const updatedRecords = jitModule.records.slice();
    for (const update of variantUpdates) {
      if (update === undefined) continue;
      const existing = updatedRecords[update.record];
      if (existing === undefined) continue;
      updatedRecords[update.record] = {
        byteLength: existing.byteLength,
        fields: existing.fields,
        variants: update.variants,
      };
    }
    jitModule = { ...jitModule, records: updatedRecords };
  }
  const keys = managedRuntimeKeysForOptions(
    read.directory,
    prepared.value.checked,
    prepared.value.aliasTypes,
    prepared.value.options,
    prepared.value.typeContracts,
  );
  if (!keys.ok) return managedEntryFailure("profile", keys.error);
  const uses = describeManagedRuntimeUses(prepared.value.options, keys.value);
  if (!uses.ok) return managedEntryFailure("profile", uses.error);
  const functions = bindManagedRuntimeImports(
    read.directory,
    jitModule,
    lowered.value.sources,
    uses.value,
  );
  if (!functions.ok) return managedEntryFailure("profile", functions.error);
  const signatures = bindManagedJitSignatures(
    prepared.value,
    lowered.value,
    read.directory,
    direct.value,
  );
  if (!signatures.ok) return managedEntryFailure("profile", signatures.error);
  let memberOnly = 0;
  for (const binding of signatures.value.signatures) {
    if (binding === undefined)
      return managedEntryFailure("profile", "missing signature binding");
    if (binding.witness === undefined) memberOnly++;
  }
  const brand = signatures.value.brand;
  return {
    ok: true,
    value: {
      module: jitModule,
      entry: lowered.value.entry,
      abi: {
        version: 1,
        ...(brand === undefined ? {} : { functionBrand: brand }),
        signatures: signatures.value.signatures,
        records: records.value,
        functions: functions.value,
      },
      counts: {
        signatures: signatures.value.signatures.length,
        memberOnly,
        records: records.value.length,
        functions: functions.value.length,
      },
    },
  };
}
