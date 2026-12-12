import process, { emit, listenerCount, pid } from "./process.ts";
import {
  DescriptorReadable,
  DescriptorWritable,
} from "./descriptor-streams.ts";
import { readEnvironmentText } from "./posix-process.ts";
import { schedulingFunction, setProcessWarningEmitter } from "./scheduling.ts";
import { isatty, ReadStream, WriteStream } from "./tty.ts";

export interface EmitWarningOptions {
  readonly type?: string;
  readonly code?: string;
  readonly detail?: string;
  readonly ctor?: (...args: unknown[]) => unknown;
}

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

export function emitWarning(
  warning: string | Error,
  typeOrOptions?: string | EmitWarningOptions,
  code?: string,
): void {
  let warningObj: Error;
  if (typeof warning === "object" && warning !== null) {
    warningObj = warning;
  } else {
    let warningType = "Warning";
    let warningCode: string | undefined = code;
    let warningDetail: string | undefined = undefined;
    if (typeof typeOrOptions === "string") {
      if (typeOrOptions.length > 0) warningType = typeOrOptions;
    } else if (
      typeOrOptions !== undefined &&
      typeOrOptions !== null &&
      typeof typeOrOptions === "object"
    ) {
      if (
        typeof typeOrOptions.type === "string" &&
        typeOrOptions.type.length > 0
      )
        warningType = typeOrOptions.type;
      if (typeof typeOrOptions.code === "string")
        warningCode = typeOrOptions.code;
      if (typeof typeOrOptions.detail === "string")
        warningDetail = typeOrOptions.detail;
    }
    const err = new Error(String(warning));
    err.name = warningType;
    if (warningCode !== undefined) Reflect.set(err, "code", warningCode);
    if (warningDetail !== undefined) Reflect.set(err, "detail", warningDetail);
    warningObj = err;
  }
  if (listenerCount("warning") === 0) {
    const globalProc: unknown = Reflect.get(globalThis, "process");
    if (
      globalProc !== processWithStdio &&
      globalProc !== process &&
      globalProc !== null &&
      globalProc !== undefined &&
      typeof globalProc === "object"
    ) {
      const globalEmit: unknown = Reflect.get(globalProc, "emitWarning");
      if (typeof globalEmit === "function") {
        Reflect.apply(globalEmit, globalProc, [warningObj]);
        return;
      }
    }
  }
  const deliver = (): void => {
    const handled = emit("warning", warningObj);
    if (!handled) {
      const consoleObj: unknown = Reflect.get(globalThis, "console");
      if (
        consoleObj !== null &&
        consoleObj !== undefined &&
        typeof consoleObj === "object"
      ) {
        const errFn: unknown = Reflect.get(consoleObj, "error");
        if (typeof errFn === "function") {
          const codeValue: unknown = Reflect.get(warningObj, "code");
          const codeTag =
            typeof codeValue === "string" && codeValue.length > 0
              ? "[" + codeValue + "] "
              : "";
          Reflect.apply(errFn, consoleObj, [
            "(node:" +
              pid +
              ") " +
              codeTag +
              warningObj.name +
              ": " +
              warningObj.message,
          ]);
        }
      }
    }
  };
  const tick = schedulingFunction("nextTick");
  if (typeof tick === "function") Reflect.apply(tick, undefined, [deliver]);
  else void Promise.resolve().then(deliver);
}

const processWithStdio = Object.assign(process, {
  env,
  stdin,
  stdout,
  stderr,
  emitWarning,
});
setProcessWarningEmitter(emitWarning);
export { processWithStdio as default };
