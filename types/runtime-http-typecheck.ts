import http, { Agent, createServer, request } from "node:http";
import type { Socket } from "node:net";

const server = createServer({ headersTimeout: 1000 }, (incoming, outgoing) => {
  const cookies: string[] | undefined = incoming.headers["set-cookie"];
  outgoing.writeHead(200, { "content-type": "text/plain" });
  outgoing.end(cookies?.join(",") ?? "ready");
});
server.on("upgrade", (incoming, socket, head) => {
  const connection: Socket = socket;
  connection.end(incoming.url ?? head.toString());
});
const agent = new Agent({ keepAlive: true });
const client = request(new URL("http://127.0.0.1/"), { agent }, (incoming) => {
  const code: number | undefined = incoming.statusCode;
  if (code !== undefined) incoming.resume();
});
client.on("information", (info) => {
  const status: number = info.statusCode;
  return status;
});
// @ts-expect-error The response event supplies an IncomingMessage.
client.on("response", (value: number) => value);
client.end();
http.validateHeaderValue("name", "value");
