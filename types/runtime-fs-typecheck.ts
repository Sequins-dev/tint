import fs, { type SystemError, BigIntStats, constants } from "node:fs";
import { Buffer } from "node:buffer";
import promises, { open, type FileHandle } from "node:fs/promises";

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
const frsize: bigint = info.frsize;
fs.readSync(fd, new DataView(new ArrayBuffer(8)), { position: 0n });
fs.close(fd);
try {
  fs.closeSync(fd);
} catch (error) {
  const system: SystemError | undefined = undefined;
  void [error, system];
}
void [inode, contents, text, bufferName, native, blocks, frsize];
// @ts-expect-error paths exclude numbers except APIs that accept descriptors
fs.statSync(3);

export async function typedFilesystem(path: URL): Promise<void> {
  const identical: typeof promises = fs.promises;
  const handle: FileHandle = await open(path, "r");
  try {
    handle.on("close", () => {});
    const bytes = new Uint8Array(32);
    const result: { bytesRead: number; buffer: Uint8Array } = await handle.read(
      bytes,
      { position: 0n },
    );
    const text: string = await identical.readFile(path, "utf8");
    await identical.writeFile(path, ["a", Buffer.from("b")]);
    const directory = await identical.opendir(path);
    directory[Symbol.dispose]();
    for await (const entry of directory) entry.isFile();
    fs.readFile(path, "utf8", (error, value) => {
      if (error === null) value.toUpperCase();
    });
    const streamFromHandle = fs.createReadStream(null, { fd: handle });
    const lines = handle.readLines();
    fs.watchFile(path, { bigint: true }, (curr, prev) => {
      const diff: bigint = curr.size - prev.size;
      void diff;
    });
    void [
      result,
      text,
      streamFromHandle,
      lines,
      handle.createReadStream(),
      handle.readableWebStream(),
    ];
  } finally {
    await handle[Symbol.asyncDispose]();
  }
  // @ts-expect-error promises.open accepts paths, not descriptor numbers
  await open(3);
}
