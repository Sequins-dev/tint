import {
  posix_spawnp,
  posix_spawn_file_actions_destroy,
  posix_spawn_file_actions_init,
  TINT_ACTIONS_SIZE,
  TintPointerSlot,
  waitpid,
} from "tint:c/posix-process";
import { dlsym, TARGET_AAPCS64 } from "tint:c/dl";
import { memcpy } from "tint:c/memory";
import { address, allocate, release } from "tint:ffi";

function buildArgv(command: string, args: readonly string[]): Uint8Array {
  const encoder = new TextEncoder();
  const encoded: Uint8Array[] = [encoder.encode(command)];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg !== undefined) encoded.push(encoder.encode(arg));
  }
  const slotSize = TintPointerSlot.size;
  const ptrBytes = (encoded.length + 1) * slotSize;
  let strBytes = 0;
  for (let i = 0; i < encoded.length; i++) {
    const item = encoded[i];
    if (item !== undefined) strBytes += item.length + 1;
  }
  const storage = allocate(ptrBytes + strBytes);
  storage.fill(0);
  const view = new DataView(
    storage.buffer,
    storage.byteOffset,
    storage.byteLength,
  );
  const base = address(storage);
  let cursor = ptrBytes;
  for (let i = 0; i < encoded.length; i++) {
    const item = encoded[i];
    if (item === undefined) break;
    const ptr = base + cursor;
    const lo = ptr % 4294967296;
    const hi = Math.floor(ptr / 4294967296);
    view.setUint32(i * slotSize, lo, true);
    view.setUint32(i * slotSize + 4, hi, true);
    storage.set(item, cursor);
    cursor += item.length + 1;
  }
  return storage;
}

function inheritedEnvironment(): number {
  const darwin = TARGET_AAPCS64 === 0;
  const symbol = dlsym(
    { low: darwin ? 4294967294 : 0, high: darwin ? 4294967295 : 0 },
    "environ",
  );
  const slot = symbol.low + symbol.high * 4294967296;
  if (slot === 0) return 0;
  const bytes = new Uint8Array(TintPointerSlot.size);
  memcpy(bytes, slot, TintPointerSlot.size);
  const view = new DataView(bytes.buffer);
  return view.getUint32(0, true) + view.getUint32(4, true) * 4294967296;
}

export type PosixSpawnResult =
  | { readonly ok: true; readonly status: number }
  | { readonly ok: false; readonly error: string };

/** Synchronously spawn a native helper executable inheriting standard
 * descriptors and environment, and wait for its exit status. */
export function runPosixProcess(
  command: string,
  args: readonly string[],
): PosixSpawnResult {
  const actions = new Uint8Array(TINT_ACTIONS_SIZE);
  const initStatus = posix_spawn_file_actions_init(actions);
  if (initStatus !== 0)
    return {
      ok: false,
      error: "posix_spawn_file_actions_init failed: " + String(initStatus),
    };
  let argv: Uint8Array | undefined;
  try {
    argv = buildArgv(command, args);
    const envp = inheritedEnvironment();
    const pidBytes = new Uint8Array(4);
    const spawned = posix_spawnp(pidBytes, command, actions, 0, argv, envp);
    if (spawned !== 0)
      return {
        ok: false,
        error: "posix_spawnp(" + command + ") failed: errno " + String(spawned),
      };
    const pid = new DataView(pidBytes.buffer).getInt32(0, true);
    const statusBytes = new Uint8Array(4);
    let waited = waitpid(pid, statusBytes, 0);
    while (waited === -4) {
      waited = waitpid(pid, statusBytes, 0);
    }
    if (waited < 0)
      return {
        ok: false,
        error: "waitpid failed: errno " + String(-waited),
      };
    const raw = new DataView(statusBytes.buffer).getInt32(0, true);
    if ((raw & 0x7f) === 0) return { ok: true, status: (raw >>> 8) & 0xff };
    return { ok: true, status: 128 + (raw & 0x7f) };
  } finally {
    posix_spawn_file_actions_destroy(actions);
    if (argv !== undefined) release(argv);
  }
}
