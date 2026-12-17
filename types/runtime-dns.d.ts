declare module "node:dns" {
  export const ADDRCONFIG: number;
  export const V4MAPPED: number;
  export const ALL: number;
  export type ResultOrder = "verbatim" | "ipv4first" | "ipv6first";
  export interface LookupOptions {
    family?: 0 | 4 | 6 | "IPv4" | "IPv6";
    all?: boolean;
    hints?: number;
    verbatim?: boolean;
    order?: ResultOrder;
  }
  export interface LookupAddress {
    address: string;
    family: number;
  }
  export interface ResolveOptions {
    ttl?: boolean;
  }
  export interface ResolveWithTtlOptions extends ResolveOptions {
    ttl: true;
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
  export interface ResolverOptions {
    timeout?: number;
    tries?: number;
  }
  type Single = (
    error: Error | null,
    address: string | null,
    family: number,
  ) => void;
  type Multiple = (error: Error | null, addresses: LookupAddress[]) => void;
  type Records = (error: Error | null, addresses: string[]) => void;
  type TtlRecords = (error: Error | null, addresses: RecordWithTtl[]) => void;
  type AddressRecords = (
    error: Error | null,
    addresses: string[] | RecordWithTtl[],
  ) => void;
  type MxRecords = (error: Error | null, addresses: MxRecord[]) => void;
  type TxtRecords = (error: Error | null, addresses: string[][]) => void;
  type AnyResolveRecords = (
    error: Error | null,
    addresses: string[] | string[][] | MxRecord[],
  ) => void;
  export function lookup(hostname: string, callback: Single): void;
  export function lookup(
    hostname: string,
    options: 0 | 4 | 6 | (LookupOptions & { all?: false }),
    callback: Single,
  ): void;
  export function lookup(
    hostname: string,
    options: LookupOptions & { all: true },
    callback: Multiple,
  ): void;
  export function lookupService(
    address: string,
    port: number,
    callback: (error: Error | null, hostname: string, service: string) => void,
  ): void;
  export function setDefaultResultOrder(order: ResultOrder): void;
  export function getDefaultResultOrder(): ResultOrder;
  export function getServers(): string[];
  export function setServers(servers: string[]): void;
  export function resolve(hostname: string, callback: Records): void;
  export function resolve(
    hostname: string,
    rrtype: "A" | "AAAA",
    callback: Records,
  ): void;
  export function resolve(
    hostname: string,
    rrtype: "MX",
    callback: MxRecords,
  ): void;
  export function resolve(
    hostname: string,
    rrtype: "TXT",
    callback: TxtRecords,
  ): void;
  export function resolve(
    hostname: string,
    rrtype: string,
    callback: AnyResolveRecords,
  ): void;
  export function resolve4(hostname: string, callback: Records): void;
  export function resolve4(
    hostname: string,
    options: ResolveWithTtlOptions,
    callback: TtlRecords,
  ): void;
  export function resolve4(
    hostname: string,
    options: ResolveOptions,
    callback: AddressRecords,
  ): void;
  export function resolve6(hostname: string, callback: Records): void;
  export function resolve6(
    hostname: string,
    options: ResolveWithTtlOptions,
    callback: TtlRecords,
  ): void;
  export function resolve6(
    hostname: string,
    options: ResolveOptions,
    callback: AddressRecords,
  ): void;
  export function reverse(ip: string, callback: Records): void;
  export function resolveAny(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolveCaa(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolveCname(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolveMx(hostname: string, callback: MxRecords): void;
  export function resolveNaptr(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolveNs(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolvePtr(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolveSoa(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolveSrv(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export function resolveTxt(hostname: string, callback: TxtRecords): void;
  export function resolveTlsa(
    hostname: string,
    callback: (error: Error | null, records: unknown) => void,
  ): void;
  export class Resolver {
    constructor(options?: ResolverOptions);
    resolveAny: typeof resolveAny;
    resolveCaa: typeof resolveCaa;
    resolveCname: typeof resolveCname;
    resolveMx: typeof resolveMx;
    resolveNaptr: typeof resolveNaptr;
    resolveNs: typeof resolveNs;
    resolvePtr: typeof resolvePtr;
    resolveSoa: typeof resolveSoa;
    resolveSrv: typeof resolveSrv;
    resolveTxt: typeof resolveTxt;
    resolveTlsa: typeof resolveTlsa;
    getServers(): string[];
    setServers(servers: string[]): void;
    cancel(): void;
    resolve: typeof resolve;
    resolve4: typeof resolve4;
    resolve6: typeof resolve6;
    reverse: typeof reverse;
  }
  export const NODATA: "ENODATA";
  export const FORMERR: "EFORMERR";
  export const SERVFAIL: "ESERVFAIL";
  export const NOTFOUND: "ENOTFOUND";
  export const NOTIMP: "ENOTIMP";
  export const REFUSED: "EREFUSED";
  export const BADQUERY: "EBADQUERY";
  export const BADNAME: "EBADNAME";
  export const BADFAMILY: "EBADFAMILY";
  export const BADRESP: "EBADRESP";
  export const CONNREFUSED: "ECONNREFUSED";
  export const TIMEOUT: "ETIMEOUT";
  export const EOF: "EOF";
  export const FILE: "EFILE";
  export const NOMEM: "ENOMEM";
  export const DESTRUCTION: "EDESTRUCTION";
  export const BADSTR: "EBADSTR";
  export const BADFLAGS: "EBADFLAGS";
  export const NONAME: "ENONAME";
  export const BADHINTS: "EBADHINTS";
  export const NOTINITIALIZED: "ENOTINITIALIZED";
  export const LOADIPHLPAPI: "ELOADIPHLPAPI";
  export const ADDRGETNETWORKPARAMS: "EADDRGETNETWORKPARAMS";
  export const CANCELLED: "ECANCELLED";
  export const promises: Omit<typeof import("node:dns/promises"), "default">;
  const dns: Omit<typeof import("node:dns"), "default">;
  export default dns;
}
declare module "node:dns/promises" {
  import type {
    LookupOptions,
    LookupAddress,
    MxRecord,
    ResolveOptions,
    ResolveWithTtlOptions,
    RecordWithTtl,
    ResolverOptions,
  } from "node:dns";
  export type {
    MxRecord,
    ResolveOptions,
    ResolveWithTtlOptions,
    RecordWithTtl,
    ResolverOptions,
  };
  export {
    ADDRCONFIG,
    V4MAPPED,
    ALL,
    getDefaultResultOrder,
    setDefaultResultOrder,
    getServers,
    setServers,
  } from "node:dns";
  export function lookup(
    hostname: string,
    options?: 0 | 4 | 6 | (LookupOptions & { all?: false }),
  ): Promise<LookupAddress>;
  export function lookup(
    hostname: string,
    options: LookupOptions & { all: true },
  ): Promise<LookupAddress[]>;
  export function lookup(
    hostname: string,
    options: LookupOptions,
  ): Promise<LookupAddress | LookupAddress[]>;
  export function lookupService(
    address: string,
    port: number,
  ): Promise<{ hostname: string; service: string }>;
  export function resolve(hostname: string): Promise<string[]>;
  export function resolve(
    hostname: string,
    rrtype: "A" | "AAAA",
  ): Promise<string[]>;
  export function resolve(hostname: string, rrtype: "MX"): Promise<MxRecord[]>;
  export function resolve(hostname: string, rrtype: "TXT"): Promise<string[][]>;
  export function resolve(
    hostname: string,
    rrtype?: string,
  ): Promise<string[] | string[][] | MxRecord[]>;
  export function resolve4(hostname: string): Promise<string[]>;
  export function resolve4(
    hostname: string,
    options: ResolveWithTtlOptions,
  ): Promise<RecordWithTtl[]>;
  export function resolve4(
    hostname: string,
    options?: ResolveOptions,
  ): Promise<string[] | RecordWithTtl[]>;
  export function resolve6(hostname: string): Promise<string[]>;
  export function resolve6(
    hostname: string,
    options: ResolveWithTtlOptions,
  ): Promise<RecordWithTtl[]>;
  export function resolve6(
    hostname: string,
    options?: ResolveOptions,
  ): Promise<string[] | RecordWithTtl[]>;
  export function reverse(ip: string): Promise<string[]>;
  export function resolveAny(hostname: string): Promise<unknown>;
  export function resolveCaa(hostname: string): Promise<unknown>;
  export function resolveCname(hostname: string): Promise<unknown>;
  export function resolveMx(hostname: string): Promise<MxRecord[]>;
  export function resolveNaptr(hostname: string): Promise<unknown>;
  export function resolveNs(hostname: string): Promise<unknown>;
  export function resolvePtr(hostname: string): Promise<unknown>;
  export function resolveSoa(hostname: string): Promise<unknown>;
  export function resolveSrv(hostname: string): Promise<unknown>;
  export function resolveTxt(hostname: string): Promise<string[][]>;
  export function resolveTlsa(hostname: string): Promise<unknown>;
  export class Resolver {
    constructor(options?: ResolverOptions);
    resolveAny: typeof resolveAny;
    resolveCaa: typeof resolveCaa;
    resolveCname: typeof resolveCname;
    resolveMx: typeof resolveMx;
    resolveNaptr: typeof resolveNaptr;
    resolveNs: typeof resolveNs;
    resolvePtr: typeof resolvePtr;
    resolveSoa: typeof resolveSoa;
    resolveSrv: typeof resolveSrv;
    resolveTxt: typeof resolveTxt;
    resolveTlsa: typeof resolveTlsa;
    getServers(): string[];
    setServers(servers: string[]): void;
    cancel(): void;
    resolve: typeof resolve;
    resolve4: typeof resolve4;
    resolve6: typeof resolve6;
    reverse: typeof reverse;
  }
  export const NODATA: "ENODATA";
  export const FORMERR: "EFORMERR";
  export const SERVFAIL: "ESERVFAIL";
  export const NOTFOUND: "ENOTFOUND";
  export const NOTIMP: "ENOTIMP";
  export const REFUSED: "EREFUSED";
  export const BADQUERY: "EBADQUERY";
  export const BADNAME: "EBADNAME";
  export const BADFAMILY: "EBADFAMILY";
  export const BADRESP: "EBADRESP";
  export const CONNREFUSED: "ECONNREFUSED";
  export const TIMEOUT: "ETIMEOUT";
  export const EOF: "EOF";
  export const FILE: "EFILE";
  export const NOMEM: "ENOMEM";
  export const DESTRUCTION: "EDESTRUCTION";
  export const BADSTR: "EBADSTR";
  export const BADFLAGS: "EBADFLAGS";
  export const NONAME: "ENONAME";
  export const BADHINTS: "EBADHINTS";
  export const NOTINITIALIZED: "ENOTINITIALIZED";
  export const LOADIPHLPAPI: "ELOADIPHLPAPI";
  export const ADDRGETNETWORKPARAMS: "EADDRGETNETWORKPARAMS";
  export const CANCELLED: "ECANCELLED";
  const promises: Omit<typeof import("node:dns/promises"), "default">;
  export default promises;
}
