import { Buffer } from "node:buffer";
import { Duplex, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ReadableStream, WritableStream } from "node:stream/web";

const input = Readable.from([1, 2]);
const textInput: Readable<string> = Readable.from("hello");
const bufferInput: Readable<Buffer> = Readable.from(Buffer.from("hi"));
const sizedChunk: Buffer | null = bufferInput.read(4);
const duplex = new Duplex<string, string>({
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
const web = new ReadableStream<number>({
  pull(controller) {
    controller.enqueue(1);
  },
});
const copy: Promise<void> = web.pipeTo(
  new WritableStream<number>({
    write(value) {
      value.toFixed();
    },
  }),
);
void [textInput, sizedChunk, duplex, running, copy];
// @ts-expect-error The destination must accept the source element type.
pipeline(input, new Writable<string>());
// @ts-expect-error Web writers consume the declared element type.
new WritableStream<number>().getWriter().write("wrong");
