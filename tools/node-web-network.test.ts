import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";
import {
  m4p4WebFormDataTypedSource,
  m4p4WebNetworkSource,
} from "./node-net-suite.ts";

registerNodeLoopbackFixture(
  "fetch and EventSource",
  "m4p4-http",
  m4p4WebNetworkSource,
  ["--experimental-eventsource"],
);

registerNodeLoopbackFixture(
  "typed FormData fetch body",
  "m4p4-http-formdata-typed",
  m4p4WebFormDataTypedSource,
);
