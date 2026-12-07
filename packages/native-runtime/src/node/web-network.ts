import { CloseEvent, MessageEvent } from "./web-network-events.ts";

Object.defineProperty(MessageEvent.prototype, Symbol.toStringTag, {
  value: "MessageEvent",
  writable: false,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(CloseEvent.prototype, Symbol.toStringTag, {
  value: "CloseEvent",
  writable: false,
  enumerable: false,
  configurable: true,
});

export {
  fetch,
  Headers,
  Request,
  Response,
  Blob,
  File,
  FormData,
} from "./web-fetch.ts";
export { WebSocket } from "./web-socket.ts";
export { EventSource } from "./web-event-source.ts";
export { MessageEvent, CloseEvent };
