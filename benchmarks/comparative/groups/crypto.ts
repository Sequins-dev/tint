import { Buffer } from "node:buffer";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  pbkdf2Sync,
  randomBytes,
  randomUUID,
  webcrypto,
} from "node:crypto";
import { hashMix, hashString, runBenchmarkGroup } from "../harness.ts";

const payload1k = Buffer.alloc(1024);
const payload64k = Buffer.alloc(65536);
for (let i = 0; i < payload1k.length; i++) payload1k[i] = (i * 19 + 3) & 0xff;
for (let i = 0; i < payload64k.length; i++) payload64k[i] = (i * 29 + 7) & 0xff;
const hmacKey = Buffer.from("0123456789abcdef0123456789abcdef", "utf8");
const aesKey = Buffer.alloc(32, 0x42);
const aesIv = Buffer.alloc(12, 0x24);
const pbkdf2Salt = Buffer.from("tint-benchmark-salt", "utf8");

runBenchmarkGroup("crypto", "default", [
  {
    name: "sha256-64k-x500",
    operations: 500,
    run: () => {
      let last = "";
      for (let i = 0; i < 500; i++) {
        last = createHash("sha256").update(payload64k).digest("hex");
      }
      return hashString(last);
    },
  },
  {
    name: "sha512-64k-x500",
    operations: 500,
    run: () => {
      let last = "";
      for (let i = 0; i < 500; i++) {
        last = createHash("sha512").update(payload64k).digest("hex");
      }
      return hashString(last);
    },
  },
  {
    name: "hmac-sha256-1k-x5k",
    operations: 5_000,
    run: () => {
      let last = "";
      for (let i = 0; i < 5_000; i++) {
        last = createHmac("sha256", hmacKey).update(payload1k).digest("hex");
      }
      return hashString(last);
    },
  },
  {
    name: "aes-256-gcm-roundtrip-16k-x500",
    operations: 500,
    run: () => {
      const plain = payload64k.subarray(0, 16384);
      let h = 0x811c9dc5;
      for (let i = 0; i < 500; i++) {
        const cipher = createCipheriv("aes-256-gcm", aesKey, aesIv);
        const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
        const tag = cipher.getAuthTag();
        const decipher = createDecipheriv("aes-256-gcm", aesKey, aesIv);
        decipher.setAuthTag(tag);
        const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
        h = hashMix(h, dec.length + dec[0]! + dec[dec.length - 1]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "pbkdf2-sha256-10k-x20",
    operations: 20,
    run: () => {
      let last = "";
      for (let i = 0; i < 20; i++) {
        last = pbkdf2Sync(
          "bench-password",
          pbkdf2Salt,
          10_000,
          32,
          "sha256",
        ).toString("hex");
      }
      return hashString(last);
    },
  },
  {
    name: "random-bytes-and-uuid-5k",
    operations: 5_000,
    run: () => {
      let total = 0;
      for (let i = 0; i < 5_000; i++) {
        const bytes = randomBytes(32);
        const id = randomUUID();
        total += bytes.length + id.length;
      }
      return total;
    },
  },
  {
    name: "webcrypto-subtle-digest-sha256-x500",
    operations: 500,
    run: async () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 500; i++) {
        const digest = new Uint8Array(
          await webcrypto.subtle.digest("SHA-256", payload1k),
        );
        h = hashMix(h, digest[0]! + (digest[31]! << 8));
      }
      return h >>> 0;
    },
  },
]);
