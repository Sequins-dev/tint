// Shared `argv`-dispatched `node-net-suite` binary for the M4 Node networking
// and Web networking suites (`m4p1-*`, `m4p2-*`, `m4p3-*`, `m4p4-*`).
//
// Each case module stays a plain standard ESM module loaded lazily via
// `await import(...)` based on `argv[1]`, and runs in its own isolated native
// process under LLDB. Across test files sharing `TINT_FIXTURE_CACHE_DIRECTORY`
// (and co-located on the same CI shard), the networking image compiles once
// and is reused from the cache.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import {
  brotliCompressSync,
  constants as zlibConstants,
  deflateRawSync,
  deflateSync,
  gzipSync,
} from "node:zlib";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import {
  generalRunDispatcher,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";
import type { NativeResult } from "./native-target-runner.ts";
import { m4p2HttpAlsKeepAliveSource } from "./node-http-als-keepalive-fixture.ts";
import { m4p4HttpTlsPerfSource } from "./node-http-tls-perf-fixture.ts";
import { m4p3TlsVerificationParitySource } from "./node-tls-verification-parity-fixture.ts";
import { m4p4WebApisParitySource } from "./node-web-apis-parity-fixture.ts";

const nodeModules = "packages/native-runtime/src/node/";

function nodeBuiltinDeps(
  builtins: readonly string[],
): readonly [string, string][] {
  return builtins.map((builtin): [string, string] => [
    "node:" + builtin,
    nodeModules +
      (builtin === "async_hooks"
        ? "async-hooks"
        : builtin === "diagnostics_channel"
          ? "diagnostics-channel"
          : builtin === "child_process"
            ? "child-process"
            : builtin === "crypto"
              ? "crypto-streams"
              : builtin === "dns/promises"
                ? "dns-promises"
                : builtin === "stream/web"
                  ? "stream-web"
                  : builtin === "perf_hooks"
                    ? "perf-hooks"
                    : builtin) +
      ".ts",
  ]);
}

const pem = (name: string): string =>
  JSON.stringify(
    readFileSync(
      new URL("./fixtures/node-tls/" + name + ".pem", import.meta.url),
      "utf8",
    ),
  );

export const m4p1DnsSource = `
import dns, { lookup, Resolver as CallbackResolver, setDefaultResultOrder, getDefaultResultOrder, setServers, getServers } from "node:dns";
import promises, { lookup as lookupAsync, lookupService, Resolver } from "node:dns/promises";
import { createSocket } from "node:dgram";
import { createServer as createTcpServer } from "node:net";
import { Buffer } from "node:buffer";
import { once } from "node:events";

function buildDnsPacket(txid: number, flags: number, question: Uint8Array, answers: Uint8Array[]): Uint8Array {
  const header = Buffer.alloc(12);
  header[0] = (txid >>> 8) & 0xff;
  header[1] = txid & 0xff;
  header[2] = (flags >>> 8) & 0xff;
  header[3] = flags & 0xff;
  header[4] = 0;
  header[5] = 1;
  header[6] = (answers.length >>> 8) & 0xff;
  header[7] = answers.length & 0xff;
  return Buffer.concat([header, question, ...answers]);
}

function readQuestion(q: Uint8Array): { name: string; qtype: number; raw: Uint8Array } {
  let pos = 12;
  const labels: string[] = [];
  while (pos < q.length && q[pos] !== 0) {
    const len = q[pos];
    labels.push(Buffer.from(q.subarray(pos + 1, pos + 1 + len)).toString("utf8"));
    pos += 1 + len;
  }
  const qtype = (q[pos + 1] << 8) | q[pos + 2];
  return { name: labels.join(".").toLowerCase(), qtype, raw: q.subarray(12, pos + 5) };
}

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
  // Argument validation
  let badOpts = false;
  try { new Resolver({ tries: 0 }); } catch (e: any) { badOpts = e?.code === "ERR_OUT_OF_RANGE"; }
  if (!badOpts) return 7;
  let badRrtype = false;
  try { resolver.resolve("audit.test", "BAD"); } catch (e: any) { badRrtype = e?.code === "ERR_INVALID_ARG_VALUE"; }
  if (!badRrtype) return 8;

  // Bind an offline loopback UDP DNS fixture + a decoy UDP socket + a TCP server on a separate port for TC=1 fallback.
  // Pick a port for \`udp\` where TCP is proven unbound (bind+close a TCP probe while binding UDP) so tc-notcp.test
  // deterministically observes ECONNREFUSED even if another process holds TCP on an arbitrary ephemeral UDP port.
  let udp = createSocket("udp4");
  let udpPort = 0;
  for (let attempt = 0; attempt < 16; attempt++) {
    const probe = createTcpServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const port = (probe.address() as { port: number }).port;
    const candidate = attempt === 0 ? udp : createSocket("udp4");
    try {
      await new Promise<void>((resolve, reject) => {
        candidate.once("error", reject);
        candidate.once("listening", () => resolve());
        candidate.bind(port, "127.0.0.1");
      });
      const probeClosed = once(probe, "close");
      probe.close();
      await probeClosed;
      udp = candidate;
      udpPort = port;
      break;
    } catch {
      const probeClosed = once(probe, "close");
      probe.close();
      await probeClosed;
      const candClosed = once(candidate, "close");
      candidate.close();
      await candClosed;
    }
  }
  if (udpPort === 0) {
    udp = createSocket("udp4");
    udp.bind(0, "127.0.0.1");
    await once(udp, "listening");
    udpPort = udp.address().port;
  }
  const decoy = createSocket("udp4");
  const tcpDns = createTcpServer((socket) => {
    let chunks: Uint8Array[] = [];
    let total = 0;
    socket.on("data", (chunk: Uint8Array) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total < 2) return;
      const buf = Buffer.concat(chunks);
      const len = (buf[0] << 8) | buf[1];
      if (buf.length < 2 + len) return;
      const q = buf.subarray(2, 2 + len);
      const txid = (q[0] << 8) | q[1];
      const parsed = readQuestion(q);
      let answer: Uint8Array;
      if (parsed.qtype === 16) {
        const txt = Buffer.from([3, 116, 99, 112, 4, 100, 97, 116, 97]);
        answer = Buffer.concat([Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60, 0, txt.length]), txt]);
      } else if (parsed.qtype === 15) {
        const mx = Buffer.from([0, 15, 3, 116, 99, 112, 0xc0, 12]);
        answer = Buffer.concat([Buffer.from([0xc0, 12, 0, 15, 0, 1, 0, 0, 0, 60, 0, mx.length]), mx]);
      } else {
        answer = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 75, 0, 4, 203, 0, 113, 8]);
      }
      const reply = buildDnsPacket(txid, 0x8180, parsed.raw, [answer]);
      const framed = Buffer.alloc(2 + reply.length);
      framed[0] = (reply.length >>> 8) & 0xff;
      framed[1] = reply.length & 0xff;
      framed.set(reply, 2);
      socket.end(framed);
    });
  });
  decoy.bind(0, "127.0.0.1");
  await once(decoy, "listening");
  tcpDns.listen(0, "127.0.0.1");
  await once(tcpDns, "listening");
  const tcpPort = tcpDns.address().port;
  const udpWithTcp = createSocket("udp4");
  udpWithTcp.on("message", (q: Uint8Array, peer: { address: string; port: number }) => {
    const txid = (q[0] << 8) | q[1];
    const parsed = readQuestion(q);
    // Reply with TC=1 so client must retry over TCP on the exact same port.
    udpWithTcp.send(buildDnsPacket(txid, 0x8380, parsed.raw, []), peer.port, peer.address);
  });
  udpWithTcp.bind(tcpPort, "127.0.0.1");
  await once(udpWithTcp, "listening");

  udp.on("message", (q: Uint8Array, peer: { address: string; port: number }) => {
    const txid = (q[0] << 8) | q[1];
    const parsed = readQuestion(q);
    if (parsed.name === "timeout.test") return;
    if (parsed.name === "nx.test") {
      udp.send(buildDnsPacket(txid, 0x8183, parsed.raw, []), peer.port, peer.address);
      return;
    }
    if (parsed.name === "" || parsed.name === "nodata.test") {
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, []), peer.port, peer.address);
      return;
    }
    if (parsed.name === "servfail.test") {
      udp.send(buildDnsPacket(txid, 0x8182, parsed.raw, []), peer.port, peer.address);
      return;
    }
    if (parsed.name === "refused.test") {
      udp.send(buildDnsPacket(txid, 0x8185, parsed.raw, []), peer.port, peer.address);
      return;
    }
    if (parsed.name === "tc-notcp.test") {
      udp.send(buildDnsPacket(txid, 0x8380, parsed.raw, []), peer.port, peer.address);
      return;
    }
    if (parsed.name === "multi4.test") {
      // Send a spoofed source packet, a wrong-TXID packet, and a wrong-question packet first; all must be ignored.
      const fake = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 1, 0, 4, 1, 2, 3, 4]);
      decoy.send(buildDnsPacket(txid, 0x8180, parsed.raw, [fake]), peer.port, peer.address);
      udp.send(buildDnsPacket((txid + 1) & 0xffff, 0x8180, parsed.raw, [fake]), peer.port, peer.address);
      const wrongQ = Buffer.from([5, 119, 114, 111, 110, 103, 0, 0, 1, 0, 1]);
      udp.send(buildDnsPacket(txid, 0x8180, wrongQ, [fake]), peer.port, peer.address);
      const a1 = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 7]);
      const a2 = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 1, 44, 0, 4, 192, 0, 2, 8]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [a1, a2]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "aaaa.test") {
      const r1 = Buffer.from([0xc0, 12, 0, 28, 0, 1, 0, 0, 0, 120, 0, 16, 0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
      const r2 = Buffer.from([0xc0, 12, 0, 28, 0, 1, 0, 0, 0, 30, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 192, 0, 2, 1]);
      const r3 = Buffer.from([0xc0, 12, 0, 28, 0, 1, 0, 0, 0, 15, 0, 16, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 3, 0, 0, 0, 4]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [r1, r2, r3]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "cname.test") {
      const target = Buffer.from([6, 116, 97, 114, 103, 101, 116, 4, 116, 101, 115, 116, 0]);
      const cnameRr = Buffer.concat([Buffer.from([0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 90, 0, target.length]), target]);
      const aRr = Buffer.concat([target, Buffer.from([0, 1, 0, 1, 0, 0, 0, 45, 0, 4, 198, 51, 100, 9])]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [cnameRr, aRr]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "txt.test" && parsed.qtype === 16) {
      const txt1 = Buffer.from([3, 111, 110, 101, 3, 116, 119, 111]);
      const txt2 = Buffer.from([5, 116, 104, 105, 114, 100]);
      const txt3 = Buffer.from([0]);
      const answers = [txt1, txt2, txt3].map((data) =>
        Buffer.concat([Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60, 0, data.length]), data]),
      );
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, answers), peer.port, peer.address);
      return;
    }
    if (parsed.name === "txt-bytes.test" && parsed.qtype === 16) {
      const raw = Buffer.from([4, 0x61, 0xc3, 0xa9, 0xff]);
      const ans = Buffer.concat([Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60, 0, raw.length]), raw]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [ans]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "txt-zero-rdata.test" && parsed.qtype === 16) {
      const ans = Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60, 0, 0]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [ans]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "txt-bad.test" && parsed.qtype === 16) {
      const bad = Buffer.from([5, 65, 66]);
      const ans = Buffer.concat([Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60, 0, bad.length]), bad]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [ans]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "mx.test" && parsed.qtype === 15) {
      const mx1 = Buffer.from([0, 20, 3, 109, 120, 50, 0xc0, 12]);
      const mx2 = Buffer.from([0, 10, 4, 77, 97, 105, 108, 0xc0, 12]);
      const answers = [mx1, mx2].map((data) =>
        Buffer.concat([Buffer.from([0xc0, 12, 0, 15, 0, 1, 0, 0, 0, 60, 0, data.length]), data]),
      );
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, answers), peer.port, peer.address);
      return;
    }
    if (parsed.name === "nullmx.test" && parsed.qtype === 15) {
      const nullMx = Buffer.from([0, 0, 0]);
      const ans = Buffer.concat([Buffer.from([0xc0, 12, 0, 15, 0, 1, 0, 0, 0, 60, 0, nullMx.length]), nullMx]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [ans]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "mx-bad.test" && parsed.qtype === 15) {
      const bad = Buffer.from([0]);
      const ans = Buffer.concat([Buffer.from([0xc0, 12, 0, 15, 0, 1, 0, 0, 0, 60, 0, bad.length]), bad]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [ans]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "cname-txt.test" && parsed.qtype === 16) {
      const target = Buffer.from([6, 116, 97, 114, 103, 101, 116, 4, 116, 101, 115, 116, 0]);
      const cnameRr = Buffer.concat([Buffer.from([0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 90, 0, target.length]), target]);
      const goodData = Buffer.from([9, 118, 105, 97, 45, 99, 110, 97, 109, 101]);
      const goodRr = Buffer.concat([target, Buffer.from([0, 16, 0, 1, 0, 0, 0, 60, 0, goodData.length]), goodData]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [cnameRr, goodRr]), peer.port, peer.address);
      return;
    }
    if (parsed.name === "cname-mx.test" && parsed.qtype === 15) {
      const target = Buffer.from([6, 116, 97, 114, 103, 101, 116, 4, 116, 101, 115, 116, 0]);
      const cnameRr = Buffer.concat([Buffer.from([0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 90, 0, target.length]), target]);
      const goodEx = Buffer.from([0, 5, 4, 109, 97, 105, 108, 6, 116, 97, 114, 103, 101, 116, 4, 116, 101, 115, 116, 0]);
      const goodRr = Buffer.concat([target, Buffer.from([0, 15, 0, 1, 0, 0, 0, 60, 0, goodEx.length]), goodEx]);
      udp.send(buildDnsPacket(txid, 0x8180, parsed.raw, [cnameRr, goodRr]), peer.port, peer.address);
      return;
    }
  });

  const savedServers = getServers();
  try {
    const wire = new Resolver({ timeout: 2000, tries: 1 });
    wire.setServers(["127.0.0.1:" + udpPort]);
    const timeoutWire = new Resolver({ timeout: 150, tries: 1 });
    timeoutWire.setServers(["127.0.0.1:" + udpPort]);

    // Multiple A records with and without TTL + spoofed/wrong-TXID filtering
    const v4Ttl = await wire.resolve4("multi4.test", { ttl: true });
    if (v4Ttl.length !== 2 || v4Ttl[0].address !== "192.0.2.7" || v4Ttl[0].ttl !== 60 || v4Ttl[1].address !== "192.0.2.8" || v4Ttl[1].ttl !== 300 || typeof v4Ttl[0].ttl !== "number") return 10;
    const v4Plain = await wire.resolve4("multi4.test");
    if (v4Plain.join(",") !== "192.0.2.7,192.0.2.8") return 11;

    // AAAA canonical rendering (RFC 5952 + IPv4-mapped)
    const v6Ttl = await wire.resolve6("aaaa.test", { ttl: true });
    if (v6Ttl.length !== 3 || v6Ttl[0].address !== "2001:db8::1" || v6Ttl[0].ttl !== 120 || v6Ttl[1].address !== "::ffff:192.0.2.1" || v6Ttl[1].ttl !== 30 || v6Ttl[2].address !== "1:0:2::3:0:4" || v6Ttl[2].ttl !== 15) return 12;
    const v6Plain = await wire.resolve("aaaa.test", "AAAA");
    if (v6Plain.join(",") !== "2001:db8::1,::ffff:192.0.2.1,1:0:2::3:0:4") return 13;

    // CNAME chain & resolve default rrtype ("A")
    const cnameRes = await wire.resolve("cname.test");
    if (cnameRes.join(",") !== "198.51.100.9") return 14;
    const cnameA = await wire.resolve("cname.test", "A");
    if (cnameA.join(",") !== "198.51.100.9") return 15;

    // Error mapping: NXDOMAIN, ENODATA, ESERVFAIL, EREFUSED, ETIMEOUT, EBADNAME, TC=1 without TCP
    const expectCode = async (p: Promise<unknown>, code: string): Promise<boolean> => {
      try {
        await p;
        console.error("expected DNS error " + code + " but resolved");
        return false;
      } catch (e: any) {
        if (e?.code !== code) {
          console.error("expected DNS error " + code + " but got " + String(e?.code) + " (" + String(e?.message) + ")");
          return false;
        }
        return true;
      }
    };
    if (!(await expectCode(wire.resolve4("nx.test"), "ENOTFOUND"))) return 16;
    if (!(await expectCode(wire.resolve4("nodata.test"), "ENODATA"))) return 17;
    if (!(await expectCode(wire.resolve4("servfail.test"), "ESERVFAIL"))) return 18;
    if (!(await expectCode(wire.resolve4("refused.test"), "EREFUSED"))) return 19;
    if (!(await expectCode(timeoutWire.resolve4("timeout.test"), "ETIMEOUT"))) return 20;
    if (!(await expectCode(wire.resolve4("a..b"), "EBADNAME"))) return 21;
    if (!(await expectCode(wire.resolve4("tc-notcp.test"), "ECONNREFUSED"))) return 22;

    // TC=1 with TCP fallback on same server port
    const tcpWire = new Resolver({ timeout: 2000, tries: 1 });
    tcpWire.setServers(["127.0.0.1:" + tcpPort]);
    const tcpRecords = await tcpWire.resolve4("large.test", { ttl: true });
    if (tcpRecords.length !== 1 || tcpRecords[0].address !== "203.0.113.8" || tcpRecords[0].ttl !== 75) return 23;

    // Cancellation delivers once asynchronously and permits subsequent reuse
    let cancelCalls = 0;
    let cancelSync = true;
    const pendingCancel = wire.resolve4("timeout.test").then(
      () => { cancelCalls++; return "ok"; },
      (e: any) => { cancelCalls++; return cancelSync ? "sync" : e?.code; },
    );
    wire.cancel();
    cancelSync = false;
    if ((await pendingCancel) !== "ECANCELLED" || cancelCalls !== 1) return 24;
    if ((await wire.resolve4("cname.test")).join(",") !== "198.51.100.9") return 25;

    // Callback Resolver: async turn, TTL, cancel, reuse
    const cbResolver = new CallbackResolver({ timeout: 2000, tries: 1 });
    cbResolver.setServers(["127.0.0.1:" + udpPort]);
    let cbSync = true;
    const cbResult: any = await new Promise((resolve) => {
      cbResolver.resolve6("aaaa.test", { ttl: true }, (error, records) => {
        resolve({ sync: cbSync, error, records });
      });
      cbSync = false;
    });
    if (cbResult.sync || cbResult.error !== null || cbResult.records.length !== 3 || cbResult.records[0].address !== "2001:db8::1") return 26;

    let cbCancelCount = 0;
    let cbCancelSync = true;
    const cbCancelled: any = await new Promise((resolve) => {
      cbResolver.resolve4("timeout.test", (error: any) => {
        cbCancelCount++;
        resolve({ sync: cbCancelSync, code: error?.code });
      });
      cbResolver.cancel();
      cbCancelSync = false;
    });
    if (cbCancelled.sync || cbCancelled.code !== "ECANCELLED" || cbCancelCount !== 1) return 27;
    const cbReused: any = await new Promise((resolve) => {
      cbResolver.resolve("cname.test", "A", (error, records) => resolve({ error, records }));
    });
    if (cbReused.error !== null || cbReused.records.join(",") !== "198.51.100.9") return 28;

    // Default module-level setServers shared across dns and dns/promises
    setServers(["127.0.0.1:" + udpPort]);
    if (promises.getServers().join(",") !== "127.0.0.1:" + udpPort) return 29;
    const defaultResolved = await promises.resolve4("cname.test");
    if (defaultResolved.join(",") !== "198.51.100.9") return 30;
    const defaultCb: any = await new Promise((resolve) => {
      dns.resolve4("multi4.test", (error, records) => resolve({ error, records }));
    });
    if (defaultCb.error !== null || defaultCb.records.join(",") !== "192.0.2.7,192.0.2.8") return 31;

    // TXT & MX wire resolution: configured Promise & Callback resolvers, default resolvers,
    // generic resolve(), CNAME filtering, TCP fallback, cancel(), empty/bad answers.
    const txtRes = await wire.resolveTxt("txt.test");
    if (JSON.stringify(txtRes) !== '[["one","two"],["third"],[""]]') return 33;
    const txtGeneric = await wire.resolve("txt.test", "TXT");
    if (JSON.stringify(txtGeneric) !== '[["one","two"],["third"],[""]]') return 34;
    const txtBytes = await wire.resolveTxt("txt-bytes.test");
    if (
      txtBytes.length !== 1 ||
      txtBytes[0].length !== 1 ||
      txtBytes[0][0].length !== 4 ||
      txtBytes[0][0].charCodeAt(0) !== 0x61 ||
      txtBytes[0][0].charCodeAt(1) !== 0xc3 ||
      txtBytes[0][0].charCodeAt(2) !== 0xa9 ||
      txtBytes[0][0].charCodeAt(3) !== 0xff
    ) return 35;

    const mxRes = await wire.resolveMx("mx.test");
    if (
      mxRes.length !== 2 ||
      Object.keys(mxRes[0]).join(",") !== "exchange,priority,type" ||
      mxRes[0].exchange !== "mx2.mx.test" ||
      mxRes[0].priority !== 20 ||
      mxRes[0].type !== "MX" ||
      mxRes[1].exchange !== "Mail.mx.test" ||
      mxRes[1].priority !== 10 ||
      mxRes[1].type !== "MX"
    ) return 36;
    const mxGeneric: any = await wire.resolve("mx.test", "MX");
    if (JSON.stringify(mxGeneric) !== JSON.stringify(mxRes)) return 37;
    const nullMx = await wire.resolveMx("nullmx.test");
    if (JSON.stringify(nullMx) !== '[{"exchange":"","priority":0,"type":"MX"}]') return 38;

    // CNAME chain + unrelated owner filtering for TXT and MX
    if (JSON.stringify(await wire.resolveTxt("cname-txt.test")) !== '[["via-cname"]]') return 39;
    if (JSON.stringify(await wire.resolveMx("cname-mx.test")) !== '[{"exchange":"mail.target.test","priority":5,"type":"MX"}]') return 40;

    // Error shape & malformed RDATA for TXT and MX
    const expectDnsErr = async (p: Promise<unknown>, code: string, syscall: string, hostname?: string): Promise<boolean> => {
      try {
        await p;
        return false;
      } catch (e: any) {
        return e?.code === code && e?.syscall === syscall && e?.hostname === hostname;
      }
    };
    if (!(await expectDnsErr(wire.resolveTxt("nodata.test"), "ENODATA", "queryTxt", "nodata.test"))) return 41;
    if (!(await expectDnsErr(wire.resolveMx("nodata.test"), "ENODATA", "queryMx", "nodata.test"))) return 43;
    if (!(await expectDnsErr(wire.resolveTxt(""), "ENODATA", "queryTxt", undefined))) return 44;
    if (!(await expectDnsErr(wire.resolveMx(""), "ENODATA", "queryMx", undefined))) return 45;
    if (!(await expectDnsErr(wire.resolveTxt("a..b"), "EBADNAME", "queryTxt", "a..b"))) return 46;
    if (!(await expectDnsErr(wire.resolveMx("a..b"), "EBADNAME", "queryMx", "a..b"))) return 47;
    if (!(await expectDnsErr(wire.resolveTxt("txt-zero-rdata.test"), "EBADRESP", "queryTxt", "txt-zero-rdata.test"))) return 48;
    if (!(await expectDnsErr(wire.resolveTxt("txt-bad.test"), "EBADRESP", "queryTxt", "txt-bad.test"))) return 49;
    if (!(await expectDnsErr(wire.resolveMx("mx-bad.test"), "EBADRESP", "queryMx", "mx-bad.test"))) return 50;

    // TCP fallback for TXT and MX
    if (JSON.stringify(await tcpWire.resolveTxt("large.test")) !== '[["tcp","data"]]') return 51;
    if (JSON.stringify(await tcpWire.resolveMx("large.test")) !== '[{"exchange":"tcp.large.test","priority":15,"type":"MX"}]') return 52;

    // Cancellation for TXT and MX (Promise + Callback)
    const cancelTxt = wire.resolveTxt("timeout.test").then(() => "ok", (e: any) => e?.code + ":" + e?.syscall);
    const cancelMx = wire.resolveMx("timeout.test").then(() => "ok", (e: any) => e?.code + ":" + e?.syscall);
    wire.cancel();
    if ((await cancelTxt) !== "ECANCELLED:queryTxt" || (await cancelMx) !== "ECANCELLED:queryMx") return 53;

    // Configured CallbackResolver uses its own servers (not default)
    const cbTxt: any = await new Promise((resolve) => {
      cbResolver.resolveTxt("txt.test", (error, records) => resolve({ error, records }));
    });
    if (cbTxt.error !== null || JSON.stringify(cbTxt.records) !== '[["one","two"],["third"],[""]]') return 54;
    const cbMx: any = await new Promise((resolve) => {
      cbResolver.resolveMx("mx.test", (error, records) => resolve({ error, records }));
    });
    if (cbMx.error !== null || JSON.stringify(cbMx.records) !== JSON.stringify(mxRes)) return 55;
    const cbTxtGeneric: any = await new Promise((resolve) => {
      cbResolver.resolve("txt.test", "TXT", (error, records) => resolve({ error, records }));
    });
    if (cbTxtGeneric.error !== null || JSON.stringify(cbTxtGeneric.records) !== '[["one","two"],["third"],[""]]') return 56;
    const cbMxGeneric: any = await new Promise((resolve) => {
      cbResolver.resolve("mx.test", "MX", (error, records) => resolve({ error, records }));
    });
    if (cbMxGeneric.error !== null || JSON.stringify(cbMxGeneric.records) !== JSON.stringify(mxRes)) return 57;

    // Default module-level TXT & MX (both Promise and Callback, explicit and generic)
    if (JSON.stringify(await promises.resolveTxt("txt.test")) !== '[["one","two"],["third"],[""]]') return 58;
    if (JSON.stringify(await promises.resolveMx("mx.test")) !== JSON.stringify(mxRes)) return 59;
    if (JSON.stringify(await promises.resolve("txt.test", "TXT")) !== '[["one","two"],["third"],[""]]') return 60;
    if (JSON.stringify(await promises.resolve("mx.test", "MX")) !== JSON.stringify(mxRes)) return 61;
    const defCbTxt: any = await new Promise((resolve) => {
      dns.resolveTxt("txt.test", (error, records) => resolve({ error, records }));
    });
    if (defCbTxt.error !== null || JSON.stringify(defCbTxt.records) !== '[["one","two"],["third"],[""]]') return 62;
    const defCbMx: any = await new Promise((resolve) => {
      dns.resolveMx("mx.test", (error, records) => resolve({ error, records }));
    });
    if (defCbMx.error !== null || JSON.stringify(defCbMx.records) !== JSON.stringify(mxRes)) return 63;
    const defCbGenericMx: any = await new Promise((resolve) => {
      dns.resolve("mx.test", "MX", (error, records) => resolve({ error, records }));
    });
    if (defCbGenericMx.error !== null || JSON.stringify(defCbGenericMx.records) !== JSON.stringify(mxRes)) return 64;
  } finally {
    setServers(savedServers);
    const c1 = once(udp, "close"); udp.close();
    const c2 = once(decoy, "close"); decoy.close();
    const c3 = once(udpWithTcp, "close"); udpWithTcp.close();
    const c4 = once(tcpDns, "close"); tcpDns.close();
    await Promise.all([c1, c2, c3, c4]);
  }
  let dnsErr;
  try { await lookupAsync("nonexistent.invalid"); } catch (e) { dnsErr = e; }
  if (
    !dnsErr ||
    dnsErr.code !== "ENOTFOUND" ||
    dnsErr.errno !== -3008 ||
    dnsErr.syscall !== "getaddrinfo" ||
    dnsErr.hostname !== "nonexistent.invalid" ||
    dnsErr.message !== "getaddrinfo ENOTFOUND nonexistent.invalid"
  ) return 32;
  return 42;
}
`;

export const m4p1NetSource = `
import net, {
  createServer,
  connect,
  isIP,
  getDefaultAutoSelectFamily,
  setDefaultAutoSelectFamily,
  getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamilyAttemptTimeout,
} from "node:net";
import { get as httpGet, createServer as createHttpServer } from "node:http";
import { createSocket as createDgramSocket } from "node:dgram";
import { setDefaultResultOrder } from "node:dns";
import { lookup as lookupAsync } from "node:dns/promises";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { Writable } from "node:stream";
import { argv, pid } from "node:process";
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
  const path = argv[2] ?? ("/tmp/tint-net-" + pid + "-" + Math.random().toString(16).slice(2));
  if (!await testAddress({path})) return 4;
  const owner = createServer();
  owner.listen(0, "127.0.0.1");
  await once(owner, "listening");
  const endpoint = owner.address();
  const duplicate = createServer();
  const occupied = new Promise(resolve => duplicate.once("error", resolve));
  duplicate.listen(endpoint.port, endpoint.address);
  const occupiedErr = await occupied;
  if (
    occupiedErr.code !== "EADDRINUSE" ||
    !(occupiedErr.errno < 0) ||
    occupiedErr.syscall !== "listen" ||
    occupiedErr.address !== endpoint.address ||
    occupiedErr.port !== endpoint.port ||
    occupiedErr.message !== "listen EADDRINUSE: address already in use " + endpoint.address + ":" + endpoint.port
  ) return 5;
  const closed = once(owner, "close");
  owner.close();
  await closed;
  const refused = new Promise(resolve => connect(endpoint.port, endpoint.address).once("error", resolve));
  const refusedErr = await refused;
  if (
    refusedErr.code !== "ECONNREFUSED" ||
    !(refusedErr.errno < 0) ||
    refusedErr.syscall !== "connect" ||
    refusedErr.address !== endpoint.address ||
    refusedErr.port !== endpoint.port ||
    refusedErr.message !== "connect ECONNREFUSED " + endpoint.address + ":" + endpoint.port
  ) return 6;
  // Right-sized TCP read chunks (no 64 KiB backing pinning) + scratch isolation + timeout refresh.
  let smallPeer;
  const acceptedSmall = new Promise(resolve => { smallPeer = resolve; });
  const smallServer = createServer(socket => smallPeer(socket));
  smallServer.listen(0, "127.0.0.1");
  await once(smallServer, "listening");
  const smallEndpoint = smallServer.address();
  const smallClient = connect(smallEndpoint.port, smallEndpoint.address);
  const smallClientClosed = once(smallClient, "close");
  await once(smallClient, "connect");
  const peer = await acceptedSmall;
  let timeouts = 0;
  smallClient.setTimeout(80, () => { timeouts++; });
  const chunk1Promise = once(smallClient, "data");
  peer.write("hi!");
  const [chunk1] = await chunk1Promise;
  if (!Buffer.isBuffer(chunk1) || chunk1.length !== 3 || chunk1.buffer.byteLength !== 3 || chunk1.toString() !== "hi!") return 21;
  chunk1[0] = 0x58;
  await new Promise(resolve => setTimeout(resolve, 35));
  const chunk2Promise = once(smallClient, "data");
  peer.write("ok");
  const [chunk2] = await chunk2Promise;
  if (!Buffer.isBuffer(chunk2) || chunk2.length !== 2 || chunk2.buffer.byteLength !== 2 || chunk2.toString() !== "ok") return 22;
  if (timeouts !== 0) return 23;
  await new Promise(resolve => setTimeout(resolve, 130));
  if (timeouts !== 1) return 24;
  let disabledFires = 0;
  smallClient.setTimeout(35, () => { disabledFires++; });
  smallClient.setTimeout(0);
  await new Promise(resolve => setTimeout(resolve, 75));
  if (disabledFires !== 0) return 25;
  smallClient.destroy();
  peer.destroy();
  await smallClientClosed;
  const smallServerClosed = once(smallServer, "close");
  smallServer.close();
  await smallServerClosed;
  // Verify Socket instanceof Writable, once('data'), and read(n) after 'readable'
  class CustomWritable extends Writable {
    override _write(_chunk: unknown, _enc: string, cb: (error?: Error | null) => void): void { cb(); }
  }
  const probeServer = createServer(socket => {
    socket.once("data", chunk => {
      socket.end(Buffer.concat([Buffer.from("HDR:"), chunk]));
    });
  });
  probeServer.listen(0, "127.0.0.1");
  await once(probeServer, "listening");
  const probeAddr = probeServer.address();
  const probeClient = connect({ port: probeAddr.port, host: "127.0.0.1" });
  if (!(probeClient instanceof Writable) || (probeClient instanceof CustomWritable)) return 26;
  probeClient.write("body");
  let header = null;
  while (header === null) {
    await once(probeClient, "readable");
    header = probeClient.read(4);
  }
  let body = null;
  while (body === null) {
    body = probeClient.read(4);
    if (body === null) await once(probeClient, "readable");
  }
  probeClient.destroy();
  const probeClosed = once(probeServer, "close");
  probeServer.close();
  await probeClosed;
  if (header.toString() !== "HDR:" || body.toString() !== "body") return 27;

  // EADDRNOTAVAIL on listen(0, "10.255.255.1") omits port 0
  const unavail = createServer();
  const unavailErr = await new Promise(resolve => {
    unavail.once("error", resolve);
    unavail.listen(0, "10.255.255.1");
  });
  if (
    unavailErr.code !== "EADDRNOTAVAIL" ||
    !(unavailErr.errno < 0) ||
    unavailErr.syscall !== "listen" ||
    unavailErr.address !== "10.255.255.1" ||
    unavailErr.port !== undefined ||
    unavailErr.message !== "listen EADDRNOTAVAIL: address not available 10.255.255.1"
  ) return 7;

  // Unix connect ENOENT
  const missingSock = "/tmp/tint-does-not-exist-" + pid + ".sock";
  const enoentErr = await new Promise(resolve => connect(missingSock).once("error", resolve));
  if (
    enoentErr.code !== "ENOENT" ||
    !(enoentErr.errno < 0) ||
    enoentErr.syscall !== "connect" ||
    enoentErr.address !== missingSock ||
    enoentErr.port !== undefined ||
    enoentErr.message !== "connect ENOENT " + missingSock
  ) return 8;

  // ENOTFOUND via net.connect and http.get carries errno -3008, syscall, hostname
  const netNotFound = await new Promise(resolve => connect(80, "nonexistent.invalid").once("error", resolve));
  if (
    netNotFound.code !== "ENOTFOUND" ||
    netNotFound.errno !== -3008 ||
    netNotFound.syscall !== "getaddrinfo" ||
    netNotFound.hostname !== "nonexistent.invalid" ||
    netNotFound.message !== "getaddrinfo ENOTFOUND nonexistent.invalid"
  ) return 9;
  const httpNotFound = await new Promise(resolve => httpGet("http://nonexistent.invalid/").once("error", resolve));
  if (
    httpNotFound.code !== "ENOTFOUND" ||
    httpNotFound.errno !== -3008 ||
    httpNotFound.syscall !== "getaddrinfo" ||
    httpNotFound.hostname !== "nonexistent.invalid" ||
    httpNotFound.message !== "getaddrinfo ENOTFOUND nonexistent.invalid"
  ) return 10;

  // autoSelectFamily default getters/setters & clamping
  const origAuto = getDefaultAutoSelectFamily();
  const origTimeout = getDefaultAutoSelectFamilyAttemptTimeout();
  if (origAuto !== true || origTimeout < 10) return 11;
  setDefaultAutoSelectFamily(false);
  if (getDefaultAutoSelectFamily() !== false) return 12;
  setDefaultAutoSelectFamily(origAuto);
  setDefaultAutoSelectFamilyAttemptTimeout(5);
  if (getDefaultAutoSelectFamilyAttemptTimeout() !== 10) return 13;
  setDefaultAutoSelectFamilyAttemptTimeout(origTimeout);

  // localhost family fallback: 127.0.0.1 server + localhost client (net + http)
  const localhostAddrs = await lookupAsync("localhost", { all: true });
  const hasBothFamilies =
    localhostAddrs.some(a => a.family === 4) && localhostAddrs.some(a => a.family === 6);
  const v4Server = createServer(sock => { sock.on("error", () => {}); sock.end("v4"); });
  v4Server.listen(0, "127.0.0.1");
  await once(v4Server, "listening");
  const v4Port = v4Server.address().port;
  const attempts: string[] = [];
  const v4Client = connect(v4Port, "localhost");
  v4Client.on("connectionAttempt", (ip, p, fam) => attempts.push(ip + ":" + p + ":" + fam));
  await once(v4Client, "connect");
  if (v4Client.remoteAddress !== "127.0.0.1") return 14;
  if (hasBothFamilies && (attempts.length === 0 || !Array.isArray(v4Client.autoSelectFamilyAttemptedAddresses))) return 15;
  v4Client.destroy();

  // family: 6 fails fast with plain error against 127.0.0.1-only server
  if (hasBothFamilies) {
    const f6 = connect({ port: v4Port, host: "localhost", family: 6 });
    const f6Err = await new Promise(resolve => f6.once("error", resolve));
    if (f6Err instanceof AggregateError || f6Err.code !== "ECONNREFUSED" || f6.autoSelectFamilyAttemptedAddresses !== undefined) return 16;
    if (localhostAddrs[0].family === 6) {
      const noAuto = connect({ port: v4Port, host: "localhost", autoSelectFamily: false });
      const noAutoErr = await new Promise(resolve => noAuto.once("error", resolve));
      if (noAutoErr instanceof AggregateError || noAutoErr.code !== "ECONNREFUSED") return 17;
    }
  }
  const v4Closed = once(v4Server, "close");
  v4Server.close();
  await v4Closed;

  // All-refused localhost yields AggregateError when localhost has multiple addresses
  if (hasBothFamilies) {
    const allRefused = connect(v4Port, "localhost");
    const aggErr = await new Promise(resolve => allRefused.once("error", resolve));
    if (
      !(aggErr instanceof AggregateError) ||
      aggErr.code !== "ECONNREFUSED" ||
      aggErr.message !== "" ||
      !Array.isArray(aggErr.errors) ||
      aggErr.errors.length < 2
    ) return 18;
  }

  // HTTP localhost against 127.0.0.1 server
  const httpSrv = createHttpServer((_req, res) => res.end("local-http"));
  httpSrv.listen(0, "127.0.0.1");
  await once(httpSrv, "listening");
  const httpReq = httpGet("http://localhost:" + httpSrv.address().port, { agent: false });
  const [httpRes] = await once(httpReq, "response");
  let httpBody = "";
  httpRes.setEncoding("utf8");
  for await (const chunk of httpRes) httpBody += chunk;
  const httpClosed = once(httpSrv, "close");
  httpSrv.close();
  await httpClosed;
  if (httpBody !== "local-http") return 19;

  // ::1 server + localhost with ipv4first order still succeeds via fallback
  if (hasBothFamilies) {
    setDefaultResultOrder("ipv4first");
    try {
      const v6Server = createServer(sock => { sock.on("error", () => {}); sock.end("v6"); });
      v6Server.listen(0, "::1");
      await once(v6Server, "listening");
      const v6Port = v6Server.address().port;
      const v6Client = connect(v6Port, "localhost");
      await once(v6Client, "connect");
      if (v6Client.remoteAddress !== "::1") return 20;
      v6Client.destroy();
      const v6Closed = once(v6Server, "close");
      v6Server.close();
      await v6Closed;
    } finally {
      setDefaultResultOrder("verbatim");
    }
  }
  // Check F: new net.Server(connectionListener) overload
  {
    let directCalled = false;
    const directServer = new net.Server((sock) => {
      directCalled = true;
      sock.end();
    });
    directServer.listen(0, "127.0.0.1");
    await once(directServer, "listening");
    const directAddr = directServer.address();
    // Check D: server.address() and socket.address() key order
    if (
      JSON.stringify(directAddr) !==
      '{"address":"127.0.0.1","family":"IPv4","port":' + directAddr.port + "}"
    )
      return 30;
    const directClient = connect(directAddr.port, "127.0.0.1");
    directClient.resume();
    await once(directClient, "connect");
    if (
      JSON.stringify(directClient.address()) !==
      '{"address":"127.0.0.1","family":"IPv4","port":' +
        directClient.localPort +
        "}"
    )
      return 31;
    await once(directClient, "close");
    const directClosed = once(directServer, "close");
    directServer.close();
    await directClosed;
    if (!directCalled) return 32;
  }

  // Check E: server.close(cb) when not listening emits 'close' and passes ERR_SERVER_NOT_RUNNING
  {
    const idle = new net.Server();
    const order: string[] = [];
    idle.on("close", () => order.push("close-event"));
    const idleErr: any = await new Promise((resolve) => {
      idle.close((err) => {
        order.push("cb");
        resolve(err);
      });
    });
    if (
      !idleErr ||
      idleErr.code !== "ERR_SERVER_NOT_RUNNING" ||
      idleErr.message !== "Server is not running." ||
      order.join(",") !== "close-event,cb"
    )
      return 33;
    const idleNoCb = new net.Server();
    const noCbClosed = once(idleNoCb, "close");
    idleNoCb.close();
    await noCbClosed;
  }

  // Check G: server.listen({ host }) & port-range error messages
  {
    let hostOnlyErr: any;
    try {
      new net.Server().listen({ host: "127.0.0.1" });
    } catch (e) {
      hostOnlyErr = e;
    }
    if (
      !(hostOnlyErr instanceof TypeError) ||
      hostOnlyErr.code !== "ERR_INVALID_ARG_VALUE" ||
      hostOnlyErr.message !==
        "The argument 'options' must have the property \\"port\\" or \\"path\\". Received { host: '127.0.0.1' }"
    )
      return 34;

    let emptyOptsErr: any;
    try {
      new net.Server().listen({});
    } catch (e) {
      emptyOptsErr = e;
    }
    if (
      !(emptyOptsErr instanceof TypeError) ||
      emptyOptsErr.code !== "ERR_INVALID_ARG_VALUE" ||
      emptyOptsErr.message !==
        "The argument 'options' must have the property \\"port\\" or \\"path\\". Received {}"
    )
      return 35;

    let badPortNeg: any;
    try {
      new net.Server().listen({ port: -1 });
    } catch (e) {
      badPortNeg = e;
    }
    if (
      !(badPortNeg instanceof RangeError) ||
      badPortNeg.code !== "ERR_SOCKET_BAD_PORT" ||
      badPortNeg.message !==
        "options.port should be >= 0 and < 65536. Received type number (-1)."
    )
      return 36;

    let badPortHigh: any;
    try {
      new net.Server().listen({ port: 65536 });
    } catch (e) {
      badPortHigh = e;
    }
    if (
      !(badPortHigh instanceof RangeError) ||
      badPortHigh.code !== "ERR_SOCKET_BAD_PORT" ||
      badPortHigh.message !==
        "options.port should be >= 0 and < 65536. Received type number (65536)."
    )
      return 37;

    let badPortStr: any;
    try {
      new net.Server().listen({ port: "abc" });
    } catch (e) {
      badPortStr = e;
    }
    if (
      !(badPortStr instanceof RangeError) ||
      badPortStr.code !== "ERR_SOCKET_BAD_PORT" ||
      badPortStr.message !==
        "options.port should be >= 0 and < 65536. Received type string ('abc')."
    )
      return 38;

    let connectNoPort: any;
    try {
      connect({ host: "127.0.0.1" } as any);
    } catch (e) {
      connectNoPort = e;
    }
    if (
      !(connectNoPort instanceof TypeError) ||
      connectNoPort.code !== "ERR_MISSING_ARGS" ||
      connectNoPort.message !==
        'The "options" or "port" or "path" argument must be specified'
    )
      return 39;

    let connectBadPort: any;
    try {
      connect({ port: -1 });
    } catch (e) {
      connectBadPort = e;
    }
    if (
      !(connectBadPort instanceof RangeError) ||
      connectBadPort.code !== "ERR_SOCKET_BAD_PORT" ||
      connectBadPort.message !==
        "Port should be >= 0 and < 65536. Received type number (-1)."
    )
      return 40;
  }

  // Check T: 'drop' event payload on maxConnections
  {
    const dropServer = createServer(() => {});
    dropServer.maxConnections = 1;
    dropServer.listen(0, "127.0.0.1");
    await once(dropServer, "listening");
    const dropPort = dropServer.address().port;
    const c1 = connect(dropPort, "127.0.0.1");
    const [srvSock1] = await once(dropServer, "connection");
    const dropPromise = once(dropServer, "drop");
    const c2 = connect(dropPort, "127.0.0.1");
    c2.on("error", () => {});
    const [dropData] = await dropPromise;
    if (
      !dropData ||
      Object.keys(dropData).join(",") !==
        "localAddress,localPort,localFamily,remoteAddress,remotePort,remoteFamily" ||
      dropData.localAddress !== "127.0.0.1" ||
      dropData.localPort !== dropPort ||
      dropData.localFamily !== "IPv4" ||
      dropData.remoteAddress !== "127.0.0.1" ||
      typeof dropData.remotePort !== "number" ||
      dropData.remotePort <= 0 ||
      dropData.remoteFamily !== "IPv4"
    )
      return 41;
    c1.destroy();
    c2.destroy();
    srvSock1.destroy();
    const dropClosed = once(dropServer, "close");
    dropServer.close();
    await dropClosed;
  }

  // Check Q: dgram address() and rinfo key order + ERR_SOCKET_BAD_PORT
  {
    const u = createDgramSocket("udp4");
    u.bind(0, "127.0.0.1");
    await once(u, "listening");
    const uAddr = u.address();
    if (
      JSON.stringify(uAddr) !==
      '{"address":"127.0.0.1","family":"IPv4","port":' + uAddr.port + "}"
    )
      return 43;
    const msgP = once(u, "message");
    u.send("test", uAddr.port, "127.0.0.1");
    const [, rinfo] = await msgP;
    if (
      JSON.stringify(rinfo) !==
      '{"address":"127.0.0.1","family":"IPv4","port":' +
        uAddr.port +
        ',"size":4}'
    )
      return 44;
    let dgramPortErr: any;
    try {
      u.send("hi", 0, "127.0.0.1");
    } catch (e) {
      dgramPortErr = e;
    }
    if (
      !(dgramPortErr instanceof RangeError) ||
      dgramPortErr.code !== "ERR_SOCKET_BAD_PORT" ||
      dgramPortErr.message !==
        "Port should be > 0 and < 65536. Received type number (0)."
    )
      return 45;
    const uClosed = once(u, "close");
    u.close();
    await uClosed;
  }

  // Check S: fresh readyState, destroySoon(), resetAndDestroy() (unconnected, destroyed, connected RST)
  {
    const fresh = new net.Socket();
    if (
      fresh.readyState !== "open" ||
      typeof fresh.destroySoon !== "function" ||
      typeof fresh.resetAndDestroy !== "function" ||
      typeof net.getDefaultAutoSelectFamily !== "function"
    )
      return 46;
    const freshErrP = new Promise<any>((resolve) =>
      fresh.once("error", resolve),
    );
    const freshCloseP = new Promise<void>((resolve) =>
      fresh.once("close", () => resolve()),
    );
    const resetRet = fresh.resetAndDestroy();
    const freshErr = await freshErrP;
    await freshCloseP;
    if (
      resetRet !== fresh ||
      !fresh.destroyed ||
      fresh.readyState !== "closed" ||
      freshErr?.code !== "ERR_SOCKET_CLOSED" ||
      freshErr?.message !== "Socket is closed"
    )
      return 47;
    // resetAndDestroy on already-destroyed socket is a no-op returning this
    let extraErr = false;
    fresh.on("error", () => {
      extraErr = true;
    });
    if (fresh.resetAndDestroy() !== fresh) return 48;
    await new Promise((r) => setTimeout(r, 15));
    if (extraErr) return 49;

    // destroySoon() on fresh socket
    const soonFresh = new net.Socket();
    const soonFreshClosed = once(soonFresh, "close");
    if (soonFresh.destroySoon() !== undefined) return 50;
    await soonFreshClosed;
    if (!soonFresh.destroyed) return 51;

    // destroySoon() on connected socket flushes writes before destroying
    let soonReceived = "";
    let resolveSoonEnd!: () => void;
    const soonServerEnded = new Promise<void>((resolve) => {
      resolveSoonEnd = resolve;
    });
    const soonServer = createServer((sock) => {
      sock.on("data", (d) => {
        soonReceived += d.toString();
      });
      sock.on("end", () => {
        resolveSoonEnd();
      });
    });
    soonServer.listen(0, "127.0.0.1");
    await once(soonServer, "listening");
    const soonClient = connect(soonServer.address().port, "127.0.0.1");
    await once(soonClient, "connect");
    soonClient.write("flush-me");
    soonClient.destroySoon();
    await Promise.all([once(soonClient, "close"), soonServerEnded]);
    const soonServerClosed = once(soonServer, "close");
    soonServer.close();
    await soonServerClosed;
    if (!soonClient.destroyed || !soonClient.writableFinished || soonReceived !== "flush-me")
      return 52;

    // resetAndDestroy() on connected socket sends TCP RST -> peer sees ECONNRESET
    let rstRetOk = false;
    const rstServer = createServer((sock) => {
      sock.on("data", () => {
        rstRetOk = sock.resetAndDestroy() === sock;
      });
    });
    rstServer.listen(0, "127.0.0.1");
    await once(rstServer, "listening");
    const rstClient = connect(rstServer.address().port, "127.0.0.1");
    const peerErrP = new Promise<any>((resolve) =>
      rstClient.once("error", resolve),
    );
    rstClient.write("trigger-rst");
    const peerErr = await peerErrP;
    rstClient.destroy();
    const rstServerClosed = once(rstServer, "close");
    rstServer.close();
    await rstServerClosed;
    if (!rstRetOk || peerErr?.code !== "ECONNRESET") return 53;
  }

  const unreferenced = createServer().unref().listen(0, "127.0.0.1");
  await once(unreferenced, "listening");
  return 42;
}
`;

export const m4p1TypedSource = `
import { Resolver as CallbackResolver } from "node:dns";
import { lookup, Resolver, type MxRecord } from "node:dns/promises";
import { createSocket } from "node:dgram";
import { Buffer } from "node:buffer";
import { once } from "node:events";

export async function run(): Promise<number> {
  const host: string = "::1";
  const answer: { address: string; family: number } = await lookup(host, 6);
  if (answer.family !== 6 || answer.address !== host) return 2;

  const server = createSocket("udp4");
  server.on("message", (query: Uint8Array, peer: { address: string; port: number }) => {
    let origin = 12;
    while (query[origin]) origin += 1 + query[origin];
    const type = ((query[origin + 1] ?? 0) << 8) | (query[origin + 2] ?? 0);
    const txt1 = Buffer.from([3, 111, 110, 101, 3, 116, 119, 111]);
    const txt2 = Buffer.from([5, 116, 104, 105, 114, 100]);
    const mx = Buffer.from([0, 10, 4, 109, 97, 105, 108, 0xc0, 12]);
    const records: Uint8Array[] = type === 16 ? [txt1, txt2] : type === 15 ? [mx] : [];
    const header = Buffer.from([query[0] ?? 0, query[1] ?? 0, 0x81, 0x80, 0, 1, 0, records.length, 0, 0, 0, 0]);
    const answers = records.map((data: Uint8Array) =>
      Buffer.concat([Buffer.from([0xc0, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, data.length]), data]),
    );
    server.send(Buffer.concat([header, query.subarray(12, origin + 5), ...answers]), peer.port, peer.address);
  });
  server.bind(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const port: number = (server.address() as { port: number }).port;
    const servers: string[] = ["127.0.0.1:" + String(port)];
    const promiseResolver = new Resolver({ timeout: 500, tries: 1 });
    promiseResolver.setServers(servers);
    const cbResolver = new CallbackResolver({ timeout: 500, tries: 1 });
    cbResolver.setServers(servers);

    const txt: string[][] = await promiseResolver.resolveTxt("audit.test");
    if (txt.length !== 2 || txt[0]?.join(",") !== "one,two" || txt[1]?.join(",") !== "third") return 3;
    const txtViaResolve: string[][] = await promiseResolver.resolve("audit.test", "TXT");
    if (txtViaResolve.length !== 2 || txtViaResolve[0]?.[0] !== "one") return 4;

    const mx: MxRecord[] = await promiseResolver.resolveMx("audit.test");
    if (mx.length !== 1 || mx[0]?.priority !== 10 || mx[0]?.exchange !== "mail.audit.test" || mx[0]?.type !== "MX") return 5;
    const mxViaResolve: MxRecord[] = await promiseResolver.resolve("audit.test", "MX");
    if (mxViaResolve.length !== 1 || mxViaResolve[0]?.exchange !== "mail.audit.test") return 6;

    const cbMx: MxRecord[] = await new Promise<MxRecord[]>((resolve, reject) => {
      cbResolver.resolveMx("audit.test", (err: Error | null, rows: MxRecord[]) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
    if (cbMx.length !== 1 || cbMx[0]?.priority !== 10 || cbMx[0]?.exchange !== "mail.audit.test" || cbMx[0]?.type !== "MX") return 7;

    const cbTxt: string[][] = await new Promise<string[][]>((resolve, reject) => {
      cbResolver.resolve("audit.test", "TXT", (err: Error | null, rows: string[][]) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
    if (cbTxt.length !== 2 || cbTxt[1]?.[0] !== "third") return 8;
    return 42;
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}
`;

export const m4p2HttpMixedSource = `
import http, { Agent, createServer, get, request, validateHeaderName, validateHeaderValue } from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import { once } from "node:events";
import { Buffer } from "node:buffer";
import { Writable } from "node:stream";

async function wire(port: number, request: string): Promise<string> {
  const socket = connect({ host: "127.0.0.1", port });
  socket.setEncoding("utf8");
  let output = "";
  socket.on("data", chunk => { output += chunk; });
  const ended = once(socket, "end");
  socket.write(request);
  await ended;
  return output;
}

export async function run(): Promise<number> {
  if (http.request !== request || (await import("node:http")).Agent !== Agent) return 1;
  let code = "";
  try { validateHeaderName("bad name"); } catch (error) { code = error.code; }
  if (code !== "ERR_INVALID_HTTP_TOKEN") return 2;
  try { validateHeaderValue("x", "line\\r\\n"); } catch (error) { code = error.code; }
  if (code !== "ERR_INVALID_CHAR") return 3;
  const server = createServer((req, res) => {
    if (req.url === "/headers") res.end(req.headers["x-value"] + "|" + req.headers.cookie);
    else if (req.url === "/head") { res.setHeader("Content-Length", "99"); res.end("ignored"); }
    else if (req.url === "/empty") { res.statusCode = 204; res.end("ignored"); }
    else if (req.url === "/once-data") {
      req.once("data", chunk => { res.end("got:" + chunk.toString()); });
    }
    else {
      let size = 0;
      req.on("data", chunk => { size += chunk.length; });
      req.on("end", () => {
        res.setHeader("Set-Cookie", ["a=1", "b=2"]);
        res.setHeader("Trailer", "X-Size");
        res.writeEarlyHints({ link: "</style.css>; rel=preload; as=style" });
        res.write("hello");
        res.addTrailers({ "X-Size": String(size) });
        res.end(" world");
      });
    }
  });
  server.on("checkContinue", (req, res) => {
    res.writeContinue();
    server.emit("request", req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    socket.end("HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: tint\\r\\n\\r\\n" + head.toString());
  });
  server.on("connect", (req, socket, head) => {
    socket.end("HTTP/1.1 200 Connection Established\\r\\n\\r\\n" + req.url + head.toString());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port: number = server.address().port;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const options = { host: "127.0.0.1", port, agent };
  const aborter = new AbortController();
  const aborted = request({ ...options, signal: aborter.signal });
  const abortion = once(aborted, "error");
  aborter.abort("test");
  if ((await abortion)[0].code !== "ABORT_ERR") return 4;
  const req = request({ ...options, method: "POST", headers: { Expect: "100-continue" } });
  const response = once(req, "response");
  const continuing = once(req, "continue");
  const information: number[] = [];
  req.on("information", info => { information.push(info.statusCode); });
  req.flushHeaders();
  await continuing;
  const part = Buffer.alloc(32768, 65);
  for (let index = 0; index < 8; index++) {
    if (!req.write(part)) await once(req, "drain");
  }
  req.end();
  const [message] = await response;
  let data = "";
  message.setEncoding("utf8");
  for await (const chunk of message) data += chunk;
  if (data !== "hello world" || message.trailers["x-size"] !== String(part.length * 8)) return 5;
  if (message.headers["set-cookie"].join(";") !== "a=1;b=2" || information.join(",") !== "100,103") return 6;
  const first = req.socket;
  for (const [path, method, status] of [["/head", "HEAD", 200], ["/empty", "GET", 204]]) {
    const next = get({ ...options, path, method });
    const [value] = await once(next, "response");
    let bytes = 0;
    for await (const chunk of value) bytes += chunk.length;
    if (next.socket !== first || !next.reusedSocket || value.statusCode !== status || bytes !== 0) return 7;
  }
  const upgraded = request({ ...options, headers: { Connection: "Upgrade", Upgrade: "tint" } });
  const handoff = once(upgraded, "upgrade");
  upgraded.end();
  const [switching, socket] = await handoff;
  if (switching.statusCode !== 101) return 8;
  socket.destroy();
  const tunnel = request({ ...options, method: "CONNECT", path: "local:80" });
  const tunnelReady = once(tunnel, "connect");
  tunnel.end();
  const [established, tunneled] = await tunnelReady;
  if (established.statusCode !== 200) return 9;
  tunneled.destroy();
  const bad = await wire(port, "GET / HTTP/1.1\\r\\nHost: localhost\\r\\nBad Header: x\\r\\n\\r\\n");
  if (!bad.startsWith("HTTP/1.1 400")) return 10;
  const ambiguous = await wire(port, "POST / HTTP/1.1\\r\\nHost: localhost\\r\\nTransfer-Encoding: chunked\\r\\nContent-Length: 0\\r\\n\\r\\n");
  if (!ambiguous.startsWith("HTTP/1.1 400")) return 11;
  const pipelined = await wire(port,
    "GET /headers HTTP/1.1\\r\\nHost: localhost\\r\\nX-Value: first\\r\\nx-value: second\\r\\nCookie: a=1\\r\\nCookie: b=2\\r\\n\\r\\n" +
    "GET /empty HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n");
  const valueAt = pipelined.indexOf("first, second|a=1; b=2");
  if (valueAt < 0 || pipelined.indexOf("HTTP/1.1 204") < valueAt) return 12;
  const oversized = await wire(port, "GET / HTTP/1.1\\r\\nHost: localhost\\r\\nX-Large: " + "a".repeat(20000) + "\\r\\n\\r\\n");
  if (!oversized.startsWith("HTTP/1.1 431")) return 13;
  const onceReq = request({ ...options, path: "/once-data", method: "POST" });
  const onceRespPromise = once(onceReq, "response");
  onceReq.end("ping");
  const [onceResp] = await onceRespPromise;
  const onceEnded = once(onceResp, "end");
  const onceBody = await new Promise<string>(resolve => {
    onceResp.once("data", chunk => resolve(chunk.toString()));
  });
  await onceEnded;
  if (onceBody !== "got:ping") return 14;
  agent.destroy();
  const closed = once(server, "close");
  server.close();
  await closed;
  const parity = await checkHttpParity();
  if (parity !== 0) return parity;
  return 42;
}

async function checkHttpParity(): Promise<number> {
  const isNode24 =
    typeof process !== "undefined" &&
    typeof process.versions?.node === "string" &&
    process.versions.node.startsWith("24.");
  // H1, H3, H4, H9, H24: headers proto, implicit headers, ERR_HTTP_HEADERS_SENT, close ordering, leading CRLF/LF.
  let h1Ok = false;
  let h3Ok = false;
  let h4Ok = false;
  const h9Events: string[] = [];
  let h9FinishOk = false;
  let h9CloseOk = false;
  let keepAliveCloses = 0;
  let activeMode = "";
  const srv = createServer((req, res) => {
    if (req.url === "/h1-h3-h4") {
      h1Ok =
        Object.getPrototypeOf(req.headers) === Object.prototype &&
        typeof req.headers.hasOwnProperty === "function" &&
        req.headers.hasOwnProperty("host") === true &&
        (isNode24 || Object.getPrototypeOf(req.headersDistinct) === null) &&
        Object.getPrototypeOf(res.getHeaders()) === null;
      res.setHeader("X-A", ["1", "2"]);
      res.end("hello", () => {
        h3Ok =
          res.getHeaderNames().join(",") === "x-a" &&
          res.getHeader("content-length") === undefined &&
          res.getHeader("date") === undefined &&
          res.getHeader("connection") === undefined &&
          res.getHeader("keep-alive") === undefined;
        const msgs: string[] = [];
        for (const fn of [
          () => res.setHeader("X-B", "1"),
          () => res.removeHeader("X-A"),
          () => res.appendHeader("X-A", "3"),
          () => res.writeHead(200),
        ]) {
          try { fn(); } catch (e) { msgs.push(e.code + ":" + e.message); }
        }
        h4Ok =
          msgs[0] === "ERR_HTTP_HEADERS_SENT:Cannot set headers after they are sent to the client" &&
          msgs[1] === "ERR_HTTP_HEADERS_SENT:Cannot remove headers after they are sent to the client" &&
          msgs[2] === "ERR_HTTP_HEADERS_SENT:Cannot append headers after they are sent to the client" &&
          msgs[3] === "ERR_HTTP_HEADERS_SENT:Cannot write headers after they are sent to the client";
      });
    } else if (req.url === "/close-header") {
      res.setHeader("Connection", "close");
      res.end("bye");
    } else if (req.url === "/h9") {
      req.on("end", () => h9Events.push("s-req-end"));
      req.on("close", () => h9Events.push("s-req-close"));
      res.on("finish", () => {
        h9FinishOk = res.socket === null && !res.destroyed && !res.closed;
        h9Events.push("s-res-finish");
      });
      res.on("close", () => {
        h9CloseOk = res.socket === null && res.destroyed && res.closed;
        h9Events.push("s-res-close");
      });
      req.resume();
      setTimeout(() => res.end("x"), 10);
    } else if (req.url === "/ka") {
      res.on("close", () => { keepAliveCloses++; });
      res.end("ok");
    } else if (req.url === "/a" || req.url === "/b" || req.url === "/lf") {
      req.resume();
      req.on("end", () => res.end("u=" + req.url));
    } else if (req.url === "/expect-ok") {
      h9Events.push("s-expect");
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (d) => { body += d; });
      req.on("end", () => res.end(body));
    } else if (req.url === "/hang") {
      req.resume();
      // Intentionally never respond for H17 timeout/abort checks.
    } else if (activeMode === "h22-with-err" || activeMode === "h22-no-err") {
      req.on("data", () => h9Events.push("data"));
      req.on("aborted", () => h9Events.push("aborted"));
      if (activeMode === "h22-with-err") {
        req.on("error", (e) => h9Events.push("error:" + e.code + ":" + e.message));
      }
      req.on("close", () => h9Events.push("req-close"));
      res.on("close", () => h9Events.push("res-close"));
    } else {
      res.end("default");
    }
  });
  srv.on("checkContinue", (req, res) => {
    if (req.url === "/expect-417") {
      res.writeHead(417);
      res.end("rejected");
    } else {
      res.writeContinue();
      srv.emit("request", req, res);
    }
  });
  let serverLateGot = "";
  let serverLateDone: (() => void) | undefined;
  let serverPipeGot = "";
  let serverPipeDone: (() => void) | undefined;
  let connectLateGot = "";
  let connectLateDone: (() => void) | undefined;
  srv.on("upgrade", (req, socket, head) => {
    if (req.url === "/late-server") {
      serverLateGot += "head(" + head.length + ")";
      socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: x\\r\\nConnection: Upgrade\\r\\n\\r\\n");
      setTimeout(() => {
        socket.on("data", (d) => { serverLateGot += d.toString(); });
        socket.on("end", () => { socket.end(); serverLateDone?.(); });
      }, 60);
    } else if (req.url === "/late-client") {
      socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: x\\r\\nConnection: Upgrade\\r\\n\\r\\n");
      setTimeout(() => {
        socket.end("from-server");
      }, 10);
    } else if (req.url === "/late-pipe") {
      socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: x\\r\\nConnection: Upgrade\\r\\n\\r\\n");
      setTimeout(() => {
        const sink = new Writable({
          write(chunk, _enc, done) {
            serverPipeGot += Buffer.from(chunk).toString("utf8");
            done();
          },
        });
        sink.on("finish", () => { socket.end(); serverPipeDone?.(); });
        socket.pipe(sink);
      }, 60);
    }
  });
  srv.on("connect", (_req, socket, head) => {
    connectLateGot += "head(" + head.length + ")";
    socket.write("HTTP/1.1 200 Connection Established\\r\\n\\r\\n");
    setTimeout(() => {
      socket.on("data", (d) => { connectLateGot += d.toString(); });
      socket.on("end", () => { socket.end(); connectLateDone?.(); });
    }, 60);
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port: number = srv.address().port;
  let result = 0;
  try {
    result = await runSrvChecks();
  } finally {
    const srvClosed = once(srv, "close");
    srv.close();
    srv.closeAllConnections();
    await srvClosed;
  }
  if (result !== 0) return result;
  return await runRawChecks();

  async function runSrvChecks(): Promise<number> {

  // Run H1/H3/H4
  {
    const req = get({ host: "127.0.0.1", port, path: "/h1-h3-h4", agent: false });
    const [res] = await once(req, "response");
    if (Object.getPrototypeOf(res.headers) !== Object.prototype) return 20;
    if (typeof res.headers.hasOwnProperty !== "function") return 21;
    if (!isNode24 && Object.getPrototypeOf(res.headersDistinct) !== null) return 22;
    let body = "";
    res.setEncoding("utf8");
    for await (const c of res) body += c;
    if (Object.getPrototypeOf(res.trailers) !== Object.prototype) return 23;
    if (!isNode24 && Object.getPrototypeOf(res.trailersDistinct) !== null) return 24;
    if (body !== "hello" || !h1Ok || !h3Ok || !h4Ok) return 25;
  }

  // Connection: close must omit Keep-Alive header on the wire
  {
    const raw = await wire(port, "GET /close-header HTTP/1.1\\r\\nHost: localhost\\r\\n\\r\\n");
    if (/keep-alive:/i.test(raw) || !/connection: close/i.test(raw) || !raw.endsWith("bye")) return 26;
  }

  // H9: non-keep-alive event order + ServerResponse close + req.destroy() after completion is no-op
  {
    h9Events.length = 0;
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/h9",
      method: "POST",
      agent: new Agent({ keepAlive: false }),
    });
    let reqCloseCount = 0;
    req.on("socket", () => h9Events.push("c-req-socket"));
    req.on("finish", () => h9Events.push("c-req-finish"));
    req.on("close", () => { reqCloseCount++; h9Events.push("c-req-close"); });
    const closed = once(req, "close");
    req.on("response", (res) => {
      h9Events.push("c-response");
      res.on("end", () => h9Events.push("c-res-end"));
      res.on("close", () => h9Events.push("c-res-close"));
      res.resume();
    });
    req.end("hi");
    await closed;
    await new Promise((r) => setTimeout(r, 20));
    if (!req.destroyed || !req.closed) return 27;
    req.destroy();
    await new Promise((r) => setTimeout(r, 15));
    if (reqCloseCount !== 1) return 28;
    if (!h9FinishOk || !h9CloseOk) return 29;
    const iResFinish = h9Events.indexOf("s-res-finish");
    const iResClose = h9Events.indexOf("s-res-close");
    const iClientResEnd = h9Events.indexOf("c-res-end");
    const iClientResClose = h9Events.indexOf("c-res-close");
    const iClientReqClose = h9Events.indexOf("c-req-close");
    if (
      iResFinish < 0 ||
      iResClose < 0 ||
      iResClose < iResFinish ||
      iClientResEnd < 0 ||
      iClientResClose < 0 ||
      iClientReqClose < 0 ||
      !(iClientResEnd < iClientResClose && iClientResClose < iClientReqClose)
    )
      return 30;
  }

  // H9 keep-alive variant: two requests on one socket, each ServerResponse emits close once
  {
    keepAliveCloses = 0;
    const ka = new Agent({ keepAlive: true, maxSockets: 1 });
    let firstSocket: unknown;
    for (let i = 0; i < 2; i++) {
      const req = get({ host: "127.0.0.1", port, path: "/ka", agent: ka });
      const [res] = await once(req, "response");
      if (i === 0) firstSocket = req.socket;
      else if (req.socket !== firstSocket || !req.reusedSocket) return 31;
      res.resume();
      await once(req, "close");
    }
    await new Promise((r) => setTimeout(r, 20));
    ka.destroy();
    if (keepAliveCloses !== 2) return 32;
  }

  // H13: Expect: 100-continue without flushHeaders(), 417 rejection without body, and immediate req.end()
  {
    h9Events.length = 0;
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/expect-ok",
      method: "PUT",
      headers: { Expect: "100-continue", "Content-Length": 4 },
      agent: false,
    });
    if (!req.headersSent) return 33;
    let sentCode = "";
    try { req.setHeader("X-Late", "1"); } catch (e) { sentCode = e.code; }
    if (sentCode !== "ERR_HTTP_HEADERS_SENT") return 34;
    req.on("continue", () => {
      h9Events.push("c-continue");
      req.end("data");
    });
    const [res] = await once(req, "response");
    let body = "";
    res.setEncoding("utf8");
    for await (const c of res) body += c;
    h9Events.push("body:" + body);
    if (h9Events.join(",") !== "s-expect,c-continue,body:data") return 35;

    // 417 rejection without writing body
    let sawContinue = false;
    const req417 = request({
      host: "127.0.0.1",
      port,
      path: "/expect-417",
      method: "PUT",
      headers: { Expect: "100-continue", "Content-Length": 4 },
      agent: false,
    });
    req417.on("continue", () => { sawContinue = true; });
    const [res417] = await once(req417, "response");
    let b417 = "";
    res417.setEncoding("utf8");
    for await (const c of res417) b417 += c;
    if (sawContinue || res417.statusCode !== 417 || b417 !== "rejected") return 36;

    // Chunked Expect with immediate req.end() before continue
    const reqFast = request({
      host: "127.0.0.1",
      port,
      path: "/expect-ok",
      method: "PUT",
      headers: { Expect: "100-continue" },
      agent: false,
    });
    reqFast.end("fast");
    const [resFast] = await once(reqFast, "response");
    let bFast = "";
    resFast.setEncoding("utf8");
    for await (const c of resFast) bFast += c;
    if (bFast !== "fast") return 37;
  }

  // H15: Upgrade late server listener, late client listener, late pipe(), and CONNECT late listener
  {
    const done1 = new Promise<void>((r) => { serverLateDone = r; });
    const u1 = request({ host: "127.0.0.1", port, path: "/late-server", headers: { Connection: "Upgrade", Upgrade: "x" }, agent: false });
    u1.end();
    const [, s1] = await once(u1, "upgrade");
    s1.end("after-upgrade");
    s1.resume();
    await done1;
    if (serverLateGot !== "head(0)after-upgrade") return 38;

    const u2 = request({ host: "127.0.0.1", port, path: "/late-client", headers: { Connection: "Upgrade", Upgrade: "x" }, agent: false });
    u2.end();
    const [, s2, head2] = await once(u2, "upgrade");
    let clientLateGot = head2.toString("utf8");
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        s2.on("data", (d) => { clientLateGot += d.toString("utf8"); });
        s2.on("end", () => { s2.end(); resolve(); });
      }, 60);
    });
    if (clientLateGot !== "from-server") return 39;

    const done3 = new Promise<void>((r) => { serverPipeDone = r; });
    const u3 = request({ host: "127.0.0.1", port, path: "/late-pipe", headers: { Connection: "Upgrade", Upgrade: "x" }, agent: false });
    u3.end();
    const [, s3] = await once(u3, "upgrade");
    s3.end("piped-payload");
    s3.resume();
    await done3;
    if (serverPipeGot !== "piped-payload") return 40;

    const done4 = new Promise<void>((r) => { connectLateDone = r; });
    const c1 = request({ host: "127.0.0.1", port, method: "CONNECT", path: "example:80", agent: false });
    c1.end();
    const [, cs1] = await once(c1, "connect");
    cs1.end("tunnel-data");
    cs1.resume();
    await done4;
    if (connectLateGot !== "head(0)tunnel-data") return 41;
  }

  // H17: req.destroy() before response emits ECONNRESET socket hang up; req.abort() stays silent
  {
    const ev: string[] = [];
    const req = get({ host: "127.0.0.1", port, path: "/hang", agent: false });
    req.setTimeout(40, () => { ev.push("timeout-cb"); req.destroy(); });
    req.on("timeout", () => ev.push("timeout-ev"));
    req.on("error", (e) => ev.push("error:" + e.code + ":" + e.message));
    await new Promise<void>((r) => {
      req.once("close", () => { ev.push("close"); r(); });
    });
    if (ev.join(",") !== "timeout-cb,timeout-ev,error:ECONNRESET:socket hang up,close") return 43;

    const evAbort: string[] = [];
    const req2 = get({ host: "127.0.0.1", port, path: "/hang", agent: false });
    req2.on("abort", () => evAbort.push("abort"));
    req2.on("error", (e) => evAbort.push("error:" + e.code));
    const closed2 = new Promise<void>((r) => {
      req2.once("close", () => { evAbort.push("close"); r(); });
    });
    setTimeout(() => req2.abort(), 20);
    await closed2;
    await new Promise((r) => setTimeout(r, 20));
    if (evAbort.includes("error:") || !evAbort.includes("abort") || !evAbort.includes("close")) return 44;
  }

  // H22: Server premature client abort mid-body (with and without req error listener)
  {
    for (const mode of ["h22-with-err", "h22-no-err"]) {
      activeMode = mode;
      h9Events.length = 0;
      const sock = connect({ host: "127.0.0.1", port });
      await once(sock, "connect");
      sock.write("POST /h22 HTTP/1.1\\r\\nHost: localhost\\r\\nContent-Length: 100\\r\\n\\r\\n0123456789");
      await new Promise((r) => setTimeout(r, 30));
      sock.destroy();
      await new Promise((r) => setTimeout(r, 60));
      const expected =
        mode === "h22-with-err"
          ? "data,aborted,res-close,error:ECONNRESET:aborted,req-close"
          : "data,aborted,res-close,req-close";
      if (h9Events.join(",") !== expected) return mode === "h22-with-err" ? 45 : 46;
    }
    activeMode = "";
  }

  // H24: Leading CRLF and bare LF before request line
  {
    const crlf = await wire(
      port,
      "POST /a HTTP/1.1\\r\\nHost: localhost\\r\\nContent-Length: 1\\r\\n\\r\\nz\\r\\nGET /b HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n",
    );
    const ia = crlf.indexOf("u=/a");
    const ib = crlf.indexOf("u=/b");
    if (ia < 0 || ib < ia) return 47;
    const lf = await wire(port, "\\nGET /lf HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n");
    if (!lf.includes("u=/lf")) return 48;
  }

  return 0;
  }

  async function runRawChecks(): Promise<number> {
  // H10 & H20: Truncated Content-Length & chunked responses (with & without error listeners) + protocol error
  let rawMode = "";
  const rawSrv = createNetServer((socket) => {
    let sent = false;
    socket.on("data", () => {
      if (sent) return;
      sent = true;
      if (rawMode === "trunc-cl") {
        socket.write("HTTP/1.1 200 OK\\r\\nContent-Length: 10\\r\\n\\r\\n12345", () => {
          setTimeout(() => socket.destroy(), 15);
        });
      } else if (rawMode === "trunc-chunked") {
        socket.write("HTTP/1.1 200 OK\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n5\\r\\n12345\\r\\n", () => {
          setTimeout(() => socket.destroy(), 15);
        });
      } else if (rawMode === "bad-proto") {
        socket.end("NOTHTTP\\r\\n\\r\\n");
      }
    });
  });
  rawSrv.listen(0, "127.0.0.1");
  await once(rawSrv, "listening");
  const rawPort: number = rawSrv.address().port;
  try {
  for (const mode of ["trunc-cl", "trunc-chunked"]) {
    // With listeners (H10)
    rawMode = mode;
    const ev: string[] = [];
    const req = get({ host: "127.0.0.1", port: rawPort, agent: false });
    req.on("error", (e) => ev.push("req-error:" + e.code));
    req.on("close", () => ev.push("req-close"));
    const [res] = await once(req, "response");
    res.on("data", () => ev.push("res-data"));
    res.on("aborted", () => ev.push("res-aborted"));
    res.on("error", (e) => ev.push("res-error:" + e.code + ":" + e.message));
    const resClosed = new Promise<void>((r) => {
      res.once("close", () => { ev.push("res-close"); r(); });
    });
    await resClosed;
    await new Promise((r) => setTimeout(r, 15));
    if (ev.join(",") !== "res-data,res-aborted,req-close,res-error:ECONNRESET:aborted,res-close")
      return mode === "trunc-cl" ? 49 : 50;

    // Without ANY error listeners (H20) — must survive!
    const ev2: string[] = [];
    const req2 = get({ host: "127.0.0.1", port: rawPort, agent: false });
    const [res2] = await once(req2, "response");
    res2.on("data", () => ev2.push("res-data"));
    res2.on("aborted", () => ev2.push("res-aborted"));
    const resClosed2 = new Promise<void>((r) => {
      res2.once("close", () => { ev2.push("res-close"); r(); });
    });
    await resClosed2;
    await new Promise((r) => setTimeout(r, 15));
    if (ev2.join(",") !== "res-data,res-aborted,res-close")
      return mode === "trunc-cl" ? 51 : 52;
  }

  // Real protocol error on response head stays on req with HPE_* + bytesParsed + rawPacket
  {
    rawMode = "bad-proto";
    const req = get({ host: "127.0.0.1", port: rawPort, agent: false });
    const [err] = await once(req, "error");
    if (
      !String(err.code).startsWith("HPE_") ||
      typeof err.bytesParsed !== "number" ||
      !(err.rawPacket instanceof Uint8Array)
    )
      return 53;
  }
  return 0;
  } finally {
    const rawClosed = once(rawSrv, "close");
    rawSrv.close();
    await rawClosed;
  }
  }
}
`;

export const m4p2HttpTypedSource = `
import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";

export async function run(): Promise<number> {
  const server = createServer((req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(req.url === "/" ? 200 : 404, { "Content-Type": "text/plain" });
    res.end("hello");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (addr === null || typeof addr === "string") return 2;
  const result: number = await new Promise((resolve: (value: number) => void) => {
    get("http://127.0.0.1:" + addr.port, { agent: false }, (message: IncomingMessage): void => {
      message.resume();
      message.on("end", (): void => { resolve(message.statusCode ?? 0); });
    });
  });
  const closed = once(server, "close");
  server.close();
  await closed;
  return result === 200 ? 42 : 3;
}
`;

export const m4p2HttpUntypedSource = stripTypeScriptTypes(m4p2HttpTypedSource);

export const m4p3UdpSource = `
import dgram, { createSocket } from "node:dgram";
import { once } from "node:events";
import { Buffer } from "node:buffer";
export async function run(): Promise<number> {
  if (dgram.createSocket !== createSocket) return 1;
  const server = createSocket("udp4");
  const client = createSocket("udp4");
  const listening = once(server, "listening");
  server.bind(0, "127.0.0.1");
  await listening;
  const endpoint = server.address();
  // dgram EADDRINUSE
  const dup = createSocket("udp4");
  const dupErr = await new Promise(resolve => {
    dup.once("error", resolve);
    dup.bind(endpoint.port, endpoint.address);
  });
  if (
    dupErr.code !== "EADDRINUSE" ||
    !(dupErr.errno < 0) ||
    dupErr.syscall !== "bind" ||
    dupErr.address !== endpoint.address ||
    dupErr.port !== endpoint.port ||
    dupErr.message !== "bind EADDRINUSE " + endpoint.address + ":" + endpoint.port
  ) return 7;
  dup.close();
  // dgram EADDRNOTAVAIL
  const badBind = createSocket("udp4");
  const badBindErr = await new Promise(resolve => {
    badBind.once("error", resolve);
    badBind.bind(0, "10.255.255.1");
  });
  if (
    badBindErr.code !== "EADDRNOTAVAIL" ||
    !(badBindErr.errno < 0) ||
    badBindErr.syscall !== "bind" ||
    badBindErr.address !== "10.255.255.1" ||
    badBindErr.port !== undefined ||
    badBindErr.message !== "bind EADDRNOTAVAIL 10.255.255.1"
  ) return 8;
  badBind.close();
  // dgram EMSGSIZE
  const msgSizeErr = await new Promise(resolve => {
    server.send(Buffer.alloc(70000), endpoint.port, endpoint.address, resolve);
  });
  if (
    !msgSizeErr ||
    msgSizeErr.code !== "EMSGSIZE" ||
    !(msgSizeErr.errno < 0) ||
    msgSizeErr.syscall !== "send" ||
    msgSizeErr.address !== endpoint.address ||
    msgSizeErr.port !== endpoint.port ||
    msgSizeErr.message !== "send EMSGSIZE " + endpoint.address + ":" + endpoint.port
  ) return 9;
  const connected = once(client, "connect");
  client.connect(endpoint.port, endpoint.address);
  await connected;
  if (client.remoteAddress().port !== endpoint.port) return 2;
  const received = once(server, "message");
  client.send("hello");
  const [message, peer] = await received;
  if (
    message.toString() !== "hello" ||
    message.buffer.byteLength !== 5 ||
    peer.port !== client.address().port ||
    peer.size !== 5 ||
    Object.keys(peer).join(",") !== "address,family,port,size"
  ) return 3;
  // Mutating a delivered datagram must not corrupt subsequent receives.
  message[0] = 0x58;
  const secondPromise = once(server, "message");
  client.send("world");
  const [second] = await secondPromise;
  if (second.toString() !== "world" || second.buffer.byteLength !== 5) return 7;
  const emptyPromise = once(server, "message");
  client.send("");
  const [empty] = await emptyPromise;
  if (empty.length !== 0 || empty.buffer.byteLength !== 0) return 8;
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

export const m4p3TlsSource = `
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
  // TLS connect by "localhost" falls back to 127.0.0.1
  const localTls = connect({ host: "localhost", port, servername: "localhost", ca, cert: clientCert, key: clientKey, ALPNProtocols: ["http/1.1"] });
  let localData = "";
  localTls.setEncoding("utf8");
  localTls.on("data", chunk => { localData += chunk; });
  const localDone = once(localTls, "close");
  await once(localTls, "secureConnect");
  await localDone;
  if (localData !== "hello") return 5;
  const closed = once(server, "close");
  server.close();
  await closed;
  return 42;
}
`;

export const m4p3HttpsSource = `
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
  // HTTPS get by "localhost" falls back to 127.0.0.1
  const localReq = get("https://localhost:" + address.port, { ca, agent: false });
  const [localRes] = await once(localReq, "response");
  let localBody = "";
  for await (const chunk of localRes) localBody += chunk.toString();
  if (localBody !== "GET:") return 5;
  agent.destroy();
  const closed = once(server, "close");
  server.close();
  await closed;
  return 42;
}
`;

export const m4p4Http2Source = `
import http2, {
  connect,
  constants,
  createServer,
  createSecureServer,
  Http2ServerRequest,
  Http2ServerResponse,
} from "node:http2";
import { once } from "node:events";
import { connect as netConnect, createServer as netCreateServer } from "node:net";
import { Buffer } from "node:buffer";

export async function run(): Promise<number> {
  if (http2.connect !== connect) return 1;
  if (http2.Http2ServerRequest !== Http2ServerRequest) return 2;
  if (http2.Http2ServerResponse !== Http2ServerResponse) return 3;
  if (!(await roundtrip(false))) return 4;
  if (!(await roundtrip(true))) return 5;
  if (!(await compatRoundtrip(false))) return 6;
  if (!(await compatRoundtrip(true))) return 7;
  if (!(await malformedHeaderIsolationServer())) return 8;
  if (!(await malformedHeaderIsolationClient())) return 9;
  if (!(await errorMappingAndPings())) return 10;
  return 42;
}

async function roundtrip(secure: boolean): Promise<boolean> {
  const key: string = ${pem("server-key")};
  const cert: string = ${pem("server")};
  const ca: string = ${pem("ca")};
  const server = secure ? createSecureServer({key,cert}) : createServer();
  server.on("stream", (stream, headers) => {
    stream.respond({ ":status": 201, "x-path": headers[":path"] });
    stream.end(headers[":path"] === "/first" ? "a".repeat(90000) : "result");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = (secure ? "https" : "http") + "://127.0.0.1:" + server.address().port;
  const session = connect(endpoint, secure ? {ca,servername:"localhost"} : {});
  const a = session.request({ ":path": "/first" });
  const b = session.request({ ":path": "/second" });
  async function check(stream, path: string): Promise<boolean> {
    const [headers] = await once(stream, "response");
    let body = "";
    for await (const chunk of stream) body += chunk.toString();
    return headers[":status"] === 201 && headers["x-path"] === path && body === (path === "/first" ? "a".repeat(90000) : "result");
  }
  const results = await Promise.all([check(a, "/first"), check(b, "/second")]);
  const closed = once(session, "close");
  session.close();
  await closed;
  const stopped = once(server, "close");
  server.close();
  await stopped;
  return results.every(Boolean);
}

async function compatRoundtrip(secure: boolean): Promise<boolean> {
  const key: string = ${pem("server-key")};
  const cert: string = ${pem("server")};
  const ca: string = ${pem("ca")};
  let metaOk = true;
  const handler = (req, res) => {
    if (
      !(req instanceof Http2ServerRequest) ||
      !(res instanceof Http2ServerResponse) ||
      req.httpVersion !== "2.0" ||
      !req.stream ||
      !res.stream ||
      !Array.isArray(req.rawHeaders) ||
      req.rawHeaders.length === 0 ||
      req.scheme !== (secure ? "https" : "http") ||
      typeof req.authority !== "string" ||
      req.authority.length === 0
    ) {
      metaOk = false;
    }
    if (req.url === "/compat") {
      if (res.headersSent) metaOk = false;
      res.setHeader("X-Temp", "drop");
      if (res.getHeader("x-temp") !== "drop" || res.getHeaders()["x-temp"] !== "drop") {
        metaOk = false;
      }
      res.removeHeader("X-Temp");
      if (res.getHeader("x-temp") !== undefined) metaOk = false;
      res.setHeader("X-Custom", "yes");
      res.writeHead(201, { "x-extra": "ok" });
      if (!res.headersSent) metaOk = false;
      res.write("hello ");
      res.end("compat");
      return;
    }
    if (req.url === "/echo") {
      let body = "";
      req.on("data", (chunk) => { body += chunk.toString(); });
      req.on("end", () => {
        res.statusCode = 202;
        res.setHeader("x-method", req.method);
        res.end("echo:" + body);
      });
      return;
    }
    if (req.url === "/head") {
      res.writeHead(200, { "x-head": "1" });
      res.end();
      return;
    }
    if (req.url === "/204") {
      res.writeHead(204, { "x-empty": "1" });
      res.end();
      return;
    }
    res.end("fallback");
  };
  const server = secure
    ? createSecureServer({ key, cert }, handler)
    : createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = (secure ? "https" : "http") + "://127.0.0.1:" + server.address().port;
  const session = connect(endpoint, secure ? { ca, servername: "localhost" } : {});

  async function reqResp(headers, bodyToSend?: string) {
    const s = session.request(headers);
    if (bodyToSend !== undefined) s.end(bodyToSend);
    const [respHeaders] = await once(s, "response");
    let body = "";
    for await (const chunk of s) body += chunk.toString();
    return { headers: respHeaders, body };
  }

  const r1 = await reqResp({ ":path": "/compat" });
  const r2 = await reqResp({ ":method": "POST", ":path": "/echo" }, "payload");
  const r3 = await reqResp({ ":method": "HEAD", ":path": "/head" });
  const r4 = await reqResp({ ":path": "/204" });

  const closed = once(session, "close");
  session.close();
  await closed;
  const stopped = once(server, "close");
  server.close();
  await stopped;

  return (
    metaOk &&
    r1.headers[":status"] === 201 &&
    r1.headers["x-custom"] === "yes" &&
    r1.headers["x-extra"] === "ok" &&
    r1.body === "hello compat" &&
    r2.headers[":status"] === 202 &&
    r2.headers["x-method"] === "POST" &&
    r2.body === "echo:payload" &&
    r3.headers[":status"] === 200 &&
    r3.headers["x-head"] === "1" &&
    r3.body === "" &&
    r4.headers[":status"] === 204 &&
    r4.headers["x-empty"] === "1" &&
    r4.body === ""
  );
}

function writeU32BE(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 24) & 0xff;
  out[offset + 1] = (value >>> 16) & 0xff;
  out[offset + 2] = (value >>> 8) & 0xff;
  out[offset + 3] = value & 0xff;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 16777216 +
      (((bytes[offset + 1] ?? 0) << 16) |
        ((bytes[offset + 2] ?? 0) << 8) |
        (bytes[offset + 3] ?? 0))) >>>
    0
  );
}

function rawFrame(type: number, flags: number, id: number, data: Buffer): Buffer {
  const out = Buffer.alloc(9 + data.length);
  out[0] = (data.length >>> 16) & 0xff;
  out[1] = (data.length >>> 8) & 0xff;
  out[2] = data.length & 0xff;
  out[3] = type;
  out[4] = flags;
  writeU32BE(out, 5, id & 0x7fffffff);
  data.copy(out, 9);
  return out;
}

function rawLit(name: string, val: string): Buffer {
  const nb = Buffer.from(name);
  const vb = Buffer.from(val);
  return Buffer.concat([Buffer.from([0x00, nb.length]), nb, Buffer.from([vb.length]), vb]);
}

async function malformedHeaderIsolationServer(): Promise<boolean> {
  let sessionErrors = 0;
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.end("ok:" + req.url);
  });
  server.on("sessionError", () => { sessionErrors++; });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const sock = netConnect(server.address().port, "127.0.0.1");
  await once(sock, "connect");
  sock.write("PRI * HTTP/2.0\\r\\n\\r\\nSM\\r\\n\\r\\n");
  sock.write(rawFrame(4, 0, 0, Buffer.alloc(0)));
  // Stream 1: malformed uppercase header; Stream 3: valid request.
  const bad = Buffer.concat([
    Buffer.from([0x82, 0x86, 0x84]),
    rawLit(":authority", "localhost"),
    rawLit("X-Upper", "1"),
  ]);
  const good = Buffer.concat([
    Buffer.from([0x82, 0x86]),
    rawLit(":path", "/good"),
    rawLit(":authority", "localhost"),
  ]);
  sock.write(rawFrame(1, 0x05, 1, bad));
  sock.write(rawFrame(1, 0x05, 3, good));

  let rst1 = -1;
  let stream3Data = "";
  let stream3Ended = false;
  let buf = Buffer.alloc(0);
  const done = new Promise<void>((resolve) => {
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 9) {
        const len = (buf[0] << 16) | (buf[1] << 8) | buf[2];
        if (buf.length < 9 + len) break;
        const type = buf[3];
        const flags = buf[4];
        const id = readU32BE(buf, 5) & 0x7fffffff;
        const body = buf.subarray(9, 9 + len);
        buf = buf.subarray(9 + len);
        if (type === 3 && id === 1 && body.length === 4) {
          rst1 = readU32BE(body, 0);
        } else if (type === 0 && id === 3) {
          stream3Data += body.toString();
          if ((flags & 1) !== 0) stream3Ended = true;
        }
        if (rst1 !== -1 && stream3Ended) resolve();
      }
    });
  });
  await done;
  sock.destroy();
  const stopped = once(server, "close");
  server.close();
  await stopped;
  return (
    sessionErrors === 0 &&
    paths.length === 1 &&
    paths[0] === "/good" &&
    rst1 === constants.NGHTTP2_PROTOCOL_ERROR &&
    stream3Data === "ok:/good"
  );
}

async function malformedHeaderIsolationClient(): Promise<boolean> {
  let serverSock: any = null;
  const rawServer = netCreateServer((sock) => {
    serverSock = sock;
    sock.write(rawFrame(4, 0, 0, Buffer.alloc(0)));
    let buf = Buffer.alloc(0);
    let prefaceSkipped = false;
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!prefaceSkipped) {
        if (buf.length < 24) return;
        buf = buf.subarray(24);
        prefaceSkipped = true;
      }
      while (buf.length >= 9) {
        const len = (buf[0] << 16) | (buf[1] << 8) | buf[2];
        if (buf.length < 9 + len) break;
        const type = buf[3];
        const flags = buf[4];
        const id = readU32BE(buf, 5) & 0x7fffffff;
        buf = buf.subarray(9 + len);
        if (type === 4 && (flags & 1) === 0) {
          sock.write(rawFrame(4, 1, 0, Buffer.alloc(0)));
        } else if (type === 1 && id === 1) {
          // Malformed response header (uppercase) on stream 1
          const badResp = Buffer.concat([Buffer.from([0x88]), rawLit("X-Bad", "1")]);
          sock.write(rawFrame(1, 0x05, 1, badResp));
        } else if (type === 1 && id === 3) {
          // Valid response on stream 3
          sock.write(rawFrame(1, 0x04, 3, Buffer.from([0x88])));
          sock.write(rawFrame(0, 0x01, 3, Buffer.from("alive")));
        }
      }
    });
  });
  rawServer.listen(0, "127.0.0.1");
  await once(rawServer, "listening");

  let sessionErr = false;
  const client = connect("http://127.0.0.1:" + rawServer.address().port);
  client.on("error", () => { sessionErr = true; });
  await once(client, "connect");

  const s1 = client.request({ ":path": "/bad" });
  const s3 = client.request({ ":path": "/ok" });

  const s1ErrPromise = once(s1, "error").then(([err]) => err);
  const s3Promise = (async () => {
    const [h] = await once(s3, "response");
    let body = "";
    for await (const c of s3) body += c.toString();
    return { status: h[":status"], body };
  })();

  const [s1Err, s3Res] = await Promise.all([s1ErrPromise, s3Promise]);
  client.destroy();
  if (serverSock !== null) serverSock.destroy();
  const stopped = once(rawServer, "close");
  rawServer.close();
  await stopped;

  return (
    !sessionErr &&
    s1Err.code === "ERR_HTTP2_STREAM_ERROR" &&
    s1Err.message === "Stream closed with error code NGHTTP2_PROTOCOL_ERROR" &&
    s3Res.status === 200 &&
    s3Res.body === "alive"
  );
}

async function errorMappingAndPings(): Promise<boolean> {
  let serverChecks = true;
  let serverSession: any = null;
  const server = createServer();
  server.on("session", (session) => {
    serverSession = session;
  });
  server.on("stream", (stream, headers) => {
    const path = headers[":path"];
    if (path === "/errors") {
      try {
        stream.respond({ ":status": 99 });
        serverChecks = false;
      } catch (e: any) {
        if (e.code !== "ERR_HTTP2_STATUS_INVALID") serverChecks = false;
      }
      try {
        stream.additionalHeaders({ ":status": 200 });
        serverChecks = false;
      } catch (e: any) {
        if (e.code !== "ERR_HTTP2_INVALID_INFO_STATUS") serverChecks = false;
      }
      try {
        stream.respond({ ":foo": "bar" });
        serverChecks = false;
      } catch (e: any) {
        if (e.code !== "ERR_HTTP2_INVALID_PSEUDOHEADER") serverChecks = false;
      }
      stream.respond({ ":status": 200 });
      try {
        stream.respond({ ":status": 200 });
        serverChecks = false;
      } catch (e: any) {
        if (
          e.code !== "ERR_HTTP2_HEADERS_SENT" ||
          e.message !== "Response has already been initiated."
        ) {
          serverChecks = false;
        }
      }
      stream.end("ok");
      return;
    }
    if (path === "/refuse") {
      stream.on("error", () => {});
      stream.close(constants.NGHTTP2_REFUSED_STREAM);
      return;
    }
    if (path === "/goaway") {
      stream.on("error", () => {});
      stream.session.goaway(constants.NGHTTP2_ENHANCE_YOUR_CALM);
      return;
    }
    stream.respond({ ":status": 200 });
    stream.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const client = connect("http://127.0.0.1:" + server.address().port, {
    maxOutstandingPings: 2,
  });
  await once(client, "connect");

  // Ping length error
  let pingLenOk = false;
  try {
    client.ping(Buffer.alloc(4), () => {});
  } catch (e: any) {
    pingLenOk = e.code === "ERR_HTTP2_PING_LENGTH";
  }

  // Two concurrent pings + 3rd rejected when maxOutstandingPings is 2
  const p1 = new Promise<{ err: any; payload: string }>((resolve) => {
    const ok = client.ping(Buffer.from("11111111"), (err, _dur, buf) =>
      resolve({ err, payload: buf ? buf.toString() : "" }),
    );
    if (!ok) resolve({ err: new Error("p1 rejected"), payload: "" });
  });
  const p2 = new Promise<{ err: any; payload: string }>((resolve) => {
    const ok = client.ping(Buffer.from("22222222"), (err, _dur, buf) =>
      resolve({ err, payload: buf ? buf.toString() : "" }),
    );
    if (!ok) resolve({ err: new Error("p2 rejected"), payload: "" });
  });
  const p3Accepted = client.ping(Buffer.from("33333333"), () => {});
  const [r1, r2] = await Promise.all([p1, p2]);
  const pingsOk =
    r1.err === null &&
    r1.payload === "11111111" &&
    r2.err === null &&
    r2.payload === "22222222" &&
    p3Accepted === false;

  // Server-side error checks
  const sErr = client.request({ ":path": "/errors" });
  await once(sErr, "response");
  for await (const _ of sErr) {}

  // Stream RST code name
  const sRefuse = client.request({ ":path": "/refuse" });
  const [rstErr] = await once(sRefuse, "error");
  const rstOk =
    rstErr.code === "ERR_HTTP2_STREAM_ERROR" &&
    rstErr.message === "Stream closed with error code NGHTTP2_REFUSED_STREAM";

  // Non-zero GOAWAY -> ERR_HTTP2_SESSION_ERROR
  const sessionErrPromise = once(client, "error").then(([err]) => err);
  const sGo = client.request({ ":path": "/goaway" });
  sGo.on("error", () => {});
  const goawayErr = await sessionErrPromise;
  const goawayOk = goawayErr.code === "ERR_HTTP2_SESSION_ERROR";

  client.destroy();
  if (serverSession !== null) serverSession.destroy();
  const stopped = once(server, "close");
  server.close();
  await stopped;

  return serverChecks && pingLenOk && pingsOk && rstOk && goawayOk;
}
`;

function portableGzipBytes(input: string): number[] {
  const bytes = gzipSync(input);
  // RFC 1952 byte 9 records the host OS (3 on Linux, 19 on macOS); normalize
  // to 0xff (unknown) so cross-compiled fixture hashes match across OSes.
  bytes[9] = 0xff;
  return Array.from(bytes);
}

const auditGzip = portableGzipBytes("Tint audit");
// Two RFC 1952 gzip members transmitted in separate HTTP chunks so chunk 1
// flushes decoded text immediately before chunk 2 is written.
const streamedGzip = {
  first: portableGzipBytes("first-gzip-chunk-"),
  second: portableGzipBytes("second-gzip-chunk"),
};
const badCrcGzip = auditGzip.slice();
badCrcGzip[badCrcGzip.length - 5] =
  (badCrcGzip[badCrcGzip.length - 5] ?? 0) ^ 0xff;
const contentCodingPayload =
  "Tint deflate & brotli streaming payload — 0123456789abcdef\n".repeat(12);
const auditDeflate = Array.from(deflateSync(contentCodingPayload));
const auditDeflateRaw = Array.from(deflateRawSync(contentCodingPayload));
const auditBrotli = Array.from(brotliCompressSync(contentCodingPayload));
const badAdlerDeflate = auditDeflate.slice();
badAdlerDeflate[badAdlerDeflate.length - 1] =
  (badAdlerDeflate[badAdlerDeflate.length - 1] ?? 0) ^ 0xff;
const streamedDeflateChunk1 = Array.from(
  deflateSync("first-deflate-chunk-", {
    finishFlush: zlibConstants.Z_SYNC_FLUSH,
  }),
);
const streamedBrotliChunk1 = Array.from(
  brotliCompressSync("first-brotli-chunk-", {
    finishFlush: zlibConstants.BROTLI_OPERATION_FLUSH,
  }),
);

export const m4p4WebNetworkSource = `
import { createServer } from "node:http";
import { once } from "node:events";
import { Buffer } from "node:buffer";
export async function run() {
  const values = new Headers([["X-A", " first "], ["x-a", "second"]]);
  values.append("set-cookie", "a=1");
  values.append("Set-Cookie", "b=2");
  if (values.get("x-a") !== "first, second" || values.getSetCookie().length !== 2) return 1;
  const auditGzip = Buffer.from(${JSON.stringify(auditGzip)});
  const chunk1 = Buffer.from(${JSON.stringify(streamedGzip.first)});
  const chunk2 = Buffer.from(${JSON.stringify(streamedGzip.second)});
  const badCrcGzip = Buffer.from(${JSON.stringify(badCrcGzip)});
  const codingPayload = ${JSON.stringify(contentCodingPayload)};
  const codingPayloadBytes = new TextEncoder().encode(codingPayload);
  const auditDeflate = Buffer.from(${JSON.stringify(auditDeflate)});
  const auditDeflateRaw = Buffer.from(${JSON.stringify(auditDeflateRaw)});
  const auditBrotli = Buffer.from(${JSON.stringify(auditBrotli)});
  const badAdlerDeflate = Buffer.from(${JSON.stringify(badAdlerDeflate)});
  const deflateChunk1 = Buffer.from(${JSON.stringify(streamedDeflateChunk1)});
  const brotliChunk1 = Buffer.from(${JSON.stringify(streamedBrotliChunk1)});
  let releaseStreamChunk2 = null;
  let cancelClosed = false;
  let cancelClosedResolve = null;
  const cancelClosedPromise = new Promise(resolve => { cancelClosedResolve = resolve; });
  let deflateCancelClosed = false;
  let deflateCancelResolve = null;
  const deflateCancelPromise = new Promise(resolve => { deflateCancelResolve = resolve; });
  let brotliAbortClosed = false;
  let brotliAbortResolve = null;
  const brotliAbortPromise = new Promise(resolve => { brotliAbortResolve = resolve; });
  const server = createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(303, { location: "/answer" });
      res.end();
    } else if (req.url === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("id: 7\\r\\ndata: first\\r\\ndata: second\\r\\n\\r\\n");
    } else if (req.url === "/echo-big") {
      const parts = [];
      req.on("data", chunk => parts.push(chunk));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(Buffer.concat(parts));
      });
    } else if (req.url === "/gzip") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(auditGzip.length) });
      res.end(auditGzip);
    } else if (req.url === "/xgzip") {
      res.writeHead(200, { "content-encoding": "X-GZip", "content-length": String(auditGzip.length) });
      res.end(auditGzip);
    } else if (req.url === "/gzip-stream") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.write(chunk1);
      releaseStreamChunk2 = () => {
        res.end(chunk2);
      };
    } else if (req.url === "/gzip-clone") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.write(chunk1);
      setTimeout(() => res.end(chunk2), 15);
    } else if (req.url === "/gzip-204") {
      res.writeHead(204, { "content-encoding": "gzip" });
      res.end();
    } else if (req.url === "/gzip-empty") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": "0" });
      res.end();
    } else if (req.url === "/gzip-unknown") {
      res.writeHead(200, { "content-encoding": "custom-coding" });
      res.end("wire-body");
    } else if (req.url === "/gzip-truncated") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(auditGzip.length) });
      res.write(auditGzip.subarray(0, 12));
      setTimeout(() => res.socket.destroy(), 15);
    } else if (req.url === "/gzip-corrupt") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.end("not-actually-gzip");
    } else if (req.url === "/gzip-badcrc") {
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(badCrcGzip.length) });
      res.end(badCrcGzip);
    } else if (req.url === "/gzip-cancel") {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.write(chunk1);
      const onDisconnect = () => {
        if (cancelClosed) return;
        cancelClosed = true;
        cancelClosedResolve?.();
        if (!res.destroyed) res.destroy();
      };
      res.once("close", onDisconnect);
      req.socket.once("end", onDisconnect);
    } else if (req.url === "/deflate-zlib") {
      res.writeHead(200, { "content-encoding": "deflate", "content-length": String(auditDeflate.length) });
      res.write(auditDeflate.subarray(0, 1));
      setTimeout(() => {
        res.write(auditDeflate.subarray(1, 2));
        setTimeout(() => {
          res.write(auditDeflate.subarray(2, 9));
          setTimeout(() => res.end(auditDeflate.subarray(9)), 5);
        }, 5);
      }, 5);
    } else if (req.url === "/deflate-case") {
      res.writeHead(200, { "content-encoding": "DeFlAtE", "content-length": String(auditDeflate.length) });
      res.end(auditDeflate);
    } else if (req.url === "/deflate-raw") {
      res.writeHead(200, { "content-encoding": "deflate", "content-length": String(auditDeflateRaw.length) });
      res.write(auditDeflateRaw.subarray(0, 1));
      setTimeout(() => {
        res.write(auditDeflateRaw.subarray(1, 8));
        setTimeout(() => res.end(auditDeflateRaw.subarray(8)), 5);
      }, 5);
    } else if (req.url === "/br") {
      res.writeHead(200, { "content-encoding": "br", "content-length": String(auditBrotli.length) });
      res.write(auditBrotli.subarray(0, 1));
      setTimeout(() => {
        res.write(auditBrotli.subarray(1, 6));
        setTimeout(() => res.end(auditBrotli.subarray(6)), 5);
      }, 5);
    } else if (req.url === "/br-case") {
      res.writeHead(200, { "content-encoding": "BR", "content-length": String(auditBrotli.length) });
      res.end(auditBrotli);
    } else if (req.url === "/deflate-204") {
      res.writeHead(204, { "content-encoding": "deflate" });
      res.end();
    } else if (req.url === "/br-204") {
      res.writeHead(204, { "content-encoding": "br" });
      res.end();
    } else if (req.url === "/deflate-empty") {
      res.writeHead(200, { "content-encoding": "deflate", "content-length": "0" });
      res.end();
    } else if (req.url === "/br-empty") {
      res.writeHead(200, { "content-encoding": "br", "content-length": "0" });
      res.end();
    } else if (req.url === "/deflate-corrupt") {
      res.writeHead(200, { "content-encoding": "deflate" });
      res.end(Buffer.from([0x78, 0x9c, 0xff, 0xff, 0xff]));
    } else if (req.url === "/deflate-badadler") {
      res.writeHead(200, { "content-encoding": "deflate", "content-length": String(badAdlerDeflate.length) });
      res.end(badAdlerDeflate);
    } else if (req.url === "/deflate-truncated") {
      res.writeHead(200, { "content-encoding": "deflate", "content-length": String(auditDeflate.length) });
      res.write(auditDeflate.subarray(0, 10));
      setTimeout(() => res.socket.destroy(), 15);
    } else if (req.url === "/br-corrupt") {
      res.writeHead(200, { "content-encoding": "br" });
      res.end("not-actually-brotli");
    } else if (req.url === "/br-truncated") {
      res.writeHead(200, { "content-encoding": "br", "content-length": String(auditBrotli.length) });
      res.write(auditBrotli.subarray(0, 10));
      setTimeout(() => res.socket.destroy(), 15);
    } else if (req.url === "/deflate-cancel") {
      res.writeHead(200, { "content-encoding": "deflate" });
      res.write(deflateChunk1);
      const onDisconnect = () => {
        if (deflateCancelClosed) return;
        deflateCancelClosed = true;
        deflateCancelResolve?.();
        if (!res.destroyed) res.destroy();
      };
      res.once("close", onDisconnect);
      req.socket.once("end", onDisconnect);
    } else if (req.url === "/br-abort") {
      res.writeHead(200, { "content-encoding": "br" });
      res.write(brotliChunk1);
      const onDisconnect = () => {
        if (brotliAbortClosed) return;
        brotliAbortClosed = true;
        brotliAbortResolve?.();
        if (!res.destroyed) res.destroy();
      };
      res.once("close", onDisconnect);
      req.socket.once("end", onDisconnect);
    } else if (req.url === "/echo-form") {
      const parts = [];
      req.on("data", chunk => parts.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(parts);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "x-echo-content-type": String(req.headers["content-type"] ?? ""),
          "x-echo-content-length": String(req.headers["content-length"] ?? ""),
        });
        res.end(raw);
      });
    } else {
      res.end(req.method + " " + req.headers["x-a"]);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  let stage = "request";
  let events;
  try {
    const request = new Request(base + "/redirect", { method: "POST", headers: values, body: "payload" });
    stage = "fetch";
    const forwarded = new Request(request);
    if (!request.bodyUsed || forwarded.bodyUsed || forwarded.body === request.body) return 8;
    const reply = await fetch(forwarded);
    if (!reply.ok || !reply.redirected || !reply.url.endsWith("/answer")) return 2;
    stage = "clone";
    const clone = reply.clone();
    if (await clone.text() !== "GET first, second" || await reply.text() !== "GET first, second" || !reply.bodyUsed) return 3;
    stage = "response";
    const synthetic = Response.json({ answer: 42 });
    if ((await synthetic.json()).answer !== 42) return 4;
    stage = "large-body";
    async function checkEchoBig() {
      const bigPayload = new Uint8Array(4 * 1024 * 1024);
      bigPayload[0] = 17;
      bigPayload[2 * 1024 * 1024] = 99;
      bigPayload[bigPayload.length - 1] = 203;
      const echoed = await fetch(base + "/echo-big", { method: "POST", body: bigPayload });
      const echoedBytes = new Uint8Array(await echoed.arrayBuffer());
      return echoedBytes.length === bigPayload.length && echoedBytes[0] === 17 && echoedBytes[2 * 1024 * 1024] === 99 && echoedBytes[echoedBytes.length - 1] === 203;
    }
    if (!(await checkEchoBig())) return 9;
    async function checkResponse16() {
      const response16 = new Response(new Uint8Array(16 * 1024 * 1024).fill(97));
      const response16Buf = new Uint8Array(await response16.arrayBuffer());
      return response16Buf.length === 16 * 1024 * 1024 && response16Buf[0] === 97 && response16Buf[response16Buf.length - 1] === 97;
    }
    if (!(await checkResponse16())) return 10;
    async function checkBigJson() {
      const bigText = JSON.stringify({ pad: "x".repeat(512 * 1024), ok: 42 });
      const parsedBig = await new Response(bigText).json();
      return parsedBig.ok === 42 && parsedBig.pad.length === 512 * 1024;
    }
    if (!(await checkBigJson())) return 11;
    stage = "blob-and-clone";
    async function checkBlobAndClone() {
      const src = new Uint8Array([1, 2, 3, 4, 5, 6]);
      const blob = new Blob([src], { type: "application/octet-stream" });
      src[0] = 99;
      const b1 = await blob.bytes();
      if (b1.length !== 6 || b1[0] !== 1) return false;
      b1[1] = 88;
      const b2 = new Uint8Array(await blob.arrayBuffer());
      if (b2.byteLength !== 6 || b2[1] !== 2) return false;
      const slice1 = blob.slice(1, 4, "TEXT/Plain");
      if (slice1.type !== "text/plain" || slice1.size !== 3) return false;
      if ((await slice1.bytes()).join(",") !== "2,3,4") return false;
      if ((await blob.slice(-2).bytes()).join(",") !== "5,6") return false;
      if ((await blob.slice(4, 2).bytes()).length !== 0) return false;
      if ((await slice1.slice(1, 3).bytes()).join(",") !== "3,4") return false;
      const composite = new Blob([blob.slice(0, 2), "AB", blob.slice(4, 6)]);
      if ((await composite.slice(1, 5).bytes()).join(",") !== "2,65,66,5") return false;
      if (await new Blob(["hello ", "world"]).slice(3, 8).text() !== "lo wo") return false;
      const reader = blob.stream().getReader();
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        part.value[0] = 77;
      }
      if ((await blob.bytes())[0] !== 1) return false;
      const subSrc = new Uint8Array([10, 20, 30, 40]);
      const subResp = new Response(subSrc.subarray(1, 3));
      subSrc[1] = 0;
      const subAb = await subResp.arrayBuffer();
      if (subAb.byteLength !== 2 || new Uint8Array(subAb).join(",") !== "20,30") return false;
      const big = new Uint8Array(150000);
      for (let i = 0; i < big.length; i++) big[i] = i & 255;
      const orig = new Response(new Blob([big]));
      const cloned = orig.clone();
      const [c1, c2] = await Promise.all([orig.bytes(), cloned.bytes()]);
      if (c1.length !== big.length || c2.length !== big.length) return false;
      c1[0] = 123;
      if (c2[0] !== 0) return false;
      const orig2 = new Response(new Blob([big]));
      const cloned2 = orig2.clone();
      const cancelPromise = orig2.body.cancel();
      const kept = await cloned2.bytes();
      await cancelPromise;
      return kept.length === big.length && kept[1234] === (1234 & 255);
    }
    if (!(await checkBlobAndClone())) return 12;
    stage = "formdata";
    async function checkFormData() {
      const sample = Math.random();
      if (typeof sample !== "number" || !(sample >= 0 && sample < 1)) return 31;
      const fd = new FormData();
      fd.append('a\\nb\\rc\\r\\nd"e', "v\\nw\\rx\\r\\ny");
      fd.append("b", new Blob(["xyz"], { type: "text/plain" }));
      fd.append("f", new File(["F"], 'q"\\n\\r caf\\u00e9.txt', { type: "" }), 'ren"\\n\\r caf\\u00e9.txt');
      const preview = new Response(fd);
      const previewCt = preview.headers.get("content-type");
      if (previewCt === null || !previewCt.startsWith("multipart/form-data; boundary=")) return 32;
      const posted = await fetch(base + "/echo-form", { method: "POST", body: fd });
      if (!posted.ok) return 33;
      const sentCt = posted.headers.get("x-echo-content-type") ?? "";
      const prefix = "multipart/form-data; boundary=";
      if (!sentCt.startsWith(prefix)) return 34;
      const boundary = sentCt.slice(prefix.length);
      const rawBytes = new Uint8Array(await posted.arrayBuffer());
      const sentLen = posted.headers.get("x-echo-content-length");
      if (sentLen !== String(rawBytes.length)) return 35;
      const expectedText =
        "--" + boundary + "\\r\\n" +
        'Content-Disposition: form-data; name="a%0D%0Ab%0D%0Ac%0D%0Ad%22e"\\r\\n\\r\\n' +
        "v\\r\\nw\\r\\nx\\r\\ny\\r\\n" +
        "--" + boundary + "\\r\\n" +
        'Content-Disposition: form-data; name="b"; filename="blob"\\r\\n' +
        "Content-Type: text/plain\\r\\n\\r\\n" +
        "xyz\\r\\n" +
        "--" + boundary + "\\r\\n" +
        'Content-Disposition: form-data; name="f"; filename="ren%22%0A%0D caf\\u00e9.txt"\\r\\n' +
        "Content-Type: application/octet-stream\\r\\n\\r\\n" +
        "F\\r\\n" +
        "--" + boundary + "--\\r\\n";
      const expectedBytes = new TextEncoder().encode(expectedText);
      if (rawBytes.length !== expectedBytes.length) return 36;
      for (let i = 0; i < expectedBytes.length; i++) {
        if (rawBytes[i] !== expectedBytes[i]) return 37;
      }
      return 0;
    }
    const formCode = await checkFormData();
    if (formCode !== 0) return formCode;
    const reason = new Error("cancel");
    try { await fetch(base, { signal: AbortSignal.abort(reason) }); return 5; }
    catch (error) { if (error !== reason) return 6; }
    stage = "eventsource";
    events = new EventSource(base + "/events");
    const message = await new Promise(resolve => { events.onmessage = resolve; });
    events.close();
    if (message.data !== "first\\nsecond" || message.lastEventId !== "7" || events.readyState !== EventSource.CLOSED) return 7;

    stage = "gzip-basic";
    const gz = await fetch(base + "/gzip");
    if (gz.headers.get("content-encoding") !== "gzip" || gz.bodyUsed) return 12;
    if (await gz.text() !== "Tint audit" || !gz.bodyUsed) return 13;

    stage = "gzip-xgzip";
    const xgz = await fetch(base + "/xgzip");
    if (xgz.headers.get("content-encoding") !== "X-GZip") return 14;
    if (await xgz.text() !== "Tint audit") return 15;

    stage = "gzip-stream-two-chunks";
    const streamed = await fetch(base + "/gzip-stream");
    if (streamed.headers.get("content-encoding") !== "gzip") return 16;
    const reader = streamed.body.getReader();
    const decoder = new TextDecoder();
    const firstRead = await reader.read();
    if (firstRead.done || decoder.decode(firstRead.value, { stream: true }) !== "first-gzip-chunk-") return 17;
    if (typeof releaseStreamChunk2 !== "function") return 18;
    releaseStreamChunk2();
    let rest = "";
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      rest += decoder.decode(next.value, { stream: true });
    }
    rest += decoder.decode();
    reader.releaseLock();
    if (rest !== "second-gzip-chunk") return 19;

    stage = "gzip-clone-after-headers";
    const clonable = await fetch(base + "/gzip-clone");
    const cloned = clonable.clone();
    if (clonable.bodyUsed || cloned.bodyUsed) return 20;
    const [aText, bText] = await Promise.all([clonable.text(), cloned.text()]);
    if (aText !== "first-gzip-chunk-second-gzip-chunk" || bText !== aText || !clonable.bodyUsed || !cloned.bodyUsed) return 21;

    stage = "gzip-bodiless-and-unknown";
    const noContent = await fetch(base + "/gzip-204");
    if (noContent.status !== 204 || noContent.body !== null || (await noContent.bytes()).length !== 0) return 22;
    const headResp = await fetch(base + "/gzip", { method: "HEAD" });
    if (headResp.headers.get("content-encoding") !== "gzip" || headResp.body !== null) return 23;
    const empty200 = await fetch(base + "/gzip-empty");
    if ((await empty200.bytes()).length !== 0) return 24;
    const unknown = await fetch(base + "/gzip-unknown");
    if (unknown.headers.get("content-encoding") !== "custom-coding" || await unknown.text() !== "wire-body") return 25;

    stage = "gzip-errors";
    for (const badPath of ["/gzip-truncated", "/gzip-corrupt", "/gzip-badcrc"]) {
      const badResp = await fetch(base + badPath);
      let failed = false;
      try { await badResp.text(); } catch (error) { failed = error instanceof TypeError; }
      if (!failed) return 26;
    }

    stage = "gzip-cancel";
    const cancelResp = await fetch(base + "/gzip-cancel");
    const cancelReader = cancelResp.body.getReader();
    const cancelFirst = await cancelReader.read();
    if (cancelFirst.done || new TextDecoder().decode(cancelFirst.value) !== "first-gzip-chunk-") return 27;
    await cancelReader.cancel("stop");
    cancelReader.releaseLock();
    await cancelClosedPromise;
    if (!cancelClosed) return 28;

    stage = "deflate-zlib-split";
    const defResp = await fetch(base + "/deflate-zlib");
    if (defResp.headers.get("content-encoding") !== "deflate" || defResp.headers.get("content-length") !== String(auditDeflate.length)) return 29;
    if (await defResp.text() !== codingPayload) return 30;

    stage = "deflate-case-bytes";
    const defCase = await fetch(base + "/deflate-case");
    if (defCase.headers.get("content-encoding") !== "DeFlAtE" || defCase.headers.get("content-length") !== String(auditDeflate.length)) return 31;
    const defCaseBytes = await defCase.bytes();
    if (defCaseBytes.length !== codingPayloadBytes.length || defCaseBytes[0] !== codingPayloadBytes[0] || defCaseBytes[defCaseBytes.length - 1] !== codingPayloadBytes[codingPayloadBytes.length - 1]) return 32;

    stage = "deflate-raw-split";
    const rawResp = await fetch(base + "/deflate-raw");
    if (rawResp.headers.get("content-encoding") !== "deflate" || rawResp.headers.get("content-length") !== String(auditDeflateRaw.length)) return 33;
    const rawBuf = new Uint8Array(await rawResp.arrayBuffer());
    if (new TextDecoder().decode(rawBuf) !== codingPayload) return 34;

    stage = "br-split";
    const brResp = await fetch(base + "/br");
    if (brResp.headers.get("content-encoding") !== "br" || brResp.headers.get("content-length") !== String(auditBrotli.length)) return 35;
    if (await brResp.text() !== codingPayload) return 36;

    stage = "br-case-bytes";
    const brCase = await fetch(base + "/br-case");
    if (brCase.headers.get("content-encoding") !== "BR" || brCase.headers.get("content-length") !== String(auditBrotli.length)) return 37;
    const brCaseBytes = await brCase.bytes();
    if (brCaseBytes.length !== codingPayloadBytes.length || new TextDecoder().decode(brCaseBytes) !== codingPayload) return 38;

    stage = "deflate-br-bodiless";
    const def204 = await fetch(base + "/deflate-204");
    if (def204.status !== 204 || def204.body !== null || (await def204.bytes()).length !== 0) return 39;
    const br204 = await fetch(base + "/br-204");
    if (br204.status !== 204 || br204.body !== null || (await br204.bytes()).length !== 0) return 40;
    const defHead = await fetch(base + "/deflate-zlib", { method: "HEAD" });
    if (defHead.headers.get("content-encoding") !== "deflate" || defHead.body !== null) return 41;
    const brHead = await fetch(base + "/br", { method: "HEAD" });
    if (brHead.headers.get("content-encoding") !== "br" || brHead.body !== null) return 43;
    const defEmpty = await fetch(base + "/deflate-empty");
    if ((await defEmpty.bytes()).length !== 0) return 44;
    const brEmpty = await fetch(base + "/br-empty");
    if ((await brEmpty.bytes()).length !== 0) return 45;

    stage = "deflate-br-errors";
    for (const badPath of ["/deflate-corrupt", "/deflate-badadler", "/deflate-truncated", "/br-corrupt", "/br-truncated"]) {
      const badResp = await fetch(base + badPath);
      let failed = false;
      try { await badResp.text(); } catch (error) { failed = error instanceof TypeError; }
      if (!failed) return 46;
    }

    stage = "deflate-cancel";
    const defCancelResp = await fetch(base + "/deflate-cancel");
    const defCancelReader = defCancelResp.body.getReader();
    const defCancelFirst = await defCancelReader.read();
    if (defCancelFirst.done || new TextDecoder().decode(defCancelFirst.value) !== "first-deflate-chunk-") return 47;
    await defCancelReader.cancel("stop-deflate");
    defCancelReader.releaseLock();
    await deflateCancelPromise;
    if (!deflateCancelClosed) return 48;

    stage = "br-abort";
    const brAbort = new AbortController();
    const brAbortResp = await fetch(base + "/br-abort", { signal: brAbort.signal });
    const brAbortReader = brAbortResp.body.getReader();
    const brAbortFirst = await brAbortReader.read();
    if (brAbortFirst.done || new TextDecoder().decode(brAbortFirst.value) !== "first-brotli-chunk-") return 49;
    brAbort.abort(new Error("stop-br"));
    let brAborted = false;
    try { await brAbortReader.read(); } catch (error) { brAborted = error instanceof Error && error.message === "stop-br"; }
    brAbortReader.releaseLock();
    await brotliAbortPromise;
    if (!brAborted || !brotliAbortClosed) return 50;

    stage = "fetch-resource-timing";
    performance.clearResourceTimings();
    const rtUrl = base + "/answer";
    const rtResp = await fetch(rtUrl);
    const rtText = await rtResp.text();
    if (!rtText) return 51;
    await new Promise((resolve) => setImmediate(resolve));
    const rtEntries = performance.getEntriesByType("resource");
    if (rtEntries.length < 1) return 52;
    const rtEntry = rtEntries.find((e) => e.name === rtUrl);
    if (!rtEntry || rtEntry.entryType !== "resource" || rtEntry.initiatorType !== "fetch") return 53;
    if (!(rtEntry instanceof PerformanceResourceTiming)) return 54;
    if (rtEntry.responseStatus !== 200 || rtEntry.decodedBodySize < rtText.length) return 55;
    const observedRt = await new Promise((resolve) => {
      const obs = new PerformanceObserver((list) => {
        obs.disconnect();
        resolve(list.getEntries().map((e) => e.entryType + ":" + e.name + ":" + e.initiatorType));
      });
      obs.observe({ type: "resource", buffered: true });
    });
    if (!observedRt.includes("resource:" + rtUrl + ":fetch")) return 56;
    performance.clearResourceTimings();

    return 42;
  } catch (error) {
    const cause =
      error !== null && typeof error === "object" && "cause" in error
        ? error.cause
        : undefined;
    const detail =
      cause instanceof Error
        ? " (" + cause.message + ")"
        : cause === undefined
          ? ""
          : " (" + String(cause) + ")";
    console.error(
      stage,
      (error instanceof Error
        ? error.name + (error.message ? ": " + error.message : "")
        : String(error)) + detail,
    );
    return 90;
  } finally {
    events?.close();
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
}
`;

export const m4p4WebFormDataTypedSource = `
import { createServer } from "node:http";
import { once } from "node:events";
import { Buffer } from "node:buffer";
export async function run(): Promise<number> {
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (chunk: Buffer) => parts.push(chunk));
    req.on("end", () => {
      const raw: Buffer = Buffer.concat(parts);
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "x-echo-content-type": String(req.headers["content-type"] ?? ""),
        "x-echo-content-length": String(req.headers["content-length"] ?? ""),
      });
      res.end(raw);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base: string = "http://127.0.0.1:" + server.address().port;
  try {
    const fd: FormData = new FormData();
    fd.append('a\\nb\\rc\\r\\nd"e', "v\\nw\\rx\\r\\ny");
    fd.append("b", new Blob(["xyz"], { type: "text/plain" }));
    fd.append("f", new File(["F"], 'q"\\n\\r caf\\u00e9.txt', { type: "" }), 'ren"\\n\\r caf\\u00e9.txt');
    const preview: Response = new Response(fd);
    const previewCt: string | null = preview.headers.get("content-type");
    if (previewCt === null || !previewCt.startsWith("multipart/form-data; boundary=")) return 1;
    const posted: Response = await fetch(base + "/echo", { method: "POST", body: fd });
    if (!posted.ok) return 2;
    const sentCt: string = posted.headers.get("x-echo-content-type") ?? "";
    const prefix: string = "multipart/form-data; boundary=";
    if (!sentCt.startsWith(prefix)) return 3;
    const boundary: string = sentCt.slice(prefix.length);
    const rawBytes: Uint8Array = new Uint8Array(await posted.arrayBuffer());
    const sentLen: string | null = posted.headers.get("x-echo-content-length");
    if (sentLen !== String(rawBytes.length)) return 4;
    const expectedText: string =
      "--" + boundary + "\\r\\n" +
      'Content-Disposition: form-data; name="a%0D%0Ab%0D%0Ac%0D%0Ad%22e"\\r\\n\\r\\n' +
      "v\\r\\nw\\r\\nx\\r\\ny\\r\\n" +
      "--" + boundary + "\\r\\n" +
      'Content-Disposition: form-data; name="b"; filename="blob"\\r\\n' +
      "Content-Type: text/plain\\r\\n\\r\\n" +
      "xyz\\r\\n" +
      "--" + boundary + "\\r\\n" +
      'Content-Disposition: form-data; name="f"; filename="ren%22%0A%0D caf\\u00e9.txt"\\r\\n' +
      "Content-Type: application/octet-stream\\r\\n\\r\\n" +
      "F\\r\\n" +
      "--" + boundary + "--\\r\\n";
    const expectedBytes: Uint8Array = new TextEncoder().encode(expectedText);
    if (rawBytes.length !== expectedBytes.length) return 5;
    for (let i: number = 0; i < expectedBytes.length; i++) {
      if (rawBytes[i] !== expectedBytes[i]) return 6;
    }
    return 42;
  } finally {
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
}
`;

export const m4p4WebsocketSource = `
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Buffer } from "node:buffer";

function makeServerFrame(opcode: number, payload: Uint8Array, fin: boolean = true, masked: boolean = false): Buffer {
  const len = payload.length;
  const head: number[] = [(fin ? 128 : 0) | opcode];
  const maskFlag = masked ? 128 : 0;
  if (len < 126) head.push(maskFlag | len);
  else if (len < 65536) head.push(maskFlag | 126, (len >>> 8) & 255, len & 255);
  else head.push(maskFlag | 127, 0, 0, 0, 0, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255);
  const mask = [1, 2, 3, 4];
  if (masked) for (const b of mask) head.push(b);
  const body = Buffer.from(payload);
  if (masked) for (let i = 0; i < body.length; i++) body[i] = (body[i] ?? 0) ^ (mask[i & 3] ?? 0);
  return Buffer.concat([Buffer.from(head), body]);
}

function makeClosePayload(code: number, reason: string = ""): Buffer {
  const text = Buffer.from(reason);
  const out = Buffer.alloc(2 + text.length);
  out.writeUInt16BE(code, 0);
  text.copy(out, 2);
  return out;
}

function parseClientFrames(chunks: Buffer[]): { op: number; data: Buffer }[] {
  let buf = Buffer.concat(chunks);
  const frames: { op: number; data: Buffer }[] = [];
  for (;;) {
    if (buf.length < 2) break;
    const op = (buf[0] ?? 0) & 15;
    const masked = ((buf[1] ?? 0) & 128) !== 0;
    let len = (buf[1] ?? 0) & 127;
    let off = 2;
    if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (buf.length < 10) break; len = buf.readUInt32BE(6); off = 10; }
    const total = off + (masked ? 4 : 0) + len;
    if (buf.length < total) break;
    const mask = masked ? buf.subarray(off, off + 4) : null;
    const data = Buffer.from(buf.subarray(off + (masked ? 4 : 0), total));
    if (mask) for (let i = 0; i < data.length; i++) data[i] = (data[i] ?? 0) ^ (mask[i & 3] ?? 0);
    frames.push({ op, data });
    buf = buf.subarray(total);
  }
  return frames;
}

export async function run(): Promise<number> {
  // 1. Constructor URL validation: accept credentials, reject fragments and non-ws schemes.
  {
    const cred = new globalThis.WebSocket("ws://u:p@127.0.0.1:1/");
    if (cred.url !== "ws://u:p@127.0.0.1:1/") return 1;
    cred.onerror = () => {};
    cred.close();
    let fragRejected = false;
    try { new globalThis.WebSocket("ws://127.0.0.1:1/a#frag"); } catch (e) { fragRejected = (e as Error).name === "SyntaxError"; }
    if (!fragRejected) return 2;
    let ftpRejected = false;
    try { new globalThis.WebSocket("ftp://127.0.0.1:1/"); } catch (e) { ftpRejected = (e as Error).name === "SyntaxError"; }
    if (!ftpRejected) return 3;
  }

  const receivedByPath = new Map<string, Buffer[]>();
  const sockets = new Set<{ destroy(): void }>();
  let handshakeUa: string = "";
  const server = createServer((_req, res) => {
    res.writeHead(403);
    res.end("forbidden");
  });
  server.on("upgrade", (req, socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const path = req.url ?? "/";
    if (path === "/reject-403") {
      socket.end("HTTP/1.1 403 Forbidden\\r\\nContent-Length: 0\\r\\n\\r\\n");
      return;
    }
    const key = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    let response = "HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + key + "\\r\\n";
    if (path === "/proto-mismatch") response += "Sec-WebSocket-Protocol: other\\r\\n";
    socket.write(response + "\\r\\n");
    const chunks: Buffer[] = [];
    receivedByPath.set(path, chunks);
    socket.on("data", (bytes: Buffer) => chunks.push(Buffer.from(bytes)));
    socket.on("error", () => {});

    if (path === "/binary-sizes") {
      handshakeUa = String(req.headers["user-agent"] ?? "");
      // Coalesce multiple small and boundary-sized binary frames into ONE TCP write
      // so payloads share a backing read chunk with headers and neighboring frames.
      const sizes = [0, 1, 3, 125, 126, 65535, 65536];
      const frames: Buffer[] = [
        makeServerFrame(1, Buffer.from("hel"), false),
        makeServerFrame(9, Buffer.from("PP"), true),
        makeServerFrame(0, Buffer.from("lo"), true),
      ];
      for (let s = 0; s < sizes.length; s++) {
        const size = sizes[s] ?? 0;
        const payload = Buffer.alloc(size);
        for (let i = 0; i < size; i++) payload[i] = ((s + 1) * 31 + i) & 255;
        frames.push(makeServerFrame(2, payload, true));
      }
      // Also send a 2-fragment binary message [0xaa, 0xbb, 0xcc, 0xdd].
      frames.push(makeServerFrame(2, Buffer.from([0xaa, 0xbb]), false));
      frames.push(makeServerFrame(0, Buffer.from([0xcc, 0xdd]), true));
      frames.push(makeServerFrame(8, makeClosePayload(1000, "done"), true));
      socket.end(Buffer.concat(frames));
    } else if (path === "/abrupt") {
      setTimeout(() => socket.destroy(), 20);
    } else if (path === "/masked") {
      socket.write(makeServerFrame(1, Buffer.from("x"), true, true));
    } else if (path === "/bad-utf8") {
      socket.write(makeServerFrame(1, Buffer.from([0xff, 0xfe]), true, false));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "ws://127.0.0.1:" + server.address().port;

  try {
    // 2. Binary arraybuffer exact byteLength & content across coalesced frames + fragmented text/binary.
    {
      const ws = new globalThis.WebSocket(base + "/binary-sizes");
      ws.binaryType = "arraybuffer";
      const received: (string | ArrayBuffer)[] = [];
      const closed: CloseEvent = await new Promise((resolve) => {
        ws.onmessage = (event) => {
          received.push(event.data as string | ArrayBuffer);
        };
        ws.onclose = resolve;
      });
      if (handshakeUa !== "node") return 4;
      if (!closed.wasClean || closed.code !== 1000 || closed.reason !== "done") return 5;
      if (received.length !== 9) return 6;
      if (received[0] !== "hello") return 7;
      const sizes = [0, 1, 3, 125, 126, 65535, 65536];
      for (let s = 0; s < sizes.length; s++) {
        const expectedLen = sizes[s] ?? 0;
        const ab = received[s + 1];
        if (!(ab instanceof ArrayBuffer) || ab.byteLength !== expectedLen) return 8;
        const view = new Uint8Array(ab);
        for (let i = 0; i < expectedLen; i++) {
          if (view[i] !== (((s + 1) * 31 + i) & 255)) return 9;
        }
        // Mutating an earlier delivered buffer must never corrupt another message.
        if (expectedLen > 0) view[0] = 0;
      }
      const frag = received[8];
      if (!(frag instanceof ArrayBuffer) || frag.byteLength !== 4) return 10;
      const fragView = new Uint8Array(frag);
      if (fragView[0] !== 0xaa || fragView[1] !== 0xbb || fragView[2] !== 0xcc || fragView[3] !== 0xdd) return 11;
      await new Promise((r) => setTimeout(r, 25));
      const clientFrames = parseClientFrames(receivedByPath.get("/binary-sizes") ?? []);
      const pong = clientFrames.find((f) => f.op === 10);
      if (pong === undefined || pong.data.toString() !== "PP") return 12;
    }

    // Helper for fail paths asserting ErrorEvent with readyState===3 before CloseEvent(1006, false).
    const runFailCase = async (path: string, protocols?: string): Promise<string[]> => {
      const ws = protocols === undefined ? new globalThis.WebSocket(base + path) : new globalThis.WebSocket(base + path, protocols);
      const events: string[] = [];
      await new Promise<void>((resolve) => {
        ws.addEventListener("open", () => events.push("open:" + ws.readyState));
        ws.addEventListener("error", (e) => events.push("error:" + e.constructor.name + ":" + ws.readyState));
        ws.addEventListener("close", (e) => {
          const ce = e as CloseEvent;
          events.push("close:" + ce.code + ":" + ce.reason + ":" + ce.wasClean + ":" + ws.readyState);
          resolve();
        });
      });
      return events;
    };

    // 3. Abrupt server disconnect after open -> open, error(ErrorEvent, CLOSED), close(1006, false).
    const abruptEvents = await runFailCase("/abrupt");
    if (abruptEvents.join("|") !== "open:1|error:ErrorEvent:3|close:1006::false:3") return 13;

    // 4. Masked frame from server -> error(ErrorEvent, CLOSED), close(1006, false), server sees 8:1002.
    const maskedEvents = await runFailCase("/masked");
    if (maskedEvents.join("|") !== "open:1|error:ErrorEvent:3|close:1006::false:3") return 14;
    await new Promise((r) => setTimeout(r, 30));
    const maskedClient = parseClientFrames(receivedByPath.get("/masked") ?? []);
    if (maskedClient.length === 0 || maskedClient[0]?.op !== 8 || maskedClient[0].data.length < 2 || maskedClient[0].data.readUInt16BE(0) !== 1002) return 15;

    // 5. Invalid UTF-8 text from server -> error(ErrorEvent, CLOSED), close(1006, false), server sees 8:1007.
    const utf8Events = await runFailCase("/bad-utf8");
    if (utf8Events.join("|") !== "open:1|error:ErrorEvent:3|close:1006::false:3") return 16;
    await new Promise((r) => setTimeout(r, 30));
    const utf8Client = parseClientFrames(receivedByPath.get("/bad-utf8") ?? []);
    if (utf8Client.length === 0 || utf8Client[0]?.op !== 8 || utf8Client[0].data.length < 2 || utf8Client[0].data.readUInt16BE(0) !== 1007) return 17;

    // 6. HTTP 403 rejection and protocol mismatch -> error(ErrorEvent, CLOSED), close(1006, false).
    const rejectEvents = await runFailCase("/reject-403");
    if (rejectEvents.join("|") !== "error:ErrorEvent:3|close:1006::false:3") return 18;
    const mismatchEvents = await runFailCase("/proto-mismatch", "chat");
    if (mismatchEvents.join("|") !== "error:ErrorEvent:3|close:1006::false:3") return 19;

    return 42;
  } finally {
    for (const s of sockets) s.destroy();
    const stopped = once(server, "close");
    server.close();
    await stopped;
  }
}
`;

export const dnsLookupAsyncSource = `
import { ADDRCONFIG, V4MAPPED, lookup, lookupService } from "node:dns";
import { connect } from "node:net";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { nextTick, versions } from "node:process";
import { lookup as lookupAsync, lookupService as lookupServiceAsync } from "node:dns/promises";

export async function run(): Promise<number> {
  // A lookup that blocks the loop thread settles before the current turn's
  // microtask checkpoint or prevents timers from running while pending.
  let pending = 0;
  let ticksWhilePending = 0;
  const interval = setInterval(() => { if (pending > 0) ticksWhilePending++; }, 1);
  try {
    let pendingAtMicrotask = 0;
    for (let round = 0; round < 40 && ticksWhilePending === 0; round++) {
      const lookups: Promise<unknown>[] = [];
      for (let i = 0; i < 50; i++) {
        pending++;
        lookups.push(lookupAsync("localhost", { family: 4, all: true }).then((addresses) => {
          pending--;
          if (addresses[0]?.address !== "127.0.0.1") throw new Error("missing loopback address");
        }));
      }
      if (round === 0) {
        pendingAtMicrotask = await new Promise<number>((resolve) => {
          queueMicrotask(() => resolve(pending));
        });
      }
      await Promise.all(lookups);
    }
    console.log("dns pending at microtask=" + (pendingAtMicrotask > 0) + " timer ran while pending=" + (ticksWhilePending > 0));
    if (pendingAtMicrotask === 0 || ticksWhilePending === 0) return 11;
    for (const options of [{ order: "ipv4first" }, { order: "ipv6first", verbatim: false }]) {
      const addresses = await lookupAsync("localhost", { all: true, ...options });
      if (addresses.some((entry) => entry.family === 4) && addresses.some((entry) => entry.family === 6)) {
        if (addresses[0].family !== (options.order === "ipv4first" ? 4 : 6)) return 9;
      }
    }
    const ordering: string[] = [];
    const literal = new Promise<number>((resolve, reject) => {
      lookup("::1", { family: "IPv4" }, (error, _address, family) => {
        ordering.push("callback");
        if (error) reject(error);
        else resolve(family);
      });
    });
    const literalPromise = lookupAsync("127.0.0.1", { family: 6 }).then((result) => {
      ordering.push("promise");
      return result.family;
    });
    nextTick(() => ordering.push("tick"));
    queueMicrotask(() => ordering.push("microtask"));
    if ((await literal) !== 6 || (await literalPromise) !== 4) return 10;
    await new Promise((resolve) => setImmediate(resolve));
    if (ordering.indexOf("promise") > ordering.indexOf("microtask") ||
        ordering.indexOf("callback") > ordering.indexOf("tick")) return 12;

    const hinted = await lookupAsync("localhost", { family: 4, hints: ADDRCONFIG | V4MAPPED });
    if (hinted.address !== "127.0.0.1") return 13;
    try {
      lookupAsync("localhost", { family: "IPv4" });
      return 14;
    } catch (error) {
      if (error.code !== "ERR_INVALID_ARG_VALUE") return 15;
    }
    // Node 26 rejects NUL and empty hostnames up front; the Node 24 reference
    // host still resolves them, so only Tint and Node 26+ run these checks.
    if ("tint" in versions || Number(versions.node.split(".")[0]) >= 26) {
      try {
        lookup("bad" + String.fromCharCode(0) + "localhost", () => {});
        return 16;
      } catch (error) {
        if (error.code !== "ERR_INVALID_ARG_VALUE") return 17;
      }
      try {
        await lookupAsync("");
        return 18;
      } catch (error) {
        if (error.code !== "ERR_INVALID_ARG_VALUE") return 19;
      }
    }

    const callbackService = await new Promise<string>((resolve, reject) => {
      lookupService("127.0.0.1", 80, (error, host, service) => {
        if (error) reject(error);
        else resolve(host + "/" + service);
      });
    });
    const service = await lookupServiceAsync("127.0.0.1", 80);
    if (callbackService !== service.hostname + "/" + service.service) return 20;
    try {
      lookupServiceAsync("127.0.0.1", 65536);
      return 21;
    } catch (error) {
      if (error.code !== "ERR_SOCKET_BAD_PORT") return 22;
    }

    let socketEvents = 0;
    const opening = connect({ port: 1, host: "localhost" });
    const closed = once(opening, "close");
    opening.on("lookup", () => { socketEvents++; });
    opening.on("connect", () => { socketEvents++; });
    opening.destroy();
    await closed;
    await lookupAsync("localhost");
    if (socketEvents !== 0) return 23;

    const udp = createSocket("udp4");
    udp.bind(0, "localhost");
    await once(udp, "listening");
    const udpAddress = udp.address();
    const message = once(udp, "message");
    udp.send("looked up", udpAddress.port, "localhost");
    const [data] = await message;
    udp.close();
    if (data.toString() !== "looked up") return 24;
    return 42;
  } finally {
    clearInterval(interval);
  }
}
`;

export {
  m4p2HttpAlsKeepAliveSource,
  m4p3TlsVerificationParitySource,
  m4p4HttpTlsPerfSource,
  m4p4WebApisParitySource,
};

export const m4p4DiagnosticsChannelsSource = `
import diagnostics from "node:diagnostics_channel";
import dns from "node:dns";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";
import dgram from "node:dgram";
import cp, { ChildProcess } from "node:child_process";
import { PerformanceEntry, PerformanceObserver } from "node:perf_hooks";
import proc from "node:process";

function expect(actual: unknown, expected: unknown, label = ""): void {
  if (!Object.is(actual, expected))
    throw new Error(
      (label ? label + ": " : "") +
        "Expected " +
        String(expected) +
        ", got " +
        String(actual),
    );
}

export async function run(): Promise<number> {
  const isTint = "tint" in proc.versions;
  const hasNode26 = isTint || typeof diagnostics.boundedChannel === "function";
  const counts: Record<string, number> = Object.create(null);
  const subs: Array<[string, (msg: any) => void]> = [];
  const watch = (name: string, fn?: (msg: any) => void) => {
    counts[name] = 0;
    const handler = (msg: any) => {
      counts[name] = (counts[name] ?? 0) + 1;
      fn?.(msg);
    };
    diagnostics.subscribe(name, handler);
    subs.push([name, handler]);
  };

  const httpOrder: string[] = [];
  let sawServerReqStartSync = false;
  let serverHeaderSeen = "";
  const server = http.createServer((req, res) => {
    httpOrder.push("listener:request");
    if (req.url === "/fetch") {
      serverHeaderSeen = String(req.headers["x-dc-injected"] ?? "");
    }
    res.writeHead(200, { "x-reply": "ok" });
    res.end("pong");
  });

  watch("http.client.request.created", (m) => {
    expect(m.request instanceof http.ClientRequest, true);
  });
  watch("http.client.request.start", (m) => {
    expect(m.request instanceof http.ClientRequest, true);
  });
  watch("http.client.request.error", (m) => {
    expect(m.request instanceof http.ClientRequest, true);
    expect(m.error instanceof Error, true);
  });
  watch("http.client.response.finish", (m) => {
    expect(m.request instanceof http.ClientRequest, true);
    expect(m.response instanceof http.IncomingMessage, true);
  });
  watch("http.server.response.created", (m) => {
    expect(m.request instanceof http.IncomingMessage, true);
    expect(m.response instanceof http.ServerResponse, true);
  });
  watch("http.server.request.start", (m) => {
    httpOrder.push("dc:server.request.start");
    expect(m.request instanceof http.IncomingMessage, true);
    expect(m.response instanceof http.ServerResponse, true);
    expect(m.socket instanceof net.Socket, true);
    expect(m.server, server);
    sawServerReqStartSync = true;
  });
  watch("http.server.response.finish", (m) => {
    expect(m.request instanceof http.IncomingMessage, true);
    expect(m.response instanceof http.ServerResponse, true);
    expect(m.socket instanceof net.Socket, true);
    expect(m.server, server);
  });
  watch("net.client.socket", (m) => {
    expect(m.socket instanceof net.Socket, true);
  });
  watch("net.server.socket", (m) => {
    expect(m.socket instanceof net.Socket, true);
  });
  watch("tracing:net.server.listen:asyncStart", (m) => {
    expect(m.server instanceof net.Server, true);
  });
  watch("tracing:net.server.listen:asyncEnd", (m) => {
    expect(m.server instanceof net.Server, true);
  });
  watch("tracing:net.server.listen:error", (m) => {
    expect(m.server instanceof net.Server, true);
    expect(m.error instanceof Error, true);
  });
  watch("undici:request:create", (m) => {
    expect(typeof m.request.origin, "string");
    expect(m.request.method, "POST");
    expect(m.request.path, "/fetch");
    expect(typeof m.request.addHeader, "function");
    m.request.addHeader("x-dc-injected", "yes");
  });
  watch("undici:request:headers", (m) => {
    expect(m.response.statusCode, 200);
    expect(Array.isArray(m.response.headers), true);
  });
  watch("undici:request:bodySent");
  watch("undici:request:bodyChunkSent");
  watch("undici:request:bodyChunkReceived");
  watch("undici:request:trailers");
  watch("undici:client:beforeConnect");
  watch("undici:client:connected");
  watch("undici:client:sendHeaders");
  watch("udp.socket", (m) => {
    expect(m.socket instanceof dgram.Socket, true);
  });
  watch("child_process", (m) => {
    expect(m.process instanceof ChildProcess, true);
  });
  watch("tracing:child_process.spawn:start", (m) => {
    expect(m.process instanceof ChildProcess, true);
  });
  watch("tracing:child_process.spawn:end", (m) => {
    expect(m.process instanceof ChildProcess, true);
  });
  watch("http2.client.stream.created");
  watch("http2.client.stream.start");
  watch("http2.client.stream.finish");
  watch("http2.client.stream.close");
  watch("http2.server.stream.created");
  watch("http2.server.stream.start");
  watch("http2.server.stream.finish");
  watch("http2.server.stream.close");

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const port = addr.port;

    // 1. HTTP client request
    await new Promise<void>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/one" }, (res) => {
        res.resume();
        res.on("end", () => resolve());
      });
      req.on("error", reject);
      req.end();
    });
    expect(sawServerReqStartSync, true);
    expect(httpOrder[0], "dc:server.request.start");
    expect(httpOrder[1], "listener:request");
    expect(counts["http.client.request.created"], 1);
    expect(counts["http.client.request.start"], 1);
    expect(counts["http.client.response.finish"], 1);
    expect(counts["http.server.response.created"], 1);
    expect(counts["http.server.request.start"], 1);
    expect(counts["http.server.response.finish"], 1);

    // 2. HTTP client request error
    await new Promise<void>((resolve) => {
      const errReq = http.request({ host: "127.0.0.1", port, path: "/err" });
      errReq.on("error", () => resolve());
      errReq.destroy(new Error("forced-error"));
    });
    expect(counts["http.client.request.error"] >= 1, true);

    // 3. fetch (undici channels + addHeader)
    const fetchRes = await fetch("http://127.0.0.1:" + port + "/fetch", {
      method: "POST",
      body: "payload",
    });
    expect(await fetchRes.text(), "pong");
    expect(serverHeaderSeen, "yes");
    expect(counts["undici:request:create"], 1);
    expect(counts["undici:request:headers"], 1);
    expect(counts["undici:request:bodySent"], 1);
    expect(counts["undici:request:bodyChunkSent"] >= 1, true);
    expect(counts["undici:request:bodyChunkReceived"] >= 1, true);
    expect(counts["undici:request:trailers"], 1);
    expect(counts["undici:client:beforeConnect"] >= 1, true);
    expect(counts["undici:client:connected"] >= 1, true);
    expect(counts["undici:client:sendHeaders"] >= 1, true);
    expect(counts["http.client.request.created"], 2);
    expect(counts["http.server.request.start"], 2);

    // 4. net.server.listen error (EADDRINUSE)
    const dupServer = net.createServer();
    await new Promise<void>((resolve) => {
      dupServer.once("error", () => resolve());
      dupServer.listen(port, "127.0.0.1");
    });
    if (hasNode26) {
      expect(counts["tracing:net.server.listen:asyncStart"] >= 2, true);
      expect(counts["tracing:net.server.listen:asyncEnd"] >= 1, true);
      expect(counts["tracing:net.server.listen:error"] >= 1, true);
    }

    server.close();
    expect(counts["net.client.socket"] >= 1, true);
    expect(counts["net.server.socket"] >= 1, true);

    // 5. dgram udp.socket
    const udp = dgram.createSocket("udp4");
    udp.close();
    expect(counts["udp.socket"], 1);

    // 6. child_process + child_process.spawn
    await new Promise<void>((resolve) => {
      const child = cp.spawn("/bin/sh", ["-c", "exit 0"]);
      child.once("close", () => resolve());
    });
    expect(counts["child_process"], 1);
    if (hasNode26) {
      expect(counts["tracing:child_process.spawn:start"], 1);
      expect(counts["tracing:child_process.spawn:end"], 1);
    }

    // 7. http2 client/server streams
    const h2s = http2.createServer();
    let resolveServerClosed: (() => void) | undefined;
    const serverClosed = new Promise<void>((resolve) => {
      resolveServerClosed = resolve;
    });
    h2s.on("stream", (stream) => {
      stream.resume();
      stream.once("close", () => resolveServerClosed?.());
      stream.respond({ ":status": 200 });
      stream.end("h2ok");
    });
    await new Promise<void>((resolve) => h2s.listen(0, "127.0.0.1", resolve));
    const h2port = (h2s.address() as { port: number }).port;
    const h2c = http2.connect("http://127.0.0.1:" + h2port);
    await new Promise<void>((resolve) => {
      const st = h2c.request({ ":path": "/h2" });
      st.resume();
      st.once("close", () => resolve());
      st.end();
    });
    await serverClosed;
    h2c.close();
    h2s.close();
    if (hasNode26) {
      expect(counts["http2.client.stream.created"] >= 1, true, "h2.c.created");
      expect(counts["http2.client.stream.start"] >= 1, true, "h2.c.start");
      expect(counts["http2.client.stream.finish"] >= 1, true, "h2.c.finish");
      expect(counts["http2.client.stream.close"] >= 1, true, "h2.c.close");
      expect(counts["http2.server.stream.created"] >= 1, true, "h2.s.created");
      expect(counts["http2.server.stream.start"] >= 1, true, "h2.s.start");
      expect(counts["http2.server.stream.finish"] >= 1, true, "h2.s.finish");
      expect(counts["http2.server.stream.close"] >= 1, true, "h2.s.close");
    }
  } finally {
    for (const [name, fn] of subs) diagnostics.unsubscribe(name, fn);
  }

  // 8. perf_hooks Node entry types (http, net, dns)
    const perfEntries: any[] = [];
    const perfObs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) perfEntries.push(entry);
    });
    perfObs.observe({ entryTypes: ["http", "net", "dns"] });
    try {
      const perfHttp = http.createServer((req, res) => {
        res.setHeader("x-perf-res", "ok");
        res.statusCode = 201;
        res.statusMessage = "Created";
        res.end("perf-ok");
      });
      await new Promise<void>((resolve) => perfHttp.listen(0, "127.0.0.1", resolve));
      const perfPort = (perfHttp.address() as { port: number }).port;
      await new Promise<void>((resolve, reject) => {
        const req = http.get(
          {
            host: "127.0.0.1",
            port: perfPort,
            path: "/perf-check?q=1",
            headers: { "x-perf-req": "yes" },
          },
          (res) => {
            res.resume();
            res.on("end", resolve);
          },
        );
        req.on("error", reject);
      });
      await new Promise<void>((resolve) => perfHttp.close(() => resolve()));

      const perfTcp = net.createServer((s) => s.end("hi"));
      await new Promise<void>((resolve) => perfTcp.listen(0, "127.0.0.1", resolve));
      const perfTcpPort = (perfTcp.address() as { port: number }).port;
      await new Promise<void>((resolve, reject) => {
        const s = net.connect(perfTcpPort, "127.0.0.1", () => {
          s.on("end", resolve);
          s.resume();
        });
        s.on("error", reject);
      });
      await new Promise<void>((resolve) => perfTcp.close(() => resolve()));

      await new Promise<void>((resolve, reject) => {
        dns.lookup("localhost", (err) => (err ? reject(err) : resolve()));
      });
      await new Promise<void>((resolve, reject) => {
        dns.lookupService("127.0.0.1", 80, (err) => (err ? reject(err) : resolve()));
      });

      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    } finally {
      perfObs.disconnect();
    }
    const httpClient = perfEntries.find(
      (e) => e.entryType === "http" && e.name === "HttpClient",
    );
    const httpReq = perfEntries.find(
      (e) => e.entryType === "http" && e.name === "HttpRequest",
    );
    const netConn = perfEntries.find(
      (e) => e.entryType === "net" && e.name === "connect",
    );
    const dnsLookup = perfEntries.find(
      (e) => e.entryType === "dns" && e.name === "lookup",
    );
    const dnsService = perfEntries.find(
      (e) => e.entryType === "dns" && e.name === "lookupService",
    );
    expect(httpClient instanceof PerformanceEntry, true, "perf HttpClient");
    expect(httpClient.detail.req.method, "GET", "perf HttpClient req.method");
    expect(httpClient.detail.req.url.endsWith("/perf-check?q=1"), true, "perf HttpClient req.url");
    expect(httpClient.detail.req.headers["x-perf-req"], "yes", "perf HttpClient req.headers");
    expect(httpClient.detail.res.statusCode, 201, "perf HttpClient res.statusCode");
    expect(httpClient.detail.res.statusMessage, "Created", "perf HttpClient res.statusMessage");
    expect(httpClient.detail.res.headers["x-perf-res"], "ok", "perf HttpClient res.headers");
    expect(httpClient.duration >= 0, true, "perf HttpClient duration");
    expect(httpClient.toJSON().name, "HttpClient", "perf HttpClient toJSON");

    expect(httpReq instanceof PerformanceEntry, true, "perf HttpRequest");
    expect(httpReq.detail.req.method, "GET", "perf HttpRequest req.method");
    expect(httpReq.detail.req.url, "/perf-check?q=1", "perf HttpRequest req.url");
    expect(httpReq.detail.req.headers["x-perf-req"], "yes", "perf HttpRequest req.headers");
    expect(httpReq.detail.res.statusCode, 201, "perf HttpRequest res.statusCode");
    expect(httpReq.detail.res.statusMessage, "Created", "perf HttpRequest res.statusMessage");
    expect(httpReq.detail.res.headers["x-perf-res"], "ok", "perf HttpRequest res.headers");

    expect(netConn instanceof PerformanceEntry, true, "perf net connect");
    expect(netConn.detail.host, "127.0.0.1", "perf net host");
    expect(typeof netConn.detail.port === "number" && netConn.detail.port > 0, true, "perf net port");

    expect(dnsLookup instanceof PerformanceEntry, true, "perf dns lookup");
    expect(dnsLookup.detail.hostname, "localhost", "perf dns lookup hostname");
    expect(typeof dnsLookup.detail.family, "number", "perf dns lookup family");
    expect(typeof dnsLookup.detail.hints, "number", "perf dns lookup hints");
    expect(typeof dnsLookup.detail.verbatim, "boolean", "perf dns lookup verbatim");
    expect(Array.isArray(dnsLookup.detail.addresses) && dnsLookup.detail.addresses.length > 0, true, "perf dns lookup addresses");

    expect(dnsService instanceof PerformanceEntry, true, "perf dns lookupService");
    expect(dnsService.detail.host, "127.0.0.1", "perf dns lookupService host");
    expect(dnsService.detail.port, 80, "perf dns lookupService port");
    expect(typeof dnsService.detail.hostname === "string" && dnsService.detail.hostname.length > 0, true, "perf dns lookupService hostname");
    expect(typeof dnsService.detail.service === "string" && dnsService.detail.service.length > 0, true, "perf dns lookupService service");
  return 42;
}
`;

export type NodeNetSuiteCaseName =
  | "m4p1-typed"
  | "m4p1-dns"
  | "dns-lookup-async"
  | "m4p1-net"
  | "m4p2-http-mixed"
  | "m4p2-http-typed"
  | "m4p2-http-untyped"
  | "m4p2-http-als-keepalive"
  | "m4p3-udp"
  | "m4p3-tls"
  | "m4p3-https"
  | "m4p3-tls-verification-parity"
  | "m4p4-http2"
  | "m4p4-http"
  | "m4p4-http-formdata-typed"
  | "m4p4-http-ws"
  | "m4p4-http-tls-perf"
  | "m4p4-web-apis-parity"
  | "m4p4-diagnostics-channels";

const netCases: readonly {
  readonly name: NodeNetSuiteCaseName;
  readonly specifier: string;
  readonly id: string;
  readonly text: string;
  readonly deps: readonly [string, string][];
}[] = [
  {
    name: "m4p1-typed",
    specifier: "./m4p1-typed.ts",
    id: "fixture:m4p1-typed",
    text: m4p1TypedSource,
    deps: nodeBuiltinDeps(["dns", "dns/promises", "dgram", "buffer", "events"]),
  },
  {
    name: "m4p1-dns",
    specifier: "./m4p1-dns.ts",
    id: "fixture:m4p1-dns",
    text: stripTypeScriptTypes(m4p1DnsSource),
    deps: nodeBuiltinDeps([
      "dns",
      "dns/promises",
      "dgram",
      "net",
      "buffer",
      "events",
    ]),
  },
  {
    name: "dns-lookup-async",
    specifier: "./dns-lookup-async.ts",
    id: "fixture:dns-lookup-async",
    text: stripTypeScriptTypes(dnsLookupAsyncSource),
    deps: [
      ...nodeBuiltinDeps(["dns", "dns/promises", "net", "dgram", "events"]),
      ["node:process", nodeProcessModule],
    ],
  },
  {
    name: "m4p1-net",
    specifier: "./m4p1-net.ts",
    id: "fixture:m4p1-net",
    text: m4p1NetSource,
    deps: [
      ...nodeBuiltinDeps([
        "net",
        "http",
        "dgram",
        "dns",
        "dns/promises",
        "buffer",
        "events",
        "stream",
      ]),
      ["node:process", nodeProcessModule],
    ],
  },
  {
    name: "m4p2-http-mixed",
    specifier: "./m4p2-http-mixed.ts",
    id: "fixture:m4p2-http-mixed",
    text: m4p2HttpMixedSource,
    deps: nodeBuiltinDeps(["http", "net", "events", "buffer", "stream"]),
  },
  {
    name: "m4p2-http-typed",
    specifier: "./m4p2-http-typed.ts",
    id: "fixture:m4p2-http-typed",
    text: m4p2HttpTypedSource,
    deps: nodeBuiltinDeps(["http", "net", "events", "buffer"]),
  },
  {
    name: "m4p2-http-untyped",
    specifier: "./m4p2-http-untyped.ts",
    id: "fixture:m4p2-http-untyped",
    text: m4p2HttpUntypedSource,
    deps: nodeBuiltinDeps(["http", "net", "events", "buffer"]),
  },
  {
    name: "m4p2-http-als-keepalive",
    specifier: "./m4p2-http-als-keepalive.ts",
    id: "fixture:m4p2-http-als-keepalive",
    text: m4p2HttpAlsKeepAliveSource,
    deps: nodeBuiltinDeps(["async_hooks", "events", "http", "https"]),
  },
  {
    name: "m4p3-udp",
    specifier: "./m4p3-udp.ts",
    id: "fixture:m4p3-udp",
    text: stripTypeScriptTypes(m4p3UdpSource),
    deps: nodeBuiltinDeps(["dgram", "events", "buffer"]),
  },
  {
    name: "m4p3-tls",
    specifier: "./m4p3-tls.ts",
    id: "fixture:m4p3-tls",
    text: m4p3TlsSource,
    deps: nodeBuiltinDeps(["tls", "events", "net"]),
  },
  {
    name: "m4p3-https",
    specifier: "./m4p3-https.ts",
    id: "fixture:m4p3-https",
    text: m4p3HttpsSource,
    deps: nodeBuiltinDeps(["https", "events"]),
  },
  {
    name: "m4p3-tls-verification-parity",
    specifier: "./m4p3-tls-verification-parity.ts",
    id: "fixture:m4p3-tls-verification-parity",
    text: m4p3TlsVerificationParitySource,
    deps: nodeBuiltinDeps(["events", "https", "net", "tls"]),
  },
  {
    name: "m4p4-http2",
    specifier: "./m4p4-http2.ts",
    id: "fixture:m4p4-http2",
    text: m4p4Http2Source,
    deps: nodeBuiltinDeps(["http2", "events", "net", "buffer"]),
  },
  {
    name: "m4p4-http",
    specifier: "./m4p4-http.ts",
    id: "fixture:m4p4-http",
    text: m4p4WebNetworkSource,
    deps: nodeBuiltinDeps(["http", "events", "buffer"]),
  },
  {
    name: "m4p4-http-formdata-typed",
    specifier: "./m4p4-http-formdata-typed.ts",
    id: "fixture:m4p4-http-formdata-typed",
    text: m4p4WebFormDataTypedSource,
    deps: nodeBuiltinDeps(["http", "events", "buffer"]),
  },
  {
    name: "m4p4-http-ws",
    specifier: "./m4p4-http-ws.ts",
    id: "fixture:m4p4-http-ws",
    text: m4p4WebsocketSource,
    deps: nodeBuiltinDeps(["http", "events", "crypto", "buffer"]),
  },
  {
    name: "m4p4-http-tls-perf",
    specifier: "./m4p4-http-tls-perf.ts",
    id: "fixture:m4p4-http-tls-perf",
    text: m4p4HttpTlsPerfSource,
    deps: nodeBuiltinDeps([
      "http",
      "https",
      "http2",
      "net",
      "tls",
      "events",
      "buffer",
    ]),
  },
  {
    name: "m4p4-web-apis-parity",
    specifier: "./m4p4-web-apis-parity.ts",
    id: "fixture:m4p4-web-apis-parity",
    text: m4p4WebApisParitySource,
    deps: nodeBuiltinDeps(["http", "crypto", "events", "buffer", "stream/web"]),
  },
  {
    name: "m4p4-diagnostics-channels",
    specifier: "./m4p4-diagnostics-channels.ts",
    id: "fixture:m4p4-diagnostics-channels",
    text: m4p4DiagnosticsChannelsSource,
    deps: [
      ["node:process", nodeProcessModule],
      ...nodeBuiltinDeps([
        "diagnostics_channel",
        "dns",
        "http",
        "http2",
        "net",
        "dgram",
        "child_process",
        "perf_hooks",
      ]),
    ],
  },
];

const netCoreCases = netCases.filter(
  (entry) => !entry.name.startsWith("m4p4-"),
);
const netWebCases = netCases.filter((entry) => entry.name.startsWith("m4p4-"));

function buildNetSuiteImage(
  suiteName: "node-net-core-suite" | "node-net-web-suite",
  cases: typeof netCases,
): string {
  const dispatcher = generalRunDispatcher(cases);
  const runtime = "packages/native-runtime/src/node/";
  return sharedFixtureImage(
    suiteName,
    [dispatcher, ...cases.map((entry) => entry.text)],
    () => {
      let general: readonly string[] | undefined;
      const built = prepareHostedFixture(
        dispatcher,
        suiteName,
        [
          ["node:process", nodeProcessModule],
          ...cases.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        cases.map(({ id, text, deps }) => parseFixtureModule(id, text, deps)),
        [],
        [],
        {
          nodeEventLoop: true,
          // m4p4-http allocates 3x 16 MiB buffers in checkResponse16() right
          // after checkEchoBig()'s 4 MiB loopback echo; on arm64 semi-space
          // GC, 128 MiB total = 64 MiB semispace, which intermittently OOMs.
          // m4p2-http-als-keepalive and m4p3-tls-verification-parity also use
          // 256 MiB / 2 MiB allocation capacity.
          managedBytes: 268435456,
          allocationCapacity: 2097152,
          onGeneralFallback(modules) {
            general = modules;
          },
        },
      );
      if (general !== undefined) {
        if (suiteName === "node-net-core-suite") {
          assert.ok(
            !general.includes(runtime + "web-network.ts"),
            "Web networking must stay out of core net/http/tls suite",
          );
        }
        assert.ok(
          !general.includes(runtime + "buffer.ts"),
          "node:buffer must remain typed",
        );
        assert.ok(
          !general.includes(runtime + "path-cwd.ts"),
          "path-cwd must remain typed",
        );
        assert.ok(
          !general.includes(runtime + "process-host.ts"),
          "process-host must remain typed",
        );
      }
      return built;
    },
  );
}

/** Run one M4 networking case natively in its own isolated LLDB process using
 * its shared cached suite binary (`node-net-core-suite` for M4.P1–P3 or
 * `node-net-web-suite` for M4.P4). */
export function runNodeNetSuiteCase(
  caseName: NodeNetSuiteCaseName,
  options: {
    readonly runs?: number;
    readonly expectedStatus?: number;
  } = {},
): readonly NativeResult[] {
  const isWeb = caseName.startsWith("m4p4-");
  const binary = isWeb
    ? buildNetSuiteImage("node-net-web-suite", netWebCases)
    : buildNetSuiteImage("node-net-core-suite", netCoreCases);
  const extraArgs =
    caseName === "m4p1-net" ? ["/tmp/tint-net-" + randomUUID()] : [];
  return runNativeSuiteCase(binary, [caseName, ...extraArgs], {
    ...options,
    cleanup: true,
  });
}
