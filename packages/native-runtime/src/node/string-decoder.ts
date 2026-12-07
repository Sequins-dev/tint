import { Buffer } from "node:buffer";
import { bufferEncoding, type NodeBufferEncoding } from "./buffer-encoding.ts";
import { codedError, invalidArgument } from "./coded-errors.ts";

function decodeSlice(
  bytes: Uint8Array,
  start: number,
  end: number,
  encoding: NodeBufferEncoding,
): string {
  if (end <= start) return "";
  if (Buffer.isBuffer(bytes)) return bytes.toString(encoding, start, end);
  return Buffer.from(
    bytes.buffer,
    bytes.byteOffset + start,
    end - start,
  ).toString(encoding);
}

function trailingUTF8Width(
  bytes: Uint8Array,
  start: number,
  end: number,
): number {
  let at = end - 1;
  // Look back for a lead byte. Preserve structurally incomplete sequences
  // here, including malformed scalars, for the Buffer codec to replace.
  while (at >= start && end - at <= 3 && ((bytes[at] ?? 0) & 192) === 128) at--;
  if (at < start || end - at > 3) return 0;
  const lead = bytes[at] ?? 0;
  const width =
    lead >= 192 && lead < 224
      ? 2
      : lead >= 224 && lead < 240
        ? 3
        : lead >= 240 && lead < 248
          ? 4
          : 0;
  return width > end - at ? width : 0;
}

export class StringDecoder {
  readonly encoding: NodeBufferEncoding;
  readonly #last: Buffer = Buffer.alloc(4);
  #pending = 0;
  #total = 0;
  constructor(encoding?: string) {
    const selected =
      encoding === undefined || encoding === null || encoding === ""
        ? "utf8"
        : typeof encoding === "string"
          ? bufferEncoding(encoding)
          : undefined;
    if (selected === undefined)
      throw codedError(
        new TypeError("Unknown encoding: " + String(encoding)),
        "ERR_UNKNOWN_ENCODING",
      );
    this.encoding = selected;
  }

  get lastNeed(): number {
    return this.#total - this.#pending;
  }
  get lastTotal(): number {
    return this.#total;
  }
  get lastChar(): Buffer {
    return this.#last;
  }

  write(input: ArrayBufferView | string): string {
    if (typeof input === "string") return input;
    if (!ArrayBuffer.isView(input))
      throw invalidArgument(
        "buf",
        "an instance of Buffer, TypedArray, or DataView",
        input,
      );
    const current =
      input instanceof Uint8Array
        ? input
        : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    const length = current.length;
    if (length === 0) return "";
    let start = 0;
    let prefix = "";
    if (this.#pending !== 0) {
      if (this.encoding === "utf8") {
        while (
          start < length &&
          this.#pending < this.#total &&
          ((current[start] ?? 0) & 192) === 128
        ) {
          this.#last[this.#pending++] = current[start++] ?? 0;
        }
        if (this.#pending < this.#total && start === length) return "";
        prefix = this.#last.toString("utf8", 0, this.#pending);
        this.#pending = 0;
        this.#total = 0;
        if (start === length) return prefix;
      } else if (this.encoding === "utf16le") {
        const need = this.#total - this.#pending;
        const count = length < need ? length : need;
        for (let i = 0; i < count; i++)
          this.#last[this.#pending++] = current[i] ?? 0;
        start = count;
        if (this.#pending < this.#total) return "";
        if (this.#pending === 2 && this.#total === 2) {
          const high = this.#last[1] ?? 0;
          if (high >= 216 && high <= 219) {
            this.#total = 4;
            const more = length - start < 2 ? length - start : 2;
            for (let i = 0; i < more; i++)
              this.#last[this.#pending++] = current[start++] ?? 0;
            if (this.#pending < 4) return "";
          }
        }
        prefix = this.#last.toString("utf16le", 0, this.#total);
        this.#pending = 0;
        this.#total = 0;
        if (start === length) return prefix;
      } else {
        const need = this.#total - this.#pending;
        const count = length < need ? length : need;
        for (let i = 0; i < count; i++)
          this.#last[this.#pending++] = current[i] ?? 0;
        start = count;
        if (this.#pending < this.#total) return "";
        prefix = this.#last.toString(this.encoding, 0, this.#total);
        this.#pending = 0;
        this.#total = 0;
        if (start === length) return prefix;
      }
    }
    const remaining = length - start;
    let tail = 0;
    let total = 0;
    switch (this.encoding) {
      case "utf8": {
        total = trailingUTF8Width(current, start, length);
        if (total !== 0) {
          tail = 1;
          while (((current[length - tail] ?? 0) & 192) === 128) tail++;
        }
        break;
      }
      case "utf16le":
        if (remaining % 2 !== 0) {
          tail = 1;
          total = 2;
        } else {
          const high = current[length - 1] ?? 0;
          if (high >= 216 && high <= 219) {
            tail = 2;
            total = 4;
          }
        }
        break;
      case "base64":
      case "base64url":
        tail = remaining % 3;
        if (tail !== 0) total = 3;
        break;
    }
    this.#pending = tail;
    this.#total = total;
    const bodyEnd = length - tail;
    if (tail !== 0) {
      for (let i = 0; i < tail; i++) this.#last[i] = current[bodyEnd + i] ?? 0;
    }
    if (bodyEnd === start) return prefix;
    const body = decodeSlice(current, start, bodyEnd, this.encoding);
    return prefix.length === 0 ? body : prefix + body;
  }

  end(input?: ArrayBufferView | string): string {
    const text = input === undefined ? "" : this.write(input);
    const tail =
      this.#pending === 0
        ? ""
        : this.#last.toString(this.encoding, 0, this.#pending);
    this.#pending = 0;
    this.#total = 0;
    return text + tail;
  }

  text(input: Uint8Array, offset: number): string {
    this.#pending = 0;
    this.#total = 0;
    return this.write(input.subarray(offset));
  }
}
export default { StringDecoder };
