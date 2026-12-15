import { Buffer } from "node:buffer";
import {
  brotliCompressSync,
  brotliDecompressSync,
  crc32,
  deflateRawSync,
  gunzipSync,
  gzipSync,
  inflateRawSync,
} from "node:zlib";
import { hashMix, runBenchmarkGroup } from "../harness.ts";

const textSample =
  '{"id":42,"service":"tint-bench","region":"us-east-1","tags":["aot","arm64","fast"],"payload":"The quick brown fox jumps over the lazy dog 0123456789"}\n'.repeat(
    256,
  );
const payload32k = Buffer.from(textSample, "utf8");
const payload1k = payload32k.subarray(0, 1024);

runBenchmarkGroup("zlib", "default", [
  {
    name: "gzip-gunzip-32k-x100",
    operations: 100,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 100; i++) {
        const z = gzipSync(payload32k);
        const out = gunzipSync(z);
        h = hashMix(h, out.length + out[i % out.length]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "deflate-inflate-raw-1k-x1k",
    operations: 1_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 1_000; i++) {
        const z = deflateRawSync(payload1k);
        const out = inflateRawSync(z);
        h = hashMix(h, out.length + out[i % out.length]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "brotli-roundtrip-32k-x30",
    operations: 30,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 30; i++) {
        const z = brotliCompressSync(payload32k);
        const out = brotliDecompressSync(z);
        h = hashMix(h, out.length + out[i % out.length]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "crc32-32k-x2k",
    operations: 2_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 2_000; i++) {
        h = hashMix(h, crc32(payload32k));
      }
      return h >>> 0;
    },
  },
]);
