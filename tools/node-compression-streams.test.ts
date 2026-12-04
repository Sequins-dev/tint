import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import {
  m3p5CompressionSource,
  m3p5CryptoSource,
  m3p5StdioSource,
  runNodeCoreSuiteCase,
  type NodeCoreSuiteCaseName,
} from "./node-core-suite.ts";

const runtime = "packages/native-runtime/src/node/";
const zlibDeps: [string, string][] = [
  ["node:zlib", runtime + "zlib-public.ts"],
  ["node:buffer", runtime + "buffer.ts"],
  ["node:stream", runtime + "stream.ts"],
  ["node:stream/promises", runtime + "stream-promises.ts"],
];

const typedZlibParitySource = `
import zlib, {
  codes,
  constants,
  createGunzip,
  createInflate,
  createBrotliCompress,
  deflateSync,
  gunzip,
  gunzipSync,
  gzipSync,
  inflateSync,
  brotliCompressSync,
  brotliDecompressSync,
  zstdCompressSync,
  zstdDecompressSync,
  crc32,
} from "node:zlib";
import { Buffer } from "node:buffer";

function isZlibError(error: unknown, code: string, errno: number, message?: string): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name !== "Error") return false;
  if (message !== undefined && error.message !== message) return false;
  if (Reflect.get(error, "code") !== code) return false;
  if (Reflect.get(error, "errno") !== errno) return false;
  return Object.keys(error).join(",") === "errno,code";
}

export async function run(): Promise<number> {
  if (zlib.codes !== codes || !Object.isFrozen(codes)) return 1;
  if (codes.Z_BUF_ERROR !== -5 || codes[-5] !== "Z_BUF_ERROR") return 2;
  const gz = gzipSync("hello world hello world") as Buffer;
  const zstd = zstdCompressSync("hello world hello world") as Buffer;
  const br = brotliCompressSync("hello world hello world") as Buffer;
  const def = deflateSync("hello world hello world") as Buffer;
  for (const fn of [
    () => gunzipSync(gz.subarray(0, 8)),
    () => inflateSync(Buffer.alloc(0)),
    () => brotliDecompressSync(br.subarray(0, 4)),
    () => zstdDecompressSync(zstd.subarray(0, 6)),
  ]) {
    let caught: unknown;
    try { fn(); return 3; } catch (error) { caught = error; }
    if (!isZlibError(caught, "Z_BUF_ERROR", -5, "unexpected end of file")) return 4;
  }
  const cbErr = await new Promise<unknown>((resolve) => {
    gunzip(gz.subarray(0, 8), (err) => resolve(err));
  });
  if (!isZlibError(cbErr, "Z_BUF_ERROR", -5, "unexpected end of file")) return 5;
  const streamErr = await new Promise<unknown>((resolve) => {
    const g = createGunzip();
    g.on("error", (err: unknown) => resolve(err));
    g.on("data", () => {});
    g.end(gz.subarray(0, 8));
  });
  if (!isZlibError(streamErr, "Z_BUF_ERROR", -5, "unexpected end of file")) return 6;
  // rejectGarbageAfterEnd: sync and streaming both throw real Z_DATA_ERROR Errors.
  const trailing = Buffer.concat([def, Buffer.from("garbage")]);
  let syncGarbage: unknown;
  try { inflateSync(trailing, { rejectGarbageAfterEnd: true }); return 7; }
  catch (error) { syncGarbage = error; }
  if (!isZlibError(syncGarbage, "Z_DATA_ERROR", -3)) return 8;
  const streamGarbage = await new Promise<unknown>((resolve) => {
    const inf = createInflate({ rejectGarbageAfterEnd: true });
    inf.on("error", (err: unknown) => resolve(err));
    inf.on("data", () => {});
    inf.write(def);
    inf.end(Buffer.from("garbage"));
  });
  if (!isZlibError(streamGarbage, "Z_DATA_ERROR", -3)) return 9;
  // Option parity from strictly typed caller.
  if ((brotliDecompressSync(brotliCompressSync("a", { level: 50, strategy: 99 })) as Buffer).toString() !== "a") return 10;
  if ((zstdDecompressSync(zstdCompressSync("a", { level: 50, strategy: 99 })) as Buffer).toString() !== "a") return 11;
  if ((gunzipSync(gzipSync("hello", { dictionary: Buffer.from("abc") })) as Buffer).toString() !== "hello") return 12;
  try { gzipSync("a", { chunkSize: 10 }); return 13; }
  catch (error) {
    if (!(error instanceof RangeError) || Reflect.get(error, "code") !== "ERR_OUT_OF_RANGE" ||
        error.message !== 'The value of "options.chunkSize" is out of range. It must be >= 64. Received 10') return 14;
  }
  try { crc32("a", -1); return 15; }
  catch (error) {
    if (!(error instanceof RangeError) || Reflect.get(error, "code") !== "ERR_OUT_OF_RANGE" ||
        error.message !== 'The value of "value" is out of range. It must be >= 0 && <= 4294967295. Received -1') return 16;
  }
  const ok = await new Promise<boolean>((resolve) => {
    createBrotliCompress().params(1, 0, (err) => resolve(err === undefined));
  });
  if (!ok) return 17;
  if (constants.Z_BUF_ERROR !== -5) return 18;
  return 42;
}
`;

for (const [name, caseName, source] of [
  ["compression", "m3p5-compression", m3p5CompressionSource],
  ["stdio", "m3p5-stdio", m3p5StdioSource],
  ["crypto", "m3p5-crypto", m3p5CryptoSource],
  ["crypto (typed caller)", "m3p5-crypto-typed", m3p5CryptoSource],
] satisfies [string, NodeCoreSuiteCaseName, string][]) {
  test(name + " matches Node", () => {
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
  test(name + " runs natively", () => {
    runNodeCoreSuiteCase(caseName);
  });
}

test("compression typed caller errors and options run natively", () => {
  verifyHostedFixture(
    typedZlibParitySource,
    "m3p5-compression-typed",
    zlibDeps,
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 67108864,
      allocationCapacity: 1048576,
    },
  );
});
