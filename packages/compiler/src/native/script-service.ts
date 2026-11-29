// Managed Script embeddings need the issued surface and live-entry contracts,
// independently of the executable image builder.
export {
  readManagedSurfaceDirectory,
  linkManagedSurfaceModule,
  linkX64ManagedSurfaceModule,
  type ManagedSurfaceDirectoryRead,
} from "./managed-directory-reader.ts";
export { createManagedTypeContractCache } from "./managed-contracts.ts";
export { createManagedCollectionPlanCache } from "./managed-jit-program.ts";
export { declareManagedJitRuntime } from "./managed-jit-runtime.ts";
export { type ManagedSurfaceLayoutRuntime } from "./managed-directory.ts";
export type { ManagedSurfaceEntryRequest } from "./managed-jit-entry.ts";
export type {
  ManagedPointerResolution,
  ManagedIdentityReader,
} from "./managed-imports.ts";
export { createInterfaceResolutionCache } from "@tint/typescript/checker";

export type { ManagedSurfaceExport } from "./managed-directory-data.ts";
export type { RuntimeSource } from "./runtime-contracts.ts";
