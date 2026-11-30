import { createServer, connect, SocketAddress } from "node:net";
import { lookup, promises } from "node:dns";
import { lookup as lookupAsync } from "node:dns/promises";

const server = createServer({ allowHalfOpen: true }, (socket) => {
  socket.on("data", (chunk) => socket.end(chunk));
  const port: number | undefined = socket.remotePort;
  void port;
});
server.listen({ host: "::1", port: 0 }).unref();
const client = connect({ path: "/tmp/fixture.sock", allowHalfOpen: false });
client.setKeepAlive().setNoDelay().write("hello");
const flowlabel: number | undefined =
  SocketAddress.parse("[::1]:80")?.flowlabel;
lookup("localhost", { all: true }, (error, addresses) => {
  if (!error) addresses.map((address) => address.family);
});
const endpoint: Promise<string> = lookupAsync("::1").then(
  (result) => result.address,
);
const service: Promise<{ hostname: string; service: string }> =
  promises.lookupService("127.0.0.1", 80);
void [flowlabel, endpoint, service];
// @ts-expect-error A client must specify either a path or a port.
connect({ host: "::1" });
