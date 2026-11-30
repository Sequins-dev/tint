import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const dns = `
import dns, { lookup, setDefaultResultOrder, getDefaultResultOrder } from "node:dns";
import promises, { lookup as lookupAsync, lookupService } from "node:dns/promises";
export async function run(): Promise<number> {
  if (dns.promises !== promises || (await import("node:dns")).lookup !== lookup) return 1;
  const resolver = new promises.Resolver();
  resolver.setServers(["127.0.0.1:5533", "[::1]:5533"]);
  if (resolver.getServers().join(",") !== "127.0.0.1:5533,[::1]:5533") return 6;
  setDefaultResultOrder("ipv4first");
  if (getDefaultResultOrder() !== "ipv4first") return 2;
  const hosts = await lookupAsync("localhost", { all: true, family: 4 });
  if (!hosts.some(host => host.address === "127.0.0.1" && host.family === 4)) return 3;
  const family: number = await new Promise((resolve, reject) => lookup("::1", (error, _address, version) => {
    if (error) reject(error);
    else resolve(version);
  }));
  if (family !== 6) return 4;
  const service = await lookupService("127.0.0.1", 80);
  if (!service.hostname || !service.service) return 5;
  return 42;
}
`;

const net = `
import net, { createServer, connect, isIP } from "node:net";
import { Buffer } from "node:buffer";
import { once } from "node:events";
async function testAddress(options): Promise<boolean> {
  const server = createServer({allowHalfOpen: true}, socket => {
    let received = 0;
    socket.on("data", chunk => { received += chunk.length; });
    socket.on("end", () => socket.end(String(received)));
  });
  server.listen(options);
  await once(server, "listening");
  const addr = server.address();
  const part = Buffer.alloc(16384, 1);
  const highWaterMark = part.length;
  const client = typeof addr === "string"
    ? connect({ path: addr, highWaterMark })
    : connect({ port: addr.port, host: addr.address, highWaterMark });
  const done = once(client, "close");
  client.setEncoding("utf8");
  let response = "";
  client.on("data", chunk => { response += chunk; });
  const connected = once(client, "connect");
  // A write at the high water mark while connecting must stay queued.
  // After connect, writes may complete synchronously within the OS send buffer.
  const pressured = !client.write(part);
  if (pressured) await Promise.all([connected, once(client, "drain")]);
  else await connected;
  for (let n = 1; n < 96; n++) {
    if (!client.write(part)) await once(client, "drain");
  }
  client.end();
  await done;
  const closed = once(server, "close");
  server.close();
  await closed;
  return pressured && response === String(part.length * 96);
}
export async function run(): Promise<number> {
  if (net.connect !== connect) throw new Error("connect export identity");
  if (isIP("::1") !== 6 || isIP("127.0.0.1") !== 4 || isIP("01.2.3.4") !== 0) throw new Error("IP classification");
  if (!await testAddress({ port: 0, host: "127.0.0.1" })) return 2;
  if (!await testAddress({ port: 0, host: "::1" })) return 3;
  const path = ${JSON.stringify("/tmp/tint-net-" + randomUUID())};
  if (!await testAddress({path})) return 4;
  const owner = createServer();
  owner.listen(0, "127.0.0.1");
  await once(owner, "listening");
  const endpoint = owner.address();
  const duplicate = createServer();
  const occupied = new Promise(resolve => duplicate.once("error", resolve));
  duplicate.listen(endpoint.port, endpoint.address);
  if ((await occupied).code !== "EADDRINUSE") return 5;
  const closed = once(owner, "close");
  owner.close();
  await closed;
  const refused = new Promise(resolve => connect(endpoint.port, endpoint.address).once("error", resolve));
  if ((await refused).code !== "ECONNREFUSED") return 6;
  const unreferenced = createServer().unref().listen(0, "127.0.0.1");
  await once(unreferenced, "listening");
  return 42;
}
`;

const typed = `
import { lookup } from "node:dns/promises";
export async function run(): Promise<number> {
  const host: string = "::1";
  const answer: { address: string; family: number } = await lookup(host, 6);
  return answer.family === 6 && answer.address === host ? 42 : 2;
}
`;

const modules = "packages/native-runtime/src/node/";
for (const [name, source, dependencies] of [
  ["typed", typed, [["node:dns/promises", modules + "dns-promises.ts"]]],
  [
    "dns",
    dns,
    [
      ["node:dns", modules + "dns.ts"],
      ["node:dns/promises", modules + "dns-promises.ts"],
    ],
  ],
  [
    "net",
    net,
    [
      ["node:net", modules + "net.ts"],
      ["node:buffer", modules + "buffer.ts"],
      ["node:events", modules + "events.ts"],
    ],
  ],
] satisfies [string, string, [string, string][]][]) {
  test(name + " matches Node on loopback", () => {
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
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  });
  test(name + " runs natively on loopback", () => {
    verifyHostedFixture(
      name === "dns" ? stripTypeScriptTypes(source) : source,
      "m4p1-" + name,
      dependencies,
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
