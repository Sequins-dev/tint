import process from "./process.ts";
import {
  DescriptorReadable,
  DescriptorWritable,
} from "./descriptor-streams.ts";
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
} from "./process.ts";

export const stdin: DescriptorReadable = isatty(0)
  ? new ReadStream(0)
  : new DescriptorReadable(0);
export const stdout: DescriptorWritable = isatty(1)
  ? new WriteStream(1, true)
  : new DescriptorWritable(1, true);
export const stderr: DescriptorWritable = isatty(2)
  ? new WriteStream(2, true)
  : new DescriptorWritable(2, true);

const processWithStdio = Object.assign(process, { stdin, stdout, stderr });
export { processWithStdio as default };
