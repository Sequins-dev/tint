import {
  attachNativeAgentMailbox,
  createNativeAgentPacketProducer,
  createNativeAgentMailbox,
  drainNativeAgentPackets,
  drainNativeAgentPacketsEach,
  nativeAgentPacketHeader,
  nativeAgentPacketsQueued,
  publishNativeAgentPacket,
  releaseNativeAgentMailboxBlocks,
  releaseNativeAgentPacket,
  restoreNativeAgentPackets,
  settleNativeAgentPackets,
  type MutableSharedWindow,
  type NativeAgentMailbox,
  type NativeAgentPacket,
  type NativeAgentPacketEntry,
  type NativeAgentPacketProducer,
} from "./agent-messages.ts";
import type { ReactorEventLoop } from "./event-loop-reactor.ts";
import type { EventLoopHandle } from "./event-loop.ts";
import {
  compareNumber,
  lockRegistryWord,
  readNumber,
  unlockRegistryWord,
  writeNumber,
  type NativeSharedMemoryHost,
  type NativeSharedBlockRegistry,
} from "./shared-memory-host.ts";
import type { NativeWaiterParkingHost } from "./shared-waiters.ts";
import type {
  NativeWorkerThreadHost,
  WorkerControlPipe,
} from "./worker-lifecycle.ts";

/** Unique ownership of one endpoint, carried as scalar data in a packet.
 * Internal to the product host. Every grant must be adopted or discarded once. */
export interface NativeMessagePortGrant {
  readonly base: number;
  readonly side: number;
  readonly generation: number;
}
/** Binary packets cross a port by pointer (docs/design-worker-runtime.md).
 * A sender allocates a packet from the peer's mailbox, fills its payload and
 * sends it; a receiver takes or is handed each packet and releases it once
 * decoded, before running script. */
export interface NativeMessagePort {
  /** A packet with room for `payload` bytes, owned by the caller until sent
   * or released. */
  allocate(payload: number): NativeAgentPacket;
  /** Return a packet that was allocated or received and is no longer used. */
  release(packet: NativeAgentPacket): void;
  /** The trusted commit runs before publication. False means the packet and
   * its grants still belong to the caller. */
  send(packet: NativeAgentPacket, used: number, commit?: () => void): boolean;
  take(): NativeAgentPacketEntry | undefined;
  watch(
    message: (entry: NativeAgentPacketEntry) => void,
    peerClose: () => void,
  ): EventLoopHandle;
  /** True while this endpoint is owned (neither closed nor transferred). Does
   * not materialize OS resources for same-isolate channels. */
  isOpen(): boolean;
  /** Non-zero channel identity while owned (negative for unmaterialized local
   * channels, positive shared pair base once materialized); 0 once closed or
   * transferred. Does not materialize OS resources. */
  channelId(): number;
  /** Registers a passive peer-close callback for an unwatched port so closing
   * the remote end can release OS resources without waiting for an explicit
   * second close. Replaced automatically if `watch()` is called. */
  observePeerClose(peerClose: () => void): void;
  inspect(): NativeMessagePortGrant | undefined;
  transfer(): NativeMessagePortGrant;
  close(): void;
}
export interface NativeMessagePortPair {
  readonly first: NativeMessagePort;
  readonly second: NativeMessagePort;
}
export interface NativeMessagePorts {
  create(): NativeMessagePortPair;
  adopt(grant: NativeMessagePortGrant): NativeMessagePort;
  discard(grant: NativeMessagePortGrant): void;
  /** Releases the isolate-local packet pool if one was allocated. */
  close(): void;
}

const PAGE = 16384;
const ENDPOINTS = 16;
const ENDPOINT_BYTES = 48;
const REMAINING = 8;
const STATE = 0;
const GENERATION = 8;
const INPUT = 16;
const OUTPUT = 24;
const MAILBOX = 32;
// Set by a sender that wrote the receiver's signal byte and cleared by the
// receiver once a drain finds its queue empty, so sends to a receiver that
// is still delivering write no pipe.
const SIGNALED = 40;
// Packets one I/O task delivers before yielding to the rest of the loop.
const deliveriesPerTask = 1000;
const OWNED = 1;
const IN_FLIGHT = 2;
const CLOSED = 3;
const INTERRUPTED = -4;

interface PeerCloseObserver {
  readonly onClose: () => void;
}
interface LocalWatch {
  readonly message: (entry: NativeAgentPacketEntry) => void;
  readonly peerClose: () => void;
  readonly handle: EventLoopHandle;
  active: boolean;
  referenced: boolean;
  loopRef: EventLoopHandle | undefined;
  sharedHandle: EventLoopHandle | undefined;
  schedule(): void;
  upgrade(target: NativeMessagePort): void;
}

/** The pair lock protects endpoint state, publication and fd lifetime.
 * Packet preparation, decoding, callbacks and disposal run outside it. */
export function createNativeMessagePorts(
  memory: NativeSharedMemoryHost,
  parking: NativeWaiterParkingHost,
  threads: NativeWorkerThreadHost,
  reactor: ReactorEventLoop,
  /** Discards the grants of a packet that will never be delivered; the
   * ports release the packet itself. */
  disposePacket: (entry: NativeAgentPacketEntry) => void,
  /** Optional allocation-free check for an in-flight engine abort (OOM). */
  isAbort?: () => boolean,
): NativeMessagePorts {
  const scratch = new Uint32Array(2);
  const packetHeader: MutableSharedWindow = {
    base: 0,
    byteLength: 32,
    engineId: 0,
  };
  const mailboxWindow: MutableSharedWindow = {
    base: 0,
    byteLength: PAGE,
    engineId: 0,
  };
  const releasePairWindow: MutableSharedWindow = {
    base: 0,
    byteLength: PAGE,
    engineId: 0,
  };
  const reusablePacket = { base: 0, byteLength: 0, segment: 0 };
  const reusableEntry = { packet: reusablePacket, used: 0 };
  const signal = new Uint8Array(1);
  const notifications = new Uint8Array(256);
  function registry(base: number): NativeSharedBlockRegistry {
    return { base, byteLength: PAGE, engineId: base };
  }
  function lock(pair: NativeSharedBlockRegistry): void {
    lockRegistryWord(memory, parking, pair, 0, scratch);
  }
  function unlock(pair: NativeSharedBlockRegistry): void {
    unlockRegistryWord(memory, parking, pair, 0, scratch);
  }
  function read(pair: NativeSharedBlockRegistry, offset: number): number {
    return readNumber(memory, pair, offset, scratch);
  }
  function write(
    pair: NativeSharedBlockRegistry,
    offset: number,
    value: number,
  ): void {
    writeNumber(memory, pair, offset, value);
  }
  function notify(fd: number): void {
    let status = threads.write(fd, signal);
    while (status === INTERRUPTED) status = threads.write(fd, signal);
    if (status !== 1 && status !== threads.wouldBlock)
      throw new Error("message port wake failed: " + String(status));
  }
  function endpoint(side: number): number {
    if (side !== 0 && side !== 1) throw "NATIVE_MESSAGE_PORT_SIDE";
    return ENDPOINTS + side * ENDPOINT_BYTES;
  }
  function mailbox(
    pair: NativeSharedBlockRegistry,
    offset: number,
  ): NativeAgentMailbox {
    const attached = attachNativeAgentMailbox(memory, parking, {
      base: read(pair, offset + MAILBOX),
      byteLength: PAGE,
      engineId: pair.engineId,
    });
    if (!attached.ok) throw "NATIVE_MESSAGE_PORT_MAILBOX";
    return attached.value;
  }
  function ensureLease(
    pair: NativeSharedBlockRegistry,
    local: number,
    generation: number,
    state: number,
  ): void {
    if (
      read(pair, local + GENERATION) !== generation ||
      read(pair, local + STATE) !== state
    )
      throw new Error("message port grant is no longer valid");
  }
  function releaseMemory(base: number): void {
    if (memory.unmapMemory(base, PAGE) !== 0)
      throw "NATIVE_MESSAGE_PORT_RELEASE";
  }
  /** The final owner frees a mailbox's recycled payloads, then its page. */
  function releaseMailbox(base: number): void {
    mailboxWindow.base = base;
    mailboxWindow.byteLength = PAGE;
    mailboxWindow.engineId = base;
    releaseNativeAgentMailboxBlocks(
      memory,
      mailboxWindow,
      scratch,
      packetHeader,
    );
    releaseMemory(base);
  }
  function disposeEntrySafely(
    queueRegistry: NativeSharedBlockRegistry,
    entry: NativeAgentPacketEntry,
  ): void {
    try {
      disposePacket(entry);
    } catch (error) {
      // During managed heap exhaustion, still release the packet's unmanaged
      // memory and finish tearing down the endpoint without stranding the peer.
      if (typeof error !== "function" && !(isAbort?.() === true)) throw error;
    } finally {
      releaseNativeAgentPacket(
        memory,
        parking,
        queueRegistry,
        entry.packet,
        scratch,
        packetHeader,
      );
    }
  }
  let activeDrainQueue: NativeSharedBlockRegistry | undefined;
  const disposeDrainedPacket = (
    base: number,
    byteLength: number,
    segment: number,
    used: number,
  ): void => {
    const queueRegistry = activeDrainQueue;
    if (queueRegistry === undefined) return;
    reusablePacket.base = base;
    reusablePacket.byteLength = byteLength;
    reusablePacket.segment = segment;
    reusableEntry.used = used;
    disposeEntrySafely(queueRegistry, reusableEntry);
  };
  function releaseEndpoint(
    grant: NativeMessagePortGrant,
    state: number,
    queue: NativeAgentMailbox,
    pending: readonly NativeAgentPacketEntry[] | undefined,
    pendingStart: number,
    existingPair?: NativeSharedBlockRegistry,
  ): void {
    let pair: NativeSharedBlockRegistry;
    if (existingPair !== undefined) pair = existingPair;
    else {
      releasePairWindow.base = grant.base;
      releasePairWindow.byteLength = PAGE;
      releasePairWindow.engineId = grant.base;
      pair = releasePairWindow;
    }
    const local = endpoint(grant.side);
    const peer = endpoint(1 - grant.side);
    lock(pair);
    try {
      ensureLease(pair, local, grant.generation, state);
      write(pair, local + STATE, CLOSED);
      if (read(pair, peer + STATE) !== CLOSED)
        notify(read(pair, peer + OUTPUT));
    } finally {
      unlock(pair);
    }

    try {
      if (pending !== undefined) {
        for (let i = pendingStart; i < pending.length; i++) {
          const entry = pending[i];
          if (entry !== undefined) disposeEntrySafely(queue.registry, entry);
        }
      }
      const previousQueue = activeDrainQueue;
      activeDrainQueue = queue.registry;
      try {
        drainNativeAgentPacketsEach(
          memory,
          parking,
          queue.registry,
          scratch,
          packetHeader,
          disposeDrainedPacket,
        );
      } finally {
        activeDrainQueue = previousQueue;
      }
    } finally {
      // Once this decrement succeeds the other closer may unmap the pair.
      // Only the final owner accesses the record after dropping its lease.
      let remaining = read(pair, REMAINING);
      for (;;) {
        const observed = compareNumber(
          memory,
          pair,
          REMAINING,
          remaining,
          remaining - 1,
          scratch,
        );
        if (observed === remaining) break;
        remaining = observed;
      }
      if (remaining === 1) {
        // Signal pipes close with the pair, so a sender can write its
        // peer's pipe after releasing the pair lock.
        threads.close(read(pair, local + INPUT));
        threads.close(read(pair, local + OUTPUT));
        threads.close(read(pair, peer + INPUT));
        threads.close(read(pair, peer + OUTPUT));
        releaseMailbox(read(pair, local + MAILBOX));
        releaseMailbox(read(pair, peer + MAILBOX));
        releaseMemory(pair.base);
      }
    }
  }
  /** Free an unpublished packet after its owning port has been closed or
   * transferred, without touching the (possibly unmapped) mailbox registry. */
  function releaseDetachedPacket(packet: NativeAgentPacket): void {
    if (packet.segment !== 0) {
      packetHeader.base = packet.segment;
      packetHeader.byteLength = 8;
      packetHeader.engineId = 1;
      let count = readNumber(memory, packetHeader, 0, scratch);
      for (;;) {
        const next = count - 1;
        if (next < 0) throw new Error("message port segment count underflow");
        const observed = compareNumber(
          memory,
          packetHeader,
          0,
          count,
          next,
          scratch,
        );
        if (observed === count) {
          if (next === 0 && memory.unmapMemory(packet.segment, PAGE) !== 0)
            throw new Error("message port packet release failed");
          return;
        }
        count = observed;
      }
    }
    if (
      packet.base !== 0 &&
      memory.unmapMemory(packet.base, packet.byteLength) !== 0
    )
      throw new Error("message port packet release failed");
  }
  function port(grant: NativeMessagePortGrant): NativeMessagePort {
    const pair = registry(grant.base);
    const local = endpoint(grant.side);
    const peer = endpoint(1 - grant.side);
    const input = read(pair, local + INPUT);
    const incoming = mailbox(pair, local);
    const outgoing = mailbox(pair, peer);
    // Runs under the pair lock: signal only a receiver not already signaled.
    /** Under the peer's queue lock: whether this send must wake it. */
    function signalPeer(): boolean {
      if (read(pair, peer + SIGNALED) !== 0) return false;
      write(pair, peer + SIGNALED, 1);
      return true;
    }
    function clearSignal(): void {
      write(pair, local + SIGNALED, 0);
    }
    let owned = true;
    let watch: EventLoopHandle | undefined;
    let passiveSource: EventLoopHandle | undefined;
    let passivePeerClose: PeerCloseObserver | undefined;
    function stopPassive(): void {
      if (passiveSource !== undefined) {
        passiveSource.close();
        passiveSource = undefined;
      }
      passivePeerClose = undefined;
    }
    // Small packets for the peer share segments of the peer's mailbox.
    const producer = createNativeAgentPacketProducer(
      memory,
      parking,
      outgoing.registry,
    );
    // Packets drained from the incoming queue; those from `cursor` on are
    // not yet delivered. The array itself is reused across drains.
    const pending: NativeAgentPacketEntry[] = [];
    let cursor = 0;
    function shift(): NativeAgentPacketEntry | undefined {
      const entry = pending[cursor];
      if (entry !== undefined) cursor++;
      return entry;
    }
    /** The undelivered packets, which leave this port's hands. */
    function undelivered(): NativeAgentPacketEntry[] {
      const entries = cursor < pending.length ? pending.slice(cursor) : [];
      pending.length = 0;
      cursor = 0;
      return entries;
    }
    function next(): NativeAgentPacketEntry | undefined {
      if (cursor === pending.length) {
        drainNativeAgentPackets(
          memory,
          parking,
          incoming.registry,
          undefined,
          scratch,
          packetHeader,
          pending,
        );
        cursor = 0;
      }
      return shift();
    }
    /** The next packet for a watcher. A drain that finds the queue empty
     * clears the signal flag in the queue-lock hold in which senders decide
     * to signal, so senders skip the wake while the watcher still has work
     * and the first send after it runs dry wakes it again. */
    function nextWatched(): NativeAgentPacketEntry | undefined {
      if (cursor === pending.length) {
        drainNativeAgentPackets(
          memory,
          parking,
          incoming.registry,
          clearSignal,
          scratch,
          packetHeader,
          pending,
        );
        cursor = 0;
      }
      return shift();
    }
    /** Undelivered packets go back ahead of the queue for the next owner. */
    function requeue(): void {
      restoreNativeAgentPackets(
        memory,
        parking,
        incoming.registry,
        undelivered(),
      );
    }
    return {
      allocate: (payload): NativeAgentPacket => {
        if (!owned) throw new Error("message port is closed");
        const packet = producer.allocate(payload);
        if (packet === undefined)
          throw new Error("message port packet allocation failed");
        return packet;
      },
      release: (packet): void => {
        if (!owned) {
          releaseDetachedPacket(packet);
          return;
        }
        // Every block, sent or received, joins the free stack of the mailbox
        // this side sends into, where a reply finds it. The pair's final
        // owner frees both stacks.
        producer.release(packet);
      },
      send: (packet, used, commit): boolean => {
        if (!owned) return false;
        producer.commit(packet, used);
        if (commit !== undefined) commit();
        if (!owned) return false;
        let wake = -1;
        lock(pair);
        try {
          if (read(pair, peer + STATE) === CLOSED) return false;
          if (
            publishNativeAgentPacket(
              memory,
              parking,
              outgoing.registry,
              packet,
              used,
              signalPeer,
              scratch,
              packetHeader,
            )
          )
            wake = read(pair, peer + OUTPUT);
        } finally {
          unlock(pair);
        }
        // The pipe write follows both unlocks, so the woken peer finds
        // neither lock held. The pipe lives as long as the pair, which this
        // sender's endpoint keeps alive.
        if (wake >= 0) notify(wake);
        return true;
      },
      take: (): NativeAgentPacketEntry | undefined => {
        if (!owned) return undefined;
        if (watch !== undefined)
          throw new Error("message port is already watched");
        const entry = next();
        if (entry === undefined && read(pair, peer + STATE) === CLOSED) {
          const observer = passivePeerClose;
          if (observer !== undefined) {
            stopPassive();
            observer.onClose();
          }
        }
        return entry;
      },
      isOpen: (): boolean => owned,
      channelId: (): number => (owned ? grant.base : 0),
      observePeerClose: (peerClose): void => {
        if (!owned || watch !== undefined) return;
        stopPassive();
        const observer: PeerCloseObserver = { onClose: peerClose };
        passivePeerClose = observer;
        if (
          read(pair, peer + STATE) === CLOSED &&
          cursor === pending.length &&
          !nativeAgentPacketsQueued(memory, incoming.registry, scratch)
        ) {
          reactor.loop.enqueueClose((): void => {
            if (
              owned &&
              watch === undefined &&
              passivePeerClose === observer &&
              cursor === pending.length &&
              !nativeAgentPacketsQueued(memory, incoming.registry, scratch)
            ) {
              stopPassive();
              observer.onClose();
            }
          });
          return;
        }
        passiveSource = reactor
          .watchReadable(input, (): void => {
            let status = threads.read(input, notifications);
            while (status === INTERRUPTED)
              status = threads.read(input, notifications);
            if (status <= 0 && status !== threads.wouldBlock)
              throw new Error("message port read failed: " + String(status));
            if (!owned || watch !== undefined) {
              stopPassive();
              return;
            }
            if (
              read(pair, peer + STATE) === CLOSED &&
              cursor === pending.length &&
              !nativeAgentPacketsQueued(memory, incoming.registry, scratch)
            ) {
              const current = passivePeerClose;
              stopPassive();
              if (current !== undefined) current.onClose();
            }
          })
          .unref();
      },
      watch: (message, peerClose): EventLoopHandle => {
        if (!owned) throw new Error("message port is closed");
        if (watch !== undefined)
          throw new Error("message port is already watched");
        stopPassive();
        let scheduled = false;
        let active = true;
        // Whether this port delivered since the loop last went idle.
        let recent = false;
        // Like Node's MessagePort, one I/O task delivers the queued packets,
        // with a microtask checkpoint after each (the loop runs the last),
        // draining again until the queue runs dry or a bounded count is
        // delivered. A packet stays pending through each checkpoint, so a
        // close or transfer it runs still hands it on; if a listener
        // throws, the next task is queued before the error leaves.
        const deliver = (): void => {
          scheduled = false;
          if (!active || !owned) return;
          let delivered = 0;
          try {
            for (;;) {
              const entry = nextWatched();
              if (entry === undefined) {
                if (!owned) return;
                if (read(pair, peer + STATE) === CLOSED) {
                  handle.close();
                  peerClose();
                }
                return;
              }
              message(entry);
              recent = true;
              if (!active || !owned) return;
              if (++delivered === deliveriesPerTask) {
                schedule();
                return;
              }
              reactor.loop.checkpointWithin();
              if (!active) return;
            }
          } catch (error) {
            if (typeof error !== "function" && !(isAbort?.() === true))
              schedule();
            throw error;
          }
        };
        function schedule(): void {
          if (!active || scheduled) return;
          scheduled = true;
          reactor.loop.enqueueIO(deliver);
        }
        // Before the loop blocks, a port that just delivered tells senders
        // it is awake (so they skip the pipe write) and polls its queue; it
        // settles under the queue lock, so a send after that wakes it.
        const stopPolling = reactor.pollWhileIdle({
          arm: (): boolean => {
            if (!active || !recent) return false;
            recent = false;
            write(pair, local + SIGNALED, 1);
            return true;
          },
          ready: (): boolean =>
            nativeAgentPacketsQueued(memory, incoming.registry, scratch),
          settle: (): boolean => {
            if (
              !settleNativeAgentPackets(
                memory,
                parking,
                incoming.registry,
                clearSignal,
                scratch,
              )
            )
              return false;
            schedule();
            return true;
          },
        });
        const source = reactor.watchReadable(input, (): void => {
          let status = threads.read(input, notifications);
          while (status === INTERRUPTED)
            status = threads.read(input, notifications);
          if (status <= 0 && status !== threads.wouldBlock)
            throw new Error("message port read failed: " + String(status));
          schedule();
        });
        const handle: EventLoopHandle = {
          kind: "handle",
          ref: (): EventLoopHandle => {
            source.ref();
            return handle;
          },
          unref: (): EventLoopHandle => {
            source.unref();
            return handle;
          },
          hasRef: (): boolean => source.hasRef(),
          close: (): void => {
            if (!active) return;
            active = false;
            watch = undefined;
            stopPolling();
            source.close();
          },
        };
        watch = handle;
        schedule();
        return handle;
      },
      inspect: (): NativeMessagePortGrant | undefined =>
        owned ? grant : undefined,
      transfer: (): NativeMessagePortGrant => {
        if (!owned) throw new Error("message port is closed");
        const next = {
          base: grant.base,
          side: grant.side,
          generation: grant.generation + 1,
        };
        stopPassive();
        watch?.close();
        requeue();
        producer.close();
        lock(pair);
        try {
          ensureLease(pair, local, grant.generation, OWNED);
          write(pair, local + GENERATION, next.generation);
          write(pair, local + STATE, IN_FLIGHT);
        } finally {
          unlock(pair);
        }
        owned = false;
        return next;
      },
      close: (): void => {
        if (!owned) return;
        owned = false;
        stopPassive();
        try {
          watch?.close();
        } finally {
          try {
            producer.close();
          } finally {
            const start = cursor;
            cursor = pending.length;
            try {
              releaseEndpoint(grant, OWNED, incoming, pending, start, pair);
            } finally {
              pending.length = 0;
              cursor = 0;
            }
          }
        }
      },
    };
  }
  function initialize(
    pair: NativeSharedBlockRegistry,
    base: number,
    signals: WorkerControlPipe,
    side: number,
  ): void {
    const local = endpoint(side);
    write(pair, local + STATE, OWNED);
    write(pair, local + GENERATION, 1);
    write(pair, local + MAILBOX, base);
    write(pair, local + INPUT, signals.input);
    write(pair, local + OUTPUT, signals.output);
  }
  function allocateMailbox(base: number): NativeAgentMailbox {
    const created = createNativeAgentMailbox(memory, parking, base, true);
    if (!created.ok) throw new Error("message port mailbox allocation failed");
    return created.value;
  }
  function closePipe(pipe: WorkerControlPipe | undefined): void {
    if (pipe === undefined) return;
    threads.close(pipe.input);
    threads.close(pipe.output);
  }
  function createSharedPair(): NativeMessagePortPair {
    const base = memory.mapMemory(PAGE);
    if (base <= 0) throw new Error("message port allocation failed");
    const pair = registry(base);
    let first: NativeAgentMailbox | undefined;
    let second: NativeAgentMailbox | undefined;
    let readFirst: WorkerControlPipe | undefined;
    let readSecond: WorkerControlPipe | undefined;
    try {
      first = allocateMailbox(base);
      second = allocateMailbox(base);
      readFirst = threads.controlPipe();
      readSecond = threads.controlPipe();
      write(pair, REMAINING, 2);
      initialize(pair, first.registry.base, readFirst, 0);
      initialize(pair, second.registry.base, readSecond, 1);
      return {
        first: port({ base, side: 0, generation: 1 }),
        second: port({ base, side: 1, generation: 1 }),
      };
    } catch (error) {
      closePipe(readFirst);
      closePipe(readSecond);
      if (first !== undefined) releaseMemory(first.registry.base);
      if (second !== undefined) releaseMemory(second.registry.base);
      releaseMemory(base);
      throw error;
    }
  }
  let localMailbox: NativeAgentMailbox | undefined;
  let localProducer: NativeAgentPacketProducer | undefined;
  let nextLocalChannelId: number = -1;
  function ensureLocalProducer(): NativeAgentPacketProducer {
    const existing = localProducer;
    if (existing !== undefined) return existing;
    const mb = allocateMailbox(1);
    localMailbox = mb;
    const prod = createNativeAgentPacketProducer(memory, parking, mb.registry);
    localProducer = prod;
    return prod;
  }
  function releaseLocalPacket(packet: NativeAgentPacket): void {
    const prod = localProducer;
    if (prod !== undefined) prod.release(packet);
    else releaseDetachedPacket(packet);
  }
  function disposeLocalEntry(entry: NativeAgentPacketEntry): void {
    try {
      disposePacket(entry);
    } catch (error) {
      if (typeof error !== "function" && !(isAbort?.() === true)) throw error;
    } finally {
      releaseLocalPacket(entry.packet);
    }
  }
  function copyPacketPayload(
    source: NativeAgentPacket,
    destination: NativeAgentPacket,
    used: number,
  ): void {
    let offset: number = nativeAgentPacketHeader;
    const end = nativeAgentPacketHeader + used;
    const wordEnd = nativeAgentPacketHeader + Math.floor(used / 4) * 4;
    while (offset < wordEnd) {
      const word = memory.readSharedUnsigned(
        source.base,
        source.byteLength,
        offset,
        4,
        0,
      );
      if (
        memory.writeSharedUnsigned(
          destination.base,
          destination.byteLength,
          offset,
          4,
          word,
          0,
        ) !== 0
      )
        throw "NATIVE_MESSAGE_PORT_MIGRATE";
      offset += 4;
    }
    while (offset < end) {
      const byte = memory.readSharedUnsigned(
        source.base,
        source.byteLength,
        offset,
        1,
        0,
      );
      if (
        memory.writeSharedUnsigned(
          destination.base,
          destination.byteLength,
          offset,
          1,
          byte,
          0,
        ) !== 0
      )
        throw "NATIVE_MESSAGE_PORT_MIGRATE";
      offset++;
    }
  }
  function createLocalPair(): NativeMessagePortPair {
    const localId = nextLocalChannelId--;
    let shared: NativeMessagePortPair | undefined;
    let owned0: boolean = true;
    let owned1: boolean = true;
    let closed0: boolean = false;
    let closed1: boolean = false;
    let queue0: NativeAgentPacketEntry[] | undefined;
    let queue1: NativeAgentPacketEntry[] | undefined;
    let cursor0: number = 0;
    let cursor1: number = 0;
    let watch0: LocalWatch | undefined;
    let watch1: LocalWatch | undefined;
    let passive0: PeerCloseObserver | undefined;
    let passive1: PeerCloseObserver | undefined;
    let pendingLocalBase: number = 0;
    let extraLocalBases: Set<number> | undefined;
    function recordLocalBase(base: number): void {
      if (pendingLocalBase === 0) pendingLocalBase = base;
      else {
        const existing = extraLocalBases;
        if (existing === undefined) {
          const created = new Set<number>();
          created.add(base);
          extraLocalBases = created;
        } else existing.add(base);
      }
    }
    function takeLocalBase(base: number): boolean {
      if (pendingLocalBase === base) {
        pendingLocalBase = 0;
        return true;
      }
      const extra = extraLocalBases;
      if (extra !== undefined && extra.delete(base)) return true;
      return false;
    }
    function hasLocalBase(base: number): boolean {
      if (pendingLocalBase === base) return true;
      const extra = extraLocalBases;
      return extra !== undefined && extra.has(base);
    }
    function sharedSide(side: number): NativeMessagePort {
      const pair = shared;
      if (pair === undefined) throw "NATIVE_MESSAGE_PORT_UNMATERIALIZED";
      return side === 0 ? pair.first : pair.second;
    }
    function isSideOwned(side: number): boolean {
      return side === 0 ? owned0 : owned1;
    }
    function setSideOwned(side: number, value: boolean): void {
      if (side === 0) owned0 = value;
      else owned1 = value;
    }
    function isSideClosed(side: number): boolean {
      return side === 0 ? closed0 : closed1;
    }
    function setSideClosed(side: number, value: boolean): void {
      if (side === 0) closed0 = value;
      else closed1 = value;
    }
    function getWatch(side: number): LocalWatch | undefined {
      return side === 0 ? watch0 : watch1;
    }
    function setWatch(side: number, value: LocalWatch | undefined): void {
      if (side === 0) watch0 = value;
      else watch1 = value;
    }
    function getPassive(side: number): PeerCloseObserver | undefined {
      return side === 0 ? passive0 : passive1;
    }
    function setPassive(
      side: number,
      value: PeerCloseObserver | undefined,
    ): void {
      if (side === 0) passive0 = value;
      else passive1 = value;
    }
    function hasQueued(side: number): boolean {
      if (side === 0) {
        const q0 = queue0;
        return q0 !== undefined && cursor0 < q0.length;
      }
      const q1 = queue1;
      return q1 !== undefined && cursor1 < q1.length;
    }
    function enqueueFor(
      recipientSide: number,
      entry: NativeAgentPacketEntry,
    ): void {
      if (recipientSide === 0) {
        const q0 = queue0;
        if (q0 === undefined) {
          const created: NativeAgentPacketEntry[] = [entry];
          queue0 = created;
        } else q0.push(entry);
      } else {
        const q1 = queue1;
        if (q1 === undefined) {
          const created: NativeAgentPacketEntry[] = [entry];
          queue1 = created;
        } else q1.push(entry);
      }
    }
    function shiftFrom(side: number): NativeAgentPacketEntry | undefined {
      if (side === 0) {
        const q0 = queue0;
        if (q0 === undefined || cursor0 >= q0.length) return undefined;
        const entry = q0[cursor0];
        cursor0++;
        if (cursor0 === q0.length) {
          q0.length = 0;
          cursor0 = 0;
        }
        return entry;
      }
      const q1 = queue1;
      if (q1 === undefined || cursor1 >= q1.length) return undefined;
      const entry = q1[cursor1];
      cursor1++;
      if (cursor1 === q1.length) {
        q1.length = 0;
        cursor1 = 0;
      }
      return entry;
    }
    function migrateQueue(
      sender: NativeMessagePort,
      queue: NativeAgentPacketEntry[] | undefined,
      start: number,
    ): void {
      if (queue === undefined) return;
      for (let i = start; i < queue.length; i++) {
        const entry = queue[i];
        if (entry === undefined) continue;
        const copied = sender.allocate(entry.used);
        copyPacketPayload(entry.packet, copied, entry.used);
        if (!sender.send(copied, entry.used)) sender.release(copied);
        releaseLocalPacket(entry.packet);
      }
      queue.length = 0;
    }
    function upgradeWatch(
      side: number,
      target: NativeMessagePort,
      localWatch: LocalWatch | undefined,
      passive: PeerCloseObserver | undefined,
    ): void {
      if (localWatch !== undefined && localWatch.active) {
        localWatch.upgrade(target);
      } else if (passive !== undefined) {
        setPassive(side, undefined);
        target.observePeerClose(passive.onClose);
      }
    }
    function materialize(): NativeMessagePortPair {
      const existing = shared;
      if (existing !== undefined) return existing;
      const pair = createSharedPair();
      shared = pair;
      const start0 = cursor0;
      const start1 = cursor1;
      cursor0 = 0;
      cursor1 = 0;
      migrateQueue(pair.first, queue1, start1);
      migrateQueue(pair.second, queue0, start0);
      if (closed0) pair.first.close();
      if (closed1) pair.second.close();
      if (!closed0 && owned0) upgradeWatch(0, pair.first, watch0, passive0);
      if (!closed1 && owned1) upgradeWatch(1, pair.second, watch1, passive1);
      return pair;
    }
    function makeLocalPort(side: number): NativeMessagePort {
      const peerSide = 1 - side;
      return {
        allocate: (payload): NativeAgentPacket => {
          if (shared !== undefined) return sharedSide(side).allocate(payload);
          if (!isSideOwned(side)) throw new Error("message port is closed");
          const packet = ensureLocalProducer().allocate(payload);
          if (packet === undefined)
            throw new Error("message port packet allocation failed");
          recordLocalBase(packet.base);
          return packet;
        },
        release: (packet): void => {
          if (takeLocalBase(packet.base)) {
            releaseLocalPacket(packet);
            return;
          }
          if (shared !== undefined) {
            sharedSide(side).release(packet);
            return;
          }
          releaseLocalPacket(packet);
        },
        send: (packet, used, commit): boolean => {
          if (shared !== undefined) {
            if (hasLocalBase(packet.base)) {
              const target = sharedSide(side);
              if (!target.isOpen()) return false;
              const copied = target.allocate(used);
              copyPacketPayload(packet, copied, used);
              const sent = target.send(copied, used, commit);
              if (!sent) target.release(copied);
              else {
                takeLocalBase(packet.base);
                releaseLocalPacket(packet);
              }
              return sent;
            }
            return sharedSide(side).send(packet, used, commit);
          }
          if (!isSideOwned(side)) return false;
          if (commit !== undefined) commit();
          if (shared !== undefined) {
            const target = sharedSide(side);
            if (!target.isOpen()) return false;
            const copied = target.allocate(used);
            copyPacketPayload(packet, copied, used);
            const sent = target.send(copied, used);
            if (!sent) target.release(copied);
            else {
              takeLocalBase(packet.base);
              releaseLocalPacket(packet);
            }
            return sent;
          }
          if (!isSideOwned(side) || isSideClosed(peerSide)) return false;
          takeLocalBase(packet.base);
          enqueueFor(peerSide, { packet, used });
          const peerWatch = getWatch(peerSide);
          if (peerWatch !== undefined && peerWatch.active) peerWatch.schedule();
          return true;
        },
        take: (): NativeAgentPacketEntry | undefined => {
          if (shared !== undefined) return sharedSide(side).take();
          if (!isSideOwned(side)) return undefined;
          if (getWatch(side) !== undefined)
            throw new Error("message port is already watched");
          const entry = shiftFrom(side);
          if (entry === undefined && isSideClosed(peerSide)) {
            const observer = getPassive(side);
            if (observer !== undefined) {
              setPassive(side, undefined);
              observer.onClose();
            }
          }
          return entry;
        },
        isOpen: (): boolean =>
          shared !== undefined ? sharedSide(side).isOpen() : isSideOwned(side),
        channelId: (): number => {
          if (shared !== undefined) return sharedSide(side).channelId();
          return isSideOwned(side) ? localId : 0;
        },
        observePeerClose: (peerClose): void => {
          if (shared !== undefined) {
            sharedSide(side).observePeerClose(peerClose);
            return;
          }
          if (!isSideOwned(side) || getWatch(side) !== undefined) return;
          setPassive(side, { onClose: peerClose });
          if (isSideClosed(peerSide) && !hasQueued(side)) {
            setPassive(side, undefined);
            peerClose();
          }
        },
        watch: (message, peerClose): EventLoopHandle => {
          if (shared !== undefined)
            return sharedSide(side).watch(message, peerClose);
          if (!isSideOwned(side)) throw new Error("message port is closed");
          if (getWatch(side) !== undefined)
            throw new Error("message port is already watched");
          setPassive(side, undefined);
          let scheduled: boolean = false;
          let active: boolean = true;
          let referenced: boolean = true;
          let loopRef: EventLoopHandle | undefined = reactor.loop.retain();
          let sharedHandle: EventLoopHandle | undefined;
          let watchEntry: LocalWatch | undefined;
          function stopWatch(): void {
            if (!active) return;
            active = false;
            const sh = sharedHandle;
            if (sh !== undefined) {
              sh.close();
              sharedHandle = undefined;
            }
            const ref = loopRef;
            if (ref !== undefined) {
              ref.close();
              loopRef = undefined;
            }
            if (watchEntry !== undefined && getWatch(side) === watchEntry)
              setWatch(side, undefined);
          }
          const deliver = (): void => {
            scheduled = false;
            if (!active || shared !== undefined || !isSideOwned(side)) return;
            let delivered = 0;
            try {
              for (;;) {
                const entry = shiftFrom(side);
                if (entry === undefined) {
                  if (shared !== undefined || !isSideOwned(side)) return;
                  if (isSideClosed(peerSide)) {
                    stopWatch();
                    peerClose();
                  }
                  return;
                }
                message(entry);
                if (!active || shared !== undefined || !isSideOwned(side))
                  return;
                if (++delivered === deliveriesPerTask) {
                  schedule();
                  return;
                }
                reactor.loop.checkpointWithin();
                if (!active || shared !== undefined) return;
              }
            } catch (error) {
              if (typeof error !== "function" && !(isAbort?.() === true))
                schedule();
              throw error;
            }
          };
          function schedule(): void {
            if (!active || scheduled || shared !== undefined) return;
            scheduled = true;
            reactor.loop.enqueueIO(deliver);
          }
          const handle: EventLoopHandle = {
            kind: "handle",
            ref: (): EventLoopHandle => {
              if (!active) return handle;
              referenced = true;
              if (watchEntry !== undefined) watchEntry.referenced = true;
              const sh = sharedHandle;
              if (sh !== undefined) {
                sh.ref();
                return handle;
              }
              if (loopRef === undefined) loopRef = reactor.loop.retain();
              return handle;
            },
            unref: (): EventLoopHandle => {
              if (!active) return handle;
              referenced = false;
              if (watchEntry !== undefined) watchEntry.referenced = false;
              const sh = sharedHandle;
              if (sh !== undefined) {
                sh.unref();
                return handle;
              }
              const ref = loopRef;
              if (ref !== undefined) {
                ref.close();
                loopRef = undefined;
              }
              return handle;
            },
            hasRef: (): boolean => {
              if (!active) return false;
              const sh = sharedHandle;
              if (sh !== undefined) return sh.hasRef();
              return referenced;
            },
            close: stopWatch,
          };
          const createdWatch: LocalWatch = {
            message,
            peerClose,
            handle,
            active: true,
            referenced: true,
            loopRef: undefined,
            sharedHandle: undefined,
            schedule,
            upgrade: (target: NativeMessagePort): void => {
              if (!active) return;
              const ref = loopRef;
              if (ref !== undefined) {
                ref.close();
                loopRef = undefined;
              }
              const real = target.watch(message, peerClose);
              if (referenced) real.ref();
              else real.unref();
              sharedHandle = real;
              setWatch(side, undefined);
            },
          };
          watchEntry = createdWatch;
          setWatch(side, createdWatch);
          if (hasQueued(side) || isSideClosed(peerSide)) schedule();
          return handle;
        },
        inspect: (): NativeMessagePortGrant | undefined => {
          if (shared !== undefined) return sharedSide(side).inspect();
          if (!isSideOwned(side)) return undefined;
          return (
            side === 0 ? materialize().first : materialize().second
          ).inspect();
        },
        transfer: (): NativeMessagePortGrant => {
          if (shared !== undefined) return sharedSide(side).transfer();
          if (!isSideOwned(side)) throw new Error("message port is closed");
          const real = side === 0 ? materialize().first : materialize().second;
          setSideOwned(side, false);
          return real.transfer();
        },
        close: (): void => {
          if (shared !== undefined) {
            sharedSide(side).close();
            return;
          }
          if (!isSideOwned(side)) return;
          setSideOwned(side, false);
          setSideClosed(side, true);
          setPassive(side, undefined);
          const ownWatch = getWatch(side);
          if (ownWatch !== undefined) ownWatch.handle.close();
          const q0 = queue0;
          const q1 = queue1;
          if (side === 0 && q0 !== undefined) {
            const start = cursor0;
            cursor0 = q0.length;
            try {
              for (let i = start; i < q0.length; i++) {
                const entry = q0[i];
                if (entry !== undefined) disposeLocalEntry(entry);
              }
            } finally {
              q0.length = 0;
              cursor0 = 0;
            }
          } else if (side === 1 && q1 !== undefined) {
            const start = cursor1;
            cursor1 = q1.length;
            try {
              for (let i = start; i < q1.length; i++) {
                const entry = q1[i];
                if (entry !== undefined) disposeLocalEntry(entry);
              }
            } finally {
              q1.length = 0;
              cursor1 = 0;
            }
          }
          if (isSideOwned(peerSide)) {
            const peerWatch = getWatch(peerSide);
            if (peerWatch !== undefined && peerWatch.active)
              peerWatch.schedule();
            else if (!hasQueued(peerSide)) {
              const peerObserver = getPassive(peerSide);
              if (peerObserver !== undefined) {
                setPassive(peerSide, undefined);
                peerObserver.onClose();
              }
            }
          }
        },
      };
    }
    return {
      first: makeLocalPort(0),
      second: makeLocalPort(1),
    };
  }
  return {
    create: createLocalPair,
    adopt: (grant): NativeMessagePort => {
      const pair = registry(grant.base);
      const local = endpoint(grant.side);
      const owned = port(grant);
      lock(pair);
      try {
        ensureLease(pair, local, grant.generation, IN_FLIGHT);
        write(pair, local + STATE, OWNED);
      } finally {
        unlock(pair);
      }
      return owned;
    },
    discard: (grant): void => {
      const pair = registry(grant.base);
      releaseEndpoint(
        grant,
        IN_FLIGHT,
        mailbox(pair, endpoint(grant.side)),
        undefined,
        0,
        pair,
      );
    },
    close: (): void => {
      const prod = localProducer;
      if (prod !== undefined) {
        prod.close();
        localProducer = undefined;
      }
      const mb = localMailbox;
      if (mb !== undefined) {
        const base = mb.registry.base;
        localMailbox = undefined;
        releaseMailbox(base);
      }
    },
  };
}
