import { Buffer } from "node:buffer";
import { abortError } from "./coded-errors.ts";
import { EventEmitter, addAbortListener, on } from "./events.ts";
import {
  checked,
  fsInvalidArgType,
  fsInvalidPropType,
  pathArgument,
  type PathLike,
} from "./fs-common.ts";
import sync, { statPathSync, validateEncoding } from "./fs-sync.ts";
import { checkFsSignal, fsNextTick, fsTurn } from "./fs-turn.ts";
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
interface WatchEntry {
  readonly identity: string;
  readonly change: string;
}

function entry(path: string): WatchEntry | undefined {
  const result = sync.lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!(result instanceof BigIntStats)) return undefined;
  return {
    identity: String(result.dev) + ":" + String(result.ino),
    change:
      String(result.mtimeNs) +
      ":" +
      String(result.ctimeNs) +
      ":" +
      String(result.size),
  };
}

function visit(
  path: string,
  prefix: string,
  recursive: boolean,
  result: Map<string, WatchEntry>,
): void {
  for (const child of sync.readdirSync(path, { withFileTypes: true })) {
    if (!(child instanceof sync.Dirent)) continue;
    const name = String(child.name);
    const full = join(path, name);
    const relative = prefix === "" ? name : join(prefix, name);
    const current = entry(full);
    if (current === undefined) continue;
    result.set(relative, current);
    if (recursive && child.isDirectory())
      visit(full, relative, recursive, result);
  }
}

export class FSWatcher extends EventEmitter<{
  change: [WatchEvent, WatchName];
  error: [unknown];
  close: [];
}> {
  #timer: TintTimerHandle | undefined;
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
    const rootName = basename(pathname);
    const read = (): Map<string, WatchEntry> => {
      const result = new Map<string, WatchEntry>();
      const current = entry(pathname);
      if (current !== undefined) {
        if (directory) visit(pathname, "", options.recursive === true, result);
        else result.set(rootName, current);
      }
      return result;
    };
    let previous = read();
    const report = (kind: WatchEvent, name: string): void => {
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
    this.#timer = setInterval(() => {
      try {
        const next = read();
        for (const [name, oldEntry] of previous) {
          const current = next.get(name);
          if (current === undefined || current.identity !== oldEntry.identity)
            report("rename", name);
          else if (current.change !== oldEntry.change) report("change", name);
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
    }, 40);
    if (options.persistent === false) this.#timer.unref();
    if (signal !== undefined) {
      const subscription = addAbortListener(signal, () => this.close());
      this.#cleanup = () => subscription[Symbol.dispose]?.();
    }
  }
  ref(): FSWatcher {
    this.#timer?.ref();
    return this;
  }
  unref(): FSWatcher {
    this.#timer?.unref();
    return this;
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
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
