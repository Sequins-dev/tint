import type * as Objects from "../src/objects/index.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
const views = bindHostRecordViews();
const { objectPrototype } = await import("../src/objects/index.ts");
after(() => views.deregister());
const o = await import("../src/objects/index.ts");
function installedRealm() {
  let realm!: Objects.ErrorRealm;
  const hooks: Objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: (fn, receiver, args) => {
      const result = o.callObjectValue(
        fn,
        receiver,
        args,
        realm.objectPrototype,
      );
      if (result.error !== "none") throw o.createRuntimeError(realm, "type");
      return result.value;
    },
  };
  const global = o.createObject<Objects.ScriptPropertyKey, unknown>(undefined);
  realm = o.createErrorRealm(global, hooks);
  o.installArrayIntrinsics(global, realm, hooks);
  o.installTypedArrayIntrinsics(global, realm, hooks, "little");
  return { global, realm, hooks };
}
test("typed-array constructors share an abstract base and per-kind prototypes", () => {
  assert.equal(typeof o.installTypedArrayIntrinsics, "function");
  const { global, realm } = installedRealm();
  let base:
    Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown> | undefined;
  for (const [name, width] of [
    ["Int8", 1],
    ["Uint8Clamped", 1],
    ["Uint16", 2],
    ["Int32", 4],
    ["Float16", 2],
    ["Float64", 8],
    ["BigInt64", 8],
  ] as const) {
    const constructor = o.getOwnProperty(global, name + "Array")!
      .value as Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>;
    const prototype = o.getOwnProperty(constructor, "prototype")!
      .value as Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>;
    assert.ok(constructor.internalRareSlots?.internalConstruct);
    assert.ok(constructor.internalRareSlots?.internalCall);
    assert.equal(o.getOwnProperty(constructor, "length")?.value, 3);
    assert.equal(o.getOwnProperty(constructor, "name")?.value, name + "Array");
    assert.equal(
      o.getOwnProperty(constructor, "BYTES_PER_ELEMENT")?.value,
      width,
    );
    assert.equal(
      o.getOwnProperty(prototype, "BYTES_PER_ELEMENT")?.value,
      width,
    );
    assert.equal(
      o.getOwnProperty(prototype, "constructor")?.value,
      constructor,
    );
    assert.equal(objectPrototype(prototype), realm.typedArrayPrototype);
    if (base === undefined) base = objectPrototype(constructor);
    else assert.equal(objectPrototype(constructor), base);
  }
  assert.equal(o.getOwnProperty(base!, "name")?.value, "TypedArray");
  assert.equal(
    o.getOwnProperty(base!, "prototype")?.value,
    realm.typedArrayPrototype,
  );
});
test("TypedArray.from and of are inherited nonconstructible builtins", () => {
  const { global } = installedRealm();
  const constructor = o.getOwnProperty(global, "Uint8Array")!
    .value as Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>;
  for (const [name, length] of [
    ["from", 1],
    ["of", 0],
  ] as const) {
    const descriptor = o.getOwnProperty(objectPrototype(constructor)!, name);
    assert.ok(descriptor, `${name} exists`);
    const method = descriptor.value as Objects.OrdinaryObject<
      Objects.ScriptPropertyKey,
      unknown
    >;
    assert.equal(o.getOwnProperty(method, "length")?.value, length);
    assert.equal(o.getOwnProperty(method, "name")?.value, name);
    assert.equal(method.internalRareSlots?.internalConstruct, undefined);
  }
});
const prototypeMethods = [
  ["slice", 2],
  ["subarray", 2],
  ["sort", 1],
  ["toSorted", 1],
  ["with", 2],
  ["toReversed", 0],
  ["map", 1],
  ["filter", 1],
  ["at", 1],
  ["includes", 1],
  ["indexOf", 1],
  ["lastIndexOf", 1],
  ["set", 1],
  ["join", 1],
  ["reverse", 0],
  ["fill", 1],
  ["copyWithin", 2],
  ["every", 1],
  ["some", 1],
  ["forEach", 1],
  ["find", 1],
  ["findIndex", 1],
  ["findLast", 1],
  ["findLastIndex", 1],
  ["reduce", 1],
  ["reduceRight", 1],
] as const;
for (const [name, length] of prototypeMethods) {
  test(`typed-array ${name} exposes standard builtin metadata`, () => {
    const { realm } = installedRealm();
    const descriptor = o.getOwnProperty(realm.typedArrayPrototype, name);
    assert.ok(descriptor);
    assert.equal(descriptor.writable, true);
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.configurable, true);
    const method = descriptor.value as Objects.OrdinaryObject<
      Objects.ScriptPropertyKey,
      unknown
    >;
    assert.equal(o.getOwnProperty(method, "length")?.value, length);
    assert.equal(o.getOwnProperty(method, "name")?.value, name);
    assert.equal(method.internalRareSlots?.internalConstruct, undefined);
  });
}
test("typed-array toString shares the Array intrinsic", () => {
  const { realm } = installedRealm();
  assert.equal(
    o.getOwnProperty(realm.typedArrayPrototype, "toString")?.value,
    o.getOwnProperty(realm.arrayPrototype, "toString")?.value,
  );
});

test("hex codecs belong to the concrete Uint8Array with standard metadata", () => {
  const { global, realm } = installedRealm();
  const constructor = o.getOwnProperty(global, "Uint8Array")!
    .value as Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>;
  const prototype = realm.typedArrayPrototypes.get("Uint8")!;
  for (const [owner, name, length] of [
    [constructor, "fromHex", 1],
    [prototype, "toHex", 0],
    [prototype, "setFromHex", 1],
  ] as const) {
    const property = o.getOwnProperty(owner, name);
    assert.ok(property, name);
    assert.equal(property.writable, true);
    assert.equal(property.enumerable, false);
    assert.equal(property.configurable, true);
    const fn = property.value as Objects.OrdinaryObject<
      Objects.ScriptPropertyKey,
      unknown
    >;
    assert.equal(o.getOwnProperty(fn, "name")?.value, name);
    assert.equal(o.getOwnProperty(fn, "length")?.value, length);
    assert.equal(fn.internalRareSlots?.internalConstruct, undefined);
    assert.equal(o.getOwnProperty(realm.typedArrayPrototype, name), undefined);
  }
  assert.equal(
    o.getOwnProperty(objectPrototype(constructor)!, "fromHex"),
    undefined,
  );
});

test("base64 codecs expose concrete Uint8Array metadata without shared inheritance", () => {
  const { global, realm } = installedRealm();
  const constructor = o.getOwnProperty(global, "Uint8Array")!
    .value as Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>;
  const prototype = realm.typedArrayPrototypes.get("Uint8")!;
  for (const [owner, name, length] of [
    [constructor, "fromBase64", 1],
    [prototype, "setFromBase64", 1],
    [prototype, "toBase64", 0],
  ] as const) {
    const property = o.getOwnProperty(owner, name);
    assert.ok(property, name);
    assert.equal(property.writable, true);
    assert.equal(property.enumerable, false);
    assert.equal(property.configurable, true);
    const fn = property.value as Objects.OrdinaryObject<
      Objects.ScriptPropertyKey,
      unknown
    >;
    assert.equal(o.getOwnProperty(fn, "length")?.value, length);
    assert.equal(o.getOwnProperty(fn, "name")?.value, name);
    assert.equal(fn.internalRareSlots?.internalConstruct, undefined);
    assert.equal(o.getOwnProperty(realm.typedArrayPrototype, name), undefined);
  }
});

test("TypedArray.from fast path copies same-kind, cross-kind, BigInt, and respects patched iterators and snapshots", () => {
  const { global, realm, hooks } = installedRealm();
  const ctor = (name: string) =>
    o.getOwnProperty(global, name)!.value as Objects.OrdinaryObject<
      Objects.ScriptPropertyKey,
      unknown
    >;
  const u8 = ctor("Uint8Array"),
    f64 = ctor("Float64Array"),
    bi64 = ctor("BigInt64Array"),
    bu64 = ctor("BigUint64Array");
  const fromFn = o.getOwnProperty(objectPrototype(u8)!, "from")!
    .value as Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>;
  const callFrom = (
    receiver: Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>,
    args: unknown[],
  ) => {
    const res = o.callObjectValue(
      fromFn,
      receiver,
      args,
      realm.objectPrototype,
    );
    assert.equal(res.error, "none");
    return res.value as Objects.OrdinaryObject<
      Objects.ScriptPropertyKey,
      unknown
    >;
  };
  const construct = (
    c: Objects.OrdinaryObject<Objects.ScriptPropertyKey, unknown>,
    args: readonly unknown[],
  ) => {
    const res = o.constructObject(c, args, { object: c, value: c }, undefined);
    assert.equal(res.error, "none");
    return res.value as Objects.OrdinaryObject<
      Objects.ScriptPropertyKey,
      unknown
    >;
  };

  // Same-kind and cross-kind numeric copies.
  const src = construct(u8, [4]);
  for (let i = 0; i < 4; i++)
    o.setProperty(
      src,
      String(i),
      i * 10 + 1,
      { object: src, value: src },
      hooks,
    );
  const copyU8 = callFrom(u8, [src]);
  assert.notEqual(copyU8, src);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => o.getProperty(copyU8, String(i), copyU8, hooks)),
    [1, 11, 21, 31],
  );
  const copyF64 = callFrom(f64, [src]);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => o.getProperty(copyF64, String(i), copyF64, hooks)),
    [1, 11, 21, 31],
  );

  // BigInt <-> Number mismatch: empty succeeds, non-empty throws TypeError.
  const emptyU8 = construct(u8, [0]);
  const emptyBi = callFrom(bi64, [emptyU8]);
  assert.equal(o.getProperty(emptyBi, "length", emptyBi, hooks), 0);
  assert.throws(() => callFrom(bi64, [src]));

  // BigInt64 <-> BigUint64 preserves 64-bit two's complement bits.
  const srcBi = construct(bi64, [2]);
  o.setProperty(
    srcBi,
    "0",
    o.bigIntFromString("-1"),
    { object: srcBi, value: srcBi },
    hooks,
  );
  o.setProperty(
    srcBi,
    "1",
    o.bigIntFromString("7"),
    { object: srcBi, value: srcBi },
    hooks,
  );
  const copyBu = callFrom(bu64, [srcBi]);
  const backBi = callFrom(bi64, [copyBu]);
  assert.equal(
    o.stringValue(o.getProperty(backBi, "0", backBi, hooks), hooks, realm)
      .value,
    "-1",
  );
  assert.equal(
    o.stringValue(o.getProperty(backBi, "1", backBi, hooks), hooks, realm)
      .value,
    "7",
  );

  // Custom constructor mutating source still receives pre-constructor snapshot.
  const mutatingCtor = o.createConstructorObject<
    Objects.ScriptPropertyKey,
    unknown
  >(
    realm.functionPrototype,
    () => undefined,
    (args) => {
      o.setProperty(src, "0", 99, { object: src, value: src }, hooks);
      return construct(u8, args);
    },
  );
  const snapCopy = callFrom(mutatingCtor, [src]);
  assert.equal(o.getProperty(snapCopy, "0", snapCopy, hooks), 1);
  assert.equal(o.getProperty(src, "0", src, hooks), 99);

  // Patched %ArrayIteratorPrototype%.next falls back to observable slow path.
  const origNext = o.getOwnProperty(realm.arrayIteratorPrototype, "next")!;
  let nextCalls = 0;
  o.builtinProperty(
    realm.arrayIteratorPrototype,
    "next",
    o.builtinFunction(
      realm.functionPrototype,
      "next",
      0,
      (receiver, args) => {
        nextCalls++;
        return o.callObjectValue(
          origNext.value,
          receiver,
          args,
          realm.objectPrototype,
        ).value;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  const slowCopy = callFrom(u8, [src]);
  assert.equal(nextCalls, 5);
  assert.equal(o.getProperty(slowCopy, "0", slowCopy, hooks), 99);
  o.builtinProperty(
    realm.arrayIteratorPrototype,
    "next",
    origNext.value,
    true,
    true,
    hooks,
  );
});
