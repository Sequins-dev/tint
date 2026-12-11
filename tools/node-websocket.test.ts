import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CloseEvent,
  ErrorEvent,
  MessageEvent,
} from "../packages/native-runtime/src/node/web-network-events.ts";
import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";
import { m4p4WebsocketSource } from "./node-net-suite.ts";

test("web-network-events exposes ErrorEvent, CloseEvent, and MessageEvent metadata", () => {
  const cause = new Error("protocol failure");
  const err = new ErrorEvent("error", {
    message: "Invalid WebSocket frame",
    filename: "ws.ts",
    lineno: 12,
    colno: 4,
    error: cause,
  });
  assert.equal(err instanceof Event, true);
  assert.equal(err.constructor.name, "ErrorEvent");
  assert.equal(Object.prototype.toString.call(err), "[object ErrorEvent]");
  assert.equal(err.message, "Invalid WebSocket frame");
  assert.equal(err.filename, "ws.ts");
  assert.equal(err.lineno, 12);
  assert.equal(err.colno, 4);
  assert.equal(err.error, cause);

  const emptyErr = new ErrorEvent("error");
  assert.equal(emptyErr.message, "");
  assert.equal(emptyErr.error, null);

  const close = new CloseEvent("close", {
    code: 1006,
    reason: "",
    wasClean: false,
  });
  assert.equal(close.code, 1006);
  assert.equal(close.wasClean, false);

  const msg = new MessageEvent("message", { data: "hi", origin: "ws://host" });
  assert.equal(msg.data, "hi");
  assert.equal(msg.origin, "ws://host");
  assert.equal(Array.isArray(msg.ports), true);
  assert.equal(Object.isFrozen(msg.ports), true);
  assert.equal(msg.ports.length, 0);
  assert.equal(msg.ports, msg.ports);
  assert.notEqual(msg.ports, new MessageEvent("message").ports);
  assert.equal(
    typeof Object.getOwnPropertyDescriptor(MessageEvent.prototype, "ports")
      ?.get,
    "function",
  );
});

registerNodeLoopbackFixture("WebSocket", "m4p4-http-ws", m4p4WebsocketSource);
