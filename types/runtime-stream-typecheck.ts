import { Buffer } from "node:buffer";
import {
  Duplex,
  PassThrough,
  Readable,
  Writable,
  compose,
  destroy,
  duplexPair,
  getDefaultHighWaterMark,
  isDestroyed,
  isDisturbed,
  isErrored,
  isReadable,
  isWritable,
  promises as streamPromises,
  setDefaultHighWaterMark,
} from "node:stream";
import { pipeline } from "node:stream/promises";
import * as consumers from "node:stream/consumers";
import {
  CompressionStream,
  DecompressionStream,
  ReadableStream,
  TextDecoderStream,
  TextEncoderStream,
  TransformStream,
  WritableStream,
} from "node:stream/web";

const input = Readable.from([1, 2]);
const textInput: Readable<string> = Readable.from("hello");
const bufferInput: Readable<Buffer> = Readable.from(Buffer.from("hi"));
const sizedChunk: Buffer | null = bufferInput.read(4);
const duplex = new Duplex<string, string>({
  encoding: "utf8",
  decodeStrings: false,
  construct(cb) {
    cb();
  },
  read(_size) {
    this.push(null);
  },
  write(chunk, _encoding, done) {
    chunk.toUpperCase();
    done();
  },
  writev(chunks, done) {
    chunks[0]?.chunk.toUpperCase();
    done();
  },
  final(done) {
    done();
  },
});
duplex.cork();
duplex.uncork();
const pt = new PassThrough<string>({ objectMode: true });
pt.unshift("prefix");
const [pairA, pairB] = duplexPair<string>({ objectMode: true });
const composed: Duplex = compose(
  pt,
  async function* (src: AsyncIterable<string>) {
    for await (const c of src) yield c.toUpperCase();
  },
);
const mapped: Promise<number[]> = input
  .filter((x) => x > 0)
  .map((x) => x * 2)
  .drop(0)
  .take(5)
  .toArray();
const reduced: Promise<number> = input.reduce((a, b) => a + b, 0);
const consumerText: Promise<string> = consumers.text(textInput);
const consumerBuf: Promise<Buffer> = consumers.buffer(bufferInput);
const consumerBytes: Promise<Uint8Array> = consumers.bytes(bufferInput);
const consumerAb: Promise<ArrayBuffer> = consumers.arrayBuffer(bufferInput);
const consumerJson: Promise<unknown> = consumers.json(textInput);
const consumerBlob = consumers.blob(bufferInput);
const hwm: number = getDefaultHighWaterMark(false);
setDefaultHighWaterMark(false, hwm);
const preds = [
  isReadable(input),
  isWritable(duplex),
  isErrored(input),
  isDisturbed(input),
  isDestroyed(input),
  input.readableEncoding,
  input.readableAborted,
  input.readableDidRead,
  duplex.writableAborted,
];
destroy(pairA);
const output = new Writable<number>({
  objectMode: true,
  write(value, _encoding, done) {
    value.toFixed();
    done();
  },
});
input.on("data", (value) => value.toFixed());
const running: Promise<void> = pipeline(input, output, {
  signal: new AbortController().signal,
});
const fnPipeline: Promise<unknown> = streamPromises.pipeline(
  input,
  async function* (src: AsyncIterable<number>) {
    for await (const n of src) yield String(n);
  },
  async function (src: AsyncIterable<string>) {
    let out = "";
    for await (const s of src) out += s;
    return out;
  },
);
const web = new ReadableStream<number>({
  pull(controller) {
    controller.enqueue(1);
  },
});
const fromWebR = Readable.fromWeb(web);
const toWebR = Readable.toWeb(input);
const fromWebW = Writable.fromWeb(new WritableStream<number>());
const toWebW = Writable.toWeb(output);
const fromWebD = Duplex.fromWeb(new TransformStream<number, number>());
const toWebD = Duplex.toWeb(duplex);
const fromD = Duplex.from([1, 2]);
const copy: Promise<void> = web.pipeTo(
  new WritableStream<number>({
    write(value) {
      value.toFixed();
    },
  }),
);
const encoderStream = new TextEncoderStream();
const decoderStream = new TextDecoderStream("utf-8", {
  fatal: true,
  ignoreBOM: true,
});
const compressedStream: ReadableStream<Uint8Array> = new ReadableStream<string>(
  {
    start(controller) {
      controller.enqueue("hello");
      controller.close();
    },
  },
)
  .pipeThrough(encoderStream)
  .pipeThrough(new CompressionStream("gzip"))
  .pipeThrough(new DecompressionStream("gzip"));
const decodedStream: ReadableStream<string> =
  compressedStream.pipeThrough(decoderStream);
const encoderEncoding: string = encoderStream.encoding;
const decoderMeta: [string, boolean, boolean] = [
  decoderStream.encoding,
  decoderStream.fatal,
  decoderStream.ignoreBOM,
];
const byteStream = new ReadableStream<Uint8Array>({
  type: "bytes",
  pull(controller) {
    const req = controller.byobRequest;
    if (req !== null && req.view !== null) {
      req.view[0] = 65;
      req.respond(1);
    }
    controller.close();
  },
});
const byobReader = byteStream.getReader({ mode: "byob" });
const ambientWebStreamCtors = [
  ReadableByteStreamController,
  ReadableStreamBYOBReader,
  ReadableStreamBYOBRequest,
];
void [
  textInput,
  sizedChunk,
  duplex,
  pairB,
  composed,
  mapped,
  reduced,
  consumerText,
  consumerBuf,
  consumerBytes,
  consumerAb,
  consumerJson,
  consumerBlob,
  preds,
  running,
  fnPipeline,
  fromWebR,
  toWebR,
  fromWebW,
  toWebW,
  fromWebD,
  toWebD,
  fromD,
  copy,
  decodedStream,
  encoderEncoding,
  decoderMeta,
  byobReader,
  ambientWebStreamCtors,
];
// @ts-expect-error The destination must accept the source element type.
pipeline(input, new Writable<string>());
// @ts-expect-error Web writers consume the declared element type.
new WritableStream<number>().getWriter().write("wrong");
