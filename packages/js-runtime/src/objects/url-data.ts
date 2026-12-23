import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { latin1Text } from "@tint/foundation/text/latin1";
import { mapURLDomain, validURLLabel } from "./url-idna.ts";

let urlScratchBuf: Uint8Array | undefined = undefined;
function getURLScratchBuf(minCap: number): Uint8Array {
  const existing = urlScratchBuf;
  if (existing !== undefined && existing.length >= minCap) return existing;
  let cap = existing !== undefined ? existing.length : 4096;
  while (cap < minCap) cap *= 2;
  const created = new Uint8Array(cap);
  urlScratchBuf = created;
  return created;
}

const urlHexAscii = [
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 65, 66, 67, 68, 69, 70,
];

export interface URLData {
  scheme: string;
  username: string;
  password: string;
  hostname: string | undefined;
  port: string;
  path: string;
  opaque: boolean;
  query: string | undefined;
  fragment: string | undefined;
  cachedHref: string | undefined;
}

export function specialPort(scheme: string): string | undefined {
  if (scheme === "http" || scheme === "ws") return "80";
  if (scheme === "https" || scheme === "wss") return "443";
  if (scheme === "ftp") return "21";
  if (scheme === "file") return "";
  return undefined;
}

function alpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}
function digit(code: number): boolean {
  return code >= 48 && code <= 57;
}
function hex(code: number): number {
  if (digit(code)) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function buildHexBytes(): string[] {
  const alphabet = "0123456789ABCDEF";
  const table: string[] = [];
  for (let byte = 0; byte < 256; byte++)
    table.push("%" + alphabet.charAt(byte >> 4) + alphabet.charAt(byte & 15));
  return table;
}
let cachedHexBytes: readonly string[] | undefined = undefined;
function getHexBytes(): readonly string[] {
  if (cachedHexBytes === undefined) cachedHexBytes = buildHexBytes();
  return cachedHexBytes;
}

// Encode table entries for ASCII code points 0..127:
// 0 = passthrough, 1 = percent-encode, 2 = encode as '+' (form space).
function buildEncodeTable(set: string): Uint8Array {
  const table = new Uint8Array(128);
  if (set === "form") {
    for (let code = 0; code < 128; code++) {
      if (code === 32) table[code] = 2;
      else if (
        alpha(code) ||
        digit(code) ||
        code === 42 ||
        code === 45 ||
        code === 46 ||
        code === 95
      )
        table[code] = 0;
      else table[code] = 1;
    }
    return table;
  }
  for (let code = 0; code < 32; code++) table[code] = 1;
  table[127] = 1;
  for (let i = 0; i < set.length; i++) {
    const code = set.charCodeAt(i);
    if (code < 128) table[code] = 1;
  }
  return table;
}

export const userInfoEncodeSet = ' "#<>?`{}/:;=@[\\]^|';
const pathEncodeSet = ' "#<>?`{}^';
const fragmentEncodeSet = ' "<>`';
const queryEncodeSet = ' "#<>';
const specialQueryEncodeSet = " \"#<>'";

let cachedFormEncodeTable: Uint8Array | undefined = undefined;
let cachedC0EncodeTable: Uint8Array | undefined = undefined;
let cachedUserInfoEncodeTable: Uint8Array | undefined = undefined;
let cachedPathEncodeTable: Uint8Array | undefined = undefined;
let cachedFragmentEncodeTable: Uint8Array | undefined = undefined;
let cachedQueryEncodeTable: Uint8Array | undefined = undefined;
let cachedSpecialQueryEncodeTable: Uint8Array | undefined = undefined;

function getFormEncodeTable(): Uint8Array {
  if (cachedFormEncodeTable === undefined)
    cachedFormEncodeTable = buildEncodeTable("form");
  return cachedFormEncodeTable;
}
function getC0EncodeTable(): Uint8Array {
  if (cachedC0EncodeTable === undefined)
    cachedC0EncodeTable = buildEncodeTable("");
  return cachedC0EncodeTable;
}
function getUserInfoEncodeTable(): Uint8Array {
  if (cachedUserInfoEncodeTable === undefined)
    cachedUserInfoEncodeTable = buildEncodeTable(userInfoEncodeSet);
  return cachedUserInfoEncodeTable;
}
function getPathEncodeTable(): Uint8Array {
  if (cachedPathEncodeTable === undefined)
    cachedPathEncodeTable = buildEncodeTable(pathEncodeSet);
  return cachedPathEncodeTable;
}
function getFragmentEncodeTable(): Uint8Array {
  if (cachedFragmentEncodeTable === undefined)
    cachedFragmentEncodeTable = buildEncodeTable(fragmentEncodeSet);
  return cachedFragmentEncodeTable;
}
function getQueryEncodeTable(): Uint8Array {
  if (cachedQueryEncodeTable === undefined)
    cachedQueryEncodeTable = buildEncodeTable(queryEncodeSet);
  return cachedQueryEncodeTable;
}
function getSpecialQueryEncodeTable(): Uint8Array {
  if (cachedSpecialQueryEncodeTable === undefined)
    cachedSpecialQueryEncodeTable = buildEncodeTable(specialQueryEncodeSet);
  return cachedSpecialQueryEncodeTable;
}

function encodeTableFor(set: string): Uint8Array {
  if (set === "form") return getFormEncodeTable();
  if (set === "") return getC0EncodeTable();
  if (set === pathEncodeSet) return getPathEncodeTable();
  if (set === specialQueryEncodeSet) return getSpecialQueryEncodeTable();
  if (set === queryEncodeSet) return getQueryEncodeTable();
  if (set === fragmentEncodeSet) return getFragmentEncodeTable();
  if (set === userInfoEncodeSet) return getUserInfoEncodeTable();
  return buildEncodeTable(set);
}

function encodeWithTable(text: string, table: Uint8Array): string {
  const len = text.length;
  let first = -1;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code >= 128 || table[code] !== 0) {
      first = i;
      break;
    }
  }
  if (first < 0) return text;
  const hexBytes = getHexBytes();
  const chunks: string[] = [];
  if (first > 0) chunks.push(text.slice(0, first));
  let runStart = -1;
  for (let i = first; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code < 128) {
      const action = table[code];
      if (action === 0) {
        if (runStart < 0) runStart = i;
        continue;
      }
      if (runStart >= 0) {
        chunks.push(text.slice(runStart, i));
        runStart = -1;
      }
      chunks.push(action === 2 ? "+" : (hexBytes[code] ?? ""));
    } else {
      if (runStart >= 0) {
        chunks.push(text.slice(runStart, i));
        runStart = -1;
      }
      if (code < 0x800) {
        chunks.push(
          (hexBytes[0xc0 | (code >> 6)] ?? "") +
            (hexBytes[0x80 | (code & 0x3f)] ?? ""),
        );
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < len ? text.charCodeAt(i + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          i++;
          const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          chunks.push(
            (hexBytes[0xf0 | (cp >> 18)] ?? "") +
              (hexBytes[0x80 | ((cp >> 12) & 0x3f)] ?? "") +
              (hexBytes[0x80 | ((cp >> 6) & 0x3f)] ?? "") +
              (hexBytes[0x80 | (cp & 0x3f)] ?? ""),
          );
        } else {
          chunks.push("%EF%BF%BD");
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        chunks.push("%EF%BF%BD");
      } else {
        chunks.push(
          (hexBytes[0xe0 | (code >> 12)] ?? "") +
            (hexBytes[0x80 | ((code >> 6) & 0x3f)] ?? "") +
            (hexBytes[0x80 | (code & 0x3f)] ?? ""),
        );
      }
    }
  }
  if (runStart >= 0) chunks.push(text.slice(runStart, len));
  return chunks.join("");
}

export function urlEncode(text: string, set: string): string {
  return encodeWithTable(text, encodeTableFor(set));
}

export function percentDecode(text: string, plus: boolean): string {
  const len = text.length;
  let hasPercent = false;
  let hasPlus = false;
  let hasSurrogate = false;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code === 37) {
      hasPercent = true;
      break;
    }
    if (plus && code === 43) hasPlus = true;
    else if (code >= 0xd800 && code <= 0xdfff) hasSurrogate = true;
  }
  if (!hasPercent && !hasSurrogate) {
    if (!hasPlus) return text;
    const chunks: string[] = [];
    let start = 0;
    for (let i = 0; i < len; i++) {
      if (text.charCodeAt(i) === 43) {
        if (i > start) chunks.push(text.slice(start, i));
        chunks.push(" ");
        start = i + 1;
      }
    }
    if (start < len) chunks.push(text.slice(start, len));
    return chunks.join("");
  }
  if (!hasSurrogate) {
    const buf = getURLScratchBuf(len);
    let ascii = true;
    let outCount = 0;
    for (let i = 0; i < len; i++) {
      const code = text.charCodeAt(i);
      if (code >= 128) {
        ascii = false;
        break;
      }
      if (code === 37 && i + 2 < len) {
        const a = hex(text.charCodeAt(i + 1)),
          b = hex(text.charCodeAt(i + 2));
        if (a >= 0 && b >= 0) {
          const decoded = (a << 4) | b;
          if (decoded >= 128) {
            ascii = false;
            break;
          }
          buf[outCount++] = decoded;
          i += 2;
          continue;
        }
      }
      buf[outCount++] = code === 43 && plus ? 32 : code;
    }
    if (ascii) return latin1Text(buf, 0, outCount);
  }
  const bytes = encodeUTF8(text);
  const output = new Uint8Array(bytes.length);
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    const value = bytes[i];
    if (value === undefined) break;
    if (value === 37 && i + 2 < bytes.length) {
      const a = hex(bytes[i + 1] ?? 0),
        b = hex(bytes[i + 2] ?? 0);
      if (a >= 0 && b >= 0) {
        output[count++] = a * 16 + b;
        i += 2;
        continue;
      }
    }
    output[count++] = value === 43 && plus ? 32 : value;
  }
  return (
    decodeUTF8(createUTF8Decoder(false, true), output.subarray(0, count)) ?? ""
  );
}

function ipv4Number(part: string): number {
  let base = 10,
    start = 0;
  if (part.length >= 2 && part.charAt(0) === "0") {
    if (part.charAt(1).toLowerCase() === "x") {
      base = 16;
      start = 2;
    } else {
      base = 8;
      start = 1;
    }
  }
  if (part.length === 0) return -1;
  let value = 0;
  for (let i = start; i < part.length; i++) {
    const digitValue = hex(part.charCodeAt(i));
    if (digitValue < 0 || digitValue >= base) return -1;
    value = value * base + digitValue;
  }
  return value;
}
function ipv4(host: string): string | undefined {
  let end = host.length;
  if (end === 0) return host;
  if (end > 1 && host.charCodeAt(end - 1) === 46) end--;
  const lastDot = host.lastIndexOf(".", end - 1);
  const lastStart = lastDot + 1;
  if (lastStart === end || !digit(host.charCodeAt(lastStart))) return host;
  const parts = host.split(".");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  const last = parts[parts.length - 1] ?? "";
  let decimal = last.length !== 0;
  for (let i = 0; i < last.length; i++)
    if (!digit(last.charCodeAt(i))) decimal = false;
  if (!decimal && ipv4Number(last) < 0) return host;
  if (parts.length > 4) return undefined;
  let result = 0;
  for (let i = 0; i < parts.length; i++) {
    const value = ipv4Number(parts[i] ?? "");
    const place = i === 0 ? 16777216 : i === 1 ? 65536 : i === 2 ? 256 : 1;
    if (value < 0) return undefined;
    if (i === parts.length - 1) {
      if (value >= 256 * place) return undefined;
      result += value;
    } else {
      if (value > 255) return undefined;
      result += value * place;
    }
  }
  return (
    String(result >>> 24) +
    "." +
    String((result >>> 16) & 255) +
    "." +
    String((result >>> 8) & 255) +
    "." +
    String(result & 255)
  );
}

function ipv6Pieces(text: string, withIPv4: boolean): number[] | undefined {
  const values: number[] = [];
  if (text === "") return values;
  const fields = text.split(":");
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index] ?? "";
    if (withIPv4 && index === fields.length - 1 && field.includes(".")) {
      const bytes = field.split(".");
      if (bytes.length !== 4) return undefined;
      let address = 0;
      for (const byte of bytes) {
        if (
          byte === undefined ||
          byte.length === 0 ||
          byte.length > 3 ||
          (byte.length > 1 && byte.charAt(0) === "0")
        )
          return undefined;
        for (let i = 0; i < byte.length; i++)
          if (!digit(byte.charCodeAt(i))) return undefined;
        const n = Number(byte);
        if (n > 255) return undefined;
        address = address * 256 + n;
      }
      values.push(address >>> 16, address & 65535);
    } else {
      if (field.length === 0 || field.length > 4) return undefined;
      let value = 0;
      for (let i = 0; i < field.length; i++) {
        const n = hex(field.charCodeAt(i));
        if (n < 0) return undefined;
        value = value * 16 + n;
      }
      values.push(value);
    }
  }
  return values;
}
function ipv6(text: string): string | undefined {
  const split = text.indexOf("::");
  const head = ipv6Pieces(split < 0 ? text : text.slice(0, split), split < 0);
  if (head === undefined) return undefined;
  if (split < 0 && head.length !== 8) return undefined;
  if (split >= 0) {
    const tail = ipv6Pieces(text.slice(split + 2), true);
    if (tail === undefined || head.length + tail.length >= 8) return undefined;
    while (head.length + tail.length < 8) head.push(0);
    for (const piece of tail) if (piece !== undefined) head.push(piece);
  }
  let longest = 1,
    best = -1,
    start = 0,
    size = 0;
  for (let i = 0; i < 8; i++) {
    if (head[i] === 0) {
      if (size === 0) start = i;
      if (++size > longest) {
        longest = size;
        best = start;
      }
    } else size = 0;
  }
  const chunks: string[] = [];
  for (const word of head) {
    let value = word ?? 0;
    let digits = "";
    do {
      digits = "0123456789abcdef".charAt(value & 15) + digits;
      value >>>= 4;
    } while (value !== 0);
    chunks.push(digits);
  }
  return (
    "[" +
    (best < 0
      ? chunks.join(":")
      : chunks.slice(0, best).join(":") +
        "::" +
        chunks.slice(best + longest).join(":")) +
    "]"
  );
}

/** RFC 3492 Bootstring encoding for a normalized non-ASCII label. */
function punycode(label: string): string {
  const codes: number[] = [];
  let result = "";
  for (let i = 0; i < label.length;) {
    const code = label.codePointAt(i) ?? 0;
    i += code > 65535 ? 2 : 1;
    codes.push(code);
    if (code < 128) result += String.fromCharCode(code);
  }
  let handled = result.length;
  const basic = handled;
  if (basic !== 0) result += "-";
  let next = 128,
    delta = 0,
    bias = 72;
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  while (handled < codes.length) {
    let minimum = 1114112;
    for (const code of codes)
      if (code !== undefined && code >= next && code < minimum) minimum = code;
    delta += (minimum - next) * (handled + 1);
    next = minimum;
    for (const code of codes) {
      if (code === undefined) continue;
      if (code < next) delta++;
      if (code !== next) continue;
      let q = delta;
      for (let k = 36; ; k += 36) {
        const t = Math.max(1, Math.min(26, k - bias));
        if (q < t) break;
        result += letters.charAt(t + ((q - t) % (36 - t)));
        q = Math.floor((q - t) / (36 - t));
      }
      result += letters.charAt(q);
      q = handled === basic ? Math.floor(delta / 700) : Math.floor(delta / 2);
      q += Math.floor(q / (handled + 1));
      let adjustment = 0;
      while (q > 455) {
        q = Math.floor(q / 35);
        adjustment += 36;
      }
      bias = adjustment + Math.floor((36 * q) / (q + 38));
      delta = 0;
      handled++;
    }
    delta++;
    next++;
  }
  return "xn--" + result;
}

/** Strict RFC 3492 Bootstring decoding for validating an `xn--` label body. */
function decodePunycode(text: string): string | undefined {
  if (text.length === 0) return undefined;
  const chars: number[] = [];
  const delimiter = text.lastIndexOf("-");
  for (let i = 0; i < delimiter; i++) {
    const code = text.charCodeAt(i);
    if (code >= 128) return undefined;
    chars.push(code);
  }
  let bias = 72,
    n = 128,
    index = 0;
  let offset = delimiter + 1;
  let decodedNonBasic = 0;
  while (offset < text.length) {
    const previous = index;
    let weight = 1;
    for (let k = 36; ; k += 36) {
      if (offset >= text.length) return undefined;
      const code = text.charCodeAt(offset++);
      const value =
        code >= 97 && code <= 122
          ? code - 97
          : code >= 48 && code <= 57
            ? code - 22
            : 36;
      if (value >= 36) return undefined;
      index += value * weight;
      const t = Math.max(1, Math.min(26, k - bias));
      if (value < t) break;
      weight *= 36 - t;
      if (!Number.isSafeInteger(weight) || !Number.isSafeInteger(index))
        return undefined;
    }
    const length = chars.length + 1;
    let delta = Math.floor(
      (index - previous) / (previous === 0 && n === 128 ? 700 : 2),
    );
    delta += Math.floor(delta / length);
    let k = 0;
    while (delta > 455) {
      delta = Math.floor(delta / 35);
      k += 36;
    }
    bias = k + Math.floor((36 * delta) / (delta + 38));
    n += Math.floor(index / length);
    if (n > 1114111 || (n >= 55296 && n <= 57343)) return undefined;
    index %= length;
    chars.splice(index++, 0, n);
    decodedNonBasic++;
  }
  if (decodedNonBasic === 0) return undefined;
  let result = "";
  for (const value of chars)
    if (value !== undefined) result += String.fromCodePoint(value);
  return result;
}

const commonForbiddenHost = " #/:<>?@[\\]^|";
function buildForbiddenHostTable(): Uint8Array {
  const table = new Uint8Array(128);
  for (let code = 0; code <= 32; code++) table[code] = 1;
  table[127] = 1;
  table[37] = 1; // '%'
  for (let i = 0; i < commonForbiddenHost.length; i++)
    table[commonForbiddenHost.charCodeAt(i)] = 1;
  return table;
}
let cachedForbiddenDomainTable: Uint8Array | undefined = undefined;
function getForbiddenDomainTable(): Uint8Array {
  if (cachedForbiddenDomainTable === undefined)
    cachedForbiddenDomainTable = buildForbiddenHostTable();
  return cachedForbiddenDomainTable;
}

function domain(host: string): string | undefined {
  const forbiddenDomainTable = getForbiddenDomainTable();
  const decoded = percentDecode(host, false);
  let hasNonASCII = false;
  let hasUpper = false;
  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code >= 128) {
      hasNonASCII = true;
      break;
    }
    if (forbiddenDomainTable[code] !== 0) return undefined;
    if (code >= 65 && code <= 90) hasUpper = true;
  }
  if (!hasNonASCII) return ipv4(hasUpper ? decoded.toLowerCase() : decoded);
  const text = mapURLDomain(decoded);
  if (text === undefined) return undefined;
  const output: string[] = [];
  for (const label of text.split(".")) {
    if (label === undefined) continue;
    let nonASCII = false;
    for (let i = 0; i < label.length; i++) {
      const code = label.charCodeAt(i);
      if (code < 128) {
        if (forbiddenDomainTable[code] !== 0) return undefined;
      } else nonASCII = true;
    }
    if (label.startsWith("xn--")) {
      if (nonASCII) return undefined;
      const unicode = decodePunycode(label.slice(4));
      if (
        unicode === undefined ||
        mapURLDomain(unicode) !== unicode ||
        !validURLLabel(unicode) ||
        punycode(unicode) !== label
      )
        return undefined;
      output.push(label);
    } else if (nonASCII) {
      if (!validURLLabel(label)) return undefined;
      output.push(punycode(label));
    } else {
      output.push(label);
    }
  }
  return ipv4(output.join("."));
}

function encodeQuery(value: string, special: boolean): string {
  return encodeWithTable(
    value,
    special ? getSpecialQueryEncodeTable() : getQueryEncodeTable(),
  );
}

function drive(path: string): boolean {
  return (
    path.length === 2 &&
    alpha(path.charCodeAt(0)) &&
    (path.charAt(1) === ":" || path.charAt(1) === "|")
  );
}
function schemeEnd(value: string): number {
  if (!alpha(value.charCodeAt(0))) return -1;
  for (let i = 1; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 58) return i;
    if (
      !alpha(code) &&
      !digit(code) &&
      code !== 43 &&
      code !== 45 &&
      code !== 46
    )
      break;
  }
  return -1;
}

function newData(scheme: string): URLData {
  return {
    scheme,
    username: "",
    password: "",
    hostname: undefined,
    port: "",
    path: "",
    opaque: false,
    query: undefined,
    fragment: undefined,
    cachedHref: undefined,
  };
}
function copyURL(base: URLData): URLData {
  return {
    scheme: base.scheme,
    username: base.username,
    password: base.password,
    hostname: base.hostname,
    port: base.port,
    path: base.path,
    opaque: base.opaque,
    query: base.query,
    fragment: undefined,
    cachedHref: undefined,
  };
}

export function updateHost(
  data: URLData,
  input: string,
  hostnameOnly: boolean,
  setter: boolean = false,
): boolean {
  data.cachedHref = undefined;
  const special = specialPort(data.scheme) !== undefined;
  let host = input,
    port = "";
  let portPresent = false;
  if (host.startsWith("[")) {
    const close = host.indexOf("]");
    if (close < 0) return false;
    if (close + 1 < host.length) {
      if (hostnameOnly || host.charAt(close + 1) !== ":") return false;
      portPresent = true;
      port = host.slice(close + 2);
      host = host.slice(0, close + 1);
    }
  } else {
    const colon = host.indexOf(":");
    if (colon >= 0) {
      if (hostnameOnly) return false;
      portPresent = true;
      port = host.slice(colon + 1);
      host = host.slice(0, colon);
    }
  }
  if (data.scheme === "file" && portPresent) return false;
  if (
    host === "" &&
    ((special && data.scheme !== "file") ||
      data.username !== "" ||
      data.password !== "" ||
      data.port !== "" ||
      portPresent)
  )
    return false;
  let normalized: string | undefined;
  if (host.startsWith("[")) normalized = ipv6(host.slice(1, -1));
  else if (special) normalized = domain(host);
  else {
    for (let i = 0; i < host.length; i++) {
      const c = host.charAt(i);
      if (
        commonForbiddenHost.includes(c) ||
        c === "\0" ||
        c === "\t" ||
        c === "\r" ||
        c === "\n"
      )
        return false;
    }
    normalized = urlEncode(host, "");
  }
  if (normalized === undefined) return false;
  if (special && host !== "" && normalized === "") return false;
  if (portPresent && port !== "") {
    if (setter) setPort(data, port);
    else if (!updatePort(data, port)) return false;
  }
  data.hostname =
    data.scheme === "file" && normalized === "localhost" ? "" : normalized;
  return true;
}

function updatePort(data: URLData, value: string): boolean {
  data.cachedHref = undefined;
  if (value === "") {
    data.port = "";
    return true;
  }
  let end = 0;
  while (end < value.length && digit(value.charCodeAt(end))) end++;
  if (end !== value.length) return false;
  const n = Number(value);
  if (n > 65535) return false;
  const text = String(n);
  data.port = specialPort(data.scheme) === text ? "" : text;
  return true;
}

export function setPort(data: URLData, value: string): void {
  let end = 0;
  while (end < value.length && digit(value.charCodeAt(end))) end++;
  if (end !== 0 || value === "") updatePort(data, value.slice(0, end));
}

function authority(data: URLData, text: string): boolean {
  const at = text.lastIndexOf("@");
  if (at < 0) return updateHost(data, text, false);
  if (data.scheme === "file") return false;
  const userInfo = text.slice(0, at);
  const colon = userInfo.indexOf(":");
  data.username = encodeWithTable(
    colon < 0 ? userInfo : userInfo.slice(0, colon),
    getUserInfoEncodeTable(),
  );
  if (colon >= 0)
    data.password = encodeWithTable(
      userInfo.slice(colon + 1),
      getUserInfoEncodeTable(),
    );
  const host = text.slice(at + 1);
  return host !== "" && updateHost(data, host, false);
}

function isPercentDot(text: string, offset: number): boolean {
  return (
    text.charCodeAt(offset) === 37 &&
    text.charCodeAt(offset + 1) === 50 &&
    (text.charCodeAt(offset + 2) | 32) === 101
  );
}
function dotSegmentKind(part: string): number {
  const len = part.length;
  if (len === 1) return part.charCodeAt(0) === 46 ? 1 : 0;
  if (len === 2)
    return part.charCodeAt(0) === 46 && part.charCodeAt(1) === 46 ? 2 : 0;
  if (len === 3) return isPercentDot(part, 0) ? 1 : 0;
  if (len === 4)
    return (part.charCodeAt(0) === 46 && isPercentDot(part, 1)) ||
      (isPercentDot(part, 0) && part.charCodeAt(3) === 46)
      ? 2
      : 0;
  if (len === 6) return isPercentDot(part, 0) && isPercentDot(part, 3) ? 2 : 0;
  return 0;
}

export function normalizePath(path: string, file: boolean): string {
  const len = path.length;
  if (!file && len > 0) {
    const pathTable = getPathEncodeTable();
    let clean = true;
    let atSegStart = path.charCodeAt(0) !== 47;
    for (let i = 0; i < len; i++) {
      const code = path.charCodeAt(i);
      if (code >= 128 || pathTable[code] !== 0) {
        clean = false;
        break;
      }
      if (code === 47) {
        atSegStart = true;
        continue;
      }
      if (atSegStart && (code === 46 || code === 37)) {
        clean = false;
        break;
      }
      atSegStart = false;
    }
    if (clean) return path;
  }
  const parts = path.split("/");
  const output: string[] = [];
  if (path.startsWith("/")) output.push("");
  for (let i = output.length; i < parts.length; i++) {
    const part = parts[i] ?? "";
    const dot = dotSegmentKind(part);
    if (dot !== 0) {
      if (
        dot === 2 &&
        output.length > 1 &&
        !(file && output.length === 2 && drive(output[1] ?? ""))
      )
        output.pop();
      if (i === parts.length - 1) output.push("");
    } else if (file && output.length === 1 && drive(part))
      output.push(part.charAt(0) + ":");
    else output.push(encodeWithTable(part, getPathEncodeTable()));
  }
  const joined = output.join("/");
  return joined === "" && path.startsWith("/") ? "/" : joined;
}

function clean(text: string): string {
  let start = 0,
    end = text.length;
  while (start < end && text.charCodeAt(start) <= 32) start++;
  while (end > start && text.charCodeAt(end - 1) <= 32) end--;
  return stripURLTabs(
    start === 0 && end === text.length ? text : text.slice(start, end),
  );
}
export function stripURLTabs(text: string): string {
  const len = text.length;
  let first = -1;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13) {
      first = i;
      break;
    }
  }
  if (first < 0) return text;
  const hexBytes = getHexBytes();
  const chunks: string[] = [];
  if (first > 0) chunks.push(text.slice(0, first));
  let start = first + 1;
  for (let i = first + 1; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13) {
      if (i > start) chunks.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (start < len) chunks.push(text.slice(start, len));
  return chunks.join("");
}

function tryParseHttpFast(input: string): URLData | undefined {
  const len = input.length;
  let i = 0;
  let scheme: string;
  let defaultPort: number;
  if (
    len >= 9 &&
    input.charCodeAt(0) === 104 && // h
    input.charCodeAt(1) === 116 && // t
    input.charCodeAt(2) === 116 && // t
    input.charCodeAt(3) === 112 // p
  ) {
    if (
      input.charCodeAt(4) === 115 && // s
      input.charCodeAt(5) === 58 && // :
      input.charCodeAt(6) === 47 && // /
      input.charCodeAt(7) === 47 // /
    ) {
      scheme = "https";
      defaultPort = 443;
      i = 8;
    } else if (
      input.charCodeAt(4) === 58 && // :
      input.charCodeAt(5) === 47 && // /
      input.charCodeAt(6) === 47 // /
    ) {
      scheme = "http";
      defaultPort = 80;
      i = 7;
    } else {
      return undefined;
    }
  } else {
    return undefined;
  }

  const hostStart = i;
  let hostEnd = -1;
  let lastLabelStart = i;
  let lastLabelHasAlpha = false;
  let prevDot = false;
  let hasPort = false;
  let portStart = -1;
  let portVal = 0;
  let portDigits = 0;

  while (i < len) {
    const c = input.charCodeAt(i);
    if (c === 47 || c === 63 || c === 35) break;
    if (c === 64 || c === 92 || c === 91 || c === 37 || c <= 32 || c >= 127) {
      return undefined;
    }
    if (!hasPort) {
      if (c === 58) {
        hostEnd = i;
        hasPort = true;
        portStart = i + 1;
      } else if (c >= 97 && c <= 122) {
        lastLabelHasAlpha = true;
        prevDot = false;
      } else if (c >= 48 && c <= 57) {
        prevDot = false;
      } else if (c === 45) {
        if (i === lastLabelStart || prevDot) return undefined;
        if (
          i === lastLabelStart + 2 &&
          input.charCodeAt(lastLabelStart) === 120 &&
          input.charCodeAt(lastLabelStart + 1) === 110 &&
          i + 1 < len &&
          input.charCodeAt(i + 1) === 45
        ) {
          return undefined;
        }
        prevDot = false;
      } else if (c === 46) {
        if (prevDot || i === hostStart) return undefined;
        lastLabelStart = i + 1;
        lastLabelHasAlpha = false;
        prevDot = true;
      } else {
        return undefined;
      }
    } else {
      if (c < 48 || c > 57) return undefined;
      portVal = portVal * 10 + (c - 48);
      if (portVal > 65535) return undefined;
      portDigits++;
    }
    i++;
  }
  if (!hasPort) hostEnd = i;
  if (hostEnd <= hostStart || !lastLabelHasAlpha || prevDot) return undefined;
  if (hasPort) {
    if (
      portDigits === 0 ||
      portVal === defaultPort ||
      (portDigits > 1 && input.charCodeAt(portStart) === 48)
    ) {
      return undefined;
    }
  }

  let hasPath = false;
  let pathStart = i;
  let pathEnd = i;
  if (i < len && input.charCodeAt(i) === 47) {
    hasPath = true;
    pathStart = i;
    const pathTable = getPathEncodeTable();
    let atSegStart = false;
    i++;
    while (i < len) {
      const c = input.charCodeAt(i);
      if (c === 63 || c === 35) break;
      if (c >= 128 || c === 92 || pathTable[c] !== 0) return undefined;
      if (c === 47) {
        atSegStart = true;
      } else if (atSegStart && (c === 46 || c === 37)) {
        return undefined;
      } else {
        atSegStart = false;
      }
      i++;
    }
    pathEnd = i;
  }

  let query: string | undefined = undefined;
  if (i < len && input.charCodeAt(i) === 63) {
    i++;
    const queryStart = i;
    const qTable = getSpecialQueryEncodeTable();
    while (i < len) {
      const c = input.charCodeAt(i);
      if (c === 35) break;
      if (c >= 128 || qTable[c] !== 0) return undefined;
      i++;
    }
    query = input.slice(queryStart, i);
  }

  let fragment: string | undefined = undefined;
  if (i < len && input.charCodeAt(i) === 35) {
    i++;
    const fragStart = i;
    const fTable = getFragmentEncodeTable();
    while (i < len) {
      const c = input.charCodeAt(i);
      if (c >= 128 || fTable[c] !== 0) return undefined;
      i++;
    }
    fragment = input.slice(fragStart, i);
  }

  return {
    scheme,
    username: "",
    password: "",
    hostname: input.slice(hostStart, hostEnd),
    port: hasPort ? input.slice(portStart, portStart + portDigits) : "",
    path: hasPath ? input.slice(pathStart, pathEnd) : "/",
    opaque: false,
    query,
    fragment,
    cachedHref: hasPath ? input : undefined,
  };
}

export function parseURL(
  input: string,
  base: URLData | undefined,
): URLData | undefined {
  if (base === undefined) {
    const fast = tryParseHttpFast(input);
    if (fast !== undefined) return fast;
  }
  const source = clean(input),
    colon = schemeEnd(source);
  const scheme =
    colon < 0 ? base?.scheme : source.slice(0, colon).toLowerCase();
  if (scheme === undefined) return undefined;
  const special = specialPort(scheme) !== undefined,
    file = scheme === "file";
  let body = colon < 0 ? source : source.slice(colon + 1);
  let query: string | undefined, fragment: string | undefined;
  const hash = body.indexOf("#");
  if (hash >= 0) {
    fragment = encodeWithTable(body.slice(hash + 1), getFragmentEncodeTable());
    body = body.slice(0, hash);
  }
  const q = body.indexOf("?");
  if (q >= 0) {
    query = encodeQuery(body.slice(q + 1), special);
    body = body.slice(0, q);
  }
  if (special && body.indexOf("\\") >= 0) body = body.split("\\").join("/");
  const relative =
    base !== undefined &&
    (colon < 0 ||
      (special && scheme === base.scheme && !body.startsWith("//")));
  if (relative && base !== undefined && base.opaque) {
    if (body !== "" || query !== undefined || fragment === undefined)
      return undefined;
    const data = copyURL(base);
    data.fragment = fragment;
    return data;
  }
  const data = relative && base !== undefined ? copyURL(base) : newData(scheme);
  if (body.startsWith("//") || (special && !file && !relative)) {
    let start = 2;
    if (special && !file) {
      start = 0;
      while (body.charAt(start) === "/") start++;
    }
    const slash = body.indexOf("/", start);
    const host = slash < 0 ? body.slice(start) : body.slice(start, slash);
    let path = slash < 0 ? "" : body.slice(slash);
    data.hostname = undefined;
    data.username = "";
    data.password = "";
    data.port = "";
    if (file && drive(host)) {
      data.hostname = "";
      path = "/" + host + path;
    } else if (!authority(data, host)) return undefined;
    data.path = normalizePath(path === "" && special ? "/" : path, file);
  } else if (relative && base !== undefined) {
    if (body === "") {
      data.query = query === undefined ? base.query : query;
      data.fragment = fragment;
      return data;
    }
    if (
      file &&
      drive(body.slice(0, 2)) &&
      (body.length === 2 || body.charAt(2) === "/")
    ) {
      data.path = normalizePath("/" + body, true);
    } else if (body.startsWith("/")) {
      const baseDrive = base.path.slice(1, 3);
      const prefix =
        file && drive(baseDrive) && !drive(body.slice(1, 3))
          ? "/" + baseDrive
          : "";
      data.path = normalizePath(prefix + body, file);
    } else {
      data.path = normalizePath(
        (base.path === "" && base.hostname !== undefined
          ? "/"
          : base.path.slice(0, base.path.lastIndexOf("/") + 1)) + body,
        file,
      );
    }
  } else if (file) {
    data.hostname = "";
    data.path = normalizePath(body.startsWith("/") ? body : "/" + body, true);
  } else if (body.startsWith("/")) {
    data.path = normalizePath(body, false);
  } else {
    data.opaque = true;
    data.path = encodeWithTable(body, getC0EncodeTable());
    if (
      (query !== undefined || fragment !== undefined) &&
      data.path.endsWith(" ")
    )
      data.path = data.path.slice(0, -1) + "%20";
  }
  data.query = query;
  data.fragment = fragment;
  return data;
}

export function serializeURL(data: URLData): string {
  const cached = data.cachedHref;
  if (cached !== undefined) return cached;
  let result = data.scheme + ":";
  const hostname = data.hostname;
  if (hostname !== undefined) {
    result += "//";
    if (data.username !== "" || data.password !== "")
      result +=
        data.username + (data.password !== "" ? ":" + data.password : "") + "@";
    result += hostname + (data.port !== "" ? ":" + data.port : "");
  } else if (!data.opaque && data.path.startsWith("//")) result += "/.";
  const query = data.query,
    fragment = data.fragment;
  return (
    result +
    data.path +
    (query === undefined ? "" : "?" + query) +
    (fragment === undefined ? "" : "#" + fragment)
  );
}

export function origin(data: URLData): string {
  if (data.scheme === "blob") {
    const inner = parseURL(data.path, undefined);
    if (
      inner === undefined ||
      (inner.scheme !== "http" && inner.scheme !== "https")
    )
      return "null";
    return origin(inner);
  }
  const special = specialPort(data.scheme);
  const host = data.hostname;
  if (special === undefined || data.scheme === "file" || host === undefined)
    return "null";
  return data.scheme + "://" + host + (data.port === "" ? "" : ":" + data.port);
}

export function setSearch(data: URLData, value: string): void {
  data.cachedHref = undefined;
  if (value === "") data.query = undefined;
  else
    data.query = encodeQuery(
      stripURLTabs(value.startsWith("?") ? value.slice(1) : value),
      specialPort(data.scheme) !== undefined,
    );
}
export function setHash(data: URLData, value: string): void {
  data.cachedHref = undefined;
  if (value === "") data.fragment = undefined;
  else
    data.fragment = encodeWithTable(
      stripURLTabs(value.startsWith("#") ? value.slice(1) : value),
      getFragmentEncodeTable(),
    );
}
export function setProtocol(data: URLData, value: string): void {
  data.cachedHref = undefined;
  const text = stripURLTabs(value) + ":";
  const end = schemeEnd(text);
  if (end < 0) return;
  const scheme = text.slice(0, end).toLowerCase();
  if (
    (specialPort(data.scheme) === undefined) !==
    (specialPort(scheme) === undefined)
  )
    return;
  if (
    scheme === "file" &&
    (data.username !== "" || data.password !== "" || data.port !== "")
  )
    return;
  if (data.scheme === "file" && data.hostname === "") return;
  data.scheme = scheme;
  if (specialPort(scheme) === data.port) data.port = "";
}

export interface URLParameter {
  readonly name: string;
  value: string;
}
export function readParameters(query: string | undefined): URLParameter[] {
  const pairs: URLParameter[] = [];
  if (query === undefined || query === "") return pairs;
  let start = 0;
  const len = query.length;
  while (start <= len) {
    let end = query.indexOf("&", start);
    if (end < 0) end = len;
    if (end > start) {
      const equals = query.indexOf("=", start);
      if (equals < 0 || equals >= end) {
        pairs.push({
          name: percentDecode(query.slice(start, end), true),
          value: "",
        });
      } else {
        pairs.push({
          name: percentDecode(query.slice(start, equals), true),
          value: percentDecode(query.slice(equals + 1, end), true),
        });
      }
    }
    if (end === len) break;
    start = end + 1;
  }
  return pairs;
}
export function serializeParameters(pairs: readonly URLParameter[]): string {
  const len = pairs.length;
  if (len === 0) return "";
  const formTable = getFormEncodeTable();
  let worst = 0;
  for (let i = 0; i < len; i++) {
    const pair = pairs[i];
    if (pair !== undefined)
      worst += (pair.name.length + pair.value.length) * 3 + 2;
  }
  const buf = getURLScratchBuf(worst);
  let pos = 0;
  let ascii = true;
  let first = true;
  for (let i = 0; i < len; i++) {
    const pair = pairs[i];
    if (pair === undefined) continue;
    if (!first) buf[pos++] = 38;
    first = false;
    const name = pair.name;
    for (let j = 0; j < name.length; j++) {
      const code = name.charCodeAt(j);
      if (code >= 128) {
        ascii = false;
        break;
      }
      const action = formTable[code];
      if (action === 0) buf[pos++] = code;
      else if (action === 2) buf[pos++] = 43;
      else {
        buf[pos++] = 37;
        buf[pos++] = urlHexAscii[code >> 4] ?? 48;
        buf[pos++] = urlHexAscii[code & 15] ?? 48;
      }
    }
    if (!ascii) break;
    buf[pos++] = 61;
    const value = pair.value;
    for (let j = 0; j < value.length; j++) {
      const code = value.charCodeAt(j);
      if (code >= 128) {
        ascii = false;
        break;
      }
      const action = formTable[code];
      if (action === 0) buf[pos++] = code;
      else if (action === 2) buf[pos++] = 43;
      else {
        buf[pos++] = 37;
        buf[pos++] = urlHexAscii[code >> 4] ?? 48;
        buf[pos++] = urlHexAscii[code & 15] ?? 48;
      }
    }
    if (!ascii) break;
  }
  if (ascii) return latin1Text(buf, 0, pos);
  const parts: string[] = [];
  for (let i = 0; i < len; i++) {
    const pair = pairs[i];
    if (pair !== undefined)
      parts.push(
        encodeWithTable(pair.name, formTable) +
          "=" +
          encodeWithTable(pair.value, formTable),
      );
  }
  return parts.join("&");
}
