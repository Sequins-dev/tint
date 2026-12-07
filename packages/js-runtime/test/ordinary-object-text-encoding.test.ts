import type {
  ObjectHooks,
  OrdinaryObject,
  ScriptPropertyKey,
} from "../src/objects/index.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";

const views = bindHostRecordViews();
after(() => views.deregister());
const o = await import("../src/objects/index.ts");
const { installTextEncodingIntrinsics } =
  await import("../src/objects/text-encoding-intrinsics.ts");

type Obj = OrdinaryObject<ScriptPropertyKey, unknown>;

function createTextEncodingHarness() {
  const objectPrototype = o.createObject<ScriptPropertyKey, unknown>(undefined);
  const hooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: (fn, receiver, args) => {
      const r = o.callObjectValue(fn, receiver, args, global);
      assert.equal(r.error, "none");
      return r.value;
    },
  };
  const realm = o.createErrorRealm(objectPrototype, hooks);
  const global = o.createObject<ScriptPropertyKey, unknown>(objectPrototype);
  o.installErrorIntrinsics(global, realm, hooks);
  o.installArrayBufferIntrinsics(global, realm, hooks);
  o.installTypedArrayIntrinsics(global, realm, hooks, "little");
  installTextEncodingIntrinsics(global, realm, hooks);

  function get(obj: Obj, key: string) {
    return o.getProperty<ScriptPropertyKey, unknown>(obj, key, obj, hooks);
  }
  function asObject(value: unknown): Obj {
    const obj = o.viewObjectValue(value, global);
    assert.ok(obj !== undefined, "expected realm object");
    return obj;
  }
  function construct(name: string, args: readonly unknown[] = []): Obj {
    const ctor = asObject(get(global, name));
    const result = o.constructObjectValue(ctor, args, global);
    assert.equal(result.error, "none");
    return asObject(result.value);
  }
  function invokeMethod(
    receiver: unknown,
    name: string,
    args: readonly unknown[] = [],
  ) {
    const fn = asObject(get(asObject(receiver), name));
    const result = o.callObjectValue(fn, receiver, args, global);
    assert.equal(result.error, "none");
    return result.value;
  }
  function catchError(fn: () => void) {
    try {
      fn();
      assert.fail("expected error to be thrown");
    } catch (thrown) {
      const obj = asObject(thrown);
      const ctor = asObject(get(obj, "constructor"));
      const codeDesc = o.getOwnProperty<ScriptPropertyKey, unknown>(
        obj,
        "code",
      );
      const msgDesc = o.getOwnProperty<ScriptPropertyKey, unknown>(
        obj,
        "message",
      );
      return {
        constructorName: get(ctor, "name"),
        name: get(obj, "name"),
        code: get(obj, "code"),
        message: get(obj, "message"),
        codeEnumerable: codeDesc?.enumerable,
        messageEnumerable: msgDesc?.enumerable,
      };
    }
  }
  function uint8(values: readonly number[]): Obj {
    const view = construct("Uint8Array", [values.length]);
    for (let i = 0; i < values.length; i++)
      o.setProperty<ScriptPropertyKey, unknown>(
        view,
        String(i),
        values[i],
        { value: view, object: view },
        hooks,
      );
    return view;
  }

  return {
    global,
    realm,
    hooks,
    get,
    asObject,
    construct,
    invokeMethod,
    catchError,
    uint8,
  };
}

test("TextDecoder throws coded errors with Node 26 messages", () => {
  const h = createTextEncodingHarness();

  const utf8Fatal = h.catchError(() => {
    const opts = o.createObject<ScriptPropertyKey, unknown>(
      h.realm.objectPrototype,
    );
    o.createDataProperty<ScriptPropertyKey, unknown>(
      opts,
      "fatal",
      true,
      h.hooks,
    );
    const dec = h.construct("TextDecoder", ["utf-8", opts]);
    h.invokeMethod(dec, "decode", [h.uint8([0x41, 0xff])]);
  });
  assert.equal(utf8Fatal.constructorName, "TypeError");
  assert.equal(utf8Fatal.name, "TypeError");
  assert.equal(utf8Fatal.code, "ERR_ENCODING_INVALID_ENCODED_DATA");
  assert.equal(
    utf8Fatal.message,
    "The encoded data was not valid for encoding utf-8",
  );
  assert.equal(utf8Fatal.codeEnumerable, true);
  assert.equal(utf8Fatal.messageEnumerable, false);

  const utf16Fatal = h.catchError(() => {
    const opts = o.createObject<ScriptPropertyKey, unknown>(
      h.realm.objectPrototype,
    );
    o.createDataProperty<ScriptPropertyKey, unknown>(
      opts,
      "fatal",
      true,
      h.hooks,
    );
    const dec = h.construct("TextDecoder", ["utf-16le", opts]);
    h.invokeMethod(dec, "decode", [h.uint8([0x00, 0xd8])]);
  });
  assert.equal(utf16Fatal.constructorName, "TypeError");
  assert.equal(utf16Fatal.code, "ERR_ENCODING_INVALID_ENCODED_DATA");
  assert.equal(
    utf16Fatal.message,
    "The encoded data was not valid for encoding utf-16le",
  );

  const badLabel = h.catchError(() => {
    h.construct("TextDecoder", ["nope"]);
  });
  assert.equal(badLabel.constructorName, "RangeError");
  assert.equal(badLabel.name, "RangeError");
  assert.equal(badLabel.code, "ERR_ENCODING_NOT_SUPPORTED");
  assert.equal(badLabel.message, 'The "nope" encoding is not supported');

  const spacedLabel = h.catchError(() => {
    h.construct("TextDecoder", ["  nope  "]);
  });
  assert.equal(spacedLabel.code, "ERR_ENCODING_NOT_SUPPORTED");
  assert.equal(spacedLabel.message, 'The "  nope  " encoding is not supported');

  for (const badInput of [
    null,
    "abc",
    123,
    o.createObject(h.realm.objectPrototype),
  ]) {
    const badArg = h.catchError(() => {
      const dec = h.construct("TextDecoder");
      h.invokeMethod(dec, "decode", [badInput]);
    });
    assert.equal(badArg.constructorName, "TypeError");
    assert.equal(badArg.code, "ERR_INVALID_ARG_TYPE");
    assert.equal(
      badArg.message,
      'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
    );
  }

  const badOpts = h.catchError(() => {
    h.construct("TextDecoder", ["utf-8", 123]);
  });
  assert.equal(badOpts.constructorName, "TypeError");
  assert.equal(badOpts.code, "ERR_INVALID_ARG_TYPE");
  assert.equal(
    badOpts.message,
    'The "options" argument must be of type object. Received type number (123)',
  );

  // Fatal error in streaming mode resets state so subsequent valid decode succeeds.
  const fatalOpts = o.createObject<ScriptPropertyKey, unknown>(
    h.realm.objectPrototype,
  );
  o.createDataProperty<ScriptPropertyKey, unknown>(
    fatalOpts,
    "fatal",
    true,
    h.hooks,
  );
  const streamOpts = o.createObject<ScriptPropertyKey, unknown>(
    h.realm.objectPrototype,
  );
  o.createDataProperty<ScriptPropertyKey, unknown>(
    streamOpts,
    "stream",
    true,
    h.hooks,
  );
  const streamingDec = h.construct("TextDecoder", ["utf-8", fatalOpts]);
  assert.equal(
    h.invokeMethod(streamingDec, "decode", [h.uint8([0xc2]), streamOpts]),
    "",
  );
  const streamFail = h.catchError(() => {
    h.invokeMethod(streamingDec, "decode", [h.uint8([0xff]), streamOpts]);
  });
  assert.equal(streamFail.code, "ERR_ENCODING_INVALID_ENCODED_DATA");
  assert.equal(h.invokeMethod(streamingDec, "decode", [h.uint8([0x41])]), "A");
});

test("TextEncoder.encodeInto throws coded errors with Node 26 messages", () => {
  const h = createTextEncodingHarness();
  const enc = h.construct("TextEncoder");

  const clamped = h.construct("Uint8ClampedArray", [3]);
  const errClamped = h.catchError(() => {
    h.invokeMethod(enc, "encodeInto", ["a", clamped]);
  });
  assert.equal(errClamped.constructorName, "TypeError");
  assert.equal(errClamped.name, "TypeError");
  assert.equal(errClamped.code, "ERR_INVALID_ARG_TYPE");
  assert.equal(
    errClamped.message,
    'The "dest" argument must be an instance of Uint8Array. Received an instance of Uint8ClampedArray',
  );

  const errNull = h.catchError(() => {
    h.invokeMethod(enc, "encodeInto", ["a", null]);
  });
  assert.equal(errNull.code, "ERR_INVALID_ARG_TYPE");
  assert.equal(
    errNull.message,
    'The "dest" argument must be an instance of Uint8Array. Received null',
  );

  const errMissingSrc = h.catchError(() => {
    h.invokeMethod(enc, "encodeInto", []);
  });
  assert.equal(errMissingSrc.code, "ERR_INVALID_ARG_TYPE");
  assert.equal(
    errMissingSrc.message,
    'The "src" argument must be of type string. Received undefined',
  );

  const errMissingDest = h.catchError(() => {
    h.invokeMethod(enc, "encodeInto", ["a"]);
  });
  assert.equal(errMissingDest.code, "ERR_INVALID_ARG_TYPE");
  assert.equal(
    errMissingDest.message,
    'The "dest" argument must be an instance of Uint8Array. Received undefined',
  );
});
