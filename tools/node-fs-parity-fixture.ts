export const m3p6FsParitySource = `
import fs, { constants } from "node:fs";
import fsp from "node:fs/promises";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import process, { argv, platform } from "node:process";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

function check(ok: unknown, label: string): void {
  if (!ok) throw new Error("FAIL: " + label);
}

function expectSyncThrow(
  fn: () => unknown,
  label: string,
  expectedCode: string,
  expectedName?: string,
  expectedMsgPart?: string,
): void {
  let caught: unknown = undefined;
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    caught = err;
  }
  if (!threw) throw new Error("FAIL (did not throw): " + label);
  const err = caught as { name?: string; code?: string; message?: string };
  if (err.code !== expectedCode)
    throw new Error(
      "FAIL code for " +
        label +
        ": got " +
        String(err.code) +
        " expected " +
        expectedCode +
        " msg=" +
        String(err.message),
    );
  if (expectedName !== undefined && err.name !== expectedName)
    throw new Error(
      "FAIL name for " + label + ": got " + String(err.name) + " expected " + expectedName,
    );
  if (
    expectedMsgPart !== undefined &&
    (typeof err.message !== "string" || !err.message.includes(expectedMsgPart))
  )
    throw new Error(
      "FAIL msg for " +
        label +
        ": got " +
        JSON.stringify(err.message) +
        " expected to include " +
        JSON.stringify(expectedMsgPart),
    );
}

export async function run(): Promise<number> {
  if (argv[2] === "--deleted-cwd-probe" && typeof argv[3] === "string") {
    fs.rmdirSync(argv[3]);
    let caught: unknown = undefined;
    try {
      process.cwd();
    } catch (err) {
      caught = err;
    }
    const err = caught as {
      name?: string;
      code?: string;
      errno?: number;
      syscall?: string;
      message?: string;
    };
    check(caught instanceof Error, "deleted cwd throws Error");
    check(err.name === "Error", "deleted cwd error name");
    check(err.code === "ENOENT", "deleted cwd error code");
    check(err.errno === -2, "deleted cwd error errno");
    check(err.syscall === "uv_cwd", "deleted cwd error syscall");
    check(
      typeof err.message === "string" &&
        err.message.includes("ENOENT") &&
        err.message.includes("uv_cwd"),
      "deleted cwd error message",
    );
    return 42;
  }
  const base = argv[1] && argv[1].startsWith("/") ? argv[1] : "/tmp";
  const dir = fs.mkdtempSync(base + "/tint-fs-parity-");
  const isNode24 =
    typeof process.versions?.node === "string" &&
    process.versions.node.startsWith("24.");
  let stage = "init";
  try {
    // 1. Data-path correctness: empty, small, exact 64KiB, odd >64KiB, multi-MiB
    stage = "readFileSync-sizes";
    const emptyFile = dir + "/empty.bin";
    fs.writeFileSync(emptyFile, Buffer.alloc(0));
    const emptyBuf = fs.readFileSync(emptyFile);
    check(Buffer.isBuffer(emptyBuf) && emptyBuf.length === 0, "empty readFileSync");
    check(fs.readFileSync(emptyFile, "utf8") === "", "empty readFileSync utf8");

    const oddSize = 200003;
    const oddData = Buffer.alloc(oddSize);
    for (let i = 0; i < oddSize; i++) oddData[i] = (i * 31 + 7) & 255;
    const oddFile = dir + "/odd.bin";
    fs.writeFileSync(oddFile, oddData);
    const oddRead = fs.readFileSync(oddFile);
    check(
      oddRead.length === oddSize && oddRead.equals(oddData),
      "odd 200003B readFileSync round-trip",
    );

    const exact64k = Buffer.alloc(65536, 0x5a);
    const exactFile = dir + "/64k.bin";
    fs.writeFileSync(exactFile, exact64k);
    check(fs.readFileSync(exactFile).equals(exact64k), "exact 64KiB readFileSync");

    // Pre-seeked fd returns fewer bytes than fstat.size (shrunk/partial read path)
    const seekFd = fs.openSync(oddFile, "r");
    try {
      const skip = Buffer.alloc(100);
      check(fs.readSync(seekFd, skip, 0, 100, 0) === 100, "pre-seek read");
      // Position is still 0 after pread; advance file offset with sequential read
      check(fs.readSync(seekFd, skip, 0, 100, null) === 100, "advance offset");
      const rest = fs.readFileSync(seekFd);
      check(
        rest.length === oddSize - 100 && rest.equals(oddData.subarray(100)),
        "readFileSync on pre-seeked fd",
      );
    } finally {
      fs.closeSync(seekFd);
    }

    // 2. readvSync / writevSync: 0, 1, multi (Buffer, Uint8Array, DataView, subarray, empty)
    stage = "vector-io";
    const vecFile = dir + "/vec.bin";
    const vfd = fs.openSync(vecFile, "w+");
    try {
      check(fs.writevSync(vfd, [], 0) === 0, "writev empty");
      check(fs.readvSync(vfd, [Buffer.alloc(0)], 0) === 0, "readv zero-len");
      check(fs.writevSync(vfd, [Buffer.from("solo")], 0) === 4, "writev single");
      const soloOut = Buffer.alloc(4);
      check(
        fs.readvSync(vfd, [soloOut], 0) === 4 && soloOut.toString() === "solo",
        "readv single",
      );
      const bigChunk = Buffer.alloc(10000, 0x42);
      const dvBuf = new ArrayBuffer(6);
      const dv = new DataView(dvBuf, 1, 4);
      dv.setUint8(0, 65);
      dv.setUint8(1, 66);
      dv.setUint8(2, 67);
      dv.setUint8(3, 68);
      const sub = new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 4);
      const written = fs.writevSync(
        vfd,
        [Buffer.alloc(0), dv, sub, bigChunk],
        0,
      );
      check(written === 4 + 3 + 10000, "writev multi count");
      const r1 = new Uint8Array(2);
      const r2 = new DataView(new ArrayBuffer(5));
      const r3 = Buffer.alloc(10000);
      const readCount = fs.readvSync(vfd, [r1, Buffer.alloc(0), r2, r3], 0);
      check(readCount === 10007, "readv multi count");
      check(r1[0] === 65 && r1[1] === 66, "readv r1");
      check(
        r2.getUint8(0) === 67 &&
          r2.getUint8(1) === 68 &&
          r2.getUint8(2) === 1 &&
          r2.getUint8(3) === 2 &&
          r2.getUint8(4) === 3,
        "readv r2",
      );
      check(r3[0] === 0x42 && r3[9999] === 0x42, "readv r3");
    } finally {
      fs.closeSync(vfd);
    }

    // 3. Large readdirSync (>250 entries) + Dirent own-property shape
    stage = "readdir-large";
    const bigDir = dir + "/bigdir";
    fs.mkdirSync(bigDir);
    for (let i = 0; i < 300; i++) {
      fs.writeFileSync(bigDir + "/f" + String(i).padStart(3, "0"), "");
    }
    const bigList = fs.readdirSync(bigDir);
    check(
      bigList.length === 300 && bigList[0] === "f000" && bigList[299] === "f299",
      "readdirSync 300 entries sorted",
    );
    const bigDirents = fs.readdirSync(bigDir, { withFileTypes: true });
    check(bigDirents.length === 300 && bigDirents[0].isFile(), "readdirSync dirents");
    check(
      Object.keys(bigDirents[0]).join("|") === "name|parentPath",
      "Dirent own keys exclude mode: " + Object.keys(bigDirents[0]).join("|"),
    );

    // 4. Stats precision, own keys, lazy Date getters, and StatFs.frsize
    stage = "stats-metadata";
    const metaFile = dir + "/meta.txt";
    fs.writeFileSync(metaFile, "hello");
    const targetDate = new Date(1500000000123);
    fs.utimesSync(metaFile, 1000000000.123456789, targetDate);
    const st = fs.statSync(metaFile);
    if (!isNode24) {
      check(
        st.mtimeMs === 1500000000123,
        "Stats.mtimeMs exact: got " + String(st.mtimeMs),
      );
      check(
        st.atimeMs === 1000000000123.4568,
        "Stats.atimeMs exact: got " + String(st.atimeMs),
      );
    }
    check(
      Object.keys(st).join("|") ===
        "dev|mode|nlink|uid|gid|rdev|blksize|ino|size|blocks|atimeMs|mtimeMs|ctimeMs|birthtimeMs",
      "Stats own keys before Date access: " + Object.keys(st).join("|"),
    );
    const firstMtime = st.mtime;
    check(
      firstMtime instanceof Date &&
        firstMtime.toISOString() === "2017-07-14T02:40:00.123Z",
      "Stats.mtime lazy Date value",
    );
    check(st.mtime === firstMtime, "Stats.mtime cached own prop");
    if (!isNode24)
      check(
        Object.keys(st).includes("mtime"),
        "Stats.mtime materialized as own key",
      );

    // Pre-1970 date precision
    const pre1970 = new Date(-123456789);
    fs.utimesSync(metaFile, pre1970, pre1970);
    const stPre = fs.statSync(metaFile);
    check(
      Math.round(stPre.mtimeMs) === pre1970.getTime(),
      "Stats pre-1970 mtimeMs: got " + String(stPre.mtimeMs),
    );

    const sfs = fs.statfsSync(dir);
    if (!isNode24) {
      check(
        Object.keys(sfs).sort().join("|") ===
          "bavail|bfree|blocks|bsize|ffree|files|frsize|type",
        "StatFs keys include frsize: " + Object.keys(sfs).sort().join("|"),
      );
      check(typeof sfs.frsize === "number" && sfs.frsize > 0, "StatFs.frsize number");
      const sfsBig = fs.statfsSync(dir, { bigint: true });
      check(typeof sfsBig.frsize === "bigint" && sfsBig.frsize > 0n, "StatFs.frsize bigint");
    }

    // 5. Extended errno (ESPIPE on FIFO), mkdtemp template path, watch syscall, copyFile darwin errors
    stage = "error-metadata";
    const fifoPath = dir + "/test.fifo";
    const mk = spawnSync("mkfifo", [fifoPath]);
    check(mk.status === 0, "mkfifo");
    const fifoFd = fs.openSync(fifoPath, constants.O_RDWR | constants.O_NONBLOCK);
    try {
      let spipeErr: unknown;
      try {
        fs.readSync(fifoFd, Buffer.alloc(4), 0, 4, 0);
      } catch (e) {
        spipeErr = e;
      }
      const se = spipeErr as { code?: string; errno?: number; syscall?: string; message?: string };
      check(
        se?.code === "ESPIPE" &&
          se?.errno === -29 &&
          se?.syscall === "read" &&
          se?.message === "ESPIPE: invalid seek, read",
        "pread on FIFO reports ESPIPE: " + JSON.stringify(se),
      );
    } finally {
      fs.closeSync(fifoFd);
    }

    let mkdtempErr: unknown;
    try {
      fs.mkdtempSync(dir + "/nope/x-");
    } catch (e) {
      mkdtempErr = e;
    }
    const me = mkdtempErr as { code?: string; path?: string; message?: string };
    check(
      me?.code === "ENOENT" &&
        me?.path === dir + "/nope/x-XXXXXX" &&
        typeof me?.message === "string" &&
        me.message.includes("x-XXXXXX"),
      "mkdtemp error includes template XXXXXX: " + JSON.stringify(me),
    );

    let watchErr: unknown;
    try {
      fs.watch(dir + "/missing-watch");
    } catch (e) {
      watchErr = e;
    }
    const we = watchErr as { code?: string; syscall?: string };
    check(
      we?.code === "ENOENT" && we?.syscall === "watch",
      "fs.watch missing reports syscall watch: " + JSON.stringify(we),
    );

    if (platform === "darwin") {
      let cpDirErr: unknown;
      try {
        fs.copyFileSync(dir, dir + "/out-dir");
      } catch (e) {
        cpDirErr = e;
      }
      check(
        (cpDirErr as { code?: string })?.code === "ENOTSUP",
        "copyFileSync dir on darwin gives ENOTSUP: " + JSON.stringify(cpDirErr),
      );
      let cloneErr: unknown;
      try {
        fs.copyFileSync(metaFile, dir + "/out-clone", constants.COPYFILE_FICLONE_FORCE);
      } catch (e) {
        cloneErr = e;
      }
      check(
        (cloneErr as { code?: string })?.code === "ENOSYS",
        "copyFileSync FICLONE_FORCE on darwin gives ENOSYS: " + JSON.stringify(cloneErr),
      );
    }

    // 6. realpathSync lexical '..' vs realpathSync.native physical '..'
    stage = "realpath-lexical";
    fs.mkdirSync(dir + "/d1/sub", { recursive: true });
    fs.symlinkSync(dir + "/d1/sub", dir + "/lnk");
    const realRoot = fs.realpathSync(dir);
    check(
      fs.realpathSync(dir + "/lnk/..") === realRoot,
      "realpathSync resolves .. lexically",
    );
    check(
      fs.realpathSync.native(dir + "/lnk/..") === realRoot + "/d1",
      "realpathSync.native resolves .. physically",
    );

    // 7. Argument validation timing & exact error codes (sync throw before scheduling!)
    stage = "arg-validation";
    let cbInvoked = 0;
    const neverCb = (): void => {
      cbInvoked++;
    };
    const anyFs = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
    expectSyncThrow(
      () => anyFs.open(metaFile, "zz", neverCb),
      "fs.open bad flag",
      "ERR_INVALID_ARG_VALUE",
      "TypeError",
      "The argument 'flags' is invalid. Received 'zz'",
    );
    expectSyncThrow(
      () => anyFs.readFile(metaFile, "bogus", neverCb),
      "fs.readFile bad encoding",
      "ERR_INVALID_ARG_VALUE",
      "TypeError",
      "is invalid encoding",
    );
    expectSyncThrow(
      () => anyFs.mkdir(dir + "/m", { mode: "abc" }, neverCb),
      "fs.mkdir bad mode string",
      "ERR_INVALID_ARG_VALUE",
      "TypeError",
      "options.mode",
    );
    expectSyncThrow(
      () => anyFs.writeFile(metaFile, 123, neverCb),
      "fs.writeFile number data",
      "ERR_INVALID_ARG_TYPE",
      "TypeError",
      'The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView',
    );
    expectSyncThrow(
      () => anyFs.access(metaFile, 99, neverCb),
      "fs.access bad mode",
      "ERR_OUT_OF_RANGE",
      "RangeError",
    );
    expectSyncThrow(
      () => anyFs.chmod(metaFile, neverCb),
      "fs.chmod missing mode",
      "ERR_INVALID_ARG_TYPE",
      "TypeError",
    );
    expectSyncThrow(
      () => anyFs.symlink(metaFile, dir + "/bad-sym", "bogus", neverCb),
      "fs.symlink bad type",
      "ERR_INVALID_ARG_VALUE",
      "TypeError",
    );
    expectSyncThrow(
      () => anyFs.readFile(metaFile, { signal: 123 }, neverCb),
      "fs.readFile bad signal",
      "ERR_INVALID_ARG_TYPE",
      "TypeError",
    );
    expectSyncThrow(
      () => anyFs.createReadStream({}),
      "createReadStream invalid path",
      "ERR_INVALID_ARG_TYPE",
      "TypeError",
    );
    expectSyncThrow(
      () => anyFs.createWriteStream({}),
      "createWriteStream invalid path",
      "ERR_INVALID_ARG_TYPE",
      "TypeError",
    );

    const rfd = fs.openSync(metaFile, null as unknown as string);
    try {
      expectSyncThrow(
        () => anyFs.read(rfd, Buffer.alloc(4), 5, 1, 0, neverCb),
        "fs.read out-of-range offset",
        "ERR_OUT_OF_RANGE",
        "RangeError",
      );
      check(
        (fs.readSync as unknown as (...a: unknown[]) => number)(
          rfd,
          Buffer.alloc(4),
          0,
          undefined,
          null,
        ) === 0,
        "readSync length undefined returns 0",
      );
    } finally {
      // fs.close without callback must succeed!
      fs.close(rfd);
    }

    // chmodSync without mode must throw and leave permissions intact!
    fs.chmodSync(metaFile, 0o644);
    expectSyncThrow(
      () => anyFs.chmodSync(metaFile),
      "chmodSync without mode",
      "ERR_INVALID_ARG_TYPE",
      "TypeError",
    );
    check(
      (fs.statSync(metaFile).mode & 0o777) === 0o644,
      "chmodSync without mode leaves permissions unchanged",
    );
    // Mode > 0xffff accepted (not masked to 16 bits before validation)
    fs.chmodSync(metaFile, 0o100644);
    expectSyncThrow(
      () => fs.readFileSync(metaFile, "buffer"),
      "readFileSync buffer encoding",
      "ERR_UNKNOWN_ENCODING",
      "TypeError",
    );
    expectSyncThrow(
      () => anyFs.statSync("a\\0b"),
      "null byte path",
      "ERR_INVALID_ARG_VALUE",
      "TypeError",
      "without null bytes",
    );
    expectSyncThrow(
      () => anyFs.statSync(123),
      "bad path type",
      "ERR_INVALID_ARG_TYPE",
      "TypeError",
      "of type string or an instance of Buffer or URL",
    );
    // Allow a tick to confirm neverCb was never called
    await new Promise((r) => setImmediate(r));
    check(cbInvoked === 0, "invalid callback args never scheduled callback");

    // 8. Promises / FileHandle / Dir parity
    stage = "promises-filehandle-dir";
    const wf = dir + "/iter-write.txt";
    await fsp.writeFile(wf, ["x", Buffer.from("y")]);
    check(fs.readFileSync(wf, "utf8") === "xy", "fsp.writeFile iterable");

    async function* asyncChunks(): AsyncGenerator<string | Buffer> {
      yield "a";
      yield Buffer.from("b");
    }
    await fsp.writeFile(wf, asyncChunks());
    check(fs.readFileSync(wf, "utf8") === "ab", "fsp.writeFile asyncIterable");

    await fsp.appendFile(wf, Readable.from(["c", Buffer.from("d")]));
    check(fs.readFileSync(wf, "utf8") === "abcd", "fsp.appendFile Readable");

    // Abort signal between chunks
    const abortCtrl = new AbortController();
    async function* abortingChunks(): AsyncGenerator<string> {
      yield "first";
      abortCtrl.abort("mid-stream");
      yield "second";
    }
    let abortErr: unknown;
    try {
      await fsp.writeFile(dir + "/abort.txt", abortingChunks(), {
        signal: abortCtrl.signal,
      });
    } catch (e) {
      abortErr = e;
    }
    check(
      (abortErr as { code?: string; cause?: unknown })?.code === "ABORT_ERR" &&
        (abortErr as { cause?: unknown })?.cause === "mid-stream",
      "fsp.writeFile iterable aborts between chunks",
    );

    let badDataErr: unknown;
    try {
      await (fsp.writeFile as unknown as (...a: unknown[]) => Promise<void>)(wf, 123);
    } catch (e) {
      badDataErr = e;
    }
    check(
      (badDataErr as { code?: string })?.code === "ERR_INVALID_ARG_TYPE",
      "fsp.writeFile bad data rejects ERR_INVALID_ARG_TYPE",
    );

    // FileHandle EventEmitter, close event, closed error shape, readLines, fd: FileHandle
    const linesFile = dir + "/lines.txt";
    fs.writeFileSync(linesFile, "one\\ntwo\\r\\nthree");
    const fh1 = await fsp.open(linesFile, "r");
    check(fh1 instanceof EventEmitter, "FileHandle instanceof EventEmitter");
    let fh1CloseCount = 0;
    fh1.on("close", () => fh1CloseCount++);
    const lines: string[] = [];
    for await (const line of fh1.readLines()) lines.push(line);
    check(lines.join(",") === "one,two,three", "FileHandle.readLines: " + lines.join(","));
    await fh1.close();
    check(fh1CloseCount === 1, "FileHandle close event emitted once: " + String(fh1CloseCount));

    let closedReadErr: unknown;
    try {
      await fh1.read();
    } catch (e) {
      closedReadErr = e;
    }
    const cre = closedReadErr as {
      code?: string;
      errno?: unknown;
      syscall?: string;
      message?: string;
    };
    check(
      cre?.code === "EBADF" &&
        cre?.errno === undefined &&
        cre?.syscall === "read" &&
        cre?.message === "file closed",
      "closed FileHandle read error shape: " + JSON.stringify(cre),
    );

    // createReadStream / createWriteStream with { fd: FileHandle }
    const fh2 = await fsp.open(linesFile, "r");
    let fh2Closed = false;
    fh2.on("close", () => {
      fh2Closed = true;
    });
    const rsFromFh = fs.createReadStream(null, { fd: fh2 });
    let streamed = "";
    for await (const chunk of rsFromFh) streamed += chunk.toString();
    await new Promise((r) => setImmediate(r));
    check(
      streamed === "one\\ntwo\\r\\nthree" && fh2.fd === -1 && fh2Closed,
      "createReadStream({ fd: FileHandle }) reads and auto-closes",
    );

    const outFhFile = dir + "/out-fh.txt";
    const fh3 = await fsp.open(outFhFile, "w");
    let fh3Closed = false;
    fh3.on("close", () => {
      fh3Closed = true;
    });
    const wsFromFh = fs.createWriteStream(null, { fd: fh3 });
    await new Promise<void>((resolve, reject) => {
      wsFromFh.on("close", () => resolve());
      wsFromFh.on("error", reject);
      wsFromFh.cork();
      wsFromFh.write("hello ");
      wsFromFh.write("world");
      wsFromFh.uncork();
      wsFromFh.end();
    });
    check(
      fs.readFileSync(outFhFile, "utf8") === "hello world" &&
        fh3.fd === -1 &&
        fh3Closed,
      "createWriteStream({ fd: FileHandle }) with cork/_writev",
    );

    // Dir Symbol.dispose, no Symbol.iterator, opendir missing error shape
    const openedDir = fs.opendirSync(dir);
    check(typeof openedDir[Symbol.dispose] === "function", "Dir[Symbol.dispose]");
    check(
      (openedDir as unknown as Record<symbol, unknown>)[Symbol.iterator] === undefined,
      "Dir has no Symbol.iterator",
    );
    openedDir[Symbol.dispose]();
    expectSyncThrow(() => openedDir.readSync(), "Dir closed after dispose", "ERR_DIR_CLOSED");

    let opendirErr: unknown;
    try {
      fs.opendirSync(dir + "/no-such-dir");
    } catch (e) {
      opendirErr = e;
    }
    const ode = opendirErr as {
      code?: string;
      syscall?: string;
      path?: unknown;
      message?: string;
    };
    check(
      ode?.code === "ENOENT" &&
        ode?.syscall === "opendir" &&
        ode?.path === undefined &&
        ode?.message === "ENOENT: no such file or directory, opendir",
      "opendirSync missing error shape: " + JSON.stringify(ode),
    );

    // 9. Stream lifecycle, URL path normalization, short-read slab copy, _writev corked
    stage = "streams-lifecycle";
    const smallFile = dir + "/small10.bin";
    fs.writeFileSync(smallFile, "0123456789");
    const rsUrl = fs.createReadStream(pathToFileURL(smallFile));
    check(typeof rsUrl.path === "string" && rsUrl.path === smallFile, "ReadStream.path normalized from URL");
    const smallChunks: Buffer[] = [];
    for await (const chunk of rsUrl) smallChunks.push(chunk as Buffer);
    check(
      smallChunks.length === 1 &&
        smallChunks[0].length === 10 &&
        smallChunks[0].buffer.byteLength < 65536,
      "ReadStream short read does not pin 64KiB backing buffer",
    );
    // ReadStream.close(cb) after EOF
    await new Promise<void>((resolve, reject) => {
      rsUrl.close((err) => (err ? reject(err) : resolve()));
    });
    // ReadStream.close(cb) early -> ERR_STREAM_PREMATURE_CLOSE
    const rsEarly = fs.createReadStream(oddFile);
    const earlyErr = await new Promise<unknown>((resolve) => {
      rsEarly.close((err) => resolve(err));
    });
    check(
      (earlyErr as { code?: string })?.code === "ERR_STREAM_PREMATURE_CLOSE",
      "ReadStream.close(cb) early reports ERR_STREAM_PREMATURE_CLOSE",
    );

    // FileHandle.readableWebStream short read does not pin 64KiB backing store
    const webFh = await fsp.open(smallFile, "r");
    try {
      const reader = webFh.readableWebStream().getReader();
      const first = await reader.read();
      check(
        !first.done &&
          first.value.length === 10 &&
          first.value.buffer.byteLength < 65536,
        "readableWebStream short read does not pin 64KiB backing buffer",
      );
      await reader.cancel();
    } finally {
      await webFh.close();
    }

    // WriteStream URL path, corked _writev, pending after close, close(cb) after close
    const wsFile = dir + "/ws-cork.bin";
    const ws = fs.createWriteStream(pathToFileURL(wsFile));
    check(typeof ws.path === "string" && ws.path === wsFile, "WriteStream.path normalized from URL");
    await new Promise<void>((resolve, reject) => {
      ws.on("close", () => resolve());
      ws.on("error", reject);
      ws.cork();
      for (let i = 0; i < 64; i++) ws.write(Buffer.alloc(128, i & 255));
      ws.uncork();
      ws.end();
    });
    check(ws.bytesWritten === 64 * 128, "WriteStream corked bytesWritten");
    check(ws.pending === true, "WriteStream.pending is true after close");
    const wsBuf = fs.readFileSync(wsFile);
    check(
      wsBuf.length === 64 * 128 && wsBuf[0] === 0 && wsBuf[128] === 1 && wsBuf[63 * 128] === 63,
      "WriteStream corked content matches",
    );
    await new Promise<void>((resolve) => {
      ws.close(() => resolve());
    });

    // 10. watchFile on missing file, bigint option, and chmod 000 no-crash
    stage = "watchFile";
    const missingWatch = dir + "/missing-stat-watch.txt";
    let missingCalls = 0;
    let missingZero = false;
    await new Promise<void>((resolve) => {
      fs.watchFile(missingWatch, { interval: 20 }, (curr, prev) => {
        missingCalls++;
        if (curr.size === 0 && prev.size === 0 && curr.mtimeMs === 0)
          missingZero = true;
      });
      setTimeout(() => {
        fs.unwatchFile(missingWatch);
        resolve();
      }, 90);
    });
    check(
      missingCalls === 1 && missingZero,
      "watchFile missing fires once with zeroed stats: calls=" + String(missingCalls),
    );

    let bigintSeen = false;
    await new Promise<void>((resolve) => {
      fs.watchFile(missingWatch, { interval: 20, bigint: true }, (curr, prev) => {
        if (typeof curr.size === "bigint" && typeof prev.size === "bigint")
          bigintSeen = true;
        fs.unwatchFile(missingWatch);
        resolve();
      });
      setTimeout(() => {
        fs.unwatchFile(missingWatch);
        resolve();
      }, 200);
    });
    check(bigintSeen, "watchFile supports bigint option");

    const lockedDir = dir + "/locked";
    fs.mkdirSync(lockedDir);
    fs.writeFileSync(lockedDir + "/inside", "x");
    fs.chmodSync(lockedDir, 0o000);
    try {
      await new Promise<void>((resolve) => {
        fs.watchFile(lockedDir + "/inside", { interval: 20 }, () => {});
        setTimeout(() => {
          fs.unwatchFile(lockedDir + "/inside");
          resolve();
        }, 70);
      });
    } finally {
      fs.chmodSync(lockedDir, 0o700);
    }

    // 11. Kernel-backed fs.watch: single file, non-recursive dir, recursive dir, buffer encoding, AbortSignal
    stage = "fsWatch-kernel";
    {
      const watchRoot = dir + "/kernel-watch";
      fs.mkdirSync(watchRoot + "/a/b", { recursive: true });
      const singleFile = watchRoot + "/single.txt";
      fs.writeFileSync(singleFile, "init");

      // Single-file watch: change + ref/unref + close
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("single-file watch timeout")),
          5000,
        );
        const w = fs.watch(singleFile, (eventType, filename) => {
          if (filename === "single.txt" && (eventType === "change" || eventType === "rename")) {
            clearTimeout(timer);
            w.on("close", () => resolve());
            w.close();
          }
        });
        check(w.unref() === w && w.ref() === w, "fs.watch ref/unref chaining");
        setTimeout(() => {
          fs.appendFileSync(singleFile, "-more");
        }, 30);
      });

      // Non-recursive directory watch with encoding: "buffer"
      const nonRecNested: string[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("non-recursive dir watch timeout")),
          5000,
        );
        const w = fs.watch(
          watchRoot,
          { recursive: false, encoding: "buffer" },
          (_eventType, filename) => {
            if (!Buffer.isBuffer(filename)) {
              clearTimeout(timer);
              w.close();
              reject(new Error("expected Buffer filename"));
              return;
            }
            const text = filename.toString("utf8");
            if (text.includes("/")) nonRecNested.push(text);
            if (text === "direct.txt") {
              clearTimeout(timer);
              w.on("close", () => resolve());
              w.close();
            }
          },
        );
        setTimeout(() => {
          fs.writeFileSync(watchRoot + "/a/b/ignored.txt", "nested");
          fs.writeFileSync(watchRoot + "/direct.txt", "top");
        }, 50);
      });
      check(
        nonRecNested.length === 0,
        "non-recursive fs.watch must not emit nested paths: " +
          JSON.stringify(nonRecNested),
      );

      // Recursive directory watch + AbortSignal close
      const ac = new AbortController();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("recursive dir watch timeout")),
          5000,
        );
        const w = fs.watch(
          watchRoot,
          { recursive: true, signal: ac.signal },
          (eventType, filename) => {
            if (
              filename === "a/b/deep.txt" &&
              (eventType === "rename" || eventType === "change")
            ) {
              clearTimeout(timer);
              w.on("close", () => resolve());
              ac.abort();
            }
          },
        );
        setTimeout(() => {
          fs.writeFileSync(watchRoot + "/a/b/deep.txt", "deep");
        }, 50);
      });
    }

    stage = "cwd-cache-and-deleted-error";
    const cwd1 = process.cwd();
    const cwd2 = process.cwd();
    check(cwd1 === cwd2 && cwd1.startsWith("/"), "process.cwd cached consistency");
    check(
      fs.realpathSync(".") === fs.realpathSync(cwd1),
      "realpathSync relative matches cwd",
    );
    const doomedDir = dir + "/doomed-cwd";
    fs.mkdirSync(doomedDir);
    if (typeof process.versions?.tint === "string") {
      const probe = spawnSync(
        process.execPath,
        ["m3p6-node-fs-parity", "--deleted-cwd-probe", doomedDir],
        { cwd: doomedDir, encoding: "utf8" },
      );
      check(
        probe.status === 42,
        "deleted-cwd child probe exited 42, got " +
          String(probe.status) +
          " stderr=" +
          String(probe.stderr) +
          " stdout=" +
          String(probe.stdout),
      );
    } else {
      const origCwd = process.cwd();
      process.chdir(doomedDir);
      fs.rmdirSync(doomedDir);
      try {
        let caught: unknown = undefined;
        try {
          process.cwd();
        } catch (err) {
          caught = err;
        }
        const err = caught as {
          name?: string;
          code?: string;
          errno?: number;
          syscall?: string;
          message?: string;
        };
        check(caught instanceof Error, "node deleted cwd throws Error");
        check(err.code === "ENOENT", "node deleted cwd error code");
        check(err.errno === -2, "node deleted cwd error errno");
        check(err.syscall === "uv_cwd", "node deleted cwd error syscall");
      } finally {
        process.chdir(origCwd);
      }
    }
  } catch (err) {
    console.log("PARITY FAIL at " + stage + ": " + String(err));
    throw err;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return 42;
}
`;
