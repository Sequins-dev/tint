import { invalidArgument, codedError } from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";
import {
  emitPerfEntry,
  hasPerfObserver,
  perfNow,
} from "./perf-hooks-bridge.ts";
import {
  ipVersion,
  networkNumber,
  lookupAddresses,
  lookupAddressService,
  lookupFailure,
  datagramOpen,
  datagramRead,
  datagramSend,
  socketOpen,
  socketAddressAction,
  socketRead,
  socketWrite,
  socketClose,
  socketError,
  readTextFileSyncOrEmpty,
} from "./net-host.ts";
import {
  watch,
  readReady,
  writeReady,
  peerEOF,
  failed,
  hangup,
  type Watch,
} from "./net-readiness.ts";
import { uvErrno } from "./os.ts";

export const ADDRCONFIG: number = networkNumber("ADDRCONFIG");
export const V4MAPPED: number = networkNumber("V4MAPPED");
export const ALL: number = networkNumber("ALL");
export const NODATA = "ENODATA";
export const FORMERR = "EFORMERR";
export const SERVFAIL = "ESERVFAIL";
export const NOTFOUND = "ENOTFOUND";
export const NOTIMP = "ENOTIMP";
export const REFUSED = "EREFUSED";
export const BADQUERY = "EBADQUERY";
export const BADNAME = "EBADNAME";
export const BADFAMILY = "EBADFAMILY";
export const BADRESP = "EBADRESP";
export const CONNREFUSED = "ECONNREFUSED";
export const TIMEOUT = "ETIMEOUT";
export const EOF = "EOF";
export const FILE = "EFILE";
export const NOMEM = "ENOMEM";
export const DESTRUCTION = "EDESTRUCTION";
export const BADSTR = "EBADSTR";
export const BADFLAGS = "EBADFLAGS";
export const NONAME = "ENONAME";
export const BADHINTS = "EBADHINTS";
export const NOTINITIALIZED = "ENOTINITIALIZED";
export const LOADIPHLPAPI = "ELOADIPHLPAPI";
export const ADDRGETNETWORKPARAMS = "EADDRGETNETWORKPARAMS";
export const CANCELLED = "ECANCELLED";
const isLinux = networkNumber("IS_LINUX") === 1;

export function socketStatusError(
  status: number,
  syscall: string,
  address?: string,
  port?: number,
  withDescription = false,
): Error {
  const positive = status < 0 ? -status : status;
  const info = uvErrno(positive, isLinux);
  const code = info.code;
  const includePort = port !== undefined && port > 0;
  const location =
    address === undefined
      ? ""
      : " " + address + (includePort ? ":" + String(port) : "");
  const message =
    syscall +
    " " +
    code +
    (withDescription ? ": " + info.description : "") +
    location;
  const error = Object.assign(new Error(message), {
    errno: status < 0 ? status : -status,
    code,
    syscall,
  });
  if (address !== undefined) Object.assign(error, { address });
  if (includePort) Object.assign(error, { port });
  return error;
}
export type ResultOrder = "verbatim" | "ipv4first" | "ipv6first";
export interface Address {
  address: string;
  family: number;
}
export interface Service {
  hostname: string;
  service: string;
}
interface LookupOptions {
  family: number;
  hints: number;
  all: boolean;
  order: ResultOrder;
}
let order: ResultOrder = "verbatim";
let configuredServers: string[] | undefined = undefined;

export function netTurn(callback: () => void): void {
  const immediate = schedulingFunction("setImmediate");
  if (typeof immediate === "function") immediate(callback);
  else void Promise.resolve().then(callback);
}
export function getDefaultResultOrder(): ResultOrder {
  return order;
}
export function setDefaultResultOrder(value: unknown): void {
  if (value !== "verbatim" && value !== "ipv4first" && value !== "ipv6first")
    throw codedError(
      new TypeError("Invalid DNS result order"),
      "ERR_INVALID_ARG_VALUE",
    );
  order = value;
}
export function lookupOptions(
  value: unknown,
  allowNamedFamily: boolean,
): LookupOptions {
  let family: unknown = 0;
  let hints: unknown = 0;
  let all: unknown = false;
  let requested: unknown = order;
  if (typeof value === "number") family = value;
  else if (value !== undefined && value !== null) {
    if (typeof value !== "object")
      throw invalidArgument("options", "an object or number", value);
    hints = Reflect.get(value, "hints") ?? 0;
    family = Reflect.get(value, "family") ?? 0;
    all = Reflect.get(value, "all") ?? false;
    const verbatim: unknown = Reflect.get(value, "verbatim");
    if (verbatim != null && typeof verbatim !== "boolean")
      throw invalidArgument("options.verbatim", "a boolean", verbatim);
    if (verbatim != null) requested = verbatim ? "verbatim" : "ipv4first";
    requested = Reflect.get(value, "order") ?? requested;
  }
  if (allowNamedFamily && family === "IPv4") family = 4;
  if (allowNamedFamily && family === "IPv6") family = 6;
  if (family !== 0 && family !== 4 && family !== 6)
    throw codedError(
      new TypeError("Invalid address family"),
      "ERR_INVALID_ARG_VALUE",
    );
  if (typeof hints !== "number")
    throw invalidArgument("options.hints", "a number", hints);
  const flags = hints >>> 0;
  if ((flags & ~(ADDRCONFIG | V4MAPPED | ALL)) !== 0)
    throw codedError(
      new TypeError("Invalid DNS hints"),
      "ERR_INVALID_ARG_VALUE",
    );
  if (typeof all !== "boolean")
    throw invalidArgument("options.all", "a boolean", all);
  if (
    requested !== "verbatim" &&
    requested !== "ipv4first" &&
    requested !== "ipv6first"
  )
    throw codedError(
      new TypeError("Invalid DNS result order"),
      "ERR_INVALID_ARG_VALUE",
    );
  return { family: family + 0, hints: flags, all, order: requested };
}

export function checkedHostname(value: unknown): string {
  if (!value) return "";
  if (typeof value !== "string")
    throw invalidArgument("hostname", "a string", value);
  if (value.includes("\0"))
    throw codedError(
      new TypeError("hostname must be a string without null bytes"),
      "ERR_INVALID_ARG_VALUE",
    );
  return value;
}
export function emptyHostnameError(): Error {
  return codedError(
    new TypeError("hostname must be a non-empty string"),
    "ERR_INVALID_ARG_VALUE",
  );
}

type LookupResult<T> = (error: unknown, result: T) => void;

export function findAddresses(
  host: string,
  family: number,
  hints: number,
  resultOrder: ResultOrder,
  done: LookupResult<Address[]>,
  all: boolean = false,
): void {
  const numeric = ipVersion(host);
  if (numeric !== 0) {
    done(null, [{ address: host, family: numeric }]);
    return;
  }
  if (host === "" || host.includes("\0")) {
    done(lookupMissing(host), []);
    return;
  }
  const perfStart = hasPerfObserver("dns") ? perfNow() : -1;
  lookupAddresses(host, family, hints, (status: string, raw: string) => {
    if (status !== "0") {
      done(resolverError(status, "getaddrinfo", host), []);
      return;
    }
    const result: Address[] = [];
    const seen = new Set<string>();
    for (const line of raw.split("\n")) {
      if (line === "") continue;
      const [ip, address] = line.split("|");
      if (address !== undefined && !seen.has(address)) {
        result.push({ address, family: Number(ip) });
        seen.add(address);
      }
    }
    if (result.length === 0) {
      done(lookupMissing(host), []);
      return;
    }
    const preferred =
      resultOrder === "ipv4first" ? 4 : resultOrder === "ipv6first" ? 6 : 0;
    if (preferred !== 0)
      result.sort(
        (a, b) =>
          Number(b.family === preferred) - Number(a.family === preferred),
      );
    if (perfStart >= 0 && hasPerfObserver("dns")) {
      emitPerfEntry(
        "dns",
        "lookup",
        perfStart,
        Math.max(0, perfNow() - perfStart),
        {
          hostname: host,
          family,
          hints,
          verbatim: resultOrder === "verbatim",
          order: resultOrder,
          addresses: all
            ? result.map((entry) => ({
                address: entry.address,
                family: entry.family,
              }))
            : result.map((entry) => entry.address),
        },
      );
    }
    done(null, result);
  });
}
/** Node's resolver error: `code` and `errno` from the libc status, and the
 * hostname only when the operation reports it. */
function resolverError(status: string, syscall: string, host: string): Error {
  const failure = lookupFailure(status);
  const separator = failure.indexOf("|");
  const code = failure.slice(0, separator);
  const errno = Number(failure.slice(separator + 1));
  const error = new Error(
    syscall + " " + code + (host === "" ? "" : " " + host),
  );
  return Object.assign(
    error,
    host === ""
      ? { errno, code, syscall }
      : { errno, code, syscall, hostname: host },
  );
}
export function lookupMissing(host: string): Error {
  return Object.assign(new Error("getaddrinfo ENOTFOUND " + host), {
    errno: -3008,
    code: "ENOTFOUND",
    syscall: "getaddrinfo",
    hostname: host,
  });
}
export function checkedService(address: unknown, port: unknown): number {
  if (typeof address !== "string")
    throw invalidArgument("address", "a string", address);
  if (ipVersion(address) === 0)
    throw codedError(
      new TypeError("Invalid IP address"),
      "ERR_INVALID_ARG_VALUE",
    );
  const number =
    typeof port === "number" || (typeof port === "string" && port.trim() !== "")
      ? Number(port)
      : NaN;
  if (!Number.isInteger(number) || number < 0 || number > 65535)
    throw Object.assign(new RangeError("Invalid port"), {
      code: "ERR_SOCKET_BAD_PORT",
    });
  return number + 0;
}
export function findService(
  address: string,
  port: number,
  includeHostnameOnError: boolean,
  done: LookupResult<Service>,
): void {
  const perfStart = hasPerfObserver("dns") ? perfNow() : -1;
  lookupAddressService(
    address,
    port,
    ipVersion(address),
    (status: string, raw: string) => {
      const error =
        status === "0"
          ? null
          : resolverError(
              status,
              "getnameinfo",
              includeHostnameOnError ? address : "",
            );
      const [hostname, service] = raw.split("\n");
      const resolvedHostname = hostname ?? "";
      const resolvedService = service ?? "";
      if (error === null && perfStart >= 0 && hasPerfObserver("dns")) {
        emitPerfEntry(
          "dns",
          "lookupService",
          perfStart,
          Math.max(0, perfNow() - perfStart),
          {
            host: address,
            port,
            hostname: resolvedHostname,
            service: resolvedService,
          },
        );
      }
      done(error, { hostname: resolvedHostname, service: resolvedService });
    },
  );
}
function systemServers(): string[] {
  const servers: string[] = [];
  try {
    const data = readTextFileSyncOrEmpty("/etc/resolv.conf");
    if (data.length === 0) return servers;
    for (const line of data.split("\n")) {
      const fields = line.trim().split(/\s+/);
      const address = fields[1];
      if (
        fields[0] === "nameserver" &&
        address !== undefined &&
        ipVersion(address) !== 0
      )
        servers.push(address);
    }
  } catch {
    /* A platform may supply DNS configuration without this file. */
  }
  return servers;
}
export function getServers(): string[] {
  return (configuredServers ?? systemServers()).slice();
}
export function validatedServers(value: unknown): string[] {
  if (!Array.isArray(value))
    throw invalidArgument("servers", "an array", value);
  const servers: string[] = [];
  for (const server of value) {
    if (typeof server !== "string")
      throw invalidArgument("server", "a string", server);
    let host = server;
    let port = 53;
    if (server.startsWith("[") && server.includes("]")) {
      const end = server.indexOf("]");
      host = server.slice(1, end);
      if (end + 1 < server.length) {
        if (server[end + 1] !== ":")
          throw invalidArgument("server", "an IP address", server);
        port = Number(server.slice(end + 2));
      }
    } else if (ipVersion(server) === 0) {
      const colon = server.lastIndexOf(":");
      if (colon >= 0) {
        host = server.slice(0, colon);
        port = Number(server.slice(colon + 1));
      }
    }
    const name = ipVersion(host);
    if (name === 0 || !Number.isInteger(port) || port < 1 || port > 65535)
      throw codedError(
        new TypeError("Invalid DNS server: " + server),
        "ERR_INVALID_ARG_VALUE",
      );
    servers.push(
      port === 53
        ? host
        : (name === 6 ? "[" + host + "]" : host) + ":" + String(port),
    );
  }
  return servers;
}
export function setServers(servers: string[]): void {
  configuredServers = validatedServers(servers);
}
export function wireUnavailable(operation: string, host: string): Error {
  return Object.assign(new Error(operation + " ENOTIMP " + host), {
    code: "ENOTIMP",
    syscall: operation,
    hostname: host,
  });
}

export interface RecordWithTtl {
  address: string;
  ttl: number;
}
export interface MxRecord {
  exchange: string;
  priority: number;
  type: "MX";
}
export interface ResolverConfig {
  readonly timeout: number;
  readonly tries: number;
}
export type WireAddressCallback = (
  error: Error | null,
  records?: string[] | RecordWithTtl[],
) => void;
export type WireTxtCallback = (
  error: Error | null,
  records?: string[][],
) => void;
export type WireMxCallback = (
  error: Error | null,
  records?: MxRecord[],
) => void;

const validRrtypes = new Set<string>([
  "A",
  "AAAA",
  "ANY",
  "CAA",
  "CNAME",
  "MX",
  "NAPTR",
  "NS",
  "PTR",
  "SOA",
  "SRV",
  "TLSA",
  "TXT",
]);
const DNS_TYPE_A = 1;
const DNS_TYPE_CNAME = 5;
const DNS_TYPE_MX = 15;
const DNS_TYPE_TXT = 16;
const DNS_TYPE_AAAA = 28;
const DNS_CLASS_IN = 1;
const DEFAULT_WIRE_TIMEOUT_MS = 5000;
const MAX_DNS_UDP_BYTES = 4096;
const MAX_DNS_TCP_BYTES = 65535;
const MAX_COMPRESSION_JUMPS = 64;
const EAGAIN = networkNumber("EAGAIN");
const EINPROGRESS = networkNumber("EINPROGRESS");
const EALREADY = networkNumber("EALREADY");
const EISCONN = networkNumber("EISCONN");
const ECONNREFUSED = networkNumber("ECONNREFUSED");
const ECONNRESET = networkNumber("ECONNRESET");
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
let nextTransactionSeed = 0x1357;

export function checkedWireHostname(value: unknown): string {
  if (typeof value !== "string")
    throw invalidArgument("name", "a string", value);
  return value;
}
export function checkedRrtype(value: unknown): string {
  if (value === undefined) return "A";
  if (typeof value !== "string")
    throw invalidArgument("rrtype", "a string", value);
  if (!validRrtypes.has(value))
    throw codedError(
      new TypeError(
        "The argument 'rrtype' is invalid. Received '" + value + "'",
      ),
      "ERR_INVALID_ARG_VALUE",
    );
  return value;
}
export function readTtlOption(options: unknown): boolean {
  if (options === null || options === undefined || typeof options !== "object")
    return false;
  return Boolean(Reflect.get(options, "ttl"));
}
export function resolverOptions(options: unknown): ResolverConfig {
  let timeout = -1;
  let tries = 4;
  if (
    options !== null &&
    options !== undefined &&
    typeof options === "object"
  ) {
    const rawTimeout: unknown = Reflect.get(options, "timeout");
    if (rawTimeout !== undefined) {
      if (typeof rawTimeout !== "number")
        throw invalidArgument("options.timeout", "a number", rawTimeout);
      if (
        !Number.isInteger(rawTimeout) ||
        rawTimeout < -1 ||
        rawTimeout > 2147483647
      )
        throw codedError(
          new RangeError(
            'The value of "options.timeout" is out of range. It must be >= -1 && <= 2147483647. Received ' +
              String(rawTimeout),
          ),
          "ERR_OUT_OF_RANGE",
        );
      timeout = rawTimeout;
    }
    const rawTries: unknown = Reflect.get(options, "tries");
    if (rawTries !== undefined) {
      if (typeof rawTries !== "number")
        throw invalidArgument("options.tries", "a number", rawTries);
      if (!Number.isInteger(rawTries) || rawTries < 1 || rawTries > 2147483647)
        throw codedError(
          new RangeError(
            'The value of "options.tries" is out of range. It must be >= 1 && <= 2147483647. Received ' +
              String(rawTries),
          ),
          "ERR_OUT_OF_RANGE",
        );
      tries = rawTries;
    }
  }
  return { timeout, tries };
}
function dnsError(code: string, syscall: string, hostname?: string): Error {
  const message =
    hostname !== undefined
      ? syscall + " " + code + " " + hostname
      : syscall + " " + code;
  const error = new Error(message);
  if (hostname !== undefined)
    return Object.assign(error, { code, syscall, hostname });
  return Object.assign(error, { code, syscall });
}
function asciiLower(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : (text[i] ?? "");
  }
  return out;
}
function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}
function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 16777216 +
      (((bytes[offset + 1] ?? 0) << 16) |
        ((bytes[offset + 2] ?? 0) << 8) |
        (bytes[offset + 3] ?? 0))) >>>
    0
  );
}
function formatIPv4(bytes: Uint8Array, offset: number): string {
  return (
    String(bytes[offset] ?? 0) +
    "." +
    String(bytes[offset + 1] ?? 0) +
    "." +
    String(bytes[offset + 2] ?? 0) +
    "." +
    String(bytes[offset + 3] ?? 0)
  );
}
function formatIPv6(bytes: Uint8Array, offset: number): string {
  const groups: number[] = [];
  for (let i = 0; i < 8; i++) groups.push(readU16(bytes, offset + i * 2));
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  )
    return "::ffff:" + formatIPv4(bytes, offset + 12);
  let bestStart = -1;
  let bestLen = 1;
  let runStart = -1;
  let runLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (runStart === -1) runStart = i;
      runLen++;
      if (runLen > bestLen) {
        bestStart = runStart;
        bestLen = runLen;
      }
    } else {
      runStart = -1;
      runLen = 0;
    }
  }
  const parts: string[] = [];
  for (let i = 0; i < 8;) {
    if (i === bestStart) {
      parts.push("::");
      i += bestLen;
    } else {
      const prev = parts[parts.length - 1];
      if (prev !== undefined && !prev.endsWith(":")) parts.push(":");
      parts.push((groups[i] ?? 0).toString(16));
      i++;
    }
  }
  return parts.join("");
}
function parseIPv4Bytes(host: string): Uint8Array | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const part = parts[i] ?? "";
    if (part.length === 0 || (part.length > 1 && part[0] === "0")) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out[i] = n;
  }
  return out;
}
function parseIPv6Bytes(host: string): Uint8Array | null {
  const zone = host.indexOf("%");
  const clean = zone >= 0 ? host.slice(0, zone) : host;
  const halves = clean.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const tokens = side.split(":");
    const values: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i] ?? "";
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIPv4Bytes(token);
        if (v4 === null) return null;
        values.push(
          ((v4[0] ?? 0) << 8) | (v4[1] ?? 0),
          ((v4[2] ?? 0) << 8) | (v4[3] ?? 0),
        );
      } else {
        if (token.length === 0 || token.length > 4) return null;
        const n = Number.parseInt(token, 16);
        if (!Number.isInteger(n) || n < 0 || n > 0xffff) return null;
        values.push(n);
      }
    }
    return values;
  };
  const left = parseSide(halves[0] ?? "");
  if (left === null) return null;
  let groups: number[];
  if (halves.length === 1) {
    if (left.length !== 8) return null;
    groups = left;
  } else {
    const right = parseSide(halves[1] ?? "");
    if (right === null) return null;
    const zeros = 8 - left.length - right.length;
    if (zeros < 1) return null;
    groups = left.concat(new Array<number>(zeros).fill(0), right);
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const g = groups[i] ?? 0;
    out[i * 2] = (g >>> 8) & 0xff;
    out[i * 2 + 1] = g & 0xff;
  }
  return out;
}
function canonicalizeIp(host: string, family: 4 | 6): string {
  if (family === 4) {
    const bytes = parseIPv4Bytes(host);
    return bytes === null ? host : formatIPv4(bytes, 0);
  }
  const bytes = parseIPv6Bytes(host);
  return bytes === null ? asciiLower(host) : formatIPv6(bytes, 0);
}
interface ServerEndpoint {
  readonly host: string;
  readonly canonicalHost: string;
  readonly port: number;
  readonly family: 4 | 6;
}
function parseServerEndpoint(entry: string): ServerEndpoint | null {
  let host = entry;
  let port = 53;
  if (entry.startsWith("[") && entry.includes("]")) {
    const end = entry.indexOf("]");
    host = entry.slice(1, end);
    if (end + 1 < entry.length && entry[end + 1] === ":")
      port = Number(entry.slice(end + 2));
  } else if (ipVersion(entry) === 0) {
    const colon = entry.lastIndexOf(":");
    if (colon >= 0) {
      host = entry.slice(0, colon);
      port = Number(entry.slice(colon + 1));
    }
  }
  const family = ipVersion(host);
  if (
    (family !== 4 && family !== 6) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return null;
  return {
    host,
    canonicalHost: canonicalizeIp(host, family),
    port,
    family,
  };
}
interface EncodedName {
  readonly wire: Uint8Array;
  readonly canonical: string;
}
function encodeDnsName(hostname: string): EncodedName | null {
  if (hostname.includes("\0")) return null;
  if (hostname === ".") return { wire: new Uint8Array([0]), canonical: "" };
  const trimmed = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (trimmed.length === 0 || trimmed.startsWith(".")) return null;
  const labels = trimmed.split(".");
  const encodedLabels: Uint8Array[] = [];
  let wireLength = 1;
  for (const label of labels) {
    if (label.length === 0) return null;
    const bytes = utf8Encoder.encode(label);
    if (bytes.length === 0 || bytes.length > 63) return null;
    wireLength += 1 + bytes.length;
    if (wireLength > 255) return null;
    encodedLabels.push(bytes);
  }
  const wire = new Uint8Array(wireLength);
  let offset = 0;
  for (const bytes of encodedLabels) {
    wire[offset++] = bytes.length;
    wire.set(bytes, offset);
    offset += bytes.length;
  }
  wire[offset] = 0;
  return { wire, canonical: asciiLower(trimmed) };
}
function decodeLabel(bytes: Uint8Array, start: number, len: number): string {
  let ascii = true;
  for (let i = 0; i < len; i++) {
    if ((bytes[start + i] ?? 0) >= 128) {
      ascii = false;
      break;
    }
  }
  if (ascii) {
    let out = "";
    for (let i = 0; i < len; i++)
      out += String.fromCharCode(bytes[start + i] ?? 0);
    return out;
  }
  return utf8Decoder.decode(bytes.subarray(start, start + len));
}
function decodeTxtChunk(bytes: Uint8Array, start: number, len: number): string {
  let out = "";
  for (let i = 0; i < len; i++)
    out += String.fromCharCode(bytes[start + i] ?? 0);
  return out;
}
interface DecodedName {
  readonly name: string;
  readonly canonical: string;
  readonly nextOffset: number;
}
function decodeDnsName(packet: Uint8Array, offset: number): DecodedName | null {
  if (offset < 0 || offset >= packet.length) return null;
  let current = offset;
  let nextOffset = -1;
  let jumps = 0;
  let totalWire = 1;
  const visited = new Set<number>();
  const labels: string[] = [];
  while (true) {
    if (current < 0 || current >= packet.length) return null;
    const len = packet[current] ?? 0;
    if (len === 0) {
      if (nextOffset === -1) nextOffset = current + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (current + 1 >= packet.length) return null;
      const pointer = ((len & 0x3f) << 8) | (packet[current + 1] ?? 0);
      if (
        pointer >= packet.length ||
        jumps >= MAX_COMPRESSION_JUMPS ||
        visited.has(pointer)
      )
        return null;
      visited.add(pointer);
      jumps++;
      if (nextOffset === -1) nextOffset = current + 2;
      current = pointer;
      continue;
    }
    if ((len & 0xc0) !== 0) return null;
    if (current + 1 + len > packet.length) return null;
    totalWire += 1 + len;
    if (totalWire > 255) return null;
    labels.push(decodeLabel(packet, current + 1, len));
    current += 1 + len;
  }
  const name = labels.join(".");
  return {
    name,
    canonical: asciiLower(name),
    nextOffset,
  };
}
function nextTransactionId(): number {
  nextTransactionSeed =
    (nextTransactionSeed * 25173 + 13849 + (Date.now() & 0xffff)) & 0xffff;
  return nextTransactionSeed;
}
function encodeQueryPacket(
  txid: number,
  qname: Uint8Array,
  qtype: number,
): Uint8Array {
  const packet = new Uint8Array(12 + qname.length + 4);
  packet[0] = (txid >>> 8) & 0xff;
  packet[1] = txid & 0xff;
  packet[2] = 0x01; // RD=1
  packet[3] = 0x00;
  packet[4] = 0x00;
  packet[5] = 0x01; // QDCOUNT=1
  packet.set(qname, 12);
  const tail = 12 + qname.length;
  packet[tail] = (qtype >>> 8) & 0xff;
  packet[tail + 1] = qtype & 0xff;
  packet[tail + 2] = 0x00;
  packet[tail + 3] = DNS_CLASS_IN;
  return packet;
}
type ParsedSuccess =
  | { readonly kind: "ok-address"; readonly records: RecordWithTtl[] }
  | { readonly kind: "ok-txt"; readonly records: string[][] }
  | { readonly kind: "ok-mx"; readonly records: MxRecord[] };
type ParsedResponse =
  | ParsedSuccess
  | { readonly kind: "truncated" }
  | {
      readonly kind: "error";
      readonly code: string;
      readonly retryable: boolean;
    };
function parseDnsResponse(
  packet: Uint8Array,
  expectedTxId: number,
  expectedCanonical: string,
  expectedQtype: number,
): ParsedResponse | null {
  if (packet.length < 12) return null;
  if (readU16(packet, 0) !== expectedTxId) return null;
  const flags = readU16(packet, 2);
  const qr = (flags >>> 15) & 1;
  const opcode = (flags >>> 11) & 0xf;
  const tc = (flags >>> 9) & 1;
  const rcode = flags & 0xf;
  if (qr !== 1 || opcode !== 0) return null;
  const qdcount = readU16(packet, 4);
  const ancount = readU16(packet, 6);
  let offset = 12;
  if (qdcount === 1) {
    const question = decodeDnsName(packet, offset);
    if (question === null || question.nextOffset + 4 > packet.length)
      return null;
    const qtype = readU16(packet, question.nextOffset);
    const qclass = readU16(packet, question.nextOffset + 2);
    if (
      question.canonical !== expectedCanonical ||
      qtype !== expectedQtype ||
      qclass !== DNS_CLASS_IN
    )
      return null;
    offset = question.nextOffset + 4;
  } else if (qdcount === 0) {
    if (rcode === 0) return null;
  } else {
    return null;
  }
  if (tc === 1) return { kind: "truncated" };
  if (rcode !== 0) {
    if (rcode === 1)
      return { kind: "error", code: "EFORMERR", retryable: false };
    if (rcode === 2)
      return { kind: "error", code: "ESERVFAIL", retryable: true };
    if (rcode === 3)
      return { kind: "error", code: "ENOTFOUND", retryable: false };
    if (rcode === 4)
      return { kind: "error", code: "ENOTIMP", retryable: false };
    if (rcode === 5)
      return { kind: "error", code: "EREFUSED", retryable: true };
    return { kind: "error", code: "EBADRESP", retryable: true };
  }
  const cnames = new Map<string, string>();
  const addressCandidates: { owner: string; address: string; ttl: number }[] =
    [];
  const txtCandidates: { owner: string; chunks: string[] }[] = [];
  const mxCandidates: { owner: string; record: MxRecord }[] = [];
  for (let i = 0; i < ancount; i++) {
    const owner = decodeDnsName(packet, offset);
    if (owner === null || owner.nextOffset + 10 > packet.length)
      return { kind: "error", code: "EBADRESP", retryable: true };
    const rrType = readU16(packet, owner.nextOffset);
    const rrClass = readU16(packet, owner.nextOffset + 2);
    const ttl = readU32(packet, owner.nextOffset + 4);
    const rdlength = readU16(packet, owner.nextOffset + 8);
    const rdataStart = owner.nextOffset + 10;
    const rdataEnd = rdataStart + rdlength;
    if (rdataEnd > packet.length)
      return { kind: "error", code: "EBADRESP", retryable: true };
    if (rrClass === DNS_CLASS_IN) {
      if (rrType === DNS_TYPE_CNAME) {
        const target = decodeDnsName(packet, rdataStart);
        if (target === null || target.nextOffset !== rdataEnd)
          return { kind: "error", code: "EBADRESP", retryable: true };
        if (!cnames.has(owner.canonical))
          cnames.set(owner.canonical, target.canonical);
      } else if (rrType === expectedQtype) {
        if (expectedQtype === DNS_TYPE_A) {
          if (rdlength !== 4)
            return { kind: "error", code: "EBADRESP", retryable: true };
          addressCandidates.push({
            owner: owner.canonical,
            address: formatIPv4(packet, rdataStart),
            ttl,
          });
        } else if (expectedQtype === DNS_TYPE_AAAA) {
          if (rdlength !== 16)
            return { kind: "error", code: "EBADRESP", retryable: true };
          addressCandidates.push({
            owner: owner.canonical,
            address: formatIPv6(packet, rdataStart),
            ttl,
          });
        } else if (expectedQtype === DNS_TYPE_TXT) {
          if (rdlength === 0)
            return { kind: "error", code: "EBADRESP", retryable: true };
          const chunks: string[] = [];
          let pos = rdataStart;
          while (pos < rdataEnd) {
            const chunkLen = packet[pos] ?? 0;
            pos += 1;
            if (pos + chunkLen > rdataEnd)
              return { kind: "error", code: "EBADRESP", retryable: true };
            chunks.push(decodeTxtChunk(packet, pos, chunkLen));
            pos += chunkLen;
          }
          txtCandidates.push({ owner: owner.canonical, chunks });
        } else if (expectedQtype === DNS_TYPE_MX) {
          if (rdlength < 3)
            return { kind: "error", code: "EBADRESP", retryable: true };
          const priority = readU16(packet, rdataStart);
          const exchange = decodeDnsName(packet, rdataStart + 2);
          if (exchange === null || exchange.nextOffset !== rdataEnd)
            return { kind: "error", code: "EBADRESP", retryable: true };
          mxCandidates.push({
            owner: owner.canonical,
            record: {
              exchange: exchange.name,
              priority,
              type: "MX",
            },
          });
        }
      }
    }
    offset = rdataEnd;
  }
  const allowedOwners = new Set<string>([expectedCanonical]);
  let cursor = expectedCanonical;
  for (let hops = 0; hops < ancount; hops++) {
    const next = cnames.get(cursor);
    if (next === undefined || allowedOwners.has(next)) break;
    allowedOwners.add(next);
    cursor = next;
  }
  if (expectedQtype === DNS_TYPE_TXT) {
    const records: string[][] = [];
    for (const item of txtCandidates) {
      if (allowedOwners.has(item.owner)) records.push(item.chunks);
    }
    if (records.length === 0)
      return { kind: "error", code: "ENODATA", retryable: false };
    return { kind: "ok-txt", records };
  }
  if (expectedQtype === DNS_TYPE_MX) {
    const records: MxRecord[] = [];
    for (const item of mxCandidates) {
      if (allowedOwners.has(item.owner)) records.push(item.record);
    }
    if (records.length === 0)
      return { kind: "error", code: "ENODATA", retryable: false };
    return { kind: "ok-mx", records };
  }
  const records: RecordWithTtl[] = [];
  for (const item of addressCandidates) {
    if (allowedOwners.has(item.owner))
      records.push({ address: item.address, ttl: item.ttl });
  }
  if (records.length === 0)
    return { kind: "error", code: "ENODATA", retryable: false };
  return { kind: "ok-address", records };
}

export class WireResolver {
  readonly #useDefaultServers: boolean;
  #servers: string[];
  readonly #timeout: number;
  readonly #tries: number;
  readonly #active = new Set<() => void>();
  constructor(options?: unknown, useDefaultServers = false) {
    const config = resolverOptions(options);
    this.#useDefaultServers = useDefaultServers;
    this.#servers = useDefaultServers ? [] : systemServers();
    this.#timeout = config.timeout;
    this.#tries = config.tries;
  }
  getServers(): string[] {
    return this.#useDefaultServers ? getServers() : this.#servers.slice();
  }
  setServers(servers: string[]): void {
    const validated = validatedServers(servers);
    if (this.#useDefaultServers) configuredServers = validated;
    else this.#servers = validated;
  }
  cancel(): void {
    const pending = Array.from(this.#active);
    this.#active.clear();
    for (const stop of pending) stop();
  }
  #query(
    operation: "queryA" | "queryAAAA" | "queryTxt" | "queryMx",
    qtype: number,
    host: string,
    deliver: (error: Error | null, answer?: ParsedSuccess) => void,
  ): void {
    if (host === "") {
      netTurn(() => {
        deliver(dnsError("ENODATA", operation));
      });
      return;
    }
    const encoded = encodeDnsName(host);
    if (encoded === null) {
      netTurn(() => {
        deliver(dnsError("EBADNAME", operation, host));
      });
      return;
    }
    const serverEntries = this.getServers();
    const endpoints: ServerEndpoint[] = [];
    for (const entry of serverEntries) {
      const parsed = parseServerEndpoint(entry);
      if (parsed !== null) endpoints.push(parsed);
    }
    if (endpoints.length === 0) {
      netTurn(() => {
        deliver(dnsError("UNKNOWN_ARES_ERROR", operation, host));
      });
      return;
    }
    const effectiveTimeout =
      this.#timeout <= 0 ? DEFAULT_WIRE_TIMEOUT_MS : this.#timeout;
    const totalRounds = this.#tries;
    const totalAttempts = endpoints.length * totalRounds;
    let attemptIndex = 0;
    let lastErrorCode: string | undefined = undefined;
    let settled = false;
    let fd = -1;
    let watcher: Watch | undefined = undefined;
    let timer: TintTimerHandle | undefined = undefined;
    const rxBuf = new Uint8Array(MAX_DNS_UDP_BYTES);

    const closeAttempt = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (watcher !== undefined) {
        try {
          watcher.close();
        } finally {
          watcher = undefined;
        }
      }
      if (fd >= 0) {
        const currentFd = fd;
        fd = -1;
        socketClose(currentFd);
      }
    };
    const cancelHook = (): void => {
      if (settled) return;
      settled = true;
      closeAttempt();
      this.#active.delete(cancelHook);
      netTurn(() => {
        deliver(dnsError("ECANCELLED", operation, host));
      });
    };
    this.#active.add(cancelHook);

    const finishError = (code: string, defer: boolean): void => {
      if (settled) return;
      settled = true;
      closeAttempt();
      this.#active.delete(cancelHook);
      const failure = dnsError(code, operation, host);
      if (defer) netTurn(() => deliver(failure));
      else deliver(failure);
    };
    const finishOk = (answer: ParsedSuccess): void => {
      if (settled) return;
      settled = true;
      closeAttempt();
      this.#active.delete(cancelHook);
      deliver(null, answer);
    };
    const advanceOrFail = (fallbackCode: string, defer: boolean): void => {
      if (settled) return;
      closeAttempt();
      lastErrorCode = fallbackCode;
      attemptIndex++;
      if (attemptIndex >= totalAttempts) {
        finishError(lastErrorCode, defer);
        return;
      }
      startUdpAttempt(defer);
    };
    const startTcpFallback = (
      server: ServerEndpoint,
      txid: number,
      queryPacket: Uint8Array,
    ): void => {
      if (settled) return;
      closeAttempt();
      const tcpFd = socketOpen(server.family);
      if (tcpFd < 0) {
        advanceOrFail("ECONNREFUSED", false);
        return;
      }
      fd = tcpFd;
      const connectStatus = socketAddressAction(
        tcpFd,
        server.host,
        server.port,
        server.family,
        false,
      );
      if (connectStatus < 0 && connectStatus !== EINPROGRESS) {
        advanceOrFail(
          connectStatus === ECONNREFUSED ? "ECONNREFUSED" : "EBADRESP",
          false,
        );
        return;
      }
      const frame = new Uint8Array(2 + queryPacket.length);
      frame[0] = (queryPacket.length >>> 8) & 0xff;
      frame[1] = queryPacket.length & 0xff;
      frame.set(queryPacket, 2);
      let writeOffset = 0;
      const chunks: Uint8Array[] = [];
      let receivedBytes = 0;
      let expectedMsgLen = -1;
      const chunkBuf = new Uint8Array(4096);

      const failTcp = (status: number): void => {
        if (status === ECONNREFUSED || status === ECONNRESET)
          advanceOrFail("ECONNREFUSED", false);
        else advanceOrFail("EBADRESP", false);
      };
      const flushWrite = (): boolean => {
        while (writeOffset < frame.length) {
          const written = socketWrite(tcpFd, frame.subarray(writeOffset));
          if (written === EAGAIN) return true;
          if (written < 0) {
            failTcp(written);
            return false;
          }
          writeOffset += written;
        }
        watcher?.update(readReady);
        return true;
      };
      const assembleTcpMessage = (): Uint8Array => {
        const total = new Uint8Array(receivedBytes);
        let pos = 0;
        for (const c of chunks) {
          total.set(c, pos);
          pos += c.length;
        }
        return total;
      };

      let connecting = connectStatus === EINPROGRESS;
      watcher = watch(tcpFd, writeReady, (flags) => {
        if (settled) return;
        if (connecting) {
          const err = socketError(tcpFd);
          if (err === EINPROGRESS || err === EALREADY) return;
          if (err < 0 && err !== EISCONN) {
            failTcp(err);
            return;
          }
          if ((flags & failed) !== 0) {
            failTcp(ECONNREFUSED);
            return;
          }
          connecting = false;
          flushWrite();
          return;
        }
        if ((flags & failed) !== 0) {
          const err = socketError(tcpFd);
          failTcp(err < 0 ? err : ECONNREFUSED);
          return;
        }
        if ((flags & writeReady) !== 0 && writeOffset < frame.length) {
          if (!flushWrite()) return;
        }
        if ((flags & (readReady | peerEOF | hangup)) !== 0) {
          while (!settled) {
            const read = socketRead(tcpFd, chunkBuf);
            if (read === EAGAIN) break;
            if (read < 0) {
              failTcp(read);
              return;
            }
            if (read === 0) {
              advanceOrFail("EBADRESP", false);
              return;
            }
            const copy = chunkBuf.slice(0, read);
            chunks.push(copy);
            receivedBytes += read;
            if (expectedMsgLen < 0 && receivedBytes >= 2) {
              const header = assembleTcpMessage();
              expectedMsgLen = readU16(header, 0);
              if (expectedMsgLen < 12 || expectedMsgLen > MAX_DNS_TCP_BYTES) {
                advanceOrFail("EBADRESP", false);
                return;
              }
            }
            if (expectedMsgLen >= 12 && receivedBytes >= 2 + expectedMsgLen) {
              const all = assembleTcpMessage();
              const msg = all.subarray(2, 2 + expectedMsgLen);
              const parsed = parseDnsResponse(
                msg,
                txid,
                encoded.canonical,
                qtype,
              );
              if (parsed === null || parsed.kind === "truncated") {
                advanceOrFail("EBADRESP", false);
                return;
              }
              if (parsed.kind === "error") {
                if (!parsed.retryable) {
                  finishError(parsed.code, false);
                  return;
                }
                advanceOrFail(parsed.code, false);
                return;
              }
              finishOk(parsed);
              return;
            }
          }
          if ((flags & (peerEOF | hangup)) !== 0 && !settled)
            advanceOrFail("EBADRESP", false);
        }
      });
      if (!connecting) {
        if (!flushWrite() || settled) return;
      }
      timer = setTimeout(() => {
        advanceOrFail("ETIMEOUT", false);
      }, effectiveTimeout);
    };

    const startUdpAttempt = (syncStart: boolean): void => {
      if (settled) return;
      const server = endpoints[attemptIndex % endpoints.length];
      if (server === undefined) {
        finishError("UNKNOWN_ARES_ERROR", syncStart);
        return;
      }
      const txid = nextTransactionId();
      const queryPacket = encodeQueryPacket(txid, encoded.wire, qtype);
      const udpFd = datagramOpen(server.family);
      if (udpFd < 0) {
        advanceOrFail("ECONNREFUSED", syncStart);
        return;
      }
      fd = udpFd;
      const bindHost = server.family === 4 ? "0.0.0.0" : "::";
      const bindStatus = socketAddressAction(
        udpFd,
        bindHost,
        0,
        server.family,
        true,
      );
      if (bindStatus < 0) {
        advanceOrFail("ECONNREFUSED", syncStart);
        return;
      }
      try {
        watcher = watch(udpFd, readReady, (flags) => {
          if (settled) return;
          if ((flags & failed) !== 0) {
            const err = socketError(udpFd);
            advanceOrFail(
              err === ECONNREFUSED ? "ECONNREFUSED" : "EBADRESP",
              false,
            );
            return;
          }
          if ((flags & readReady) !== 0) {
            while (!settled) {
              const raw = datagramRead(udpFd, rxBuf);
              const parts = raw.split("|");
              const size = Number(parts[0]);
              if (size === EAGAIN) break;
              if (size < 0) {
                advanceOrFail(
                  size === ECONNREFUSED ? "ECONNREFUSED" : "EBADRESP",
                  false,
                );
                return;
              }
              const peerFamily = Number(parts[1]);
              const peerAddress = parts[2] ?? "";
              const peerPort = Number(parts[3]);
              if (
                peerFamily !== server.family ||
                peerAddress !== server.canonicalHost ||
                peerPort !== server.port
              )
                continue;
              const parsed = parseDnsResponse(
                rxBuf.subarray(0, size),
                txid,
                encoded.canonical,
                qtype,
              );
              if (parsed === null) continue;
              if (parsed.kind === "truncated") {
                startTcpFallback(server, txid, queryPacket);
                return;
              }
              if (parsed.kind === "error") {
                if (!parsed.retryable) {
                  finishError(parsed.code, false);
                  return;
                }
                advanceOrFail(parsed.code, false);
                return;
              }
              finishOk(parsed);
              return;
            }
          }
        });
      } catch (error) {
        settled = true;
        closeAttempt();
        this.#active.delete(cancelHook);
        throw error;
      }
      const sent = datagramSend(
        udpFd,
        queryPacket,
        server.host,
        server.port,
        server.family,
      );
      if (sent < 0 && sent !== EAGAIN) {
        advanceOrFail(
          sent === ECONNREFUSED ? "ECONNREFUSED" : "EBADRESP",
          syncStart,
        );
        return;
      }
      timer = setTimeout(() => {
        advanceOrFail("ETIMEOUT", false);
      }, effectiveTimeout);
    };

    startUdpAttempt(true);
  }
  queryAddress(
    operation: "queryA" | "queryAAAA",
    host: string,
    ttl: boolean,
    deliver: WireAddressCallback,
  ): void {
    const qtype = operation === "queryA" ? DNS_TYPE_A : DNS_TYPE_AAAA;
    const perfStart = hasPerfObserver("dns") ? perfNow() : -1;
    const perfName = operation === "queryAAAA" ? "queryAaaa" : "queryA";
    this.#query(operation, qtype, host, (error, answer) => {
      if (error !== null) {
        deliver(error);
        return;
      }
      const records = answer?.kind === "ok-address" ? answer.records : [];
      const output = ttl ? records : records.map((record) => record.address);
      if (perfStart >= 0 && hasPerfObserver("dns")) {
        emitPerfEntry(
          "dns",
          perfName,
          perfStart,
          Math.max(0, perfNow() - perfStart),
          { host, ttl, result: output },
        );
      }
      deliver(null, output);
    });
  }
  queryTxt(host: string, deliver: WireTxtCallback): void {
    const perfStart = hasPerfObserver("dns") ? perfNow() : -1;
    this.#query("queryTxt", DNS_TYPE_TXT, host, (error, answer) => {
      if (error !== null) {
        deliver(error);
        return;
      }
      const output = answer?.kind === "ok-txt" ? answer.records : [];
      if (perfStart >= 0 && hasPerfObserver("dns")) {
        emitPerfEntry(
          "dns",
          "queryTxt",
          perfStart,
          Math.max(0, perfNow() - perfStart),
          { host, ttl: false, result: output },
        );
      }
      deliver(null, output);
    });
  }
  queryMx(host: string, deliver: WireMxCallback): void {
    const perfStart = hasPerfObserver("dns") ? perfNow() : -1;
    this.#query("queryMx", DNS_TYPE_MX, host, (error, answer) => {
      if (error !== null) {
        deliver(error);
        return;
      }
      const output = answer?.kind === "ok-mx" ? answer.records : [];
      if (perfStart >= 0 && hasPerfObserver("dns")) {
        emitPerfEntry(
          "dns",
          "queryMx",
          perfStart,
          Math.max(0, perfNow() - perfStart),
          { host, ttl: false, result: output },
        );
      }
      deliver(null, output);
    });
  }
  queryAddressPromise(
    operation: "queryA" | "queryAAAA",
    host: string,
    ttl: boolean,
  ): Promise<string[] | RecordWithTtl[]> {
    return new Promise<string[] | RecordWithTtl[]>((resolve, reject) => {
      this.queryAddress(operation, host, ttl, (error, records) => {
        if (error !== null) reject(error);
        else resolve(records ?? []);
      });
    });
  }
  queryAddressesPromise(
    operation: "queryA" | "queryAAAA",
    host: string,
  ): Promise<string[]> {
    return new Promise<string[]>((resolve, reject) => {
      this.queryAddress(operation, host, false, (error, records) => {
        if (error !== null) reject(error);
        else {
          const out: string[] = [];
          if (records !== undefined) {
            for (const entry of records)
              if (typeof entry === "string") out.push(entry);
          }
          resolve(out);
        }
      });
    });
  }
  queryTxtPromise(host: string): Promise<string[][]> {
    return new Promise<string[][]>((resolve, reject) => {
      this.queryTxt(host, (error, records) => {
        if (error !== null) reject(error);
        else resolve(records ?? []);
      });
    });
  }
  queryMxPromise(host: string): Promise<MxRecord[]> {
    return new Promise<MxRecord[]>((resolve, reject) => {
      this.queryMx(host, (error, records) => {
        if (error !== null) reject(error);
        else resolve(records ?? []);
      });
    });
  }
}

export const defaultWireResolver = new WireResolver(undefined, true);
