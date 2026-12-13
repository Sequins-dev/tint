import { Buffer } from "node:buffer";
import { Readable, Writable, type Completion } from "./stream.ts";
import { fd } from "./fs-common.ts";
import { readSync, writeSync } from "./fs-sync.ts";
import { readReady, watch, type Watch } from "./net-readiness.ts";
import { schedulingFunction } from "./scheduling.ts";

function failure(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function scheduleImmediate(callback: () => void): TintTimerHandle {
  const schedule = schedulingFunction("setImmediate");
  if (typeof schedule === "function") return schedule(callback);
  return setTimeout(callback, 0);
}

function cancelImmediate(handle: TintTimerHandle): void {
  const clear = schedulingFunction("clearImmediate");
  if (typeof clear === "function") clear(handle);
  else clearTimeout(handle);
}

/** Inherited descriptors belong to the process. Stream teardown only
 * stops observing them. The descriptor remains open. */
export class DescriptorReadable extends Readable<Buffer> {
  readonly fd: number;
  readonly isTTY: true | undefined = undefined;
  #watch: Watch | undefined = undefined;
  #scratch: Uint8Array | undefined = undefined;
  #immediate: TintTimerHandle | undefined = undefined;
  #unwatchable = false;
  #readWanted = false;
  #readSize = 65536;
  #referenced = true;
  #eof = false;
  constructor(descriptor: number, options: { highWaterMark?: number } = {}) {
    super(options);
    this.fd = fd(descriptor);
  }
  override _read(size: number): void {
    this.#readSize = Math.max(size, 1);
    this.#readWanted = true;
    if (this.destroyed || this.#eof) return;
    if (this.#unwatchable) {
      this.#scheduleImmediateRead();
      return;
    }
    if (this.#watch === undefined) {
      try {
        this.#watch = watch(this.fd, readReady, () => this.#readOnce());
        this.#syncRef();
      } catch {
        // Regular files and /dev/null reject epoll_ctl(ADD) with EPERM on Linux;
        // their reads never block, so schedule one immediate read per _read().
        this.#unwatchable = true;
        this.#scheduleImmediateRead();
      }
      return;
    }
    this.#watch.update(readReady);
    this.#syncRef();
  }
  #scheduleImmediateRead(): void {
    if (this.#immediate !== undefined || this.destroyed || this.#eof) return;
    this.#immediate = scheduleImmediate(() => {
      this.#immediate = undefined;
      this.#readOnce();
    });
    if (!this.#referenced || this.isPaused()) this.#immediate.unref();
  }
  #readOnce(): void {
    if (this.destroyed || this.#eof || !this.#readWanted) return;
    try {
      let scratch = this.#scratch;
      if (scratch === undefined || scratch.length < this.#readSize) {
        scratch = new Uint8Array(this.#readSize);
        this.#scratch = scratch;
      }
      const target =
        scratch.length === this.#readSize
          ? scratch
          : scratch.subarray(0, this.#readSize);
      const count = readSync(this.fd, target);
      if (count === 0) {
        this.#eof = true;
        this.#readWanted = false;
        this.#closeWatch();
        this.push(null);
        this.read(0);
        return;
      }
      const chunk = Buffer.alloc(count);
      chunk.set(target.subarray(0, count));
      this.#readWanted = this.push(chunk);
      if (!this.destroyed && !this.#eof) {
        if (this.#watch !== undefined) {
          this.#watch.update(
            this.#readWanted && !this.isPaused() ? readReady : 0,
          );
          this.#syncRef();
        } else if (this.#unwatchable && this.#readWanted && !this.isPaused()) {
          this.#scheduleImmediateRead();
        }
      }
    } catch (error) {
      this.destroy(failure(error));
    }
  }
  #syncRef(): void {
    const active = this.#referenced && !this.isPaused();
    if (active) {
      this.#watch?.ref();
      this.#immediate?.ref();
    } else {
      this.#watch?.unref();
      this.#immediate?.unref();
    }
  }
  #closeWatch(): void {
    const current = this.#watch;
    this.#watch = undefined;
    current?.close();
    if (this.#immediate !== undefined) cancelImmediate(this.#immediate);
    this.#immediate = undefined;
  }
  override pause(): DescriptorReadable {
    super.pause();
    this.#watch?.update(0);
    this.#syncRef();
    return this;
  }
  override resume(): DescriptorReadable {
    super.resume();
    if (!this.destroyed && !this.#eof && this.#readWanted) {
      if (this.#watch !== undefined) this.#watch.update(readReady);
      else if (this.#unwatchable) this.#scheduleImmediateRead();
    }
    this.#syncRef();
    return this;
  }
  ref(): DescriptorReadable {
    this.#referenced = true;
    this.#syncRef();
    return this;
  }
  unref(): DescriptorReadable {
    this.#referenced = false;
    this.#syncRef();
    return this;
  }
  override _destroy(error: Error | null, done: Completion): void {
    this.#readWanted = false;
    this.#closeWatch();
    this.#scratch = undefined;
    done(error);
  }
}

export class DescriptorWritable extends Writable {
  readonly fd: number;
  readonly isTTY: true | undefined = undefined;
  constructor(descriptor: number, inherited: boolean = false) {
    super({ autoDestroy: !inherited });
    this.fd = fd(descriptor);
    this.endOnPipe = !inherited;
  }
  override _write(
    chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
    try {
      if (!(chunk instanceof Uint8Array))
        throw new TypeError("Expected a byte stream chunk");
      let offset = 0;
      while (offset < chunk.length) {
        const count = writeSync(this.fd, chunk, offset);
        if (count === 0) throw new Error("Descriptor write made no progress");
        offset += count;
      }
    } catch (error) {
      done(failure(error));
      return;
    }
    done();
  }
}

export class WorkerStdioReadable extends Readable<Buffer> {
  readonly fd = 0;
  readonly isTTY: true | undefined = undefined;
  readonly #startFn: Function | undefined;
  #started = false;
  constructor(subscribeFn: Function, startFn: unknown) {
    super();
    this.#startFn = typeof startFn === "function" ? startFn : undefined;
    Reflect.apply(subscribeFn, undefined, [
      (chunk: unknown): void => {
        if (!this.destroyed) {
          if (typeof chunk === "string") this.push(Buffer.from(chunk, "utf8"));
          else if (chunk instanceof Uint8Array)
            this.push(
              Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
            );
          else this.push(Buffer.from(String(chunk), "utf8"));
        }
      },
      (): void => {
        if (!this.destroyed) this.push(null);
      },
    ]);
  }
  override _read(_size: number): void {
    if (!this.#started && this.#startFn !== undefined) {
      this.#started = true;
      Reflect.apply(this.#startFn, undefined, []);
    }
  }
}

export class WorkerStdioWritable extends Writable {
  readonly fd: number;
  readonly isTTY: true | undefined = undefined;
  readonly #writeFn: Function;
  constructor(fdNum: number, writeFn: Function) {
    super({ autoDestroy: false });
    this.fd = fdNum;
    this.endOnPipe = false;
    this.#writeFn = writeFn;
  }
  override _write(
    chunk: unknown,
    _encoding: string | undefined,
    done: Completion,
  ): void {
    try {
      Reflect.apply(this.#writeFn, undefined, [chunk]);
    } catch (error) {
      done(failure(error));
      return;
    }
    done();
  }
}
