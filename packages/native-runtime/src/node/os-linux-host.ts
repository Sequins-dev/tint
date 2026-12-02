import { dlsym, TARGET_AAPCS64 } from "tint:c/dl";

/** `node:os` on Linux (docs/native-ffi.md, "Foreign memory"):
 * `userInfo()`, `networkInterfaces()` and `loadavg()` following Node's C++
 * bindings and libuv's Linux code (uv_os_get_passwd, uv_interface_addresses
 * in linux.c, uv_loadavg), over glibc through `tint:c/linux-os`. Shared
 * shaping and formatting are `os.ts`'s.
 *
 * getpwuid_r fills a struct passwd whose string members point into the
 * caller's buffer, and getifaddrs returns a linked list of records and
 * sockaddrs that C allocates; both are read through `tint:ffi/unsafe`
 * views at the addresses C hands back. The passwd record and its buffer
 * live in external storage, because reading the strings allocates (a
 * collection may then run) while C's pointers into them are still in use.
 * `tint:c/linux-os` has no darwin-arm64 image, so this module fails at
 * resolution on Darwin (UNDECLARED_IMPORT) instead of misreading BSD
 * records; `os-darwin.ts` is Darwin's. */
import {
  passwd,
  PasswdResult,
  InterfaceList,
  geteuid,
  getpwuid_r,
  sockaddr,
  sockaddr_in,
  sockaddr_in6,
  sockaddr_ll,
  ifaddrs,
  getifaddrs,
  freeifaddrs,
  LoadAverages,
  getloadavg,
} from "tint:c/linux-os";
import { allocate, release, address, type View } from "tint:ffi";
import { viewAt, bytesAt, cStringAt } from "tint:ffi/unsafe";
import {
  assignMac,
  familyIPv4,
  familyIPv6,
  familyUnknown,
  interfaceLoopback,
  interfaceRunning,
  interfaceUp,
  interrupted,
  outOfRange,
  shapeInterfaces,
  passwdError,
  type InterfaceAddress,
  type NetworkInterfaceInfo,
  type UserInfo,
} from "./os.ts";

/** bits/socket.h address families. */
const familyInet = 2,
  familyInet6 = 10,
  familyPacket = 17;

/** libuv's uv_os_get_passwd (shared Unix code): getpwuid_r(geteuid()) with
 * a 2000-byte buffer
 * doubled on ERANGE and retried on EINTR. */
export function userInfo(): UserInfo {
  const uid = geteuid();
  const header = passwd.size + PasswdResult.size;
  for (let size = 2000; ; size *= 2) {
    const block = allocate(header + size);
    try {
      const record: number = address(block),
        slot = record + passwd.size;
      let status = 0;
      do status = getpwuid_r(uid, record, slot + PasswdResult.size, size, slot);
      while (status === interrupted);
      if (status === outOfRange) continue;
      if (status !== 0) throw passwdError(status, true);
      const found = viewAt(PasswdResult, slot).entry;
      if (found === 0) throw passwdError(0, true);
      const entry = viewAt(passwd, found);
      return {
        uid: entry.pw_uid,
        gid: entry.pw_gid,
        username: cStringAt(entry.pw_name),
        homedir: cStringAt(entry.pw_dir),
        shell: entry.pw_shell === 0 ? null : cStringAt(entry.pw_shell),
      };
    } finally {
      release(block);
    }
  }
}
/** Whether libuv's uv__ifaddr_exclude drops `entry`: interfaces that are
 * not up and running, have no address, or (`physical`) are not packet
 * (raw device) entries (else are: Linux reports those separately). */
function excluded(entry: View<ifaddrs>, physical: boolean): boolean {
  const flags = entry.ifa_flags;
  if ((flags & interfaceUp) === 0 || (flags & interfaceRunning) === 0)
    return true;
  if (entry.ifa_addr === 0) return true;
  const family = viewAt(sockaddr, entry.ifa_addr).sa_family;
  return physical ? family !== familyPacket : family === familyPacket;
}
/** A copy of the sockaddr at `at` as libuv stores it: a sockaddr_in6 for
 * AF_INET6, else a sockaddr_in; zeros for a null netmask. */
function sockaddrCopy(at: number): Uint8Array {
  const copy = new Uint8Array(sockaddr_in6.size);
  if (at === 0) return copy;
  const size =
    viewAt(sockaddr, at).sa_family === familyInet6
      ? sockaddr_in6.size
      : sockaddr_in.size;
  copy.set(bytesAt(at, size));
  return copy;
}
/** libuv's uv_interface_addresses over getifaddrs (Linux): the up and
 * running interfaces' addresses, then each one's AF_PACKET address. */
function interfaceAddresses(): InterfaceAddress[] {
  const head = InterfaceList.view(new Uint8Array(InterfaceList.size));
  if (getifaddrs(head) !== 0)
    throw new TypeError(
      "A system error occurred: uv_interface_addresses returned EIO (i/o error)",
    );
  const list = head.head,
    addresses: InterfaceAddress[] = [];
  try {
    for (let at = list; at !== 0;) {
      const entry = viewAt(ifaddrs, at);
      at = entry.ifa_next;
      if (excluded(entry, false)) continue;
      const family = viewAt(sockaddr, entry.ifa_addr).sa_family;
      addresses.push({
        name: cStringAt(entry.ifa_name),
        family:
          family === familyInet
            ? familyIPv4
            : family === familyInet6
              ? familyIPv6
              : familyUnknown,
        address: sockaddrCopy(entry.ifa_addr),
        netmask: sockaddrCopy(entry.ifa_netmask),
        internal: (entry.ifa_flags & interfaceLoopback) !== 0,
        mac: "00:00:00:00:00:00",
      });
    }
    for (let at = list; at !== 0;) {
      const entry = viewAt(ifaddrs, at);
      at = entry.ifa_next;
      if (excluded(entry, true)) continue;
      // sockaddr_ll's sll_addr; libuv copies six bytes.
      assignMac(
        addresses,
        cStringAt(entry.ifa_name),
        bytesAt(entry.ifa_addr + sockaddr_ll.offsets.sll_addr, 6),
      );
    }
  } finally {
    freeifaddrs(list);
  }
  return addresses;
}
/** `os.networkInterfaces()`. */
export function networkInterfaces(): Record<string, NetworkInterfaceInfo[]> {
  return shapeInterfaces(interfaceAddresses());
}
/** `os.loadavg()`: the 1, 5 and 15 minute load averages from
 * /proc/loadavg (glibc's getloadavg, which uv_loadavg also parses; zeros
 * when unavailable). */
export function loadavg(): number[] {
  const averages = LoadAverages.view(new Uint8Array(LoadAverages.size));
  if (getloadavg(averages, 3) !== 3) return [0, 0, 0];
  const values = averages.values;
  return [values[0] ?? 0, values[1] ?? 0, values[2] ?? 0];
}

export interface LoadAveragesSnapshot {
  readonly one: number;
  readonly five: number;
  readonly fifteen: number;
}
export function loadAveragesSnapshot(): LoadAveragesSnapshot {
  const values = loadavg();
  return { one: values[0] ?? 0, five: values[1] ?? 0, fifteen: values[2] ?? 0 };
}

export function arch(): string {
  return TARGET_AAPCS64 === 2 ? "x64" : "arm64";
}

function readPointer(at: number): number {
  const b = bytesAt(at, 8);
  const low =
    (b[0] ?? 0) +
    (b[1] ?? 0) * 256 +
    (b[2] ?? 0) * 65536 +
    (b[3] ?? 0) * 16777216;
  const high =
    (b[4] ?? 0) +
    (b[5] ?? 0) * 256 +
    (b[6] ?? 0) * 65536 +
    (b[7] ?? 0) * 16777216;
  return low + high * 4294967296;
}

export function tmpdir(): string {
  const symbol = dlsym({ low: 0, high: 0 }, "environ");
  const slot = symbol.low + symbol.high * 4294967296;
  const envp = slot === 0 ? 0 : readPointer(slot);
  let tmpdirEnv = "";
  let tmpEnv = "";
  let tempEnv = "";
  if (envp !== 0) {
    for (let offset = 0; ; offset += 8) {
      const entryAddress = readPointer(envp + offset);
      if (entryAddress === 0) break;
      const entry = cStringAt(entryAddress);
      if (entry.startsWith("TMPDIR=")) tmpdirEnv = entry.slice(7);
      else if (entry.startsWith("TMP=")) tmpEnv = entry.slice(4);
      else if (entry.startsWith("TEMP=")) tempEnv = entry.slice(5);
    }
  }
  const raw =
    tmpdirEnv.length > 0
      ? tmpdirEnv
      : tmpEnv.length > 0
        ? tmpEnv
        : tempEnv.length > 0
          ? tempEnv
          : "/tmp";
  return raw.length > 1 && raw.endsWith("/")
    ? raw.slice(0, raw.length - 1)
    : raw;
}
