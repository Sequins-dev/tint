import { utf8ByteLength, writeUTF8 } from "@tint/foundation/text/utf8";
import type { ImportDeclaration, Statement } from "@tint/typescript/syntax";

const hexUpper = "0123456789ABCDEF";
const hexLower = "0123456789abcdef";

function hex4Lower(code: number): string {
  return (
    hexLower.charAt((code >>> 12) & 0xf) +
    hexLower.charAt((code >>> 8) & 0xf) +
    hexLower.charAt((code >>> 4) & 0xf) +
    hexLower.charAt(code & 0xf)
  );
}

/** Portable equivalent of `JSON.stringify(value)` for strings. */
export function quoteString(value: string): string {
  let out = '"';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 34) out += '\\"';
    else if (code === 92) out += "\\\\";
    else if (code === 8) out += "\\b";
    else if (code === 12) out += "\\f";
    else if (code === 10) out += "\\n";
    else if (code === 13) out += "\\r";
    else if (code === 9) out += "\\t";
    else if (code < 32) out += "\\u" + hex4Lower(code);
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value.slice(index, index + 2);
        index++;
      } else {
        out += "\\u" + hex4Lower(code);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\\u" + hex4Lower(code);
    } else {
      out += value.charAt(index);
    }
  }
  return out + '"';
}

/** Portable equivalent of `JSON.stringify(values)` for string arrays. */
export function quoteStringArray(values: readonly string[]): string {
  const parts: string[] = [];
  for (const value of values) {
    if (value !== undefined) parts.push(quoteString(value));
  }
  return "[" + parts.join(",") + "]";
}

function isUnescapedFileURIByte(byte: number): boolean {
  if (
    (byte >= 65 && byte <= 90) ||
    (byte >= 97 && byte <= 122) ||
    (byte >= 48 && byte <= 57)
  )
    return true;
  switch (byte) {
    case 45: // -
    case 95: // _
    case 46: // .
    case 33: // !
    case 126: // ~
    case 42: // *
    case 39: // '
    case 40: // (
    case 41: // )
    case 59: // ;
    case 47: // /
    case 58: // :
    case 64: // @
    case 38: // &
    case 61: // =
    case 43: // +
    case 36: // $
    case 44: // ,
      return true;
    default:
      return false;
  }
}

/** Portable equivalent of `encodeURI(id).replaceAll("#", "%23").replaceAll("?", "%3F")`. */
export function encodeFilePathURI(id: string): string {
  const bytes = new Uint8Array(utf8ByteLength(id, 0, id.length));
  writeUTF8(id, 0, id.length, bytes, 0);
  let out = "";
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index];
    if (byte === undefined) continue;
    if (isUnescapedFileURIByte(byte)) out += String.fromCharCode(byte);
    else
      out +=
        "%" + hexUpper.charAt((byte >>> 4) & 0xf) + hexUpper.charAt(byte & 0xf);
  }
  return out;
}

export interface StringMapEntry {
  readonly key: string;
  readonly value: string;
}

export interface StringListMapEntry {
  readonly key: string;
  readonly value: readonly string[];
}

export function stringMap(
  entries: readonly StringMapEntry[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry !== undefined) map.set(entry.key, entry.value);
  }
  return map;
}

export function copyStringMap(
  source: ReadonlyMap<string, string>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const [key, value] of source) map.set(key, value);
  return map;
}

export function stringSet(values: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const value of values) {
    if (value !== undefined) set.add(value);
  }
  return set;
}

export function stringListMap(
  entries: readonly StringListMapEntry[],
): Map<string, readonly string[]> {
  const map = new Map<string, readonly string[]>();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry !== undefined) map.set(entry.key, entry.value);
  }
  return map;
}

export function concatStatements(
  first: readonly Statement[],
  second: readonly Statement[],
): Statement[] {
  const result: Statement[] = [];
  for (const st of first) if (st !== undefined) result.push(st);
  for (const st of second) if (st !== undefined) result.push(st);
  return result;
}

export function concatImports(
  first: readonly ImportDeclaration[],
  second: readonly ImportDeclaration[],
): ImportDeclaration[] {
  const result: ImportDeclaration[] = [];
  for (const imp of first) if (imp !== undefined) result.push(imp);
  for (const imp of second) if (imp !== undefined) result.push(imp);
  return result;
}
