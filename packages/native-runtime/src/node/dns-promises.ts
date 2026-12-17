import {
  ADDRCONFIG,
  V4MAPPED,
  ALL,
  NODATA,
  FORMERR,
  SERVFAIL,
  NOTFOUND,
  NOTIMP,
  REFUSED,
  BADQUERY,
  BADNAME,
  BADFAMILY,
  BADRESP,
  CONNREFUSED,
  TIMEOUT,
  EOF,
  FILE,
  NOMEM,
  DESTRUCTION,
  BADSTR,
  BADFLAGS,
  NONAME,
  BADHINTS,
  NOTINITIALIZED,
  LOADIPHLPAPI,
  ADDRGETNETWORKPARAMS,
  CANCELLED,
  checkedHostname,
  checkedWireHostname,
  checkedRrtype,
  readTtlOption,
  lookupOptions,
  emptyHostnameError,
  findAddresses,
  lookupMissing,
  checkedService,
  findService,
  getDefaultResultOrder,
  setDefaultResultOrder,
  getServers,
  setServers,
  netTurn,
  wireUnavailable,
  WireResolver,
  defaultWireResolver,
  type Address,
  type MxRecord,
  type RecordWithTtl,
  type Service,
} from "./dns-core.ts";

export {
  ADDRCONFIG,
  V4MAPPED,
  ALL,
  NODATA,
  FORMERR,
  SERVFAIL,
  NOTFOUND,
  NOTIMP,
  REFUSED,
  BADQUERY,
  BADNAME,
  BADFAMILY,
  BADRESP,
  CONNREFUSED,
  TIMEOUT,
  EOF,
  FILE,
  NOMEM,
  DESTRUCTION,
  BADSTR,
  BADFLAGS,
  NONAME,
  BADHINTS,
  NOTINITIALIZED,
  LOADIPHLPAPI,
  ADDRGETNETWORKPARAMS,
  CANCELLED,
  getDefaultResultOrder,
  setDefaultResultOrder,
  getServers,
  setServers,
};
function turn<T>(run: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    netTurn(() => {
      try {
        resolve(run());
      } catch (error) {
        reject(error);
      }
    });
  });
}
export function lookup(
  hostname: string,
  options?: unknown,
): Promise<Address | Address[]> {
  const host = checkedHostname(hostname);
  const config = lookupOptions(options, false);
  return new Promise<Address | Address[]>((resolve, reject) => {
    if (host === "") {
      reject(emptyHostnameError());
      return;
    }
    findAddresses(
      host,
      config.family,
      config.hints,
      config.order,
      (error, addresses) => {
        const first = addresses[0];
        if (error !== null || first === undefined)
          reject(error ?? lookupMissing(host));
        else resolve(config.all ? addresses : first);
      },
      config.all,
    );
  });
}
export function lookupService(address: string, port: number): Promise<Service> {
  if (arguments.length !== 2)
    throw Object.assign(new TypeError("Missing address or port"), {
      code: "ERR_MISSING_ARGS",
    });
  const number = checkedService(address, port);
  return new Promise<Service>((resolve, reject) => {
    findService(address, number, false, (error, service) => {
      if (error !== null) reject(error);
      else resolve(service);
    });
  });
}
function wire(operation: string, host: string): Promise<never> {
  const name = checkedWireHostname(host);
  return turn(() => {
    throw wireUnavailable(operation, name);
  });
}
function resolveWith(
  wireResolver: WireResolver,
  host: string,
  rrtype: unknown = "A",
): Promise<string[] | string[][] | MxRecord[]> {
  const name = checkedWireHostname(host);
  const type = checkedRrtype(rrtype);
  if (type === "A") return wireResolver.queryAddressesPromise("queryA", name);
  if (type === "AAAA")
    return wireResolver.queryAddressesPromise("queryAAAA", name);
  if (type === "TXT") return wireResolver.queryTxtPromise(name);
  if (type === "MX") return wireResolver.queryMxPromise(name);
  return turn(() => {
    throw wireUnavailable("query" + type, name);
  });
}
function resolveAddressWith(
  wireResolver: WireResolver,
  operation: "queryA" | "queryAAAA",
  host: string,
  options?: unknown,
): Promise<string[] | RecordWithTtl[]> {
  const name = checkedWireHostname(host);
  const ttl = readTtlOption(options);
  return wireResolver.queryAddressPromise(operation, name, ttl);
}
function resolveTxtWith(
  wireResolver: WireResolver,
  host: string,
): Promise<string[][]> {
  const name = checkedWireHostname(host);
  return wireResolver.queryTxtPromise(name);
}
function resolveMxWith(
  wireResolver: WireResolver,
  host: string,
): Promise<MxRecord[]> {
  const name = checkedWireHostname(host);
  return wireResolver.queryMxPromise(name);
}
export class Resolver {
  readonly #wire: WireResolver;
  constructor(options?: unknown) {
    this.#wire = new WireResolver(options);
  }
  getServers(): string[] {
    return this.#wire.getServers();
  }
  setServers(servers: string[]): void {
    this.#wire.setServers(servers);
  }
  cancel(): void {
    this.#wire.cancel();
  }
  resolve(
    host: string,
    rrtype: string = "A",
  ): Promise<string[] | string[][] | MxRecord[]> {
    return resolveWith(this.#wire, host, rrtype);
  }
  resolve4(
    host: string,
    options?: unknown,
  ): Promise<string[] | RecordWithTtl[]> {
    return resolveAddressWith(this.#wire, "queryA", host, options);
  }
  resolve6(
    host: string,
    options?: unknown,
  ): Promise<string[] | RecordWithTtl[]> {
    return resolveAddressWith(this.#wire, "queryAAAA", host, options);
  }
  resolveAny(host: string): Promise<never> {
    return resolveAny(host);
  }
  resolveCaa(host: string): Promise<never> {
    return resolveCaa(host);
  }
  resolveCname(host: string): Promise<never> {
    return resolveCname(host);
  }
  resolveMx(host: string): Promise<MxRecord[]> {
    return resolveMxWith(this.#wire, host);
  }
  resolveNaptr(host: string): Promise<never> {
    return resolveNaptr(host);
  }
  resolveNs(host: string): Promise<never> {
    return resolveNs(host);
  }
  resolvePtr(host: string): Promise<never> {
    return resolvePtr(host);
  }
  resolveSoa(host: string): Promise<never> {
    return resolveSoa(host);
  }
  resolveSrv(host: string): Promise<never> {
    return resolveSrv(host);
  }
  resolveTxt(host: string): Promise<string[][]> {
    return resolveTxtWith(this.#wire, host);
  }
  resolveTlsa(host: string): Promise<never> {
    return resolveTlsa(host);
  }
  reverse(host: string): Promise<never> {
    return wire("getHostByAddr", host);
  }
}
export function resolve(
  host: string,
  rrtype: string = "A",
): Promise<string[] | string[][] | MxRecord[]> {
  return resolveWith(defaultWireResolver, host, rrtype);
}
export function resolve4(
  host: string,
  options?: unknown,
): Promise<string[] | RecordWithTtl[]> {
  return resolveAddressWith(defaultWireResolver, "queryA", host, options);
}
export function resolve6(
  host: string,
  options?: unknown,
): Promise<string[] | RecordWithTtl[]> {
  return resolveAddressWith(defaultWireResolver, "queryAAAA", host, options);
}
export function reverse(host: string): Promise<never> {
  return wire("getHostByAddr", host);
}
export function resolveAny(host: string): Promise<never> {
  return wire("queryANY", host);
}
export function resolveCaa(host: string): Promise<never> {
  return wire("queryCAA", host);
}
export function resolveCname(host: string): Promise<never> {
  return wire("queryCNAME", host);
}
export function resolveMx(host: string): Promise<MxRecord[]> {
  return resolveMxWith(defaultWireResolver, host);
}
export function resolveNaptr(host: string): Promise<never> {
  return wire("queryNAPTR", host);
}
export function resolveNs(host: string): Promise<never> {
  return wire("queryNS", host);
}
export function resolvePtr(host: string): Promise<never> {
  return wire("queryPTR", host);
}
export function resolveSoa(host: string): Promise<never> {
  return wire("querySOA", host);
}
export function resolveSrv(host: string): Promise<never> {
  return wire("querySRV", host);
}
export function resolveTxt(host: string): Promise<string[][]> {
  return resolveTxtWith(defaultWireResolver, host);
}
export function resolveTlsa(host: string): Promise<never> {
  return wire("queryTLSA", host);
}
const promises = {
  lookup,
  lookupService,
  ADDRCONFIG,
  V4MAPPED,
  ALL,
  NODATA,
  FORMERR,
  SERVFAIL,
  NOTFOUND,
  NOTIMP,
  REFUSED,
  BADQUERY,
  BADNAME,
  BADFAMILY,
  BADRESP,
  CONNREFUSED,
  TIMEOUT,
  EOF,
  FILE,
  NOMEM,
  DESTRUCTION,
  BADSTR,
  BADFLAGS,
  NONAME,
  BADHINTS,
  NOTINITIALIZED,
  LOADIPHLPAPI,
  ADDRGETNETWORKPARAMS,
  CANCELLED,
  Resolver,
  getServers,
  setServers,
  getDefaultResultOrder,
  setDefaultResultOrder,
  resolve,
  resolve4,
  resolve6,
  reverse,
  resolveAny,
  resolveCaa,
  resolveCname,
  resolveMx,
  resolveNaptr,
  resolveNs,
  resolvePtr,
  resolveSoa,
  resolveSrv,
  resolveTxt,
  resolveTlsa,
};
export { promises as default };
