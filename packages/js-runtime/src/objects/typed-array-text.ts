import { joinIndexedProperties } from "./join-indexed-properties.ts";
import {
  readTypedArrayElement,
  requireTypedArray,
  typedArrayWindow,
} from "./typed-array-data.ts";
import { viewObjectValue } from "./values.ts";
import { stringValue } from "./coercion.ts";
import { getOwnProperty, type ObjectHooks } from "./operations.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import { builtinFunction, builtinProperty } from "./intrinsics.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
const uint8ByteStrings: string[] = [];
for (let i = 0; i < 256; i++) uint8ByteStrings.push(String(i));

export function installTypedArrayText(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  function text(value: unknown): string {
    const converted = stringValue(value, hooks, realm);
    if (converted.error === "unsupported")
      return rejectUnsupportedExecution(realm);
    if (converted.error !== "none") throw createRuntimeError(realm, "type");
    return converted.value;
  }
  builtinProperty(
    realm.typedArrayPrototype,
    "join",
    builtinFunction(
      realm.functionPrototype,
      "join",
      1,
      (receiver, args): unknown => {
        const data = requireTypedArray(receiver, realm),
          window = typedArrayWindow(data);
        if (window === undefined) throw createRuntimeError(realm, "type");
        const length = window.length,
          separator = args[0] === undefined ? "," : text(args[0]);
        if (length === 0) return "";
        const postWindow = typedArrayWindow(data, "read", "unordered");
        const activeLen =
          postWindow === undefined ? 0 : Math.min(length, postWindow.length);
        const rawBytes =
          postWindow !== undefined &&
          (data.kind === "Uint8" || data.kind === "Uint8Clamped")
            ? postWindow.bytes
            : undefined;
        const chunks: string[] = [];
        const chunkParts: string[] = [];
        const chunkSize = 2048;
        for (let index = 0; index < length; index++) {
          if (index > 0 && separator.length > 0) chunkParts.push(separator);
          if (index < activeLen && postWindow !== undefined) {
            if (rawBytes !== undefined) {
              const byte = rawBytes[data.byteOffset + index];
              if (byte !== undefined) {
                const s = uint8ByteStrings[byte];
                if (s !== undefined) chunkParts.push(s);
              }
            } else {
              const element = readTypedArrayElement(data, index, postWindow);
              if (element !== undefined && element !== null) {
                chunkParts.push(text(element));
              }
            }
          }
          if (chunkParts.length >= chunkSize) {
            chunks.push(chunkParts.join(""));
            chunkParts.length = 0;
          }
        }
        if (chunkParts.length > 0) chunks.push(chunkParts.join(""));
        return chunks.join("");
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  builtinProperty(
    realm.typedArrayPrototype,
    "toLocaleString",
    builtinFunction(
      realm.functionPrototype,
      "toLocaleString",
      0,
      (receiver, args): unknown => {
        const data = requireTypedArray(receiver, realm),
          window = typedArrayWindow(data);
        if (window === undefined) throw createRuntimeError(realm, "type");
        const object = viewObjectValue(receiver, realm.objectPrototype);
        if (object === undefined) throw "TYPED_ARRAY_LOCALE_INVARIANT";
        return joinIndexedProperties(
          object,
          window.length,
          ",",
          "toLocaleString",
          [args[0], args[1]],
          realm,
          hooks,
        );
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  const toString = getOwnProperty<ScriptPropertyKey, unknown>(
    realm.arrayPrototype,
    "toString",
  );
  if (toString === undefined) throw "TYPED_ARRAY_REQUIRES_ARRAY_INTRINSICS";
  builtinProperty(
    realm.typedArrayPrototype,
    "toString",
    toString.value,
    true,
    true,
    hooks,
  );
}
