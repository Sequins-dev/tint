import fs, { type SystemError, BigIntStats, constants } from "node:fs";
import { Buffer } from "node:buffer";

const path = new URL("file:///tmp/tint");
const fd = fs.openSync(path, constants.O_RDONLY);
const stats: BigIntStats = fs.fstatSync(fd, { bigint: true });
const inode: bigint = stats.ino;
const contents: Buffer = fs.readFileSync(Buffer.from("/tmp/tint"));
const text: string = fs.readFileSync(path, { encoding: "utf8" });
const bufferNames = fs.readdirSync(path, {
  encoding: "buffer",
  withFileTypes: true,
});
const bufferName: Buffer | undefined = bufferNames[0]?.name;
const native: string = fs.realpathSync.native(path);
const info = fs.statfsSync(path, { bigint: true });
const blocks: bigint = info.blocks;
fs.readSync(fd, new DataView(new ArrayBuffer(8)), { position: 0n });
try {
  fs.closeSync(fd);
} catch (error) {
  const system: SystemError | undefined = undefined;
  void [error, system];
}
void [inode, contents, text, bufferName, native, blocks];
// @ts-expect-error paths exclude numbers except APIs that accept descriptors
fs.statSync(3);
// @ts-expect-error no async filesystem bindings in this phase
fs.promises;
