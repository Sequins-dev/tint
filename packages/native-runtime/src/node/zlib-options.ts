import { codedRangeError } from "./errors.ts";
import { codedTypeError } from "./type-error.ts";

function receivedValue(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "string") return "type string ('" + value + "')";
  if (typeof value === "object") return "an instance of Object";
  return "type " + typeof value + " (" + String(value) + ")";
}

/** Node's checkRangesOrGetDefault: undefined and NaN take the default;
 * non-numbers throw TypeError (ERR_INVALID_ARG_TYPE); other non-finite
 * values and values outside [lower, upper] throw RangeError
 * (ERR_OUT_OF_RANGE) with Node's message. */
export function option(
  value: unknown,
  name: string,
  lower: number,
  upper: number,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number")
    throw codedTypeError(
      'The "' +
        name +
        '" property must be of type number. Received ' +
        receivedValue(value),
      "ERR_INVALID_ARG_TYPE",
    );
  if (value !== value) return fallback;
  if (value === Infinity || value === -Infinity)
    throw codedRangeError(
      'The value of "' +
        name +
        '" is out of range. It must be a finite number. Received ' +
        String(value),
      "ERR_OUT_OF_RANGE",
    );
  if (value < lower || value > upper) {
    const range =
      upper === Infinity
        ? ">= " + String(lower)
        : ">= " + String(lower) + " and <= " + String(upper);
    throw codedRangeError(
      'The value of "' +
        name +
        '" is out of range. It must be ' +
        range +
        ". Received " +
        String(value),
      "ERR_OUT_OF_RANGE",
    );
  }
  return value;
}
/** Node passes options to C++ as int32 (truncating fractions). */
export function int32(value: number): number {
  return value < 0 ? Math.ceil(value) : Math.floor(value);
}
