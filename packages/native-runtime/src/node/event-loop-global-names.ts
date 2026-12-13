/** Canonical names of globals installed directly by `installEventLoopGlobals`.
 * Shared between the Node event-loop runtime and the compiler's event-loop
 * auto-detection so the installed set and detected set cannot drift. */
export const eventLoopGlobalSetTimeout = "setTimeout";
export const eventLoopGlobalClearTimeout = "clearTimeout";
export const eventLoopGlobalSetInterval = "setInterval";
export const eventLoopGlobalClearInterval = "clearInterval";
export const eventLoopGlobalSetImmediate = "setImmediate";
export const eventLoopGlobalClearImmediate = "clearImmediate";
export const eventLoopGlobalQueueMicrotask = "queueMicrotask";

export const eventLoopCoreGlobals: readonly string[] = [
  eventLoopGlobalSetTimeout,
  eventLoopGlobalClearTimeout,
  eventLoopGlobalSetInterval,
  eventLoopGlobalClearInterval,
  eventLoopGlobalSetImmediate,
  eventLoopGlobalClearImmediate,
  eventLoopGlobalQueueMicrotask,
];
