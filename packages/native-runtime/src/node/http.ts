import {
  Agent,
  ClientRequest,
  get,
  globalAgent,
  request,
} from "./http-client.ts";
import {
  IncomingMessage,
  OutgoingMessage,
  validateHeaderName,
  validateHeaderValue,
} from "./http-message.ts";
import { METHODS, maxHeaderSize } from "./http-parser.ts";
import {
  STATUS_CODES,
  Server,
  ServerResponse,
  createServer,
} from "./http-server.ts";
import { WebSocket } from "./web-socket.ts";
import { CloseEvent, MessageEvent } from "./web-network-events.ts";
import { invalidArgument, outOfRange } from "./coded-errors.ts";

let maxIdleHttpParsers = 1000;
export function setMaxIdleHTTPParsers(max: number): void {
  if (typeof max !== "number") {
    throw invalidArgument("max", "of type number", max);
  }
  if (!Number.isInteger(max) || max < 1 || max > 0x7fffffff) {
    throw outOfRange("max", ">= 1 and <= 2147483647", max);
  }
  maxIdleHttpParsers = max;
}

export {
  Agent,
  ClientRequest,
  CloseEvent,
  IncomingMessage,
  METHODS,
  MessageEvent,
  OutgoingMessage,
  STATUS_CODES,
  Server,
  ServerResponse,
  WebSocket,
  createServer,
  get,
  globalAgent,
  maxHeaderSize,
  request,
  validateHeaderName,
  validateHeaderValue,
};
export default {
  Agent,
  ClientRequest,
  CloseEvent,
  IncomingMessage,
  METHODS,
  MessageEvent,
  OutgoingMessage,
  STATUS_CODES,
  Server,
  ServerResponse,
  WebSocket,
  createServer,
  get,
  globalAgent,
  maxHeaderSize,
  request,
  setMaxIdleHTTPParsers,
  validateHeaderName,
  validateHeaderValue,
};
export function _getMaxIdleHTTPParsers(): number {
  return maxIdleHttpParsers;
}
