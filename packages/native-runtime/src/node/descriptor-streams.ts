import { Buffer } from "node:buffer";
import { Readable, Writable, type Completion } from "./stream.ts";
import { checked, fd } from "./fs-common.ts";
import { readSync, writeSync } from "./fs-sync.ts";
import { pollProcess } from "./posix-process.ts";

function failure(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Inherited descriptors belong to the process. Stream teardown only
 * stops observing them. The descriptor remains open. */
export class DescriptorReadable extends Readable<Buffer> {
  readonly fd: number;
  readonly isTTY: true | undefined = undefined;
  #timer: TintTimerHandle | undefined = undefined;
  #referenced = true;
  constructor(descriptor: number, options: { highWaterMark?: number } = {}) {
    super(options);
    this.fd = fd(descriptor);
  }
  override _read(size: number): void {
    this.#schedule(size, 0);
  }
  #schedule(size: number, delay: number): void {
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.destroyed) return;
      try {
        if (checked(pollProcess(this.fd, false, 0), "poll") === 0) {
          this.#schedule(size, 10);
          return;
        }
        const data = Buffer.alloc(Math.max(size, 1));
        const count = readSync(this.fd, data);
        this.push(count === 0 ? null : data.subarray(0, count));
      } catch (error) {
        this.destroy(failure(error));
      }
    }, delay);
    if (!this.#referenced || this.isPaused()) this.#timer.unref();
  }
  override pause(): DescriptorReadable {
    super.pause();
    this.#timer?.unref();
    return this;
  }
  override resume(): DescriptorReadable {
    super.resume();
    if (this.#referenced) this.#timer?.ref();
    return this;
  }
  ref(): DescriptorReadable {
    this.#referenced = true;
    if (!this.isPaused()) this.#timer?.ref();
    return this;
  }
  unref(): DescriptorReadable {
    this.#referenced = false;
    this.#timer?.unref();
    return this;
  }
  override _destroy(error: Error | null, done: Completion): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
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
  override _write(chunk: unknown, _encoding: string, done: Completion): void {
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
