import {
  ADDRCONFIG,
  V4MAPPED,
  ALL,
  checkedHostname,
  lookupOptions,
  resolveLookup,
  checkedService,
  findService,
  getDefaultResultOrder,
  setDefaultResultOrder,
  getServers,
  setServers,
  validatedServers,
  netTurn,
  wireUnavailable,
  type Address,
  type Service,
} from "./dns-core.ts";

export {
  ADDRCONFIG,
  V4MAPPED,
  ALL,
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
export async function lookup(
  hostname: string,
  options?: unknown,
): Promise<Address | Address[] | { address: null; family: number }> {
  const host = checkedHostname(hostname);
  const config = lookupOptions(options);
  return turn(() => {
    const addresses = resolveLookup(host, config);
    if (config.all) return addresses;
    return (
      addresses[0] ?? { address: null, family: config.family === 6 ? 6 : 4 }
    );
  });
}
export async function lookupService(
  address: string,
  port: number,
): Promise<Service> {
  const number = checkedService(address, port);
  return turn(() => findService(address, number));
}
async function wire(operation: string, host: string): Promise<never> {
  throw wireUnavailable(operation, checkedHostname(host));
}
export class Resolver {
  #servers: string[] = getServers();
  getServers(): string[] {
    return this.#servers.slice();
  }
  setServers(servers: string[]): void {
    this.#servers = validatedServers(servers);
  }
  cancel(): void {}
  resolve(host: string, rrtype: string = "A"): Promise<never> {
    return wire("query" + rrtype, host);
  }
  resolve4(host: string): Promise<never> {
    return wire("queryA", host);
  }
  resolve6(host: string): Promise<never> {
    return wire("queryAAAA", host);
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
  resolveMx(host: string): Promise<never> {
    return resolveMx(host);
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
  resolveTxt(host: string): Promise<never> {
    return resolveTxt(host);
  }
  resolveTlsa(host: string): Promise<never> {
    return resolveTlsa(host);
  }
  reverse(host: string): Promise<never> {
    return wire("getHostByAddr", host);
  }
}
export function resolve(host: string, rrtype: string = "A"): Promise<never> {
  return wire("query" + rrtype, host);
}
export function resolve4(host: string): Promise<never> {
  return wire("queryA", host);
}
export function resolve6(host: string): Promise<never> {
  return wire("queryAAAA", host);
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
export function resolveMx(host: string): Promise<never> {
  return wire("queryMX", host);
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
export function resolveTxt(host: string): Promise<never> {
  return wire("queryTXT", host);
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
