import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";
const osModule =
  process.platform === "darwin"
    ? runtime + "os-darwin.ts"
    : runtime + "os-linux.ts";

const inlineAssert = `
function eq(a: unknown, b: unknown, label = ""): void {
  if (a !== b) throw new Error("eq failed " + label + ": " + String(a) + " !== " + String(b));
}
function ok(v: unknown, label = ""): void {
  if (!v) throw new Error("ok failed " + label);
}
function throws(fn: () => void, code?: string): void {
  try {
    fn();
  } catch (err) {
    if (code !== undefined) {
      if (!(err instanceof Error) || Reflect.get(err, "code") !== code) {
        throw new Error("expected error code " + code);
      }
    }
    return;
  }
  throw new Error("expected function to throw");
}
`;

const coreGapSource = `
import constants, { O_RDONLY, ENOENT, SIGINT } from "node:constants";
import sys, { format as sysFormat } from "node:sys";
import pathPosix from "node:path/posix";
import pathWin32 from "node:path/win32";
import timers, { promises as timersPromises } from "node:timers";
import url, { fileURLToPathBuffer } from "node:url";
import { Buffer } from "node:buffer";
import fs, {
  globSync,
  glob as fsGlobCb,
  mkdtempDisposableSync,
  openAsBlob,
  FileReadStream,
  FileWriteStream,
} from "node:fs";
import fsPromises, {
  glob as fsPromisesGlob,
  mkdtempDisposable,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import mod, {
  Module,
  findPackageJSON,
  createRequire,
  syncBuiltinESMExports,
  globalPaths,
} from "node:module";
${inlineAssert}

export async function run(): Promise<number> {
  // 1. node:constants & node:sys
  eq(typeof O_RDONLY, "number");
  eq(typeof ENOENT, "number");
  eq(typeof SIGINT, "number");
  eq(constants.O_RDONLY, O_RDONLY);
  eq(sysFormat("%s:%d", "ok", 7), "ok:7");
  eq(typeof sys.inspect, "function");

  // 2. path/posix & path/win32 matchesGlob
  eq(pathPosix.matchesGlob("/foo/bar/baz.ts", "/foo/**/*.ts"), true);
  eq(pathPosix.matchesGlob("/foo/bar/baz.js", "/foo/**/*.ts"), false);
  eq(pathWin32.matchesGlob("a\\\\b\\\\c.txt", "a/**\\\\*.txt"), true);

  // 3. node:timers.promises
  eq(timers.promises, timersPromises);
  const timerVal = await timersPromises.setTimeout(1, "done");
  eq(timerVal, "done");

  // 4. node:url fileURLToPathBuffer
  const pathBuf = fileURLToPathBuffer("file:///tmp/hello%20world.txt");
  eq(Buffer.isBuffer(pathBuf), true);
  eq(pathBuf.toString("utf8"), "/tmp/hello world.txt");
  eq(url.fileURLToPathBuffer, fileURLToPathBuffer);

  // 5. node:fs & node:fs/promises additions
  eq(FileReadStream, fs.ReadStream);
  eq(FileWriteStream, fs.WriteStream);
  const tmpDisp = mkdtempDisposableSync(path.join(os.tmpdir(), "tint-gap-"));
  try {
    fs.mkdirSync(path.join(tmpDisp.path, "sub"));
    fs.writeFileSync(path.join(tmpDisp.path, "a.txt"), "alpha");
    fs.writeFileSync(path.join(tmpDisp.path, "sub", "b.txt"), "beta");
    fs.writeFileSync(path.join(tmpDisp.path, "sub", "c.md"), "gamma");

    const syncMatches = globSync("**/*.txt", { cwd: tmpDisp.path }).sort();
    eq(syncMatches.join(","), "a.txt,sub/b.txt");

    const cbMatches = await new Promise<string[]>((resolve, reject) => {
      fsGlobCb("**/*.md", { cwd: tmpDisp.path }, (err, matches) => {
        if (err) reject(err);
        else resolve(matches.map(String));
      });
    });
    eq(cbMatches.join(","), "sub/c.md");

    const asyncMatches: string[] = [];
    for await (const entry of fsPromisesGlob("**/*.txt", { cwd: tmpDisp.path })) {
      asyncMatches.push(String(entry));
    }
    asyncMatches.sort();
    eq(asyncMatches.join(","), "a.txt,sub/b.txt");

    const openedBlob = await openAsBlob(path.join(tmpDisp.path, "a.txt"), {
      type: "text/plain",
    });
    eq(openedBlob.type, "text/plain");
    eq(await openedBlob.text(), "alpha");

    // 6. process.loadEnvFile & process helpers
    const envPath = path.join(tmpDisp.path, ".env");
    fs.writeFileSync(
      envPath,
      [
        "# comment",
        "TINT_GAP_A=hello",
        'export TINT_GAP_B="line1\\\\nline2"',
        "TINT_GAP_C='single' # ignored",
        "TINT_GAP_EXISTING=should_not_override",
      ].join("\\n"),
    );
    process.env.TINT_GAP_EXISTING = "keep_me";
    delete process.env.TINT_GAP_A;
    delete process.env.TINT_GAP_B;
    process.loadEnvFile(envPath);
    eq(process.env.TINT_GAP_A, "hello");
    eq(process.env.TINT_GAP_B, "line1\\nline2");
    eq(process.env.TINT_GAP_EXISTING, "keep_me");
    delete process.env.TINT_GAP_A;
    delete process.env.TINT_GAP_B;
    delete process.env.TINT_GAP_C;
    delete process.env.TINT_GAP_EXISTING;

    eq(process.getBuiltinModule("node:process"), process);
    eq(process.getBuiltinModule("process"), process);
    eq(process.hasUncaughtExceptionCaptureCallback(), false);
    const cb = () => {};
    process.setUncaughtExceptionCaptureCallback(cb);
    eq(process.hasUncaughtExceptionCaptureCallback(), true);
    throws(
      () => process.setUncaughtExceptionCaptureCallback(cb),
      "ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET",
    );
    process.setUncaughtExceptionCaptureCallback(null);
    eq(process.hasUncaughtExceptionCaptureCallback(), false);
    eq(typeof process.reallyExit, "function");
    eq(Array.isArray(process.getActiveResourcesInfo()), true);
    eq(typeof process.constrainedMemory(), "number");
    eq(typeof process.availableMemory(), "number");
    eq(typeof process.features, "object");
    eq(process.features.tls, true);
    eq(typeof process.sourceMapsEnabled, "boolean");
    process.setSourceMapsEnabled(true);
    eq(process.sourceMapsEnabled, true);
    process.setSourceMapsEnabled(false);

    // 7. node:module additions
    const realTmp = fs.realpathSync(tmpDisp.path);
    fs.writeFileSync(
      path.join(realTmp, "package.json"),
      JSON.stringify({ name: "gap-pkg", version: "1.0.0" }),
    );
    const pkgPath = findPackageJSON("./sub/b.txt", path.join(realTmp, "index.js"));
    eq(pkgPath, path.join(realTmp, "package.json"));
    const req = createRequire(path.join(realTmp, "index.js"));
    eq(req.resolve("./package.json"), path.join(realTmp, "package.json"));
    const loadedPkg = req("./package.json") as { name: string };
    eq(loadedPkg.name, "gap-pkg");
    eq(req.resolve.paths("node:fs"), null);
    eq(typeof Module, "function");
    eq(mod.Module, Module);
    syncBuiltinESMExports();
    eq(Array.isArray(globalPaths), true);
  } finally {
    tmpDisp.remove();
  }
  eq(fs.existsSync(tmpDisp.path), false);

  const asyncTmp = await mkdtempDisposable(path.join(os.tmpdir(), "tint-agap-"));
  eq(fs.existsSync(asyncTmp.path), true);
  await asyncTmp.remove();
  eq(fs.existsSync(asyncTmp.path), false);

  return 42;
}
`;

const netGapSource = `
import http, {
  WebSocket as HttpWebSocket,
  CloseEvent as HttpCloseEvent,
  MessageEvent as HttpMessageEvent,
  setMaxIdleHTTPParsers,
} from "node:http";
import dns, { NOTFOUND, NODATA, TIMEOUT, CANCELLED } from "node:dns";
import dnsPromises from "node:dns/promises";
import { BlockList, SocketAddress } from "node:net";
import tls, {
  getCACertificates,
  setDefaultCACertificates,
  DEFAULT_CIPHERS,
  CLIENT_RENEG_LIMIT,
  CLIENT_RENEG_WINDOW,
} from "node:tls";
${inlineAssert}

export async function run(): Promise<number> {
  // 1. node:http extras
  eq(typeof HttpWebSocket, "function");
  eq(typeof HttpCloseEvent, "function");
  eq(typeof HttpMessageEvent, "function");
  eq(http.WebSocket, HttpWebSocket);
  setMaxIdleHTTPParsers(500);
  throws(() => setMaxIdleHTTPParsers(0));

  // 2. node:dns & node:dns/promises constants
  eq(NOTFOUND, "ENOTFOUND");
  eq(NODATA, "ENODATA");
  eq(TIMEOUT, "ETIMEOUT");
  eq(CANCELLED, "ECANCELLED");
  eq(dns.NOTFOUND, "ENOTFOUND");
  eq(dnsPromises.NOTFOUND, "ENOTFOUND");

  // 3. node:net BlockList
  const bl = new BlockList();
  eq(BlockList.isBlockList(bl), true);
  eq(BlockList.isBlockList({}), false);
  bl.addAddress("192.168.1.5");
  bl.addRange("10.0.0.1", "10.0.0.10");
  bl.addSubnet("172.16.0.0", 12);
  bl.addAddress(new SocketAddress({ address: "2001:db8::1", family: "ipv6" }));
  bl.addSubnet("fe80::", 10, "ipv6");
  eq(bl.check("192.168.1.5"), true);
  eq(bl.check("192.168.1.6"), false);
  eq(bl.check("10.0.0.5"), true);
  eq(bl.check("10.0.0.11"), false);
  eq(bl.check("172.31.255.255"), true);
  eq(bl.check("172.32.0.0"), false);
  eq(bl.check("::ffff:192.168.1.5", "ipv6"), true);
  eq(bl.check("2001:db8::1", "ipv6"), true);
  eq(bl.check("fe80::1234", "ipv6"), true);
  eq(bl.check("2001:db8::2", "ipv6"), false);
  eq(bl.rules.length, 5);

  // 4. node:tls CA helpers & constants
  eq(typeof DEFAULT_CIPHERS, "string");
  ok(DEFAULT_CIPHERS.length > 0);
  eq(CLIENT_RENEG_LIMIT, 3);
  eq(CLIENT_RENEG_WINDOW, 600);
  const bundled = getCACertificates("bundled");
  eq(Array.isArray(bundled), true);
  const extra = getCACertificates("extra");
  eq(Array.isArray(extra), true);
  eq(tls.getCACertificates, getCACertificates);
  const prevDefault = getCACertificates("default");
  if (bundled.length > 0 && bundled[0] !== undefined) {
    setDefaultCACertificates([bundled[0]]);
    eq(getCACertificates("default").length, 1);
  } else {
    setDefaultCACertificates([]);
    eq(getCACertificates("default").length, 0);
  }
  setDefaultCACertificates(prevDefault);

  return 42;
}
`;

const cryptoAndBufferGapSource = `
import {
  Buffer,
  SlowBuffer,
  atob as bufAtob,
  btoa as bufBtoa,
  Blob as BufBlob,
  File as BufFile,
  resolveObjectURL,
} from "node:buffer";
import { createSecretKey } from "node:crypto";
import utilTypes from "node:util/types";
${inlineAssert}

export async function run(): Promise<number> {
  // 1. node:buffer extras
  const sb = SlowBuffer(4);
  eq(Buffer.isBuffer(sb), true);
  eq(sb.length, 4);
  eq(bufAtob(bufBtoa("hello")), "hello");
  eq(typeof BufBlob, "function");
  eq(typeof BufFile, "function");
  const blobForUrl = new BufBlob(["tint-blob"], { type: "text/plain" });
  const objUrl = URL.createObjectURL(blobForUrl);
  const resolvedBlob = resolveObjectURL(objUrl);
  ok(resolvedBlob !== undefined);
  eq(await resolvedBlob!.text(), "tint-blob");
  URL.revokeObjectURL(objUrl);
  eq(resolveObjectURL(objUrl), undefined);

  // 2. node:util/types isKeyObject & isCryptoKey
  const secretKey = createSecretKey(Buffer.from("0123456789abcdef"));
  eq(utilTypes.isKeyObject(secretKey), true);
  eq(utilTypes.isKeyObject({}), false);
  const cryptoKey = await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  eq(utilTypes.isCryptoKey(cryptoKey), true);
  eq(utilTypes.isCryptoKey(secretKey), false);

  // 3. navigator global
  eq(typeof navigator, "object");
  eq(typeof navigator.hardwareConcurrency, "number");
  ok(navigator.hardwareConcurrency >= 1);
  eq(typeof navigator.userAgent, "string");
  ok(navigator.userAgent.length > 0);
  eq(typeof navigator.language, "string");
  eq(Array.isArray(navigator.languages), true);

  return 42;
}
`;

test("core stdlib gap closure matches Node.js", async () => {
  const js = stripTypeScriptTypes(coreGapSource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("network stdlib gap closure matches Node.js", async () => {
  const js = stripTypeScriptTypes(netGapSource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("crypto and buffer stdlib gap closure matches Node.js", async () => {
  const js = stripTypeScriptTypes(cryptoAndBufferGapSource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("core stdlib gap closure runs natively under LLDB", () => {
  const binary = sharedFixtureImage(
    "node-stdlib-gap-core",
    [coreGapSource, osModule],
    () =>
      prepareHostedFixture(
        coreGapSource,
        "node-stdlib-gap-core",
        [
          ["node:constants", runtime + "constants.ts"],
          ["node:sys", runtime + "sys.ts"],
          ["node:path/posix", runtime + "path-posix.ts"],
          ["node:path/win32", runtime + "path-win32.ts"],
          ["node:timers", runtime + "timers.ts"],
          ["node:url", runtime + "url.ts"],
          ["node:buffer", runtime + "buffer.ts"],
          ["node:fs", runtime + "fs.ts"],
          ["node:fs/promises", runtime + "fs-promises.ts"],
          ["node:os", osModule],
          ["node:path", runtime + "path.ts"],
          ["node:process", runtime + "process-stdio.ts"],
          ["node:module", runtime + "module.ts"],
        ],
        [],
        [],
        [],
        {
          nodeEventLoop: true,
          optimization: "none",
          managedBytes: 134217728,
          allocationCapacity: 1048576,
        },
      ),
  );
  runNativeSuiteCase(binary, [], {
    cleanup: false,
    expectedStatus: 42,
  });
});

test("network stdlib gap closure runs natively under LLDB", () => {
  const binary = sharedFixtureImage("node-stdlib-gap-net", [netGapSource], () =>
    prepareHostedFixture(
      netGapSource,
      "node-stdlib-gap-net",
      [
        ["node:http", runtime + "http.ts"],
        ["node:dns", runtime + "dns.ts"],
        ["node:dns/promises", runtime + "dns-promises.ts"],
        ["node:net", runtime + "net.ts"],
        ["node:tls", runtime + "tls.ts"],
      ],
      [],
      [],
      [],
      {
        nodeEventLoop: true,
        optimization: "none",
        managedBytes: 134217728,
        allocationCapacity: 1048576,
      },
    ),
  );
  runNativeSuiteCase(binary, [], {
    cleanup: false,
    expectedStatus: 42,
  });
});

test("crypto and buffer stdlib gap closure runs natively under LLDB", () => {
  const binary = sharedFixtureImage(
    "node-stdlib-gap-crypto",
    [cryptoAndBufferGapSource],
    () =>
      prepareHostedFixture(
        cryptoAndBufferGapSource,
        "node-stdlib-gap-crypto",
        [
          ["node:buffer", runtime + "buffer.ts"],
          ["node:crypto", runtime + "crypto-streams.ts"],
          ["node:util/types", runtime + "util-types.ts"],
        ],
        [],
        [],
        [],
        {
          nodeEventLoop: true,
          optimization: "none",
          managedBytes: 134217728,
          allocationCapacity: 1048576,
        },
      ),
  );
  runNativeSuiteCase(binary, [], {
    cleanup: false,
    expectedStatus: 42,
  });
});
