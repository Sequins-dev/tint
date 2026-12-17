// Aggregated Web networking prelude module. At runtime, global getters are
// installed granularly against the sub-modules below so accessing Headers,
// Response, Request, Blob, File, FormData, or fetch never eagerly evaluates
// unused HTTP/TLS/zlib/WebSocket/EventSource modules; these static imports keep
// the lazy targets reachable in the compiled program graph.
import "./web-fetch-decode.ts";
import "./perf-hooks.ts";
import "./diagnostics-channel.ts";

export {
  Blob,
  File,
  FileReader,
  FormData,
  Headers,
  Navigator,
  Request,
  Response,
  Storage,
  URLPattern,
  localStorage,
  navigator,
  sessionStorage,
} from "./web-fetch-types.ts";
export { fetch } from "./web-fetch.ts";
export { WebSocket } from "./web-socket.ts";
export { EventSource } from "./web-event-source.ts";
export { CloseEvent, MessageEvent } from "./web-network-events.ts";
