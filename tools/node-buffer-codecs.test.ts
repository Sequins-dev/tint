import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bufferByteLength,
  bufferBytes,
  bufferEncoding,
  bufferText,
} from "../packages/native-runtime/src/node/buffer-codecs.ts";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import {
  bufferIdentitySource,
  runGeneralRealmSuiteCase,
} from "./native-general-suite.ts";
import { runNodeCoreSuiteCase } from "./node-core-suite.ts";

const textCases = [
  ["\ufeff¡\ud800", "utf-8"],
  ["A\ud800💥", "UCS-2"],
  ["ÿ💥", "binary"],
  ["ÿ💥", "ascii"],
  ["4\u0131fe3z22", "HEX"],
  ["Zx5", "hex"],
  ["4fa", "hex"],
  ["\u0159!Q=garbage", "BASE64"],
  ["-_+/G", "base64url"],
  ["a", "base64url"],
  ["YWJjZA==", "base64"],
  ["YWJjZ===", "base64"],
  ["", "base64"],
] as const;
const byteCases = [
  [[0xef, 0xbb, 0xbf, 0xc0, 0x80], "utf-8"],
  [[0x00, 0xd8, 0x33], "UTF-16LE"],
  [
    [
      0x41, 0x00, 0x42, 0x00, 0x43, 0x00, 0x44, 0x00, 0x45, 0x00, 0x46, 0x00,
      0x47, 0x00, 0x48, 0x00, 0x49, 0x00,
    ],
    "utf16le",
  ],
  [
    [
      0x01, 0x01, 0x02, 0x02, 0x03, 0x03, 0x04, 0x04, 0x05, 0x05, 0x06, 0x06,
      0x07, 0x07, 0x08, 0x08, 0x3d, 0xd8, 0x00, 0xde, 0x61, 0x00,
    ],
    "utf16le",
  ],
  [[0x80, 0xff, 0x42], "ascii"],
  [[0x80, 0xff, 0x42], "latin1"],
  [[0xaa, 0xff], "base64"],
  [[0xaa, 0xff], "base64url"],
  [[0xaa, 0xff, 0x01, 0x02], "base64"],
  [[0xaa, 0xff, 0x01, 0x02], "base64url"],
  [[0xaa, 0xff], "hex"],
] as const;

test("Buffer encodings match Node's UTF, byte truncation and base decoders", () => {
  for (const [text, spelling] of textCases) {
    const encoding = bufferEncoding(spelling);
    assert.ok(encoding);
    assert.deepEqual(
      bufferBytes(text, encoding),
      new Uint8Array(
        Buffer.from(text, spelling.toLowerCase() as BufferEncoding),
      ),
    );
    assert.equal(
      bufferByteLength(text, encoding),
      Buffer.byteLength(text, spelling.toLowerCase() as BufferEncoding),
    );
  }
  for (const [bytes, spelling] of byteCases) {
    const encoding = bufferEncoding(spelling);
    assert.ok(encoding);
    assert.equal(
      bufferText(new Uint8Array(bytes), encoding),
      Buffer.from(bytes).toString(spelling.toLowerCase() as BufferEncoding),
    );
  }
  assert.equal(bufferEncoding("ascii "), undefined);
});

test("Buffer encodings run in native typed code", () => {
  const lines = [
    'import { bufferByteLength, bufferBytes, bufferEncoding, bufferText } from "buffer-codecs";',
    "export function run(): number {",
  ];
  let code = 1;
  for (const [text, spelling] of textCases) {
    const hex = Buffer.from(
      text,
      spelling.toLowerCase() as BufferEncoding,
    ).toString("hex");
    const expectedLen = Buffer.byteLength(
      text,
      spelling.toLowerCase() as BufferEncoding,
    );
    lines.push(`
  {
    const encoding = bufferEncoding(${JSON.stringify(spelling)});
    if (encoding === undefined) return ${code};
    const actual = bufferBytes(${JSON.stringify(text)}, encoding);
    if (bufferText(actual, "hex") !== ${JSON.stringify(hex)}) return ${code};
    if (bufferByteLength(${JSON.stringify(text)}, encoding) !== ${expectedLen}) return ${code};
  }`);
    code++;
  }
  for (const [bytes, spelling] of byteCases) {
    const expected = Buffer.from(bytes).toString(
      spelling.toLowerCase() as BufferEncoding,
    );
    lines.push(`
  {
    const encoding = bufferEncoding(${JSON.stringify(spelling)});
    if (encoding === undefined) return ${code};
    const bytes = new Uint8Array(${JSON.stringify(bytes)});
    if (bufferText(bytes, encoding) !== ${JSON.stringify(expected)}) return ${code};
  }`);
    code++;
  }
  lines.push("return 42;", "}");
  verifyHostedFixture(lines.join("\n"), "ffi-buffer-codecs", [
    ["buffer-codecs", "packages/native-runtime/src/node/buffer-codecs.ts"],
  ]);
});

test("Buffer identity and views match Node", async () => {
  const previousExitCode = process.exitCode;
  try {
    process.exitCode = undefined;
    await import(
      "data:text/javascript," + encodeURIComponent(bufferIdentitySource)
    );
    assert.equal(process.exitCode, 42);
  } finally {
    process.exitCode = previousExitCode;
  }
});

test("Buffer identity and views run with the native ArrayBuffer owner", async () => {
  await runGeneralRealmSuiteCase("buffer-identity");
});

test("Buffer methods use the same native backing as their slices", async () => {
  await runGeneralRealmSuiteCase("buffer-window-operations");
});

test("typed native TextEncoder and TextDecoder use the shared codecs", () => {
  verifyHostedFixture(
    `
export function run(): number {
  const encoder = new TextEncoder();
  const bytes = new Uint8Array(4);
  const result = encoder.encodeInto("é", bytes);
  const decoder = new TextDecoder("utf-16be");
  const word = new Uint8Array([0, 65]);
  return result.read === 1 && result.written === 2 &&
    bytes[0] === 195 && decoder.decode(word) === "A" ? 42 : 1;
}
`,
    "m1p2-typed-text",
    [],
    [],
    [],
    [],
    { requireTyped: true, managedBytes: 4194304, allocationCapacity: 65536 },
  );
});

test("aligned Buffer allocations retain their backing through views", () => {
  verifyHostedFixture(
    `
import { Buffer } from "node:buffer";
import { getRawPointer } from "node:ffi";
export function run(): number {
  const alignment = 8192;
  const bytes = Buffer.allocUnsafeSlow(8, alignment);
  const view = bytes.subarray(1, 7);
  if (getRawPointer(bytes) % 8192n !== 0n) return 1;
  if (getRawPointer(view) !== getRawPointer(bytes) + 1n) return 2;
  view.fill(255);
  return view.buffer === bytes.buffer && bytes[1] === 255 ? 42 : 3;
}
`,
    "buffer-aligned-backing",
    [
      ["node:buffer", "packages/native-runtime/src/node/buffer.ts"],
      ["node:ffi", "packages/native-runtime/src/node/ffi.ts"],
    ],
    [],
    [],
    [],
    { managedBytes: 33554432, allocationCapacity: 524288 },
  );
});

test("Buffer toString range/encoding/SharedArrayBuffer, write, poolSize, and error messages match Node natively", async () => {
  await runGeneralRealmSuiteCase("buffer-tostring-errors-poolsize");
});

test("typed and general paths allocate >32 MiB ArrayBuffers, Buffers, and 100 MB readFileSync without artificial cap", async () => {
  const MiB = 1024 * 1024;
  // 1. Typed 64 MiB parity
  verifyHostedFixture(
    `export function run(): number {
  const a = new Uint8Array(64 * 1048576);
  a[0] = 3;
  a[a.length - 1] = 7;
  return a.length === 64 * 1048576 && (a[0] ?? 0) + (a[a.length - 1] ?? 0) === 10 ? 42 : 1;
}
`,
    "buffer-large-typed-64m",
    [],
    [],
    [],
    [],
    {
      runtimeEntry: "initializeGenerationalRuntime",
      requireTyped: true,
      managedBytes: 256 * MiB,
      allocationCapacity: 2097152,
    },
  );

  // 2. General bigalloc (up to 300 MiB Uint8Array + 100 MiB Buffer.alloc + 100 MB fs.readFileSync)
  runNodeCoreSuiteCase("m3p6-buffer-large-general-300m");

  // 3. Oversize allocation (exceeding max byte length) prints RangeError and exits 1 (not 70)
  const [result] = await runGeneralRealmSuiteCase(
    "buffer-oversize-range-error",
    { expectedStatus: 1, runs: 1 },
  );
  if (result !== undefined && result.kind === "exited") {
    assert.match(result.stderr + result.stdout, /RangeError/);
  }
});
