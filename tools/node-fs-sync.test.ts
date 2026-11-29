import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const source = `
import fs, { openSync, closeSync, writeSync, readSync, writeFileSync, readFileSync,
  statSync, mkdirSync, mkdtempSync, rmSync, readdirSync, existsSync, constants } from "node:fs";
import { Buffer } from "node:buffer";
import { pathToFileURL } from "node:url";
import { argv } from "node:process";
function check(ok, label) { if (!ok) throw new Error(label); }
function typedRead(fd: number, buffer: Uint8Array): number {
  return readSync(fd, buffer, { offset: 1, length: 3, position: 0n });
}
export async function run(): Promise<number> {
  const dir = mkdtempSync((argv[1] ?? "/tmp") + "/tint-fs-case-");
  try {
    const file = dir + "/file.txt";
    const fd: number = openSync(file, "w+");
    try {
      check(writeSync(fd, "hé", 0, "utf8") === 3, "write");
      const bytes = new Uint8Array(6);
      check(typedRead(fd, bytes.subarray(1, 5)) === 3, "read");
      check(bytes[0] === 0 && bytes[2] === 104 && bytes[4] === 169, "byte window");
    } finally { closeSync(fd); }
    check(readFileSync(pathToFileURL(file), "utf8") === "hé", "URL");
    check(readFileSync(Buffer.from(file)).length === 3, "Buffer path");
    check(statSync(file).isFile(), "stat");
    check(statSync(file, {bigint:true}).size === 3n, "bigint stat");
    check(statSync(file, {bigint:true}).mtimeNs > 0n, "nanoseconds");
    check(statSync(dir + "/missing", {throwIfNoEntry:false}) === undefined, "missing stat");
    mkdirSync(dir + "/nested/sub", {recursive:true});
    writeFileSync(dir + "/nested/sub/x", "ff", "hex");
    check(readFileSync(dir + "/nested/sub/x", "hex") === "ff", "file encoding");
    check(readdirSync(dir, {withFileTypes:true}).some(item => item.name === "nested" && item.isDirectory()), "dirent");
    try { openSync(dir + "/missing", "r"); return 2; }
    catch (error) {
      check(error.code === "ENOENT" && error.errno === -2, "errno");
      check(error.path === dir + "/missing" && error.syscall === "open", "error fields");
    }
    const vectors = dir + "/vectors";
    const vectorFd = fs.openSync(vectors, "w+");
    try {
      check(fs.writevSync(vectorFd, [Buffer.from("ab"),new Uint8Array([99,100])], 0) === 4, "writev");
      const one = new Uint8Array(1), two = new DataView(new ArrayBuffer(3));
      check(fs.readvSync(vectorFd,[one,two],0) === 4 && one[0] === 97 && two.getUint8(2) === 100, "readv");
      fs.fdatasyncSync(vectorFd); fs.fsyncSync(vectorFd);
      fs.ftruncateSync(vectorFd,2);
      fs.fchmodSync(vectorFd,0o640);
      fs.fchownSync(vectorFd,-1,-1);
      fs.futimesSync(vectorFd,1000,2000);
      check(fs.fstatSync(vectorFd).size === 2 && fs.fstatSync(vectorFd).mtimeMs === 2000000,"fd metadata");
    } finally { fs.closeSync(vectorFd); }
    fs.appendFileSync(vectors,"c", { flush:true });
    fs.truncateSync(vectors,2);
    check(fs.readFileSync(vectors,"utf8") === "ab","append and truncate");
    try { fs.readSync(vectorFd,new Uint8Array(1)); return 3; } catch (error) {check(error.code === "EBADF","bad fd");}
    const copied = dir + "/copied";
    fs.copyFileSync(vectors,copied,constants.COPYFILE_EXCL);
    try { fs.copyFileSync(vectors,copied,constants.COPYFILE_EXCL); return 4; }
    catch (error) { check(error.code === "EEXIST" && error.dest === copied,"copy error"); }
    const hard = dir + "/hard", soft = dir + "/soft";
    fs.linkSync(copied,hard);
    fs.symlinkSync("copied",soft);
    check(fs.lstatSync(soft).isSymbolicLink() && fs.readlinkSync(soft,"buffer").toString() === "copied","link metadata");
    check(fs.realpathSync(soft) === fs.realpathSync.native(copied),"realpath");
    check(fs.statSync(hard,{bigint:true}).ino === fs.statSync(copied,{bigint:true}).ino,"hardlink");
    fs.chmodSync(copied,"600"); fs.chownSync(copied,-1,-1);
    fs.utimesSync(copied,new Date(3000000),"4000"); fs.lutimesSync(soft,5000,6000);
    check(fs.statSync(copied).mtimeMs === 4000000 && fs.lstatSync(soft).mtimeMs === 6000000,"path timestamps");
    check(fs.statfsSync(dir,{bigint:true}).bsize > 0n,"statfs");
    fs.cpSync(dir + "/nested",dir + "/tree",{recursive:true});
    fs.renameSync(dir + "/tree/sub/x",dir + "/tree/value");
    fs.rmdirSync(dir + "/tree/sub");
    check(fs.readFileSync(dir + "/tree/value","hex") === "ff","copy and rename tree");
    fs.unlinkSync(dir + "/tree/value");
    const directory = fs.opendirSync(dir);
    let files = 0;
    while (directory.readSync() !== null) files++;
    directory.closeSync();
    check(files >= 5,"open directory");
    try { directory.readSync(); return 5; } catch (error) {check(error.code === "ERR_DIR_CLOSED","closed directory");}
    try { fs.openSync(vectors + "/child","r"); return 6; } catch (error) {check(error.code === "ENOTDIR","non-directory");}
    try { fs.readFileSync(dir); return 7; } catch (error) {check(error.code === "EISDIR","directory read");}
    try { fs.readlinkSync(vectors); return 8; } catch (error) {check(error.code === "EINVAL","non-link");}
    try { fs.realpathSync.native(dir + "/missing"); return 9; }
    catch (error) { check(error.code === "ENOENT" && error.syscall === "realpath","native realpath errno"); }
    try { fs.mkdtempSync(dir + "/missing/tmp-"); return 10; }
    catch (error) { check(error.code === "ENOENT" && error.syscall === "mkdtemp","mkdtemp errno"); }
    check(fs.openSync === openSync && (await import("node:fs")).openSync === openSync, "module identity");
    check(constants.F_OK === 0 && existsSync(dir), "constants");
  } finally { rmSync(dir, {recursive:true,force:true}); }
  return 42;
}
`;

test("the synchronous filesystem fixture matches Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-sync-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          "\nconsole.log('fixture=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native synchronous filesystem calls share the ESM surface", () => {
  verifyHostedFixture(
    source,
    "m3p1-node-fs-sync",
    [
      ["node:fs", "packages/native-runtime/src/node/fs.ts"],
      ["node:buffer", "packages/native-runtime/src/node/buffer.ts"],
      ["node:url", "packages/native-runtime/src/node/url.ts"],
      ["node:process", "packages/native-runtime/src/node/process.ts"],
    ],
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
