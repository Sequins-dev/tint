import { Buffer } from "node:buffer";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { hashMix, runBenchmarkGroup } from "../harness.ts";

const chunk16k = Buffer.alloc(16384);
for (let i = 0; i < chunk16k.length; i++) chunk16k[i] = (i * 13 + 9) & 0xff;
const u8Chunk16k = new Uint8Array(
  chunk16k.buffer,
  chunk16k.byteOffset,
  chunk16k.byteLength,
);

runBenchmarkGroup("streams", "default", [
  {
    name: "node-stream-pipeline-1mb",
    operations: 64,
    run: async () => {
      let sent = 0;
      let totalBytes = 0;
      let h = 0x811c9dc5;
      const src = new Readable({
        read() {
          if (sent >= 64) {
            this.push(null);
            return;
          }
          sent++;
          this.push(chunk16k);
        },
      });
      const xform = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          const out = Buffer.from(chunk);
          out[0] = (out[0]! ^ 0x5a) & 0xff;
          cb(null, out);
        },
      });
      const sink = new Writable({
        write(chunk: Buffer, _enc, cb) {
          totalBytes += chunk.length;
          h = hashMix(h, chunk[0]! + chunk.length);
          cb();
        },
      });
      await pipeline(src, xform, sink);
      return hashMix(h, totalBytes);
    },
  },
  {
    name: "web-streams-pipe-1mb",
    operations: 64,
    run: async () => {
      let sent = 0;
      let totalBytes = 0;
      let h = 0x811c9dc5;
      const readable = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= 64) {
            controller.close();
            return;
          }
          sent++;
          controller.enqueue(u8Chunk16k);
        },
      });
      const transform = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          const out = new Uint8Array(chunk);
          out[0] = (out[0]! ^ 0x5a) & 0xff;
          controller.enqueue(out);
        },
      });
      const writable = new WritableStream<Uint8Array>({
        write(chunk) {
          totalBytes += chunk.byteLength;
          h = hashMix(h, chunk[0]! + chunk.byteLength);
        },
      });
      await readable.pipeThrough(transform).pipeTo(writable);
      return hashMix(h, totalBytes);
    },
  },
]);
