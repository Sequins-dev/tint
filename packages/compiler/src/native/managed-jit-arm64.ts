import {
  prepareManagedSurfaceIR,
  managedEntryFailure as fail,
  type ManagedSurfaceEntryRequest,
  type ManagedSurfaceEntryFailure,
} from "./managed-jit-entry.ts";
import { selectManagedIdentityBindings } from "./managed-directory-reader.ts";
import { emitModule } from "@tint/codegen/aarch64/scalar";
import type { ManagedSurfaceEntryPreparation } from "./managed-jit-entry.ts";
/** Compile against an image-issued surface. Resolve every semantic contract
 * before returning unresolved code; mapping, pointer reads and publication are
 * exclusively the owning engine's responsibility. */
export function prepareManagedSurfaceEntry(
  request: ManagedSurfaceEntryRequest,
): ManagedSurfaceEntryPreparation {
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
  const emitted = emitModule(ir.module, {
    compactManagedReferences: request.initialization !== "factory",
    linearAllocation: request.linearAllocation ?? false,
    generationalBarriers: request.generationalBarriers ?? false,
    closedRoots: [ir.entry],
    signatureRoots: request.initialization === "factory" ? [ir.entry] : [],
    managedABI: ir.abi,
    workerFunctions: interruptible,
  });
  if (!emitted.ok) return fail("emit", emitted.error.message);

  if (emitted.value.imports.length !== 0)
    return fail("profile", "managed entry has unresolved native imports");
  const selection = selectManagedIdentityBindings(
    request.read,
    emitted.value.managedImports,
  );
  if (!selection.ok) return fail("select", selection.error);
  const entry = emitted.value.functions.find(
    (fn) => fn !== undefined && fn.id === ir.entry,
  );
  if (entry === undefined || entry.import === true)
    return fail("emit", "managed native entry is missing");
  return {
    ok: true,
    value: {
      native: emitted.value,
      entryOffset: entry.offset,
      counts: ir.counts,
    },
  };
}
