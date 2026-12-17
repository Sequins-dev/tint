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
  type Address,
  type Service,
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
} from "./dns-core.ts";
import { schedulingFunction } from "./scheduling.ts";
import promises from "./dns-promises.ts";
import { invalidArgument } from "./coded-errors.ts";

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
  promises,
};
type Callback = (...args: unknown[]) => unknown;
function callback(value: unknown): Callback {
  if (typeof value !== "function")
    throw invalidArgument("callback", "a function", value);
  return (...args): unknown => value(...args);
}
type Completion<T> = (error: unknown, result: T) => void;
/** Starts a resolver request so that a result produced before `start`
 * returns (an IP literal, or resolution without a blocking pool) still
 * arrives on a later tick, as Node's `process.nextTick` delivery does. */
function resolveAsynchronously<T>(
  start: (done: Completion<T>) => void,
  complete: Completion<T>,
): void {
  let returned = false;
  start((error, result) => {
    if (returned) {
      complete(error, result);
      return;
    }
    const finish = (): void => complete(error, result);
    const nextTick = schedulingFunction("nextTick");
    if (typeof nextTick === "function") nextTick(finish);
    else netTurn(finish);
  });
  returned = true;
}
export function lookup(
  hostname: string,
  options?: unknown,
  done?: Callback,
): void {
  const host = checkedHostname(hostname);
  const deliver = callback(typeof options === "function" ? options : done);
  const config = lookupOptions(
    typeof options === "function" ? undefined : options,
    true,
  );
  if (host === "") throw emptyHostnameError();
  function complete(error: unknown, addresses: Address[]): void {
    if (error !== null) {
      deliver(error);
      return;
    }
    if (config.all) deliver(null, addresses);
    else deliver(null, addresses[0]?.address, addresses[0]?.family);
  }
  resolveAsynchronously<Address[]>(
    (resolved) =>
      findAddresses(
        host,
        config.family,
        config.hints,
        config.order,
        resolved,
        config.all,
      ),
    complete,
  );
}
export function lookupService(
  address: string,
  port: number,
  done: Callback,
): void {
  if (arguments.length !== 3)
    throw Object.assign(new TypeError("Missing address, port or callback"), {
      code: "ERR_MISSING_ARGS",
    });
  const number = checkedService(address, port);
  const deliver = callback(done);
  resolveAsynchronously<Service>(
    (resolved) => findService(address, number, true, resolved),
    (error, result) => {
      if (error !== null) deliver(error);
      else deliver(null, result.hostname, result.service);
    },
  );
}
function wire(operation: string, host: string, done: unknown): void {
  const name = checkedWireHostname(host);
  const deliver = callback(done);
  netTurn(() => {
    deliver(wireUnavailable(operation, name));
  });
}
function resolveWith(
  wireResolver: WireResolver,
  host: string,
  rrtype: unknown,
  done?: Callback,
): void {
  const name = checkedWireHostname(host);
  const deliver = callback(typeof rrtype === "function" ? rrtype : done);
  const type = checkedRrtype(typeof rrtype === "function" ? "A" : rrtype);
  if (type === "A") {
    wireResolver.queryAddress("queryA", name, false, deliver);
    return;
  }
  if (type === "AAAA") {
    wireResolver.queryAddress("queryAAAA", name, false, deliver);
    return;
  }
  if (type === "TXT") {
    wireResolver.queryTxt(name, deliver);
    return;
  }
  if (type === "MX") {
    wireResolver.queryMx(name, deliver);
    return;
  }
  netTurn(() => {
    deliver(wireUnavailable("query" + type, name));
  });
}
function resolveAddressWith(
  wireResolver: WireResolver,
  operation: "queryA" | "queryAAAA",
  host: string,
  options: unknown,
  done?: Callback,
): void {
  const name = checkedWireHostname(host);
  const hasCallback = typeof options === "function";
  const deliver = callback(hasCallback ? options : done);
  const ttl = hasCallback ? false : readTtlOption(options);
  wireResolver.queryAddress(operation, name, ttl, deliver);
}
function resolveTxtWith(
  wireResolver: WireResolver,
  host: string,
  done: unknown,
): void {
  const name = checkedWireHostname(host);
  const deliver = callback(done);
  wireResolver.queryTxt(name, deliver);
}
function resolveMxWith(
  wireResolver: WireResolver,
  host: string,
  done: unknown,
): void {
  const name = checkedWireHostname(host);
  const deliver = callback(done);
  wireResolver.queryMx(name, deliver);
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
  resolve(host: string, rrtype: unknown, done?: Callback): void {
    resolveWith(this.#wire, host, rrtype, done);
  }
  resolve4(host: string, options: unknown, done?: Callback): void {
    resolveAddressWith(this.#wire, "queryA", host, options, done);
  }
  resolve6(host: string, options: unknown, done?: Callback): void {
    resolveAddressWith(this.#wire, "queryAAAA", host, options, done);
  }
  resolveAny(host: string, done: Callback): void {
    resolveAny(host, done);
  }
  resolveCaa(host: string, done: Callback): void {
    resolveCaa(host, done);
  }
  resolveCname(host: string, done: Callback): void {
    resolveCname(host, done);
  }
  resolveMx(host: string, done: Callback): void {
    resolveMxWith(this.#wire, host, done);
  }
  resolveNaptr(host: string, done: Callback): void {
    resolveNaptr(host, done);
  }
  resolveNs(host: string, done: Callback): void {
    resolveNs(host, done);
  }
  resolvePtr(host: string, done: Callback): void {
    resolvePtr(host, done);
  }
  resolveSoa(host: string, done: Callback): void {
    resolveSoa(host, done);
  }
  resolveSrv(host: string, done: Callback): void {
    resolveSrv(host, done);
  }
  resolveTxt(host: string, done: Callback): void {
    resolveTxtWith(this.#wire, host, done);
  }
  resolveTlsa(host: string, done: Callback): void {
    resolveTlsa(host, done);
  }
  reverse(host: string, done: Callback): void {
    wire("getHostByAddr", host, done);
  }
}
export function resolve(host: string, rrtype: unknown, done?: Callback): void {
  resolveWith(defaultWireResolver, host, rrtype, done);
}
export function resolve4(
  host: string,
  options: unknown,
  done?: Callback,
): void {
  resolveAddressWith(defaultWireResolver, "queryA", host, options, done);
}
export function resolve6(
  host: string,
  options: unknown,
  done?: Callback,
): void {
  resolveAddressWith(defaultWireResolver, "queryAAAA", host, options, done);
}
export function reverse(host: string, done: Callback): void {
  wire("getHostByAddr", host, done);
}
export function resolveAny(host: string, done: Callback): void {
  wire("queryANY", host, done);
}
export function resolveCaa(host: string, done: Callback): void {
  wire("queryCAA", host, done);
}
export function resolveCname(host: string, done: Callback): void {
  wire("queryCNAME", host, done);
}
export function resolveMx(host: string, done: Callback): void {
  resolveMxWith(defaultWireResolver, host, done);
}
export function resolveNaptr(host: string, done: Callback): void {
  wire("queryNAPTR", host, done);
}
export function resolveNs(host: string, done: Callback): void {
  wire("queryNS", host, done);
}
export function resolvePtr(host: string, done: Callback): void {
  wire("queryPTR", host, done);
}
export function resolveSoa(host: string, done: Callback): void {
  wire("querySOA", host, done);
}
export function resolveSrv(host: string, done: Callback): void {
  wire("querySRV", host, done);
}
export function resolveTxt(host: string, done: Callback): void {
  resolveTxtWith(defaultWireResolver, host, done);
}
export function resolveTlsa(host: string, done: Callback): void {
  wire("queryTLSA", host, done);
}
const dns = {
  lookup,
  lookupService,
  promises,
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
export { dns as default };
