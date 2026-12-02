import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bufferByteLength,
  bufferBytes,
  bufferEncoding,
  bufferText,
} from "../packages/native-runtime/src/node/buffer-codecs.ts";
import { prepareHostedFixture, verifyHostedFixture } from "./hosted-fixture.ts";
import {
  bufferIdentitySource,
  runGeneralRealmSuiteCase,
} from "./native-general-suite.ts";
import {
  cleanupNativeBinary,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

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
export function run() {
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

test("Buffer toString range/encoding/SharedArrayBuffer, write, poolSize, and error messages match Node natively", () => {
  const encodings = [
    "utf8",
    "utf16le",
    "latin1",
    "ascii",
    "hex",
    "base64",
    "base64url",
  ] as const;
  const sampleBytes = [0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x21]; // "hello!"
  const len = sampleBytes.length;
  const indices: readonly unknown[] = [
    -10,
    -1,
    0,
    1,
    len - 1,
    len,
    len + 5,
    Number.NaN,
    1.5,
    "2",
    undefined,
  ];
  const nodeBuf = Buffer.from(sampleBytes);
  const expectedSweep: string[] = [];
  for (const enc of encodings) {
    for (const s of indices) {
      for (const e of indices) {
        expectedSweep.push(
          nodeBuf.toString(
            enc,
            s as number | undefined,
            e as number | undefined,
          ),
        );
      }
    }
  }
  const source = `
import { Buffer } from "node:buffer";

function expectError(fn, expectedClass, expectedCode, expectedMessage, label) {
  let caught = false;
  try {
    fn();
  } catch (e) {
    caught = true;
    if (!e || e.constructor.name !== expectedClass) {
      console.error("FAIL class " + label + ": got " + (e && e.constructor && e.constructor.name));
      return false;
    }
    if (e.code !== expectedCode) {
      console.error("FAIL code " + label + ": got " + String(e.code) + " expected " + String(expectedCode));
      return false;
    }
    if (e.message !== expectedMessage) {
      console.error("FAIL msg " + label + ":\\n  got:      " + JSON.stringify(e.message) + "\\n  expected: " + JSON.stringify(expectedMessage));
      return false;
    }
  }
  if (!caught) {
    console.error("FAIL no throw " + label);
    return false;
  }
  return true;
}

export function run() {
  // 1. Buffer.poolSize (Node 26 default 65536, writable)
  if (Buffer.poolSize !== 65536) return 1;
  Buffer.poolSize = 16384;
  if (Buffer.poolSize !== 16384) return 2;
  Buffer.poolSize = 65536;

  // 2. Full start/end/encoding sweep on ordinary and SharedArrayBuffer-backed Buffers
  const encodings = ${JSON.stringify(encodings)};
  const sample = ${JSON.stringify(sampleBytes)};
  const indices = [-10, -1, 0, 1, ${len - 1}, ${len}, ${len + 5}, NaN, 1.5, "2", undefined];
  const expected = ${JSON.stringify(expectedSweep)};
  const ord = Buffer.from(sample);
  const sab = new SharedArrayBuffer(sample.length);
  const sabView = new Uint8Array(sab);
  for (let i = 0; i < sample.length; i++) sabView[i] = sample[i];
  const shared = Buffer.from(sab);
  let k = 0;
  for (let ei = 0; ei < encodings.length; ei++) {
    const enc = encodings[ei];
    for (let si = 0; si < indices.length; si++) {
      for (let ti = 0; ti < indices.length; ti++) {
        const exp = expected[k++];
        const a = ord.toString(enc, indices[si], indices[ti]);
        if (a !== exp) {
          console.error("ORD mismatch", enc, indices[si], indices[ti], a, exp);
          return 10;
        }
        const b = shared.toString(enc, indices[si], indices[ti]);
        if (b !== exp) {
          console.error("SAB mismatch", enc, indices[si], indices[ti], b, exp);
          return 11;
        }
      }
    }
  }

  // 3. SharedArrayBuffer written via Atomics.store read back via Buffer.toString
  const atomicSab = new SharedArrayBuffer(4);
  const i32 = new Int32Array(atomicSab);
  Atomics.store(i32, 0, 0x21696841); // little-endian "Ahi!"
  const atomicBuf = Buffer.from(atomicSab);
  if (atomicBuf.toString("utf8") !== "Ahi!") return 12;
  if (atomicBuf.toString("hex") !== "41686921") return 13;
  if (Buffer.from(new SharedArrayBuffer(3)).toString("hex") !== "000000") return 14;

  // 4. Strict encoding validation and write(str, undefined, "hex") fast path
  if (!expectError(() => Buffer.from("hello").toString(null), "TypeError", "ERR_UNKNOWN_ENCODING", "Unknown encoding: null", "toString(null)")) return 20;
  if (!expectError(() => Buffer.from("hello").toString(5), "TypeError", "ERR_UNKNOWN_ENCODING", "Unknown encoding: 5", "toString(5)")) return 21;
  if (!expectError(() => Buffer.from("hello").toString(""), "TypeError", "ERR_UNKNOWN_ENCODING", "Unknown encoding: ", "toString('')")) return 22;
  if (!expectError(() => Buffer.from("a").indexOf("a", 0, null), "TypeError", "ERR_UNKNOWN_ENCODING", "Unknown encoding: null", "indexOf(null)")) return 23;
  const w = Buffer.alloc(4);
  const written = w.write("abcd", undefined, "hex");
  if (written !== 4 || w.toString("hex") !== "61626364") return 24;
  const w2 = Buffer.alloc(4);
  const written2 = w2.write("abcd", 0, undefined, "hex");
  if (written2 !== 2 || w2.toString("hex") !== "abcd0000") return 25;

  // 5. Node error message matrix (byte-for-byte parity)
  if (!expectError(() => Buffer.alloc(-1), "RangeError", "ERR_OUT_OF_RANGE", 'The value of "size" is out of range. It must be >= 0 && <= 9007199254740991. Received -1', "alloc(-1)")) return 30;
  if (!expectError(() => Buffer.alloc(4).fill("zz", "hex"), "TypeError", "ERR_INVALID_ARG_VALUE", "The argument 'value' is invalid. Received 'zz'", "fill(zz,hex)")) return 31;
  if (!expectError(() => Buffer.concat(["x"]), "TypeError", "ERR_INVALID_ARG_TYPE", 'The "list[0]" argument must be an instance of Buffer or Uint8Array. Received type string (\\'x\\')', "concat([x])")) return 32;
  if (!expectError(() => Buffer.byteLength(5), "TypeError", "ERR_INVALID_ARG_TYPE", 'The "string" argument must be of type string or an instance of Buffer or ArrayBuffer. Received type number (5)', "byteLength(5)")) return 33;
  if (!expectError(() => Buffer.alloc(4).readUInt32LE(1), "RangeError", "ERR_OUT_OF_RANGE", 'The value of "offset" is out of range. It must be >= 0 and <= 0. Received 1', "readUInt32LE(1)")) return 34;
  if (!expectError(() => Buffer.alloc(1).writeUInt8(300), "RangeError", "ERR_OUT_OF_RANGE", 'The value of "value" is out of range. It must be >= 0 and <= 255. Received 300', "writeUInt8(300)")) return 35;
  if (!expectError(() => Buffer.alloc(8).writeBigUInt64LE(-1n), "RangeError", "ERR_OUT_OF_RANGE", 'The value of "value" is out of range. It must be >= 0n and < 2n ** 64n. Received -1n', "writeBigUInt64LE(-1n)")) return 36;
  if (!expectError(() => Buffer.alloc(8).readUIntLE(0, 7), "RangeError", "ERR_OUT_OF_RANGE", 'The value of "byteLength" is out of range. It must be >= 1 and <= 6. Received 7', "readUIntLE(0,7)")) return 37;
  if (!expectError(() => Buffer.from(new ArrayBuffer(4), 5), "RangeError", "ERR_BUFFER_OUT_OF_BOUNDS", '"offset" is outside of buffer bounds', "from(ab,5)")) return 38;
  if (!expectError(() => Buffer.alloc(4).write("abcdef", 1, 10), "RangeError", "ERR_OUT_OF_RANGE", 'The value of "length" is out of range. It must be >= 0 && <= 4. Received 10', "write(abcdef,1,10)")) return 39;
  if (!expectError(() => Buffer.alloc(4, new Uint8Array(0)), "TypeError", "ERR_INVALID_ARG_VALUE", "The argument 'value' is invalid. Received Uint8Array(0) []", "alloc(4,u8(0))")) return 40;

  return 42;
}
`;
  verifyHostedFixture(
    source,
    "buffer-tostring-errors-poolsize",
    [["node:buffer", "packages/native-runtime/src/node/buffer.ts"]],
    [],
    [],
    [],
    {
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 33554432,
      allocationCapacity: 524288,
    },
  );
});

test("typed and general paths allocate >32 MiB ArrayBuffers, Buffers, and 100 MB readFileSync without artificial cap", () => {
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
  const fsModule = "packages/native-runtime/src/node/fs.ts";
  let fellBack = false;
  verifyHostedFixture(
    `import { Buffer } from "node:buffer";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";

export function run() {
  if (typeof Reflect !== "object") return 3;
  const sizes = [1, 16, 32, 63, 64, 65, 128, 300];
  let total = 0;
  for (const mib of sizes) {
    const a = new Uint8Array(mib * 1048576);
    a[a.length - 1] = 7;
    total += a[a.length - 1];
  }
  if (total !== 7 * sizes.length) return 4;

  const big = Buffer.alloc(100 * 1048576);
  big[0] = 0x54;
  big[big.length - 1] = 0x49;
  if (big.length !== 100 * 1048576 || big[0] !== 0x54 || big[big.length - 1] !== 0x49) return 5;

  const dir = mkdtempSync("/tmp/tint-big-read-");
  try {
    const file = dir + "/big.bin";
    writeFileSync(file, big);
    const readBack = readFileSync(file);
    if (!Buffer.isBuffer(readBack) || readBack.length !== 100 * 1048576) return 6;
    if (readBack[0] !== 0x54 || readBack[readBack.length - 1] !== 0x49) return 7;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return 42;
}
`,
    "buffer-large-general-300m",
    [
      ["node:buffer", "packages/native-runtime/src/node/buffer.ts"],
      ["node:fs", fsModule],
    ],
    [],
    [],
    [],
    {
      runtimeEntry: "initializeGenerationalRuntime",
      nodeEventLoop: true,
      managedBytes: 2048 * MiB,
      allocationCapacity: 16777216,
      onGeneralFallback: (): void => {
        fellBack = true;
      },
    },
  );
  assert.equal(fellBack, true, "expected general path for bigalloc test");

  // 3. Oversize allocation (larger than old capacity) prints RangeError and exits 1 (not 70)
  const oversizeBinary = prepareHostedFixture(
    `export function run() {
  if (typeof Reflect !== "object") return 3;
  const a = new Uint8Array(512 * 1048576);
  return a.length;
}
`,
    "buffer-oversize-range-error",
    [],
    [],
    [],
    [],
    {
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 32 * MiB,
      allocationCapacity: 524288,
    },
  );
  try {
    const [result] = runNativeSuiteCase(oversizeBinary, [], {
      expectedStatus: 1,
      cleanup: false,
    });
    if (result !== undefined && result.kind === "exited") {
      assert.match(result.stderr + result.stdout, /RangeError/);
    }
  } finally {
    cleanupNativeBinary(oversizeBinary);
  }
});
