import { dlsym, TARGET_AAPCS64 } from "tint:c/dl";

/** `node:os` on Linux (docs/native-ffi.md, "Foreign memory"):
 * `userInfo()`, `networkInterfaces()`, `loadavg()`, `cpus()`, `availableParallelism()`,
 * `tmpdir()`, `homedir()`, `hostname()`, `release()`, `version()`, `uptime()`,
 * `totalmem()`, `freemem()`, `getPriority()`, `setPriority()` following Node's
 * C++ bindings and libuv's Linux code over glibc through `tint:c/linux-os` and libc.
 * Shared shaping and formatting are `os.ts`'s.
 *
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
  countSetBits,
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
  parseProcMemInfoBytes,
  parseProcUptimeSeconds,
  parseUnsignedDecimal,
  passwdError,
  prioritySystemError,
  readI32LE,
  readU64LE,
  shapeInterfaces,
  writeU32LE,
  type CpuSnapshot,
  type InterfaceAddress,
  type NetworkInterfaceInfo,
  type UserInfo,
} from "./os.ts";

/** bits/socket.h address families. */
const familyInet = 2,
  familyInet6 = 10,
  familyPacket = 17;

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

let fnGethostname: ForeignFunction | undefined = undefined;
let fnUname: ForeignFunction | undefined = undefined;
let fnSchedGetaffinity: ForeignFunction | undefined = undefined;
let fnSysconf: ForeignFunction | undefined = undefined;
let fnFopen: ForeignFunction | undefined = undefined;
let fnFread: ForeignFunction | undefined = undefined;
let fnFclose: ForeignFunction | undefined = undefined;
let fnErrnoPtr: ForeignFunction | undefined = undefined;
let fnGetpriority: ForeignFunction | undefined = undefined;
let fnSetpriority: ForeignFunction | undefined = undefined;

function getGethostname(): ForeignFunction {
  if (fnGethostname === undefined)
    fnGethostname = bindLibc("gethostname", i32Type, [pointerType, usizeType]);
  return fnGethostname;
}
function getUname(): ForeignFunction {
  if (fnUname === undefined)
    fnUname = bindLibc("uname", i32Type, [pointerType]);
  return fnUname;
}
function getSchedGetaffinity(): ForeignFunction {
  if (fnSchedGetaffinity === undefined)
    fnSchedGetaffinity = bindLibc("sched_getaffinity", i32Type, [
      i32Type,
      usizeType,
      pointerType,
    ]);
  return fnSchedGetaffinity;
}
function getSysconf(): ForeignFunction {
  if (fnSysconf === undefined)
    fnSysconf = bindLibc("sysconf", i64Type, [i32Type]);
  return fnSysconf;
}
function getFopen(): ForeignFunction {
  if (fnFopen === undefined)
    fnFopen = bindLibc("fopen", pointerType, [pointerType, pointerType]);
  return fnFopen;
}
function getFread(): ForeignFunction {
  if (fnFread === undefined)
    fnFread = bindLibc("fread", usizeType, [
      pointerType,
      usizeType,
      usizeType,
      pointerType,
    ]);
  return fnFread;
}
function getFclose(): ForeignFunction {
  if (fnFclose === undefined)
    fnFclose = bindLibc("fclose", i32Type, [pointerType]);
  return fnFclose;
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

function errnoAddress(): number {
  if (fnErrnoPtr === undefined)
    fnErrnoPtr = bindLibc("__errno_location", pointerType, []);
  const fn = fnErrnoPtr;
  invoke(fn);
  return resultLow(fn) + resultHigh(fn) * 4294967296;
}

function readProcFile(path: string): string {
  const fopen = getFopen();
  const fread = getFread();
  const fclose = getFclose();

  setBytes(fopen, 0, encodeUTF8(path + String.fromCharCode(0)));
  setBytes(fopen, 1, encodeUTF8("r" + String.fromCharCode(0)));
  invoke(fopen);
  const fpLow = resultLow(fopen);
  const fpHigh = resultHigh(fopen);
  if (fpLow === 0 && fpHigh === 0) return "";

  const decoder = new TextDecoder("utf-8");
  const chunk = new Uint8Array(4096);
  const parts: string[] = [];
  try {
    for (;;) {
      setBytes(fread, 0, chunk);
      setNumber(fread, 1, 1);
      setNumber(fread, 2, 4096);
      setWords(fread, 3, fpLow, fpHigh);
      invoke(fread);
      const count = resultNumber(fread);
      if (count <= 0) break;
      parts.push(decoder.decode(chunk.subarray(0, count), { stream: true }));
      if (count < 4096) break;
    }
    const tail = decoder.decode();
    if (tail.length > 0) parts.push(tail);
  } finally {
    setWords(fclose, 0, fpLow, fpHigh);
    invoke(fclose);
  }
  return parts.join("");
}

/** libuv's uv_os_get_passwd (shared Unix code): getpwuid_r(geteuid()) with
 * a 2000-byte buffer doubled on ERANGE and retried on EINTR. */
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
      releaseMemory(block);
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
  return readU64LE(b, 0);
}

function readEnv(name: string): string {
  const symbol = dlsym({ low: 0, high: 0 }, "environ");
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

function readUtsField(offset: number): string {
  const fn = getUname();
  const buf = new Uint8Array(512);
  setBytes(fn, 0, buf);
  invoke(fn);
  if (resultNumber(fn) !== 0) return "";
  return decodeCStringBytes(buf, offset, 65);
}

export function release(): string {
  // Linux struct utsname: sysname[65], nodename[65], release[65] at offset 130.
  return readUtsField(130);
}

export function version(): string {
  // Linux struct utsname: version[65] at offset 195.
  return readUtsField(195);
}

export function uptime(): number {
  return parseProcUptimeSeconds(readProcFile("/proc/uptime"));
}

export function totalmem(): number {
  return parseProcMemInfoBytes(readProcFile("/proc/meminfo"), "MemTotal");
}

export function freemem(): number {
  return parseProcMemInfoBytes(readProcFile("/proc/meminfo"), "MemFree");
}

function isCpuIndexLine(line: string): boolean {
  if (!line.startsWith("cpu") || line.length < 5) return false;
  const ch = line.charCodeAt(3);
  return ch >= 48 && ch <= 57;
}

export function availableParallelism(): number {
  const fn = getSchedGetaffinity();
  const mask = new Uint8Array(128);
  setNumber(fn, 0, 0);
  setNumber(fn, 1, 128);
  setBytes(fn, 2, mask);
  invoke(fn);
  if (resultNumber(fn) === 0) {
    const bits = countSetBits(mask);
    if (bits > 0) return bits;
  }
  const stat = readProcFile("/proc/stat");
  const lines = stat.split("\n");
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line !== undefined && isCpuIndexLine(line)) count++;
  }
  return count > 0 ? count : 1;
}

function splitWhitespaceNumbers(line: string): number[] {
  const nums: number[] = [];
  let i = 0;
  while (i < line.length && line.charCodeAt(i) > 32) i++;
  while (i < line.length) {
    while (i < line.length && line.charCodeAt(i) <= 32) i++;
    if (i >= line.length) break;
    const start = i;
    while (i < line.length && line.charCodeAt(i) > 32) i++;
    nums.push(parseUnsignedDecimal(line.slice(start, i)));
  }
  return nums;
}

function trimSpaces(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) <= 32) start++;
  while (end > start && text.charCodeAt(end - 1) <= 32) end--;
  return text.slice(start, end);
}

let cachedCpus: CpuSnapshot[] = [];

export function captureCpus(): number {
  const sysconfFn = getSysconf();
  setNumber(sysconfFn, 0, 2); // _SC_CLK_TCK on Linux (arm64 and x86_64)
  invoke(sysconfFn);
  const clkTck = resultNumber(sysconfFn);
  const tickMs = clkTck > 0 ? Math.floor(1000 / clkTck) : 10;

  const cpuInfoText = readProcFile("/proc/cpuinfo");
  const infoLines = cpuInfoText.split("\n");
  const models: string[] = [];
  const speeds: number[] = [];
  let currentModel = "";
  let currentSpeed = 0;
  let seenProcessor = false;
  let defaultModel = "unknown";

  for (let i = 0; i < infoLines.length; i++) {
    const line = infoLines[i] ?? "";
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = trimSpaces(line.slice(0, colon));
    const val = trimSpaces(line.slice(colon + 1));
    if (key === "processor") {
      if (seenProcessor) {
        models.push(currentModel.length > 0 ? currentModel : defaultModel);
        speeds.push(currentSpeed);
      }
      seenProcessor = true;
      currentModel = "";
      currentSpeed = 0;
    } else if (key === "model name" || key === "Model") {
      currentModel = val;
      if (defaultModel === "unknown" && val.length > 0) defaultModel = val;
    } else if (
      key === "Hardware" &&
      defaultModel === "unknown" &&
      val.length > 0
    ) {
      defaultModel = val;
    } else if (key === "cpu MHz") {
      const mhz = Number(val);
      if (Number.isFinite(mhz) && mhz >= 0) currentSpeed = Math.round(mhz);
    }
  }
  if (seenProcessor) {
    models.push(currentModel.length > 0 ? currentModel : defaultModel);
    speeds.push(currentSpeed);
  }

  const statText = readProcFile("/proc/stat");
  const statLines = statText.split("\n");
  const entries: CpuSnapshot[] = [];
  let cpuIndex = 0;
  for (let i = 0; i < statLines.length; i++) {
    const line = statLines[i];
    if (line === undefined || !isCpuIndexLine(line)) continue;
    const fields = splitWhitespaceNumbers(line);
    const model = models[cpuIndex] ?? defaultModel;
    let speed = speeds[cpuIndex] ?? 0;
    if (speed === 0) {
      const freqText = readProcFile(
        "/sys/devices/system/cpu/cpu" +
          String(cpuIndex) +
          "/cpufreq/scaling_cur_freq",
      );
      if (freqText.length > 0)
        speed = Math.floor(parseUnsignedDecimal(freqText) / 1000);
    }
    entries.push({
      model,
      speed,
      user: (fields[0] ?? 0) * tickMs,
      nice: (fields[1] ?? 0) * tickMs,
      sys: (fields[2] ?? 0) * tickMs,
      idle: (fields[3] ?? 0) * tickMs,
      irq: (fields[5] ?? 0) * tickMs,
    });
    cpuIndex++;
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
    throw prioritySystemError("uv_os_getpriority", err, true);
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
    throw prioritySystemError("uv_os_setpriority", err === 0 ? 22 : err, true);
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
