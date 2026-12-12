import {
  epoll_create1,
  epoll_ctl,
  epoll_ctl$delete,
  epoll_wait,
  eventfd,
  signalfd,
  sigprocmask,
  syscall$pidfd_open,
} from "tint:c/linux-reactor";
import { nativeTargetArchX86_64 } from "@tint/abi/host";
import { readUnsigned, writeUnsigned } from "@tint/foundation/binary/bytes";
import { createKeyIndex } from "@tint/foundation/collections/key-index";
import { close, read, write } from "@tint/native-runtime/intrinsics/fs";
import { memoryPageBytes } from "@tint/native-runtime/intrinsics/memory";
import { targetArchitecture } from "@tint/native-runtime/intrinsics/process";
import type { NativeReactor } from "@tint/native-runtime/event-loop";
import { readFile } from "../files/service.ts";
import { createNativeFileHost } from "./fs.ts";

const BATCH = 16;
const CLOSE_ON_EXEC = 0x80000;
const NONBLOCKING = 0x800;
const ADD = 1;
const DELETE = 2;
const MODIFY = 3;
const READ = 1;
const ESRCH = -3;
const INTERRUPTED = -4;
const WOULD_BLOCK = -11;
const SYS_PIDFD_OPEN = 434;
const SIG_BLOCK = 0;
const SIG_UNBLOCK = 1;
const PROCESS_EXIT = 32;
const SIGNAL_EVENT = 64;

interface AuxiliaryWatch {
  readonly fd: number;
  readonly token: number;
}

/** eventfd remains readable until the owner drains it. A saturated
 * nonblocking counter already has a wake pending. */
export function signalReactor(control: number): void {
  const increment = new Uint8Array(8);
  increment[0] = 1;
  let status: number = INTERRUPTED;
  while (status === INTERRUPTED) status = write(control, increment);
  if (status !== 8 && status !== WOULD_BLOCK)
    throw new Error("eventfd write failed: " + String(status));
}

export function createReactor(): NativeReactor {
  const queue = epoll_create1(CLOSE_ON_EXEC);
  if (queue < 0) throw new Error("epoll_create1 failed: " + String(queue));
  const control = eventfd(0, CLOSE_ON_EXEC | NONBLOCKING);
  if (control < 0) {
    close(queue);
    throw new Error("eventfd failed: " + String(control));
  }
  // glibc packs struct epoll_event on x86-64 and aligns its data union on arm64.
  const offset = targetArchitecture() === nativeTargetArchX86_64 ? 4 : 8;
  const eventBytes = offset + 8;
  const event = new Uint8Array(eventBytes);
  const events = new Uint8Array(eventBytes * BATCH);
  const wake = new Uint8Array(8);
  const siginfo = new Uint8Array(128);
  const pidWatches = createKeyIndex<number, AuxiliaryWatch>(
    (pid): number => pid,
  );
  const pidTokens = createKeyIndex<number, boolean>((token): number => token);
  const signalWatches = createKeyIndex<number, AuxiliaryWatch>(
    (sig): number => sig,
  );
  const signalTokens = createKeyIndex<number, number>((token): number => token);
  const closeAuxiliary = (entry: AuxiliaryWatch, _key: number): void => {
    close(entry.fd);
  };

  function watch(
    fd: number,
    token: number,
    mask: number,
    operation: number = ADD,
  ): void {
    const flags =
      ((mask & 1) !== 0 ? READ | 8192 : 0) | ((mask & 2) !== 0 ? 4 : 0);
    if (
      !writeUnsigned(event, 0, 4, flags, "little").ok ||
      !writeUnsigned(event, offset, 4, token, "little").ok
    )
      throw new RangeError("invalid epoll registration");
    const status = epoll_ctl(queue, operation, fd, event);
    if (status < 0)
      throw new Error(
        (operation === MODIFY
          ? "epoll modify failed: "
          : "epoll add failed: ") + String(status),
      );
  }
  try {
    watch(control, 0, 1);
  } catch (error) {
    close(control);
    close(queue);
    throw error;
  }

  let closed = false;
  function ensureOpen(): void {
    if (closed) throw new Error("epoll is closed");
  }
  const register = (fd: number, token: number, mask: number): void => {
    ensureOpen();
    if (token === 0) throw new RangeError("reactor token zero is reserved");
    if (mask === PROCESS_EXIT) {
      const pidfd = syscall$pidfd_open(SYS_PIDFD_OPEN, fd, 0);
      if (pidfd === ESRCH) return;
      if (pidfd < 0) throw new Error("pidfd_open failed: " + String(pidfd));
      try {
        watch(pidfd, token, 1);
      } catch (error) {
        close(pidfd);
        throw error;
      }
      pidWatches.set(fd, { fd: pidfd, token });
      pidTokens.set(token, true);
      return;
    }
    if (mask === SIGNAL_EVENT) {
      if (fd < 1 || fd > 64) throw new RangeError("invalid signal number");
      const sigmask = new Uint8Array(128);
      sigmask[(fd - 1) >>> 3] = 1 << ((fd - 1) & 7);
      const blocked = sigprocmask(SIG_BLOCK, sigmask, 0);
      if (blocked < 0)
        throw new Error("sigprocmask failed: " + String(blocked));
      const sfd = signalfd(-1, sigmask, CLOSE_ON_EXEC | NONBLOCKING);
      if (sfd < 0) throw new Error("signalfd failed: " + String(sfd));
      try {
        watch(sfd, token, 1);
      } catch (error) {
        close(sfd);
        throw error;
      }
      signalWatches.set(fd, { fd: sfd, token });
      signalTokens.set(token, sfd);
      return;
    }
    watch(fd, token, mask);
  };
  const unregister = (fd: number, interest: number): void => {
    ensureOpen();
    if (interest === PROCESS_EXIT) {
      const entry = pidWatches.get(fd);
      if (entry === undefined) return;
      pidWatches.delete(fd);
      pidTokens.delete(entry.token);
      epoll_ctl$delete(queue, DELETE, entry.fd, 0);
      close(entry.fd);
      return;
    }
    if (interest === SIGNAL_EVENT) {
      const entry = signalWatches.get(fd);
      if (entry === undefined) return;
      signalWatches.delete(fd);
      signalTokens.delete(entry.token);
      epoll_ctl$delete(queue, DELETE, entry.fd, 0);
      close(entry.fd);
      if (fd >= 1 && fd <= 64) {
        const sigmask = new Uint8Array(128);
        sigmask[(fd - 1) >>> 3] = 1 << ((fd - 1) & 7);
        sigprocmask(SIG_UNBLOCK, sigmask, 0);
      }
      return;
    }
    const status = epoll_ctl$delete(queue, DELETE, fd, 0);
    if (status < 0) throw new Error("epoll delete failed: " + String(status));
  };
  const update = (
    fd: number,
    token: number,
    previous: number,
    next: number,
  ): void => {
    ensureOpen();
    if (token === 0) throw new RangeError("reactor token zero is reserved");
    if (previous === next) return;
    if (
      previous === PROCESS_EXIT ||
      next === PROCESS_EXIT ||
      previous === SIGNAL_EVENT ||
      next === SIGNAL_EVENT
    ) {
      if (previous !== 0) unregister(fd, previous);
      if (next !== 0) register(fd, token, next);
      return;
    }
    if (previous === 0) {
      watch(fd, token, next, ADD);
      return;
    }
    if (next === 0) {
      const status = epoll_ctl$delete(queue, DELETE, fd, 0);
      if (status < 0) throw new Error("epoll delete failed: " + String(status));
      return;
    }
    watch(fd, token, next, MODIFY);
  };
  return {
    control,
    register,
    unregister,
    update,
    poll: (timeout, publish): void => {
      ensureOpen();
      if (!(timeout >= 0)) throw new RangeError("invalid epoll timeout");
      const milliseconds =
        timeout === Infinity ? -1 : Math.ceil(Math.min(timeout, 2147483647));
      const received = epoll_wait(queue, events, BATCH, milliseconds);
      if (received === INTERRUPTED) return;
      if (received < 0)
        throw new Error("epoll_wait failed: " + String(received));
      for (let i = 0; i < received; i++) {
        const token = readUnsigned(
          events,
          i * eventBytes + offset,
          4,
          "little",
        );
        if (!token.ok) throw "EPOLL_EVENT_LAYOUT";
        if (token.value === 0) {
          let status: number = INTERRUPTED;
          while (status === INTERRUPTED) status = read(control, wake);
          if (status !== 8 && status !== WOULD_BLOCK)
            throw new Error("eventfd read failed: " + String(status));
        }
        if (pidTokens.has(token.value)) {
          publish(token.value, PROCESS_EXIT);
          continue;
        }
        const sfd = signalTokens.get(token.value);
        if (sfd !== undefined) {
          while (true) {
            const drained = read(sfd, siginfo);
            if (drained === INTERRUPTED) continue;
            if (drained <= 0) break;
          }
          publish(token.value, SIGNAL_EVENT);
          continue;
        }
        const flags = readUnsigned(events, i * eventBytes, 4, "little");
        if (!flags.ok) throw "EPOLL_EVENT_LAYOUT";
        const bits = flags.value;
        publish(
          token.value,
          (bits & READ) |
            ((bits & 4) !== 0 ? 2 : 0) |
            ((bits & 8192) !== 0 ? 4 : 0) |
            (bits & 8) |
            ((bits & 16) !== 0 ? 20 : 0),
        );
      }
    },
    close: (): void => {
      if (closed) return;
      closed = true;
      pidWatches.forEach(closeAuxiliary);
      pidWatches.clear();
      pidTokens.clear();
      signalWatches.forEach(closeAuxiliary);
      signalWatches.clear();
      signalTokens.clear();
      close(control);
      close(queue);
    },
  };
}

/** Current resident set size in bytes from /proc/self/statm, or 0 when unavailable. */
export function residentSetBytes(): number {
  const loaded = readFile<number>(
    createNativeFileHost(),
    "/proc/self/statm",
    256,
  );
  if (!loaded.ok) return 0;
  const bytes = loaded.value;
  let index = 0;
  while (index < bytes.length && (bytes[index] ?? 0) !== 32) index++;
  while (index < bytes.length && (bytes[index] ?? 0) === 32) index++;
  let pages = 0,
    digits = 0;
  while (index < bytes.length) {
    const code = bytes[index] ?? 0;
    if (code < 48 || code > 57) break;
    pages = pages * 10 + (code - 48);
    digits++;
    index++;
  }
  if (digits === 0) return 0;
  const page = memoryPageBytes();
  return page > 0 ? pages * page : 0;
}
