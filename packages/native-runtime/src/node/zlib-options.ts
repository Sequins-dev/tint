import { codedRangeError } from "./errors.ts";

/** Node's checkRangesOrGetDefault: undefined and NaN take the default;
 * other non-finite values and values outside [lower, upper] throw
 * RangeError (ERR_OUT_OF_RANGE) with Node's message. */
export function option(
  value: number | undefined,
  name: string,
  lower: number,
  upper: number,
  fallback: number,
): number {
  if (value === undefined || value !== value) return fallback;
  if (value === Infinity || value === -Infinity)
    throw codedRangeError(
      'The value of "' +
        name +
        '" is out of range. It must be a finite number. Received ' +
        String(value),
      "ERR_OUT_OF_RANGE",
    );
  if (value < lower || value > upper)
    throw codedRangeError(
      'The value of "' +
        name +
        '" is out of range. It must be >= ' +
        String(lower) +
        " and <= " +
        String(upper) +
        ". Received " +
        String(value),
      "ERR_OUT_OF_RANGE",
    );
  return value;
}
/** Node passes options to C++ as int32 (truncating fractions). */
export function int32(value: number): number {
  return value < 0 ? Math.ceil(value) : Math.floor(value);
}
