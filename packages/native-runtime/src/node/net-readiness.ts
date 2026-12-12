import { schedulingFunction } from "./scheduling.ts";

export const readReady = 1;
export const writeReady = 2;
export const peerEOF = 4;
export const failed = 8;
export const hangup = 16;
export const processExit = 32;
export const signalEvent = 64;
export const vnodeEvent = 128;
export const vnodeRename = 256;

export interface Watch {
  ref(): void;
  unref(): void;
  close(): void;
  update(mask: number): void;
  rebind(): void;
}

export function watch(
  fd: number,
  mask: number,
  callback: (ready: number) => void,
): Watch {
  const register = schedulingFunction("watchFD");
  if (typeof register !== "function")
    throw new Error("Networking requires an active event loop");
  return register(fd, mask, callback);
}

export function watchProcessExit(pid: number, callback: () => void): Watch {
  return watch(pid, processExit, (_ready: number): void => callback());
}

export function watchSignal(signal: number, callback: () => void): Watch {
  return watch(signal, signalEvent, (_ready: number): void => callback());
}

export function watchVnode(
  fd: number,
  callback: (ready: number) => void,
): Watch {
  return watch(fd, vnodeEvent, callback);
}
