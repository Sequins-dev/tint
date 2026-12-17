import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { runNativeSuiteCase } from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const modernAdditionsSource = `
import assert from "node:assert/strict";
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

export async function run(): Promise<number> {
  // 1. node:crypto getCipherInfo, generateKeySync, generateKey
  const aesInfo = getCipherInfo("aes-256-gcm");
  assert.ok(aesInfo !== undefined);
  assert.ok(aesInfo.name.includes("aes") && aesInfo.name.includes("gcm"));
  assert.equal(aesInfo.keyLength, 32);
  assert.equal(aesInfo.ivLength, 12);
  assert.equal(aesInfo.mode, "gcm");
  assert.equal(getCipherInfo("aes-256-gcm", { keyLength: 16 }), undefined);
  assert.equal(getCipherInfo("not-a-real-cipher"), undefined);
  assert.equal(crypto.getCipherInfo, getCipherInfo);

  const aesKey = generateKeySync("aes", { length: 256 });
  assert.equal(aesKey.type, "secret");
  assert.equal(aesKey.symmetricKeySize, 32);
  const hmacKey = await new Promise<ReturnType<typeof generateKeySync>>(
    (resolve, reject) => {
      generateKey("hmac", { length: 128 }, (err, key) => {
        if (err || !key) reject(err ?? new Error("missing key"));
        else resolve(key);
      });
    },
  );
  assert.equal(hmacKey.type, "secret");
  assert.equal(hmacKey.symmetricKeySize, 16);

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
  assert.equal(Buffer.isBuffer(encoded), true);
  const decoded = deserialize(encoded) as Record<string, unknown>;
  assert.equal(decoded.num, 42.5);
  assert.equal(decoded.big, 12345678901234567890n);
  assert.equal(decoded.str, "tint-v8");
  assert.equal(decoded.bool, true);
  assert.equal(decoded.nil, null);
  assert.equal(decoded.undef, undefined);
  assert.equal((decoded.date as Date).toISOString(), "2026-01-02T03:04:05.000Z");
  assert.equal((decoded.re as RegExp).source, "hello\\\\d+");
  assert.equal((decoded.re as RegExp).flags, "gi");
  assert.deepEqual(decoded.arr, [1, "two", false]);
  assert.equal((decoded.map as Map<string, number>).get("b"), 2);
  assert.equal((decoded.set as Set<string>).has("y"), true);
  assert.deepEqual(Array.from(decoded.bytes as Uint8Array), [1, 2, 3, 4]);
  assert.equal(decoded.self, decoded);

  // Serializer / Deserializer low-level primitives
  const s = new Serializer();
  s.writeHeader();
  s.writeUint32(0x12345678);
  s.writeDouble(3.14159);
  const raw = s.releaseBuffer();
  const d = new Deserializer(raw);
  assert.equal(d.readHeader(), true);
  assert.equal(d.readUint32(), 0x12345678);
  assert.equal(d.readDouble(), 3.14159);

  // Heap stats & metadata
  const heap = getHeapStatistics();
  assert.equal(typeof heap.used_heap_size, "number");
  assert.equal(Array.isArray(getHeapSpaceStatistics()), true);
  assert.equal(typeof getHeapCodeStatistics().code_and_metadata_size, "number");
  assert.equal(typeof cachedDataVersionTag(), "number");
  assert.equal(Boolean(startupSnapshot.isBuildingSnapshot()), false);
  assert.equal(v8.serialize, serialize);

  // 3. Web Storage (Storage, sessionStorage)
  if (typeof sessionStorage !== "undefined") {
    assert.equal(typeof Storage, "function");
    sessionStorage.clear();
    assert.equal(sessionStorage.length, 0);
    sessionStorage.setItem("k1", "v1");
    sessionStorage.setItem("k2", "v2");
    assert.equal(sessionStorage.length, 2);
    assert.equal(sessionStorage.getItem("k1"), "v1");
    assert.equal(sessionStorage.key(0), "k1");
    assert.equal(sessionStorage.key(99), null);
    sessionStorage.removeItem("k1");
    assert.equal(sessionStorage.getItem("k1"), null);
    assert.equal(sessionStorage.length, 1);
    sessionStorage.clear();
    assert.equal(sessionStorage.length, 0);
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
  const binary = prepareHostedFixture(
    modernAdditionsSource,
    "node-modern-additions",
    [
      ["node:assert/strict", runtime + "assert-strict.ts"],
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
  );
  runNativeSuiteCase(binary, [], {
    cleanup: true,
    expectedStatus: 42,
  });
});
