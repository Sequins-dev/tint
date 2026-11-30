import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const compression = `
import zlib, {
  gzip, gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync,
  inflateRawSync, unzipSync, brotliCompressSync, brotliDecompressSync,
  zstdCompressSync, zstdDecompressSync, createGzip, createGunzip,
  createBrotliCompress, createBrotliDecompress, createZstdCompress,
  createZstdDecompress, constants, crc32,
} from "node:zlib";
import { Buffer } from "node:buffer";
import { Readable, Writable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
export async function run(): Promise<number> {
  if (zlib.gzipSync !== gzipSync || crc32("123456789") !== 3421780262) return 1;
  const text: string = "compress this 🌲";
  const input = Buffer.from(text);
  if (gunzipSync(gzipSync(input)).toString() !== text) return 2;
  if (unzipSync(deflateSync(input)).toString() !== text) return 3;
  if (inflateSync(deflateSync(input)).toString() !== text) return 4;
  if (inflateRawSync(deflateRawSync(input)).toString() !== text) return 5;
  if (brotliDecompressSync(brotliCompressSync(input)).toString() !== text) return 6;
  if (zstdDecompressSync(zstdCompressSync(input)).toString() !== text) return 7;
  try { gunzipSync(gzipSync(input).subarray(0, 8)); return 8; }
  catch (error) { if (error.code !== "Z_BUF_ERROR") return 9; }
  let after = false;
  const pending = new Promise((resolve, reject) => {
    gzip(input, (error, output) => {
      if (error) reject(error);
      else resolve(after && gunzipSync(output).toString() === text);
    });
  });
  after = true;
  if (!await pending) return 10;
  for (const pair of [
    [createGzip, createGunzip],
    [createBrotliCompress, createBrotliDecompress],
    [createZstdCompress, createZstdDecompress],
  ]) {
    const chunks = [];
    const enc = pair[0]({highWaterMark: 1});
    const dec = pair[1]();
    if (!(enc instanceof Transform)) return 11;
    await pipeline(Readable.from([input.subarray(0, 5), input.subarray(5)]), enc, dec,
      new Writable({write(chunk, encoding, done) { chunks.push(chunk); done(); }}));
    if (Buffer.concat(chunks).toString() !== text) return 12;
  }
  const flushed = new Promise((resolve, reject) => {
    const encoder = createGzip();
    encoder.on("error", reject);
    encoder.resume();
    encoder.write(input);
    encoder.flush(constants.Z_SYNC_FLUSH, () => {
      encoder.end();
      resolve(encoder.bytesWritten === input.length);
    });
  });
  return await flushed ? 42 : 13;
}
`;

const stdio = `
import process, { stdin, stdout, stderr } from "node:process";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
export async function run(): Promise<number> {
  if (process.stdin !== stdin || process.stdout !== stdout || process.stderr !== stderr) return 1;
  if (stdin.fd !== 0 || stdout.fd !== 1 || stderr.fd !== 2) return 2;
  if (typeof stdin.on !== "function" || typeof stdin.pause !== "function") return 3;
  const rl = createInterface({ input: stdin, output: stdout, terminal: false });
  if (process.argv.includes("--read-stdin")) {
    const lines: string[] = [];
    for await (const line of rl) lines.push(line);
    if (lines.join("|") !== "one|two") return 4;
  } else rl.close();
  const src = Readable.from(["stdout through pipe\\n"]);
  src.pipe(stdout);
  await new Promise(resolve => src.on("end", resolve));
  if (stdout.writableEnded) return 5;
  await new Promise((resolve, reject) => stderr.write("stderr through write\\n",
    error => error ? reject(error) : resolve()));
  return 42;
}
`;

// Fixed RSA fixture key. Used to test the sign/verify stream lifecycle.
const fixturePrivateKey =
  "-----BEGIN PRIVATE KEY-----\nMIICdwIBADANBgkqhkiG9w0BAQEFAASCAmEwggJdAgEAAoGBAMIEBunYTAFdAaFW\ndV4gZPT69lcB+oHEKEw953tQSHaDxKjrpg/dfGR7ZB/Mru+c9nsUL9M9jZaWpMAR\nVaxzrNb1doWmH16GEIeXEplyX6FhBaddbDLIrWgLbv1O0kBs2xLfi/25GXn3W44f\n7czUArKnJziBgQeSNqhDWUJKrGrvAgMBAAECgYAddX0TPrtzrYqU08roauTJad3D\nolJGJ+Gyiee/CpamICXZPEavvAKqQy4Vwf+B9IRcddk5Kux3xBHp8/fdQocorFRi\n3m/rPCFymOCB3nN4Y+MHgUrCGZF/owQl96U36WfgurM8UcZWmnyTGtVR4oeK/idE\nlyd74GbOmTC8co4CEQJBAPwuD+5QEqcv5+MuPpksFPmhL2E4as25noSq0NUheglF\nywim+S3MlQOlYX1jsKQeg9r5/C2ifndXzCMLYaW04BcCQQDE9Ghe5+y1akp9WZ7r\nsI4yDTIhcmNoof+xOEaeSz7fsOgs0g6g5LGvOWnaObkyc/PKMGgTp7ZpV9l5+gUX\nOvrpAkEAqetjoqFjoDGAXyxm05DHZVi9cxWvqYUcEaqDYkjXUO4tG1xe5ARImBdU\ndEe62ysQj3kH+bvW2RVYoHhnyF7y6wJAElNzirEl01OKjtNR+Dg7Yujba0VLfqbk\nNcc4uu3hccryL4l0FwBwkA9VjBqm4szrODr81Cdcz7x+3dynsJuqUQJBAOeTPYw6\nDmIIEOiXqCmsud8wm+kKBRvqp5DJ155eqjYRsKnvw5Pn/ApGMywWtp/0r6e0CtsQ\nehGW3tC/RbUoWzg=\n-----END PRIVATE KEY-----\n";
const fixturePublicKey =
  "-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDCBAbp2EwBXQGhVnVeIGT0+vZX\nAfqBxChMPed7UEh2g8So66YP3Xxke2QfzK7vnPZ7FC/TPY2WlqTAEVWsc6zW9XaF\nph9ehhCHlxKZcl+hYQWnXWwyyK1oC279TtJAbNsS34v9uRl591uOH+3M1AKypyc4\ngYEHkjaoQ1lCSqxq7wIDAQAB\n-----END PUBLIC KEY-----\n";
const crypto = `
import { createHash, createHmac, createCipheriv, createDecipheriv, createSign, createVerify, Sign, Verify } from "node:crypto";
import { Buffer } from "node:buffer";
import { Readable, Writable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
export async function run(): Promise<number> {
  const data = Buffer.from("abc");
  for (const make of [() => createHash("sha256"), () => createHmac("sha256", "key")]) {
    const expected = make().update(data).digest("hex");
    const stream = make().setEncoding("hex");
    if (!(stream instanceof Transform)) return 1;
    const hashes = [];
    stream.on("readable", () => {
      let chunk;
      while ((chunk = stream.read()) !== null) hashes.push(chunk);
    });
    await pipeline(Readable.from([data.subarray(0, 1), data.subarray(1)]), stream);
    if (hashes.join("") !== expected) return 2;
  }
  const key = Buffer.alloc(16, 5), iv = Buffer.alloc(16, 6);
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  const decipher = createDecipheriv("aes-128-cbc", key, iv);
  const decoded = [];
  await pipeline(Readable.from([data]), cipher, decipher,
    new Writable({write(chunk, encoding, done) { decoded.push(chunk); done(); }}));
  if (Buffer.concat(decoded).toString() !== "abc") return 3;
  const signer = createSign("sha256");
  const verifier = createVerify("sha256");
  if (!(signer instanceof Sign) || !(verifier instanceof Verify)) return 4;
  await pipeline(Readable.from([data.subarray(0, 1), data.subarray(1)]), signer);
  const signature = signer.sign(${JSON.stringify(fixturePrivateKey)});
  await pipeline(Readable.from([data]), verifier);
  if (!verifier.verify(${JSON.stringify(fixturePublicKey)}, signature)) return 5;
  if (createVerify("sha256").update("wrong").verify(${JSON.stringify(fixturePublicKey)}, signature)) return 6;
  return 42;
}
`;

const runtime = "packages/native-runtime/src/node/";
const stream = [
  ["node:buffer", runtime + "buffer.ts"],
  ["node:stream", runtime + "stream.ts"],
  ["node:stream/promises", runtime + "stream-promises.ts"],
] satisfies [string, string][];

for (const [name, source, dependencies] of [
  [
    "compression",
    compression,
    [["node:zlib", runtime + "zlib-public.ts"], ...stream],
  ],
  [
    "stdio",
    stdio,
    [
      ["node:process", runtime + "process-stdio.ts"],
      ["node:readline", runtime + "readline.ts"],
      ...stream,
    ],
  ],
  [
    "crypto",
    crypto,
    [["node:crypto", runtime + "crypto-streams.ts"], ...stream],
  ],
] satisfies [string, string, [string, string][]][]) {
  test(name + " matches Node", () => {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          '\nconsole.log("fixture=" + await run());',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  });
  test(name + " runs natively", () => {
    verifyHostedFixture(
      name === "crypto" ? stripTypeScriptTypes(source) : source,
      "m3p5-" + name,
      dependencies,
      [],
      [],
      [],
      {
        nodeEventLoop: true,
        managedBytes: 134217728,
        allocationCapacity: 1048576,
      },
    );
  });
}
