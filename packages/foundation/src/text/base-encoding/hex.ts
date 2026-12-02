import { validByteWindow } from "./window.ts";
import type { BaseDecodeResult } from "./model.ts";
import { latin1Text } from "../latin1.ts";

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}
/** Decode into an exclusively owned window, stopping at capacity. Odd lengths
 * fail before mutation; invalid pairs beyond capacity are not inspected. */
export function decodeHexInto(
  source: string,
  target: Uint8Array,
  offset: number,
  maxBytes: number,
): BaseDecodeResult {
  if (!validByteWindow(target, offset, maxBytes))
    return { read: 0, written: 0, error: "bounds" };
  if (source.length % 2 !== 0) return { read: 0, written: 0, error: "syntax" };
  const count = Math.min(source.length / 2, maxBytes);
  for (let index = 0; index < count; index++) {
    const high = hexDigit(source.charCodeAt(index * 2)),
      low = hexDigit(source.charCodeAt(index * 2 + 1));
    if (high < 0 || low < 0)
      return { read: index * 2, written: index, error: "syntax" };
    target[offset + index] = high * 16 + low;
  }
  return { read: count * 2, written: count, error: "none" };
}
/** Lowercase base16 for one byte window; undefined denotes invalid bounds. */
export function encodeHex(
  source: Uint8Array,
  offset: number,
  length: number,
): string | undefined {
  if (!validByteWindow(source, offset, length)) return undefined;
  if (length === 0) return "";
  const out = new Uint8Array(length * 2);
  let di = 0;
  const end = offset + length;
  for (let si = offset; si < end; si++) {
    const byte = source[si];
    if (byte === undefined) return undefined;
    const hi = byte >>> 4,
      lo = byte & 15;
    out[di++] = hi < 10 ? 48 + hi : 87 + hi;
    out[di++] = lo < 10 ? 48 + lo : 87 + lo;
  }
  return latin1Text(out, 0, out.length);
}
