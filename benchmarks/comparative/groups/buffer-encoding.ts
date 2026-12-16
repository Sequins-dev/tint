import { Buffer } from "node:buffer";
import { hashMix, hashString, runBenchmarkGroup } from "../harness.ts";

const asciiText =
  "The quick brown fox jumps over the lazy dog 0123456789! ".repeat(256);
const utf8Text = "Hello 世界 🌍 café naïve résumé 日本語テスト ".repeat(192);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");
const asciiBytes = encoder.encode(asciiText);
const utf8Bytes = encoder.encode(utf8Text);
const rawBuf = Buffer.alloc(16384);
for (let i = 0; i < rawBuf.length; i++) rawBuf[i] = (i * 31 + 17) & 0xff;
const needle = Buffer.from([
  rawBuf[12000]!,
  rawBuf[12001]!,
  rawBuf[12002]!,
  rawBuf[12003]!,
]);
const b64Input =
  "Tint AOT runtime comparative benchmark payload 0123456789abcdef!".repeat(16);

runBenchmarkGroup("buffer-encoding", "default", [
  {
    name: "buffer-base64-roundtrip-500",
    operations: 500,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 500; i++) {
        const b64 = rawBuf.toString("base64");
        const back = Buffer.from(b64, "base64");
        h = hashMix(h, back.length + back[i % back.length]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "buffer-hex-roundtrip-500",
    operations: 500,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 500; i++) {
        const hex = rawBuf.toString("hex");
        const back = Buffer.from(hex, "hex");
        h = hashMix(h, back.length + back[i % back.length]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "buffer-concat-and-indexof-2k",
    operations: 2_000,
    run: () => {
      let h = 0x811c9dc5;
      const a = rawBuf.subarray(0, 4096);
      const b = rawBuf.subarray(4096, 12288);
      for (let i = 0; i < 2_000; i++) {
        const joined = Buffer.concat([a, b]);
        const pos = joined.indexOf(needle);
        h = hashMix(h, joined.length + pos);
      }
      return h >>> 0;
    },
  },
  {
    name: "text-encoder-ascii-2k",
    operations: 2_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 2_000; i++) {
        const out = encoder.encode(asciiText);
        h = hashMix(h, out.length + out[i % out.length]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "text-decoder-utf8-2k",
    operations: 2_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 2_000; i++) {
        const out = decoder.decode(utf8Bytes);
        h = hashMix(h, out.length + out.charCodeAt(i % out.length));
      }
      return h >>> 0;
    },
  },
  {
    name: "text-decoder-ascii-2k",
    operations: 2_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 2_000; i++) {
        const out = decoder.decode(asciiBytes);
        h = hashMix(h, out.length + out.charCodeAt(i % out.length));
      }
      return h >>> 0;
    },
  },
  {
    name: "atob-btoa-roundtrip-5k",
    operations: 5_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 5_000; i++) {
        const enc = btoa(b64Input);
        const dec = atob(enc);
        h = hashMix(h, dec.length);
      }
      return hashMix(h, hashString(btoa(b64Input)));
    },
  },
]);
