import { Buffer } from "node:buffer";
import { abortError } from "./coded-errors.ts";
import { EventEmitter, addAbortListener, on } from "./events.ts";
import {
  IS_DARWIN,
  call,
  checked,
  fsInvalidArgType,
  fsInvalidPropType,
  pathArgument,
  systemError,
  utf8Decoder,
  type PathLike,
} from "./fs-common.ts";
import {
  fsEventsClose,
  fsEventsOpen,
  fsEventsPoll,
  fsInotifyAddWatch,
  fsInotifyInit,
  fsWatchOpen,
} from "./fs-syscalls.ts";
import sync, { statPathSync, validateEncoding } from "./fs-sync.ts";
import { checkFsSignal, fsNextTick, fsTurn } from "./fs-turn.ts";
import {
  readReady,
  vnodeRename,
  watch as watchDescriptor,
  watchVnode,
  type Watch as ReactorWatch,
} from "./net-readiness.ts";
import { basename, join } from "./path.ts";
import { setInterval, clearInterval } from "./timers.ts";
import { Stats, BigIntStats } from "./fs-stats.ts";

type WatchEvent = "rename" | "change";
type WatchName = string | Buffer;
interface WatchOptions {
  persistent?: boolean | undefined;
  recursive?: boolean | undefined;
  encoding?: string | undefined;
  signal?: AbortSignal | undefined;
}
type WatchListener = (eventType: WatchEvent, filename: WatchName) => void;
type StatListener = (
  current: Stats | BigIntStats,
  previous: Stats | BigIntStats,
) => void;
interface StatWatchOptions {
  bigint?: boolean;
  persistent?: boolean;
  interval?: number;
}

// --- Shared Darwin FSEvents pump (single lightweight timer while active) ---

const FSEVENT_RENAME_MASK = 0x0100 | 0x0200 | 0x0800 | 0x0020;
const FSEVENT_CHANGE_MASK = 0x1000 | 0x0400 | 0x2000 | 0x4000 | 0x8000;
const FSEVENT_ROOT_CHANGE_MASK = 0x0020 | 0x0200 | 0x0800;
const FSEVENT_DRAIN_MS = 50;

interface FsEventsReceiver {
  onEvent(flags: number, eventPath: string): void;
}

const fsEventsRegistry = new Map<number, FsEventsReceiver>();
let fsEventsRefCount = 0;
let fsEventsTimer: TintTimerHandle | undefined;

function drainFsEvents(): void {
  const encoded = fsEventsPoll();
  if (encoded === "") return;
  const parts = encoded.split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const id = Number(parts[i]);
    const flags = Number(parts[i + 1]);
    const eventPath = parts[i + 2];
    if (eventPath === undefined) continue;
    const receiver = fsEventsRegistry.get(id);
    if (receiver !== undefined) receiver.onEvent(flags, eventPath);
  }
}

function syncFsEventsTimer(): void {
  if (fsEventsRegistry.size === 0) {
    if (fsEventsTimer !== undefined) {
      clearInterval(fsEventsTimer);
      fsEventsTimer = undefined;
    }
    return;
  }
  if (fsEventsTimer === undefined)
    fsEventsTimer = setInterval(drainFsEvents, FSEVENT_DRAIN_MS);
  if (fsEventsRefCount > 0) fsEventsTimer.ref();
  else fsEventsTimer.unref();
}

// --- Linux inotify constants ---

const IN_MODIFY = 0x00000002;
const IN_ATTRIB = 0x00000004;
const IN_MOVED_FROM = 0x00000040;
const IN_MOVED_TO = 0x00000080;
const IN_CREATE = 0x00000100;
const IN_DELETE = 0x00000200;
const IN_DELETE_SELF = 0x00000400;
const IN_MOVE_SELF = 0x00000800;
const IN_IGNORED = 0x00008000;
const IN_ISDIR = 0x40000000;
const IN_WATCH_MASK =
  IN_MODIFY |
  IN_ATTRIB |
  IN_MOVED_FROM |
  IN_MOVED_TO |
  IN_CREATE |
  IN_DELETE |
  IN_DELETE_SELF |
  IN_MOVE_SELF;
const IN_RENAME_MASK =
  IN_MOVED_FROM |
  IN_MOVED_TO |
  IN_CREATE |
  IN_DELETE |
  IN_DELETE_SELF |
  IN_MOVE_SELF;

function readI32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] ?? 0) |
    ((buf[offset + 1] ?? 0) << 8) |
    ((buf[offset + 2] ?? 0) << 16) |
    ((buf[offset + 3] ?? 0) << 24)
  );
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return readI32LE(buf, offset) >>> 0;
}

// --- Fallback stat-snapshot watcher (only if kernel backend is unavailable) ---

interface FallbackEntry {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly size: bigint;
}

function readFallbackEntry(path: string): FallbackEntry | undefined {
  const result = sync.lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!(result instanceof BigIntStats)) return undefined;
  return {
    dev: result.dev,
    ino: result.ino,
    mtimeNs: result.mtimeNs,
    ctimeNs: result.ctimeNs,
    size: result.size,
  };
}

function visitFallback(
  path: string,
  prefix: string,
  recursive: boolean,
  result: Map<string, FallbackEntry>,
): void {
  for (const child of sync.readdirSync(path, { withFileTypes: true })) {
    if (!(child instanceof sync.Dirent)) continue;
    const name = String(child.name);
    const full = join(path, name);
    const relative = prefix === "" ? name : join(prefix, name);
    const current = readFallbackEntry(full);
    if (current === undefined) continue;
    result.set(relative, current);
    if (recursive && child.isDirectory())
      visitFallback(full, relative, recursive, result);
  }
}

interface WatchBackend {
  ref(): void;
  unref(): void;
  close(): void;
}

function stripTrailingSlashes(p: string): string {
  let end = p.length;
  while (end > 1 && p.charCodeAt(end - 1) === 47) end--;
  return end === p.length ? p : p.slice(0, end);
}

export class FSWatcher extends EventEmitter<{
  change: [WatchEvent, WatchName];
  error: [unknown];
  close: [];
}> {
  #backend: WatchBackend | undefined;
  #cleanup: (() => void) | undefined;
  #closed = false;

  constructor(path: PathLike, options: WatchOptions = {}) {
    super();
    const source = pathArgument(path);
    const pathname = source.text;
    const selected = validateEncoding(options.encoding, true) ?? "utf8";
    const signal = options.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal))
      throw fsInvalidPropType(
        "options.signal",
        "an instance of AbortSignal",
        signal,
      );
    let watched: Stats | BigIntStats | undefined;
    try {
      watched = statPathSync("stat", source, false, true);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "errno" in error &&
        typeof error.errno === "number"
      )
        checked(error.errno, "watch", source);
      throw error;
    }
    const directory = watched?.isDirectory() === true;
    const recursive = options.recursive === true;
    const persistent = options.persistent !== false;
    const rootName = basename(pathname);

    const report = (kind: WatchEvent, name: string): void => {
      if (this.#closed) return;
      const bytes = Buffer.from(name);
      this.emit(
        "change",
        kind,
        selected === "buffer" ? bytes : bytes.toString(selected),
      );
    };

    if (signal?.aborted === true) {
      fsNextTick(() => this.close());
      return;
    }

    let backend: WatchBackend | undefined;
    if (IS_DARWIN) {
      if (!directory) {
        backend = this.#startDarwinVnode(
          source.bytes,
          rootName,
          persistent,
          report,
        );
      } else {
        backend = this.#startDarwinFsEvents(
          pathname,
          rootName,
          recursive,
          persistent,
          report,
        );
      }
    } else {
      backend = this.#startLinuxInotify(
        source,
        pathname,
        rootName,
        directory,
        recursive,
        persistent,
        report,
      );
    }

    if (backend === undefined) {
      backend = this.#startFallbackPoller(
        pathname,
        rootName,
        directory,
        recursive,
        persistent,
        report,
      );
    }
    this.#backend = backend;

    if (signal !== undefined) {
      const subscription = addAbortListener(signal, () => this.close());
      this.#cleanup = () => subscription[Symbol.dispose]?.();
    }
  }

  #startDarwinVnode(
    pathBytes: Uint8Array,
    rootName: string,
    persistent: boolean,
    report: (kind: WatchEvent, name: string) => void,
  ): WatchBackend | undefined {
    const fd = fsWatchOpen(pathBytes);
    if (fd < 0) return undefined;
    let handle: ReactorWatch;
    try {
      handle = watchVnode(fd, (ready: number): void => {
        if (this.#closed) return;
        const kind: WatchEvent =
          (ready & vnodeRename) !== 0 ? "rename" : "change";
        report(kind, rootName);
      });
    } catch {
      call("close", fd);
      return undefined;
    }
    if (!persistent) handle.unref();
    let closed = false;
    return {
      ref(): void {
        if (!closed) handle.ref();
      },
      unref(): void {
        if (!closed) handle.unref();
      },
      close(): void {
        if (closed) return;
        closed = true;
        handle.close();
        call("close", fd);
      },
    };
  }

  #startDarwinFsEvents(
    pathname: string,
    rootName: string,
    recursive: boolean,
    persistent: boolean,
    report: (kind: WatchEvent, name: string) => void,
  ): WatchBackend | undefined {
    let realRoot = pathname;
    try {
      realRoot = String(sync.realpathSync(pathname));
    } catch {
      // Keep original pathname if realpath fails.
    }
    realRoot = stripTrailingSlashes(realRoot);
    const realPrefix = realRoot === "/" ? "/" : realRoot + "/";
    const streamId = fsEventsOpen(pathArgument(realRoot).bytes);
    if (streamId <= 0) return undefined;

    let isRef = persistent;
    let closed = false;
    fsEventsRegistry.set(streamId, {
      onEvent: (flags: number, rawPath: string): void => {
        if (closed || this.#closed) return;
        const isRename = (flags & FSEVENT_RENAME_MASK) !== 0;
        const isChange = (flags & FSEVENT_CHANGE_MASK) !== 0;
        if (!isRename && !isChange) return;
        const eventPath = stripTrailingSlashes(rawPath);
        if (eventPath === realRoot) {
          if ((flags & FSEVENT_ROOT_CHANGE_MASK) !== 0)
            report("rename", rootName);
          return;
        }
        if (!eventPath.startsWith(realPrefix)) return;
        const rel = eventPath.slice(realPrefix.length);
        if (rel === "") return;
        if (!recursive && rel.includes("/")) return;
        report(isRename ? "rename" : "change", rel);
      },
    });
    if (isRef) fsEventsRefCount++;
    syncFsEventsTimer();

    return {
      ref(): void {
        if (closed || isRef) return;
        isRef = true;
        fsEventsRefCount++;
        syncFsEventsTimer();
      },
      unref(): void {
        if (closed || !isRef) return;
        isRef = false;
        fsEventsRefCount--;
        syncFsEventsTimer();
      },
      close(): void {
        if (closed) return;
        closed = true;
        if (isRef) {
          isRef = false;
          fsEventsRefCount--;
        }
        fsEventsRegistry.delete(streamId);
        fsEventsClose(streamId);
        syncFsEventsTimer();
      },
    };
  }

  #startLinuxInotify(
    source: { readonly bytes: Uint8Array; readonly text: string },
    pathname: string,
    rootName: string,
    directory: boolean,
    recursive: boolean,
    persistent: boolean,
    report: (kind: WatchEvent, name: string) => void,
  ): WatchBackend | undefined {
    const ifd = fsInotifyInit();
    if (ifd < 0) return undefined;

    const wdToRel = new Map<number, string>();
    const addDirWatch = (
      fullPath: string,
      relPath: string,
      recurse: boolean,
      isRoot: boolean,
    ): void => {
      const wd = fsInotifyAddWatch(
        ifd,
        isRoot ? source.bytes : pathArgument(fullPath).bytes,
        IN_WATCH_MASK,
      );
      if (wd < 0) {
        if (isRoot) throw systemError(wd, "watch", source);
        return;
      }
      wdToRel.set(wd, relPath);
      if (!recurse) return;
      let children: unknown[];
      try {
        children = sync.readdirSync(fullPath, { withFileTypes: true });
      } catch {
        return;
      }
      for (const child of children) {
        if (!(child instanceof sync.Dirent) || !child.isDirectory()) continue;
        const name = String(child.name);
        const childFull = join(fullPath, name);
        const childRel = relPath === "" ? name : join(relPath, name);
        addDirWatch(childFull, childRel, true, false);
      }
    };

    try {
      if (directory) {
        addDirWatch(pathname, "", recursive, true);
      } else {
        const wd = fsInotifyAddWatch(ifd, source.bytes, IN_WATCH_MASK);
        if (wd < 0) throw systemError(wd, "watch", source);
        wdToRel.set(wd, "");
      }
    } catch (error) {
      call("close", ifd);
      throw error;
    }

    const readBuf = new Uint8Array(8192);
    let closed = false;
    let handle: ReactorWatch;
    try {
      handle = watchDescriptor(ifd, readReady, (): void => {
        if (closed || this.#closed) return;
        while (!closed && !this.#closed) {
          const n = call("read", ifd, readBuf, -1);
          if (n <= 0) break;
          let offset = 0;
          while (offset + 16 <= n) {
            const wd = readI32LE(readBuf, offset);
            const mask = readU32LE(readBuf, offset + 4);
            const len = readU32LE(readBuf, offset + 12);
            const nameStart = offset + 16;
            const nameEnd = nameStart + len;
            offset = nameEnd;
            if ((mask & IN_IGNORED) !== 0) {
              wdToRel.delete(wd);
              continue;
            }
            const baseRel = wdToRel.get(wd);
            if (baseRel === undefined) continue;
            let name = "";
            if (len > 0 && nameEnd <= n) {
              let actualEnd = nameStart;
              while (actualEnd < nameEnd && (readBuf[actualEnd] ?? 0) !== 0)
                actualEnd++;
              if (actualEnd > nameStart)
                name = utf8Decoder.decode(
                  readBuf.subarray(nameStart, actualEnd),
                );
            }
            const relName = !directory
              ? rootName
              : name === ""
                ? baseRel === ""
                  ? rootName
                  : baseRel
                : baseRel === ""
                  ? name
                  : join(baseRel, name);
            if (
              directory &&
              recursive &&
              (mask & IN_ISDIR) !== 0 &&
              (mask & (IN_CREATE | IN_MOVED_TO)) !== 0 &&
              name !== ""
            ) {
              addDirWatch(join(pathname, relName), relName, true, false);
            }
            const kind: WatchEvent =
              (mask & IN_RENAME_MASK) !== 0 ? "rename" : "change";
            report(kind, relName);
            if (closed || this.#closed) return;
          }
        }
      });
    } catch {
      call("close", ifd);
      return undefined;
    }

    if (!persistent) handle.unref();
    return {
      ref(): void {
        if (!closed) handle.ref();
      },
      unref(): void {
        if (!closed) handle.unref();
      },
      close(): void {
        if (closed) return;
        closed = true;
        handle.close();
        call("close", ifd);
        wdToRel.clear();
      },
    };
  }

  #startFallbackPoller(
    pathname: string,
    rootName: string,
    directory: boolean,
    recursive: boolean,
    persistent: boolean,
    report: (kind: WatchEvent, name: string) => void,
  ): WatchBackend {
    const read = (): Map<string, FallbackEntry> => {
      const result = new Map<string, FallbackEntry>();
      const current = readFallbackEntry(pathname);
      if (current !== undefined) {
        if (directory) visitFallback(pathname, "", recursive, result);
        else result.set(rootName, current);
      }
      return result;
    };
    let previous = read();
    let timer: TintTimerHandle | undefined = setInterval(() => {
      try {
        const next = read();
        for (const [name, oldEntry] of previous) {
          const current = next.get(name);
          if (
            current === undefined ||
            current.dev !== oldEntry.dev ||
            current.ino !== oldEntry.ino
          )
            report("rename", name);
          else if (
            current.mtimeNs !== oldEntry.mtimeNs ||
            current.ctimeNs !== oldEntry.ctimeNs ||
            current.size !== oldEntry.size
          )
            report("change", name);
          if (this.#closed) return;
        }
        for (const name of next.keys()) {
          if (!previous.has(name)) report("rename", name);
          if (this.#closed) return;
        }
        previous = next;
      } catch (error) {
        this.close();
        this.emit("error", error);
      }
    }, 500);
    if (!persistent) timer.unref();
    return {
      ref(): void {
        timer?.ref();
      },
      unref(): void {
        timer?.unref();
      },
      close(): void {
        if (timer !== undefined) clearInterval(timer);
        timer = undefined;
      },
    };
  }

  ref(): FSWatcher {
    this.#backend?.ref();
    return this;
  }
  unref(): FSWatcher {
    this.#backend?.unref();
    return this;
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#backend?.close();
    this.#backend = undefined;
    this.#cleanup?.();
    this.#cleanup = undefined;
    fsNextTick(() => {
      this.emit("close");
    });
  }
}

export function watch(
  path: PathLike,
  options?: WatchOptions | string | WatchListener,
  listener?: WatchListener,
): FSWatcher {
  const settings =
    typeof options === "string"
      ? { encoding: options }
      : typeof options === "function"
        ? {}
        : options;
  const watcher = new FSWatcher(path, settings);
  const callback = typeof options === "function" ? options : listener;
  if (callback !== undefined)
    Reflect.apply(watcher.on, watcher, ["change", callback]);
  return watcher;
}

export async function* watchEvents(
  path: PathLike,
  options: WatchOptions = {},
): AsyncIterableIterator<{ eventType: WatchEvent; filename: WatchName }> {
  checkFsSignal(options);
  const watcher = watch(path, {
    encoding: options.encoding,
    persistent: options.persistent,
    recursive: options.recursive,
  });
  try {
    const signal = options.signal;
    if (signal?.aborted === true) throw abortError(signal.reason);
    const events = on(
      watcher,
      "change",
      signal === undefined
        ? { close: ["close"] }
        : { signal, close: ["close"] },
    );
    for await (const [eventType, filename] of events) {
      if (
        (eventType === "change" || eventType === "rename") &&
        (typeof filename === "string" || Buffer.isBuffer(filename))
      )
        yield { eventType, filename };
    }
  } finally {
    watcher.close();
  }
}

function statsEqual(a: Stats | BigIntStats, b: Stats | BigIntStats): boolean {
  if (
    a.ctimeMs !== b.ctimeMs ||
    a.mtimeMs !== b.mtimeMs ||
    a.birthtimeMs !== b.birthtimeMs ||
    a.size !== b.size ||
    a.mode !== b.mode ||
    a.uid !== b.uid ||
    a.gid !== b.gid ||
    a.ino !== b.ino ||
    a.dev !== b.dev ||
    a.nlink !== b.nlink
  )
    return false;
  if (a instanceof BigIntStats && b instanceof BigIntStats) {
    return (
      a.ctimeNs === b.ctimeNs &&
      a.mtimeNs === b.mtimeNs &&
      a.birthtimeNs === b.birthtimeNs
    );
  }
  return true;
}

interface StatSample {
  readonly ok: boolean;
  readonly stat: Stats | BigIntStats;
}

export class StatWatcher extends EventEmitter<{
  change: [Stats | BigIntStats, Stats | BigIntStats];
  stop: [];
}> {
  #timer: TintTimerHandle | undefined;
  readonly #bigint: boolean;
  constructor(path: string, options: StatWatchOptions) {
    super();
    this.#bigint = options.bigint === true;
    const initial = this.#sample(path);
    let previous = initial.stat;
    let prevOk = initial.ok;
    this.#timer = setInterval(() => {
      const current = this.#sample(path);
      if (!current.ok) {
        if (prevOk) {
          const old = previous;
          previous = current.stat;
          prevOk = false;
          this.emit("change", current.stat, old);
        }
        return;
      }
      if (!prevOk || !statsEqual(current.stat, previous)) {
        const old = previous;
        previous = current.stat;
        prevOk = true;
        this.emit("change", current.stat, old);
      }
    }, options.interval ?? 5007);
    if (options.persistent === false) this.#timer.unref();
    if (!initial.ok) {
      fsTurn(() => {
        if (this.#timer !== undefined) this.emit("change", previous, previous);
      });
    }
  }
  #sample(path: string): StatSample {
    try {
      const found = sync.statSync(path, {
        bigint: this.#bigint,
        throwIfNoEntry: false,
      });
      if (found !== undefined) return { ok: true, stat: found };
    } catch {
      // StatWatcher never throws on stat errors (EACCES, ELOOP, ENAMETOOLONG, etc.).
    }
    return {
      ok: false,
      stat: this.#bigint ? new BigIntStats() : new Stats(),
    };
  }
  ref(): StatWatcher {
    this.#timer?.ref();
    return this;
  }
  unref(): StatWatcher {
    this.#timer?.unref();
    return this;
  }
  stop(): void {
    if (this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
    fsTurn(() => {
      this.emit("stop");
    });
  }
}

const watchedPaths = new Map<string, StatWatcher>();
export function watchFile(
  path: PathLike,
  options: StatWatchOptions | StatListener,
  listener?: StatListener,
): StatWatcher {
  const callback = typeof options === "function" ? options : listener;
  if (typeof callback !== "function")
    throw fsInvalidArgType("listener", "of type function", callback);
  const key = pathArgument(path).text;
  let watcher = watchedPaths.get(key);
  if (watcher === undefined) {
    watcher = new StatWatcher(
      key,
      typeof options === "function" ? {} : (options ?? {}),
    );
    watchedPaths.set(key, watcher);
  }
  Reflect.apply(watcher.on, watcher, ["change", callback]);
  return watcher;
}

export function unwatchFile(path: PathLike, listener?: StatListener): void {
  const key = pathArgument(path).text;
  const watcher = watchedPaths.get(key);
  if (watcher === undefined) return;
  if (listener === undefined) watcher.removeAllListeners("change");
  else Reflect.apply(watcher.removeListener, watcher, ["change", listener]);
  if (watcher.listenerCount("change") === 0) {
    watchedPaths.delete(key);
    watcher.stop();
  }
}

export default { FSWatcher, StatWatcher, watch, watchFile, unwatchFile };
