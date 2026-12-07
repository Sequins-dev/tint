import { Buffer } from "node:buffer";
import { invalidArgument } from "./coded-errors.ts";

type ConsumerInput =
  AsyncIterable<unknown> | Iterable<unknown> | { getReader(): unknown };

export interface ConsumerBlobLike {
  readonly size: number;
  readonly type: string;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
  slice(start?: number, end?: number, type?: string): ConsumerBlobLike;
}

class FallbackBlob implements ConsumerBlobLike {
  readonly #bytes: Uint8Array;
  readonly type: string;
  constructor(bytes: Uint8Array, type = "") {
    this.#bytes = bytes;
    this.type = type;
  }
  get size(): number {
    return this.#bytes.byteLength;
  }
  async text(): Promise<string> {
    return new TextDecoder("utf-8").decode(this.#bytes);
  }
  async bytes(): Promise<Uint8Array> {
    return this.#bytes.slice();
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    const copy = new ArrayBuffer(this.#bytes.byteLength);
    new Uint8Array(copy).set(this.#bytes);
    return copy;
  }
  slice(start = 0, end = this.#bytes.byteLength, type = ""): ConsumerBlobLike {
    return new FallbackBlob(this.#bytes.slice(start, end), type.toLowerCase());
  }
}

function readStep(
  raw: unknown,
): { readonly done: boolean; readonly value: unknown } | undefined {
  if (raw === null || raw === undefined || typeof raw !== "object")
    return undefined;
  return {
    done: Boolean(Reflect.get(raw, "done")),
    value: Reflect.get(raw, "value"),
  };
}

async function* iterateStream(stream: unknown): AsyncGenerator<unknown> {
  if (
    stream === null ||
    stream === undefined ||
    (typeof stream !== "object" && typeof stream !== "function")
  )
    throw invalidArgument(
      "stream",
      "a Readable, ReadableStream, or AsyncIterable",
      stream,
    );
  const asyncIt: unknown = Reflect.get(stream, Symbol.asyncIterator);
  if (typeof asyncIt === "function") {
    const iterator: unknown = Reflect.apply(asyncIt, stream, []);
    if (
      iterator === null ||
      iterator === undefined ||
      typeof iterator !== "object"
    )
      throw invalidArgument("stream", "an async iterable", stream);
    const nextFn: unknown = Reflect.get(iterator, "next");
    if (typeof nextFn !== "function")
      throw invalidArgument("stream", "an async iterable", stream);
    for (;;) {
      const step = readStep(await Reflect.apply(nextFn, iterator, []));
      if (step === undefined || step.done) return;
      yield step.value;
    }
  }
  const getReader: unknown = Reflect.get(stream, "getReader");
  if (typeof getReader === "function") {
    const reader: unknown = Reflect.apply(getReader, stream, []);
    if (reader === null || reader === undefined || typeof reader !== "object")
      throw invalidArgument("stream", "a ReadableStream", stream);
    const readFn: unknown = Reflect.get(reader, "read");
    const releaseFn: unknown = Reflect.get(reader, "releaseLock");
    if (typeof readFn !== "function")
      throw invalidArgument("stream", "a ReadableStream", stream);
    try {
      for (;;) {
        const step = readStep(await Reflect.apply(readFn, reader, []));
        if (step === undefined || step.done) return;
        yield step.value;
      }
    } finally {
      if (typeof releaseFn === "function") Reflect.apply(releaseFn, reader, []);
    }
  }
  const syncIt: unknown = Reflect.get(stream, Symbol.iterator);
  if (typeof syncIt === "function") {
    const iterator: unknown = Reflect.apply(syncIt, stream, []);
    if (
      iterator === null ||
      iterator === undefined ||
      typeof iterator !== "object"
    )
      throw invalidArgument("stream", "an iterable", stream);
    const nextFn: unknown = Reflect.get(iterator, "next");
    if (typeof nextFn !== "function")
      throw invalidArgument("stream", "an iterable", stream);
    for (;;) {
      const step = readStep(Reflect.apply(nextFn, iterator, []));
      if (step === undefined || step.done) return;
      yield step.value;
    }
  }
  throw invalidArgument(
    "stream",
    "a Readable, ReadableStream, or AsyncIterable",
    stream,
  );
}

function chunkToBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array)
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (ArrayBuffer.isView(chunk))
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return Buffer.from(chunk);
  if (typeof chunk === "string") return Buffer.from(chunk, "utf8");
  return Buffer.from(String(chunk), "utf8");
}

export async function buffer(stream: ConsumerInput): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of iterateStream(stream))
    chunks.push(chunkToBuffer(chunk));
  return Buffer.concat(chunks);
}

export async function bytes(stream: ConsumerInput): Promise<Uint8Array> {
  const data = await buffer(stream);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export async function arrayBuffer(stream: ConsumerInput): Promise<ArrayBuffer> {
  const data = await buffer(stream);
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return copy;
}

export async function text(stream: ConsumerInput): Promise<string> {
  const decoder = new TextDecoder("utf-8");
  let output = "";
  for await (const chunk of iterateStream(stream)) {
    if (typeof chunk === "string") {
      output += decoder.decode() + chunk;
    } else if (chunk instanceof Uint8Array) {
      output += decoder.decode(chunk, { stream: true });
    } else if (ArrayBuffer.isView(chunk)) {
      output += decoder.decode(
        new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
        { stream: true },
      );
    } else if (chunk instanceof ArrayBuffer) {
      output += decoder.decode(new Uint8Array(chunk), { stream: true });
    } else {
      output += decoder.decode() + String(chunk);
    }
  }
  output += decoder.decode();
  return output;
}

export async function json(stream: ConsumerInput): Promise<unknown> {
  const content = await text(stream);
  return JSON.parse(content);
}

export async function blob(stream: ConsumerInput): Promise<unknown> {
  const parts: (Uint8Array | string)[] = [];
  const rawChunks: Buffer[] = [];
  for await (const chunk of iterateStream(stream)) {
    if (typeof chunk === "string") {
      parts.push(chunk);
      rawChunks.push(Buffer.from(chunk, "utf8"));
    } else if (chunk instanceof Uint8Array) {
      parts.push(chunk);
      rawChunks.push(
        Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
      );
    } else if (ArrayBuffer.isView(chunk)) {
      const view = new Uint8Array(
        chunk.buffer,
        chunk.byteOffset,
        chunk.byteLength,
      );
      parts.push(view);
      rawChunks.push(Buffer.from(view));
    } else if (chunk instanceof ArrayBuffer) {
      const view = new Uint8Array(chunk);
      parts.push(view);
      rawChunks.push(Buffer.from(view));
    } else {
      const str = String(chunk);
      parts.push(str);
      rawChunks.push(Buffer.from(str, "utf8"));
    }
  }
  const blobCtor: unknown = Reflect.get(globalThis, "Blob");
  if (typeof blobCtor === "function")
    return Reflect.construct(blobCtor, [parts]);
  const combined = Buffer.concat(rawChunks);
  return new FallbackBlob(
    new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
  );
}

export default { arrayBuffer, blob, buffer, bytes, json, text };
