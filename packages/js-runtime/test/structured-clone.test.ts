import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
import type * as objects from "../src/objects/index.ts";

const views = bindHostRecordViews();
const { objectPrototype } = await import("../src/objects/index.ts");
after(() => views.deregister());
const o = await import("../src/objects/index.ts");
const bytes = await import("../src/bytes/index.ts");
const codec = await import("../src/objects/structured-clone.ts");
type ObjectValue = objects.OrdinaryObject<objects.ScriptPropertyKey, unknown>;

function isolate() {
  const root = o.createObject<objects.ScriptPropertyKey, unknown>(undefined);
  const hooks: objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: (fn, receiver, args) => {
      const result = o.callObject(fn as ObjectValue, receiver, args, undefined);
      assert.equal(result.error, "none");
      return result.value;
    },
  };
  return { root, hooks, realm: o.createErrorRealm(root, hooks) };
}

/** An in-memory packet: native hosts back the same interfaces with raw
 * mappings. */
function serialize(
  value: unknown,
  realm: objects.ErrorRealm,
  attachments?: objects.WorkerCloneAttachments,
): Uint8Array {
  const sink: objects.WorkerCloneSink = {
    bytes: new Uint8Array(8),
    grow(used, needed) {
      const bytes = new Uint8Array(
        Math.max(sink.bytes.length * 2, used + needed),
      );
      bytes.set(sink.bytes.subarray(0, used));
      sink.bytes = bytes;
    },
    writeFloat64(offset, value) {
      assert.equal(offset % 8, 0, "aligned binary64");
      new DataView(sink.bytes.buffer).setFloat64(offset, value, true);
    },
    writeString(offset, value) {
      for (let index = 0; index < value.length; index++) {
        sink.bytes[offset + index * 2] = value.charCodeAt(index) & 255;
        sink.bytes[offset + index * 2 + 1] = value.charCodeAt(index) >> 8;
      }
    },
  };
  const end = codec.serializeWorkerValue(value, realm, sink, 0, attachments);
  return sink.bytes.slice(0, end);
}
function deserialize(
  bytes: Uint8Array,
  realm: objects.ErrorRealm,
  attachments?: objects.WorkerCloneAttachments,
): unknown {
  const source: objects.WorkerCloneSource = {
    bytes,
    readFloat64: (offset) =>
      new DataView(bytes.buffer).getFloat64(offset, true),
    readString: (offset, units) => {
      let text = "";
      for (let index = 0; index < units; index++)
        text += String.fromCharCode(
          bytes[offset + index * 2]! + bytes[offset + index * 2 + 1]! * 256,
        );
      return text;
    },
  };
  return codec.deserializeWorkerValue(
    source,
    0,
    bytes.length,
    realm,
    attachments,
  );
}

test("worker clone carries cyclic aliases across realm boundaries", () => {
  const source = isolate();
  const target = isolate();
  const outer = o.createObject(source.root);
  const inner = o.createObject(source.root);
  o.createDataProperty(outer, "left", inner, source.hooks);
  o.createDataProperty(outer, "right", inner, source.hooks);
  o.createDataProperty(inner, "parent", outer, source.hooks);
  o.createDataProperty(inner, "zero", -0, source.hooks);
  o.createDataProperty(inner, "nan", NaN, source.hooks);
  o.createDataProperty(inner, "units", "\ud800\u0000", source.hooks);
  const copy = deserialize(
    serialize(outer, source.realm),
    target.realm,
  ) as ObjectValue;
  const child = o.getOwnProperty(copy, "left")!.value as ObjectValue;
  assert.equal(objectPrototype(copy), target.root);
  assert.notEqual(child, inner);
  assert.equal(o.getOwnProperty(copy, "right")!.value, child);
  assert.equal(o.getOwnProperty(child, "parent")!.value, copy);
  assert.ok(Object.is(o.getOwnProperty(child, "zero")!.value, -0));
  assert.ok(Number.isNaN(o.getOwnProperty(child, "nan")!.value));
  assert.equal(o.getOwnProperty(child, "units")!.value, "\ud800\u0000");
});

test("worker clone preserves Error causes and shared backing among copied views", () => {
  const source = isolate();
  const target = isolate();
  const object = o.createObject(source.root);
  const buffer = o.createObject(source.realm.arrayBufferPrototype);
  const bytes = new Uint8Array([10, 20, 30, 40]);
  const storage = {
    kind: "ordinary" as const,
    data: bytes,
    immutable: false,
    maxByteLength: 4,
    resizable: false,
    allocationLimit: 4,
  };
  o.ensureExoticSlots(buffer).internalArrayBufferData = storage;
  const view = o.createTypedArrayView(
    source.realm.typedArrayPrototypes.get("Uint8"),
    {
      buffer,
      storage,
      byteOffset: 1,
      length: 2,
      kind: "Uint8",
      endian: "little",
    },
    source.realm,
    source.hooks,
  );
  const error = o.createRuntimeError(source.realm, "type");
  o.createDataProperty(error, "message", "failure", source.hooks);
  o.createDataProperty(error, "cause", object, source.hooks);
  o.createDataProperty(object, "first", view, source.hooks);
  o.createDataProperty(object, "backing", buffer, source.hooks);
  o.createDataProperty(object, "error", error, source.hooks);
  const copy = deserialize(
    serialize(object, source.realm),
    target.realm,
  ) as ObjectValue;
  const clonedView = o.getOwnProperty(copy, "first")!.value as ObjectValue;
  const backing = o.getOwnProperty(copy, "backing")!.value as ObjectValue;
  assert.equal(
    o.exoticSlots(clonedView).internalTypedArrayData?.buffer,
    backing,
  );
  assert.equal(o.exoticSlots(clonedView).internalTypedArrayData?.byteOffset, 1);
  assert.equal(o.exoticSlots(clonedView).internalTypedArrayData?.length, 2);
  assert.notEqual(backing, buffer);
  assert.deepEqual(o.exoticSlots(backing).internalArrayBufferData?.data, bytes);
  const cloneError = o.getOwnProperty(copy, "error")!.value as ObjectValue;
  assert.equal(
    objectPrototype(cloneError),
    target.realm.prototypes.get("type"),
  );
  assert.equal(o.getOwnProperty(cloneError, "message")!.value, "failure");
  assert.equal(o.getOwnProperty(cloneError, "cause")!.value, copy);
});

test("worker clone carries every number, long keys and dates", () => {
  const source = isolate();
  const target = isolate();
  const values = [
    0,
    -0,
    1,
    -1,
    2147483647,
    -2147483648,
    2147483648,
    -2147483649,
    4294967296,
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
    0.1,
    -2.5,
    1e300,
    -1e-300,
    5e-324,
    Number.MAX_VALUE,
    Infinity,
    -Infinity,
    NaN,
  ];
  const array = o.createArrayObject<objects.ScriptPropertyKey, unknown>(
    values.length,
    source.realm.arrayPrototype,
    source.realm.arrayHooks,
    source.hooks,
  );
  values.forEach((value, index) =>
    o.createDataProperty(array, String(index), value, source.hooks),
  );
  // A key longer than one 16-bit unit of length, and a date.
  const key = "k".repeat(70000);
  const holder = o.createObject(source.root);
  o.createDataProperty(holder, key, array, source.hooks);
  const date = o.createObject(source.realm.datePrototype);
  o.ensureExoticSlots(date).internalDateValue = -8.64e15;
  o.createDataProperty(holder, "date", date, source.hooks);
  const invalid = o.createObject(source.realm.datePrototype);
  o.ensureExoticSlots(invalid).internalDateValue = NaN;
  o.createDataProperty(holder, "invalid", invalid, source.hooks);
  const copy = deserialize(
    serialize(holder, source.realm),
    target.realm,
  ) as ObjectValue;
  const cloned = o.getOwnProperty(copy, key)!.value as ObjectValue;
  assert.equal(o.getOwnProperty(cloned, "length")!.value, values.length);
  values.forEach((value, index) =>
    assert.ok(
      Object.is(o.getOwnProperty(cloned, String(index))!.value, value),
      String(index),
    ),
  );
  const copiedDate = o.getOwnProperty(copy, "date")!.value as ObjectValue;
  assert.equal(o.exoticSlots(copiedDate).internalDateValue, -8.64e15);
  const copiedInvalid = o.getOwnProperty(copy, "invalid")!.value as ObjectValue;
  assert.ok(Number.isNaN(o.exoticSlots(copiedInvalid).internalDateValue));
});

test("worker clone keeps length-tracking views and rejects truncated packets", () => {
  const source = isolate();
  const target = isolate();
  const buffer = o.createObject(source.realm.arrayBufferPrototype);
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const storage = {
    kind: "ordinary" as const,
    data: bytes,
    immutable: false,
    maxByteLength: 16,
    resizable: true,
    allocationLimit: 16,
  };
  o.ensureExoticSlots(buffer).internalArrayBufferData = storage;
  const tracking = o.createTypedArrayView(
    source.realm.typedArrayPrototypes.get("Uint16"),
    {
      buffer,
      storage,
      byteOffset: 2,
      length: undefined,
      kind: "Uint16",
      endian: "little",
    },
    source.realm,
    source.hooks,
  );
  const packet = serialize(tracking, source.realm);
  const copy = deserialize(packet, target.realm) as ObjectValue;
  assert.equal(o.exoticSlots(copy).internalTypedArrayData?.length, undefined);
  assert.equal(o.exoticSlots(copy).internalTypedArrayData?.byteOffset, 2);
  const backing = o.exoticSlots(copy).internalTypedArrayData
    ?.buffer as ObjectValue;
  assert.equal(
    o.exoticSlots(backing).internalArrayBufferData?.maxByteLength,
    16,
  );
  assert.equal(o.exoticSlots(backing).internalArrayBufferData?.resizable, true);
  for (let cut = 0; cut < packet.length; cut++)
    assert.throws(() => deserialize(packet.slice(0, cut), target.realm));
});

function arrayOf(
  realm: objects.ErrorRealm,
  hooks: objects.ObjectHooks<unknown>,
  values: readonly unknown[],
): ObjectValue {
  const array = o.createArrayObject<objects.ScriptPropertyKey, unknown>(
    0,
    realm.arrayPrototype,
    realm.arrayHooks,
    hooks,
  );
  values.forEach((value, index) =>
    o.createDataProperty(array, String(index), value, hooks),
  );
  return array;
}

test("packed number arrays travel as one binary64 run with their properties", () => {
  const source = isolate();
  const target = isolate();
  const numbers = [0, -0, 1.5, NaN, -Infinity, 2 ** 53, 7];
  const array = arrayOf(source.realm, source.hooks, numbers);
  assert.ok(array.internalArrayElements?.numbers !== undefined);
  o.createDataProperty(array, "label", "tail", source.hooks);
  const packet = serialize(array, source.realm);
  // The tag, varint length and count, padding, then the run.
  assert.equal(packet[0], "P".charCodeAt(0));
  const copy = deserialize(packet, target.realm) as ObjectValue;
  assert.ok(copy.internalArrayElements?.numbers !== undefined);
  assert.equal(o.getOwnProperty(copy, "length")!.value, numbers.length);
  numbers.forEach((value, index) =>
    assert.ok(Object.is(o.getOwnProperty(copy, String(index))!.value, value)),
  );
  assert.equal(o.getOwnProperty(copy, "label")!.value, "tail");
  const empty = deserialize(
    serialize(arrayOf(source.realm, source.hooks, []), source.realm),
    target.realm,
  ) as ObjectValue;
  assert.equal(o.getOwnProperty(empty, "length")!.value, 0);
});

test("dense arrays skip elements a getter removes, like EnumerableOwnProperties", () => {
  const source = isolate();
  const target = isolate();
  const array = arrayOf(source.realm, source.hooks, ["a", "b", "c", "d"]);
  const trap = o.createObject(source.root);
  // Visiting element 1's object deletes index 3 and redefines index 2.
  const getter = o.builtinFunction(
    source.root,
    "get",
    0,
    () => {
      assert.ok(o.deleteProperty(array, "3"));
      o.createDataProperty(array, "2", "C", source.hooks);
      return 1;
    },
    source.hooks,
  );
  assert.equal(
    o.defineOwnProperty(
      trap,
      "x",
      {
        fields: 60,
        value: undefined,
        writable: false,
        get: getter,
        set: undefined,
        enumerable: true,
        configurable: true,
      },
      source.hooks,
    ),
    "accepted",
  );
  o.createDataProperty(array, "1", trap, source.hooks);
  const copy = deserialize(
    serialize(array, source.realm),
    target.realm,
  ) as ObjectValue;
  assert.equal(o.getOwnProperty(copy, "length")!.value, 4);
  assert.equal(o.getOwnProperty(copy, "0")!.value, "a");
  assert.equal(o.getOwnProperty(copy, "2")!.value, "C");
  assert.equal(o.getOwnProperty(copy, "3"), undefined);
});

test("repeated property keys are written once and shared by the copies", () => {
  const source = isolate();
  const target = isolate();
  const records: unknown[] = [];
  for (let index = 0; index < 3; index++) {
    const record = o.createObject(source.root);
    o.createDataProperty(record, "identifier", index, source.hooks);
    o.createDataProperty(record, "description", "r" + index, source.hooks);
    records.push(record);
  }
  const packet = serialize(
    arrayOf(source.realm, source.hooks, records),
    source.realm,
  );
  const text = String.fromCharCode(...packet);
  assert.equal(text.split("identifier").length - 1, 1, "one key copy");
  const copy = deserialize(packet, target.realm) as ObjectValue;
  for (let index = 0; index < 3; index++) {
    const record = o.getOwnProperty(copy, String(index))!.value as ObjectValue;
    assert.equal(o.getOwnProperty(record, "identifier")!.value, index);
    assert.equal(o.getOwnProperty(record, "description")!.value, "r" + index);
  }
});

test("a lone primitive takes the same bytes with or without the graph encoder", () => {
  const { realm } = isolate();
  // A sink too small for the primitive path makes the graph encoder run; a
  // roomy one takes the fast path. Starting at offset 3 exercises padding.
  function bytesFrom(value: unknown, room: number): Uint8Array {
    const sink: objects.WorkerCloneSink = {
      bytes: new Uint8Array(room),
      grow(used, needed) {
        const bytes = new Uint8Array(used + needed + 32);
        bytes.set(sink.bytes.subarray(0, used));
        sink.bytes = bytes;
      },
      writeFloat64(offset, value) {
        assert.equal(offset % 8, 0, "aligned binary64");
        new DataView(sink.bytes.buffer).setFloat64(offset, value, true);
      },
      writeString: () => assert.fail("no strings"),
    };
    const end = codec.serializeWorkerValue(value, realm, sink, 3);
    return sink.bytes.slice(0, end);
  }
  const values = [
    undefined,
    null,
    true,
    false,
    0,
    -0,
    1,
    -1,
    63,
    -64,
    2147483647,
    -2147483648,
    2147483648,
    -2147483649,
    0.5,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
  ];
  for (const value of values) {
    const slow = bytesFrom(value, 4);
    const fast = bytesFrom(value, 64);
    assert.deepEqual(fast, slow, String(value));
    const source: objects.WorkerCloneSource = {
      bytes: fast,
      readFloat64: (offset) =>
        new DataView(fast.buffer).getFloat64(offset, true),
      readString: () => assert.fail("no strings"),
    };
    assert.ok(
      Object.is(
        codec.deserializeWorkerValue(source, 3, fast.length, realm),
        value,
      ),
      String(value),
    );
  }
  // Truncated or overlong primitive payloads still fail as the graph
  // decoder reports them.
  for (const bytes of [
    [0, 0, 0, 73, 200],
    [0, 0, 0, 73, 2, 0],
    [0, 0, 0, 73, 255, 255, 255, 255, 127],
    [0, 0, 0, 78, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 95, 95],
  ]) {
    const packet = Uint8Array.from(bytes);
    assert.throws(() =>
      codec.deserializeWorkerValue(
        {
          bytes: packet,
          readFloat64: (offset) =>
            new DataView(packet.buffer).getFloat64(offset, true),
          readString: () => assert.fail("no strings"),
        },
        3,
        packet.length,
        realm,
      ),
    );
  }
});

test("a typed program's native typed array arrives as the realm typed array it reads as", () => {
  const { realm } = isolate();
  // Natively, typed code's Uint16Array is a native array that the realm
  // sees as an opaque reference; under Node it is a host typed array.
  const backing = new Uint8Array(12);
  for (let index = 0; index < backing.length; index++) backing[index] = index;
  const view = new Uint16Array(backing.buffer, 4, 3);
  const copy = deserialize(serialize(view, realm), realm) as ObjectValue;
  const data = o.exoticSlots(copy).internalTypedArrayData;
  assert.ok(data !== undefined);
  assert.equal(data.kind, "Uint16");
  assert.equal(data.byteOffset, 4);
  assert.equal(data.length, 3);
  assert.deepEqual(
    [...(o.exoticSlots(data.buffer).internalArrayBufferData?.data ?? [])],
    [...backing],
  );
  // The rest of the HTML algorithm still applies to realm values.
  assert.throws(() => serialize(Symbol("x"), realm));
});

test("lone string fast path handles empty, inline, bulk, shared and malformed payloads", () => {
  const { realm } = isolate();
  const sharedBodies = new Map<number, string>();
  let nextGrant = 1;
  const attachments: objects.WorkerCloneAttachments = {
    sharedStringUnits: 128,
    encodeString(value) {
      if (value.startsWith("copy:")) return undefined;
      const grant = nextGrant++;
      sharedBodies.set(grant, value);
      return grant;
    },
    decodeString(grant) {
      return sharedBodies.get(grant);
    },
  };
  const samples = [
    "",
    "ready",
    "a\0b😀\ud800x\udfff",
    "0123456789abcdef",
    "worker-message-".repeat(69).slice(0, 1024),
    "copy:" + "z".repeat(200),
  ];
  for (const text of samples) {
    const encoded = serialize(text, realm, attachments);
    const decoded = deserialize(encoded, realm, attachments);
    assert.equal(decoded, text);
  }
  // Malformed lone tagString (99) and tagSharedString (115) payloads still throw.
  for (const bytes of [
    [99],
    [99, 2, 65, 0],
    [99, 1, 65, 0, 0],
    [115],
    [115, 99],
    [115, 1, 0],
  ]) {
    const packet = Uint8Array.from(bytes);
    assert.throws(() =>
      codec.deserializeWorkerValue(
        {
          bytes: packet,
          readFloat64: () => assert.fail("no floats"),
          readString: (offset, units) => {
            let out = "";
            for (let i = 0; i < units; i++)
              out += String.fromCharCode(
                packet[offset + i * 2]! + packet[offset + i * 2 + 1]! * 256,
              );
            return out;
          },
        },
        0,
        packet.length,
        realm,
        attachments,
      ),
    );
  }
});

test("native typed arrays keep later references aligned and share a shared block once", () => {
  const source = isolate();
  const target = isolate();
  // Natively these are typed code's views; the host reports that the
  // first two view one shared block (grant 7) and the third an ordinary
  // buffer, which is copied.
  const block = new ArrayBuffer(16);
  const words = new Uint32Array(block, 4, 2);
  const bytes = new Uint8Array(block);
  const copied = new Uint16Array(3);
  const inner = o.createObject(source.root);
  const outer = o.createObject(source.root);
  o.createDataProperty(outer, "words", words, source.hooks);
  o.createDataProperty(outer, "bytes", bytes, source.hooks);
  o.createDataProperty(outer, "copied", copied, source.hooks);
  o.createDataProperty(outer, "left", inner, source.hooks);
  o.createDataProperty(outer, "right", inner, source.hooks);
  const encoded = serialize(outer, source.realm, {
    encodeNativeBuffer: (buffer) => (buffer === block ? 7 : undefined),
  });
  const shared = o.createObject<objects.ScriptPropertyKey, unknown>(
    target.realm.arrayBufferPrototype,
  );
  o.ensureExoticSlots(shared).internalArrayBufferData = {
    kind: "ordinary" as const,
    data: new Uint8Array(16),
    immutable: false,
    maxByteLength: 16,
    resizable: false,
    allocationLimit: 16,
  };
  let decoded = 0;
  const copy = deserialize(encoded, target.realm, {
    decode: (index) => {
      assert.equal(index, 7);
      decoded++;
      return shared;
    },
  }) as ObjectValue;
  assert.equal(decoded, 1);
  const read = (name: string): ObjectValue =>
    o.getProperty(copy, name, copy, target.hooks) as ObjectValue;
  const wordView = o.exoticSlots(read("words")).internalTypedArrayData;
  const byteView = o.exoticSlots(read("bytes")).internalTypedArrayData;
  assert.equal(wordView?.buffer, shared);
  assert.equal(byteView?.buffer, shared);
  assert.equal(wordView?.byteOffset, 4);
  assert.equal(wordView?.length, 2);
  assert.notEqual(
    o.exoticSlots(read("copied")).internalTypedArrayData?.buffer,
    shared,
  );
  // Two indices per native view kept the later alias aligned.
  assert.equal(read("left"), read("right"));
});

test("native SharedArrayBuffer shares its block with views and preserves aliases", () => {
  const source = isolate();
  const target = isolate();
  const block = new SharedArrayBuffer(16);
  const words = new Uint32Array(block, 4, 2);
  const inner = o.createObject(source.root);
  const outer = o.createObject(source.root);
  o.createDataProperty(outer, "buffer", block, source.hooks);
  o.createDataProperty(outer, "words", words, source.hooks);
  o.createDataProperty(outer, "left", inner, source.hooks);
  o.createDataProperty(outer, "right", inner, source.hooks);
  const encoded = serialize(outer, source.realm, {
    encodeNativeBuffer: (buffer) => (buffer === block ? 9 : undefined),
  });
  const shared = o.createObject<objects.ScriptPropertyKey, unknown>(
    target.realm.sharedArrayBufferPrototype,
  );
  o.ensureExoticSlots(shared).internalArrayBufferData = {
    kind: "ordinary" as const,
    data: new Uint8Array(16),
    immutable: false,
    maxByteLength: 16,
    resizable: false,
    allocationLimit: 16,
  };
  let decoded = 0;
  const copy = deserialize(encoded, target.realm, {
    decode: (index) => {
      assert.equal(index, 9);
      decoded++;
      return shared;
    },
  }) as ObjectValue;
  assert.equal(decoded, 1);
  const read = (name: string): ObjectValue =>
    o.getProperty(copy, name, copy, target.hooks) as ObjectValue;
  assert.equal(read("buffer"), shared);
  const wordView = o.exoticSlots(read("words")).internalTypedArrayData;
  assert.equal(wordView?.buffer, shared);
  assert.equal(wordView?.byteOffset, 4);
  assert.equal(wordView?.length, 2);
  assert.equal(read("left"), read("right"));
});

test("shape-cached fast objects preserve spilled slots, cycles, and getter-deleted properties", () => {
  const source = isolate();
  const target = isolate();
  // Two objects sharing a 10-key shape (crossing the 8-slot inline spill boundary)
  // plus a self-cycle and an alias.
  const makeRecord = (base: number): ObjectValue => {
    const obj = o.createObject<objects.ScriptPropertyKey, unknown>(source.root);
    for (let i = 0; i < 10; i++)
      o.createDataProperty(obj, "k" + i, base + i, source.hooks);
    return obj;
  };
  const first = makeRecord(10);
  const second = makeRecord(20);
  o.createDataProperty(first, "self", first, source.hooks);
  o.createDataProperty(second, "self", first, source.hooks);
  const pair = o.createArrayObject(
    0,
    source.realm.arrayPrototype,
    source.realm.arrayHooks,
    source.hooks,
  );
  o.createDataProperty(pair, "0", first, source.hooks);
  o.createDataProperty(pair, "1", second, source.hooks);
  const encoded = serialize(pair, source.realm);
  const copy = deserialize(encoded, target.realm) as ObjectValue;
  const copy0 = o.getProperty(copy, "0", copy, target.hooks) as ObjectValue;
  const copy1 = o.getProperty(copy, "1", copy, target.hooks) as ObjectValue;
  assert.equal(o.getProperty(copy0, "k0", copy0, target.hooks), 10);
  assert.equal(o.getProperty(copy0, "k9", copy0, target.hooks), 19);
  assert.equal(o.getProperty(copy1, "k0", copy1, target.hooks), 20);
  assert.equal(o.getProperty(copy1, "k9", copy1, target.hooks), 29);
  assert.equal(o.getProperty(copy0, "self", copy0, target.hooks), copy0);
  assert.equal(o.getProperty(copy1, "self", copy1, target.hooks), copy0);
  // Both copies share the same target shape.
  assert.equal(copy0.internalShape, copy1.internalShape);
  // A nested getter deleting a later property on a shape-cached parent omits it.
  const parent1 = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.root,
  );
  const parent2 = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.root,
  );
  const trigger = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.root,
  );
  const getter = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
    source.realm.functionPrototype,
    () => {
      o.deleteProperty(parent2, "gone");
      return "ran";
    },
  );
  o.createAccessorProperty(trigger, "hit", getter, false, source.hooks);
  o.createDataProperty(parent1, "a", 1, source.hooks);
  o.createDataProperty(parent1, "gone", "kept", source.hooks);
  o.createDataProperty(parent2, "a", trigger, source.hooks);
  o.createDataProperty(parent2, "gone", "dropped", source.hooks);
  const list = o.createArrayObject(
    0,
    source.realm.arrayPrototype,
    source.realm.arrayHooks,
    source.hooks,
  );
  o.createDataProperty(list, "0", parent1, source.hooks);
  o.createDataProperty(list, "1", parent2, source.hooks);
  const mutatedCopy = deserialize(
    serialize(list, source.realm),
    target.realm,
  ) as ObjectValue;
  const p1 = o.getProperty(
    mutatedCopy,
    "0",
    mutatedCopy,
    target.hooks,
  ) as ObjectValue;
  const p2 = o.getProperty(
    mutatedCopy,
    "1",
    mutatedCopy,
    target.hooks,
  ) as ObjectValue;
  assert.equal(o.getProperty(p1, "gone", p1, target.hooks), "kept");
  assert.equal(o.getOwnProperty(p2, "gone"), undefined);
  const a2 = o.getProperty(p2, "a", p2, target.hooks) as ObjectValue;
  assert.equal(o.getProperty(a2, "hit", a2, target.hooks), "ran");
});

test("repeated short strings share recent-string slots and malformed slots fail cleanly", () => {
  const source = isolate();
  const target = isolate();
  const list = o.createArrayObject(
    0,
    source.realm.arrayPrototype,
    source.realm.arrayHooks,
    source.hooks,
  );
  const values = [
    "leaf",
    "node1",
    "leaf",
    "node1",
    "snow\u2603",
    "leaf",
    "snow\u2603",
  ];
  for (let i = 0; i < values.length; i++)
    o.createDataProperty(list, String(i), values[i], source.hooks);
  const packet = serialize(list, source.realm);
  // Repeated "leaf" and "node1" must use 2-byte tagRecentString references.
  const copy = deserialize(packet, target.realm) as ObjectValue;
  for (let i = 0; i < values.length; i++)
    assert.equal(o.getProperty(copy, String(i), copy, target.hooks), values[i]);
  // Malformed tagRecentString (empty slot or out-of-range slot) throws DataCloneError.
  for (const bad of [new Uint8Array([114, 0]), new Uint8Array([114, 99])]) {
    assert.throws(
      () => deserialize(bad, target.realm),
      (err: unknown) => {
        const obj = err as ObjectValue;
        return (
          o.getProperty(obj, "name", obj, target.hooks) === "DataCloneError"
        );
      },
    );
  }
});

test("same-realm structuredClone transfers ArrayBuffers zero-copy and keeps sources live on failure", () => {
  const host = isolate();
  const global = o.createObject<objects.ScriptPropertyKey, unknown>(host.root);
  o.installStructuredClone(global, host.realm, host.hooks);
  const cloneFn = o.getProperty(global, "structuredClone", global, host.hooks);
  const callClone = (...args: unknown[]): unknown => {
    const res = o.callObjectValue(cloneFn, undefined, args, global);
    assert.equal(res.error, "none");
    return res.value;
  };
  const makeBuffer = (
    length: number,
    maxByteLength = length,
    resizable = false,
  ): {
    buffer: ObjectValue;
    storage: NonNullable<
      ReturnType<typeof o.exoticSlots>["internalArrayBufferData"]
    >;
    bytes: Uint8Array;
  } => {
    const buffer = o.createObject<objects.ScriptPropertyKey, unknown>(
      host.realm.arrayBufferPrototype,
    );
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = (i * 17 + 3) & 255;
    const storage = {
      kind: "ordinary" as const,
      data: bytes,
      immutable: false,
      maxByteLength,
      resizable,
      allocationLimit: Math.max(length, maxByteLength),
    };
    o.ensureExoticSlots(buffer).internalArrayBufferData = storage;
    return { buffer, storage, bytes };
  };
  const makeTransferOptions = (list: ObjectValue[]): ObjectValue => {
    const arr = o.createArrayObject(
      0,
      host.realm.arrayPrototype,
      host.realm.arrayHooks,
      host.hooks,
    );
    for (let i = 0; i < list.length; i++)
      o.createDataProperty(arr, String(i), list[i], host.hooks);
    const opts = o.createObject<objects.ScriptPropertyKey, unknown>(host.root);
    o.createDataProperty(opts, "transfer", arr, host.hooks);
    return opts;
  };

  // 1. Direct transfer adopts the exact same Uint8Array backing and detaches source.
  const src1 = makeBuffer(64, 128, true);
  const moved1 = callClone(
    src1.buffer,
    makeTransferOptions([src1.buffer]),
  ) as ObjectValue;
  assert.notEqual(moved1, src1.buffer);
  assert.equal(src1.storage.data, undefined);
  const moved1Storage = o.exoticSlots(moved1).internalArrayBufferData;
  assert.equal(moved1Storage?.data, src1.bytes);
  assert.equal(moved1Storage?.resizable, true);
  assert.equal(moved1Storage?.maxByteLength, 128);

  // 2. TypedArray view + alias over transferred buffer shares the adopted backing.
  const src2 = makeBuffer(32);
  const view2 = o.createTypedArrayView(
    host.realm.typedArrayPrototypes.get("Uint8"),
    {
      buffer: src2.buffer,
      storage: src2.storage,
      byteOffset: 4,
      length: 8,
      kind: "Uint8",
      endian: "little",
    },
    host.realm,
    host.hooks,
  );
  const container = o.createObject<objects.ScriptPropertyKey, unknown>(
    host.root,
  );
  o.createDataProperty(container, "buf", src2.buffer, host.hooks);
  o.createDataProperty(container, "view", view2, host.hooks);
  o.createDataProperty(container, "alias", src2.buffer, host.hooks);
  const moved2 = callClone(
    container,
    makeTransferOptions([src2.buffer]),
  ) as ObjectValue;
  assert.equal(src2.storage.data, undefined);
  const movedBuf = o.getProperty(
    moved2,
    "buf",
    moved2,
    host.hooks,
  ) as ObjectValue;
  const movedAlias = o.getProperty(
    moved2,
    "alias",
    moved2,
    host.hooks,
  ) as ObjectValue;
  const movedView = o.getProperty(
    moved2,
    "view",
    moved2,
    host.hooks,
  ) as ObjectValue;
  assert.equal(movedBuf, movedAlias);
  const movedViewData = o.exoticSlots(movedView).internalTypedArrayData;
  assert.equal(movedViewData?.buffer, movedBuf);
  assert.equal(movedViewData?.byteOffset, 4);
  assert.equal(movedViewData?.length, 8);
  assert.equal(
    o.exoticSlots(movedBuf).internalArrayBufferData?.data,
    src2.bytes,
  );

  // 3. Unreferenced buffer in transfer list is still detached.
  const unused = makeBuffer(16);
  const emptyObj = o.createObject<objects.ScriptPropertyKey, unknown>(
    host.root,
  );
  callClone(emptyObj, makeTransferOptions([unused.buffer]));
  assert.equal(unused.storage.data, undefined);

  // 4. Failed clone (unclonable value after buffer) keeps transfer source live.
  const srcFail = makeBuffer(16);
  const badGraph = o.createObject<objects.ScriptPropertyKey, unknown>(
    host.root,
  );
  o.createDataProperty(badGraph, "buf", srcFail.buffer, host.hooks);
  o.createDataProperty(
    badGraph,
    "fn",
    o.createCallableObject(host.realm.functionPrototype, () => undefined),
    host.hooks,
  );
  assert.throws(
    () => callClone(badGraph, makeTransferOptions([srcFail.buffer])),
    (err: unknown) =>
      o.getProperty(
        err as ObjectValue,
        "name",
        err as ObjectValue,
        host.hooks,
      ) === "DataCloneError",
  );
  assert.equal(srcFail.storage.data, srcFail.bytes);

  // 5. Non-transferred ArrayBuffer makes an independent single-copy snapshot before later getters mutate it.
  const srcCopy = makeBuffer(16);
  const snapshotGraph = o.createObject<objects.ScriptPropertyKey, unknown>(
    host.root,
  );
  o.createDataProperty(snapshotGraph, "buf", srcCopy.buffer, host.hooks);
  o.createDataProperty(snapshotGraph, "alias", srcCopy.buffer, host.hooks);
  const mutator = o.createCallableObject(host.realm.functionPrototype, () => {
    srcCopy.bytes[0] = 255;
    return "mutated";
  });
  o.createAccessorProperty(snapshotGraph, "poke", mutator, false, host.hooks);
  const originalByte0 = srcCopy.bytes[0];
  const copiedGraph = callClone(snapshotGraph) as ObjectValue;
  assert.equal(srcCopy.bytes[0], 255);
  const copiedBuf = o.getProperty(
    copiedGraph,
    "buf",
    copiedGraph,
    host.hooks,
  ) as ObjectValue;
  const copiedAlias = o.getProperty(
    copiedGraph,
    "alias",
    copiedGraph,
    host.hooks,
  ) as ObjectValue;
  assert.equal(copiedBuf, copiedAlias);
  const copiedData = o.exoticSlots(copiedBuf).internalArrayBufferData?.data;
  assert(copiedData !== undefined && copiedData !== srcCopy.bytes);
  assert.equal(copiedData[0], originalByte0);

  // 6. Two-byte strings (short, medium, long) in lone values, object values, keys, Error, and RegExp.
  const longCjk = "\u4e2d\u6587\ud83c\udf32".repeat(5000);
  const shortCjk = "\u4e2d\u6587";
  const medCjk = "\u4e2d".repeat(24);
  assert.equal(callClone(longCjk), longCjk);
  assert.equal(callClone(shortCjk), shortCjk);
  assert.equal(callClone(medCjk), medCjk);
  const strObj = o.createObject<objects.ScriptPropertyKey, unknown>(host.root);
  o.createDataProperty(strObj, longCjk, longCjk, host.hooks);
  o.createDataProperty(strObj, "short", shortCjk, host.hooks);
  o.createDataProperty(strObj, "med", medCjk, host.hooks);
  const errObj = o.createRuntimeError(host.realm, "error");
  o.createDataProperty(errObj, "message", longCjk, host.hooks);
  o.createDataProperty(strObj, "err", errObj, host.hooks);
  const clonedStrObj = callClone(strObj) as ObjectValue;
  assert.equal(
    o.getProperty(clonedStrObj, longCjk, clonedStrObj, host.hooks),
    longCjk,
  );
  assert.equal(
    o.getProperty(clonedStrObj, "short", clonedStrObj, host.hooks),
    shortCjk,
  );
  assert.equal(
    o.getProperty(clonedStrObj, "med", clonedStrObj, host.hooks),
    medCjk,
  );
  const clonedErr = o.getProperty(
    clonedStrObj,
    "err",
    clonedStrObj,
    host.hooks,
  ) as ObjectValue;
  assert.equal(
    o.getProperty(clonedErr, "message", clonedErr, host.hooks),
    longCjk,
  );
});

test("structuredClone round-trips DOMException across realms, accepts iterable transfer, and reports coded errors", () => {
  const source = isolate();
  const target = isolate();
  const srcGlobal = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.root,
  );
  const dstGlobal = o.createObject<objects.ScriptPropertyKey, unknown>(
    target.root,
  );
  o.installWebEventIntrinsics(srcGlobal, source.realm, source.hooks);
  o.installWebEventIntrinsics(dstGlobal, target.realm, target.hooks);
  o.installStructuredClone(srcGlobal, source.realm, source.hooks);
  o.installStructuredClone(dstGlobal, target.realm, target.hooks);

  // 1. Cross-realm DOMException round-trip with aliasing
  const domCtor = o.getProperty(
    srcGlobal,
    "DOMException",
    srcGlobal,
    source.hooks,
  ) as ObjectValue;
  const created = o.constructObjectValue(
    domCtor,
    ["aborted work", "AbortError"],
    srcGlobal,
  );
  assert.equal(created.error, "none");
  const domEx = created.value as ObjectValue;
  const wrapper = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.root,
  );
  o.createDataProperty(wrapper, "first", domEx, source.hooks);
  o.createDataProperty(wrapper, "second", domEx, source.hooks);
  const clonedWrapper = deserialize(
    serialize(wrapper, source.realm),
    target.realm,
  ) as ObjectValue;
  const clonedFirst = o.getProperty(
    clonedWrapper,
    "first",
    clonedWrapper,
    target.hooks,
  ) as ObjectValue;
  const clonedSecond = o.getProperty(
    clonedWrapper,
    "second",
    clonedWrapper,
    target.hooks,
  ) as ObjectValue;
  assert.equal(clonedFirst, clonedSecond);
  assert.notEqual(clonedFirst, domEx);
  assert.equal(
    o.getProperty(clonedFirst, "name", clonedFirst, target.hooks),
    "AbortError",
  );
  assert.equal(
    o.getProperty(clonedFirst, "message", clonedFirst, target.hooks),
    "aborted work",
  );
  assert.equal(
    o.getProperty(clonedFirst, "code", clonedFirst, target.hooks),
    20,
  );

  // 2. Iterable transfer (custom [Symbol.iterator] object)
  const cloneFn = o.getProperty(
    srcGlobal,
    "structuredClone",
    srcGlobal,
    source.hooks,
  );
  const buffer = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.realm.arrayBufferPrototype,
  );
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const storage = {
    kind: "ordinary" as const,
    data: bytes,
    immutable: false,
    maxByteLength: 4,
    resizable: false,
    allocationLimit: 4,
  };
  o.ensureExoticSlots(buffer).internalArrayBufferData = storage;
  const iterableTransfer = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.root,
  );
  const iterSym = o.wellKnownSymbol(source.realm.symbolRegistry, "iterator");
  o.createDataProperty(
    iterableTransfer,
    iterSym,
    o.createCallableObject(source.realm.functionPrototype, () => {
      let done = false;
      const iter = o.createObject<objects.ScriptPropertyKey, unknown>(
        source.root,
      );
      o.createDataProperty(
        iter,
        "next",
        o.createCallableObject(source.realm.functionPrototype, () => {
          const step = o.createObject<objects.ScriptPropertyKey, unknown>(
            source.root,
          );
          if (done) {
            o.createDataProperty(step, "done", true, source.hooks);
            o.createDataProperty(step, "value", undefined, source.hooks);
          } else {
            done = true;
            o.createDataProperty(step, "done", false, source.hooks);
            o.createDataProperty(step, "value", buffer, source.hooks);
          }
          return step;
        }),
        source.hooks,
      );
      return iter;
    }),
    source.hooks,
  );
  const opts = o.createObject<objects.ScriptPropertyKey, unknown>(source.root);
  o.createDataProperty(opts, "transfer", iterableTransfer, source.hooks);
  const transferred = o.callObjectValue(
    cloneFn,
    undefined,
    [buffer, opts],
    srcGlobal,
  );
  assert.equal(transferred.error, "none");
  assert.equal(storage.data, undefined);
  assert.equal(
    o.exoticSlots(transferred.value as ObjectValue).internalArrayBufferData
      ?.data,
    bytes,
  );

  // 3. Missing-arg and invalid-options error codes/messages
  assert.throws(
    () => o.callObjectValue(cloneFn, undefined, [], srcGlobal),
    (err: unknown) => {
      const obj = err as ObjectValue;
      return (
        o.getProperty(obj, "code", obj, source.hooks) === "ERR_MISSING_ARGS" &&
        String(o.getProperty(obj, "message", obj, source.hooks)).includes(
          "value",
        )
      );
    },
  );
  assert.throws(
    () => o.callObjectValue(cloneFn, undefined, [1, 42], srcGlobal),
    (err: unknown) => {
      const obj = err as ObjectValue;
      return (
        o.getProperty(obj, "code", obj, source.hooks) ===
          "ERR_INVALID_ARG_TYPE" &&
        String(o.getProperty(obj, "message", obj, source.hooks)).includes(
          "dictionary",
        )
      );
    },
  );
});

test("serializeWorkerError preserves built-in Error classes, stack, own fields, primitives, objects, and rejects unserializable values", () => {
  const source = isolate();
  const target = isolate();
  o.installErrorIntrinsics(source.root, source.realm, source.hooks);
  o.installErrorIntrinsics(target.root, target.realm, target.hooks);

  // 1. All 7 built-in Error subclasses keep class, name, message, stack, and own enumerable properties.
  for (const [kind, ctorName] of [
    ["error", "Error"],
    ["eval", "EvalError"],
    ["range", "RangeError"],
    ["reference", "ReferenceError"],
    ["syntax", "SyntaxError"],
    ["type", "TypeError"],
    ["uri", "URIError"],
  ] as const) {
    const err = o.createRuntimeError(source.realm, kind, "msg-" + kind);
    o.createDataProperty(err, "code", "E_" + kind.toUpperCase(), source.hooks);
    o.createDataProperty(err, "extra", 5, source.hooks);
    const bytes = codec.serializeWorkerError(err, source.realm);
    assert.ok(bytes !== undefined, kind);
    const copy = codec.deserializeWorkerError(
      bytes,
      target.realm,
    ) as ObjectValue;
    assert.equal(objectPrototype(copy), target.realm.prototypes.get(kind));
    assert.equal(o.getProperty(copy, "name", copy, target.hooks), ctorName);
    assert.equal(
      o.getProperty(copy, "message", copy, target.hooks),
      "msg-" + kind,
    );
    assert.equal(
      o.getProperty(copy, "code", copy, target.hooks),
      "E_" + kind.toUpperCase(),
    );
    assert.equal(o.getProperty(copy, "extra", copy, target.hooks), 5);
    const stack = o.getProperty(copy, "stack", copy, target.hooks);
    assert.equal(typeof stack, "string");
    assert.ok((stack as string).includes("msg-" + kind));
  }

  // 2. Subclass with custom name keeps built-in prototype, custom name, cause, and cyclic self-ref.
  const subProto = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.realm.prototypes.get("type"),
  );
  const subErr = o.createObject<objects.ScriptPropertyKey, unknown>(subProto);
  const subSlots = o.ensureExoticSlots(subErr);
  subSlots.internalErrorData = true;
  subSlots.internalErrorStack = "TypeError: sub\n    at test";
  o.builtinProperty(subErr, "message", "sub", true, true, source.hooks);
  o.createDataProperty(subErr, "name", "MyCustomTypeError", source.hooks);
  o.createDataProperty(subErr, "self", subErr, source.hooks);
  o.builtinProperty(
    subErr,
    "cause",
    o.createRuntimeError(source.realm, "range", "inner"),
    true,
    true,
    source.hooks,
  );
  const subBytes = codec.serializeWorkerError(subErr, source.realm);
  assert.ok(subBytes !== undefined);
  const subCopy = codec.deserializeWorkerError(
    subBytes,
    target.realm,
  ) as ObjectValue;
  assert.equal(objectPrototype(subCopy), target.realm.prototypes.get("type"));
  assert.equal(
    o.getProperty(subCopy, "name", subCopy, target.hooks),
    "MyCustomTypeError",
  );
  assert.equal(o.getProperty(subCopy, "self", subCopy, target.hooks), subCopy);
  const causeCopy = o.getProperty(
    subCopy,
    "cause",
    subCopy,
    target.hooks,
  ) as ObjectValue;
  assert.equal(
    objectPrototype(causeCopy),
    target.realm.prototypes.get("range"),
  );
  assert.equal(
    o.getProperty(causeCopy, "message", causeCopy, target.hooks),
    "inner",
  );

  // 3. Error with an uncloneable own property still serializes the Error and its cloneable properties.
  const errWithFn = o.createRuntimeError(source.realm, "type", "has-fn");
  o.createDataProperty(errWithFn, "code", "E_OK", source.hooks);
  o.createDataProperty(
    errWithFn,
    "bad",
    o.createCallableObject(source.realm.functionPrototype, () => undefined),
    source.hooks,
  );
  const filteredBytes = codec.serializeWorkerError(errWithFn, source.realm);
  assert.ok(filteredBytes !== undefined);
  const filteredCopy = codec.deserializeWorkerError(
    filteredBytes,
    target.realm,
  ) as ObjectValue;
  assert.equal(
    objectPrototype(filteredCopy),
    target.realm.prototypes.get("type"),
  );
  assert.equal(
    o.getProperty(filteredCopy, "message", filteredCopy, target.hooks),
    "has-fn",
  );
  assert.equal(
    o.getProperty(filteredCopy, "code", filteredCopy, target.hooks),
    "E_OK",
  );
  assert.equal(o.getOwnProperty(filteredCopy, "bad"), undefined);

  // 4. Primitives and plain objects round-trip as-is.
  const numBytes = codec.serializeWorkerError(42, source.realm);
  assert.ok(numBytes !== undefined);
  assert.equal(codec.deserializeWorkerError(numBytes, target.realm), 42);

  const plain = o.createObject<objects.ScriptPropertyKey, unknown>(source.root);
  o.createDataProperty(plain, "plain", true, source.hooks);
  const plainBytes = codec.serializeWorkerError(plain, source.realm);
  assert.ok(plainBytes !== undefined);
  const plainCopy = codec.deserializeWorkerError(
    plainBytes,
    target.realm,
  ) as ObjectValue;
  assert.equal(objectPrototype(plainCopy), target.root);
  assert.equal(
    o.getProperty(plainCopy, "plain", plainCopy, target.hooks),
    true,
  );

  // 5. Unserializable non-Error values return undefined.
  const fn = o.createCallableObject(
    source.realm.functionPrototype,
    () => undefined,
  );
  assert.equal(codec.serializeWorkerError(fn, source.realm), undefined);
  const objWithFn = o.createObject<objects.ScriptPropertyKey, unknown>(
    source.root,
  );
  o.createDataProperty(objWithFn, "fn", fn, source.hooks);
  assert.equal(codec.serializeWorkerError(objWithFn, source.realm), undefined);
});

test("direct in-realm structuredClone preserves graphs, collections, typed arrays, dates, and bails cleanly on non-enumerables", () => {
  const env = isolate();
  const global = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.objectPrototype,
  );
  o.installStructuredClone(global, env.realm, env.hooks);
  const u8Proto = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.objectPrototype,
  );
  env.realm.typedArrayPrototypes.set("Uint8", u8Proto);
  const cloneFn = o.getProperty(global, "structuredClone", global, env.hooks);

  const bytesMod = bytes.createByteStorage(
    8,
    8,
    false,
    env.realm.bufferMaxBytes,
    env.realm.bufferAllocator,
  );
  assert.equal(bytesMod.ok, true);
  if (!bytesMod.ok) throw new Error("storage");
  const raw = bytes.byteStorageData(bytesMod.value)!;
  for (let i = 0; i < 8; i++) raw[i] = i + 10;
  const ab = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.arrayBufferPrototype,
  );
  o.ensureExoticSlots(ab).internalArrayBufferData = bytesMod.value;
  const viewA = o.createTypedArrayView(
    u8Proto,
    {
      buffer: ab,
      storage: bytesMod.value,
      byteOffset: 0,
      length: 4,
      kind: "Uint8",
      endian: "little",
    },
    env.realm,
    env.hooks,
  );
  const viewB = o.createTypedArrayView(
    u8Proto,
    {
      buffer: ab,
      storage: bytesMod.value,
      byteOffset: 4,
      length: 4,
      kind: "Uint8",
      endian: "little",
    },
    env.realm,
    env.hooks,
  );

  const map = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.mapPrototype,
  );
  const mapData = o.createScriptMap();
  o.scriptMapSet(mapData, "k", 99);
  o.ensureExoticSlots(map).internalMapData = mapData;

  const set = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.setPrototype,
  );
  const setData = o.createScriptMap();
  o.scriptMapSet(setData, "s", "s");
  o.ensureExoticSlots(set).internalSetData = setData;

  const date = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.datePrototype,
  );
  o.ensureExoticSlots(date).internalDateValue = 1700000000000;

  const shared = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.objectPrototype,
  );
  o.createDataProperty(shared, "n", 7, env.hooks);

  const rootObj = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.objectPrototype,
  );
  o.createDataProperty(rootObj, "self", rootObj, env.hooks);
  o.createDataProperty(rootObj, "a", shared, env.hooks);
  o.createDataProperty(rootObj, "b", shared, env.hooks);
  o.createDataProperty(
    rootObj,
    "nums",
    o.createArray2(1, 2, env.realm),
    env.hooks,
  );
  o.createDataProperty(
    rootObj,
    "flags",
    o.createArray2(true, false, env.realm),
    env.hooks,
  );
  o.createDataProperty(rootObj, "map", map, env.hooks);
  o.createDataProperty(rootObj, "set", set, env.hooks);
  o.createDataProperty(rootObj, "date", date, env.hooks);

  const call = o.callObjectValue(cloneFn, undefined, [rootObj], global);
  assert.equal(call.error, "none");
  const cloned = call.value as ObjectValue;
  assert.notEqual(cloned, rootObj);
  assert.equal(o.getProperty(cloned, "self", cloned, env.hooks), cloned);
  const ca = o.getProperty(cloned, "a", cloned, env.hooks) as ObjectValue;
  const cb = o.getProperty(cloned, "b", cloned, env.hooks) as ObjectValue;
  assert.equal(ca, cb);
  assert.notEqual(ca, shared);
  assert.equal(o.getProperty(ca, "n", ca, env.hooks), 7);

  const clonedDate = o.getProperty(
    cloned,
    "date",
    cloned,
    env.hooks,
  ) as ObjectValue;
  assert.notEqual(clonedDate, date);
  assert.equal(o.exoticSlots(clonedDate).internalDateValue, 1700000000000);

  // Two TypedArray views sharing one ArrayBuffer share the cloned ArrayBuffer.
  const pair = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.objectPrototype,
  );
  o.createDataProperty(pair, "viewA", viewA, env.hooks);
  o.createDataProperty(pair, "viewB", viewB, env.hooks);
  const pairRes = o.callObjectValue(cloneFn, undefined, [pair], global);
  assert.equal(pairRes.error, "none");
  const clonedPair = pairRes.value as ObjectValue;
  const clonedA = o.getProperty(
    clonedPair,
    "viewA",
    clonedPair,
    env.hooks,
  ) as ObjectValue;
  const clonedB = o.getProperty(
    clonedPair,
    "viewB",
    clonedPair,
    env.hooks,
  ) as ObjectValue;
  const taA = o.exoticSlots(clonedA).internalTypedArrayData!;
  const taB = o.exoticSlots(clonedB).internalTypedArrayData!;
  assert.equal(taA.buffer, taB.buffer);
  assert.notEqual(taA.buffer, ab);
  assert.equal(taA.storage.kind, "ordinary");
  assert.equal(taB.storage.kind, "ordinary");
  if (taA.storage.kind !== "ordinary" || taB.storage.kind !== "ordinary")
    throw new Error("expected ordinary storage");
  assert.equal(taA.storage.data![0], 10);
  assert.equal(taB.storage.data![7], 17);

  // Non-enumerable properties bail out cleanly to the full serializer (dropping non-enumerable).
  const withHidden = o.createObject<objects.ScriptPropertyKey, unknown>(
    env.realm.objectPrototype,
  );
  o.createDataProperty(withHidden, "visible", 1, env.hooks);
  o.builtinProperty(withHidden, "hidden", 2, true, true, env.hooks);
  const hiddenRes = o.callObjectValue(cloneFn, undefined, [withHidden], global);
  assert.equal(hiddenRes.error, "none");
  const clonedHidden = hiddenRes.value as ObjectValue;
  assert.equal(
    o.getProperty(clonedHidden, "visible", clonedHidden, env.hooks),
    1,
  );
  assert.equal(o.getOwnProperty(clonedHidden, "hidden"), undefined);
});
