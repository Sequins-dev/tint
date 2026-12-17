import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";
const osModule =
  process.platform === "darwin"
    ? runtime + "os-darwin.ts"
    : runtime + "os-linux.ts";

const coreGapSource = `
import assert from "node:assert/strict";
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

export async function run(): Promise<number> {
  // 1. node:constants & node:sys
  assert.equal(typeof O_RDONLY, "number");
  assert.equal(typeof ENOENT, "number");
  assert.equal(typeof SIGINT, "number");
  assert.equal(constants.O_RDONLY, O_RDONLY);
  assert.equal(sysFormat("%s:%d", "ok", 7), "ok:7");
  assert.equal(typeof sys.inspect, "function");

  // 2. path/posix & path/win32 matchesGlob
  assert.equal(pathPosix.matchesGlob("/foo/bar/baz.ts", "/foo/**/*.ts"), true);
  assert.equal(pathPosix.matchesGlob("/foo/bar/baz.js", "/foo/**/*.ts"), false);
  assert.equal(pathWin32.matchesGlob("a\\\\b\\\\c.txt", "a/**\\\\*.txt"), true);

  // 3. node:timers.promises
  assert.equal(timers.promises, timersPromises);
  const timerVal = await timersPromises.setTimeout(1, "done");
  assert.equal(timerVal, "done");

  // 4. node:url fileURLToPathBuffer
  const pathBuf = fileURLToPathBuffer("file:///tmp/hello%20world.txt");
  assert.equal(Buffer.isBuffer(pathBuf), true);
  assert.equal(pathBuf.toString("utf8"), "/tmp/hello world.txt");
  assert.equal(url.fileURLToPathBuffer, fileURLToPathBuffer);

  // 5. node:fs & node:fs/promises additions
  assert.equal(FileReadStream, fs.ReadStream);
  assert.equal(FileWriteStream, fs.WriteStream);
  const tmpDisp = mkdtempDisposableSync(path.join(os.tmpdir(), "tint-gap-"));
  try {
    fs.mkdirSync(path.join(tmpDisp.path, "sub"));
    fs.writeFileSync(path.join(tmpDisp.path, "a.txt"), "alpha");
    fs.writeFileSync(path.join(tmpDisp.path, "sub", "b.txt"), "beta");
    fs.writeFileSync(path.join(tmpDisp.path, "sub", "c.md"), "gamma");

    const syncMatches = globSync("**/*.txt", { cwd: tmpDisp.path }).sort();
    assert.deepEqual(syncMatches, ["a.txt", "sub/b.txt"]);

    const cbMatches = await new Promise<string[]>((resolve, reject) => {
      fsGlobCb("**/*.md", { cwd: tmpDisp.path }, (err, matches) => {
        if (err) reject(err);
        else resolve(matches.map(String));
      });
    });
    assert.deepEqual(cbMatches, ["sub/c.md"]);

    const asyncMatches: string[] = [];
    for await (const entry of fsPromisesGlob("**/*.txt", { cwd: tmpDisp.path })) {
      asyncMatches.push(String(entry));
    }
    asyncMatches.sort();
    assert.deepEqual(asyncMatches, ["a.txt", "sub/b.txt"]);

    const openedBlob = await openAsBlob(path.join(tmpDisp.path, "a.txt"), {
      type: "text/plain",
    });
    assert.equal(openedBlob.type, "text/plain");
    assert.equal(await openedBlob.text(), "alpha");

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
    assert.equal(process.env.TINT_GAP_A, "hello");
    assert.equal(process.env.TINT_GAP_B, "line1\\nline2");
    assert.equal(process.env.TINT_GAP_EXISTING, "keep_me");
    delete process.env.TINT_GAP_A;
    delete process.env.TINT_GAP_B;
    delete process.env.TINT_GAP_C;
    delete process.env.TINT_GAP_EXISTING;

    assert.equal(process.getBuiltinModule("node:process"), process);
    assert.equal(process.getBuiltinModule("process"), process);
    assert.equal(process.hasUncaughtExceptionCaptureCallback(), false);
    const cb = () => {};
    process.setUncaughtExceptionCaptureCallback(cb);
    assert.equal(process.hasUncaughtExceptionCaptureCallback(), true);
    assert.throws(
      () => process.setUncaughtExceptionCaptureCallback(cb),
      (err: unknown) =>
        err instanceof Error &&
        Reflect.get(err, "code") === "ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET",
    );
    process.setUncaughtExceptionCaptureCallback(null);
    assert.equal(process.hasUncaughtExceptionCaptureCallback(), false);
    assert.equal(typeof process.reallyExit, "function");
    assert.equal(Array.isArray(process.getActiveResourcesInfo()), true);
    assert.equal(typeof process.constrainedMemory(), "number");
    assert.equal(typeof process.availableMemory(), "number");
    assert.equal(typeof process.features, "object");
    assert.equal(process.features.tls, true);
    assert.equal(typeof process.sourceMapsEnabled, "boolean");
    process.setSourceMapsEnabled(true);
    assert.equal(process.sourceMapsEnabled, true);
    process.setSourceMapsEnabled(false);

    // 7. node:module additions
    const realTmp = fs.realpathSync(tmpDisp.path);
    fs.writeFileSync(
      path.join(realTmp, "package.json"),
      JSON.stringify({ name: "gap-pkg", version: "1.0.0" }),
    );
    const pkgPath = findPackageJSON("./sub/b.txt", path.join(realTmp, "index.js"));
    assert.equal(pkgPath, path.join(realTmp, "package.json"));
    const req = createRequire(path.join(realTmp, "index.js"));
    assert.equal(req.resolve("./package.json"), path.join(realTmp, "package.json"));
    const loadedPkg = req("./package.json") as { name: string };
    assert.equal(loadedPkg.name, "gap-pkg");
    assert.equal(req.resolve.paths("node:fs"), null);
    assert.equal(typeof Module, "function");
    assert.equal(mod.Module, Module);
    syncBuiltinESMExports();
    assert.equal(Array.isArray(globalPaths), true);
  } finally {
    tmpDisp.remove();
  }
  assert.equal(fs.existsSync(tmpDisp.path), false);

  const asyncTmp = await mkdtempDisposable(path.join(os.tmpdir(), "tint-agap-"));
  assert.equal(fs.existsSync(asyncTmp.path), true);
  await asyncTmp.remove();
  assert.equal(fs.existsSync(asyncTmp.path), false);

  return 42;
}
`;

const networkAndCryptoGapSource = `
import assert from "node:assert/strict";
import http, {
  WebSocket as HttpWebSocket,
  CloseEvent as HttpCloseEvent,
  MessageEvent as HttpMessageEvent,
  setMaxIdleHTTPParsers,
} from "node:http";
import dns, { NOTFOUND, NODATA, TIMEOUT, CANCELLED } from "node:dns";
import dnsPromises from "node:dns/promises";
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
import { BlockList, SocketAddress } from "node:net";
import tls, {
  getCACertificates,
  setDefaultCACertificates,
  DEFAULT_CIPHERS,
  CLIENT_RENEG_LIMIT,
  CLIENT_RENEG_WINDOW,
} from "node:tls";
import process from "node:process";

export async function run(): Promise<number> {
  // 1. node:http extras
  assert.equal(typeof HttpWebSocket, "function");
  assert.equal(typeof HttpCloseEvent, "function");
  assert.equal(typeof HttpMessageEvent, "function");
  assert.equal(http.WebSocket, HttpWebSocket);
  setMaxIdleHTTPParsers(500);
  assert.throws(() => setMaxIdleHTTPParsers(0));

  // 2. node:dns & node:dns/promises constants
  assert.equal(NOTFOUND, "ENOTFOUND");
  assert.equal(NODATA, "ENODATA");
  assert.equal(TIMEOUT, "ETIMEOUT");
  assert.equal(CANCELLED, "ECANCELLED");
  assert.equal(dns.NOTFOUND, "ENOTFOUND");
  assert.equal(dnsPromises.NOTFOUND, "ENOTFOUND");

  // 3. node:buffer extras
  const sb = SlowBuffer(4);
  assert.equal(Buffer.isBuffer(sb), true);
  assert.equal(sb.length, 4);
  assert.equal(bufAtob(bufBtoa("hello")), "hello");
  assert.equal(typeof BufBlob, "function");
  assert.equal(typeof BufFile, "function");
  const blobForUrl = new BufBlob(["tint-blob"], { type: "text/plain" });
  const objUrl = URL.createObjectURL(blobForUrl);
  const resolvedBlob = resolveObjectURL(objUrl);
  assert.ok(resolvedBlob !== undefined);
  assert.equal(await resolvedBlob.text(), "tint-blob");
  URL.revokeObjectURL(objUrl);
  assert.equal(resolveObjectURL(objUrl), undefined);

  // 4. node:util/types isKeyObject & isCryptoKey
  const secretKey = createSecretKey(Buffer.from("0123456789abcdef"));
  assert.equal(utilTypes.isKeyObject(secretKey), true);
  assert.equal(utilTypes.isKeyObject({}), false);
  const cryptoKey = await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  assert.equal(utilTypes.isCryptoKey(cryptoKey), true);
  assert.equal(utilTypes.isCryptoKey(secretKey), false);

  // 5. navigator global
  assert.equal(typeof navigator, "object");
  assert.equal(typeof navigator.hardwareConcurrency, "number");
  assert.ok(navigator.hardwareConcurrency >= 1);
  assert.equal(typeof navigator.userAgent, "string");
  assert.ok(navigator.userAgent.length > 0);
  assert.equal(typeof navigator.language, "string");
  assert.equal(Array.isArray(navigator.languages), true);

  // 6. node:net BlockList
  const bl = new BlockList();
  assert.equal(BlockList.isBlockList(bl), true);
  assert.equal(BlockList.isBlockList({}), false);
  bl.addAddress("192.168.1.5");
  bl.addRange("10.0.0.1", "10.0.0.10");
  bl.addSubnet("172.16.0.0", 12);
  bl.addAddress(new SocketAddress({ address: "2001:db8::1", family: "ipv6" }));
  bl.addSubnet("fe80::", 10, "ipv6");
  assert.equal(bl.check("192.168.1.5"), true);
  assert.equal(bl.check("192.168.1.6"), false);
  assert.equal(bl.check("10.0.0.5"), true);
  assert.equal(bl.check("10.0.0.11"), false);
  assert.equal(bl.check("172.31.255.255"), true);
  assert.equal(bl.check("172.32.0.0"), false);
  assert.equal(bl.check("::ffff:192.168.1.5", "ipv6"), true);
  assert.equal(bl.check("2001:db8::1", "ipv6"), true);
  assert.equal(bl.check("fe80::1234", "ipv6"), true);
  assert.equal(bl.check("2001:db8::2", "ipv6"), false);
  assert.equal(bl.rules.length, 5);

  // 7. node:tls CA helpers & constants
  assert.equal(typeof DEFAULT_CIPHERS, "string");
  assert.ok(DEFAULT_CIPHERS.length > 0);
  assert.equal(CLIENT_RENEG_LIMIT, 3);
  assert.equal(CLIENT_RENEG_WINDOW, 600);
  const bundled = getCACertificates("bundled");
  assert.equal(Array.isArray(bundled), true);
  const extra = getCACertificates("extra");
  assert.equal(Array.isArray(extra), true);
  assert.equal(tls.getCACertificates, getCACertificates);
  const prevDefault = getCACertificates("default");
  if (bundled.length > 0 && bundled[0] !== undefined) {
    setDefaultCACertificates([bundled[0]]);
    assert.equal(getCACertificates("default").length, 1);
  } else {
    setDefaultCACertificates([]);
    assert.equal(getCACertificates("default").length, 0);
  }
  setDefaultCACertificates(prevDefault);

  return 42;
}
`;

test("core stdlib gap closure matches Node.js", async () => {
  process.env.TINT_ORACLE_IMPORT = "1";
  try {
    const js = stripTypeScriptTypes(coreGapSource);
    const mod = (await import(
      "data:text/javascript," + encodeURIComponent(js)
    )) as { run(): Promise<number> };
    assert.equal(await mod.run(), 42);
  } finally {
    delete process.env.TINT_ORACLE_IMPORT;
  }
});

test("network and crypto stdlib gap closure matches Node.js", async () => {
  process.env.TINT_ORACLE_IMPORT = "1";
  try {
    const js = stripTypeScriptTypes(networkAndCryptoGapSource);
    const mod = (await import(
      "data:text/javascript," + encodeURIComponent(js)
    )) as { run(): Promise<number> };
    assert.equal(await mod.run(), 42);
  } finally {
    delete process.env.TINT_ORACLE_IMPORT;
  }
});

test("core stdlib gap closure runs natively under LLDB", () => {
  const binary = prepareHostedFixture(
    coreGapSource,
    "node-stdlib-gap-core",
    [
      ["node:assert/strict", runtime + "assert-strict.ts"],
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
  );
  runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 42,
  });
});

test("network and crypto stdlib gap closure runs natively under LLDB", () => {
  const binary = prepareHostedFixture(
    networkAndCryptoGapSource,
    "node-stdlib-gap-network",
    [
      ["node:assert/strict", runtime + "assert-strict.ts"],
      ["node:http", runtime + "http.ts"],
      ["node:dns", runtime + "dns.ts"],
      ["node:dns/promises", runtime + "dns-promises.ts"],
      ["node:buffer", runtime + "buffer.ts"],
      ["node:crypto", runtime + "crypto-streams.ts"],
      ["node:util/types", runtime + "util-types.ts"],
      ["node:net", runtime + "net.ts"],
      ["node:tls", runtime + "tls.ts"],
      ["node:process", runtime + "process-stdio.ts"],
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
  );
  runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 42,
  });
});
