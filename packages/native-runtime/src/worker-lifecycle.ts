import {
  nativeThreadExitReadOffset,
  nativeThreadExitWriteOffset,
  nativeWorkerFailureCodeOffset,
  nativeWorkerFailureOutOfMemory,
  nativeWorkerStopObserved,
  nativeWorkerStopRequested,
  nativeWorkerStopStateOffset,
  nativeWorkerWaitTicketOffset,
  nativeWorkerStackBytesOffset,
  nativeWorkerHeapBytesOffset,
  nativeWorkerYoungBytesOffset,
} from "@tint/abi/host";
import type {
  SharedBlockWaiting,
  SharedResult,
  SharedWaitRegistration,
  SharedWaitState,
} from "@tint/js-runtime/bytes/shared";
import {
  createNativeAgentMailbox,
  attachNativeAgentMailbox,
} from "./agent-messages.ts";
import type { EventLoopHandle } from "./event-loop.ts";
import type { ReactorEventLoop } from "./event-loop-reactor.ts";
import {
  integer,
  compareNumber,
  readNumber,
  writeNumber,
  type NativeSharedMemoryHost,
  type NativeSharedBlockRegistry,
} from "./shared-memory-host.ts";
import {
  attachNativeWaitRegistry,
  type NativeWaiterParkingHost,
  type NativeWaitRegistry,
} from "./shared-waiters.ts";
import type {
  NativeMessagePort,
  NativeMessagePortGrant,
  NativeMessagePorts,
} from "./worker-ports.ts";
export {
  createNativeMessagePorts,
  type NativeMessagePort,
  type NativeMessagePortGrant,
  type NativeMessagePortPair,
  type NativeMessagePorts,
} from "./worker-ports.ts";
export {
  nativeAgentPacketHeader,
  type NativeAgentPacket,
  type NativeAgentPacketEntry,
} from "./agent-messages.ts";
export {
  nativePacketMemory,
  type NativePacketMemory,
} from "./packet-memory.ts";

export interface WorkerExitPipe {
  readonly input: number;
  readonly childOutput: number;
  readonly childReadGuard: number;
}

export interface WorkerControlPipe {
  readonly input: number;
  readonly output: number;
}

export interface NativeWorkerThreadHost {
  readonly entry: number;
  readonly wouldBlock: number;
  /** Both ends are nonblocking. The caller owns all three descriptors. */
  exitPipe(): WorkerExitPipe;
  /** Both ends are nonblocking and remain open until the child has exited. */
  controlPipe(): WorkerControlPipe;
  read(fd: number, bytes: Uint8Array): number;
  write(fd: number, bytes: Uint8Array): number;
  close(fd: number): void;
  start(entry: number, argument: number): number;
  detach(thread: number): number;
}

export interface NativeWorkerMetrics {
  readonly online: boolean;
  readonly loopStartUs: number;
  readonly loopIdleUs: number;
  readonly heapLimitBytes: number;
  readonly heapTotalBytes: number;
  readonly heapUsedBytes: number;
  readonly cpuUserUs: number;
  readonly cpuSystemUs: number;
}

export interface NativeWorkerLifecycle {
  readonly threadId: number;
  ref(): void;
  unref(): void;
  hasRef(): boolean;
  /** Request a stop at a worker turn boundary. Completion is still onExit. */
  requestStop(): void;
  /** True once the worker isolate has entered JS evaluation. */
  isOnline?(): boolean;
  /** Live worker metrics from the shared lifecycle page, or undefined after exit. */
  metrics?(): NativeWorkerMetrics | undefined;
}

export interface NativeWorkerTurnControl {
  /** Borrowed descriptor. Register and unref it to wake the worker's poll. */
  readonly input: number;
  /** Raw address of this worker's lifecycle record (stop state + wait ticket). */
  readonly recordBase: number;
  stopRequested(): boolean;
  /** True once the worker's managed allocator has recorded heap exhaustion. */
  heapExhausted(): boolean;
  readonly waiters: NativeWaitRegistry | undefined;
  readonly engine: NativeWorkerEngineGrant | undefined;
  readonly stackBytes: number;
  readonly heapBytes: number;
  /** Stop is represented by undefined. The caller still consumes its ticket. */
  parkWait(ticket: number, timeout: number): SharedResult<number> | undefined;
  interruptibleWaiting(waiting: SharedBlockWaiting): SharedBlockWaiting;
  /** Claim the parent channel only after the receiver can adopt it. */
  claimParentPort(ports: NativeMessagePorts): NativeMessagePort | undefined;
  /** Record a structured-clone error payload in the lifecycle record. */
  reportSerializedError(bytes: Uint8Array): boolean;
  /** Record ERR_WORKER_UNSERIALIZABLE_ERROR in the lifecycle record. */
  reportUnserializableError(): void;
  /** Publish that this worker isolate is online. */
  markOnline?(): void;
  /** Publish updated event-loop, heap, and CPU metrics to the shared page. */
  publishMetrics?(
    loopStartUs: number,
    loopIdleUs: number,
    heapLimitBytes: number,
    heapTotalBytes: number,
    heapUsedBytes: number,
    cpuUserUs: number,
    cpuSystemUs: number,
  ): void;
}
export interface NativeWorkerEngineGrant {
  readonly sequence: number;
  readonly shared: NativeSharedBlockRegistry;
  /** The shared string arena's control page (shared-strings.ts), or 0. */
  readonly strings: number;
  /** Process-wide coordination hub page (worker-coordination.ts), or 0. */
  readonly coordination?: number;
}

export const workerOutOfMemoryCode = "ERR_WORKER_OUT_OF_MEMORY";
export const workerOutOfMemoryMessage =
  "Worker terminated due to reaching memory limit: JS heap out of memory";
export const workerUnserializableErrorCode = "ERR_WORKER_UNSERIALIZABLE_ERROR";
export const workerUnserializableErrorMessage =
  "Serializing an uncaught exception failed";

export interface NativeWorkerRequest {
  readonly threadId: number;
  readonly moduleId: number;
  /** The owner keeps the wait registry alive until exit. */
  readonly waiters?: NativeWaitRegistry;
  readonly parentPort?: NativeMessagePortGrant;
  readonly stackBytes?: number;
  readonly heapBytes?: number;
  readonly youngBytes?: number;
  readonly engine?: NativeWorkerEngineGrant;
  onUnclaimedParentPort?(grant: NativeMessagePortGrant): void;
  onSerializedError?(bytes: Uint8Array): void;
  onError(message: string, code?: string): void;
  onExit(status: number): void;
}

function clampMetric(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const floored = Math.floor(value);
  return floored > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : floored;
}

const MAPPING_BYTES = 16384;
const MAGIC = 0x54574b31;
const MARKER = 24;
const THREAD_ID = 32;
const MODULE_ID = 40;
const ERROR_QUEUE = 48;
const ENTERED = 56;
const CONTROL_INPUT = 64;
const WAIT_REGISTRY = 80;
const WAIT_REGISTRY_BYTES = 88;
const WAIT_ENGINE = 96;
const WAIT_TICKET = nativeWorkerWaitTicketOffset;
const PARENT_PORT = 112;
const PORT_SIDE = 120;
const PORT_GENERATION = 128;
const ENGINE_SEQUENCE = 152;
const BLOCKS = 160;
const BLOCK_BYTES = 168;
const BLOCK_ENGINE = 176;
const STRINGS = 184;
const FAILURE_CODE = nativeWorkerFailureCodeOffset;
const ERROR_PAYLOAD_BASE = 208;
const ERROR_PAYLOAD_CAPACITY = 216;
const ERROR_PAYLOAD_BYTES = 224;
const LOOP_START_US = 256;
const LOOP_IDLE_US = 264;
const HEAP_LIMIT_BYTES = 272;
const HEAP_TOTAL_BYTES = 280;
const HEAP_USED_BYTES = 288;
const CPU_USER_US = 296;
const CPU_SYSTEM_US = 304;
const ONLINE_FLAG = 312;
const COORDINATION = 320;
const MAX_ERROR_PAYLOAD_BYTES = 64 * 1024 * 1024;
const FAILURE_OUT_OF_MEMORY = nativeWorkerFailureOutOfMemory;
const FAILURE_UNCAUGHT = 2;
const FAILURE_SERIALIZED = 3;
const FAILURE_UNSERIALIZABLE = 4;

/** Launch from the current image. The owner watches a nonblocking exit pipe.
 * Worker code uses its own hosted context and shares only scalar startup data. */
export function startNativeWorker(
  memory: NativeSharedMemoryHost,
  parking: NativeWaiterParkingHost,
  threads: NativeWorkerThreadHost,
  runtime: ReactorEventLoop,
  request: NativeWorkerRequest,
): NativeWorkerLifecycle {
  const { threadId, moduleId } = request;
  if (!integer(threadId) || threadId === 0 || !integer(moduleId))
    throw new RangeError("invalid worker identity");
  const stackBytes = request.stackBytes ?? 0;
  const heapBytes = request.heapBytes ?? 0;
  const youngBytes = request.youngBytes ?? 0;
  if (
    !integer(stackBytes) ||
    stackBytes % 16 !== 0 ||
    !integer(heapBytes) ||
    heapBytes % 16 !== 0 ||
    !integer(youngBytes) ||
    youngBytes % 16 !== 0
  )
    throw new RangeError("invalid worker memory limit");
  if (
    request.parentPort !== undefined &&
    request.onUnclaimedParentPort === undefined
  )
    throw new Error("worker startup port requires an unclaimed-port handler");
  const base = memory.mapMemory(MAPPING_BYTES);
  if (base <= 0) throw new Error("worker startup mapping failed");
  const record = { base, byteLength: MAPPING_BYTES, engineId: base };
  const queue = createNativeAgentMailbox(memory, parking, base);
  if (!queue.ok) {
    memory.unmapMemory(base, MAPPING_BYTES);
    throw new Error("worker error queue allocation failed");
  }
  const errors = queue.value;
  const scratch = new Uint32Array(2);
  const bytes = new Uint8Array(1);
  let pipe: WorkerExitPipe | undefined;
  let control: WorkerControlPipe | undefined;
  let watch: EventLoopHandle | undefined;
  let thread = 0;
  let detachStatus = 0;
  let stopSignalled = false;
  let released = false;

  function release(): void {
    released = true;
    const handle = watch;
    if (handle !== undefined) handle.close();
    const end = pipe;
    if (end !== undefined) {
      threads.close(end.input);
      if (thread === 0) {
        threads.close(end.childOutput);
        threads.close(end.childReadGuard);
      }
    }
    const signals = control;
    if (signals !== undefined) {
      threads.close(signals.input);
      threads.close(signals.output);
    }
    if (
      memory.unmapMemory(errors.registry.base, MAPPING_BYTES) !== 0 ||
      memory.unmapMemory(base, MAPPING_BYTES) !== 0
    )
      throw "NATIVE_WORKER_RELEASE";
  }

  function requestStop(): void {
    if (released || stopSignalled) return;
    const signals = control;
    if (signals === undefined) throw "NATIVE_WORKER_CONTROL_PIPE";
    compareNumber(
      memory,
      record,
      nativeWorkerStopStateOffset,
      0,
      nativeWorkerStopRequested,
      scratch,
    );
    const ticket = readNumber(memory, record, WAIT_TICKET, scratch);
    if (ticket !== 0 && request.waiters !== undefined)
      request.waiters.expire(ticket);
    let count = threads.write(signals.output, bytes);
    while (count === -4) count = threads.write(signals.output, bytes);
    if (count !== 1) throw new Error("worker wake failed: " + String(count));
    stopSignalled = true;
  }
  function finish(fd: number): void {
    let count = threads.read(fd, bytes);
    while (count === -4) count = threads.read(fd, bytes);
    const status = readNumber(memory, record, 0, scratch);
    if (count < 0 || status === 0 || status > 256)
      throw "NATIVE_WORKER_EXIT_RECORD";
    const failure = errors.receive();
    const failureCode = readNumber(memory, record, FAILURE_CODE, scratch);
    const payloadBase = readNumber(memory, record, ERROR_PAYLOAD_BASE, scratch);
    const payloadCapacity = readNumber(
      memory,
      record,
      ERROR_PAYLOAD_CAPACITY,
      scratch,
    );
    const payloadBytes = readNumber(
      memory,
      record,
      ERROR_PAYLOAD_BYTES,
      scratch,
    );
    let serializedError: Uint8Array | undefined = undefined;
    if (payloadBase !== 0 && payloadCapacity > 0) {
      try {
        if (
          failureCode === FAILURE_SERIALIZED &&
          payloadBytes > 0 &&
          payloadBytes <= payloadCapacity
        ) {
          const copy = new Uint8Array(payloadBytes);
          let ok = true;
          for (let i = 0; i < payloadBytes; i++) {
            const value = memory.readSharedUnsigned(
              payloadBase,
              payloadCapacity,
              i,
              1,
              0,
            );
            if (value < 0) {
              ok = false;
              break;
            }
            copy[i] = value;
          }
          if (ok) serializedError = copy;
        }
      } finally {
        if (memory.unmapMemory(payloadBase, payloadCapacity) !== 0)
          throw "NATIVE_WORKER_ERROR_PAYLOAD_RELEASE";
      }
    }
    const entered = readNumber(memory, record, ENTERED, scratch) !== 0;
    const port = request.parentPort;
    const unclaimed =
      port !== undefined &&
      readNumber(memory, record, PARENT_PORT, scratch) !== 0;
    if (detachStatus !== 0) detachStatus = threads.detach(thread);
    release();
    if (unclaimed && port !== undefined) request.onUnclaimedParentPort?.(port);
    if (detachStatus !== 0)
      runtime.loop.enqueuePending((): void =>
        request.onError("worker detach failed: " + String(detachStatus)),
      );
    const deliverSerialized = request.onSerializedError;
    if (failureCode === FAILURE_OUT_OF_MEMORY)
      runtime.loop.enqueuePending((): void =>
        request.onError(workerOutOfMemoryMessage, workerOutOfMemoryCode),
      );
    else if (
      failureCode === FAILURE_SERIALIZED &&
      serializedError !== undefined &&
      deliverSerialized !== undefined
    ) {
      const payload = serializedError;
      runtime.loop.enqueuePending((): void => deliverSerialized(payload));
    } else if (failureCode === FAILURE_SERIALIZED)
      runtime.loop.enqueuePending((): void =>
        request.onError("uncaught worker exception"),
      );
    else if (failureCode === FAILURE_UNSERIALIZABLE)
      runtime.loop.enqueuePending((): void =>
        request.onError(
          workerUnserializableErrorMessage,
          workerUnserializableErrorCode,
        ),
      );
    else if (failure !== undefined)
      runtime.loop.enqueuePending((): void => request.onError(failure));
    else if (failureCode === FAILURE_UNCAUGHT)
      runtime.loop.enqueuePending((): void =>
        request.onError("uncaught worker exception"),
      );
    else if (!entered)
      runtime.loop.enqueuePending((): void =>
        request.onError("worker isolate initialization failed"),
      );
    runtime.loop.enqueuePending((): void => request.onExit(status - 1));
  }

  try {
    const endpoints = threads.exitPipe();
    pipe = endpoints;
    const signals = threads.controlPipe();
    control = signals;
    writeNumber(
      memory,
      record,
      nativeThreadExitWriteOffset,
      endpoints.childOutput,
    );
    writeNumber(
      memory,
      record,
      nativeThreadExitReadOffset,
      endpoints.childReadGuard,
    );
    writeNumber(memory, record, MARKER, MAGIC);
    writeNumber(memory, record, THREAD_ID, threadId);
    writeNumber(memory, record, MODULE_ID, moduleId);
    writeNumber(memory, record, ERROR_QUEUE, errors.registry.base);
    writeNumber(memory, record, CONTROL_INPUT, signals.input);
    writeNumber(memory, record, nativeWorkerStackBytesOffset, stackBytes);
    writeNumber(memory, record, nativeWorkerHeapBytesOffset, heapBytes);
    writeNumber(memory, record, nativeWorkerYoungBytesOffset, youngBytes);
    const engine = request.engine;
    if (engine !== undefined) {
      writeNumber(memory, record, ENGINE_SEQUENCE, engine.sequence);
      writeNumber(memory, record, BLOCKS, engine.shared.base);
      writeNumber(memory, record, BLOCK_BYTES, engine.shared.byteLength);
      writeNumber(memory, record, BLOCK_ENGINE, engine.shared.engineId);
      writeNumber(memory, record, STRINGS, engine.strings);
      writeNumber(memory, record, COORDINATION, engine.coordination ?? 0);
    }
    const port = request.parentPort;
    if (port !== undefined) {
      writeNumber(memory, record, PARENT_PORT, port.base);
      writeNumber(memory, record, PORT_SIDE, port.side);
      writeNumber(memory, record, PORT_GENERATION, port.generation);
    }
    const waiters = request.waiters;
    if (waiters !== undefined) {
      writeNumber(memory, record, WAIT_REGISTRY, waiters.registry.base);
      writeNumber(
        memory,
        record,
        WAIT_REGISTRY_BYTES,
        waiters.registry.byteLength,
      );
      writeNumber(memory, record, WAIT_ENGINE, waiters.registry.engineId);
    }
    const handle = runtime.watchReadable(endpoints.input, (): void =>
      finish(endpoints.input),
    );
    watch = handle;
    const launched = threads.start(threads.entry, base + 1);
    if (launched <= 0)
      throw new Error("worker thread creation failed: " + String(launched));
    thread = launched;
    detachStatus = threads.detach(launched);
    return {
      threadId,
      ref: (): void => {
        handle.ref();
      },
      unref: (): void => {
        handle.unref();
      },
      hasRef: (): boolean => handle.hasRef(),
      requestStop,
      isOnline: (): boolean =>
        !released && readNumber(memory, record, ONLINE_FLAG, scratch) !== 0,
      metrics: (): NativeWorkerMetrics | undefined => {
        if (released) return undefined;
        return {
          online: readNumber(memory, record, ONLINE_FLAG, scratch) !== 0,
          loopStartUs: readNumber(memory, record, LOOP_START_US, scratch),
          loopIdleUs: readNumber(memory, record, LOOP_IDLE_US, scratch),
          heapLimitBytes: readNumber(memory, record, HEAP_LIMIT_BYTES, scratch),
          heapTotalBytes: readNumber(memory, record, HEAP_TOTAL_BYTES, scratch),
          heapUsedBytes: readNumber(memory, record, HEAP_USED_BYTES, scratch),
          cpuUserUs: readNumber(memory, record, CPU_USER_US, scratch),
          cpuSystemUs: readNumber(memory, record, CPU_SYSTEM_US, scratch),
        };
      },
    };
  } catch (error) {
    // Once started, the child owns its pipe duplicates and the record until
    // the exit notification. The watcher still performs the cleanup.
    if (thread === 0) release();
    throw error;
  }
}

/** Invoke an image-local module entry in the newly created context. The app
 * dispatches tagged worker arguments here before running its main module. */
export function runNativeWorker(
  memory: NativeSharedMemoryHost,
  parking: NativeWaiterParkingHost,
  argument: number,
  evaluate: (
    moduleId: number,
    threadId: number,
    control: NativeWorkerTurnControl,
  ) => number,
): number {
  if (!integer(argument) || argument < 2 || argument % 2 !== 1)
    throw "NATIVE_WORKER_ENTRY_ARGUMENT";
  const base = argument - 1;
  const record = { base, byteLength: MAPPING_BYTES, engineId: base };
  const scratch = new Uint32Array(2);
  if (readNumber(memory, record, MARKER, scratch) !== MAGIC) return 70;
  const errors = attachNativeAgentMailbox(memory, parking, {
    base: readNumber(memory, record, ERROR_QUEUE, scratch),
    byteLength: MAPPING_BYTES,
    engineId: base,
  });
  if (!errors.ok) return 70;
  const moduleId = readNumber(memory, record, MODULE_ID, scratch);
  const threadId = readNumber(memory, record, THREAD_ID, scratch);
  function stopRequested(): boolean {
    return (
      readNumber(memory, record, nativeWorkerStopStateOffset, scratch) !== 0
    );
  }
  function heapExhausted(): boolean {
    return (
      readNumber(memory, record, FAILURE_CODE, scratch) ===
      FAILURE_OUT_OF_MEMORY
    );
  }
  let waiters: NativeWaitRegistry | undefined;
  const waitRegistry = readNumber(memory, record, WAIT_REGISTRY, scratch);
  if (waitRegistry !== 0) {
    const attached = attachNativeWaitRegistry(memory, parking, {
      base: waitRegistry,
      byteLength: readNumber(memory, record, WAIT_REGISTRY_BYTES, scratch),
      engineId: readNumber(memory, record, WAIT_ENGINE, scratch),
    });
    if (!attached.ok) return 70;
    waiters = attached.value;
  }
  function parkWait(
    ticket: number,
    timeout: number,
  ): SharedResult<number> | undefined {
    const active = waiters;
    if (active === undefined) throw "NATIVE_WORKER_WAIT_REGISTRY";
    // Publish before testing the stop flag. Either the owner observes this
    // ticket and expires it, or this thread observes stop before parking.
    writeNumber(memory, record, WAIT_TICKET, ticket);
    try {
      if (stopRequested()) return undefined;
      const result = active.park(ticket, timeout);
      return stopRequested() ? undefined : result;
    } finally {
      writeNumber(memory, record, WAIT_TICKET, 0);
    }
  }
  // Script cannot produce a native closure as a thrown value. Its existing
  // engine-abort boundary propagates this marker past JavaScript catches.
  function waitInterrupted(): void {}
  function interruptibleWaiting(
    waiting: SharedBlockWaiting,
  ): SharedBlockWaiting {
    const active = waiters;
    if (active === undefined || waiting.registryId !== active.registry.base)
      throw "NATIVE_WORKER_WAIT_REGISTRY";
    return {
      registryId: active.registry.base,
      register: (
        handle,
        offset,
        width,
        lo,
        hi,
        zero,
      ): SharedResult<SharedWaitRegistration> =>
        waiting.register(handle, offset, width, lo, hi, zero),
      poll: (ticket): SharedResult<SharedWaitState> => {
        const state = waiting.poll(ticket);
        if (stopRequested()) throw waitInterrupted;
        return state;
      },
      order: (ticket): SharedResult<number> => active.order(ticket),
      expire: (ticket): SharedResult<boolean> => waiting.expire(ticket),
      take: (ticket): SharedResult<SharedWaitState> => waiting.take(ticket),
      park: (ticket, timeout): SharedResult<number> => {
        const result = parkWait(ticket, timeout);
        if (result === undefined) throw waitInterrupted;
        return result;
      },
      now: (): number => waiting.now(),
    };
  }
  const sequence = readNumber(memory, record, ENGINE_SEQUENCE, scratch);
  const engine: NativeWorkerEngineGrant | undefined =
    sequence === 0
      ? undefined
      : {
          sequence,
          shared: {
            base: readNumber(memory, record, BLOCKS, scratch),
            byteLength: readNumber(memory, record, BLOCK_BYTES, scratch),
            engineId: readNumber(memory, record, BLOCK_ENGINE, scratch),
          },
          strings: readNumber(memory, record, STRINGS, scratch),
          coordination: readNumber(memory, record, COORDINATION, scratch),
        };
  const control: NativeWorkerTurnControl = {
    input: readNumber(memory, record, CONTROL_INPUT, scratch),
    recordBase: record.base,
    stopRequested,
    heapExhausted,
    waiters,
    engine,
    stackBytes: readNumber(
      memory,
      record,
      nativeWorkerStackBytesOffset,
      scratch,
    ),
    heapBytes: readNumber(memory, record, nativeWorkerHeapBytesOffset, scratch),
    parkWait,
    interruptibleWaiting,
    claimParentPort: (ports): NativeMessagePort | undefined => {
      const base = readNumber(memory, record, PARENT_PORT, scratch);
      if (base === 0) return undefined;
      const adopted = ports.adopt({
        base,
        side: readNumber(memory, record, PORT_SIDE, scratch),
        generation: readNumber(memory, record, PORT_GENERATION, scratch),
      });
      writeNumber(memory, record, PARENT_PORT, 0);
      return adopted;
    },
    reportSerializedError: (payload): boolean => {
      if (readNumber(memory, record, FAILURE_CODE, scratch) !== 0) return false;
      const length = payload.length;
      if (length <= 0 || length > MAX_ERROR_PAYLOAD_BYTES) return false;
      const capacity = Math.ceil(length / MAPPING_BYTES) * MAPPING_BYTES;
      const payloadBase = memory.mapMemory(capacity);
      if (!integer(payloadBase) || payloadBase <= 0 || payloadBase % 8 !== 0)
        return false;
      for (let i = 0; i < length; i++) {
        if (
          memory.writeSharedUnsigned(
            payloadBase,
            capacity,
            i,
            1,
            payload[i] ?? 0,
            0,
          ) !== 0
        ) {
          memory.unmapMemory(payloadBase, capacity);
          return false;
        }
      }
      writeNumber(memory, record, ERROR_PAYLOAD_BASE, payloadBase);
      writeNumber(memory, record, ERROR_PAYLOAD_CAPACITY, capacity);
      writeNumber(memory, record, ERROR_PAYLOAD_BYTES, length);
      writeNumber(memory, record, FAILURE_CODE, FAILURE_SERIALIZED);
      return true;
    },
    reportUnserializableError: (): void => {
      if (readNumber(memory, record, FAILURE_CODE, scratch) !== 0) return;
      writeNumber(memory, record, FAILURE_CODE, FAILURE_UNSERIALIZABLE);
    },
    markOnline: (): void => {
      writeNumber(memory, record, ONLINE_FLAG, 1);
    },
    publishMetrics: (
      loopStartUs: number,
      loopIdleUs: number,
      heapLimitBytes: number,
      heapTotalBytes: number,
      heapUsedBytes: number,
      cpuUserUs: number,
      cpuSystemUs: number,
    ): void => {
      writeNumber(memory, record, LOOP_START_US, clampMetric(loopStartUs));
      writeNumber(memory, record, LOOP_IDLE_US, clampMetric(loopIdleUs));
      writeNumber(
        memory,
        record,
        HEAP_LIMIT_BYTES,
        clampMetric(heapLimitBytes),
      );
      writeNumber(
        memory,
        record,
        HEAP_TOTAL_BYTES,
        clampMetric(heapTotalBytes),
      );
      writeNumber(memory, record, HEAP_USED_BYTES, clampMetric(heapUsedBytes));
      writeNumber(memory, record, CPU_USER_US, clampMetric(cpuUserUs));
      writeNumber(memory, record, CPU_SYSTEM_US, clampMetric(cpuSystemUs));
    },
  };
  writeNumber(memory, record, ENTERED, 1);
  if (stopRequested()) return 1;
  try {
    const status = evaluate(moduleId, threadId, control);
    if (!integer(status) || status > 255) throw "invalid worker exit status";
    return stopRequested() ? 1 : status;
  } catch (error) {
    if (
      error === waitInterrupted ||
      readNumber(memory, record, nativeWorkerStopStateOffset, scratch) ===
        nativeWorkerStopObserved
    )
      return 1;
    // Managed heap exhaustion records FAILURE_OUT_OF_MEMORY directly in the
    // native exit page (and in single-unit tests throws a native closure) so
    // reporting ERR_WORKER_OUT_OF_MEMORY never needs to allocate.
    if (heapExhausted() || typeof error === "function") {
      writeNumber(memory, record, FAILURE_CODE, FAILURE_OUT_OF_MEMORY);
      return 1;
    }
    if (readNumber(memory, record, FAILURE_CODE, scratch) !== 0) return 1;
    const text =
      typeof error === "string" ? error : "uncaught worker exception";
    try {
      if (errors.value.send(text).ok) return 1;
    } catch (sendError) {
      writeNumber(
        memory,
        record,
        FAILURE_CODE,
        heapExhausted() || typeof sendError === "function"
          ? FAILURE_OUT_OF_MEMORY
          : FAILURE_UNCAUGHT,
      );
      return 1;
    }
    writeNumber(memory, record, ENTERED, 0);
    return 70;
  }
}
