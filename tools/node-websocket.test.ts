import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";
import { m4p4WebsocketSource } from "./node-net-suite.ts";

registerNodeLoopbackFixture("WebSocket", "m4p4-http-ws", m4p4WebsocketSource);
