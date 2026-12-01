import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";
import { m4p4WebNetworkSource } from "./node-net-suite.ts";

registerNodeLoopbackFixture(
  "fetch and EventSource",
  "m4p4-http",
  m4p4WebNetworkSource,
  ["--experimental-eventsource"],
);
