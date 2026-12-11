import type { ErrorRealm } from "./errors.ts";
import { setPendingErrorMessage } from "../environments/records/index.ts";
import { bigIntToString, viewBigIntValue } from "./bigints.ts";
import { viewSymbolValue, type ScriptPropertyKey } from "./symbols.ts";
import { hasProperty, type ObjectHooks } from "./operations.ts";
import { propertyKeyValue } from "./coercion.ts";
import { viewObjectValue } from "./values.ts";

function describeInOperand(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  const symbol = viewSymbolValue(value);
  if (symbol !== undefined) {
    const description = symbol.description;
    return description === undefined
      ? "Symbol()"
      : "Symbol(" + description + ")";
  }
  const bigint = viewBigIntValue(value);
  if (bigint !== undefined) return bigIntToString(bigint, 10) ?? "BigInt";
  return "[object Object]";
}

/** The in operator validates its right operand before coercing the key.
 * Proxy [[HasProperty]] remains a separate capability. */
export function objectValueHasProperty(
  key: unknown,
  value: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): {
  readonly error: "none" | "type" | "unsupported";
  readonly value: boolean;
} {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (object === undefined) {
    setPendingErrorMessage(
      "Cannot use 'in' operator to search for '" +
        describeInOperand(key) +
        "' in " +
        describeInOperand(value),
    );
    return { error: "type", value: false };
  }
  const converted = propertyKeyValue(key, hooks, realm);
  if (converted.error !== "none")
    return { error: converted.error, value: false };
  return {
    error: "none",
    value: hasProperty<ScriptPropertyKey, unknown>(object, converted.value),
  };
}
