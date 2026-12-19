import {
  asciiEndOfBytes,
  copyLatin1,
  latin1Text,
} from "@tint/foundation/text/latin1";
import { encodeBase64, encodeHex } from "@tint/foundation/text/base-encoding";
import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { utf8ByteLength } from "@tint/foundation/text/utf8";

import type { NodeBufferEncoding } from "./buffer-encoding.ts";
export { bufferEncoding, type NodeBufferEncoding } from "./buffer-encoding.ts";

function buildHexTable(): Int8Array {
  const table = new Int8Array(256);
  table.fill(-1);
  for (let i = 0; i < 10; i++) table[48 + i] = i;
  for (let i = 0; i < 6; i++) {
    table[65 + i] = 10 + i;
    table[97 + i] = 10 + i;
  }
  return table;
}

function buildBase64Table(): Int8Array {
  const table = new Int8Array(256);
  table.fill(-1);
  for (let i = 0; i < 26; i++) {
    table[65 + i] = i;
    table[97 + i] = 26 + i;
  }
  for (let i = 0; i < 10; i++) table[48 + i] = 52 + i;
  table[43] = 62; // '+'
  table[45] = 62; // '-'
  table[47] = 63; // '/'
  table[95] = 63; // '_'
  table[61] = -2; // '=' terminates input
  return table;
}

const hexDecodeTable = buildHexTable();
const base64DecodeTable = buildBase64Table();

/** Single-pass Node hex decoder: takes low byte of each UTF-16 unit, truncates
 * an odd tail, and stops at the first non-hex character. */
function decodeNodeHex(text: string): Uint8Array {
  const len = text.length;
  const pairs = len >>> 1;
  if (pairs === 0) return new Uint8Array(0);
  const bytes = new Uint8Array(pairs);
  const src = new Uint8Array(len);
  if (copyLatin1(text, 0, len, src, 0) === len) {
    let si = 0;
    for (let i = 0; i < pairs; i++) {
      const hi = hexDecodeTable[src[si++] ?? 0] ?? -1;
      const lo = hexDecodeTable[src[si++] ?? 0] ?? -1;
      if ((hi | lo) < 0) return bytes.subarray(0, i);
      bytes[i] = (hi << 4) | lo;
    }
    return bytes;
  }
  for (let i = 0; i < pairs; i++) {
    const hi = hexDecodeTable[text.charCodeAt(i * 2) & 255] ?? -1;
    const lo = hexDecodeTable[text.charCodeAt(i * 2 + 1) & 255] ?? -1;
    if (hi < 0 || lo < 0) return bytes.subarray(0, i);
    bytes[i] = (hi << 4) | lo;
  }
  return bytes;
}

/** Single-pass Node base64/base64url decoder: takes low byte of each UTF-16
 * unit, accepts both alphabets, ignores non-alphabet bytes, and stops at '='. */
function decodeNodeBase64(text: string): Uint8Array {
  const len = text.length;
  const capacity = Math.floor((len * 3) / 4);
  if (capacity === 0) return new Uint8Array(0);
  const bytes = new Uint8Array(capacity);
  const src = new Uint8Array(len);
  let written = 0,
    count = 0,
    acc = 0;
  if (copyLatin1(text, 0, len, src, 0) === len) {
    let i = 0;
    const fastEnd = len - 3;
    while (i < fastEnd) {
      const d0 = base64DecodeTable[src[i] ?? 0] ?? -1;
      const d1 = base64DecodeTable[src[i + 1] ?? 0] ?? -1;
      const d2 = base64DecodeTable[src[i + 2] ?? 0] ?? -1;
      const d3 = base64DecodeTable[src[i + 3] ?? 0] ?? -1;
      if ((d0 | d1 | d2 | d3) < 0) break;
      const triple = (d0 << 18) | (d1 << 12) | (d2 << 6) | d3;
      bytes[written++] = (triple >>> 16) & 255;
      bytes[written++] = (triple >>> 8) & 255;
      bytes[written++] = triple & 255;
      i += 4;
    }
    for (; i < len; i++) {
      const digit = base64DecodeTable[src[i] ?? 0] ?? -1;
      if (digit < 0) {
        if (digit === -2) break;
        continue;
      }
      acc = (acc << 6) | digit;
      count++;
      if (count === 4) {
        bytes[written++] = (acc >>> 16) & 255;
        bytes[written++] = (acc >>> 8) & 255;
        bytes[written++] = acc & 255;
        count = 0;
        acc = 0;
      }
    }
  } else {
    for (let i = 0; i < len; i++) {
      const digit = base64DecodeTable[text.charCodeAt(i) & 255] ?? -1;
      if (digit < 0) {
        if (digit === -2) break;
        continue;
      }
      acc = (acc << 6) | digit;
      count++;
      if (count === 4) {
        bytes[written++] = (acc >>> 16) & 255;
        bytes[written++] = (acc >>> 8) & 255;
        bytes[written++] = acc & 255;
        count = 0;
        acc = 0;
      }
    }
  }
  if (count === 2) {
    bytes[written++] = (acc >>> 4) & 255;
  } else if (count === 3) {
    bytes[written++] = (acc >>> 10) & 255;
    bytes[written++] = (acc >>> 2) & 255;
  }
  return written === capacity ? bytes : bytes.subarray(0, written);
}

export function bufferByteLength(
  text: string,
  encoding: NodeBufferEncoding,
): number {
  switch (encoding) {
    case "utf8":
      return utf8ByteLength(text, 0, text.length);
    case "latin1":
    case "ascii":
      return text.length;
    case "utf16le":
      return text.length * 2;
    case "hex":
      return text.length >>> 1;
    case "base64":
    case "base64url": {
      let length = text.length;
      if (length > 0 && text.charCodeAt(length - 1) === 61) length--;
      if (length > 0 && text.charCodeAt(length - 1) === 61) length--;
      return Math.floor((length * 3) / 4);
    }
  }
}

export function bufferBytes(
  text: string,
  encoding: NodeBufferEncoding,
): Uint8Array {
  if (encoding === "utf8") return encodeUTF8(text);
  if (encoding === "hex") return decodeNodeHex(text);
  if (encoding === "base64" || encoding === "base64url")
    return decodeNodeBase64(text);
  const width = encoding === "utf16le" ? 2 : 1;
  const bytes = new Uint8Array(text.length * width);
  if (width === 1 && copyLatin1(text, 0, text.length, bytes, 0) === text.length)
    return bytes;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    bytes[index * width] = code & 255;
    if (width === 2) bytes[index * width + 1] = code >>> 8;
  }
  return bytes;
}

function decodeUtf16LeTwoByte(bytes: Uint8Array, count: number): string {
  const full = count & ~7;
  let out = "";
  for (let i = 0; i < full; i += 8) {
    const o = i * 2;
    const chunk = String.fromCharCode(
      (bytes[o] ?? 0) | ((bytes[o + 1] ?? 0) << 8),
      (bytes[o + 2] ?? 0) | ((bytes[o + 3] ?? 0) << 8),
      (bytes[o + 4] ?? 0) | ((bytes[o + 5] ?? 0) << 8),
      (bytes[o + 6] ?? 0) | ((bytes[o + 7] ?? 0) << 8),
      (bytes[o + 8] ?? 0) | ((bytes[o + 9] ?? 0) << 8),
      (bytes[o + 10] ?? 0) | ((bytes[o + 11] ?? 0) << 8),
      (bytes[o + 12] ?? 0) | ((bytes[o + 13] ?? 0) << 8),
      (bytes[o + 14] ?? 0) | ((bytes[o + 15] ?? 0) << 8),
    );
    out += chunk;
  }
  if (full < count) {
    let tail = "";
    for (let i = full; i < count; i++) {
      const o = i * 2;
      const ch = String.fromCharCode(
        (bytes[o] ?? 0) | ((bytes[o + 1] ?? 0) << 8),
      );
      tail += ch;
    }
    out += tail;
  }
  return out;
}

export function bufferText(
  bytes: Uint8Array,
  encoding: NodeBufferEncoding,
): string {
  switch (encoding) {
    case "utf8":
      return decodeUTF8(createUTF8Decoder(false, true), bytes) ?? "";
    case "latin1":
      return latin1Text(bytes, 0, bytes.length);
    case "ascii": {
      if (asciiEndOfBytes(bytes, 0, bytes.length) === bytes.length)
        return latin1Text(bytes, 0, bytes.length);
      const masked = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) masked[i] = (bytes[i] ?? 0) & 127;
      return latin1Text(masked, 0, masked.length);
    }
    case "hex":
      return encodeHex(bytes, 0, bytes.length) ?? "";
    case "base64":
    case "base64url":
      return (
        encodeBase64(
          bytes,
          0,
          bytes.length,
          encoding,
          encoding === "base64url",
        ) ?? ""
      );
    case "utf16le": {
      const count = bytes.length >>> 1;
      if (count === 0) return "";
      let latin1 = true;
      for (let i = 0; i < count; i++) {
        if ((bytes[i * 2 + 1] ?? 0) !== 0) {
          latin1 = false;
          break;
        }
      }
      if (latin1) {
        const lowBytes = new Uint8Array(count);
        for (let i = 0; i < count; i++) lowBytes[i] = bytes[i * 2] ?? 0;
        return latin1Text(lowBytes, 0, count);
      }
      return decodeUtf16LeTwoByte(bytes, count);
    }
  }
}
