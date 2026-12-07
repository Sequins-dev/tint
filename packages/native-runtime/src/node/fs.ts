import sync from "./fs-sync.ts";
import callbacks from "./fs-callbacks.ts";
import promises from "./fs-promises.ts";
import streams from "./fs-streams.ts";
import watchers from "./fs-watch.ts";

export {
  constants,
  Stats,
  BigIntStats,
  StatFs,
  Dirent,
  Dir,
  openSync,
  closeSync,
  accessSync,
  existsSync,
  statSync,
  lstatSync,
  fstatSync,
  statfsSync,
  readSync,
  writeSync,
  readvSync,
  writevSync,
  fsyncSync,
  fdatasyncSync,
  truncateSync,
  ftruncateSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  opendirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  renameSync,
  copyFileSync,
  cpSync,
  linkSync,
  symlinkSync,
  readlinkSync,
  realpathSync,
  chmodSync,
  fchmodSync,
  chownSync,
  lchownSync,
  fchownSync,
  utimesSync,
  futimesSync,
  lutimesSync,
} from "./fs-sync.ts";
export * from "./fs-callbacks.ts";
export {
  ReadStream,
  WriteStream,
  createReadStream,
  createWriteStream,
} from "./fs-streams.ts";
export {
  FSWatcher,
  StatWatcher,
  watch,
  watchFile,
  unwatchFile,
} from "./fs-watch.ts";
export { promises };
export default { ...sync, ...callbacks, ...streams, ...watchers, promises };
