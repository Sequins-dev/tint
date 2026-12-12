import process from "./process.ts";
import {
  DescriptorReadable,
  DescriptorWritable,
} from "./descriptor-streams.ts";
import { readEnvironmentText } from "./posix-process.ts";
import { isatty, ReadStream, WriteStream } from "./tty.ts";

export {
  argv,
  argv0,
  execPath,
  arch,
  platform,
  pid,
  version,
  versions,
  nextTick,
  cwd,
  uptime,
  threadCpuUsage,
  on,
  addListener,
  once,
  off,
  removeListener,
  removeAllListeners,
  listeners,
  listenerCount,
  emit,
  emitWarning,
} from "./process.ts";

function readProcessEnv(): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  const raw = readEnvironmentText();
  if (raw.length === 0) return result;
  for (const entry of raw.split("\0")) {
    const eq = entry.indexOf("=");
    if (eq > 0) result[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return result;
}

export const env: Record<string, string | undefined> = readProcessEnv();
export const stdin: DescriptorReadable = isatty(0)
  ? new ReadStream(0)
  : new DescriptorReadable(0);
export const stdout: DescriptorWritable = isatty(1)
  ? new WriteStream(1, true)
  : new DescriptorWritable(1, true);
export const stderr: DescriptorWritable = isatty(2)
  ? new WriteStream(2, true)
  : new DescriptorWritable(2, true);

const processWithStdio = Object.assign(process, { env, stdin, stdout, stderr });
export { processWithStdio as default };
