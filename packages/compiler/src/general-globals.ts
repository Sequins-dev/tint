import { eventLoopCoreGlobals } from "@tint/native-runtime/event-loop-globals";
import { registeredNodeBuiltins } from "@tint/source/resolver";
import {
  bindJavaScriptModule,
  type BindingResult,
} from "@tint/typescript/binding";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  eraseTypeSyntax,
  literalPropertyName,
  visitModule,
  type Expression,
  type Module,
} from "@tint/typescript/syntax";

export { eventLoopCoreGlobals } from "@tint/native-runtime/event-loop-globals";

export const consoleGlobals: readonly string[] = ["console"];

export const performanceGlobals: readonly string[] = [
  "performance",
  "Performance",
  "PerformanceEntry",
  "PerformanceMark",
  "PerformanceMeasure",
  "PerformanceObserver",
  "PerformanceObserverEntryList",
  "PerformanceResourceTiming",
];

export const streamGlobals: readonly string[] = [
  "ReadableStream",
  "ReadableStreamDefaultReader",
  "ReadableStreamDefaultController",
  "ReadableByteStreamController",
  "ReadableStreamBYOBReader",
  "ReadableStreamBYOBRequest",
  "WritableStream",
  "WritableStreamDefaultWriter",
  "WritableStreamDefaultController",
  "TransformStream",
  "TransformStreamDefaultController",
  "ByteLengthQueuingStrategy",
  "CountQueuingStrategy",
  "TextEncoderStream",
  "TextDecoderStream",
  "CompressionStream",
  "DecompressionStream",
];

export const networkGlobals: readonly string[] = [
  "fetch",
  "Headers",
  "Request",
  "Response",
  "WebSocket",
  "EventSource",
  "Blob",
  "File",
  "FileReader",
  "FormData",
  "URLPattern",
  "Navigator",
  "navigator",
  "Storage",
  "localStorage",
  "sessionStorage",
  "CloseEvent",
];

export const channelGlobals: readonly string[] = [
  "MessageChannel",
  "MessagePort",
  "BroadcastChannel",
];

function collectUniqueNames(
  lists: readonly (readonly string[])[],
): readonly string[] {
  const result: string[] = [];
  for (let i = 0; i < lists.length; i++) {
    const list = lists[i];
    if (list === undefined) continue;
    for (let j = 0; j < list.length; j++) {
      const name = list[j];
      if (name !== undefined && !result.includes(name)) result.push(name);
    }
  }
  return result;
}

/** Every global that exists only when the Node event loop is linked: the core
 * timer/microtask globals installed by `event-loop-globals.ts` plus the
 * event-loop-only Web/performance/streams/network preludes. (`console` is
 * excluded because loop-free executables provide minimal `console`.) */
export const eventLoopGlobals: readonly string[] = collectUniqueNames([
  eventLoopCoreGlobals,
  performanceGlobals,
  streamGlobals,
  networkGlobals,
  channelGlobals,
]);

export const eventLoopNodeBuiltins: readonly string[] = [
  "node:timers",
  "node:timers/promises",
  "node:net",
  "node:http",
  "node:https",
  "node:http2",
  "node:tls",
  "node:dgram",
  "node:dns",
  "node:dns/promises",
  "node:child_process",
  "node:fs/promises",
  "node:stream",
  "node:stream/consumers",
  "node:stream/promises",
  "node:stream/web",
  "node:readline",
  "node:readline/promises",
  "node:crypto",
  "node:zlib",
  "node:worker_threads",
  "node:perf_hooks",
  "node:test",
];

export function eventLoopNodeBuiltinForDependency(
  specifier: string,
  target: string,
): string | undefined {
  const canonical = specifier.startsWith("node:")
    ? specifier
    : "node:" + specifier;
  if (eventLoopNodeBuiltins.includes(canonical)) return canonical;
  if (eventLoopNodeBuiltins.includes(target)) return target;
  for (let i = 0; i < registeredNodeBuiltins.length; i++) {
    const builtin = registeredNodeBuiltins[i];
    if (
      builtin !== undefined &&
      builtin.source === target &&
      eventLoopNodeBuiltins.includes(builtin.specifier)
    ) {
      return builtin.specifier;
    }
  }
  return undefined;
}

export interface ScopedGlobalScan {
  /** Unshadowed direct or static-property references to globals in `names`. */
  readonly explicitNames: readonly string[];
  /** True when the module performs dynamic global access (`eval`, `Function`,
   * dynamic `globalThis[x]`, escaping `globalThis`, or failed binding). */
  readonly dynamicGlobalAccess: boolean;
}

function bindForGlobalScan(source: SourceModule): {
  readonly module: Module;
  readonly bound: BindingResult;
} {
  const direct = bindJavaScriptModule(source.module);
  if (direct.ok) return { module: source.module, bound: direct };
  const erased = eraseTypeSyntax(source.module);
  return { module: erased, bound: bindJavaScriptModule(erased) };
}

/** Scan a module for unshadowed references to `names` (either bare identifiers
 * or static property accesses on `globalThis`) as well as conservative dynamic
 * global access (`eval`, `Function`, `globalThis[x]`, escaping `globalThis`). */
export function scanScopedGlobals(
  source: SourceModule,
  names: readonly string[],
): ScopedGlobalScan {
  if (source.id === "$cjs:global")
    return { explicitNames: [], dynamicGlobalAccess: false };
  const prepared = bindForGlobalScan(source);
  const bound = prepared.bound;
  if (!bound.ok) return { explicitNames: [], dynamicGlobalAccess: true };

  const explicitNames: string[] = [];
  let dynamicGlobalAccess = false;
  const realmReads = new Set<number>();

  for (let i = 0; i < bound.value.references.length; i++) {
    const reference = bound.value.references[i];
    if (reference === undefined) continue;
    const name = reference.global;
    if (name === undefined) continue;
    if (names.includes(name)) {
      if (!explicitNames.includes(name)) explicitNames.push(name);
    } else if (name === "eval" || name === "Function") {
      dynamicGlobalAccess = true;
    } else if (name === "globalThis") {
      realmReads.add(reference.node.start);
    }
  }

  if (realmReads.size > 0) {
    function property(
      object: Expression,
      key: string | undefined,
      lookup: boolean = true,
    ): void {
      while (object.kind === "group" || object.kind === "satisfies")
        object = object.expression;
      if (key === undefined || !realmReads.has(object.start)) return;
      if (lookup && key === "globalThis") return;
      realmReads.delete(object.start);
      if (names.includes(key)) {
        if (!explicitNames.includes(key)) explicitNames.push(key);
      } else if (lookup && (key === "eval" || key === "Function")) {
        dynamicGlobalAccess = true;
      }
    }
    visitModule(prepared.module, {
      expression: (original) => {
        if (original.kind === "member")
          property(original.object, original.property);
        else if (original.kind === "index")
          property(original.object, literalPropertyName(original.index));
        else if (original.kind === "binary" && original.operator === "in")
          property(original.right, literalPropertyName(original.left), false);
      },
    });
    // Runtime modules already own their realm registrations. A generic realm
    // operation there does not request another host library. Preserve
    // conservative selection for application code that passes the realm object
    // around or indexes it dynamically.
    if (
      realmReads.size !== 0 &&
      !source.id.startsWith("packages/native-runtime/src/")
    ) {
      dynamicGlobalAccess = true;
    }
  }

  return { explicitNames, dynamicGlobalAccess };
}

export function usesPreludeGlobals(
  source: SourceModule,
  names: readonly string[],
): boolean {
  if (source.id === "$cjs:global") return false;
  const prepared = bindForGlobalScan(source);
  const bound = prepared.bound;
  if (!bound.ok) return true;
  for (let i = 0; i < bound.value.references.length; i++) {
    const reference = bound.value.references[i];
    if (reference === undefined) continue;
    const name = reference.global;
    if (
      name !== undefined &&
      (names.includes(name) ||
        name === "globalThis" ||
        name === "eval" ||
        name === "Function")
    )
      return true;
  }
  return false;
}

export function usesScopedGlobals(
  source: SourceModule,
  names: readonly string[],
): boolean {
  const scan = scanScopedGlobals(source, names);
  return scan.explicitNames.length > 0 || scan.dynamicGlobalAccess;
}

export function scanEventLoopGlobals(source: SourceModule): ScopedGlobalScan {
  return scanScopedGlobals(source, eventLoopGlobals);
}

export function usesEventLoopGlobals(source: SourceModule): boolean {
  return usesScopedGlobals(source, eventLoopGlobals);
}

export function formatDisabledEventLoopGlobalError(
  globalName: string,
  moduleId: string,
  disabledBy: string,
): string {
  return (
    "event-loop global '" +
    globalName +
    "' in " +
    moduleId +
    " requires the Node event loop (disabled by " +
    disabledBy +
    ")"
  );
}

export function findDisabledEventLoopGlobalError(
  modules: readonly SourceModule[],
  disabledBy: string,
): string | undefined {
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i];
    if (mod === undefined) continue;
    if (mod.id.startsWith("packages/native-runtime/src/")) continue;
    const scan = scanEventLoopGlobals(mod);
    const first = scan.explicitNames[0];
    if (first !== undefined) {
      return formatDisabledEventLoopGlobalError(first, mod.id, disabledBy);
    }
  }
  return undefined;
}
