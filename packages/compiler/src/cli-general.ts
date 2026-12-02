import type { GeneralLowering } from "./native/boundary.ts";

/** Portable configuration passed from `@tint/compiler` to an optional
 * general-semantics lowering provider (such as `@tint/js-engine`). Keeping
 * this contract in `@tint/compiler` preserves the acyclic package graph. */
export interface CliGeneralOptions {
  readonly functionFallback?: boolean | undefined;
  readonly nativeScriptCalls?: boolean | undefined;
  readonly htmlDDAObjects?: boolean | undefined;
  readonly nodeEventLoop?: boolean | undefined;
  readonly nodeCrypto?: boolean | undefined;
  readonly nodeVm?: { readonly service: string } | undefined;
  readonly nodeWorkers?:
    | {
        readonly managedBytes: number;
        readonly stackBytes: number;
        readonly nodeHosted: boolean;
      }
    | undefined;
  readonly timeZonePath?: string | undefined;
}

export type CliGeneralLoweringFactory = (
  targetOS: "darwin" | "linux",
  targetArch: "aarch64" | "x86_64",
  options: CliGeneralOptions,
) => GeneralLowering;
