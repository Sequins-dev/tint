import { normalizeUnicode } from "@tint/foundation/unicode/normalization";
import { builtinFunction, builtinProperty } from "./intrinsics.ts";
import { stringValue } from "./coercion.ts";
import {
  createRuntimeError,
  rejectUnsupportedExecution,
  type ErrorRealm,
} from "./errors.ts";
import type { ObjectHooks } from "./operations.ts";

export function installStringNormalizeMethod(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  function convertedString(value: unknown): string {
    const converted = stringValue(value, hooks, realm);
    if (converted.error === "unsupported") rejectUnsupportedExecution(realm);
    if (converted.error === "type") throw createRuntimeError(realm, "type");
    return converted.value;
  }
  builtinProperty(
    realm.stringPrototype,
    "normalize",
    builtinFunction(
      realm.functionPrototype,
      "normalize",
      0,
      (receiver, args): unknown => {
        if (receiver === undefined || receiver === null)
          throw createRuntimeError(realm, "type");
        const value = convertedString(receiver);
        const form = args[0] === undefined ? "NFC" : convertedString(args[0]);
        const normalized = normalizeUnicode(value, form);
        if (normalized === undefined) throw createRuntimeError(realm, "range");
        return normalized;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
}
