import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const udp = `
import dgram, { createSocket } from "node:dgram";
import { once } from "node:events";
export async function run(): Promise<number> {
  if (dgram.createSocket !== createSocket) return 1;
  const server = createSocket("udp4");
  const client = createSocket("udp4");
  const listening = once(server, "listening");
  server.bind(0, "127.0.0.1");
  await listening;
  const endpoint = server.address();
  const connected = once(client, "connect");
  client.connect(endpoint.port, endpoint.address);
  await connected;
  if (client.remoteAddress().port !== endpoint.port) return 2;
  const received = once(server, "message");
  client.send("hello");
  const [message, peer] = await received;
  if (message.toString() !== "hello" || peer.port !== client.address().port || peer.size !== 5) return 3;
  if (client.getSendBufferSize() <= 0 || server.getRecvBufferSize() <= 0) return 4;
  client.disconnect();
  try { client.remoteAddress(); return 5; }
  catch (error) { if (error.code !== "ERR_SOCKET_DGRAM_NOT_CONNECTED") return 6; }
  const closed = Promise.all([once(server, "close"), once(client, "close")]);
  server.close();
  client.close();
  await closed;
  return 42;
}
`;

const pem = (name: string): string =>
  JSON.stringify(
    readFileSync(
      new URL("./fixtures/node-tls/" + name + ".pem", import.meta.url),
      "utf8",
    ),
  );

const tls = `
import tls, { createServer, connect, createSecureContext } from "node:tls";
import { connect as tcp } from "node:net";
import { once } from "node:events";
const ca: string = ${pem("ca")};
const cert: string = ${pem("server")};
const key: string = ${pem("server-key")};
const clientCert: string = ${pem("client")};
const clientKey: string = ${pem("client-key")};
export async function run(): Promise<number> {
  if (tls.createServer !== createServer || (await import("node:tls")).connect !== connect) return 1;
  const secureContext = createSecureContext({ key, cert, ca });
  let sni = "";
  let peer = "";
  const server = createServer({
    key, cert, ca, requestCert: true, rejectUnauthorized: true,
    ALPNProtocols: ["http/1.1", "tint"],
    SNICallback(name, callback) { sni = name; callback(null, secureContext); },
  }, socket => {
    peer = socket.getPeerCertificate().subject.CN;
    if (socket.authorized && socket.alpnProtocol === "http/1.1") socket.end("hello");
    else socket.end("invalid");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port: number = server.address().port;
  const transport = tcp(port, "127.0.0.1");
  await once(transport, "connect");
  const client = connect({ socket: transport, servername: "localhost", ca,
    cert: clientCert, key: clientKey, ALPNProtocols: ["tint", "http/1.1"] });
  const done = once(client, "close");
  let data = "";
  client.setEncoding("utf8");
  client.on("data", chunk => { data += chunk; });
  await once(client, "secureConnect");
  if (!client.authorized || client.alpnProtocol !== "http/1.1" ||
    client.getPeerCertificate().subject.CN !== "tint-server" || !client.getProtocol()) return 2;
  await done;
  if (data !== "hello" || sni !== "localhost" || peer !== "tint-client") return 3;
  const untrusted = connect({ host: "127.0.0.1", port, servername: "localhost", cert: clientCert, key: clientKey });
  const [problem] = await once(untrusted, "error");
  if (!["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"].includes(problem.code)) return 4;
  const closed = once(server, "close");
  server.close();
  await closed;
  return 42;
}
`;

const https = `
import https, { Agent, createServer, get, request } from "node:https";
import { once } from "node:events";
const ca: string = ${pem("ca")};
const cert: string = ${pem("server")};
const key: string = ${pem("server-key")};
export async function run(): Promise<number> {
  if (https.Agent !== Agent) return 1;
  const server = createServer({ key, cert }, (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      res.setHeader("Trailer", "X-Method");
      res.write(req.method + ":");
      res.addTrailers({ "X-Method": req.method });
      res.end(body);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const agent = new Agent({ keepAlive: true, ca });
  const options = { host: "127.0.0.1", port: address.port, agent };
  const first = get(options);
  const [response] = await once(first, "response");
  let body = "";
  for await (const chunk of response) body += chunk.toString();
  if (body !== "GET:" || response.trailers["x-method"] !== "GET") return 2;
  const second = request({ ...options, method: "POST" });
  const incoming = once(second, "response");
  second.write("hel");
  second.end("lo");
  const [out] = await incoming;
  let text = "";
  for await (const chunk of out) text += chunk.toString();
  if (!second.reusedSocket || first.socket !== second.socket || text !== "POST:hello") return 3;
  const aborter = new AbortController();
  const canceled = request({ ...options, signal: aborter.signal });
  const error = once(canceled, "error");
  aborter.abort();
  if ((await error)[0].code !== "ABORT_ERR") return 4;
  agent.destroy();
  const closed = once(server, "close");
  server.close();
  await closed;
  return 42;
}
`;

const modules = "packages/native-runtime/src/node/";
const fixtures: readonly [string, string, string[]][] = [
  ["udp", stripTypeScriptTypes(udp), ["dgram", "events"]],
  ["tls", tls, ["tls", "events", "net"]],
  ["https", https, ["https", "events"]],
];
for (const [name, source, builtins] of fixtures) {
  test(name + " loopback matches Node", () => {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          '\nconsole.log("fixture=" + await run());',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /^fixture=42$/m);
  });

  test(name + " loopback runs natively", () => {
    verifyHostedFixture(
      source,
      "m4p3-" + name,
      builtins.map((builtin) => ["node:" + builtin, modules + builtin + ".ts"]),
      [],
      [],
      [],
      {
        nodeEventLoop: true,
        managedBytes: 134217728,
        allocationCapacity: 1048576,
      },
    );
  });
}
