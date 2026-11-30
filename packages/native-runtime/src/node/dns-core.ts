import { invalidArgument, codedError } from "./coded-errors.ts";
import { schedulingFunction } from "./scheduling.ts";
import {
  ipVersion,
  networkNumber,
  lookupAddresses,
  lookupAddressService,
} from "./net-host.ts";
import { readFileSync } from "./fs-sync.ts";

export const ADDRCONFIG: number = networkNumber("ADDRCONFIG");
export const V4MAPPED: number = networkNumber("V4MAPPED");
export const ALL: number = networkNumber("ALL");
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
export function lookupOptions(value: unknown): LookupOptions {
  let family: unknown = 0,
    hints: unknown = 0,
    all: unknown = false;
  let requested: unknown = order;
  if (typeof value === "number") family = value;
  else if (value !== undefined && value !== null) {
    if (typeof value !== "object")
      throw invalidArgument("options", "an object or number", value);
    family = Reflect.get(value, "family") ?? 0;
    hints = Reflect.get(value, "hints") ?? 0;
    all = Reflect.get(value, "all") ?? false;
    const verbatim: unknown = Reflect.get(value, "verbatim");
    if (verbatim !== undefined && typeof verbatim !== "boolean")
      throw invalidArgument("options.verbatim", "a boolean", verbatim);
    if (verbatim !== undefined) requested = verbatim ? "verbatim" : "ipv4first";
    requested = Reflect.get(value, "order") ?? requested;
  }
  if (family === "IPv4") family = 4;
  if (family === "IPv6") family = 6;
  if (family !== 0 && family !== 4 && family !== 6)
    throw codedError(
      new TypeError("Invalid address family"),
      "ERR_INVALID_ARG_VALUE",
    );
  if (
    typeof hints !== "number" ||
    !Number.isInteger(hints) ||
    hints < 0 ||
    hints > (ADDRCONFIG | V4MAPPED | ALL) ||
    (hints & ~(ADDRCONFIG | V4MAPPED | ALL)) !== 0
  )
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
  return { family, hints, all, order: requested };
}
export function checkedHostname(value: unknown): string {
  if (value === undefined || value === null || value === false || value === 0)
    return "";
  if (typeof value !== "string")
    throw invalidArgument("hostname", "a string", value);
  return value;
}
export function findAddresses(
  host: string,
  family: number,
  hints: number,
  resultOrder: ResultOrder,
): Address[] {
  if (host === "") return [];
  const numeric = ipVersion(host);
  if (numeric !== 0) return [{ address: host, family: numeric }];
  if (host.includes("\0")) throw lookupMissing(host);
  const result: Address[] = [];
  const seen = new Set<string>();
  const raw = lookupAddresses(host, family, hints);
  for (const line of raw.split("\n")) {
    if (line === "") continue;
    const [ip, address] = line.split("|");
    if (address !== undefined && !seen.has(address)) {
      result.push({ address, family: Number(ip) });
      seen.add(address);
    }
  }
  if (result.length === 0) throw lookupMissing(host);
  const preferred =
    resultOrder === "ipv4first" ? 4 : resultOrder === "ipv6first" ? 6 : 0;
  if (preferred !== 0)
    result.sort(
      (a, b) => Number(b.family === preferred) - Number(a.family === preferred),
    );
  return result;
}
function lookupMissing(host: string): Error {
  return Object.assign(new Error("getaddrinfo ENOTFOUND " + host), {
    code: "ENOTFOUND",
    syscall: "getaddrinfo",
    hostname: host,
  });
}
export function resolveLookup(host: string, options: LookupOptions): Address[] {
  try {
    return findAddresses(host, options.family, options.hints, options.order);
  } catch (error) {
    if (error instanceof Error)
      throw Object.assign(error, { syscall: "getaddrinfo", hostname: host });
    throw error;
  }
}
export function checkedService(address: unknown, port: unknown): number {
  if (typeof address !== "string" || ipVersion(address) === 0)
    throw invalidArgument("address", "an IP address", address);
  const number = Number(port);
  if (
    !Number.isInteger(number) ||
    number < 0 ||
    number > 65535 ||
    port === null ||
    port === ""
  )
    throw codedError(new RangeError("Invalid port"), "ERR_OUT_OF_RANGE");
  return number;
}
export function findService(address: string, port: number): Service {
  try {
    const [hostname, service] = lookupAddressService(
      address,
      port,
      ipVersion(address),
    ).split("\n");
    return { hostname: hostname ?? "", service: service ?? "" };
  } catch (error) {
    if (error instanceof Error)
      throw Object.assign(error, { syscall: "getnameinfo", hostname: address });
    throw error;
  }
}
function systemServers(): string[] {
  const servers: string[] = [];
  try {
    const data = readFileSync("/etc/resolv.conf", "utf8");
    if (typeof data !== "string") return servers;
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
