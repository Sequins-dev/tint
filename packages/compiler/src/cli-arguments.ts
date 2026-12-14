import { nativeManagedBytesLimit } from "@tint/abi/host";
import { nativeTargetNamed, type NativeTarget } from "@tint/platform/target";
import {
  defaultWorkerHeapMiB,
  maxWorkerHeapMiB,
  minWorkerHeapMiB,
} from "./parallel-policy.ts";

export const compilerUsage = `usage:
  tint <project-root> <output> [options]
  tint <entry.{ts,mts,js,mjs,cjs}> <output> [options]
  tint --entry <entry-file> <output> [options]
  tint --spec <spec.json> <output> [options]
  tint --batch <batch.json> [options]

Build a native executable from a TypeScript/JavaScript entrypoint, build spec, or Tint compiler project.

Target & execution options:
  --target <target>            Select darwin-aarch64, linux-aarch64, or linux-x86_64 (default: the compiler's own host).
  --runtime-root <dir>         Directory containing Tint's packages/ runtime sources (default: ".").
  --start <export>             Exported entry function to call (default: top-level ESM execution).
  --optimization <mode>        Optimization mode: basic, compact, or none.
  --require-typed              Refuse general JavaScript fallback and require typed compilation.
  --node-event-loop            Enable the Node.js event loop and Web/Node globals.
  --no-node-event-loop         Disable the Node.js event loop (fail if event-loop globals or builtins are used).
  --node-workers               Enable node:worker_threads support (implies --node-event-loop).
  --allow-jit                  Enable executable-memory host capabilities.
  --allow-debugger             Allow attaching a debugger to the produced executable.
  --managed-bytes <n>          Managed heap size in bytes (16-byte aligned, up to 64 GiB).
  --allocation-capacity <n>    Managed descriptor capacity (positive uint32).
  --root-capacity <n>          Root-stack capacity (positive uint32).
  --stack-bytes <n>            Native stack budget in bytes (positive uint32).

Diagnostics & parallel emission options:
  --debug-symbols              Emit DWARF debug symbols and heap introspection.
  --stack-traces               Emit symbolicated throw stack traces.
  --signposts                  Emit OS signposts / USDT probes.
  --jit-debug                  Emit GDB/LLDB JIT debug registration hooks.
  --force-far-reach            Force far-reach branch/address forms.
  --meta-output <path>         Write build metadata JSON to <path>.
  --js-lower <path>            Path to the native tint-js-lower helper binary for general JS lowering.
  --runtime-cache-dir <dir>    Directory for persistent binary runtime-unit cache entries.
  --compile-only               Write a compiled pre-link binary artifact instead of linking an executable.
  --cache-key <key>            Cache identity string recorded inside a --compile-only artifact.
  --pass-stats                 Print optimizer passes and write <output>.pass-stats.json on arm64 targets.
  --workers <n>                Enable opt-in prepared-fragment native worker emission (0 = serial, default: 0).
  --spill-dir <dir>            Directory for temporary packed IR and fragment spill files (default: output directory).
  --worker-heap-mb <n>         Cap each worker isolate's managed heap in MiB (default: 704).
  --memory-budget-mb <n>       Cap admitted worker lanes from measured coordinator residency plus worker and credit reserves.
  --worker-stats               Report parallel emission residency and admission checkpoints to stderr.
  --parallel-lower-pilot       Enable opt-in prepared-lowerFunction worker batches when --workers > 0 (default: off).`;

export type CompilerCliMode = "project" | "entry" | "spec" | "batch";

export interface CompilerArguments {
  readonly mode: CompilerCliMode;
  /** Project root (project mode), entry file path (entry mode), spec file path
   * (spec mode), or batch file path (batch mode). */
  readonly root: string;
  /** Output executable path (empty string in batch mode). */
  readonly output: string;
  readonly runtimeRoot: string | undefined;
  readonly start: string | undefined;
  readonly optimization: "none" | "basic" | "compact" | undefined;
  readonly requireTyped: boolean;
  readonly nodeEventLoop: boolean;
  readonly noNodeEventLoop: boolean;
  readonly nodeWorkers: boolean;
  readonly allowJit: boolean;
  readonly allowDebugger: boolean;
  readonly managedBytes: number | undefined;
  readonly allocationCapacity: number | undefined;
  readonly rootCapacity: number | undefined;
  readonly stackBytes: number | undefined;
  readonly debugSymbols: boolean;
  readonly stackTraces: boolean;
  readonly signposts: boolean;
  readonly jitDebugInterface: boolean;
  readonly forceFarReach: boolean;
  readonly metaOutput: string | undefined;
  readonly jsLower: string | undefined;
  readonly runtimeCacheDirectory: string | undefined;
  readonly compileOnly: boolean;
  readonly cacheKey: string | undefined;
  readonly passStatistics: boolean;
  readonly target: NativeTarget;
  readonly workers: number;
  readonly spillDirectory: string | undefined;
  readonly workerHeapMiB: number;
  readonly memoryBudgetMiB: number | undefined;
  readonly workerStatistics: boolean;
  readonly parallelLowering: boolean;
}

function parseNonNegativeInteger(text: string): number | undefined {
  if (text.length === 0) return undefined;
  let value = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 48 || code > 57) return undefined;
    value = value * 10 + (code - 48);
    if (!Number.isSafeInteger(value)) return undefined;
  }
  return value;
}

function parsePositiveUint32(text: string): number | undefined {
  const parsed = parseNonNegativeInteger(text);
  if (parsed === undefined || parsed <= 0 || parsed > 0xffffffff)
    return undefined;
  return parsed;
}

function parsePositiveManagedBytes(text: string): number | undefined {
  const parsed = parseNonNegativeInteger(text);
  if (parsed === undefined || parsed <= 0 || parsed > nativeManagedBytesLimit)
    return undefined;
  return parsed;
}

export function hasSourceFileExtension(path: string): boolean {
  return (
    path.endsWith(".ts") ||
    path.endsWith(".mts") ||
    path.endsWith(".js") ||
    path.endsWith(".mjs") ||
    path.endsWith(".cjs")
  );
}

/** Parse the compiler's arguments after the program name. `--target`
 * defaults to `hostTarget`, the target the compiler itself was built for, so
 * a native compiler reproduces itself on its own host. Each flag may appear
 * once; anything else is a usage error (undefined). */
export function parseCompilerArguments(
  args: readonly string[],
  hostTarget: NativeTarget,
): CompilerArguments | undefined {
  const first = args[0];
  if (first === undefined || first.length === 0) return undefined;

  let mode: CompilerCliMode;
  let root: string;
  let output: string;
  let index: number;

  if (first === "--spec") {
    const specPath = args[1];
    const outPath = args[2];
    if (
      specPath === undefined ||
      specPath.length === 0 ||
      outPath === undefined ||
      outPath.length === 0 ||
      outPath.startsWith("--")
    )
      return undefined;
    mode = "spec";
    root = specPath;
    output = outPath;
    index = 3;
  } else if (first === "--entry") {
    const entryPath = args[1];
    const outPath = args[2];
    if (
      entryPath === undefined ||
      entryPath.length === 0 ||
      outPath === undefined ||
      outPath.length === 0 ||
      outPath.startsWith("--")
    )
      return undefined;
    mode = "entry";
    root = entryPath;
    output = outPath;
    index = 3;
  } else if (first === "--batch") {
    const batchPath = args[1];
    if (
      batchPath === undefined ||
      batchPath.length === 0 ||
      batchPath.startsWith("--")
    )
      return undefined;
    mode = "batch";
    root = batchPath;
    output = "";
    index = 2;
  } else {
    if (first.startsWith("--")) return undefined;
    const second = args[1];
    if (second === undefined || second.length === 0 || second.startsWith("--"))
      return undefined;
    mode = hasSourceFileExtension(first) ? "entry" : "project";
    root = first;
    output = second;
    index = 2;
  }

  let runtimeRoot: string | undefined,
    start: string | undefined,
    optimization: "none" | "basic" | "compact" | undefined,
    requireTyped = false,
    nodeEventLoop = false,
    noNodeEventLoop = false,
    nodeWorkers = false,
    allowJit = false,
    allowDebugger = false,
    managedBytes: number | undefined,
    allocationCapacity: number | undefined,
    rootCapacity: number | undefined,
    stackBytes: number | undefined,
    debugSymbols = false,
    stackTraces = false,
    signposts = false,
    jitDebugInterface = false,
    forceFarReach = false,
    metaOutput: string | undefined,
    jsLower: string | undefined,
    runtimeCacheDirectory: string | undefined,
    compileOnly = false,
    cacheKey: string | undefined,
    passStatistics = false,
    workerStatistics = false,
    parallelLowering = false,
    target: NativeTarget | undefined,
    workers: number | undefined,
    spillDirectory: string | undefined,
    workerHeapMiB: number | undefined,
    memoryBudgetMiB: number | undefined;

  for (; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--debug-symbols" && !debugSymbols) debugSymbols = true;
    else if (flag === "--pass-stats" && !passStatistics) passStatistics = true;
    else if (flag === "--worker-stats" && !workerStatistics)
      workerStatistics = true;
    else if (flag === "--parallel-lower-pilot" && !parallelLowering)
      parallelLowering = true;
    else if (flag === "--require-typed" && !requireTyped) requireTyped = true;
    else if (flag === "--node-event-loop" && !nodeEventLoop && !noNodeEventLoop)
      nodeEventLoop = true;
    else if (
      flag === "--no-node-event-loop" &&
      !noNodeEventLoop &&
      !nodeEventLoop &&
      !nodeWorkers
    )
      noNodeEventLoop = true;
    else if (flag === "--node-workers" && !nodeWorkers && !noNodeEventLoop)
      nodeWorkers = true;
    else if (flag === "--allow-jit" && !allowJit) allowJit = true;
    else if (flag === "--allow-debugger" && !allowDebugger)
      allowDebugger = true;
    else if (flag === "--stack-traces" && !stackTraces) stackTraces = true;
    else if (flag === "--signposts" && !signposts) signposts = true;
    else if (flag === "--jit-debug" && !jitDebugInterface)
      jitDebugInterface = true;
    else if (flag === "--force-far-reach" && !forceFarReach)
      forceFarReach = true;
    else if (flag === "--runtime-root" && runtimeRoot === undefined) {
      index++;
      const dir = args[index];
      if (dir === undefined || dir.length === 0) return undefined;
      runtimeRoot = dir;
    } else if (flag === "--start" && start === undefined) {
      index++;
      const name = args[index];
      if (name === undefined || name.length === 0) return undefined;
      start = name;
    } else if (flag === "--optimization" && optimization === undefined) {
      index++;
      const name = args[index];
      if (name === "none") optimization = "none";
      else if (name === "basic") optimization = "basic";
      else if (name === "compact") optimization = "compact";
      else return undefined;
    } else if (flag === "--managed-bytes" && managedBytes === undefined) {
      index++;
      const text = args[index];
      if (text === undefined) return undefined;
      const parsed = parsePositiveManagedBytes(text);
      if (parsed === undefined || parsed % 16 !== 0) return undefined;
      managedBytes = parsed;
    } else if (
      flag === "--allocation-capacity" &&
      allocationCapacity === undefined
    ) {
      index++;
      const text = args[index];
      if (text === undefined) return undefined;
      const parsed = parsePositiveUint32(text);
      if (parsed === undefined) return undefined;
      allocationCapacity = parsed;
    } else if (flag === "--root-capacity" && rootCapacity === undefined) {
      index++;
      const text = args[index];
      if (text === undefined) return undefined;
      const parsed = parsePositiveUint32(text);
      if (parsed === undefined) return undefined;
      rootCapacity = parsed;
    } else if (flag === "--stack-bytes" && stackBytes === undefined) {
      index++;
      const text = args[index];
      if (text === undefined) return undefined;
      const parsed = parsePositiveUint32(text);
      if (parsed === undefined) return undefined;
      stackBytes = parsed;
    } else if (flag === "--meta-output" && metaOutput === undefined) {
      index++;
      const file = args[index];
      if (file === undefined || file.length === 0) return undefined;
      metaOutput = file;
    } else if (flag === "--js-lower" && jsLower === undefined) {
      index++;
      const file = args[index];
      if (file === undefined || file.length === 0) return undefined;
      jsLower = file;
    } else if (
      flag === "--runtime-cache-dir" &&
      runtimeCacheDirectory === undefined
    ) {
      index++;
      const dir = args[index];
      if (dir === undefined || dir.length === 0) return undefined;
      runtimeCacheDirectory = dir;
    } else if (flag === "--compile-only" && !compileOnly) {
      compileOnly = true;
    } else if (flag === "--cache-key" && cacheKey === undefined) {
      index++;
      const value = args[index];
      if (value === undefined || value.length === 0) return undefined;
      cacheKey = value;
    } else if (flag === "--target" && target === undefined) {
      index++;
      const name = args[index];
      if (name === undefined) return undefined;
      const named = nativeTargetNamed(name);
      if (named === undefined) return undefined;
      target = named;
    } else if (flag === "--workers" && workers === undefined) {
      index++;
      const text = args[index];
      if (text === undefined) return undefined;
      const parsed = parseNonNegativeInteger(text);
      if (parsed === undefined || parsed > 64) return undefined;
      workers = parsed;
    } else if (flag === "--spill-dir" && spillDirectory === undefined) {
      index++;
      const dir = args[index];
      if (dir === undefined || dir.length === 0) return undefined;
      spillDirectory = dir;
    } else if (flag === "--worker-heap-mb" && workerHeapMiB === undefined) {
      index++;
      const text = args[index];
      if (text === undefined) return undefined;
      const parsed = parseNonNegativeInteger(text);
      if (
        parsed === undefined ||
        parsed < minWorkerHeapMiB ||
        parsed > maxWorkerHeapMiB
      )
        return undefined;
      workerHeapMiB = parsed;
    } else if (flag === "--memory-budget-mb" && memoryBudgetMiB === undefined) {
      index++;
      const text = args[index];
      if (text === undefined) return undefined;
      const parsed = parseNonNegativeInteger(text);
      if (parsed === undefined || parsed < 128) return undefined;
      memoryBudgetMiB = parsed;
    } else return undefined;
  }

  return {
    mode,
    root,
    output,
    runtimeRoot,
    start,
    optimization,
    requireTyped,
    nodeEventLoop,
    noNodeEventLoop,
    nodeWorkers,
    allowJit,
    allowDebugger,
    managedBytes,
    allocationCapacity,
    rootCapacity,
    stackBytes,
    debugSymbols,
    stackTraces,
    signposts,
    jitDebugInterface,
    forceFarReach,
    metaOutput,
    jsLower,
    runtimeCacheDirectory,
    compileOnly,
    cacheKey,
    passStatistics,
    target: target ?? hostTarget,
    workers: workers ?? 0,
    spillDirectory,
    workerHeapMiB: workerHeapMiB ?? defaultWorkerHeapMiB,
    memoryBudgetMiB,
    workerStatistics,
    parallelLowering,
  };
}
