import { Buffer } from "node:buffer";
import {
  createHash,
  createCipheriv,
  createSign,
  createVerify,
} from "node:crypto";
import process, { stdin, stdout, stderr } from "node:process";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  createGzip,
  createGunzip,
  gzip,
  gzipSync,
  zstdCompressSync,
} from "node:zlib";

const archive: Buffer = gzipSync("input");
const length: number = zstdCompressSync(archive, { info: true }).engine
  .bytesWritten;
gzip("input", (_error, data) => data.toString("hex"));

const hash = createHash("sha256");
const digest: string = hash.update(archive).digest("hex");
const cipher = createCipheriv(
  "aes-128-cbc",
  Buffer.alloc(16),
  Buffer.alloc(16),
);
const output: Buffer = cipher.update(digest);
const signing = createSign("sha256");
const signed: Buffer = signing.update(output).sign("test key");
const verified: boolean = createVerify("sha256")
  .update(output)
  .verify("test key", signed);

const lines = createInterface({ input: stdin, output: stdout });
const fd: 2 = stderr.fd;
const compression: Promise<void> = pipeline(
  Readable.from([archive]),
  createGzip(),
  createGunzip(),
  hash,
);
void [length, verified, process, lines, fd, compression];

// @ts-expect-error a compression input must be a byte source or a string
gzipSync(42);
// @ts-expect-error cipher keys must contain bytes
createCipheriv("aes-128-cbc", 0, null);
// @ts-expect-error stdin is a readable stream
stdin.write("input");
