export type NativeSpawnResult =
  | { readonly ok: true; readonly status: number }
  | { readonly ok: false; readonly error: string };

/** Portable stub; native compiler targets remap `@tint/platform/spawn` to
 * `packages/platform/src/native-spawn.ts`. */
export function runNativeProcess(
  _command: string,
  _args: readonly string[],
): NativeSpawnResult {
  return { ok: false, error: "native process spawn unavailable on this host" };
}
