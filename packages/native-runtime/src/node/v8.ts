import { Buffer } from "node:buffer";
import { invalidArgument } from "./coded-errors.ts";
import { residentMemoryBytes } from "./posix-process.ts";

const HEADER_MAGIC_0 = 0xff;
const HEADER_MAGIC_1 = 0x0f;

const TAG_UNDEFINED = 0x01;
const TAG_NULL = 0x02;
const TAG_TRUE = 0x03;
const TAG_FALSE = 0x04;
const TAG_NUMBER = 0x05;
const TAG_BIGINT = 0x06;
const TAG_STRING = 0x07;
const TAG_DATE = 0x08;
const TAG_REGEXP = 0x09;
const TAG_ARRAY = 0x0a;
const TAG_OBJECT = 0x0b;
const TAG_MAP = 0x0c;
const TAG_SET = 0x0d;
const TAG_ARRAYBUFFER = 0x0e;
const TAG_BUFFER = 0x0f;
const TAG_UINT8ARRAY = 0x10;
const TAG_INT32ARRAY = 0x11;
const TAG_FLOAT64ARRAY = 0x12;
const TAG_ERROR = 0x13;
const TAG_REF = 0x14;

export class Serializer {
  #chunks: Uint8Array[] = [];
  #totalLength = 0;

  writeHeader(): void {
    this.writeRawBytes(new Uint8Array([HEADER_MAGIC_0, HEADER_MAGIC_1]));
  }

  writeUint32(value: number): void {
    const buf = Buffer.allocUnsafe(4);
    buf.writeUInt32LE(value >>> 0, 0);
    this.writeRawBytes(buf);
  }

  writeUint64(hi: number, lo: number): void {
    const buf = Buffer.allocUnsafe(8);
    buf.writeUInt32LE(lo >>> 0, 0);
    buf.writeUInt32LE(hi >>> 0, 4);
    this.writeRawBytes(buf);
  }

  writeDouble(value: number): void {
    const buf = Buffer.allocUnsafe(8);
    buf.writeDoubleLE(value, 0);
    this.writeRawBytes(buf);
  }

  writeRawBytes(buffer: ArrayBufferView): void {
    const copy = new Uint8Array(buffer.byteLength);
    copy.set(
      new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    );
    this.#chunks.push(copy);
    this.#totalLength += copy.byteLength;
  }

  #writeByte(b: number): void {
    this.#chunks.push(new Uint8Array([b & 0xff]));
    this.#totalLength += 1;
  }

  #writeStringRaw(str: string): void {
    const encoded = Buffer.from(str, "utf8");
    this.writeUint32(encoded.byteLength);
    if (encoded.byteLength > 0) this.writeRawBytes(encoded);
  }

  writeValue(value: unknown): boolean {
    const seen = new Map<object, number>();
    let nextId = 0;

    const encode = (val: unknown): void => {
      if (val === undefined) {
        this.#writeByte(TAG_UNDEFINED);
        return;
      }
      if (val === null) {
        this.#writeByte(TAG_NULL);
        return;
      }
      if (typeof val === "boolean") {
        this.#writeByte(val ? TAG_TRUE : TAG_FALSE);
        return;
      }
      if (typeof val === "number") {
        this.#writeByte(TAG_NUMBER);
        this.writeDouble(val);
        return;
      }
      if (typeof val === "bigint") {
        this.#writeByte(TAG_BIGINT);
        this.#writeStringRaw(val.toString(10));
        return;
      }
      if (typeof val === "string") {
        this.#writeByte(TAG_STRING);
        this.#writeStringRaw(val);
        return;
      }
      if (typeof val !== "object") {
        throw new Error("Unable to serialize value of type " + typeof val);
      }

      const existing = seen.get(val);
      if (existing !== undefined) {
        this.#writeByte(TAG_REF);
        this.writeUint32(existing);
        return;
      }
      seen.set(val, nextId++);

      if (val instanceof Date) {
        this.#writeByte(TAG_DATE);
        this.writeDouble(val.getTime());
        return;
      }
      if (val instanceof RegExp) {
        this.#writeByte(TAG_REGEXP);
        this.#writeStringRaw(val.source);
        this.#writeStringRaw(val.flags);
        return;
      }
      if (Buffer.isBuffer(val)) {
        this.#writeByte(TAG_BUFFER);
        this.writeUint32(val.byteLength);
        if (val.byteLength > 0) this.writeRawBytes(val);
        return;
      }
      if (val instanceof Uint8Array) {
        this.#writeByte(TAG_UINT8ARRAY);
        this.writeUint32(val.byteLength);
        if (val.byteLength > 0) this.writeRawBytes(val);
        return;
      }
      if (val instanceof Int32Array) {
        this.#writeByte(TAG_INT32ARRAY);
        this.writeUint32(val.byteLength);
        if (val.byteLength > 0) this.writeRawBytes(val);
        return;
      }
      if (val instanceof Float64Array) {
        this.#writeByte(TAG_FLOAT64ARRAY);
        this.writeUint32(val.byteLength);
        if (val.byteLength > 0) this.writeRawBytes(val);
        return;
      }
      if (val instanceof ArrayBuffer) {
        this.#writeByte(TAG_ARRAYBUFFER);
        this.writeUint32(val.byteLength);
        if (val.byteLength > 0) this.writeRawBytes(new Uint8Array(val));
        return;
      }
      if (val instanceof Error) {
        this.#writeByte(TAG_ERROR);
        this.#writeStringRaw(val.name);
        this.#writeStringRaw(val.message);
        return;
      }
      if (Array.isArray(val)) {
        this.#writeByte(TAG_ARRAY);
        this.writeUint32(val.length);
        for (let i = 0; i < val.length; i++) {
          encode(val[i]);
        }
        return;
      }
      if (val instanceof Map) {
        this.#writeByte(TAG_MAP);
        this.writeUint32(val.size);
        for (const [k, v] of val.entries()) {
          encode(k);
          encode(v);
        }
        return;
      }
      if (val instanceof Set) {
        this.#writeByte(TAG_SET);
        this.writeUint32(val.size);
        for (const item of val.values()) {
          encode(item);
        }
        return;
      }

      this.#writeByte(TAG_OBJECT);
      const keys = Object.keys(val);
      this.writeUint32(keys.length);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key === undefined) continue;
        this.#writeStringRaw(key);
        encode(Reflect.get(val, key));
      }
    };

    encode(value);
    return true;
  }

  releaseBuffer(): Buffer {
    const out = Buffer.allocUnsafe(this.#totalLength);
    let offset = 0;
    for (let i = 0; i < this.#chunks.length; i++) {
      const chunk = this.#chunks[i];
      if (chunk === undefined) continue;
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.#chunks = [];
    this.#totalLength = 0;
    return out;
  }
}

export class Deserializer {
  #buffer: Buffer;
  #offset = 0;

  constructor(buffer: ArrayBufferView) {
    if (!ArrayBuffer.isView(buffer)) {
      throw invalidArgument("buffer", "an ArrayBufferView", buffer);
    }
    this.#buffer = Buffer.from(
      buffer.buffer,
      buffer.byteOffset,
      buffer.byteLength,
    );
  }

  readHeader(): boolean {
    if (this.#offset + 2 > this.#buffer.byteLength) {
      throw new Error("Unable to deserialize cloned data.");
    }
    const b0 = this.#buffer[this.#offset++];
    const b1 = this.#buffer[this.#offset++];
    if (b0 !== HEADER_MAGIC_0 || b1 !== HEADER_MAGIC_1) {
      throw new Error("Unable to deserialize cloned data.");
    }
    return true;
  }

  readUint32(): number {
    if (this.#offset + 4 > this.#buffer.byteLength) {
      throw new Error("Unexpected end of serialized data");
    }
    const val = this.#buffer.readUInt32LE(this.#offset);
    this.#offset += 4;
    return val;
  }

  readUint64(): [number, number] {
    const lo = this.readUint32();
    const hi = this.readUint32();
    return [hi, lo];
  }

  readDouble(): number {
    if (this.#offset + 8 > this.#buffer.byteLength) {
      throw new Error("Unexpected end of serialized data");
    }
    const val = this.#buffer.readDoubleLE(this.#offset);
    this.#offset += 8;
    return val;
  }

  readRawBytes(length: number): Buffer {
    if (this.#offset + length > this.#buffer.byteLength) {
      throw new Error("Unexpected end of serialized data");
    }
    const out = Buffer.from(
      this.#buffer.subarray(this.#offset, this.#offset + length),
    );
    this.#offset += length;
    return out;
  }

  #readByte(): number {
    if (this.#offset >= this.#buffer.byteLength) {
      throw new Error("Unexpected end of serialized data");
    }
    const b = this.#buffer[this.#offset++];
    return b ?? 0;
  }

  #readStringRaw(): string {
    const len = this.readUint32();
    if (len === 0) return "";
    return this.readRawBytes(len).toString("utf8");
  }

  readValue(): unknown {
    const objects: unknown[] = [];

    const decode = (): unknown => {
      const tag = this.#readByte();
      if (tag === TAG_UNDEFINED) return undefined;
      if (tag === TAG_NULL) return null;
      if (tag === TAG_TRUE) return true;
      if (tag === TAG_FALSE) return false;
      if (tag === TAG_NUMBER) return this.readDouble();
      if (tag === TAG_BIGINT) return BigInt(this.#readStringRaw());
      if (tag === TAG_STRING) return this.#readStringRaw();
      if (tag === TAG_REF) {
        const id = this.readUint32();
        return objects[id];
      }
      if (tag === TAG_DATE) {
        const d = new Date(this.readDouble());
        objects.push(d);
        return d;
      }
      if (tag === TAG_REGEXP) {
        const source = this.#readStringRaw();
        const flags = this.#readStringRaw();
        const re = new RegExp(source, flags);
        objects.push(re);
        return re;
      }
      if (tag === TAG_BUFFER) {
        const len = this.readUint32();
        const b = this.readRawBytes(len);
        objects.push(b);
        return b;
      }
      if (tag === TAG_UINT8ARRAY) {
        const len = this.readUint32();
        const b = this.readRawBytes(len);
        const arr = new Uint8Array(len);
        arr.set(b);
        objects.push(arr);
        return arr;
      }
      if (tag === TAG_INT32ARRAY) {
        const byteLen = this.readUint32();
        const b = this.readRawBytes(byteLen);
        const ab = new ArrayBuffer(byteLen);
        new Uint8Array(ab).set(b);
        const arr = new Int32Array(ab);
        objects.push(arr);
        return arr;
      }
      if (tag === TAG_FLOAT64ARRAY) {
        const byteLen = this.readUint32();
        const b = this.readRawBytes(byteLen);
        const ab = new ArrayBuffer(byteLen);
        new Uint8Array(ab).set(b);
        const arr = new Float64Array(ab);
        objects.push(arr);
        return arr;
      }
      if (tag === TAG_ARRAYBUFFER) {
        const len = this.readUint32();
        const b = this.readRawBytes(len);
        const ab = new ArrayBuffer(len);
        new Uint8Array(ab).set(b);
        objects.push(ab);
        return ab;
      }
      if (tag === TAG_ERROR) {
        const name = this.#readStringRaw();
        const message = this.#readStringRaw();
        const err =
          name === "TypeError"
            ? new TypeError(message)
            : name === "RangeError"
              ? new RangeError(message)
              : new Error(message);
        err.name = name;
        objects.push(err);
        return err;
      }
      if (tag === TAG_ARRAY) {
        const len = this.readUint32();
        const arr: unknown[] = [];
        objects.push(arr);
        for (let i = 0; i < len; i++) {
          arr.push(decode());
        }
        return arr;
      }
      if (tag === TAG_MAP) {
        const size = this.readUint32();
        const map = new Map<unknown, unknown>();
        objects.push(map);
        for (let i = 0; i < size; i++) {
          const k = decode();
          const v = decode();
          map.set(k, v);
        }
        return map;
      }
      if (tag === TAG_SET) {
        const size = this.readUint32();
        const set = new Set<unknown>();
        objects.push(set);
        for (let i = 0; i < size; i++) {
          set.add(decode());
        }
        return set;
      }
      if (tag === TAG_OBJECT) {
        const count = this.readUint32();
        const obj: Record<string, unknown> = {};
        objects.push(obj);
        for (let i = 0; i < count; i++) {
          const key = this.#readStringRaw();
          obj[key] = decode();
        }
        return obj;
      }
      throw new Error("Unable to deserialize cloned data.");
    };

    return decode();
  }
}

export class DefaultSerializer extends Serializer {}
export class DefaultDeserializer extends Deserializer {}

export function serialize(value: unknown): Buffer {
  const s = new Serializer();
  s.writeHeader();
  s.writeValue(value);
  return s.releaseBuffer();
}

export function deserialize(buffer: ArrayBufferView): unknown {
  const d = new Deserializer(buffer);
  d.readHeader();
  return d.readValue();
}

export interface HeapStatistics {
  total_heap_size: number;
  total_heap_size_executable: number;
  total_physical_size: number;
  total_available_size: number;
  used_heap_size: number;
  heap_size_limit: number;
  malloced_memory: number;
  peak_malloced_memory: number;
  does_zap_garbage: number;
  number_of_native_contexts: number;
  number_of_detached_contexts: number;
  total_global_handles_size: number;
  used_global_handles_size: number;
  external_memory: number;
}

export function getHeapStatistics(): HeapStatistics {
  const rss = residentMemoryBytes();
  return {
    total_heap_size: rss,
    total_heap_size_executable: 0,
    total_physical_size: rss,
    total_available_size: rss,
    used_heap_size: rss,
    heap_size_limit: rss * 2,
    malloced_memory: 0,
    peak_malloced_memory: 0,
    does_zap_garbage: 0,
    number_of_native_contexts: 1,
    number_of_detached_contexts: 0,
    total_global_handles_size: 0,
    used_global_handles_size: 0,
    external_memory: 0,
  };
}

export interface HeapSpaceStatistics {
  space_name: string;
  space_size: number;
  space_used_size: number;
  space_available_size: number;
  physical_space_size: number;
}

export function getHeapSpaceStatistics(): HeapSpaceStatistics[] {
  const rss = residentMemoryBytes();
  return [
    {
      space_name: "new_space",
      space_size: 0,
      space_used_size: 0,
      space_available_size: 0,
      physical_space_size: 0,
    },
    {
      space_name: "old_space",
      space_size: rss,
      space_used_size: rss,
      space_available_size: 0,
      physical_space_size: rss,
    },
  ];
}

export interface HeapCodeStatistics {
  code_and_metadata_size: number;
  bytecode_and_metadata_size: number;
  external_script_source_size: number;
  cpu_profiler_metadata_size: number;
}

export function getHeapCodeStatistics(): HeapCodeStatistics {
  return {
    code_and_metadata_size: 0,
    bytecode_and_metadata_size: 0,
    external_script_source_size: 0,
    cpu_profiler_metadata_size: 0,
  };
}

export function cachedDataVersionTag(): number {
  return 0x54494e54; // "TINT"
}

export function setFlagsFromString(_flags: string): void {
  // No-op: Tint does not use V8 runtime flags.
}

export const startupSnapshot = {
  isBuildingSnapshot(): boolean {
    return false;
  },
};

export default {
  Serializer,
  Deserializer,
  DefaultSerializer,
  DefaultDeserializer,
  serialize,
  deserialize,
  getHeapStatistics,
  getHeapSpaceStatistics,
  getHeapCodeStatistics,
  cachedDataVersionTag,
  setFlagsFromString,
  startupSnapshot,
};
