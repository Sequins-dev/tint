import {
  createServer,
  connect,
  Server,
  Socket,
  SocketAddress,
  getDefaultAutoSelectFamily,
  setDefaultAutoSelectFamily,
  getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamilyAttemptTimeout,
} from "node:net";
import {
  lookup,
  resolve4,
  Resolver as CallbackResolver,
  promises,
} from "node:dns";
import {
  lookup as lookupAsync,
  Resolver,
  type RecordWithTtl,
} from "node:dns/promises";

const server = createServer({ allowHalfOpen: true }, (socket) => {
  socket.on("data", (chunk) => socket.end(chunk));
  const port: number | undefined = socket.remotePort;
  void port;
});
server.listen({ host: "::1", port: 0 }).unref();
const client = connect({ path: "/tmp/fixture.sock", allowHalfOpen: false });
client.setKeepAlive().setNoDelay().write("hello");
client.destroySoon();
const resetResult: Socket = new Socket().resetAndDestroy();
const directServer = new Server((socket) => {
  socket.end();
});
directServer.on("drop", (data) => {
  const remotePort: number | undefined = data?.remotePort;
  void remotePort;
});
const autoSelect: boolean = getDefaultAutoSelectFamily();
setDefaultAutoSelectFamily(autoSelect);
const attemptTimeout: number = getDefaultAutoSelectFamilyAttemptTimeout();
setDefaultAutoSelectFamilyAttemptTimeout(attemptTimeout);
void [resetResult, directServer];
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
const promiseResolver = new Resolver({ timeout: 250, tries: 1 });
const v4Plain: Promise<string[]> = promiseResolver.resolve4("audit.test");
const v4Ttl: Promise<RecordWithTtl[]> = promiseResolver.resolve4("audit.test", {
  ttl: true,
});
const v6Ttl: Promise<RecordWithTtl[]> = promiseResolver.resolve6("audit.test", {
  ttl: true,
});
const resolvedA: Promise<string[]> = promiseResolver.resolve("audit.test", "A");
const resolvedAAAA: Promise<string[]> = promiseResolver.resolve(
  "audit.test",
  "AAAA",
);
const callbackResolver = new CallbackResolver({ timeout: 250, tries: 1 });
callbackResolver.resolve4("audit.test", { ttl: true }, (error, records) => {
  if (!error) records.map((record) => record.ttl);
});
resolve4("audit.test", (error, addresses) => {
  if (!error) addresses.map((address) => address.length);
});
void [
  flowlabel,
  endpoint,
  service,
  v4Plain,
  v4Ttl,
  v6Ttl,
  resolvedA,
  resolvedAAAA,
];
// @ts-expect-error A client must specify either a path or a port.
connect({ host: "::1" });
