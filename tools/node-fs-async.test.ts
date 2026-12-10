import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";
import { m3p2FsAsyncSource, runNodeCoreSuiteCase } from "./node-core-suite.ts";

const fsBlockingPoolFixtureSource = `
import { Buffer } from "node:buffer";
import fs from "node:fs";
import fsp from "node:fs/promises";

function check(cond: boolean, label: string): void {
  if (!cond) throw new Error("FAIL: " + label);
}

export async function run(): Promise<number> {
  const dir = await fsp.mkdtemp("/tmp/tint-fs-pool-");

  // 1. Parallel readFile + non-blocking event-loop timer ticks.
  const bigPath = dir + "/big.bin";
  const bigSize = 24 * 1024 * 1024;
  const bigBuf = Buffer.alloc(bigSize, 0x5a);
  bigBuf[0] = 0x11;
  bigBuf[bigSize - 1] = 0x22;
  await fsp.writeFile(bigPath, bigBuf);

  let readTicks = 0;
  const readTimer = setInterval(() => {
    readTicks++;
  }, 1);
  const [r1, r2] = await Promise.all([
    fsp.readFile(bigPath),
    fsp.readFile(bigPath),
  ]);
  clearInterval(readTimer);
  check(r1.length === bigSize && r2.length === bigSize, "parallel readFile lengths");
  check(r1[0] === 0x11 && r1[bigSize - 1] === 0x22, "parallel readFile r1 contents");
  check(r2[0] === 0x11 && r2[bigSize - 1] === 0x22, "parallel readFile r2 contents");
  check(readTicks > 0, "event loop timer ticked during parallel readFile: " + readTicks);

  // 2. Concurrent metadata, copyFile, readdir, and callback readFile.
  const treeSrc = dir + "/tree-src";
  await fsp.mkdir(treeSrc + "/sub", { recursive: true });
  const writes: Promise<void>[] = [];
  for (let i = 0; i < 64; i++) {
    const sub = i % 2 === 0 ? treeSrc : treeSrc + "/sub";
    writes.push(fsp.writeFile(sub + "/f" + i + ".txt", "payload-" + i));
  }
  await Promise.all(writes);

  const treeDst = dir + "/tree-dst";
  let cpTicks = 0;
  const cpTimer = setInterval(() => {
    cpTicks++;
  }, 1);
  await fsp.cp(treeSrc, treeDst, { recursive: true });
  clearInterval(cpTimer);
  check(cpTicks > 0, "event loop timer ticked during fsp.cp: " + cpTicks);
  const copiedText = await fsp.readFile(treeDst + "/sub/f1.txt", "utf8");
  check(copiedText === "payload-1", "fsp.cp copied nested file");
  const copiedList = await fsp.readdir(treeDst, { recursive: true });
  check(copiedList.length === 65, "fsp.readdir recursive count: " + copiedList.length);

  // Parallel copyFile + stat.
  const copyOut = dir + "/copied-single.txt";
  await fsp.copyFile(treeSrc + "/f0.txt", copyOut);
  const st = await fsp.stat(copyOut);
  check(st.size === "payload-0".length, "copyFile size matches");

  // Non-blocking recursive rm.
  await fsp.rm(treeDst, { recursive: true, force: true });
  let missingAfterRm = false;
  try {
    await fsp.stat(treeDst);
  } catch (err: unknown) {
    missingAfterRm = (err as { code?: string }).code === "ENOENT";
  }
  check(missingAfterRm, "fsp.rm removed tree");

  // 3. Per-chunk AbortSignal cancellation on readFile (promise & callback) and writeFile.
  {
    const ac = new AbortController();
    const reason = new Error("abort-mid-read");
    const p = fsp.readFile(bigPath, { signal: ac.signal });
    setImmediate(() => ac.abort(reason));
    let aborted = false;
    try {
      await p;
    } catch (err: unknown) {
      const e = err as { name?: string; code?: string; cause?: unknown };
      aborted = e.name === "AbortError" && e.code === "ABORT_ERR" && e.cause === reason;
    }
    check(aborted, "fsp.readFile mid-flight AbortSignal rejects with AbortError");
  }

  {
    const ac = new AbortController();
    ac.abort(new Error("pre-aborted-cb"));
    let cbErr: unknown = null;
    await new Promise<void>((resolve) => {
      fs.readFile(bigPath, { signal: ac.signal }, (err) => {
        cbErr = err;
        resolve();
      });
    });
    check(
      (cbErr as { name?: string; code?: string } | null)?.code === "ABORT_ERR",
      "callback readFile pre-aborted delivers ABORT_ERR",
    );
  }

  {
    let syncFired = true;
    let enoentErr: unknown = null;
    await new Promise<void>((resolve) => {
      fs.readFile(dir + "/does-not-exist.bin", (err) => {
        check(!syncFired, "callback readFile ENOENT fires asynchronously");
        enoentErr = err;
        resolve();
      });
      syncFired = false;
    });
    check(
      (enoentErr as { code?: string } | null)?.code === "ENOENT",
      "callback readFile missing file delivers ENOENT",
    );
  }

  {
    const ac = new AbortController();
    const writeTarget = dir + "/aborted-write.bin";
    const p = fsp.writeFile(writeTarget, bigBuf, { signal: ac.signal });
    ac.abort(new Error("abort-write"));
    let aborted = false;
    try {
      await p;
    } catch (err: unknown) {
      aborted = (err as { code?: string }).code === "ABORT_ERR";
    }
    check(aborted, "fsp.writeFile AbortSignal rejects with ABORT_ERR");
  }

  // 4. ReadStream destroy while in-flight closes cleanly without leaking fd.
  {
    const rs = fs.createReadStream(bigPath, { highWaterMark: 65536 });
    let gotChunk = false;
    await new Promise<void>((resolve, reject) => {
      rs.on("error", reject);
      rs.on("close", () => resolve());
      rs.on("data", () => {
        if (!gotChunk) {
          gotChunk = true;
          rs.destroy();
        }
      });
    });
    check(gotChunk && rs.closed, "ReadStream destroy during streaming closes cleanly");
  }

  // 5. FileHandle.close waits for in-flight async operations.
  {
    const fh = await fsp.open(bigPath, "r");
    const scratch = Buffer.allocUnsafe(65536);
    const readOp = fh.read(scratch, 0, scratch.length, 0);
    const closeOp = fh.close();
    const res = await readOp;
    await closeOp;
    check(res.bytesRead === 65536 && fh.fd === -1, "FileHandle.close waited for pending read");
  }

  await fsp.rm(dir, { recursive: true, force: true });
  return 42;
}
`;

test("the asynchronous filesystem fixture matches Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-async-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(m3p2FsAsyncSource) +
          "\nconsole.log('fixture=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native async filesystem preserves identity, context, and descriptor lifetime", () => {
  runNodeCoreSuiteCase("m3p2-node-fs-async");
});

test("async fs blocking-pool concurrency, non-blocking timers, and AbortSignal match Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-pool-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(fsBlockingPoolFixtureSource) +
          "\nconsole.log('fs-blocking-pool=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    assert.equal(result.status, 0, result.stdout + "\n" + result.stderr);
    assert.match(result.stdout, /fs-blocking-pool=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native async fs offloads to blocking pool without stalling event loop (LLDB)", () => {
  verifyHostedFixture(
    fsBlockingPoolFixtureSource,
    "fs-blocking-pool-native",
    [
      ["node:buffer", "packages/native-runtime/src/node/buffer.ts"],
      ["node:fs", "packages/native-runtime/src/node/fs.ts"],
      ["node:fs/promises", "packages/native-runtime/src/node/fs-promises.ts"],
    ],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      runtimeEntry: "initializeGenerationalRuntime",
      managedBytes: 268435456,
      allocationCapacity: 4194304,
    },
  );
});
