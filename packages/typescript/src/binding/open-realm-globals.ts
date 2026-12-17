export interface OpenRealmGlobal {
  readonly name: string;
  readonly kind: "callable" | "value";
  /** Installer name in `installProgramConstructorGroup`, or `""` when installed
   * by the embedding event loop or a global prelude. */
  readonly installer: string;
  /** True when the global also names a TypeScript type (e.g. `URL`, `AbortSignal`). */
  readonly typeName?: boolean;
  /** True when reading this global requires the Node event loop host. */
  readonly eventLoop?: boolean;
  /** Which lazy global prelude publishes this global, when applicable. */
  readonly prelude?: "performance" | "streams" | "network";
}

export const openRealmGlobals: readonly OpenRealmGlobal[] = [
  // ECMAScript non-constructor realm globals
  { name: "globalThis", kind: "value", installer: "installGlobalProperties" },
  { name: "Reflect", kind: "value", installer: "installReflectIntrinsics" },
  { name: "isNaN", kind: "callable", installer: "installPrimitiveIntrinsics" },
  {
    name: "isFinite",
    kind: "callable",
    installer: "installPrimitiveIntrinsics",
  },
  { name: "encodeURI", kind: "callable", installer: "installURIIntrinsics" },
  { name: "decodeURI", kind: "callable", installer: "installURIIntrinsics" },
  {
    name: "encodeURIComponent",
    kind: "callable",
    installer: "installURIIntrinsics",
  },
  {
    name: "decodeURIComponent",
    kind: "callable",
    installer: "installURIIntrinsics",
  },
  { name: "escape", kind: "callable", installer: "installURIIntrinsics" },
  { name: "unescape", kind: "callable", installer: "installURIIntrinsics" },

  // Web / standard realm intrinsics implemented in js-runtime
  {
    name: "URL",
    kind: "callable",
    installer: "installURLIntrinsics",
    typeName: true,
  },
  {
    name: "URLSearchParams",
    kind: "callable",
    installer: "installURLIntrinsics",
    typeName: true,
  },
  {
    name: "Event",
    kind: "callable",
    installer: "installWebEventIntrinsics",
    typeName: true,
  },
  {
    name: "CustomEvent",
    kind: "callable",
    installer: "installWebEventIntrinsics",
    typeName: true,
  },
  {
    name: "MessageEvent",
    kind: "callable",
    installer: "installWebEventIntrinsics",
    typeName: true,
  },
  {
    name: "EventTarget",
    kind: "callable",
    installer: "installWebEventIntrinsics",
    typeName: true,
  },
  {
    name: "DOMException",
    kind: "callable",
    installer: "installWebEventIntrinsics",
    typeName: true,
  },
  {
    name: "AbortController",
    kind: "callable",
    installer: "installWebEventIntrinsics",
    typeName: true,
  },
  {
    name: "AbortSignal",
    kind: "callable",
    installer: "installWebEventIntrinsics",
    typeName: true,
  },
  {
    name: "structuredClone",
    kind: "callable",
    installer: "installStructuredClone",
  },
  {
    name: "Buffer",
    kind: "callable",
    installer: "",
    typeName: true,
  },

  // Node event-loop core globals (installed by installNodeEventLoopGlobals)
  { name: "setTimeout", kind: "callable", installer: "", eventLoop: true },
  { name: "setInterval", kind: "callable", installer: "", eventLoop: true },
  { name: "clearTimeout", kind: "callable", installer: "", eventLoop: true },
  { name: "clearInterval", kind: "callable", installer: "", eventLoop: true },
  { name: "setImmediate", kind: "callable", installer: "", eventLoop: true },
  { name: "clearImmediate", kind: "callable", installer: "", eventLoop: true },
  { name: "queueMicrotask", kind: "callable", installer: "", eventLoop: true },

  // Performance prelude globals
  {
    name: "performance",
    kind: "value",
    installer: "",
    eventLoop: true,
    prelude: "performance",
  },
  {
    name: "Performance",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "performance",
  },
  {
    name: "PerformanceEntry",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "performance",
  },
  {
    name: "PerformanceMark",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "performance",
  },
  {
    name: "PerformanceMeasure",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "performance",
  },
  {
    name: "PerformanceObserver",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "performance",
  },
  {
    name: "PerformanceObserverEntryList",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "performance",
  },
  {
    name: "PerformanceResourceTiming",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "performance",
  },

  // Web streams prelude globals
  {
    name: "ReadableStream",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "ReadableStreamDefaultReader",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "ReadableStreamDefaultController",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "ReadableByteStreamController",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "ReadableStreamBYOBReader",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "ReadableStreamBYOBRequest",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "WritableStream",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "WritableStreamDefaultWriter",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "WritableStreamDefaultController",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "TransformStream",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "TransformStreamDefaultController",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "ByteLengthQueuingStrategy",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "CountQueuingStrategy",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "TextEncoderStream",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "TextDecoderStream",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "CompressionStream",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },
  {
    name: "DecompressionStream",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "streams",
  },

  // Web network prelude globals
  {
    name: "fetch",
    kind: "callable",
    installer: "",
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "Headers",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "Request",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "Response",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "WebSocket",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "EventSource",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "Blob",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "File",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "FileReader",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "FormData",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "URLPattern",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "Navigator",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "navigator",
    kind: "value",
    installer: "",
    typeName: false,
    eventLoop: true,
    prelude: "network",
  },
  {
    name: "CloseEvent",
    kind: "callable",
    installer: "",
    typeName: true,
    eventLoop: true,
    prelude: "network",
  },
];

export function openRealmGlobal(name: string): OpenRealmGlobal | undefined {
  for (let i = 0; i < openRealmGlobals.length; i++) {
    const entry = openRealmGlobals[i];
    if (entry !== undefined && entry.name === name) return entry;
  }
  return undefined;
}
