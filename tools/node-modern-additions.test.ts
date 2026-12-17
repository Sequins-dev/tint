import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const modernAdditionsSource = `
import { Buffer } from "node:buffer";
import crypto, {
  getCipherInfo,
  generateKeySync,
  generateKey,
} from "node:crypto";
import v8, {
  serialize,
  deserialize,
  Serializer,
  Deserializer,
  getHeapStatistics,
  getHeapSpaceStatistics,
  getHeapCodeStatistics,
  cachedDataVersionTag,
  startupSnapshot,
} from "node:v8";

function eq(actual: unknown, expected: unknown, label?: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      (label ? label + ": " : "") +
        "expected " +
        String(expected) +
        ", got " +
        String(actual),
    );
  }
}

function ok(value: unknown, label?: string): void {
  if (!value) {
    throw new Error("expected truthy" + (label ? ": " + label : ""));
  }
}

function arrayEq(actual: readonly unknown[], expected: readonly unknown[]): void {
  eq(actual.length, expected.length, "array length");
  for (let i = 0; i < expected.length; i += 1) {
    eq(actual[i], expected[i], "array[" + String(i) + "]");
  }
}

export async function run(): Promise<number> {
  // 1. node:crypto getCipherInfo, generateKeySync, generateKey
  const aesInfo = getCipherInfo("aes-256-gcm");
  ok(aesInfo !== undefined);
  ok(aesInfo.name.includes("aes") && aesInfo.name.includes("gcm"));
  eq(aesInfo.keyLength, 32);
  eq(aesInfo.ivLength, 12);
  eq(aesInfo.mode, "gcm");
  eq(getCipherInfo("aes-256-gcm", { keyLength: 16 }), undefined);
  eq(getCipherInfo("not-a-real-cipher"), undefined);
  eq(crypto.getCipherInfo, getCipherInfo);

  const aesKey = generateKeySync("aes", { length: 256 });
  eq(aesKey.type, "secret");
  eq(aesKey.symmetricKeySize, 32);
  const hmacKey = await new Promise<ReturnType<typeof generateKeySync>>(
    (resolve, reject) => {
      generateKey("hmac", { length: 128 }, (err, key) => {
        if (err || !key) reject(err ?? new Error("missing key"));
        else resolve(key);
      });
    },
  );
  eq(hmacKey.type, "secret");
  eq(hmacKey.symmetricKeySize, 16);

  // 2. node:v8 serialize / deserialize (including circular refs, Map, Set, Date, RegExp, BigInt)
  const original: Record<string, unknown> = {
    num: 42.5,
    big: 12345678901234567890n,
    str: "tint-v8",
    bool: true,
    nil: null,
    undef: undefined,
    date: new Date("2026-01-02T03:04:05.000Z"),
    re: /hello\\d+/gi,
    arr: [1, "two", false],
    map: new Map<string, number>([["a", 1], ["b", 2]]),
    set: new Set<string>(["x", "y"]),
    bytes: new Uint8Array([1, 2, 3, 4]),
  };
  original.self = original;

  const encoded = serialize(original);
  eq(Buffer.isBuffer(encoded), true);
  const decoded = deserialize(encoded) as Record<string, unknown>;
  eq(decoded.num, 42.5);
  eq(decoded.big, 12345678901234567890n);
  eq(decoded.str, "tint-v8");
  eq(decoded.bool, true);
  eq(decoded.nil, null);
  eq(decoded.undef, undefined);
  eq((decoded.date as Date).toISOString(), "2026-01-02T03:04:05.000Z");
  eq((decoded.re as RegExp).source, "hello\\\\d+");
  eq((decoded.re as RegExp).flags, "gi");
  arrayEq(decoded.arr as unknown[], [1, "two", false]);
  eq((decoded.map as Map<string, number>).get("b"), 2);
  eq((decoded.set as Set<string>).has("y"), true);
  arrayEq(Array.from(decoded.bytes as Uint8Array), [1, 2, 3, 4]);
  eq(decoded.self, decoded);

  // Serializer / Deserializer low-level primitives
  const s = new Serializer();
  s.writeHeader();
  s.writeUint32(0x12345678);
  s.writeDouble(3.14159);
  const raw = s.releaseBuffer();
  const d = new Deserializer(raw);
  eq(d.readHeader(), true);
  eq(d.readUint32(), 0x12345678);
  eq(d.readDouble(), 3.14159);

  // Heap stats & metadata
  const heap = getHeapStatistics();
  eq(typeof heap.used_heap_size, "number");
  eq(Array.isArray(getHeapSpaceStatistics()), true);
  eq(typeof getHeapCodeStatistics().code_and_metadata_size, "number");
  eq(typeof cachedDataVersionTag(), "number");
  eq(Boolean(startupSnapshot.isBuildingSnapshot()), false);
  eq(v8.serialize, serialize);

  // 3. Web Storage (Storage, sessionStorage)
  if (typeof sessionStorage !== "undefined") {
    eq(typeof Storage, "function");
    sessionStorage.clear();
    eq(sessionStorage.length, 0);
    sessionStorage.setItem("k1", "v1");
    sessionStorage.setItem("k2", "v2");
    eq(sessionStorage.length, 2);
    eq(sessionStorage.getItem("k1"), "v1");
    eq(sessionStorage.key(0), "k1");
    eq(sessionStorage.key(99), null);
    sessionStorage.removeItem("k1");
    eq(sessionStorage.getItem("k1"), null);
    eq(sessionStorage.length, 1);
    sessionStorage.clear();
    eq(sessionStorage.length, 0);
  }

  return 42;
}
`;

test("node modern additions match Node.js", async () => {
  const js = stripTypeScriptTypes(modernAdditionsSource);
  const mod = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(): Promise<number> };
  assert.equal(await mod.run(), 42);
});

test("node modern additions run natively under LLDB", () => {
  const binary = sharedFixtureImage(
    "node-modern-additions",
    [modernAdditionsSource],
    () =>
      prepareHostedFixture(
        modernAdditionsSource,
        "node-modern-additions",
        [
          ["node:buffer", runtime + "buffer.ts"],
          ["node:crypto", runtime + "crypto-streams.ts"],
          ["node:v8", runtime + "v8.ts"],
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
