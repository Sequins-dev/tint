import {
  attachNativeAgentMailbox,
  createNativeAgentMailbox,
  type NativeAgentMailbox,
} from "./agent-messages.ts";
import type { EventLoopHandle } from "./event-loop.ts";
import type { ReactorEventLoop } from "./event-loop-reactor.ts";
import {
  lockRegistryWord,
  readNumber,
  unlockRegistryWord,
  writeNumber,
  type NativeSharedBlockRegistry,
  type NativeSharedMemoryHost,
} from "./shared-memory-host.ts";
import type { NativeWaiterParkingHost } from "./shared-waiters.ts";
import type {
  NativeWorkerThreadHost,
  WorkerControlPipe,
} from "./worker-lifecycle.ts";
import type { NativeMessagePortGrant } from "./worker-ports.ts";

export interface SharedLockInfo {
  readonly name: string;
  readonly mode: "exclusive" | "shared";
  readonly clientId: string;
}

export interface LockAcquireResult {
  readonly granted: boolean;
  readonly reqId: number;
  readonly stolenLocal: readonly number[];
}

export interface WorkerCoordinationOptions {
  readonly memory: NativeSharedMemoryHost;
  readonly parking: NativeWaiterParkingHost;
  readonly threads: NativeWorkerThreadHost;
  readonly reactor: ReactorEventLoop;
  readonly hubBase: number;
  readonly threadId: number;
  readonly isOwner: boolean;
  onBroadcastMessage(channelName: string, grant: NativeMessagePortGrant): void;
  onWorkerMessage(
    msgId: number,
    sourceThreadId: number,
    grant: NativeMessagePortGrant,
  ): void;
  onWorkerMessageAck(msgId: number, status: "ok" | "failed" | "errored"): void;
  onLockGranted(reqId: number): void;
  onLockStolen?(reqId: number): void;
  onDiscardPortGrant(grant: NativeMessagePortGrant): void;
}

export interface WorkerCoordination {
  nextSequence(): number;
  subscribeBroadcast(channelName: string): void;
  unsubscribeBroadcast(channelName: string): void;
  broadcastToRemoteIsolates(
    channelName: string,
    prepareGrant: () => NativeMessagePortGrant,
  ): void;
  setHasWorkerMessageListener(hasListener: boolean): void;
  canReceiveWorkerMessage(targetThreadId: number): boolean;
  sendWorkerMessage(
    targetThreadId: number,
    msgId: number,
    sourceThreadId: number,
    grant: NativeMessagePortGrant,
  ): boolean;
  sendWorkerMessageAck(
    targetThreadId: number,
    msgId: number,
    status: "ok" | "failed" | "errored",
  ): void;
  acquireLock(
    name: string,
    mode: "exclusive" | "shared",
    ifAvailable: boolean,
    steal: boolean,
  ): LockAcquireResult;
  releaseLock(reqId: number): number[];
  queryLocks(): {
    readonly held: readonly SharedLockInfo[];
    readonly pending: readonly SharedLockInfo[];
  };
  close(): void;
}

const HUB_BYTES = 32768;
const HUB_MAGIC = 0x54574331;
const HUB_MAGIC_AT = 8;
const HUB_NEXT_SEQ = 16;
const HUB_BC_TABLE = 24;
const HUB_LOCKS_TABLE = 32;
const HUB_LOCKS_ARENA = 40;
const HUB_SLOT_HIGH_WATER = 48;
const HUB_SLOTS_OFFSET = 64;
const SLOT_BYTES = 48;
const MAX_SLOTS = 680;

const SLOT_STATE = 0;
const SLOT_THREAD_ID = 8;
const SLOT_MAILBOX = 16;
const SLOT_WAKE_FD = 24;
const SLOT_HAS_WM_LISTENER = 32;
const SLOT_SIGNALED = 40;

const SLOT_FREE = 0;
const SLOT_ALIVE = 1;

const MAILBOX_BYTES = 16384;

const BC_TABLE_BYTES = 16384;
const BC_ENTRY_BYTES = 16;
const BC_MAX_ENTRIES = 1024;
const BC_SLOT = 0;
const BC_HASH = 8;

const LOCKS_TABLE_BYTES = 65536;
const LOCK_ENTRY_BYTES = 64;
const LOCK_MAX_ENTRIES = 1024;
const LOCK_STATE = 0;
const LOCK_REQ_ID = 8;
const LOCK_SLOT = 16;
const LOCK_THREAD_ID = 24;
const LOCK_MODE = 32;
const LOCK_NAME_OFFSET = 40;
const LOCK_NAME_BYTES = 48;

const LOCK_FREE = 0;
const LOCK_HELD = 1;
const LOCK_PENDING = 2;

const LOCK_MODE_EXCLUSIVE = 0;
const LOCK_MODE_SHARED = 1;

const LOCKS_ARENA_BYTES = 65536;
const INTERRUPTED = -4;
const emptyStolenLocks: readonly number[] = [];

function fnv1a32(bytes: Uint8Array): number {
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i] ?? 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash === 0 ? 1 : hash;
}

function align8(value: number): number {
  return (value + 7) & ~7;
}

function parseNonNegativeInt(text: string): number {
  if (text.length === 0) return -1;
  const num = Number(text);
  if (!Number.isSafeInteger(num) || num < 0) return -1;
  return num;
}

function parseGrantFields(
  parts: readonly string[],
  startIndex: number,
): NativeMessagePortGrant | undefined {
  const baseText = parts[startIndex];
  const sideText = parts[startIndex + 1];
  const genText = parts[startIndex + 2];
  if (baseText === undefined || sideText === undefined || genText === undefined)
    return undefined;
  const base = parseNonNegativeInt(baseText);
  const side = parseNonNegativeInt(sideText);
  const generation = parseNonNegativeInt(genText);
  if (base <= 0 || (side !== 0 && side !== 1) || generation < 0)
    return undefined;
  return { base, side, generation };
}

/** Allocates the process-wide shared worker coordination hub on the main thread. */
export function createWorkerCoordinationHub(
  memory: NativeSharedMemoryHost,
): number {
  const base = memory.mapMemory(HUB_BYTES);
  if (base <= 0) throw new Error("cannot allocate worker coordination hub");
  const hub: NativeSharedBlockRegistry = {
    base,
    byteLength: HUB_BYTES,
    engineId: base,
  };
  writeNumber(memory, hub, HUB_MAGIC_AT, HUB_MAGIC);
  writeNumber(memory, hub, HUB_NEXT_SEQ, 1);
  return base;
}

interface PendingLockEntry {
  readonly entryOffset: number;
  readonly reqId: number;
  readonly slot: number;
  readonly mode: number;
}

interface TargetSlotSnapshot {
  readonly slotIndex: number;
  readonly threadId: number;
}

/** Attaches an isolate to the process-wide shared worker coordination hub.
 * Control pipes and mailboxes are created lazily on first use. */
export function attachWorkerCoordination(
  options: WorkerCoordinationOptions,
): WorkerCoordination {
  const { memory, parking, threads, reactor, hubBase, threadId } = options;
  const hub: NativeSharedBlockRegistry = {
    base: hubBase,
    byteLength: HUB_BYTES,
    engineId: hubBase,
  };
  const scratch = new Uint32Array(2);
  const signalByte = new Uint8Array(1);
  const drainBuf = new Uint8Array(256);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");

  if (readNumber(memory, hub, HUB_MAGIC_AT, scratch) !== HUB_MAGIC)
    throw "WORKER_COORDINATION_MAGIC";

  let closed = false;
  let mySlot = -1;
  let inboxMailbox: NativeAgentMailbox | undefined = undefined;
  let inboxPipe: WorkerControlPipe | undefined = undefined;
  let inboxWatch: EventLoopHandle | undefined = undefined;
  const localBcCounts = new Map<string, number>();

  function lockHub(): void {
    lockRegistryWord(memory, parking, hub, 0, scratch);
  }
  function unlockHub(): void {
    unlockRegistryWord(memory, parking, hub, 0, scratch);
  }
  function slotOffset(index: number): number {
    return HUB_SLOTS_OFFSET + index * SLOT_BYTES;
  }
  function wakeSlotLocked(index: number): void {
    const off = slotOffset(index);
    const wakeFd = readNumber(memory, hub, off + SLOT_WAKE_FD, scratch);
    if (wakeFd <= 0) return;
    if (readNumber(memory, hub, off + SLOT_SIGNALED, scratch) !== 0) return;
    writeNumber(memory, hub, off + SLOT_SIGNALED, 1);
    let status = threads.write(wakeFd, signalByte);
    while (status === INTERRUPTED) status = threads.write(wakeFd, signalByte);
  }
  function sendCommandToSlotLocked(index: number, command: string): boolean {
    const off = slotOffset(index);
    if (readNumber(memory, hub, off + SLOT_STATE, scratch) !== SLOT_ALIVE)
      return false;
    const mailboxBase = readNumber(memory, hub, off + SLOT_MAILBOX, scratch);
    if (mailboxBase <= 0) return false;
    const attached = attachNativeAgentMailbox(memory, parking, {
      base: mailboxBase,
      byteLength: MAILBOX_BYTES,
      engineId: hubBase,
    });
    if (!attached.ok) return false;
    const sent = attached.value.send(command);
    if (!sent.ok) return false;
    wakeSlotLocked(index);
    return true;
  }
  function findSlotByThreadIdLocked(targetThreadId: number): number {
    const high = readNumber(memory, hub, HUB_SLOT_HIGH_WATER, scratch);
    for (let i = 0; i < high; i++) {
      const off = slotOffset(i);
      if (readNumber(memory, hub, off + SLOT_STATE, scratch) !== SLOT_ALIVE)
        continue;
      if (
        readNumber(memory, hub, off + SLOT_THREAD_ID, scratch) ===
        targetThreadId
      )
        return i;
    }
    return -1;
  }
  function nextSequenceLocked(): number {
    const seq = readNumber(memory, hub, HUB_NEXT_SEQ, scratch);
    writeNumber(memory, hub, HUB_NEXT_SEQ, seq + 1);
    return seq;
  }

  // Register this isolate's slot on attach (without allocating pipe/mailbox yet).
  lockHub();
  try {
    let allocated = -1;
    const high = readNumber(memory, hub, HUB_SLOT_HIGH_WATER, scratch);
    for (let i = 0; i < high; i++) {
      if (
        readNumber(memory, hub, slotOffset(i) + SLOT_STATE, scratch) ===
        SLOT_FREE
      ) {
        allocated = i;
        break;
      }
    }
    if (allocated < 0) {
      if (high >= MAX_SLOTS) throw new RangeError("worker coordination full");
      allocated = high;
      writeNumber(memory, hub, HUB_SLOT_HIGH_WATER, high + 1);
    }
    const off = slotOffset(allocated);
    writeNumber(memory, hub, off + SLOT_THREAD_ID, threadId);
    writeNumber(memory, hub, off + SLOT_MAILBOX, 0);
    writeNumber(memory, hub, off + SLOT_WAKE_FD, 0);
    writeNumber(memory, hub, off + SLOT_HAS_WM_LISTENER, 0);
    writeNumber(memory, hub, off + SLOT_SIGNALED, 0);
    writeNumber(memory, hub, off + SLOT_STATE, SLOT_ALIVE);
    mySlot = allocated;
  } finally {
    unlockHub();
  }

  function dispatchCommand(command: string, drainingForClose: boolean): void {
    if (command.startsWith("LK:")) {
      if (drainingForClose) return;
      const reqId = parseNonNegativeInt(command.slice(3));
      if (reqId > 0) options.onLockGranted(reqId);
      return;
    }
    if (command.startsWith("LS:")) {
      if (drainingForClose) return;
      const reqId = parseNonNegativeInt(command.slice(3));
      if (reqId > 0) options.onLockStolen?.(reqId);
      return;
    }
    if (command.startsWith("WMA:")) {
      if (drainingForClose) return;
      const parts = command.split(":");
      const msgIdText = parts[1];
      const statusCode = parts[2];
      if (msgIdText === undefined || statusCode === undefined) return;
      const msgId = parseNonNegativeInt(msgIdText);
      if (msgId <= 0) return;
      const status: "ok" | "failed" | "errored" =
        statusCode === "O" ? "ok" : statusCode === "E" ? "errored" : "failed";
      options.onWorkerMessageAck(msgId, status);
      return;
    }
    if (command.startsWith("WM:")) {
      const parts = command.split(":");
      const msgIdText = parts[1];
      const sourceText = parts[2];
      const grant = parseGrantFields(parts, 3);
      if (
        msgIdText === undefined ||
        sourceText === undefined ||
        grant === undefined
      )
        return;
      const msgId = parseNonNegativeInt(msgIdText);
      const sourceThreadId = parseNonNegativeInt(sourceText);
      if (msgId <= 0 || sourceThreadId < 0) {
        options.onDiscardPortGrant(grant);
        return;
      }
      if (drainingForClose) {
        options.onDiscardPortGrant(grant);
        sendWorkerMessageAck(sourceThreadId, msgId, "failed");
        return;
      }
      options.onWorkerMessage(msgId, sourceThreadId, grant);
      return;
    }
    if (command.startsWith("BC:")) {
      // Format: BC:<nameLen>:<name>:<base>:<side>:<gen>
      const rest = command.slice(3);
      const sep1 = rest.indexOf(":");
      if (sep1 <= 0) return;
      const nameLen = parseNonNegativeInt(rest.slice(0, sep1));
      if (nameLen < 0) return;
      const nameStart = sep1 + 1;
      const nameEnd = nameStart + nameLen;
      if (nameEnd >= rest.length || rest.charCodeAt(nameEnd) !== 58) return;
      const channelName = rest.slice(nameStart, nameEnd);
      const tailParts = rest.slice(nameEnd + 1).split(":");
      const grant = parseGrantFields(tailParts, 0);
      if (grant === undefined) return;
      if (drainingForClose) {
        options.onDiscardPortGrant(grant);
        return;
      }
      options.onBroadcastMessage(channelName, grant);
    }
  }

  function drainInbox(): void {
    const pipe = inboxPipe;
    const mailbox = inboxMailbox;
    if (closed || pipe === undefined || mailbox === undefined) return;
    // Drain wake bytes first.
    for (;;) {
      const count = threads.read(pipe.input, drainBuf);
      if (count === INTERRUPTED) continue;
      if (count <= 0) break;
    }
    for (;;) {
      const cmd = mailbox.receive();
      if (cmd !== undefined) {
        dispatchCommand(cmd, false);
        if (closed) return;
        continue;
      }
      lockHub();
      let more = false;
      try {
        if (!closed && mySlot >= 0) {
          writeNumber(memory, hub, slotOffset(mySlot) + SLOT_SIGNALED, 0);
        }
      } finally {
        unlockHub();
      }
      const recheck = mailbox.receive();
      if (recheck !== undefined) {
        dispatchCommand(recheck, false);
        if (closed) return;
        more = true;
      }
      if (!more) break;
    }
  }

  function ensureInbox(): void {
    if (closed || inboxMailbox !== undefined) return;
    const created = createNativeAgentMailbox(memory, parking, hubBase);
    if (!created.ok)
      throw new Error("cannot create worker coordination mailbox");
    const pipe = threads.controlPipe();
    const mailbox = created.value;
    inboxMailbox = mailbox;
    inboxPipe = pipe;
    const handle = reactor.watchReadable(pipe.input, (): void => {
      drainInbox();
    });
    handle.unref();
    inboxWatch = handle;
    lockHub();
    try {
      if (!closed && mySlot >= 0) {
        const off = slotOffset(mySlot);
        writeNumber(memory, hub, off + SLOT_MAILBOX, mailbox.registry.base);
        writeNumber(memory, hub, off + SLOT_WAKE_FD, pipe.output);
        writeNumber(memory, hub, off + SLOT_SIGNALED, 0);
      }
    } finally {
      unlockHub();
    }
  }

  function ensureBcTableLocked(): NativeSharedBlockRegistry {
    let base = readNumber(memory, hub, HUB_BC_TABLE, scratch);
    if (base === 0) {
      base = memory.mapMemory(BC_TABLE_BYTES);
      if (base <= 0) throw new Error("cannot allocate BroadcastChannel table");
      writeNumber(memory, hub, HUB_BC_TABLE, base);
    }
    return { base, byteLength: BC_TABLE_BYTES, engineId: hubBase };
  }

  function ensureLocksTablesLocked(): {
    readonly table: NativeSharedBlockRegistry;
    readonly arena: NativeSharedBlockRegistry;
  } {
    let tableBase = readNumber(memory, hub, HUB_LOCKS_TABLE, scratch);
    if (tableBase === 0) {
      tableBase = memory.mapMemory(LOCKS_TABLE_BYTES);
      if (tableBase <= 0) throw new Error("cannot allocate locks table");
      writeNumber(memory, hub, HUB_LOCKS_TABLE, tableBase);
    }
    let arenaBase = readNumber(memory, hub, HUB_LOCKS_ARENA, scratch);
    if (arenaBase === 0) {
      arenaBase = memory.mapMemory(LOCKS_ARENA_BYTES);
      if (arenaBase <= 0) throw new Error("cannot allocate locks name arena");
      const arenaReg: NativeSharedBlockRegistry = {
        base: arenaBase,
        byteLength: LOCKS_ARENA_BYTES,
        engineId: hubBase,
      };
      writeNumber(memory, arenaReg, 0, 8);
      writeNumber(memory, hub, HUB_LOCKS_ARENA, arenaBase);
    }
    return {
      table: {
        base: tableBase,
        byteLength: LOCKS_TABLE_BYTES,
        engineId: hubBase,
      },
      arena: {
        base: arenaBase,
        byteLength: LOCKS_ARENA_BYTES,
        engineId: hubBase,
      },
    };
  }

  function internLockNameLocked(
    arena: NativeSharedBlockRegistry,
    name: string,
  ): { readonly offset: number; readonly byteLength: number } {
    const bytes = encoder.encode(name);
    const len = bytes.length;
    const hash = fnv1a32(bytes);
    const used = readNumber(memory, arena, 0, scratch);
    let cursor = 8;
    while (cursor < used) {
      const entryLen = memory.readSharedUnsigned(
        arena.base,
        LOCKS_ARENA_BYTES,
        cursor,
        4,
        0,
      );
      const entryHash = memory.readSharedUnsigned(
        arena.base,
        LOCKS_ARENA_BYTES,
        cursor + 4,
        4,
        0,
      );
      if (entryLen === len && entryHash === hash) {
        let same = true;
        for (let i = 0; i < len; i++) {
          const b = memory.readSharedUnsigned(
            arena.base,
            LOCKS_ARENA_BYTES,
            cursor + 8 + i,
            1,
            0,
          );
          if (b !== (bytes[i] ?? 0)) {
            same = false;
            break;
          }
        }
        if (same) return { offset: cursor, byteLength: len };
      }
      cursor = align8(cursor + 8 + entryLen);
    }
    const nextUsed = align8(used + 8 + len);
    if (nextUsed > LOCKS_ARENA_BYTES)
      throw new RangeError("lock name arena exhausted");
    memory.writeSharedUnsigned(arena.base, LOCKS_ARENA_BYTES, used, 4, len, 0);
    memory.writeSharedUnsigned(
      arena.base,
      LOCKS_ARENA_BYTES,
      used + 4,
      4,
      hash,
      0,
    );
    for (let i = 0; i < len; i++) {
      memory.writeSharedUnsigned(
        arena.base,
        LOCKS_ARENA_BYTES,
        used + 8 + i,
        1,
        bytes[i] ?? 0,
        0,
      );
    }
    writeNumber(memory, arena, 0, nextUsed);
    return { offset: used, byteLength: len };
  }

  function readLockNameLocked(
    arena: NativeSharedBlockRegistry,
    offset: number,
    byteLength: number,
  ): string {
    const out = new Uint8Array(byteLength);
    for (let i = 0; i < byteLength; i++) {
      out[i] = memory.readSharedUnsigned(
        arena.base,
        LOCKS_ARENA_BYTES,
        offset + 8 + i,
        1,
        0,
      );
    }
    return decoder.decode(out);
  }

  function advanceLockQueueLocked(
    table: NativeSharedBlockRegistry,
    nameOffset: number,
    localPromotions: number[],
  ): void {
    let heldCount = 0;
    let heldExclusive = false;
    const pending: PendingLockEntry[] = [];
    for (let i = 0; i < LOCK_MAX_ENTRIES; i++) {
      const off = i * LOCK_ENTRY_BYTES;
      const state = readNumber(memory, table, off + LOCK_STATE, scratch);
      if (state === LOCK_FREE) continue;
      if (
        readNumber(memory, table, off + LOCK_NAME_OFFSET, scratch) !==
        nameOffset
      )
        continue;
      const mode = readNumber(memory, table, off + LOCK_MODE, scratch);
      if (state === LOCK_HELD) {
        heldCount++;
        if (mode === LOCK_MODE_EXCLUSIVE) heldExclusive = true;
      } else if (state === LOCK_PENDING) {
        pending.push({
          entryOffset: off,
          reqId: readNumber(memory, table, off + LOCK_REQ_ID, scratch),
          slot: readNumber(memory, table, off + LOCK_SLOT, scratch),
          mode,
        });
      }
    }
    if (pending.length === 0) return;
    // Insertion sort by reqId ascending for strict FIFO fairness.
    for (let i = 1; i < pending.length; i++) {
      const cur = pending[i];
      if (cur === undefined) continue;
      let j = i - 1;
      while (j >= 0) {
        const prev = pending[j];
        if (prev === undefined || prev.reqId <= cur.reqId) break;
        pending[j + 1] = prev;
        j--;
      }
      pending[j + 1] = cur;
    }
    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      if (item === undefined) continue;
      if (item.mode === LOCK_MODE_EXCLUSIVE) {
        if (heldCount !== 0) break;
        writeNumber(memory, table, item.entryOffset + LOCK_STATE, LOCK_HELD);
        heldCount = 1;
        heldExclusive = true;
        if (item.slot === mySlot) localPromotions.push(item.reqId);
        else sendCommandToSlotLocked(item.slot, "LK:" + String(item.reqId));
        break;
      } else {
        if (heldExclusive) break;
        writeNumber(memory, table, item.entryOffset + LOCK_STATE, LOCK_HELD);
        heldCount++;
        if (item.slot === mySlot) localPromotions.push(item.reqId);
        else sendCommandToSlotLocked(item.slot, "LK:" + String(item.reqId));
      }
    }
  }

  function subscribeBroadcast(channelName: string): void {
    if (closed) return;
    const prev = localBcCounts.get(channelName) ?? 0;
    localBcCounts.set(channelName, prev + 1);
    if (prev > 0) return;
    ensureInbox();
    const hash = fnv1a32(encoder.encode(channelName));
    lockHub();
    try {
      if (closed || mySlot < 0) return;
      const table = ensureBcTableLocked();
      for (let i = 0; i < BC_MAX_ENTRIES; i++) {
        const off = i * BC_ENTRY_BYTES;
        if (readNumber(memory, table, off + BC_HASH, scratch) === 0) {
          writeNumber(memory, table, off + BC_SLOT, mySlot);
          writeNumber(memory, table, off + BC_HASH, hash);
          return;
        }
      }
    } finally {
      unlockHub();
    }
  }

  function unsubscribeBroadcast(channelName: string): void {
    const prev = localBcCounts.get(channelName);
    if (prev === undefined) return;
    if (prev > 1) {
      localBcCounts.set(channelName, prev - 1);
      return;
    }
    localBcCounts.delete(channelName);
    if (closed) return;
    const hash = fnv1a32(encoder.encode(channelName));
    lockHub();
    try {
      const tableBase = readNumber(memory, hub, HUB_BC_TABLE, scratch);
      if (tableBase === 0 || mySlot < 0) return;
      const table: NativeSharedBlockRegistry = {
        base: tableBase,
        byteLength: BC_TABLE_BYTES,
        engineId: hubBase,
      };
      for (let i = 0; i < BC_MAX_ENTRIES; i++) {
        const off = i * BC_ENTRY_BYTES;
        if (
          readNumber(memory, table, off + BC_HASH, scratch) === hash &&
          readNumber(memory, table, off + BC_SLOT, scratch) === mySlot
        ) {
          writeNumber(memory, table, off + BC_HASH, 0);
          writeNumber(memory, table, off + BC_SLOT, 0);
          return;
        }
      }
    } finally {
      unlockHub();
    }
  }

  function broadcastToRemoteIsolates(
    channelName: string,
    prepareGrant: () => NativeMessagePortGrant,
  ): void {
    if (closed) return;
    const hash = fnv1a32(encoder.encode(channelName));
    const targets: TargetSlotSnapshot[] = [];
    lockHub();
    try {
      const tableBase = readNumber(memory, hub, HUB_BC_TABLE, scratch);
      if (tableBase === 0) return;
      const table: NativeSharedBlockRegistry = {
        base: tableBase,
        byteLength: BC_TABLE_BYTES,
        engineId: hubBase,
      };
      for (let i = 0; i < BC_MAX_ENTRIES; i++) {
        const off = i * BC_ENTRY_BYTES;
        if (readNumber(memory, table, off + BC_HASH, scratch) !== hash)
          continue;
        const targetSlot = readNumber(memory, table, off + BC_SLOT, scratch);
        if (targetSlot === mySlot || targetSlot < 0 || targetSlot >= MAX_SLOTS)
          continue;
        let dup = false;
        for (let j = 0; j < targets.length; j++) {
          const existing = targets[j];
          if (existing !== undefined && existing.slotIndex === targetSlot) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        const sOff = slotOffset(targetSlot);
        if (readNumber(memory, hub, sOff + SLOT_STATE, scratch) !== SLOT_ALIVE)
          continue;
        const targetTid = readNumber(
          memory,
          hub,
          sOff + SLOT_THREAD_ID,
          scratch,
        );
        targets.push({ slotIndex: targetSlot, threadId: targetTid });
      }
    } finally {
      unlockHub();
    }
    if (targets.length === 0) return;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (target === undefined) continue;
      const grant = prepareGrant();
      const cmd =
        "BC:" +
        String(channelName.length) +
        ":" +
        channelName +
        ":" +
        String(grant.base) +
        ":" +
        String(grant.side) +
        ":" +
        String(grant.generation);
      let delivered = false;
      lockHub();
      try {
        const sOff = slotOffset(target.slotIndex);
        if (
          readNumber(memory, hub, sOff + SLOT_STATE, scratch) === SLOT_ALIVE &&
          readNumber(memory, hub, sOff + SLOT_THREAD_ID, scratch) ===
            target.threadId
        ) {
          delivered = sendCommandToSlotLocked(target.slotIndex, cmd);
        }
      } finally {
        unlockHub();
      }
      if (!delivered) options.onDiscardPortGrant(grant);
    }
  }

  function setHasWorkerMessageListener(hasListener: boolean): void {
    if (closed) return;
    if (hasListener) ensureInbox();
    lockHub();
    try {
      if (!closed && mySlot >= 0) {
        writeNumber(
          memory,
          hub,
          slotOffset(mySlot) + SLOT_HAS_WM_LISTENER,
          hasListener ? 1 : 0,
        );
      }
    } finally {
      unlockHub();
    }
  }

  function canReceiveWorkerMessage(targetThreadId: number): boolean {
    if (closed) return false;
    lockHub();
    try {
      const targetSlot = findSlotByThreadIdLocked(targetThreadId);
      if (targetSlot < 0) return false;
      const off = slotOffset(targetSlot);
      return (
        readNumber(memory, hub, off + SLOT_HAS_WM_LISTENER, scratch) !== 0 &&
        readNumber(memory, hub, off + SLOT_MAILBOX, scratch) > 0
      );
    } finally {
      unlockHub();
    }
  }

  function sendWorkerMessage(
    targetThreadId: number,
    msgId: number,
    sourceThreadId: number,
    grant: NativeMessagePortGrant,
  ): boolean {
    if (closed) return false;
    ensureInbox();
    const cmd =
      "WM:" +
      String(msgId) +
      ":" +
      String(sourceThreadId) +
      ":" +
      String(grant.base) +
      ":" +
      String(grant.side) +
      ":" +
      String(grant.generation);
    lockHub();
    try {
      const targetSlot = findSlotByThreadIdLocked(targetThreadId);
      if (targetSlot < 0) return false;
      const off = slotOffset(targetSlot);
      if (readNumber(memory, hub, off + SLOT_HAS_WM_LISTENER, scratch) === 0)
        return false;
      return sendCommandToSlotLocked(targetSlot, cmd);
    } finally {
      unlockHub();
    }
  }

  function sendWorkerMessageAck(
    targetThreadId: number,
    msgId: number,
    status: "ok" | "failed" | "errored",
  ): void {
    const tag = status === "ok" ? "O" : status === "errored" ? "E" : "F";
    const cmd = "WMA:" + String(msgId) + ":" + tag;
    lockHub();
    try {
      const targetSlot = findSlotByThreadIdLocked(targetThreadId);
      if (targetSlot < 0) return;
      sendCommandToSlotLocked(targetSlot, cmd);
    } finally {
      unlockHub();
    }
  }

  function acquireLock(
    name: string,
    mode: "exclusive" | "shared",
    ifAvailable: boolean,
    steal: boolean,
  ): LockAcquireResult {
    ensureInbox();
    const modeNum = mode === "shared" ? LOCK_MODE_SHARED : LOCK_MODE_EXCLUSIVE;
    lockHub();
    try {
      const { table, arena } = ensureLocksTablesLocked();
      const interned = internLockNameLocked(arena, name);
      const nameOffset = interned.offset;
      const nameBytes = interned.byteLength;
      const stolenLocal: number[] = [];
      if (steal) {
        for (let i = 0; i < LOCK_MAX_ENTRIES; i++) {
          const off = i * LOCK_ENTRY_BYTES;
          if (
            readNumber(memory, table, off + LOCK_STATE, scratch) ===
              LOCK_HELD &&
            readNumber(memory, table, off + LOCK_NAME_OFFSET, scratch) ===
              nameOffset
          ) {
            const stolenId = readNumber(
              memory,
              table,
              off + LOCK_REQ_ID,
              scratch,
            );
            const stolenSlot = readNumber(
              memory,
              table,
              off + LOCK_SLOT,
              scratch,
            );
            writeNumber(memory, table, off + LOCK_STATE, LOCK_FREE);
            if (stolenSlot === mySlot) stolenLocal.push(stolenId);
            else sendCommandToSlotLocked(stolenSlot, "LS:" + String(stolenId));
          }
        }
      }
      let hasConflict = false;
      let hasPending = false;
      let freeOffset = -1;
      for (let i = 0; i < LOCK_MAX_ENTRIES; i++) {
        const off = i * LOCK_ENTRY_BYTES;
        const state = readNumber(memory, table, off + LOCK_STATE, scratch);
        if (state === LOCK_FREE) {
          if (freeOffset < 0) freeOffset = off;
          continue;
        }
        if (
          readNumber(memory, table, off + LOCK_NAME_OFFSET, scratch) !==
          nameOffset
        )
          continue;
        if (state === LOCK_PENDING) {
          hasPending = true;
        } else if (state === LOCK_HELD) {
          if (modeNum === LOCK_MODE_EXCLUSIVE) {
            hasConflict = true;
          } else {
            const heldMode = readNumber(
              memory,
              table,
              off + LOCK_MODE,
              scratch,
            );
            if (heldMode === LOCK_MODE_EXCLUSIVE) hasConflict = true;
          }
        }
      }
      const grantNow = steal || (!hasConflict && !hasPending);
      if (!grantNow && ifAvailable) {
        return { granted: false, reqId: 0, stolenLocal: emptyStolenLocks };
      }
      if (freeOffset < 0) throw new RangeError("lock table exhausted");
      const reqId = nextSequenceLocked();
      writeNumber(memory, table, freeOffset + LOCK_REQ_ID, reqId);
      writeNumber(memory, table, freeOffset + LOCK_SLOT, mySlot);
      writeNumber(memory, table, freeOffset + LOCK_THREAD_ID, threadId);
      writeNumber(memory, table, freeOffset + LOCK_MODE, modeNum);
      writeNumber(memory, table, freeOffset + LOCK_NAME_OFFSET, nameOffset);
      writeNumber(memory, table, freeOffset + LOCK_NAME_BYTES, nameBytes);
      writeNumber(
        memory,
        table,
        freeOffset + LOCK_STATE,
        grantNow ? LOCK_HELD : LOCK_PENDING,
      );
      return { granted: grantNow, reqId, stolenLocal };
    } finally {
      unlockHub();
    }
  }

  function releaseLock(reqId: number): number[] {
    const localPromotions: number[] = [];
    lockHub();
    try {
      const tableBase = readNumber(memory, hub, HUB_LOCKS_TABLE, scratch);
      if (tableBase === 0) return localPromotions;
      const table: NativeSharedBlockRegistry = {
        base: tableBase,
        byteLength: LOCKS_TABLE_BYTES,
        engineId: hubBase,
      };
      let nameOffset = -1;
      for (let i = 0; i < LOCK_MAX_ENTRIES; i++) {
        const off = i * LOCK_ENTRY_BYTES;
        if (readNumber(memory, table, off + LOCK_STATE, scratch) === LOCK_FREE)
          continue;
        if (readNumber(memory, table, off + LOCK_REQ_ID, scratch) === reqId) {
          nameOffset = readNumber(
            memory,
            table,
            off + LOCK_NAME_OFFSET,
            scratch,
          );
          writeNumber(memory, table, off + LOCK_STATE, LOCK_FREE);
          break;
        }
      }
      if (nameOffset >= 0) {
        advanceLockQueueLocked(table, nameOffset, localPromotions);
      }
    } finally {
      unlockHub();
    }
    return localPromotions;
  }

  function queryLocks(): {
    readonly held: readonly SharedLockInfo[];
    readonly pending: readonly SharedLockInfo[];
  } {
    const held: SharedLockInfo[] = [];
    const pending: SharedLockInfo[] = [];
    lockHub();
    try {
      const tableBase = readNumber(memory, hub, HUB_LOCKS_TABLE, scratch);
      const arenaBase = readNumber(memory, hub, HUB_LOCKS_ARENA, scratch);
      if (tableBase === 0 || arenaBase === 0) return { held, pending };
      const table: NativeSharedBlockRegistry = {
        base: tableBase,
        byteLength: LOCKS_TABLE_BYTES,
        engineId: hubBase,
      };
      const arena: NativeSharedBlockRegistry = {
        base: arenaBase,
        byteLength: LOCKS_ARENA_BYTES,
        engineId: hubBase,
      };
      for (let i = 0; i < LOCK_MAX_ENTRIES; i++) {
        const off = i * LOCK_ENTRY_BYTES;
        const state = readNumber(memory, table, off + LOCK_STATE, scratch);
        if (state === LOCK_FREE) continue;
        const nameOffset = readNumber(
          memory,
          table,
          off + LOCK_NAME_OFFSET,
          scratch,
        );
        const nameBytes = readNumber(
          memory,
          table,
          off + LOCK_NAME_BYTES,
          scratch,
        );
        const ownerTid = readNumber(
          memory,
          table,
          off + LOCK_THREAD_ID,
          scratch,
        );
        const modeNum = readNumber(memory, table, off + LOCK_MODE, scratch);
        const info: SharedLockInfo = {
          name: readLockNameLocked(arena, nameOffset, nameBytes),
          mode: modeNum === LOCK_MODE_SHARED ? "shared" : "exclusive",
          clientId: "tint-" + String(ownerTid),
        };
        if (state === LOCK_HELD) held.push(info);
        else if (state === LOCK_PENDING) pending.push(info);
      }
    } finally {
      unlockHub();
    }
    return { held, pending };
  }

  function close(): void {
    if (closed) return;
    closed = true;
    const savedSlot = mySlot;
    let shouldUnmapHub = false;
    let bcBaseToUnmap = 0;
    let locksBaseToUnmap = 0;
    let arenaBaseToUnmap = 0;
    lockHub();
    try {
      if (savedSlot >= 0) {
        const off = slotOffset(savedSlot);
        writeNumber(memory, hub, off + SLOT_STATE, SLOT_FREE);
        writeNumber(memory, hub, off + SLOT_WAKE_FD, 0);
        writeNumber(memory, hub, off + SLOT_HAS_WM_LISTENER, 0);
        writeNumber(memory, hub, off + SLOT_MAILBOX, 0);
        writeNumber(memory, hub, off + SLOT_SIGNALED, 0);
        const bcBase = readNumber(memory, hub, HUB_BC_TABLE, scratch);
        if (bcBase !== 0) {
          const bcTable: NativeSharedBlockRegistry = {
            base: bcBase,
            byteLength: BC_TABLE_BYTES,
            engineId: hubBase,
          };
          for (let i = 0; i < BC_MAX_ENTRIES; i++) {
            const eOff = i * BC_ENTRY_BYTES;
            if (
              readNumber(memory, bcTable, eOff + BC_HASH, scratch) !== 0 &&
              readNumber(memory, bcTable, eOff + BC_SLOT, scratch) === savedSlot
            ) {
              writeNumber(memory, bcTable, eOff + BC_HASH, 0);
              writeNumber(memory, bcTable, eOff + BC_SLOT, 0);
            }
          }
        }
        const locksBase = readNumber(memory, hub, HUB_LOCKS_TABLE, scratch);
        if (locksBase !== 0) {
          const locksTable: NativeSharedBlockRegistry = {
            base: locksBase,
            byteLength: LOCKS_TABLE_BYTES,
            engineId: hubBase,
          };
          const affected: number[] = [];
          for (let i = 0; i < LOCK_MAX_ENTRIES; i++) {
            const eOff = i * LOCK_ENTRY_BYTES;
            const state = readNumber(
              memory,
              locksTable,
              eOff + LOCK_STATE,
              scratch,
            );
            if (state === LOCK_FREE) continue;
            if (
              readNumber(memory, locksTable, eOff + LOCK_SLOT, scratch) ===
              savedSlot
            ) {
              const nameOff = readNumber(
                memory,
                locksTable,
                eOff + LOCK_NAME_OFFSET,
                scratch,
              );
              writeNumber(memory, locksTable, eOff + LOCK_STATE, LOCK_FREE);
              if (!affected.includes(nameOff)) affected.push(nameOff);
            }
          }
          const unusedLocal: number[] = [];
          for (let i = 0; i < affected.length; i++) {
            const nameOff = affected[i];
            if (nameOff !== undefined)
              advanceLockQueueLocked(locksTable, nameOff, unusedLocal);
          }
        }
      }
      if (options.isOwner) {
        let anyAlive = false;
        const high = readNumber(memory, hub, HUB_SLOT_HIGH_WATER, scratch);
        for (let i = 0; i < high; i++) {
          if (
            readNumber(memory, hub, slotOffset(i) + SLOT_STATE, scratch) ===
            SLOT_ALIVE
          ) {
            anyAlive = true;
            break;
          }
        }
        if (!anyAlive) {
          shouldUnmapHub = true;
          bcBaseToUnmap = readNumber(memory, hub, HUB_BC_TABLE, scratch);
          locksBaseToUnmap = readNumber(memory, hub, HUB_LOCKS_TABLE, scratch);
          arenaBaseToUnmap = readNumber(memory, hub, HUB_LOCKS_ARENA, scratch);
        }
      }
      mySlot = -1;
    } finally {
      unlockHub();
    }

    const watch = inboxWatch;
    if (watch !== undefined) {
      inboxWatch = undefined;
      watch.close();
    }
    const mailbox = inboxMailbox;
    if (mailbox !== undefined) {
      inboxMailbox = undefined;
      for (;;) {
        const cmd = mailbox.receive();
        if (cmd === undefined) break;
        dispatchCommand(cmd, true);
      }
      memory.unmapMemory(mailbox.registry.base, MAILBOX_BYTES);
    }
    const pipe = inboxPipe;
    if (pipe !== undefined) {
      inboxPipe = undefined;
      threads.close(pipe.input);
      threads.close(pipe.output);
    }
    localBcCounts.clear();
    if (shouldUnmapHub) {
      if (bcBaseToUnmap !== 0)
        memory.unmapMemory(bcBaseToUnmap, BC_TABLE_BYTES);
      if (locksBaseToUnmap !== 0)
        memory.unmapMemory(locksBaseToUnmap, LOCKS_TABLE_BYTES);
      if (arenaBaseToUnmap !== 0)
        memory.unmapMemory(arenaBaseToUnmap, LOCKS_ARENA_BYTES);
      memory.unmapMemory(hubBase, HUB_BYTES);
    }
  }

  return {
    nextSequence: (): number => {
      lockHub();
      try {
        return nextSequenceLocked();
      } finally {
        unlockHub();
      }
    },
    subscribeBroadcast,
    unsubscribeBroadcast,
    broadcastToRemoteIsolates,
    setHasWorkerMessageListener,
    canReceiveWorkerMessage,
    sendWorkerMessage,
    sendWorkerMessageAck,
    acquireLock,
    releaseLock,
    queryLocks,
    close,
  };
}
