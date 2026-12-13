import {
  prepareManagedSurfaceIR,
  managedEntryFailure as fail,
  type ManagedSurfaceEntryRequest,
  type ManagedSurfaceEntryFailure,
} from "./managed-jit-entry.ts";
import { selectManagedIdentityBindings } from "./managed-directory-reader.ts";
import {
  emitModule as emitX64,
  type X64Module,
} from "@tint/codegen/x86_64/scalar";
import { linuxX86_64Target } from "@tint/platform/target";
import type { PreparedManagedSurfaceEntry } from "./managed-jit-entry.ts";
export interface PreparedX64ManagedSurfaceEntry {
  readonly native: X64Module;
  readonly entryOffset: number;
  readonly counts: PreparedManagedSurfaceEntry["counts"];
}

export function prepareX64ManagedSurfaceEntry(
  request: ManagedSurfaceEntryRequest,
):
  | { readonly ok: true; readonly value: PreparedX64ManagedSurfaceEntry }
  | ManagedSurfaceEntryFailure {
  const prepared = prepareManagedSurfaceIR(request);
  if (!prepared.ok) return prepared;
  const ir = prepared.value;
  const interruptible = new Set<string>();
  for (const fn of ir.module.functions) {
    if (fn !== undefined && !fn.import) {
      interruptible.add(fn.name);
      if (fn.name.endsWith("$direct$ref"))
        interruptible.add(fn.name.slice(0, -11));
      else if (fn.name.endsWith("$direct"))
        interruptible.add(fn.name.slice(0, -7));
    }
  }
  const service = request.initialization === "factory";
  const emitted = emitX64(
    ir.module,
    linuxX86_64Target.hostABI,
    request.generationalBarriers ?? false,
    request.linearAllocation ?? false,
    false,
    [],
    false,
    service,
    {
      mode: service ? "service" : "live",
      bindings: ir.abi,
      functions: [ir.entry],
      records: [],
      inlineBytes: true,
    },
    false,
    interruptible,
  );
  if (!emitted.ok) return fail("emit", emitted.error.message);
  const native = emitted.value;
  if (native.imports.length !== 0)
    return fail("profile", "managed entry has unresolved native imports");
  const selection = selectManagedIdentityBindings(
    request.read,
    native.managedImports,
  );
  if (!selection.ok) return fail("select", selection.error);
  const entry = native.functions[ir.entry];
  if (entry === undefined || entry.import === true)
    return fail("emit", "managed native entry is missing");
  return {
    ok: true,
    value: { native, entryOffset: entry.offset, counts: ir.counts },
  };
}
