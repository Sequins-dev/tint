import {
  createEventLoop,
  type EventLoop,
  type EventLoopHandle,
} from "./event-loop.ts";
import { createKeyIndex } from "@tint/foundation/collections/key-index";

/** Owner-thread readiness. Tokens identify a registration even if its file
 * descriptor is later reused. Token zero is reserved for the control wake. */
export interface NativeReactor {
  /** Scalar control grant for producers. Stop all producers before close. */
  readonly control: number;
  /** The caller owns the nonblocking descriptor. Interest bits are read (1)
   * and write (2). Poll also reports EOF (4), error (8), and hangup (16). */
  register(fd: number, token: number, interest: number): void;
  unregister(fd: number, interest: number): void;
  /** Optional incremental interest update that keeps `token` stable across
   * interest flips (`previous` is the currently registered mask, `next` is the
   * desired mask). */
  update?(fd: number, token: number, previous: number, next: number): void;
  /** Relative milliseconds, or Infinity. publish only enqueues owner work. */
  poll(timeout: number, publish: (token: number, mask: number) => void): void;
  close(): void;
}

export interface ReactorEventLoopOptions {
  createReactor(): NativeReactor;
  now(): number;
  drainMicrotasks(): void;
  processRejections?(): boolean;
  /** Ingest raw records and enqueue turns. No user callback runs here. */
  onWake(): void;
  stopRequested?(): boolean;
  /** Advisory idle memory-reduction hook invoked right before blocking when
   * no ready work or shared-memory idle source woke the loop. */
  onIdle?(): void;
  /** Optional process-start monotonic timestamp captured before realm init. */
  startTime?: number;
}

/** Work that arrives through shared memory, such as a message queue, which
 * the loop polls for a short while before it blocks: a reply to a message
 * this loop just handled usually arrives sooner than the owner would be
 * woken, and producers skip their wake while the owner is armed. */
export interface ReactorIdleSource {
  /** Before blocking: whether to take part, after advertising that the
   * owner is awake. Only a source with recent work arms. */
  arm(): boolean;
  /** While spinning: a cheap check for work. */
  ready(): boolean;
  /** After spinning, decided under the producers' lock: schedule queued
   * work and return true, or stop advertising and return false. */
  settle(): boolean;
}

export interface DescriptorWatch extends EventLoopHandle {
  update(mask: number): void;
}

export interface ReactorTimingMilestones {
  readonly timeOriginMonotonic: number;
  readonly nodeStart: number;
  readonly v8Start: number;
  readonly environment: number;
  readonly bootstrapComplete: number;
  readonly loopStart: number;
  readonly loopExit: number;
}

export interface ReactorUvMetrics {
  readonly loopCount: number;
  readonly events: number;
  readonly eventsWaiting: number;
}

export interface ReactorEventLoop {
  readonly loop: EventLoop;
  /** The owner grants the wake descriptor only while its reactor is live. */
  wakeTarget(): number;
  watchReadable(fd: number, callback: () => void): EventLoopHandle;
  watchFD(
    fd: number,
    mask: number,
    callback: (mask: number) => void,
  ): DescriptorWatch;
  /** Poll `source` before blocking until the returned function runs. */
  pollWhileIdle(source: ReactorIdleSource): () => void;
  timingMilestones(): ReactorTimingMilestones;
  uvMetrics(): ReactorUvMetrics;
  markEnvironment(): void;
  markBootstrapComplete(): void;
  close(): void;
}

/** How long a loop polls its idle sources before it blocks: longer than a
 * round trip to another isolate, short against a blocked wait. */
const idleSpinMilliseconds = 0.05;
/** The longest a loop that keeps finding shared-memory work goes without
 * checking its descriptors. */
const readinessMilliseconds = 1;
/** Minimum blocking poll timeout (ms) before running the advisory idle memory
 * reducer, so short timers (e.g. 1–35ms) and active socket inactivity timeouts
 * are never stalled behind a stop-the-world major collection. */
const idleReduceMinimumTimeoutMs = 50;

interface ReadWatch {
  readonly fd: number;
  readonly token: number;
  readonly callback: (mask: number) => void;
  readonly reference: EventLoopHandle;
  registered: number;
  desired: number;
  pending: boolean;
  closed: boolean;
}

export function createReactorEventLoop(
  options: ReactorEventLoopOptions,
): ReactorEventLoop {
  const timeOriginMonotonic = options.startTime ?? options.now();
  const nodeStartTime = timeOriginMonotonic;
  let reactor: NativeReactor | undefined;
  let closed = false;
  let nextToken = 1;
  let activeWatches = 0;
  let readyCount = 0;
  let uvLoopCount = 0;
  let uvEvents = 0;
  let uvEventsWaiting = 0;
  let environmentTime = -1;
  let bootstrapCompleteTime = -1;
  let loopStartTime = -1;
  let loopExitTime = -1;
  const reads = createKeyIndex<number, ReadWatch>((token): number => token);
  const pendingUpdates: ReadWatch[] = [];
  const readyWatches: (ReadWatch | undefined)[] = [];
  const readyMasks: number[] = [];
  let readyHead = 0;
  let idleSources: ReactorIdleSource[] = [];
  // The sources armed for the current idle poll, reused across polls.
  const armed: ReactorIdleSource[] = [];
  // When the loop last polled its descriptors.
  let polled = 0;
  /** Polls the idle sources that arm for up to `limit` milliseconds, then
   * settles them; whether that scheduled work, so the loop must not block. */
  function pollIdleSources(limit: number): boolean {
    armed.length = 0;
    for (const source of idleSources) if (source.arm()) armed.push(source);
    if (armed.length === 0) return false;
    const deadline = options.now() + Math.min(limit, idleSpinMilliseconds);
    let found = false;
    while (!found && options.now() < deadline)
      for (const source of armed)
        if (source.ready()) {
          found = true;
          break;
        }
    let scheduled = false;
    for (const source of armed) if (source.settle()) scheduled = true;
    armed.length = 0;
    return scheduled;
  }
  /** The poll timeout once the idle sources had their turn: zero when they
   * scheduled work, else what remains of `timeout`; undefined when work is
   * scheduled and the descriptors were checked within the readiness
   * interval, so a steady stream of shared-memory work does not pay a
   * system call per message. */
  function idleWait(timeout: number): number | undefined {
    const started = options.now();
    if (pollIdleSources(timeout))
      return started - polled < readinessMilliseconds ? undefined : 0;
    return timeout === Infinity
      ? timeout
      : Math.max(0, timeout - (options.now() - started));
  }
  const descriptors = createKeyIndex<number, boolean>((fd): number => fd);
  const processWatches = createKeyIndex<number, boolean>((pid): number => pid);
  const signalWatches = createKeyIndex<number, boolean>((sig): number => sig);
  const vnodeWatches = createKeyIndex<number, boolean>((fd): number => fd);
  function activeReactor(): NativeReactor {
    if (closed) throw new Error("event loop is closed");
    const existing = reactor;
    if (existing !== undefined) return existing;
    const created = options.createReactor();
    reactor = created;
    return created;
  }
  function flushPending(): void {
    const count = pendingUpdates.length;
    if (count === 0) return;
    const active = reactor;
    const update = active?.update;
    let i = 0;
    try {
      if (update !== undefined) {
        for (; i < count; i++) {
          const entry = pendingUpdates[i];
          if (entry === undefined) continue;
          entry.pending = false;
          if (entry.closed || entry.desired === entry.registered) continue;
          const previous = entry.registered;
          const next = entry.desired;
          update(entry.fd, entry.token, previous, next);
          entry.registered = next;
        }
      }
    } finally {
      for (; i < count; i++) {
        const entry = pendingUpdates[i];
        if (entry !== undefined) entry.pending = false;
      }
      pendingUpdates.length = 0;
    }
  }
  const dispatchReady = (): void => {
    const idx = readyHead;
    readyHead = idx + 1;
    const watch = readyWatches[idx];
    const mask = readyMasks[idx] ?? 0;
    readyWatches[idx] = undefined;
    if (readyHead >= readyWatches.length) {
      readyWatches.length = 0;
      readyMasks.length = 0;
      readyHead = 0;
    }
    if (uvEventsWaiting > 0) uvEventsWaiting--;
    if (watch === undefined || watch.closed || watch.desired === 0) return;
    if ((mask & (watch.desired | 4 | 8 | 16)) === 0) return;
    watch.callback(mask);
  };
  const onToken = (token: number, mask: number): void => {
    readyCount++;
    uvEvents++;
    if (token === 0) {
      options.onWake();
      return;
    }
    const watch = reads.get(token);
    if (watch !== undefined) {
      uvEventsWaiting++;
      readyWatches.push(watch);
      readyMasks.push(mask);
      innerLoop.enqueueIO(dispatchReady);
    }
  };
  const v8StartTime = options.now();
  const innerLoop: EventLoop = createEventLoop({
    now: (): number => options.now(),
    drainMicrotasks: (): void => options.drainMicrotasks(),
    processRejections: (): boolean => {
      const fn = options.processRejections;
      return fn !== undefined && fn();
    },
    stopRequested: (): boolean => {
      const requested = options.stopRequested;
      return requested !== undefined && requested();
    },
    poll: (timeout): void => {
      if (closed) throw new Error("event loop is closed");
      uvLoopCount++;
      if (reactor === undefined && timeout === 0) return;
      const wait =
        timeout !== 0 && idleSources.length !== 0 ? idleWait(timeout) : timeout;
      if (wait === undefined) return;
      flushPending();
      let pollWait = wait;
      const onIdle = options.onIdle;
      if (onIdle !== undefined && pollWait >= idleReduceMinimumTimeoutMs) {
        // Probe already-ready descriptors non-blockingly first so active I/O
        // (e.g. loopback UDP/TCP replies) is never stalled behind an idle GC.
        const existing = reactor;
        if (existing !== undefined && activeWatches > 0) {
          readyCount = 0;
          polled = options.now();
          existing.poll(0, onToken);
          if (readyCount !== 0) return;
        }
        const beforeIdle = options.now();
        onIdle();
        if (pollWait !== Infinity)
          pollWait = Math.max(0, pollWait - (options.now() - beforeIdle));
      }
      polled = options.now();
      activeReactor().poll(pollWait, onToken);
    },
  });
  const loop: EventLoop = {
    monotonicTime: innerLoop.monotonicTime,
    idleTime: innerLoop.idleTime,
    nextTick: innerLoop.nextTick,
    enqueuePending: innerLoop.enqueuePending,
    enqueueIO: innerLoop.enqueueIO,
    enqueueClose: innerLoop.enqueueClose,
    retain: innerLoop.retain,
    setImmediate: innerLoop.setImmediate,
    clearImmediate: innerLoop.clearImmediate,
    setTimeout: innerLoop.setTimeout,
    scheduleDeadline: innerLoop.scheduleDeadline,
    clearTimeout: innerLoop.clearTimeout,
    setInterval: innerLoop.setInterval,
    clearInterval: innerLoop.clearInterval,
    scheduleTimeoutRecord: innerLoop.scheduleTimeoutRecord,
    scheduleIntervalRecord: innerLoop.scheduleIntervalRecord,
    scheduleImmediateRecord: innerLoop.scheduleImmediateRecord,
    scheduleTimeoutTag: innerLoop.scheduleTimeoutTag,
    scheduleIntervalTag: innerLoop.scheduleIntervalTag,
    scheduleImmediateTag: innerLoop.scheduleImmediateTag,
    refTimerRecord: innerLoop.refTimerRecord,
    unrefTimerRecord: innerLoop.unrefTimerRecord,
    refreshTimerRecord: innerLoop.refreshTimerRecord,
    closeTimerRecord: innerLoop.closeTimerRecord,
    releaseTimerRecord: innerLoop.releaseTimerRecord,
    refImmediateRecord: innerLoop.refImmediateRecord,
    unrefImmediateRecord: innerLoop.unrefImmediateRecord,
    closeImmediateRecord: innerLoop.closeImmediateRecord,
    releaseImmediateRecord: innerLoop.releaseImmediateRecord,
    scheduleCompactTimeout: innerLoop.scheduleCompactTimeout,
    scheduleCompactInterval: innerLoop.scheduleCompactInterval,
    refCompactTimer: innerLoop.refCompactTimer,
    unrefCompactTimer: innerLoop.unrefCompactTimer,
    refreshCompactTimer: innerLoop.refreshCompactTimer,
    isCompactTimerInHeap: innerLoop.isCompactTimerInHeap,
    closeCompactTimer: innerLoop.closeCompactTimer,
    releaseCompactTimer: innerLoop.releaseCompactTimer,
    checkpoint: innerLoop.checkpoint,
    checkpointWithin: innerLoop.checkpointWithin,
    isAlive: innerLoop.isAlive,
    run: (entry): void => {
      if (loopStartTime < 0) loopStartTime = options.now();
      loopExitTime = -1;
      try {
        innerLoop.run(entry);
      } finally {
        loopExitTime = options.now();
      }
    },
  };

  const closeReadWatch = (watch: ReadWatch, _token: number): void => {
    watch.closed = true;
    watch.pending = false;
    watch.reference.close();
  };
  function generation(): number {
    if (nextToken > 4294967295)
      throw new RangeError("readiness token space exhausted");
    return nextToken++;
  }
  function watchFD(
    fd: number,
    mask: number,
    callback: (mask: number) => void,
  ): DescriptorWatch {
    if (!Number.isInteger(fd) || fd < 0 || fd > 2147483647)
      throw new RangeError("invalid file descriptor");
    const table =
      mask === 32
        ? processWatches
        : mask === 64
          ? signalWatches
          : mask === 128
            ? vnodeWatches
            : descriptors;
    if (table.has(fd)) throw new Error("file descriptor is already watched");
    const active = activeReactor();
    const initialToken = generation();
    if (mask !== 0) active.register(fd, initialToken, mask);
    table.set(fd, true);
    const reference = loop.retain();
    let entry: ReadWatch = {
      fd,
      token: initialToken,
      callback,
      reference,
      registered: mask,
      desired: mask,
      pending: false,
      closed: false,
    };
    reads.set(entry.token, entry);
    activeWatches++;
    const watch: DescriptorWatch = {
      kind: "handle",
      ref: (): EventLoopHandle => {
        reference.ref();
        return watch;
      },
      unref: (): EventLoopHandle => {
        reference.unref();
        return watch;
      },
      hasRef: (): boolean => reference.hasRef(),
      update: (next): void => {
        if (entry.closed || next === entry.desired) return;
        if (active.update !== undefined) {
          entry.desired = next;
          if (!entry.pending) {
            entry.pending = true;
            pendingUpdates.push(entry);
          }
          return;
        }
        // Fallback for reactors without incremental update(): rotate token.
        const replacement = generation();
        if (entry.registered !== 0) active.unregister(fd, entry.registered);
        entry.closed = true;
        reads.delete(entry.token);
        const nextEntry: ReadWatch = {
          fd,
          token: replacement,
          callback,
          reference,
          registered: 0,
          desired: next,
          pending: false,
          closed: false,
        };
        entry = nextEntry;
        reads.set(replacement, nextEntry);
        if (next !== 0) active.register(fd, replacement, next);
        nextEntry.registered = next;
      },
      close: (): void => {
        if (entry.closed) return;
        entry.closed = true;
        reads.delete(entry.token);
        activeWatches--;
        table.delete(fd);
        reference.close();
        if (entry.registered !== 0) {
          const current = entry.registered;
          entry.registered = 0;
          entry.desired = 0;
          active.unregister(fd, current);
        } else {
          entry.desired = 0;
        }
      },
    };
    return watch;
  }
  return {
    loop,
    wakeTarget: (): number => activeReactor().control,
    pollWhileIdle: (source): (() => void) => {
      idleSources.push(source);
      return (): void => {
        const index = idleSources.indexOf(source);
        if (index < 0) return;
        for (let i = index + 1; i < idleSources.length; i++) {
          const next = idleSources[i];
          if (next !== undefined) idleSources[i - 1] = next;
        }
        idleSources.pop();
      };
    },
    watchReadable: (fd, callback): EventLoopHandle =>
      watchFD(fd, 1, (_mask): void => callback()),
    watchFD,
    timingMilestones: (): ReactorTimingMilestones => ({
      timeOriginMonotonic,
      nodeStart: nodeStartTime,
      v8Start: v8StartTime,
      environment: environmentTime,
      bootstrapComplete: bootstrapCompleteTime,
      loopStart: loopStartTime,
      loopExit: loopExitTime,
    }),
    uvMetrics: (): ReactorUvMetrics => ({
      loopCount: uvLoopCount,
      events: uvEvents,
      eventsWaiting: uvEventsWaiting,
    }),
    markEnvironment: (): void => {
      if (environmentTime < 0) environmentTime = options.now();
    },
    markBootstrapComplete: (): void => {
      if (bootstrapCompleteTime < 0) bootstrapCompleteTime = options.now();
    },
    close: (): void => {
      if (closed) return;
      closed = true;
      const active = reactor;
      if (active !== undefined) active.close();
      reactor = undefined;
      reads.forEach(closeReadWatch);
      reads.clear();
      pendingUpdates.length = 0;
      readyWatches.length = 0;
      readyMasks.length = 0;
      readyHead = 0;
      activeWatches = 0;
      descriptors.clear();
      processWatches.clear();
      signalWatches.clear();
      vnodeWatches.clear();
    },
  };
}
