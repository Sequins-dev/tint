/** `node:os` on Darwin (docs/native-ffi.md, "Foreign memory"):
 * `userInfo()`, `networkInterfaces()`, `loadavg()`, `cpus()`, `availableParallelism()`,
 * `tmpdir()`, `homedir()`, `hostname()`, `release()`, `version()`, `uptime()`,
 * `totalmem()`, `freemem()`, `getPriority()`, `setPriority()` following Node's
 * C++ bindings and libuv's BSD/Darwin code over `tint:c/darwin-os` and libSystem.
 * Shared shaping and formatting are `os.ts`'s.
 *
 * `tint:c/darwin-os` has no linux-arm64 image, so this module fails at
 * resolution on Linux (UNDECLARED_IMPORT) instead of misreading glibc's
 * records; `os-linux.ts` is Linux's. */
import {
  passwd,
  PasswdResult,
  InterfaceList,
  geteuid,
  getpwuid_r,
  sockaddr,
  sockaddr_in,
  sockaddr_in6,
  ifaddrs,
  getifaddrs,
  freeifaddrs,
  LoadAverages,
  getloadavg,
} from "tint:c/darwin-os";
import { dlsym } from "tint:c/dl";
import {
  allocate,
  release as releaseMemory,
  address,
  type View,
} from "tint:ffi";
import {
  viewAt,
  bytesAt,
  cStringAt,
  openProgram,
  findSymbol,
  foreignFunction,
  setNumber,
  setWords,
  setBytes,
  invoke,
  resultNumber,
  resultLow,
  resultHigh,
  type ForeignFunction,
  type ForeignType,
  type LibraryHandle,
} from "tint:ffi/unsafe";
import { encodeUTF8 } from "@tint/foundation/text/text-encoding";
import {
  assignMac,
  decodeCStringBytes,
  familyIPv4,
  familyIPv6,
  familyUnknown,
  interfaceLoopback,
  interfaceRunning,
  interfaceUp,
  interrupted,
  normalizeTmpdir,
  osInvalidArgType,
  osOutOfRange,
  outOfRange,
  passwdError,
  prioritySystemError,
  readI32LE,
  readU32LE,
  readU64LE,
  shapeInterfaces,
  writeU32LE,
  writeU64LE,
  type CpuSnapshot,
  type InterfaceAddress,
  type NetworkInterfaceInfo,
  type UserInfo,
} from "./os.ts";

/** sys/socket.h address families. */
const familyInet = 2,
  familyInet6 = 30,
  familyLink = 18;

const voidType: ForeignType = { kind: "void" };
const pointerType: ForeignType = { kind: "pointer", pointee: voidType };
const i32Type: ForeignType = { kind: "scalar", scalar: "i32" };
const u32Type: ForeignType = { kind: "scalar", scalar: "u32" };
const i64Type: ForeignType = { kind: "scalar", scalar: "i64" };
const usizeType: ForeignType = { kind: "scalar", scalar: "usize" };

let programHandle: LibraryHandle | undefined = undefined;
function program(): LibraryHandle {
  if (programHandle === undefined) programHandle = openProgram();
  return programHandle;
}
function bindLibc(
  name: string,
  result: ForeignType,
  parameters: readonly ForeignType[],
): ForeignFunction {
  return foreignFunction(findSymbol(program(), name), {
    parameters,
    result,
    fixedParameters: parameters.length,
    callClass: "leaf",
    errno: "none",
  });
}

let fnSysctlbyname: ForeignFunction | undefined = undefined;
let fnGethostname: ForeignFunction | undefined = undefined;
let fnGetpagesize: ForeignFunction | undefined = undefined;
let fnSysconf: ForeignFunction | undefined = undefined;
let fnTime: ForeignFunction | undefined = undefined;
let fnMachHostSelf: ForeignFunction | undefined = undefined;
let fnHostStatistics64: ForeignFunction | undefined = undefined;
let fnHostProcessorInfo: ForeignFunction | undefined = undefined;
let fnVmDeallocate: ForeignFunction | undefined = undefined;
let fnErrnoPtr: ForeignFunction | undefined = undefined;
let fnGetpriority: ForeignFunction | undefined = undefined;
let fnSetpriority: ForeignFunction | undefined = undefined;
let cachedMachTaskSelf = 0;

function getSysctlbyname(): ForeignFunction {
  if (fnSysctlbyname === undefined)
    fnSysctlbyname = bindLibc("sysctlbyname", i32Type, [
      pointerType,
      pointerType,
      pointerType,
      usizeType,
      usizeType,
    ]);
  return fnSysctlbyname;
}
function getGethostname(): ForeignFunction {
  if (fnGethostname === undefined)
    fnGethostname = bindLibc("gethostname", i32Type, [pointerType, usizeType]);
  return fnGethostname;
}
function getGetpagesize(): ForeignFunction {
  if (fnGetpagesize === undefined)
    fnGetpagesize = bindLibc("getpagesize", i32Type, []);
  return fnGetpagesize;
}
function getSysconf(): ForeignFunction {
  if (fnSysconf === undefined)
    fnSysconf = bindLibc("sysconf", i64Type, [i32Type]);
  return fnSysconf;
}
function getTimeFn(): ForeignFunction {
  if (fnTime === undefined) fnTime = bindLibc("time", i64Type, [usizeType]);
  return fnTime;
}
function getHostStatistics64(): ForeignFunction {
  if (fnHostStatistics64 === undefined)
    fnHostStatistics64 = bindLibc("host_statistics64", i32Type, [
      u32Type,
      i32Type,
      pointerType,
      pointerType,
    ]);
  return fnHostStatistics64;
}
function getHostProcessorInfo(): ForeignFunction {
  if (fnHostProcessorInfo === undefined)
    fnHostProcessorInfo = bindLibc("host_processor_info", i32Type, [
      u32Type,
      i32Type,
      pointerType,
      pointerType,
      pointerType,
    ]);
  return fnHostProcessorInfo;
}
function getVmDeallocate(): ForeignFunction {
  if (fnVmDeallocate === undefined)
    fnVmDeallocate = bindLibc("vm_deallocate", i32Type, [
      u32Type,
      usizeType,
      usizeType,
    ]);
  return fnVmDeallocate;
}
function getGetpriority(): ForeignFunction {
  if (fnGetpriority === undefined)
    fnGetpriority = bindLibc("getpriority", i32Type, [i32Type, u32Type]);
  return fnGetpriority;
}
function getSetpriority(): ForeignFunction {
  if (fnSetpriority === undefined)
    fnSetpriority = bindLibc("setpriority", i32Type, [
      i32Type,
      u32Type,
      i32Type,
    ]);
  return fnSetpriority;
}

function machTaskSelf(): number {
  if (cachedMachTaskSelf === 0) {
    const addr = findSymbol(program(), "mach_task_self_");
    cachedMachTaskSelf = readU32LE(bytesAt(addr, 4), 0);
  }
  return cachedMachTaskSelf;
}
function machHostSelf(): number {
  if (fnMachHostSelf === undefined)
    fnMachHostSelf = bindLibc("mach_host_self", u32Type, []);
  const fn = fnMachHostSelf;
  invoke(fn);
  return resultNumber(fn);
}
function errnoAddress(): number {
  if (fnErrnoPtr === undefined)
    fnErrnoPtr = bindLibc("__error", pointerType, []);
  const fn = fnErrnoPtr;
  invoke(fn);
  return resultLow(fn) + resultHigh(fn) * 4294967296;
}
function sysctlBytes(name: string, capacity: number): Uint8Array | undefined {
  const fn = getSysctlbyname();
  const nameBytes = encodeUTF8(name + String.fromCharCode(0));
  const out = new Uint8Array(capacity);
  const lenBuf = new Uint8Array(8);
  writeU64LE(lenBuf, 0, capacity);
  setBytes(fn, 0, nameBytes);
  setBytes(fn, 1, out);
  setBytes(fn, 2, lenBuf);
  setNumber(fn, 3, 0);
  setNumber(fn, 4, 0);
  invoke(fn);
  if (resultNumber(fn) !== 0) return undefined;
  const actualLen = readU64LE(lenBuf, 0);
  return out.subarray(0, Math.min(actualLen, capacity));
}
function sysctlString(name: string): string {
  const bytes = sysctlBytes(name, 512);
  if (bytes === undefined) return "";
  return decodeCStringBytes(bytes, 0, bytes.length);
}
function sysctlU32(name: string): number | undefined {
  const bytes = sysctlBytes(name, 4);
  if (bytes === undefined || bytes.length < 4) return undefined;
  return readU32LE(bytes, 0);
}
function sysctlU64(name: string): number | undefined {
  const bytes = sysctlBytes(name, 8);
  if (bytes === undefined || bytes.length < 8) return undefined;
  return readU64LE(bytes, 0);
}

/** libuv's uv_os_get_passwd: getpwuid_r(geteuid()) with a 2000-byte buffer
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
      if (status !== 0) throw passwdError(status, false);
      const found = viewAt(PasswdResult, slot).entry;
      if (found === 0) throw passwdError(0, false);
      const entry = viewAt(passwd, found);
      return {
        uid: entry.pw_uid,
        gid: entry.pw_gid,
        username: cStringAt(entry.pw_name),
        homedir: cStringAt(entry.pw_dir),
        shell: entry.pw_shell === 0 ? null : cStringAt(entry.pw_shell),
      };
    } finally {
      releaseMemory(block);
    }
  }
}
/** Whether libuv's uv__ifaddr_exclude drops `entry`: interfaces that are
 * not up and running, have no address, or (`physical`) are not link-level
 * (else are link-level: BSD reports the raw devices separately). */
function excluded(entry: View<ifaddrs>, physical: boolean): boolean {
  const flags = entry.ifa_flags;
  if ((flags & interfaceUp) === 0 || (flags & interfaceRunning) === 0)
    return true;
  if (entry.ifa_addr === 0) return true;
  const family = viewAt(sockaddr, entry.ifa_addr).sa_family;
  return physical ? family !== familyLink : family === familyLink;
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
/** libuv's uv_interface_addresses over getifaddrs (BSD): the up and
 * running interfaces' addresses, then each one's link-level address. */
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
      // LLADDR: sdl_data after the name; libuv copies six bytes.
      const link = entry.ifa_addr,
        nameLength = bytesAt(link, 8)[5] ?? 0;
      assignMac(
        addresses,
        cStringAt(entry.ifa_name),
        bytesAt(link + 8 + nameLength, 6),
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
/** `os.loadavg()`: the 1, 5 and 15 minute load averages (zeros when the
 * system does not report them, like uv_loadavg). */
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
  return "arm64";
}

function readPointer(at: number): number {
  const b = bytesAt(at, 8);
  return readU64LE(b, 0);
}

function readEnv(name: string): string {
  const symbol = dlsym({ low: 4294967294, high: 4294967295 }, "environ");
  const slot = symbol.low + symbol.high * 4294967296;
  const envp = slot === 0 ? 0 : readPointer(slot);
  if (envp === 0) return "";
  const prefix = name + "=";
  for (let offset = 0; ; offset += 8) {
    const entryAddress = readPointer(envp + offset);
    if (entryAddress === 0) break;
    const entry = cStringAt(entryAddress);
    if (entry.startsWith(prefix)) return entry.slice(prefix.length);
  }
  return "";
}

export function tmpdir(): string {
  const symbol = dlsym({ low: 4294967294, high: 4294967295 }, "environ");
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
  return normalizeTmpdir(tmpdirEnv, tmpEnv, tempEnv);
}

export function homedir(): string {
  const home = readEnv("HOME");
  if (home.length > 0) return home;
  return userInfo().homedir;
}

export function hostname(): string {
  const fn = getGethostname();
  const buf = new Uint8Array(256);
  setBytes(fn, 0, buf);
  setNumber(fn, 1, 256);
  invoke(fn);
  if (resultNumber(fn) !== 0) return "";
  return decodeCStringBytes(buf, 0, 256);
}

export function release(): string {
  return sysctlString("kern.osrelease");
}

export function version(): string {
  return sysctlString("kern.version");
}

export function uptime(): number {
  const bt = sysctlBytes("kern.boottime", 16);
  if (bt === undefined || bt.length < 8) return 0;
  const bootSec = readU64LE(bt, 0);
  const fn = getTimeFn();
  setNumber(fn, 0, 0);
  invoke(fn);
  const nowSec = resultNumber(fn);
  const diff = nowSec - bootSec;
  return diff > 0 ? diff : 0;
}

export function totalmem(): number {
  return sysctlU64("hw.memsize") ?? 0;
}

export function freemem(): number {
  const statsFn = getHostStatistics64();
  const pageFn = getGetpagesize();
  const hostPort = machHostSelf();
  const vmstat = new Uint8Array(160);
  const countBuf = new Uint8Array(4);
  writeU32LE(countBuf, 0, 40); // HOST_VM_INFO64_COUNT
  setNumber(statsFn, 0, hostPort);
  setNumber(statsFn, 1, 4); // HOST_VM_INFO64
  setBytes(statsFn, 2, vmstat);
  setBytes(statsFn, 3, countBuf);
  invoke(statsFn);
  if (resultNumber(statsFn) !== 0) return 0;
  invoke(pageFn);
  const pageSize = resultNumber(pageFn);
  const freeCount = readU32LE(vmstat, 0);
  return freeCount * pageSize;
}

export function availableParallelism(): number {
  const logical = sysctlU32("hw.logicalcpu");
  if (logical !== undefined && logical > 0) return logical;
  const ncpu = sysctlU32("hw.ncpu");
  if (ncpu !== undefined && ncpu > 0) return ncpu;
  return 1;
}

let cachedCpus: CpuSnapshot[] = [];

export function captureCpus(): number {
  const procInfoFn = getHostProcessorInfo();
  const vmDeallocate = getVmDeallocate();
  const sysconfFn = getSysconf();

  const brand = sysctlString("machdep.cpu.brand_string");
  const model = brand.length > 0 ? brand : sysctlString("hw.model");
  const freq = sysctlU64("hw.cpufrequency");
  let speed = 0;
  if (freq !== undefined && freq > 0) {
    speed = Math.floor(freq / 1000000);
  } else {
    const tb = sysctlU64("hw.tbfrequency");
    if (tb !== undefined && tb > 0) speed = Math.floor(tb / 10000);
  }

  setNumber(sysconfFn, 0, 3); // _SC_CLK_TCK on Darwin
  invoke(sysconfFn);
  const clkTck = resultNumber(sysconfFn);
  const tickMs = clkTck > 0 ? Math.floor(1000 / clkTck) : 10;

  const hostPort = machHostSelf();
  const numCpusBuf = new Uint8Array(4);
  const infoPtrBuf = new Uint8Array(8);
  const infoCntBuf = new Uint8Array(4);
  setNumber(procInfoFn, 0, hostPort);
  setNumber(procInfoFn, 1, 2); // PROCESSOR_CPU_LOAD_INFO
  setBytes(procInfoFn, 2, numCpusBuf);
  setBytes(procInfoFn, 3, infoPtrBuf);
  setBytes(procInfoFn, 4, infoCntBuf);
  invoke(procInfoFn);
  if (resultNumber(procInfoFn) !== 0) {
    cachedCpus = [];
    return 0;
  }

  const numCpus = readU32LE(numCpusBuf, 0);
  const infoCnt = readU32LE(infoCntBuf, 0);
  const ptrLow = readU32LE(infoPtrBuf, 0);
  const ptrHigh = readU32LE(infoPtrBuf, 4);
  const ptrAddr = ptrLow + ptrHigh * 4294967296;
  const entries: CpuSnapshot[] = [];
  try {
    if (ptrAddr !== 0 && numCpus > 0) {
      const raw = bytesAt(ptrAddr, infoCnt * 4);
      for (let i = 0; i < numCpus; i++) {
        const base = i * 16; // CPU_STATE_MAX (4) * sizeof(u32) (4)
        const user = readU32LE(raw, base) * tickMs;
        const sys = readU32LE(raw, base + 4) * tickMs;
        const idle = readU32LE(raw, base + 8) * tickMs;
        const nice = readU32LE(raw, base + 12) * tickMs;
        entries.push({ model, speed, user, nice, sys, idle, irq: 0 });
      }
    }
  } finally {
    if (ptrAddr !== 0 && infoCnt > 0) {
      const taskPort = machTaskSelf();
      setNumber(vmDeallocate, 0, taskPort);
      setWords(vmDeallocate, 1, ptrLow, ptrHigh);
      setNumber(vmDeallocate, 2, infoCnt * 4);
      invoke(vmDeallocate);
    }
  }
  cachedCpus = entries;
  return entries.length;
}

export function cpuSnapshotAt(index: number): CpuSnapshot {
  const entry = cachedCpus[index];
  if (entry !== undefined) return entry;
  return { model: "", speed: 0, user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
}

export function getPriorityRaw(pid: number): number {
  const fn = getGetpriority();
  const errAddr = errnoAddress();
  const errBytes = bytesAt(errAddr, 4);
  writeU32LE(errBytes, 0, 0);
  setNumber(fn, 0, 0); // PRIO_PROCESS
  setNumber(fn, 1, pid >>> 0);
  invoke(fn);
  const res = resultNumber(fn);
  const err = readI32LE(errBytes, 0);
  if (res === -1 && err !== 0)
    throw prioritySystemError("uv_os_getpriority", err, false);
  return res;
}

export function setPriorityRaw(pid: number, priority: number): void {
  const fn = getSetpriority();
  const errAddr = errnoAddress();
  const errBytes = bytesAt(errAddr, 4);
  writeU32LE(errBytes, 0, 0);
  setNumber(fn, 0, 0); // PRIO_PROCESS
  setNumber(fn, 1, pid >>> 0);
  setNumber(fn, 2, priority);
  invoke(fn);
  const res = resultNumber(fn);
  if (res !== 0) {
    const err = readI32LE(errBytes, 0);
    throw prioritySystemError("uv_os_setpriority", err === 0 ? 22 : err, false);
  }
}

export function throwInvalidArgType(
  name: string,
  expected: string,
  received: string,
): void {
  throw osInvalidArgType(name, expected, received);
}

export function throwOutOfRange(
  name: string,
  range: string,
  received: string,
): void {
  throw osOutOfRange(name, range, received);
}
