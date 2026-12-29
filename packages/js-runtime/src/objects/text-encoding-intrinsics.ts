import {
  decodeTextWithState,
  encodeUTF8,
  encodeUTF8Into,
  tryCreateTextDecoderState,
  type TextDecoderState,
} from "@tint/foundation/text/text-encoding";
import { readSharedUnsigned, writeSharedUnsigned } from "../bytes/shared.ts";
import { adoptArrayBuffer } from "./array-buffer.ts";
import {
  projectArrayBufferViewRange,
  type ArrayBufferViewRange,
} from "./array-buffer-view.ts";
import {
  bufferStorageByteLength,
  type BufferStorage,
} from "./buffer-storage.ts";
import { bigIntToString, viewBigIntValue } from "./bigints.ts";
import { isCallableObject } from "./call.ts";
import {
  createCodedRuntimeError,
  createRuntimeError,
  type ErrorRealm,
} from "./errors.ts";
import { stringValueOrThrow } from "./fused-results.ts";
import {
  builtinAccessor,
  builtinFunction,
  builtinFunctionMetadata,
  builtinProperty,
} from "./intrinsics.ts";
import {
  createConstructorObject,
  createDataProperty,
  createObject,
  ensureExoticSlots,
  exoticSlots,
  getProperty,
  objectPrototype,
  type ObjectCall,
  type ObjectHooks,
  type OrdinaryObject,
} from "./operations.ts";
import {
  viewSymbolValue,
  wellKnownSymbol,
  type ScriptPropertyKey,
} from "./symbols.ts";
import { createTypedArrayView } from "./typed-array-data.ts";
import { scriptBoolean, viewObjectValue } from "./values.ts";

type RealmObject = OrdinaryObject<ScriptPropertyKey, unknown>;

function copyBytes(
  storage: BufferStorage,
  offset: number,
  length: number,
  empty: Uint8Array,
): Uint8Array {
  if (storage.kind === "ordinary") {
    const bytes = storage.data;
    if (bytes === undefined || length === 0) return empty;
    return offset === 0 && length === bytes.length
      ? bytes
      : bytes.subarray(offset, offset + length);
  }
  if (length === 0) return empty;
  const direct = storage.service.bytes(storage.handle);
  if (direct !== undefined && offset + length <= direct.length) {
    const snapshot = new Uint8Array(length);
    snapshot.set(direct.subarray(offset, offset + length));
    return snapshot;
  }
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const result = readSharedUnsigned(storage, offset + i, 1, "unordered");
    if (!result.ok) throw "TEXT_DECODE_SHARED_READ";
    bytes[i] = result.value;
  }
  return bytes;
}

export function installTextEncodingIntrinsics(
  global: RealmObject,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  const emptyBytes = new Uint8Array(0);
  function property(object: RealmObject, key: ScriptPropertyKey): unknown {
    return getProperty<ScriptPropertyKey, unknown>(object, key, object, hooks);
  }
  function codedError(
    kind: string,
    code: string,
    message: string,
  ): RealmObject {
    return createCodedRuntimeError(
      realm,
      hooks,
      kind,
      message,
      code,
      undefined,
      false,
    );
  }
  function plainError(kind: string, message: string): RealmObject {
    const error = createRuntimeError(realm, kind);
    builtinProperty(error, "message", message, true, true, hooks);
    return error;
  }
  function describeReceived(value: unknown): string {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (typeof value === "boolean")
      return "type boolean (" + String(value) + ")";
    if (typeof value === "number")
      return (
        "type number (" +
        (value === 0 && 1 / value === -Infinity ? "-0" : String(value)) +
        ")"
      );
    if (typeof value === "string") {
      const sample = value.length > 25 ? value.slice(0, 25) + "..." : value;
      const quote = sample.includes("'") && !sample.includes('"') ? '"' : "'";
      return "type string (" + quote + sample + quote + ")";
    }
    const symbol = viewSymbolValue(value);
    if (symbol !== undefined)
      return "type symbol (Symbol(" + (symbol.description ?? "") + "))";
    const big = viewBigIntValue(value);
    if (big !== undefined)
      return "type bigint (" + (bigIntToString(big, 10) ?? "0") + "n)";
    const object = viewObjectValue(value, global);
    if (object !== undefined) {
      if (isCallableObject<ScriptPropertyKey, unknown>(object)) {
        const fnName = property(object, "name");
        return "function " + (typeof fnName === "string" ? fnName : "");
      }
      if (objectPrototype<ScriptPropertyKey, unknown>(object) === undefined)
        return "[Object: null prototype] {}";
      const ctor = viewObjectValue(property(object, "constructor"), global);
      if (ctor !== undefined) {
        const ctorName = property(ctor, "name");
        if (typeof ctorName === "string" && ctorName.length > 0)
          return "an instance of " + ctorName;
      }
      return "an instance of Object";
    }
    return "type " + typeof value;
  }
  function objectOf(value: unknown): RealmObject {
    const object = viewObjectValue(value, global);
    if (object === undefined) throw createRuntimeError(realm, "type");
    return object;
  }
  function optionsObject(value: unknown): RealmObject | undefined {
    if (value === undefined || value === null) return undefined;
    const object = viewObjectValue(value, global);
    if (object === undefined)
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "options" argument must be of type object. Received ' +
          describeReceived(value),
      );
    return object;
  }
  function validateInput(value: unknown): void {
    if (value === undefined) return;
    const object = viewObjectValue(value, global);
    if (object === undefined)
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
      );
    const slots = exoticSlots(object);
    if (
      slots.internalTypedArrayData === undefined &&
      slots.internalDataViewData === undefined &&
      slots.internalArrayBufferData === undefined &&
      slots.internalSharedArrayBufferData === undefined
    )
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
      );
  }
  function inputBytes(value: unknown): Uint8Array {
    if (value === undefined) return emptyBytes;
    const object = viewObjectValue(value, global);
    if (object === undefined)
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
      );
    const range = projectArrayBufferViewRange(object, "seq-cst");
    if (range !== undefined)
      return copyBytes(
        range.storage,
        range.byteOffset,
        range.byteLength,
        emptyBytes,
      );
    const slots = exoticSlots(object);
    // A TypedArray or DataView whose underlying buffer was detached during
    // options conversion decodes as empty bytes per WHATWG Encoding.
    if (
      slots.internalTypedArrayData !== undefined ||
      slots.internalDataViewData !== undefined
    )
      return emptyBytes;
    const storage =
      slots.internalArrayBufferData ?? slots.internalSharedArrayBufferData;
    if (storage === undefined)
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
      );
    const length = bufferStorageByteLength(storage) ?? 0;
    return copyBytes(storage, 0, length, emptyBytes);
  }
  function construct(
    name: string,
    prototype: RealmObject,
    init: (instance: RealmObject, args: readonly unknown[]) => void,
  ): void {
    const constructor: RealmObject = createConstructorObject<
      ScriptPropertyKey,
      unknown
    >(
      realm.functionPrototype,
      (_receiver, _args): unknown => {
        throw plainError(
          "type",
          "Class constructor " + name + " cannot be invoked without 'new'",
        );
      },
      (args, newTarget): unknown => {
        const parent =
          newTarget === constructor
            ? prototype
            : (viewObjectValue(
                property(objectOf(newTarget), "prototype"),
                global,
              ) ?? prototype);
        const instance = createObject<ScriptPropertyKey, unknown>(parent);
        init(instance, args);
        return instance;
      },
    );
    builtinFunctionMetadata(constructor, name, 0, hooks);
    builtinProperty(constructor, "prototype", prototype, false, false, hooks);
    builtinProperty(prototype, "constructor", constructor, true, true, hooks);
    builtinProperty(
      prototype,
      wellKnownSymbol(realm.symbolRegistry, "toStringTag"),
      name,
      false,
      true,
      hooks,
    );
    builtinProperty(global, name, constructor, true, true, hooks);
  }
  function method(
    prototype: RealmObject,
    name: string,
    length: number,
    invoke: ObjectCall<unknown>,
  ): void {
    builtinProperty(
      prototype,
      name,
      builtinFunction(realm.functionPrototype, name, length, invoke, hooks),
      true,
      true,
      hooks,
    );
  }
  function getter(
    prototype: RealmObject,
    name: string,
    invoke: ObjectCall<unknown>,
  ): void {
    builtinAccessor(
      prototype,
      name,
      builtinFunction(realm.functionPrototype, "get " + name, 0, invoke, hooks),
      undefined,
      hooks,
    );
  }
  function encoder(receiver: unknown): void {
    const object = viewObjectValue(receiver, global);
    if (object === undefined || !exoticSlots(object).internalTextEncoder)
      throw plainError(
        "type",
        "Receiver must be an instance of class TextEncoder",
      );
  }
  function decoder(receiver: unknown): TextDecoderState {
    const object = viewObjectValue(receiver, global);
    const state =
      object === undefined
        ? undefined
        : exoticSlots(object).internalTextDecoder;
    if (state === undefined)
      throw codedError(
        "type",
        "ERR_INVALID_THIS",
        'Value of "this" must be of type TextDecoder',
      );
    return state;
  }
  function destination(value: unknown): ArrayBufferViewRange | undefined {
    const object = viewObjectValue(value, global);
    if (object === undefined)
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "dest" argument must be an instance of Uint8Array. Received ' +
          describeReceived(value),
      );
    const data = exoticSlots(object).internalTypedArrayData;
    if (data?.kind !== "Uint8")
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "dest" argument must be an instance of Uint8Array. Received ' +
          describeReceived(value),
      );
    const range = projectArrayBufferViewRange(object);
    if (range === undefined || range.kind === "detached") return undefined;
    if (!range.writable)
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "dest" argument must be an instance of Uint8Array. Received ' +
          describeReceived(value),
      );
    return range;
  }
  const encodePrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  getter(encodePrototype, "encoding", (receiver, _args): unknown => {
    encoder(receiver);
    return "utf-8";
  });
  method(encodePrototype, "encode", 0, (receiver, args): unknown => {
    encoder(receiver);
    const value = args[0];
    const bytes = encodeUTF8(
      value === undefined ? "" : stringValueOrThrow(value, hooks, realm),
    );
    const buffer = adoptArrayBuffer(bytes, realm);
    const storage = exoticSlots(buffer).internalArrayBufferData;
    const parent = realm.typedArrayPrototypes.get("Uint8");
    if (storage === undefined || parent === undefined)
      throw "TEXT_ENCODER_STORAGE";
    return createTypedArrayView(
      parent,
      {
        storage,
        buffer,
        byteOffset: 0,
        length: bytes.length,
        kind: "Uint8",
        endian: "little",
      },
      realm,
      hooks,
    );
  });
  method(encodePrototype, "encodeInto", 2, (receiver, args): unknown => {
    encoder(receiver);
    const src = args[0];
    if (typeof src !== "string")
      throw codedError(
        "type",
        "ERR_INVALID_ARG_TYPE",
        'The "src" argument must be of type string. Received ' +
          describeReceived(src),
      );
    const text = src;
    const range = destination(args[1]);
    if (range === undefined) {
      const output = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      createDataProperty<ScriptPropertyKey, unknown>(output, "read", 0, hooks);
      createDataProperty<ScriptPropertyKey, unknown>(
        output,
        "written",
        0,
        hooks,
      );
      return output;
    }
    const target = range.bytes;
    const bytes =
      target === undefined
        ? new Uint8Array(Math.min(text.length * 3, range.byteLength))
        : target.subarray(
            range.byteOffset,
            range.byteOffset + range.byteLength,
          );
    const result = encodeUTF8Into(text, bytes);
    const storage = range.storage;
    if (storage.kind === "shared" && result.written > 0) {
      const direct = storage.service.bytes(storage.handle);
      if (
        direct !== undefined &&
        range.byteOffset + result.written <= direct.length
      ) {
        direct.set(bytes.subarray(0, result.written), range.byteOffset);
      } else {
        for (let i = 0; i < result.written; i++)
          if (
            writeSharedUnsigned(
              storage,
              range.byteOffset + i,
              1,
              bytes[i] ?? 0,
              "unordered",
            ) !== "none"
          )
            throw "TEXT_ENCODE_SHARED_WRITE";
      }
    }
    const output = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      output,
      "read",
      result.read,
      hooks,
    );
    createDataProperty<ScriptPropertyKey, unknown>(
      output,
      "written",
      result.written,
      hooks,
    );
    return output;
  });
  construct("TextEncoder", encodePrototype, (object, _args): void => {
    ensureExoticSlots(object).internalTextEncoder = true;
  });
  const decodePrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  getter(
    decodePrototype,
    "encoding",
    (receiver, _args): unknown => decoder(receiver).encoding,
  );
  getter(
    decodePrototype,
    "fatal",
    (receiver, _args): unknown => decoder(receiver).fatal,
  );
  getter(
    decodePrototype,
    "ignoreBOM",
    (receiver, _args): unknown => decoder(receiver).ignoreBOM,
  );
  method(decodePrototype, "decode", 0, (receiver, args): unknown => {
    const state = decoder(receiver);
    validateInput(args[0]);
    const optObj = optionsObject(args[1]);
    const stream =
      optObj !== undefined && scriptBoolean(property(optObj, "stream"), global);
    const bytes = inputBytes(args[0]);
    const text = decodeTextWithState(state, bytes, stream);
    if (text === undefined)
      throw codedError(
        "type",
        "ERR_ENCODING_INVALID_ENCODED_DATA",
        "The encoded data was not valid for encoding " + state.encoding,
      );
    return text;
  });
  construct("TextDecoder", decodePrototype, (object, args): void => {
    const label = args[0];
    const name =
      label === undefined ? "utf-8" : stringValueOrThrow(label, hooks, realm);
    const optObj = optionsObject(args[1]);
    let fatal = false;
    let ignoreBOM = false;
    if (optObj !== undefined) {
      fatal = scriptBoolean(property(optObj, "fatal"), global);
      ignoreBOM = scriptBoolean(property(optObj, "ignoreBOM"), global);
    }
    const state = tryCreateTextDecoderState(name, fatal, ignoreBOM);
    if (state === undefined)
      throw codedError(
        "range",
        "ERR_ENCODING_NOT_SUPPORTED",
        'The "' + name + '" encoding is not supported',
      );
    ensureExoticSlots(object).internalTextDecoder = state;
  });
}
