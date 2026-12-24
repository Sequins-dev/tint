import { createJobQueue, drainJobs, enqueueJob } from "@tint/js-runtime/jobs";

type Callback = () => void;
type TagCallback = (tag: number) => void;
type Entry = "callback" | "microtask";
type HandleKind = "timeout" | "immediate" | "handle";

/** One isolate owns every callback and calls every method. poll may enqueue
 * readiness and inbox callbacks, but may not run user code. Infinity means
 * an indefinite wait. A host can defer allocating its reactor until needed. */
export interface EventLoopHost {
  now(): number;
  poll(timeoutMilliseconds: number): void;
  drainMicrotasks(): void;
  /** Process pending unhandled promise rejections after nextTicks and
   * microtasks are drained. Returns true when any rejection events ran so
   * the checkpoint drains newly queued ticks/microtasks. */
  processRejections?(): boolean;
  /** Once requested, the isolate may finish its current callback or host
   * microtask drain and must then leave the loop. */
  stopRequested?(): boolean;
  /** Called right before blocking with no ready work (`timeoutMilliseconds > 0`)
   * so the runtime can run an advisory idle memory reduction. */
  onIdle?(timeoutMilliseconds: number): void;
}

export interface EventLoopHandle {
  readonly kind: HandleKind;
  ref(): EventLoopHandle;
  unref(): EventLoopHandle;
  hasRef(): boolean;
  close(): void;
}

/** Zero-closure timer record owned by the event loop heap. Used by hot JS timer
 * globals to avoid allocating a 4-closure EventLoopHandle per timer and to
 * refresh deadlines in place without reallocation. */
export interface EventLoopTimerRecord {
  repeat: boolean;
  delay: number;
  callback: Callback | undefined;
  dispatch: TagCallback | undefined;
  tag: number;
  deadline: number;
  sequence: number;
  index: number;
  active: boolean;
  referenced: boolean;
}

/** Zero-closure immediate record queued in the check phase. */
export interface EventLoopImmediateRecord {
  callback: Callback | undefined;
  dispatch: TagCallback | undefined;
  tag: number;
  active: boolean;
  referenced: boolean;
}

export interface EventLoop {
  monotonicTime(): number;
  idleTime(): number;
  nextTick(callback: Callback): void;
  enqueuePending(callback: Callback): void;
  enqueueIO(callback: Callback): void;
  enqueueClose(callback: Callback): void;
  retain(): EventLoopHandle;
  setImmediate(callback: Callback): EventLoopHandle;
  clearImmediate(handle: EventLoopHandle | undefined): void;
  setTimeout(callback: Callback, delay?: number): EventLoopHandle;
  /** Schedule an internal, finite deadline on the host's monotonic clock. */
  scheduleDeadline(callback: Callback, deadline: number): EventLoopHandle;
  clearTimeout(handle: EventLoopHandle | undefined): void;
  setInterval(callback: Callback, delay?: number): EventLoopHandle;
  clearInterval(handle: EventLoopHandle | undefined): void;
  /** Lightweight closure-free timer/immediate operations for realm globals. */
  scheduleTimeoutRecord(
    callback: Callback,
    delay: number | undefined,
  ): EventLoopTimerRecord;
  scheduleIntervalRecord(
    callback: Callback,
    delay: number | undefined,
  ): EventLoopTimerRecord;
  scheduleImmediateRecord(callback: Callback): EventLoopImmediateRecord;
  scheduleTimeoutTag(
    dispatch: TagCallback,
    tag: number,
    delay: number | undefined,
  ): EventLoopTimerRecord;
  scheduleIntervalTag(
    dispatch: TagCallback,
    tag: number,
    delay: number | undefined,
  ): EventLoopTimerRecord;
  scheduleImmediateTag(
    dispatch: TagCallback,
    tag: number,
  ): EventLoopImmediateRecord;
  refTimerRecord(timer: EventLoopTimerRecord): void;
  unrefTimerRecord(timer: EventLoopTimerRecord): void;
  refreshTimerRecord(timer: EventLoopTimerRecord): boolean;
  closeTimerRecord(timer: EventLoopTimerRecord): void;
  /** Close a timer record and return it to the loop's bounded free pool.
   * Callers must drop all references to `timer` after calling this. */
  releaseTimerRecord(timer: EventLoopTimerRecord): void;
  refImmediateRecord(item: EventLoopImmediateRecord): void;
  unrefImmediateRecord(item: EventLoopImmediateRecord): void;
  closeImmediateRecord(item: EventLoopImmediateRecord): void;
  /** Close an immediate record and return it to the loop's bounded free pool.
   * Callers must drop all references to `item` after calling this. */
  releaseImmediateRecord(item: EventLoopImmediateRecord): void;
  /** Compact typed-array timer operations (zero managed object allocations or
   * remembered-set pointer scans per timer). Returns a positive timer ID. */
  scheduleCompactTimeout(
    dispatch: TagCallback,
    tag: number,
    delay: number | undefined,
  ): number;
  scheduleCompactInterval(
    dispatch: TagCallback,
    tag: number,
    delay: number | undefined,
  ): number;
  refCompactTimer(id: number): void;
  unrefCompactTimer(id: number): void;
  refreshCompactTimer(id: number): boolean;
  isCompactTimerInHeap(id: number): boolean;
  closeCompactTimer(id: number): void;
  releaseCompactTimer(id: number): void;
  checkpoint(entry: Entry): void;
  /** From inside a running callback: the checkpoint its return would run.
   * A callback that delivers several events runs it between them, as
   * Node's per-callback scope does. */
  checkpointWithin(): void;
  isAlive(): boolean;
  run(entry: Entry): void;
}

interface Phase {
  readonly callbacks: Callback[];
  next: number;
}

interface ImmediatePhase {
  readonly items: EventLoopImmediateRecord[];
  next: number;
}

function createPhase(): Phase {
  return { callbacks: [], next: 0 };
}

function timerDelay(delay: number | undefined): number {
  if (delay === undefined || !(delay >= 1 && delay <= 2147483647)) return 1;
  return Math.trunc(delay);
}

function earlier(a: EventLoopTimerRecord, b: EventLoopTimerRecord): boolean {
  return (
    a.deadline < b.deadline ||
    (a.deadline === b.deadline && a.sequence < b.sequence)
  );
}

const compactFlagActive = 1;
const compactFlagReferenced = 2;
const compactFlagRepeat = 4;
const compactFlagHasDispatch = 8;
const compactFlagReleased = 16;

export function createEventLoop(host: EventLoopHost): EventLoop {
  const ticks = createJobQueue<undefined>();
  const pending = createPhase();
  const io = createPhase();
  const check: ImmediatePhase = { items: [], next: 0 };
  const close = createPhase();
  const timers: EventLoopTimerRecord[] = [];
  const freeTimerRecords: EventLoopTimerRecord[] = [];
  let firingTimer: EventLoopTimerRecord | undefined;
  let firingTimerReleased = false;

  // Compact primitive timer min-heap backed by typed arrays (zero pointer slots
  // or write barriers per timer mutation). Slot 0 is unused; IDs start at 1.
  const compactDispatchers: TagCallback[] = [];
  let lastCompactDispatch: TagCallback | undefined;
  let lastCompactDispatchId = 0;
  let compactCap = 0;
  let compactCount = 1;
  let compactDeadline = new Float64Array(0);
  let compactSequence = new Float64Array(0);
  let compactDelay = new Int32Array(0);
  let compactTag = new Int32Array(0);
  let compactHeapPos = new Int32Array(0);
  let compactFlags = new Uint8Array(0);
  let compactDispatchId = new Uint8Array(0);
  let compactHeap = new Int32Array(0);
  let compactHeapSize = 0;
  let compactActiveCount = 0;
  let compactFree = new Int32Array(0);
  let compactFreeCount = 0;
  let firingCompactId = 0;
  let firingCompactReleased = false;

  let nextSequence = 0;
  let refs = 0;
  let running = false;
  let lastTime = 0;
  let idleTime = 0;

  function stopped(): boolean {
    const requested = host.stopRequested;
    return requested !== undefined && requested();
  }

  function now(): number {
    const time = host.now();
    if (!Number.isFinite(time) || time < lastTime)
      throw "EVENT_LOOP_MONOTONIC_CLOCK";
    lastTime = time;
    return time;
  }

  function timerAt(index: number): EventLoopTimerRecord {
    const timer = timers[index];
    if (timer === undefined) throw "EVENT_LOOP_TIMER_HEAP";
    return timer;
  }
  function place(index: number, timer: EventLoopTimerRecord): void {
    timers[index] = timer;
    timer.index = index;
  }
  function siftUp(index: number, timer: EventLoopTimerRecord): void {
    while (index > 0) {
      const parent = (index - 1) >> 1;
      const candidate = timerAt(parent);
      if (!earlier(timer, candidate)) break;
      place(index, candidate);
      index = parent;
    }
    place(index, timer);
  }
  function siftDown(index: number, timer: EventLoopTimerRecord): void {
    while (index * 2 + 1 < timers.length) {
      let child = index * 2 + 1;
      let candidate = timerAt(child);
      const right = timers[child + 1];
      if (right !== undefined && earlier(right, candidate)) {
        child++;
        candidate = right;
      }
      if (!earlier(candidate, timer)) break;
      place(index, candidate);
      index = child;
    }
    place(index, timer);
  }
  function siftAt(index: number, timer: EventLoopTimerRecord): void {
    if (index > 0) {
      const parent = timers[(index - 1) >> 1];
      if (parent !== undefined && earlier(timer, parent)) {
        siftUp(index, timer);
        return;
      }
    }
    siftDown(index, timer);
  }
  function push(timer: EventLoopTimerRecord, deadline: number): void {
    timer.deadline = deadline;
    timer.sequence = nextSequence++;
    const index = timers.length;
    timers.push(timer);
    siftUp(index, timer);
  }
  function remove(timer: EventLoopTimerRecord): void {
    const index = timer.index;
    if (index < 0) return;
    const last = timers.pop();
    timer.index = -1;
    if (last === undefined) throw "EVENT_LOOP_TIMER_HEAP";
    if (last === timer) return;
    siftAt(index, last);
  }

  function registerCompactDispatcher(dispatch: TagCallback): number {
    if (dispatch === lastCompactDispatch) return lastCompactDispatchId;
    for (let i = 0; i < compactDispatchers.length; i++) {
      if (compactDispatchers[i] === dispatch) {
        lastCompactDispatch = dispatch;
        lastCompactDispatchId = i;
        return i;
      }
    }
    const idx = compactDispatchers.length;
    if (idx > 255) throw "EVENT_LOOP_COMPACT_DISPATCHERS";
    compactDispatchers.push(dispatch);
    lastCompactDispatch = dispatch;
    lastCompactDispatchId = idx;
    return idx;
  }

  function compactEnsureCapacity(needed: number): void {
    if (needed <= compactCap) return;
    let nextCap = compactCap === 0 ? 64 : compactCap * 2;
    while (nextCap < needed) nextCap *= 2;
    const nextDeadline = new Float64Array(nextCap);
    const nextSequenceArr = new Float64Array(nextCap);
    const nextDelay = new Int32Array(nextCap);
    const nextTag = new Int32Array(nextCap);
    const nextHeapPos = new Int32Array(nextCap);
    const nextFlags = new Uint8Array(nextCap);
    const nextDispatchId = new Uint8Array(nextCap);
    const nextHeap = new Int32Array(nextCap);
    const nextFree = new Int32Array(nextCap);
    for (let i = 0; i < compactCount; i++) {
      nextDeadline[i] = compactDeadline[i] ?? 0;
      nextSequenceArr[i] = compactSequence[i] ?? 0;
      nextDelay[i] = compactDelay[i] ?? 0;
      nextTag[i] = compactTag[i] ?? 0;
      nextHeapPos[i] = compactHeapPos[i] ?? -1;
      nextFlags[i] = compactFlags[i] ?? 0;
      nextDispatchId[i] = compactDispatchId[i] ?? 0;
    }
    for (let i = 0; i < compactHeapSize; i++) nextHeap[i] = compactHeap[i] ?? 0;
    for (let i = 0; i < compactFreeCount; i++)
      nextFree[i] = compactFree[i] ?? 0;
    compactDeadline = nextDeadline;
    compactSequence = nextSequenceArr;
    compactDelay = nextDelay;
    compactTag = nextTag;
    compactHeapPos = nextHeapPos;
    compactFlags = nextFlags;
    compactDispatchId = nextDispatchId;
    compactHeap = nextHeap;
    compactFree = nextFree;
    compactCap = nextCap;
  }

  function compactEarlier(a: number, b: number): boolean {
    const da = compactDeadline[a] ?? 0;
    const db = compactDeadline[b] ?? 0;
    return (
      da < db ||
      (da === db && (compactSequence[a] ?? 0) < (compactSequence[b] ?? 0))
    );
  }
  function compactPlace(pos: number, id: number): void {
    compactHeap[pos] = id;
    compactHeapPos[id] = pos;
  }
  function compactSiftUp(pos: number, id: number): void {
    while (pos > 0) {
      const parent = (pos - 1) >> 1;
      const candidate = compactHeap[parent] ?? 0;
      if (!compactEarlier(id, candidate)) break;
      compactPlace(pos, candidate);
      pos = parent;
    }
    compactPlace(pos, id);
  }
  function compactSiftDown(pos: number, id: number): void {
    while (pos * 2 + 1 < compactHeapSize) {
      let child = pos * 2 + 1;
      let candidate = compactHeap[child] ?? 0;
      if (child + 1 < compactHeapSize) {
        const right = compactHeap[child + 1] ?? 0;
        if (compactEarlier(right, candidate)) {
          child++;
          candidate = right;
        }
      }
      if (!compactEarlier(candidate, id)) break;
      compactPlace(pos, candidate);
      pos = child;
    }
    compactPlace(pos, id);
  }
  function compactSiftAt(pos: number, id: number): void {
    if (pos > 0) {
      const parent = compactHeap[(pos - 1) >> 1] ?? 0;
      if (compactEarlier(id, parent)) {
        compactSiftUp(pos, id);
        return;
      }
    }
    compactSiftDown(pos, id);
  }
  function compactPruneIfEmpty(): void {
    for (let i = 0; i < compactHeapSize; i++) {
      const id = compactHeap[i] ?? 0;
      compactHeapPos[id] = -1;
      if (
        ((compactFlags[id] ?? 0) & compactFlagReleased) !== 0 &&
        compactFreeCount < compactCap
      ) {
        compactFlags[id] = 0;
        compactFree[compactFreeCount++] = id;
      }
    }
    compactHeapSize = 0;
  }
  function compactSweepDead(): void {
    let write = 0;
    for (let i = 0; i < compactHeapSize; i++) {
      const id = compactHeap[i] ?? 0;
      const flags = compactFlags[id] ?? 0;
      if ((flags & compactFlagActive) !== 0) {
        compactHeap[write] = id;
        compactHeapPos[id] = write;
        write++;
      } else {
        compactHeapPos[id] = -1;
        if (
          (flags & compactFlagReleased) !== 0 &&
          compactFreeCount < compactCap
        ) {
          compactFlags[id] = 0;
          compactFree[compactFreeCount++] = id;
        }
      }
    }
    compactHeapSize = write;
    for (let i = (compactHeapSize >> 1) - 1; i >= 0; i--) {
      const id = compactHeap[i] ?? 0;
      compactSiftDown(i, id);
    }
  }
  function compactPeekActive(): number {
    while (compactHeapSize > 0) {
      const top = compactHeap[0] ?? 0;
      const flags = compactFlags[top] ?? 0;
      if ((flags & compactFlagActive) !== 0) return top;
      compactRemove(top);
      if (
        (flags & compactFlagReleased) !== 0 &&
        compactFreeCount < compactCap
      ) {
        compactFlags[top] = 0;
        compactFree[compactFreeCount++] = top;
      }
    }
    return 0;
  }
  function compactPush(id: number, deadline: number): void {
    if (compactHeapSize >= compactCap && compactActiveCount < compactHeapSize)
      compactSweepDead();
    if (compactHeapSize >= compactCap)
      compactEnsureCapacity(compactHeapSize + 1);
    compactDeadline[id] = deadline;
    compactSequence[id] = nextSequence++;
    const pos = compactHeapSize++;
    compactActiveCount++;
    compactSiftUp(pos, id);
  }
  function compactRemove(id: number): void {
    const pos = compactHeapPos[id] ?? -1;
    if (pos < 0) return;
    const last = compactHeap[--compactHeapSize] ?? 0;
    compactHeapPos[id] = -1;
    if (last === id) return;
    compactSiftAt(pos, last);
  }

  function scheduleCompactTimer(
    dispatch: TagCallback,
    tag: number,
    delay: number,
    repeat: boolean,
  ): number {
    const dispatchIdx = registerCompactDispatcher(dispatch);
    if (
      compactFreeCount === 0 &&
      compactCount >= compactCap &&
      compactHeapSize > compactActiveCount
    ) {
      compactSweepDead();
    }
    let id: number;
    if (compactFreeCount > 0) {
      id = compactFree[--compactFreeCount] ?? 0;
    } else {
      id = compactCount++;
      if (compactCount > compactCap) compactEnsureCapacity(compactCount);
    }
    refs++;
    compactDelay[id] = delay;
    compactTag[id] = tag;
    compactHeapPos[id] = -1;
    compactDispatchId[id] = dispatchIdx;
    compactFlags[id] =
      compactFlagActive |
      compactFlagReferenced |
      compactFlagHasDispatch |
      (repeat ? compactFlagRepeat : 0);
    compactPush(id, now() + delay);
    return id;
  }
  function refCompactTimer(id: number): void {
    if (id <= 0 || id >= compactCount) return;
    const flags = compactFlags[id] ?? 0;
    if ((flags & compactFlagReferenced) === 0) {
      compactFlags[id] = flags | compactFlagReferenced;
      if ((flags & compactFlagActive) !== 0) refs++;
    }
  }
  function unrefCompactTimer(id: number): void {
    if (id <= 0 || id >= compactCount) return;
    const flags = compactFlags[id] ?? 0;
    if ((flags & compactFlagReferenced) !== 0) {
      compactFlags[id] = flags & ~compactFlagReferenced;
      if ((flags & compactFlagActive) !== 0) refs--;
    }
  }
  function closeCompactTimer(id: number): void {
    if (id <= 0 || id >= compactCount) return;
    const flags = compactFlags[id] ?? 0;
    compactTag[id] = 0;
    compactFlags[id] = flags & ~(compactFlagHasDispatch | compactFlagActive);
    if ((flags & compactFlagActive) === 0) return;
    if ((flags & compactFlagReferenced) !== 0) refs--;
    if ((compactHeapPos[id] ?? -1) >= 0) {
      compactActiveCount--;
      if (compactActiveCount === 0) compactPruneIfEmpty();
    }
  }
  function releaseCompactTimer(id: number): void {
    if (id <= 0 || id >= compactCount) return;
    closeCompactTimer(id);
    if (id === firingCompactId) {
      firingCompactReleased = true;
      return;
    }
    if ((compactHeapPos[id] ?? -1) >= 0) {
      compactFlags[id] = (compactFlags[id] ?? 0) | compactFlagReleased;
      return;
    }
    if (compactFreeCount < compactCap) compactFree[compactFreeCount++] = id;
  }
  function refreshCompactTimer(id: number): boolean {
    if (id <= 0 || id >= compactCount) return false;
    const flags = compactFlags[id] ?? 0;
    if ((flags & compactFlagHasDispatch) === 0) return false;
    const deadline = now() + (compactDelay[id] ?? 1);
    const pos = compactHeapPos[id] ?? -1;
    if (pos >= 0) {
      if ((flags & compactFlagActive) === 0) {
        compactFlags[id] = flags | compactFlagActive;
        if ((flags & compactFlagReferenced) !== 0) refs++;
        compactActiveCount++;
      }
      compactDeadline[id] = deadline;
      compactSequence[id] = nextSequence++;
      if (compactHeapSize > 1) compactSiftAt(pos, id);
    } else {
      if ((flags & compactFlagActive) === 0) {
        compactFlags[id] = flags | compactFlagActive;
        if ((flags & compactFlagReferenced) !== 0) refs++;
      }
      compactPush(id, deadline);
    }
    return true;
  }
  function isCompactTimerInHeap(id: number): boolean {
    if (id <= 0 || id >= compactCount) return false;
    return (
      (compactHeapPos[id] ?? -1) >= 0 &&
      ((compactFlags[id] ?? 0) & compactFlagActive) !== 0
    );
  }

  function createTimerRecord(
    callback: Callback | undefined,
    dispatch: TagCallback | undefined,
    tag: number,
    delay: number,
    repeat: boolean,
    deadline: number,
  ): EventLoopTimerRecord {
    refs++;
    const reused = freeTimerRecords.pop();
    const timer: EventLoopTimerRecord =
      reused !== undefined
        ? reused
        : {
            repeat,
            delay,
            callback,
            dispatch,
            tag,
            deadline: 0,
            sequence: 0,
            index: -1,
            active: true,
            referenced: true,
          };
    if (reused !== undefined) {
      timer.repeat = repeat;
      timer.delay = delay;
      timer.callback = callback;
      timer.dispatch = dispatch;
      timer.tag = tag;
      timer.index = -1;
      timer.active = true;
      timer.referenced = true;
    }
    push(timer, deadline);
    return timer;
  }
  function refTimerRecord(timer: EventLoopTimerRecord): void {
    if (!timer.referenced) {
      timer.referenced = true;
      if (timer.active) refs++;
    }
  }
  function unrefTimerRecord(timer: EventLoopTimerRecord): void {
    if (timer.referenced) {
      timer.referenced = false;
      if (timer.active) refs--;
    }
  }
  function closeTimerRecord(timer: EventLoopTimerRecord): void {
    timer.callback = undefined;
    timer.dispatch = undefined;
    timer.tag = 0;
    if (!timer.active) return;
    timer.active = false;
    if (timer.referenced) refs--;
    remove(timer);
  }
  function releaseTimerRecord(timer: EventLoopTimerRecord): void {
    closeTimerRecord(timer);
    if (timer === firingTimer) {
      firingTimerReleased = true;
      return;
    }
    if (freeTimerRecords.length < 256) freeTimerRecords.push(timer);
  }
  function refreshTimerRecord(timer: EventLoopTimerRecord): boolean {
    if (timer.callback === undefined && timer.dispatch === undefined)
      return false;
    const deadline = now() + timer.delay;
    if (timer.index >= 0) {
      timer.deadline = deadline;
      timer.sequence = nextSequence++;
      if (timers.length > 1) siftAt(timer.index, timer);
    } else {
      if (!timer.active) {
        timer.active = true;
        if (timer.referenced) refs++;
      }
      push(timer, deadline);
    }
    return true;
  }

  function createImmediateRecord(
    callback: Callback | undefined,
    dispatch: TagCallback | undefined,
    tag: number,
  ): EventLoopImmediateRecord {
    refs++;
    const item: EventLoopImmediateRecord = {
      callback,
      dispatch,
      tag,
      active: true,
      referenced: true,
    };
    check.items.push(item);
    return item;
  }
  function refImmediateRecord(item: EventLoopImmediateRecord): void {
    if (!item.referenced && item.active) {
      item.referenced = true;
      refs++;
    }
  }
  function unrefImmediateRecord(item: EventLoopImmediateRecord): void {
    if (item.referenced) {
      item.referenced = false;
      if (item.active) refs--;
    }
  }
  function closeImmediateRecord(item: EventLoopImmediateRecord): void {
    if (!item.active) return;
    item.active = false;
    if (item.referenced) refs--;
    item.callback = undefined;
    item.dispatch = undefined;
    item.tag = 0;
  }
  function releaseImmediateRecord(item: EventLoopImmediateRecord): void {
    closeImmediateRecord(item);
  }

  function timerHandle(timer: EventLoopTimerRecord): EventLoopHandle {
    const handle: EventLoopHandle = {
      kind: "timeout",
      ref: (): EventLoopHandle => {
        refTimerRecord(timer);
        return handle;
      },
      unref: (): EventLoopHandle => {
        unrefTimerRecord(timer);
        return handle;
      },
      hasRef: (): boolean => timer.referenced,
      close: (): void => {
        closeTimerRecord(timer);
      },
    };
    return handle;
  }
  function immediateHandle(item: EventLoopImmediateRecord): EventLoopHandle {
    const handle: EventLoopHandle = {
      kind: "immediate",
      ref: (): EventLoopHandle => {
        refImmediateRecord(item);
        return handle;
      },
      unref: (): EventLoopHandle => {
        unrefImmediateRecord(item);
        return handle;
      },
      hasRef: (): boolean => item.referenced && item.active,
      close: (): void => {
        closeImmediateRecord(item);
      },
    };
    return handle;
  }
  function retainHandle(): EventLoopHandle {
    let active = true;
    let referenced = true;
    refs++;
    const handle: EventLoopHandle = {
      kind: "handle",
      ref: (): EventLoopHandle => {
        if (!referenced && active) {
          referenced = true;
          refs++;
        }
        return handle;
      },
      unref: (): EventLoopHandle => {
        if (referenced) {
          referenced = false;
          if (active) refs--;
        }
        return handle;
      },
      hasRef: (): boolean => referenced && active,
      close: (): void => {
        if (!active) return;
        active = false;
        if (referenced) refs--;
      },
    };
    return handle;
  }

  function clearTimeout(handle: EventLoopHandle | undefined): void {
    if (handle !== undefined && handle.kind === "timeout") handle.close();
  }

  const runTick = (callback: Callback, _context: undefined): void => {
    if (!stopped()) callback();
  };

  function checkpoint(entry: Entry): void {
    if (stopped()) return;
    if (entry === "microtask") {
      host.drainMicrotasks();
      if (stopped()) return;
    }
    const rejections = host.processRejections;
    if (ticks.size === 0) {
      host.drainMicrotasks();
      if (stopped()) return;
      if (ticks.size === 0) {
        if (rejections === undefined || !rejections()) return;
        if (stopped()) return;
      }
    }
    for (;;) {
      if (ticks.size !== 0) {
        drainJobs<undefined>(ticks, runTick);
        if (stopped()) return;
      }
      host.drainMicrotasks();
      if (stopped()) return;
      if (ticks.size !== 0) continue;
      if (rejections === undefined || !rejections()) return;
      if (stopped()) return;
    }
  }

  function runTimers(): void {
    const cutoff = now();
    while (!stopped()) {
      const legacy = timers[0];
      const compactId = compactPeekActive();
      if (legacy === undefined && compactId === 0) return;
      let useCompact = false;
      if (legacy === undefined) {
        useCompact = true;
      } else if (compactId !== 0) {
        const cd = compactDeadline[compactId] ?? 0;
        const ld = legacy.deadline;
        useCompact =
          cd < ld ||
          (cd === ld && (compactSequence[compactId] ?? 0) < legacy.sequence);
      }
      if (useCompact) {
        const deadline = compactDeadline[compactId] ?? 0;
        if (deadline > cutoff) return;
        const flags = compactFlags[compactId] ?? 0;
        const repeat = (flags & compactFlagRepeat) !== 0;
        const dispatch = compactDispatchers[compactDispatchId[compactId] ?? 0];
        const tag = compactTag[compactId] ?? 0;
        if (dispatch === undefined) throw "EVENT_LOOP_TIMER_HEAP";
        const started = repeat ? now() : cutoff;
        compactRemove(compactId);
        compactActiveCount--;
        firingCompactId = compactId;
        firingCompactReleased = false;
        try {
          dispatch(tag);
        } finally {
          const released = firingCompactReleased;
          firingCompactId = 0;
          firingCompactReleased = false;
          const postFlags = compactFlags[compactId] ?? 0;
          if (!repeat) {
            if (
              (compactHeapPos[compactId] ?? -1) < 0 &&
              (postFlags & compactFlagActive) !== 0
            ) {
              compactFlags[compactId] = postFlags & ~compactFlagActive;
              if ((postFlags & compactFlagReferenced) !== 0) refs--;
            }
          } else if (
            (postFlags & compactFlagActive) !== 0 &&
            (compactHeapPos[compactId] ?? -1) < 0 &&
            (postFlags & compactFlagHasDispatch) !== 0
          ) {
            compactPush(compactId, started + (compactDelay[compactId] ?? 1));
          }
          if (released && compactFreeCount < compactCap)
            compactFree[compactFreeCount++] = compactId;
        }
        checkpoint("callback");
        continue;
      }
      if (legacy === undefined || legacy.deadline > cutoff) return;
      const timer = legacy;
      const callback = timer.callback;
      const dispatch = timer.dispatch;
      const tag = timer.tag;
      if (callback === undefined && dispatch === undefined)
        throw "EVENT_LOOP_TIMER_HEAP";
      // Repeating timers measure from callback start and run at most once
      // per phase. The cutoff is fixed even if the callback runs for a while.
      const started = timer.repeat ? now() : cutoff;
      remove(timer);
      firingTimer = timer;
      firingTimerReleased = false;
      try {
        if (dispatch !== undefined) dispatch(tag);
        else if (callback !== undefined) callback();
      } finally {
        const released = firingTimerReleased;
        firingTimer = undefined;
        firingTimerReleased = false;
        if (!timer.repeat) {
          // Keep active if the callback refreshed this timer back into the heap.
          if (timer.index < 0 && timer.active) {
            timer.active = false;
            if (timer.referenced) refs--;
          }
        } else if (
          timer.active &&
          timer.index < 0 &&
          (timer.callback !== undefined || timer.dispatch !== undefined)
        )
          push(timer, started + timer.delay);
        if (released && freeTimerRecords.length < 256)
          freeTimerRecords.push(timer);
      }
      checkpoint("callback");
    }
  }
  function hasQueued(phase: Phase): boolean {
    return phase.next < phase.callbacks.length;
  }
  function runPhase(phase: Phase): void {
    const end = phase.callbacks.length;
    try {
      while (phase.next < end && !stopped()) {
        const callback = phase.callbacks[phase.next++];
        if (callback === undefined) throw "EVENT_LOOP_PHASE_QUEUE";
        callback();
        checkpoint("callback");
      }
    } finally {
      const remaining = phase.callbacks.length - phase.next;
      if (remaining <= 0) phase.callbacks.length = 0;
      else if (phase.next > 0) {
        for (let i = 0; i < remaining; i++) {
          const item = phase.callbacks[phase.next + i];
          if (item !== undefined) phase.callbacks[i] = item;
        }
        phase.callbacks.length = remaining;
      }
      phase.next = 0;
    }
  }
  function runImmediates(): void {
    const end = check.items.length;
    try {
      while (check.next < end && !stopped()) {
        const item = check.items[check.next++];
        if (item === undefined) throw "EVENT_LOOP_PHASE_QUEUE";
        const callback = item.callback;
        const dispatch = item.dispatch;
        const tag = item.tag;
        if (callback === undefined && dispatch === undefined) continue;
        closeImmediateRecord(item);
        if (dispatch !== undefined) dispatch(tag);
        else if (callback !== undefined) callback();
        checkpoint("callback");
      }
    } finally {
      const remaining = check.items.length - check.next;
      if (remaining <= 0) check.items.length = 0;
      else if (check.next > 0) {
        for (let i = 0; i < remaining; i++) {
          const item = check.items[check.next + i];
          if (item !== undefined) check.items[i] = item;
        }
        check.items.length = remaining;
      }
      check.next = 0;
    }
  }
  function hasReady(): boolean {
    return hasQueued(pending) || hasQueued(io) || hasQueued(close);
  }
  function alive(): boolean {
    return refs > 0 || hasReady();
  }
  function enter(): void {
    if (running) throw "EVENT_LOOP_REENTRANCY";
    running = true;
  }
  function nextTimerDeadline(): number {
    let earliest = Infinity;
    const legacy = timers[0];
    if (legacy !== undefined && legacy.deadline < earliest)
      earliest = legacy.deadline;
    const compactId = compactPeekActive();
    if (compactId !== 0) {
      const d = compactDeadline[compactId] ?? Infinity;
      if (d < earliest) earliest = d;
    }
    return earliest;
  }
  function run(entry: Entry): void {
    enter();
    try {
      checkpoint(entry);
      if (!stopped() && alive() && (timers.length > 0 || compactHeapSize > 0))
        runTimers();
      while (!stopped() && alive()) {
        runPhase(pending);
        if (stopped()) return;
        const earliest = nextTimerDeadline();
        const timeout =
          refs === 0 || hasReady() || check.next < check.items.length
            ? 0
            : earliest === Infinity
              ? Infinity
              : Math.max(0, earliest - now());
        if (timeout === 0) host.poll(timeout);
        else {
          let wait = timeout;
          const onIdle = host.onIdle;
          if (onIdle !== undefined) {
            const beforeIdle = now();
            onIdle(wait);
            if (wait !== Infinity)
              wait = Math.max(0, wait - (now() - beforeIdle));
          }
          const before = now();
          try {
            host.poll(wait);
          } finally {
            idleTime += now() - before;
          }
        }
        runPhase(io);
        runImmediates();
        runPhase(close);
        if (timers.length > 0 || compactHeapSize > 0) runTimers();
      }
    } finally {
      running = false;
    }
  }

  return {
    monotonicTime: now,
    idleTime: (): number => idleTime,
    nextTick: (callback): void =>
      enqueueJob<undefined>(ticks, callback, undefined),
    enqueuePending: (callback): void => {
      pending.callbacks.push(callback);
    },
    enqueueIO: (callback): void => {
      io.callbacks.push(callback);
    },
    enqueueClose: (callback): void => {
      close.callbacks.push(callback);
    },
    retain: retainHandle,
    setImmediate: (callback): EventLoopHandle =>
      immediateHandle(createImmediateRecord(callback, undefined, 0)),
    clearImmediate: (handle): void => {
      if (handle !== undefined && handle.kind === "immediate") handle.close();
    },
    setTimeout: (callback, delay): EventLoopHandle => {
      const ms = timerDelay(delay);
      return timerHandle(
        createTimerRecord(callback, undefined, 0, ms, false, now() + ms),
      );
    },
    scheduleDeadline: (callback, deadline): EventLoopHandle =>
      timerHandle(
        createTimerRecord(callback, undefined, 0, 0, false, deadline),
      ),
    clearTimeout,
    setInterval: (callback, delay): EventLoopHandle => {
      const interval = timerDelay(delay);
      return timerHandle(
        createTimerRecord(
          callback,
          undefined,
          0,
          interval,
          true,
          now() + interval,
        ),
      );
    },
    clearInterval: clearTimeout,
    scheduleTimeoutRecord: (callback, delay): EventLoopTimerRecord => {
      const ms = timerDelay(delay);
      return createTimerRecord(callback, undefined, 0, ms, false, now() + ms);
    },
    scheduleIntervalRecord: (callback, delay): EventLoopTimerRecord => {
      const interval = timerDelay(delay);
      return createTimerRecord(
        callback,
        undefined,
        0,
        interval,
        true,
        now() + interval,
      );
    },
    scheduleImmediateRecord: (callback): EventLoopImmediateRecord =>
      createImmediateRecord(callback, undefined, 0),
    scheduleTimeoutTag: (dispatch, tag, delay): EventLoopTimerRecord => {
      const ms = timerDelay(delay);
      return createTimerRecord(undefined, dispatch, tag, ms, false, now() + ms);
    },
    scheduleIntervalTag: (dispatch, tag, delay): EventLoopTimerRecord => {
      const interval = timerDelay(delay);
      return createTimerRecord(
        undefined,
        dispatch,
        tag,
        interval,
        true,
        now() + interval,
      );
    },
    scheduleImmediateTag: (dispatch, tag): EventLoopImmediateRecord =>
      createImmediateRecord(undefined, dispatch, tag),
    refTimerRecord,
    unrefTimerRecord,
    refreshTimerRecord,
    closeTimerRecord,
    releaseTimerRecord,
    refImmediateRecord,
    unrefImmediateRecord,
    closeImmediateRecord,
    releaseImmediateRecord,
    scheduleCompactTimeout: (dispatch, tag, delay): number =>
      scheduleCompactTimer(dispatch, tag, timerDelay(delay), false),
    scheduleCompactInterval: (dispatch, tag, delay): number =>
      scheduleCompactTimer(dispatch, tag, timerDelay(delay), true),
    refCompactTimer,
    unrefCompactTimer,
    refreshCompactTimer,
    isCompactTimerInHeap,
    closeCompactTimer,
    releaseCompactTimer,
    checkpoint: (entry): void => {
      enter();
      try {
        checkpoint(entry);
      } finally {
        running = false;
      }
    },
    checkpointWithin: (): void => {
      if (!running) throw "EVENT_LOOP_NOT_RUNNING";
      checkpoint("callback");
    },
    isAlive: (): boolean =>
      alive() || ticks.size > 0 || check.next < check.items.length,
    run,
  };
}
