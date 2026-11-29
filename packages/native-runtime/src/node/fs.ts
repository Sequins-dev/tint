import sync from "./fs-sync.ts";
import callbacks from "./fs-callbacks.ts";
import promises from "./fs-promises.ts";
import streams from "./fs-streams.ts";
import watchers from "./fs-watch.ts";

export * from "./fs-sync.ts";
export * from "./fs-callbacks.ts";
export * from "./fs-streams.ts";
export {
  FSWatcher,
  StatWatcher,
  watch,
  watchFile,
  unwatchFile,
} from "./fs-watch.ts";
export { promises };
export default { ...sync, ...callbacks, ...streams, ...watchers, promises };
