import type { SharedBlockService } from "@tint/js-runtime/bytes/shared";
import {
  addWebEventTargetListener,
  arrayLikeValues,
  builtinAccessor,
  builtinFunction,
  builtinFunctionMetadata,
  builtinProperty,
  callObjectValue,
  closeScriptIterator,
  constructObject,
  createArrayFromList,
  createCallableObject,
  createConstructorObject,
  createDataProperty,
  createObject,
  createRuntimeError,
  createScriptMap,
  createSymbolValue,
  createWebCustomEvent,
  createWebMessageEvent,
  deleteScriptMap,
  deserializeWorkerError,
  enqueueScriptJob,
  ensureExoticSlots,
  exoticSlots,
  finishWebEventDispatch,
  getOwnProperty,
  getProperty,
  getScriptIterator,
  getWebEventTargetState,
  hasProperty,
  initWebEventTarget,
  installWebEventIntrinsics,
  isCallableObject,
  newPromiseCapability,
  ownKeys,
  registeredSymbol,
  removeWebEventTargetListener,
  scriptMapGet,
  scriptMapSet,
  scriptPropertyKeyOrder,
  setPrototype,
  stepScriptIterator,
  stringValue,
  viewObjectValue,
  viewSymbolValue,
  wellKnownSymbol,
  type ErrorRealm,
  type ObjectCall,
  type OrdinaryObject,
  type ScriptMap,
  type ScriptPromiseCapability,
  type ScriptPropertyKey,
  type SymbolValue,
  type WebEventListenerEntry,
  type WebEventTargetState,
  objectFlagArrayData,
} from "@tint/js-runtime/objects";
import type { EventLoopHandle } from "../event-loop.ts";
import type { ReactorEventLoop } from "../event-loop-reactor.ts";
import { createNativeWorkerBacking } from "../worker-backing.ts";
import {
  createNativeWorkerMessages,
  type NativeWorkerMessages,
} from "../worker-messages.ts";
import {
  createNativeMessagePorts,
  type NativeMessagePort,
  type NativeMessagePortGrant,
} from "../worker-ports.ts";
import {
  workerUnserializableErrorCode,
  workerUnserializableErrorMessage,
  type NativeAgentPacketEntry,
  type NativeWorkerLifecycle,
  type NativeWorkerMetrics,
  type NativeWorkerThreadHost,
  type NativeWorkerTurnControl,
} from "../worker-lifecycle.ts";
import {
  installWorkerProcessState,
  setWorkerMessageListenerObserver,
  workerEnvSnapshot,
  workerThreadsChannelPublish,
} from "./scheduling.ts";
import {
  attachWorkerCoordination,
  type SharedLockInfo,
  type WorkerCoordination,
} from "../worker-coordination.ts";
import type { NativeSharedMemoryHost } from "../shared-memory-host.ts";
import type { NativeWaiterParkingHost } from "../shared-waiters.ts";
import type { NativePacketMemory } from "../packet-memory.ts";
import type { NativeSharedStrings } from "../shared-strings.ts";

type ScriptObject = OrdinaryObject<ScriptPropertyKey, unknown>;

export interface WorkerResourceLimits {
  readonly maxYoungGenerationSizeMb: number | undefined;
  readonly maxOldGenerationSizeMb: number | undefined;
  readonly codeRangeSizeMb: number | undefined;
  readonly stackSizeMb: number | undefined;
}
export interface NodeWorkerLaunch {
  readonly parentPort: NativeMessagePortGrant;
  onUnclaimedParentPort(grant: NativeMessagePortGrant): void;
  onSerializedError?(bytes: Uint8Array): void;
  onError(message: string, code?: string): void;
  onExit(code: number): void;
}
export interface NodeWorkerPlan {
  readonly resourceLimits: WorkerResourceLimits;
  launch(request: NodeWorkerLaunch): NativeWorkerLifecycle;
}
export interface NodeWorkerChild {
  readonly lifecycle: NativeWorkerLifecycle;
  readonly resourceLimits: WorkerResourceLimits;
}
export interface NodeWorkerWeakSlots {
  create(key: unknown): unknown;
  key(cell: unknown): unknown;
}
export interface NodeWorkerStreamConstructors {
  readonly Readable: ScriptObject;
  readonly Writable: ScriptObject;
}
export interface NodeWorkerThreadsOptions {
  readonly threadId: number;
  readonly control: NativeWorkerTurnControl | undefined;
  readonly realm: ErrorRealm;
  readonly memory: NativeSharedMemoryHost;
  readonly parking: NativeWaiterParkingHost;
  readonly threads: NativeWorkerThreadHost;
  readonly reactor: ReactorEventLoop;
  readonly shared: SharedBlockService | undefined;
  /** See NativeWorkerMessageOptions.sharedBlockAt. */
  readonly sharedBlockAt?: (address: number) => number;
  readonly packets: NativePacketMemory;
  /** See NativeWorkerMessageOptions.strings. */
  readonly strings?: NativeSharedStrings;
  /** Weak-slot capability for reclaiming abandoned MessagePorts and pruning
   * collected closed-port / exited-worker receiver entries. */
  readonly weak?: NodeWorkerWeakSlots;
  /** Shared cross-isolate coordination hub base address (0 or undefined for isolated tests). */
  readonly coordination?: number | undefined;
  /** Monotonic clock in milliseconds for worker performance/ELU calculations. */
  readonly now?: () => number;
  /** True when the image carries a runtime script evaluation service for eval: true. */
  readonly hasEvalService?: boolean;
  prepare(
    filename: string,
    resourceLimits: WorkerResourceLimits,
    evalMode?: boolean,
  ): NodeWorkerPlan | undefined;
}
export interface NodeWorkerThreads {
  readonly Worker: ScriptObject;
  readonly MessageChannel: ScriptObject;
  readonly MessagePort: ScriptObject;
  readonly BroadcastChannel: ScriptObject;
  readonly SHARE_ENV: SymbolValue;
  readonly threadId: number;
  readonly threadName: string;
  readonly isMainThread: boolean;
  readonly isInternalThread: boolean;
  readonly receiveMessageOnPort: ScriptObject;
  readonly parentPort: ScriptObject | null;
  readonly workerData: unknown;
  readonly resourceLimits: ScriptObject;
  readonly setEnvironmentData: ScriptObject;
  readonly getEnvironmentData: ScriptObject;
  readonly markAsUntransferable: ScriptObject;
  readonly isMarkedAsUntransferable: ScriptObject;
  readonly markAsUncloneable: ScriptObject;
  readonly postMessageToThread: ScriptObject;
  readonly moveMessagePortToContext: ScriptObject;
  readonly locks: ScriptObject;
  /** Register the host emitter that delivers `process.emit('workerMessage', value, source)`.
   * Returns true if at least one listener ran; throws if a listener threw. */
  attachWorkerMessageEmitter(
    emitter: (value: unknown, sourceThreadId: number) => boolean,
  ): void;
  /** Attach the realm's `node:events` EventEmitter constructor & prototype so
   * `Worker.prototype` inherits from `EventEmitter.prototype`. */
  attachEventEmitter(ctor: ScriptObject, prototype: ScriptObject): void;
  /** Register a lazy provider that attaches `node:events` when `new Worker()`
   * runs, avoiding eager module evaluation in child workers that never spawn
   * workers or import `node:events`. */
  attachEventEmitterProvider(provider: () => void): void;
  /** Register a lazy provider for `node:stream` `Readable` and `Writable`
   * constructors so parent-side worker stdio streams are real Node streams. */
  attachStreamProvider(
    provider: () => NodeWorkerStreamConstructors | undefined,
  ): void;
  /** True when this worker isolate was started with `{ eval: true }`. */
  isEvalMode(): boolean;
  /** Source text for `{ eval: true }` workers, or undefined. */
  evalSource(): string | undefined;
  /** Redirects bootstrap `console.log`/`console.error` output to the parent
   * stdio port when the worker was spawned with `stdout: true` / `stderr: true`. */
  writeStdio(fd: number, text: string): boolean;
  /** Posts as `object.postMessage(value, transfer)` does when `method`, the
   * object's postMessage, is still the intrinsic one, without a realm call
   * (the typed facade's fast path). False, having done nothing, otherwise. */
  post(
    object: ScriptObject,
    method: unknown,
    value: unknown,
    transfer: readonly unknown[] | undefined,
  ): boolean;
  /** Registers a typed listener when `method`, the object's `on`/`once`, is
   * still the intrinsic one so delivery can call `listener` directly without
   * a realm trampoline. False, having done nothing, otherwise. */
  listen(
    object: ScriptObject,
    method: unknown,
    name: string,
    listener: (value: unknown) => void,
    once: boolean,
  ): boolean;
  /** Notifies the parent that this worker isolate has entered JS evaluation. */
  notifyOnline(): void;
  /** Reaps abandoned MessagePorts whose JS objects were collected since the
   * last checkpoint. O(1) when no GC cycle has occurred. */
  checkpoint(): void;
  /** Internal registry counters for leak-regression tests. */
  debugCounts(): {
    readonly liveEndpoints: number;
    readonly liveWorkers: number;
    readonly trackedPorts: number;
    readonly trackedWorkers: number;
  };
  close(): void;
}
/** An intrinsic postMessage, by its function object's identity, and the
 * endpoint of its receivers. */
interface PostMethod {
  readonly identity: number;
  readonly state: (receiver: unknown) => Endpoint;
  readonly exited: (receiver: unknown) => boolean;
}
interface ListenMethod {
  readonly identity: number;
  readonly once: boolean;
  readonly state: (receiver: unknown) => Endpoint;
}
interface Listener {
  readonly event: ScriptPropertyKey;
  readonly fn: ScriptObject;
  readonly typed?: ((value: unknown) => void) | undefined;
  readonly once: boolean;
  active: boolean;
}
interface PortSlot {
  readonly weakObject: unknown;
  endpoint: Endpoint;
}
interface WorkerSlot {
  readonly weakObject: unknown;
  worker: WorkerState;
}
interface Endpoint {
  readonly id: number;
  readonly isWorker: boolean;
  liveIndex: number;
  weakObject: unknown;
  pinnedObject: ScriptObject | undefined;
  portSlot: PortSlot | undefined;
  readonly port: NativeMessagePort;
  readonly listeners: Listener[];
  targetState: WebEventTargetState | undefined;
  onmessage: ScriptObject | undefined;
  onmessageEntry: WebEventListenerEntry | undefined;
  onmessageerror: ScriptObject | undefined;
  onmessageerrorEntry: WebEventListenerEntry | undefined;
  watch: EventLoopHandle | undefined;
  started: boolean;
  closed: boolean;
  referenced: boolean;
  onlineEmitted: boolean;
}
interface BroadcastChannelState {
  readonly id: number;
  readonly name: string;
  readonly object: ScriptObject;
  readonly targetState: WebEventTargetState;
  closed: boolean;
  referenced: boolean;
  refHandle: EventLoopHandle | undefined;
  onmessage: ScriptObject | undefined;
  onmessageEntry: WebEventListenerEntry | undefined;
  onmessageerror: ScriptObject | undefined;
  onmessageerrorEntry: WebEventListenerEntry | undefined;
}
interface PendingWorkerMessage {
  readonly cap: ScriptPromiseCapability;
  readonly loopRef: EventLoopHandle;
  timeoutHandle: EventLoopHandle | undefined;
}
interface PendingLockRequest {
  readonly reqId: number;
  readonly name: string;
  readonly mode: "exclusive" | "shared";
  readonly callback: ScriptObject;
  readonly cap: ScriptPromiseCapability;
  readonly loopRef: EventLoopHandle;
  abortCleanup: (() => void) | undefined;
}
interface LocalLockEntry {
  readonly reqId: number;
  readonly name: string;
  readonly mode: "exclusive" | "shared";
  state: "held" | "pending";
}
interface FallbackListenerEntry {
  readonly fn: ScriptObject;
  readonly original: ScriptObject;
  readonly once: boolean;
}
interface FallbackEmitterState {
  readonly listeners: Map<ScriptPropertyKey, FallbackListenerEntry[]>;
  maxListeners: number | undefined;
}
interface WorkerStdioReadable {
  readonly stream: ScriptObject;
  push(chunk: unknown): void;
  end(): void;
}
interface WorkerState {
  readonly id: number;
  workerSlot: WorkerSlot | undefined;
  endpoint: Endpoint;
  child: NodeWorkerChild | undefined;
  readonly terminations: ScriptPromiseCapability[];
  exited: boolean;
  threadName: string;
  readonly captureStdout: boolean;
  readonly captureStderr: boolean;
  readonly captureStdin: boolean;
  stdoutStream: WorkerStdioReadable | undefined;
  stderrStream: WorkerStdioReadable | undefined;
  stdinStream: ScriptObject | null;
  stdioPort: NativeMessagePort | undefined;
  stdioWatch: EventLoopHandle | undefined;
}

const emptyTransfer: readonly unknown[] = [];
const emptyArgs: readonly unknown[] = [];

const allowedExecArgvFlags: ReadonlySet<string> = new Set<string>([
  "-C",
  "-c",
  "-e",
  "-p",
  "-r",
  "--abort-on-uncaught-exception",
  "--allow-addons",
  "--allow-child-process",
  "--allow-fs-read",
  "--allow-fs-write",
  "--allow-wasi",
  "--allow-worker",
  "--check",
  "--conditions",
  "--cpu-prof",
  "--cpu-prof-dir",
  "--cpu-prof-interval",
  "--cpu-prof-name",
  "--disable-proto",
  "--disable-warning",
  "--disallow-code-generation-from-strings",
  "--dns-result-order",
  "--enable-fips",
  "--enable-source-maps",
  "--env-file",
  "--env-file-if-exists",
  "--es-module-specifier-resolution",
  "--eval",
  "--experimental-addon-modules",
  "--experimental-async-context-frame",
  "--experimental-default-type",
  "--experimental-detect-module",
  "--experimental-eventsource",
  "--experimental-import-meta-resolve",
  "--experimental-loader",
  "--experimental-network-imports",
  "--experimental-permission",
  "--experimental-print-required-tla",
  "--experimental-quic",
  "--experimental-require-module",
  "--experimental-sea-config",
  "--experimental-shadow-realm",
  "--experimental-specifier-resolution",
  "--experimental-sqlite",
  "--experimental-strip-types",
  "--experimental-test-coverage",
  "--experimental-test-module-mocks",
  "--experimental-test-snapshots",
  "--experimental-transform-types",
  "--experimental-vm-modules",
  "--experimental-wasm-modules",
  "--experimental-webstorage",
  "--experimental-worker-inspection",
  "--expose-internals",
  "--force-context-aware",
  "--force-fips",
  "--frozen-intrinsics",
  "--heap-prof",
  "--heap-prof-dir",
  "--heap-prof-interval",
  "--heap-prof-name",
  "--heapsnapshot-near-heap-limit",
  "--import",
  "--input-type",
  "--insecure-http-parser",
  "--inspect",
  "--inspect-brk",
  "--inspect-wait",
  "--loader",
  "--localstorage-file",
  "--max-http-header-size",
  "--network-family-autoselection",
  "--network-family-autoselection-attempt-timeout",
  "--no-addons",
  "--no-deprecation",
  "--no-experimental-async-context-frame",
  "--no-experimental-detect-module",
  "--no-experimental-fetch",
  "--no-experimental-require-module",
  "--no-experimental-sqlite",
  "--no-experimental-strip-types",
  "--no-experimental-websocket",
  "--no-experimental-webstorage",
  "--no-extra-info-on-fatal-exception",
  "--no-force-async-hooks-checks",
  "--no-global-search-paths",
  "--no-network-family-autoselection",
  "--no-warnings",
  "--node-memory-debug",
  "--pending-deprecation",
  "--permission",
  "--preserve-symlinks",
  "--preserve-symlinks-main",
  "--print",
  "--prof",
  "--prof-process",
  "--require",
  "--secure-heap",
  "--secure-heap-min",
  "--stack-trace-limit",
  "--test",
  "--test-concurrency",
  "--test-name-pattern",
  "--test-only",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-shard",
  "--test-timeout",
  "--throw-deprecation",
  "--tls-cipher-list",
  "--tls-max-v1.2",
  "--tls-max-v1.3",
  "--tls-min-v1.0",
  "--tls-min-v1.1",
  "--tls-min-v1.2",
  "--tls-min-v1.3",
  "--trace-atomics-wait",
  "--trace-deprecation",
  "--trace-event-categories",
  "--trace-event-file-pattern",
  "--trace-exit",
  "--trace-sigint",
  "--trace-sync-io",
  "--trace-tls",
  "--trace-uncaught",
  "--trace-warnings",
  "--unhandled-rejections",
  "--use-bundled-ca",
  "--use-openssl-ca",
  "--use-system-ca",
  "--warning-file",
  "--warnings",
  "--watch",
  "--zero-fill-buffers",
]);

const execArgvFlagsWithValue: ReadonlySet<string> = new Set<string>([
  "-C",
  "-e",
  "-p",
  "-r",
  "--conditions",
  "--cpu-prof-dir",
  "--cpu-prof-interval",
  "--cpu-prof-name",
  "--disable-proto",
  "--disable-warning",
  "--dns-result-order",
  "--env-file",
  "--env-file-if-exists",
  "--es-module-specifier-resolution",
  "--eval",
  "--experimental-default-type",
  "--experimental-loader",
  "--experimental-specifier-resolution",
  "--heap-prof-dir",
  "--heap-prof-interval",
  "--heap-prof-name",
  "--heapsnapshot-near-heap-limit",
  "--import",
  "--input-type",
  "--loader",
  "--localstorage-file",
  "--max-http-header-size",
  "--network-family-autoselection-attempt-timeout",
  "--print",
  "--require",
  "--secure-heap",
  "--secure-heap-min",
  "--stack-trace-limit",
  "--test-concurrency",
  "--test-name-pattern",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-shard",
  "--test-timeout",
  "--tls-cipher-list",
  "--trace-event-categories",
  "--trace-event-file-pattern",
  "--unhandled-rejections",
  "--warning-file",
]);

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function decodeFileUrlPathname(pathname: string): string | undefined {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  let runStart = 0;
  for (let i = 0; i < pathname.length; i++) {
    if (pathname.charCodeAt(i) === 37 && i + 2 < pathname.length) {
      const h1 = hexDigit(pathname.charCodeAt(i + 1));
      const h2 = hexDigit(pathname.charCodeAt(i + 2));
      if (h1 >= 0 && h2 >= 0) {
        const value = (h1 << 4) | h2;
        if (value === 47) return undefined;
        if (i > runStart) {
          const encoded = encoder.encode(pathname.slice(runStart, i));
          for (let j = 0; j < encoded.length; j++) bytes.push(encoded[j] ?? 0);
        }
        bytes.push(value);
        i += 2;
        runStart = i + 1;
      }
    }
  }
  if (runStart < pathname.length) {
    const encoded = encoder.encode(pathname.slice(runStart));
    for (let j = 0; j < encoded.length; j++) bytes.push(encoded[j] ?? 0);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function isValidWorkerPathString(value: string): boolean {
  if (value.length === 0) return false;
  return (
    value.startsWith("/") || value.startsWith("./") || value.startsWith("../")
  );
}

function findInvalidExecArgvFlags(flags: readonly string[]): string[] {
  const invalid: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    const raw = flags[i];
    if (raw === undefined || raw.length === 0) continue;
    if (raw === "--") break;
    if (!raw.startsWith("-")) continue;
    const eq = raw.indexOf("=");
    const name = eq >= 0 ? raw.slice(0, eq) : raw;
    if (!allowedExecArgvFlags.has(name)) {
      invalid.push(raw);
    } else if (eq < 0 && execArgvFlagsWithValue.has(name)) {
      i++;
    }
  }
  return invalid;
}

/** Create the public module in a fresh realm. A host selects image-local
 * worker entry modules and owns their per-isolate startup configuration. */
export function createNodeWorkerThreads(
  options: NodeWorkerThreadsOptions,
): NodeWorkerThreads {
  const { realm, reactor } = options;
  const hooks = realm.objectHooks;
  const backing = createNativeWorkerBacking(options.memory);
  let eventTargetPrototype = realm.prototypes.get("event-target");
  if (eventTargetPrototype === undefined) {
    const globalTarget =
      realm.constructors.get("web-global") ??
      createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
    installWebEventIntrinsics(globalTarget, realm, hooks);
    eventTargetPrototype =
      realm.prototypes.get("event-target") ?? realm.objectPrototype;
  }
  const nodeEventTargetPrototype = createObject<ScriptPropertyKey, unknown>(
    eventTargetPrototype,
  );
  const portPrototype = createObject<ScriptPropertyKey, unknown>(
    nodeEventTargetPrototype,
  );
  const workerPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const channelPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const shareEnvSymbol = registeredSymbol(
    realm.symbolRegistry,
    "nodejs.worker_threads.SHARE_ENV",
  );
  const nowOption = options.now;
  const nowMs = (): number => (nowOption !== undefined ? nowOption() : 0);
  let streamProvider:
    (() => NodeWorkerStreamConstructors | undefined) | undefined = undefined;
  let cachedStreamConstructors: NodeWorkerStreamConstructors | undefined =
    undefined;
  function resolveStreamConstructors():
    NodeWorkerStreamConstructors | undefined {
    if (cachedStreamConstructors !== undefined) return cachedStreamConstructors;
    if (streamProvider === undefined) return undefined;
    cachedStreamConstructors = streamProvider();
    return cachedStreamConstructors;
  }
  const agentWeak = realm.agent.weakStorage;
  const weak: NodeWorkerWeakSlots | undefined =
    options.weak !== undefined
      ? options.weak
      : agentWeak !== undefined
        ? {
            create: (key: unknown): unknown =>
              agentWeak.create(key, undefined, false),
            key: (cell: unknown): unknown => agentWeak.key(cell),
          }
        : undefined;
  const closedPort: NativeMessagePort = {
    allocate: (_payload): never => {
      throw new Error("message port is closed");
    },
    release: (_packet): void => {},
    send: (_packet, _used, _commit): boolean => false,
    take: (): undefined => undefined,
    watch: (_message, _peerClose): never => {
      throw new Error("message port is closed");
    },
    isOpen: (): boolean => false,
    channelId: (): number => 0,
    observePeerClose: (_peerClose): void => {},
    inspect: (): undefined => undefined,
    transfer: (): never => {
      throw new Error("message port is closed");
    },
    close: (): void => {},
  };
  const closedEndpoint: Endpoint = {
    id: 0,
    isWorker: false,
    liveIndex: -1,
    weakObject: undefined,
    pinnedObject: undefined,
    portSlot: undefined,
    port: closedPort,
    listeners: [],
    targetState: undefined,
    onmessage: undefined,
    onmessageEntry: undefined,
    onmessageerror: undefined,
    onmessageerrorEntry: undefined,
    watch: undefined,
    started: false,
    closed: true,
    referenced: false,
    onlineEmitted: false,
  };
  const exitedWorkerState: WorkerState = {
    id: 0,
    workerSlot: undefined,
    endpoint: closedEndpoint,
    child: undefined,
    terminations: [],
    exited: true,
    threadName: "",
    captureStdout: false,
    captureStderr: false,
    captureStdin: false,
    stdoutStream: undefined,
    stderrStream: undefined,
    stdinStream: null,
    stdioPort: undefined,
    stdioWatch: undefined,
  };
  const portObjects = new Map<number, Endpoint>();
  const workerObjects = new Map<number, WorkerState>();
  const portSlots = new Map<number, PortSlot>();
  const workerSlots = new Map<number, WorkerSlot>();
  const portSlotIds: number[] = [];
  const workerSlotIds: number[] = [];
  let portSlotsPurgeAt = 64;
  let workerSlotsPurgeAt = 64;
  const liveEndpoints: Endpoint[] = [];
  const liveWorkers = new Map<number, WorkerState>();
  const activeStdioWorkers: WorkerState[] = [];
  function removeStdioWorker(worker: WorkerState): void {
    for (let i = activeStdioWorkers.length - 1; i >= 0; i--) {
      if (activeStdioWorkers[i] === worker) {
        const last = activeStdioWorkers.pop();
        if (last !== undefined && i < activeStdioWorkers.length)
          activeStdioWorkers[i] = last;
        return;
      }
    }
  }
  function addLiveEndpoint(endpoint: Endpoint): void {
    if (endpoint.liveIndex >= 0) return;
    endpoint.liveIndex = liveEndpoints.length;
    liveEndpoints.push(endpoint);
  }
  function removeLiveEndpoint(endpoint: Endpoint): void {
    const index = endpoint.liveIndex;
    if (index < 0) return;
    const last = liveEndpoints.pop();
    endpoint.liveIndex = -1;
    if (last !== undefined && last !== endpoint) {
      liveEndpoints[index] = last;
      last.liveIndex = index;
    }
  }
  const pendingPeerCloses: Endpoint[] = [];
  let peerCloseScheduled = false;
  let nextReapAt = 64;
  let gcCanary: unknown = undefined;
  const postMethods: PostMethod[] = [];
  const listenMethods: ListenMethod[] = [];
  let cachedSingleArg: unknown[] | undefined;
  function read(object: ScriptObject, name: string): unknown {
    return getProperty<ScriptPropertyKey, unknown>(object, name, object, hooks);
  }
  function property(object: ScriptObject, name: string, value: unknown): void {
    if (
      !createDataProperty<ScriptPropertyKey, unknown>(
        object,
        name,
        value,
        hooks,
      )
    )
      throw "NODE_WORKER_PROPERTY";
  }
  function typeError(message: string): never {
    const error = createRuntimeError(realm, "type");
    builtinProperty(error, "message", message, true, true, hooks);
    throw error;
  }
  function typeErrorCoded(code: string, message: string): never {
    const error = createRuntimeError(realm, "type");
    builtinProperty(error, "message", message, true, true, hooks);
    builtinProperty(error, "code", code, true, true, hooks);
    throw error;
  }
  function errorCoded(code: string, message: string): never {
    const error = createRuntimeError(realm, "error", message);
    builtinProperty(error, "code", code, true, true, hooks);
    throw error;
  }
  function makeCodedError(
    kind: "error" | "type" | "range",
    code: string,
    message: string,
  ): ScriptObject {
    const error = createRuntimeError(realm, kind, message);
    builtinProperty(error, "code", code, true, true, hooks);
    return error;
  }
  function makeDomException(message: string, name: string): ScriptObject {
    const ctor = realm.constructors.get("dom-exception");
    if (ctor !== undefined) {
      const built = constructObject<ScriptPropertyKey, unknown>(
        ctor,
        [message, name],
        { object: ctor, value: ctor },
        undefined,
      );
      if (built.error === "none") {
        const obj = viewObjectValue(built.value, realm.objectPrototype);
        if (obj !== undefined) return obj;
      }
    }
    const err = createRuntimeError(realm, "error", message);
    builtinProperty(err, "name", name, true, true, hooks);
    return err;
  }
  function invalidArgType(message: string): never {
    return typeErrorCoded("ERR_INVALID_ARG_TYPE", message);
  }
  function rangeError(code: string, message: string): never {
    const error = createRuntimeError(realm, "range");
    builtinProperty(error, "message", message, true, true, hooks);
    builtinProperty(error, "code", code, true, true, hooks);
    throw error;
  }
  function toScriptString(value: unknown): string {
    if (typeof value === "string") return value;
    const converted = stringValue(value, hooks, realm);
    if (converted.error !== "none") throw converted.value;
    return converted.value;
  }
  function isArrayObject(value: unknown): ScriptObject | undefined {
    const object = viewObjectValue(value, realm.objectPrototype);
    if (
      object === undefined ||
      (object.internalFlags & objectFlagArrayData) === 0
    )
      return undefined;
    return object;
  }
  function method(
    object: ScriptObject,
    name: string,
    arity: number,
    call: ObjectCall<unknown>,
  ): ScriptObject {
    const fn = builtinFunction(
      realm.functionPrototype,
      name,
      arity,
      call,
      hooks,
    );
    builtinProperty(object, name, fn, true, true, hooks);
    return fn;
  }
  function getter(
    object: ScriptObject,
    name: string,
    call: ObjectCall<unknown>,
  ): void {
    builtinAccessor(
      object,
      name,
      builtinFunction(realm.functionPrototype, "get " + name, 0, call, hooks),
      undefined,
      hooks,
    );
  }
  function header(
    object: ScriptObject,
    prototype: ScriptObject,
    name: string,
    arity: number,
  ): void {
    builtinFunctionMetadata(object, name, arity, hooks);
    builtinProperty(object, "prototype", prototype, false, false, hooks);
    builtinProperty(prototype, "constructor", object, true, true, hooks);
  }
  function ensureObject(value: unknown): ScriptObject {
    const object = viewObjectValue(value, realm.objectPrototype);
    if (object === undefined)
      return invalidArgType("The receiver must be an object");
    return object;
  }
  function endpointObject(endpoint: Endpoint): ScriptObject | undefined {
    if (endpoint.pinnedObject !== undefined) return endpoint.pinnedObject;
    if (endpoint.weakObject === undefined) return undefined;
    const raw =
      weak === undefined ? endpoint.weakObject : weak.key(endpoint.weakObject);
    return viewObjectValue(raw, realm.objectPrototype);
  }
  function purgePortSlots(): void {
    if (weak === undefined) return;
    let write = 0;
    for (let i = 0; i < portSlotIds.length; i++) {
      const id = portSlotIds[i];
      if (id === undefined) continue;
      const slot = portSlots.get(id);
      if (slot === undefined || weak.key(slot.weakObject) === undefined) {
        portSlots.delete(id);
        continue;
      }
      portSlotIds[write++] = id;
    }
    portSlotIds.length = write;
    portSlotsPurgeAt = Math.max(64, write * 2);
  }
  function purgeWorkerSlots(): void {
    if (weak === undefined) return;
    let write = 0;
    for (let i = 0; i < workerSlotIds.length; i++) {
      const id = workerSlotIds[i];
      if (id === undefined) continue;
      const slot = workerSlots.get(id);
      if (slot === undefined || weak.key(slot.weakObject) === undefined) {
        workerSlots.delete(id);
        continue;
      }
      workerSlotIds[write++] = id;
    }
    workerSlotIds.length = write;
    workerSlotsPurgeAt = Math.max(64, write * 2);
  }
  function lookupPortObject(object: ScriptObject): Endpoint | undefined {
    const id = exoticSlots(object).internalIdentity;
    if (id === 0) return undefined;
    if (weak === undefined) return portObjects.get(id);
    const slot = portSlots.get(id);
    if (slot === undefined || weak.key(slot.weakObject) !== object)
      return undefined;
    return slot.endpoint;
  }
  function lookupWorkerObject(object: ScriptObject): WorkerState | undefined {
    const id = exoticSlots(object).internalIdentity;
    if (id === 0) return undefined;
    if (weak === undefined) return workerObjects.get(id);
    const slot = workerSlots.get(id);
    if (slot === undefined || weak.key(slot.weakObject) !== object)
      return undefined;
    return slot.worker;
  }
  function ensurePort(value: unknown): Endpoint {
    const object = viewObjectValue(value, realm.objectPrototype);
    const port = object === undefined ? undefined : lookupPortObject(object);
    if (port === undefined)
      return invalidArgType(
        'The "port" argument must be a MessagePort instance',
      );
    return port;
  }
  function ensureWorker(value: unknown): WorkerState {
    const object = viewObjectValue(value, realm.objectPrototype);
    const worker =
      object === undefined ? undefined : lookupWorkerObject(object);
    if (worker === undefined)
      return invalidArgType('The "worker" argument must be a Worker instance');
    return worker;
  }
  function ensureEventTarget(receiver: unknown): WebEventTargetState {
    const object = viewObjectValue(receiver, realm.objectPrototype);
    const state =
      object === undefined ? undefined : getWebEventTargetState(object);
    if (state === undefined)
      return invalidArgType('Value of "this" must be of type EventTarget');
    return state;
  }
  function markPortClosedInMap(endpoint: Endpoint): void {
    if (endpoint.isWorker || endpoint.id === 0) return;
    if (weak === undefined) {
      if (portObjects.has(endpoint.id))
        portObjects.set(endpoint.id, closedEndpoint);
      return;
    }
    const slot = endpoint.portSlot;
    if (slot !== undefined) {
      endpoint.portSlot = undefined;
      slot.endpoint = closedEndpoint;
      if (weak.key(slot.weakObject) === undefined)
        portSlots.delete(endpoint.id);
    }
  }
  function markWorkerExitedInMap(worker: WorkerState): void {
    liveWorkers.delete(worker.id);
    worker.endpoint = closedEndpoint;
    worker.child = undefined;
    worker.stdioWatch = undefined;
    worker.stdioPort = undefined;
    if (weak === undefined) {
      if (workerObjects.has(worker.id)) {
        const keepStreams =
          worker.stdoutStream !== undefined ||
          worker.stderrStream !== undefined ||
          worker.stdinStream !== null;
        if (!keepStreams) workerObjects.set(worker.id, exitedWorkerState);
      }
      return;
    }
    const slot = worker.workerSlot;
    if (slot !== undefined) {
      worker.workerSlot = undefined;
      const keepStreams =
        worker.stdoutStream !== undefined ||
        worker.stderrStream !== undefined ||
        worker.stdinStream !== null;
      if (!keepStreams) slot.worker = exitedWorkerState;
      if (weak.key(slot.weakObject) === undefined)
        workerSlots.delete(worker.id);
    }
  }
  function reapAbandonedPorts(): void {
    if (weak === undefined || liveEndpoints.length === 0) return;
    let dead: Endpoint[] | undefined;
    for (let i = 0; i < liveEndpoints.length; i++) {
      const endpoint = liveEndpoints[i];
      if (
        endpoint !== undefined &&
        !endpoint.isWorker &&
        endpoint.pinnedObject === undefined &&
        endpoint.weakObject !== undefined &&
        weak.key(endpoint.weakObject) === undefined
      ) {
        if (dead === undefined) dead = [endpoint];
        else dead.push(endpoint);
      }
    }
    if (dead !== undefined) {
      for (let i = 0; i < dead.length; i++) {
        const endpoint = dead[i];
        if (endpoint !== undefined) closePort(endpoint, false);
      }
    }
    nextReapAt = Math.max(64, liveEndpoints.length * 2);
  }
  function armGcCanary(): void {
    if (
      weak === undefined ||
      gcCanary !== undefined ||
      liveEndpoints.length === 0
    )
      return;
    gcCanary = weak.create(
      createObject<ScriptPropertyKey, unknown>(realm.objectPrototype),
    );
  }
  function checkpoint(): void {
    if (weak === undefined || liveEndpoints.length === 0) return;
    if (gcCanary !== undefined && weak.key(gcCanary) !== undefined) return;
    gcCanary = undefined;
    reapAbandonedPorts();
    if (liveEndpoints.length > 0) armGcCanary();
  }
  function flushPeerCloses(): void {
    peerCloseScheduled = false;
    for (let i = 0; i < pendingPeerCloses.length; i++) {
      const endpoint = pendingPeerCloses[i];
      if (
        endpoint !== undefined &&
        !endpoint.closed &&
        endpoint.watch === undefined
      )
        closePort(endpoint, true);
    }
    pendingPeerCloses.length = 0;
  }
  function schedulePeerClose(endpoint: Endpoint): void {
    if (endpoint.closed || endpoint.watch !== undefined) return;
    pendingPeerCloses.push(endpoint);
    if (!peerCloseScheduled) {
      peerCloseScheduled = true;
      reactor.loop.enqueueClose(flushPeerCloses);
    }
  }
  function iterateTransferObject(
    object: ScriptObject,
    iterSym: ScriptPropertyKey,
    errorMessage: string,
  ): readonly unknown[] {
    const iterMethod = getProperty<ScriptPropertyKey, unknown>(
      object,
      iterSym,
      object,
      hooks,
    );
    if (iterMethod !== undefined && iterMethod !== null) {
      const iterFn = viewObjectValue(iterMethod, realm.objectPrototype);
      if (
        iterFn === undefined ||
        !isCallableObject<ScriptPropertyKey, unknown>(iterFn)
      )
        return invalidArgType(errorMessage);
      if (
        (object.internalFlags & objectFlagArrayData) !== 0 &&
        iterMethod ===
          getProperty<ScriptPropertyKey, unknown>(
            realm.arrayPrototype,
            iterSym,
            realm.arrayPrototype,
            hooks,
          )
      )
        return arrayLikeValues(object, realm, hooks);
      const iterator = getScriptIterator(object, realm, hooks);
      const values: unknown[] = [];
      try {
        for (;;) {
          const step = stepScriptIterator(iterator);
          if (step.done) break;
          values.push(step.value);
        }
      } catch (error) {
        closeScriptIterator(iterator, true);
        throw error;
      }
      return values;
    }
    if (
      iterMethod === undefined &&
      (object.internalFlags & objectFlagArrayData) !== 0 &&
      !hasProperty<ScriptPropertyKey, unknown>(realm.arrayPrototype, iterSym)
    )
      return arrayLikeValues(object, realm, hooks);
    return invalidArgType(errorMessage);
  }
  function transferList(
    value: unknown,
    allowOptionsBag: boolean,
  ): readonly unknown[] {
    if (value === undefined || value === null) return emptyTransfer;
    const object = viewObjectValue(value, realm.objectPrototype);
    if (object === undefined)
      return invalidArgType(
        "Optional transferList argument must be an iterable",
      );
    const iterSym = wellKnownSymbol(realm.symbolRegistry, "iterator");
    const iterMethod = getProperty<ScriptPropertyKey, unknown>(
      object,
      iterSym,
      object,
      hooks,
    );
    if (
      (iterMethod !== undefined && iterMethod !== null) ||
      (iterMethod === undefined &&
        (object.internalFlags & objectFlagArrayData) !== 0 &&
        !hasProperty<ScriptPropertyKey, unknown>(realm.arrayPrototype, iterSym))
    )
      return iterateTransferObject(
        object,
        iterSym,
        "Optional transferList argument must be an iterable",
      );
    if (!allowOptionsBag)
      return invalidArgType(
        "Optional transferList argument must be an iterable",
      );
    const transfer = getProperty<ScriptPropertyKey, unknown>(
      object,
      "transfer",
      object,
      hooks,
    );
    if (transfer === undefined) return emptyTransfer;
    const transferObj = viewObjectValue(transfer, realm.objectPrototype);
    if (transferObj === undefined)
      return invalidArgType(
        "Optional options.transfer argument must be an iterable",
      );
    return iterateTransferObject(
      transferObj,
      iterSym,
      "Optional options.transfer argument must be an iterable",
    );
  }
  function portListenerCount(endpoint: Endpoint, event: string): number {
    const state = endpoint.targetState;
    if (state === undefined) return 0;
    let count = 0;
    for (let i = 0; i < state.listeners.length; i++) {
      const entry = state.listeners[i];
      if (entry !== undefined && !entry.removed && entry.type === event)
        count++;
    }
    return count;
  }
  function hasWebPortListener(endpoint: Endpoint, event: string): boolean {
    const state = endpoint.targetState;
    if (state === undefined) return false;
    for (let i = 0; i < state.listeners.length; i++) {
      const entry = state.listeners[i];
      if (
        entry !== undefined &&
        !entry.removed &&
        !entry.nodeStyle &&
        entry.type === event
      )
        return true;
    }
    return false;
  }
  function callSingleArg(
    fn: ScriptObject,
    target: ScriptObject,
    arg: unknown,
  ): void {
    let args: unknown[];
    if (cachedSingleArg !== undefined) {
      args = cachedSingleArg;
      cachedSingleArg = undefined;
    } else args = [undefined];
    args[0] = arg;
    try {
      const called = callObjectValue(fn, target, args, realm.objectPrototype);
      if (called.error !== "none") throw called.value;
    } finally {
      args[0] = undefined;
      if (cachedSingleArg === undefined) cachedSingleArg = args;
    }
  }
  function invokeWebEntry(
    entry: WebEventListenerEntry,
    target: ScriptObject,
    eventObject: ScriptObject,
  ): void {
    if (isCallableObject<ScriptPropertyKey, unknown>(entry.callback)) {
      callSingleArg(entry.callback, target, eventObject);
      return;
    }
    const handleEvent = read(entry.callback, "handleEvent");
    const handleFn = viewObjectValue(handleEvent, realm.objectPrototype);
    if (
      handleFn !== undefined &&
      isCallableObject<ScriptPropertyKey, unknown>(handleFn)
    )
      callSingleArg(handleFn, entry.callback, eventObject);
  }
  function invokePortEntry(
    state: WebEventTargetState,
    entry: WebEventListenerEntry,
    target: ScriptObject,
    data: unknown,
    eventObject: ScriptObject | undefined,
  ): void {
    if (entry.removed) return;
    if (entry.once) removeWebEventTargetListener(state, entry);
    if (entry.nodeStyle) {
      const direct = entry.typed;
      if (direct !== undefined) {
        direct(data);
        return;
      }
      callSingleArg(entry.callback, target, data);
      return;
    }
    if (eventObject !== undefined) invokeWebEntry(entry, target, eventObject);
  }
  function deliverPortEvent(
    endpoint: Endpoint,
    event: string,
    data: unknown,
    transferredPorts: readonly unknown[] | undefined,
  ): void {
    const state = endpoint.targetState;
    if (state === undefined) return;
    const all = state.listeners;
    let first: WebEventListenerEntry | undefined;
    let snapshot: WebEventListenerEntry[] | undefined;
    let needsWebEvent = false;
    for (let index = 0; index < all.length; index++) {
      const entry = all[index];
      if (entry === undefined || entry.removed || entry.type !== event)
        continue;
      if (!entry.nodeStyle) needsWebEvent = true;
      if (first === undefined) first = entry;
      else {
        if (snapshot === undefined) snapshot = [first];
        snapshot.push(entry);
      }
    }
    if (first === undefined) return;
    const target = endpointObject(endpoint);
    if (target === undefined) return;
    const eventObject = needsWebEvent
      ? createWebMessageEvent(
          realm,
          event,
          data,
          transferredPorts ?? emptyTransfer,
          target,
        )
      : undefined;
    try {
      if (snapshot === undefined) {
        invokePortEntry(state, first, target, data, eventObject);
        return;
      }
      for (let index = 0; index < snapshot.length; index++) {
        const entry = snapshot[index];
        if (entry !== undefined)
          invokePortEntry(state, entry, target, data, eventObject);
      }
    } finally {
      if (eventObject !== undefined) finishWebEventDispatch(eventObject);
    }
  }
  function invokeListener(
    endpoint: Endpoint,
    listener: Listener,
    args: readonly unknown[],
    receiverOverride?: ScriptObject,
  ): void {
    if (listener.once) {
      listener.active = false;
      syncPortWatch(endpoint);
    }
    const direct = listener.typed;
    if (direct !== undefined) {
      direct(args[0]);
      return;
    }
    const target = receiverOverride ?? endpointObject(endpoint);
    if (target === undefined) return;
    const called = callObjectValue(
      listener.fn,
      target,
      args,
      realm.objectPrototype,
    );
    if (called.error !== "none") throw called.value;
  }
  function invokeListenerOne(
    endpoint: Endpoint,
    listener: Listener,
    arg: unknown,
  ): void {
    if (listener.once) {
      listener.active = false;
      syncPortWatch(endpoint);
    }
    const direct = listener.typed;
    if (direct !== undefined) {
      direct(arg);
      return;
    }
    const target = endpointObject(endpoint);
    if (target === undefined) return;
    let args: unknown[];
    if (cachedSingleArg !== undefined) {
      args = cachedSingleArg;
      cachedSingleArg = undefined;
    } else args = [undefined];
    args[0] = arg;
    try {
      const called = callObjectValue(
        listener.fn,
        target,
        args,
        realm.objectPrototype,
      );
      if (called.error !== "none") throw called.value;
    } finally {
      args[0] = undefined;
      if (cachedSingleArg === undefined) cachedSingleArg = args;
    }
  }
  const fallbackEmitters = new Map<number, FallbackEmitterState>();
  const fallbackErrorMonitor = createSymbolValue("events.errorMonitor");
  let fallbackDefaultMaxListeners = 10;
  function fallbackKey(value: unknown): ScriptPropertyKey {
    const sym = viewSymbolValue(value);
    if (sym !== undefined) return sym;
    return toScriptString(value);
  }
  function fallbackState(
    receiver: unknown,
    createIfMissing: boolean,
  ): {
    readonly target: ScriptObject;
    readonly state: FallbackEmitterState | undefined;
  } {
    const target = ensureObject(receiver);
    let id = exoticSlots(target).internalIdentity;
    if (id === 0) {
      if (!createIfMissing) return { target, state: undefined };
      id = realm.agent.nextObjectIdentity++;
      ensureExoticSlots(target).internalIdentity = id;
    }
    let state = fallbackEmitters.get(id);
    if (state === undefined && createIfMissing) {
      state = {
        listeners: new Map<ScriptPropertyKey, FallbackListenerEntry[]>(),
        maxListeners: undefined,
      };
      fallbackEmitters.set(id, state);
    }
    return { target, state };
  }
  const fallbackEmitterPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  function fallbackEmit(
    target: ScriptObject,
    state: FallbackEmitterState | undefined,
    key: ScriptPropertyKey,
    args: readonly unknown[],
  ): boolean {
    if (
      key === "error" &&
      state !== undefined &&
      state.listeners.has(fallbackErrorMonitor)
    ) {
      fallbackEmit(target, state, fallbackErrorMonitor, args);
    }
    const list = state?.listeners.get(key);
    if (list === undefined || list.length === 0) {
      if (key === "error") {
        const reason = args[0];
        if (reason !== undefined) throw reason;
        return errorCoded(
          "ERR_UNHANDLED_ERROR",
          "Unhandled error. (undefined)",
        );
      }
      return false;
    }
    const snapshot = list.slice();
    for (let i = 0; i < snapshot.length; i++) {
      const entry = snapshot[i];
      if (entry === undefined) continue;
      if (entry.once) {
        const current = state?.listeners.get(key);
        if (current !== undefined) {
          const idx = current.indexOf(entry);
          if (idx >= 0) {
            current.splice(idx, 1);
            if (current.length === 0) state?.listeners.delete(key);
          }
        }
      }
      const called = callObjectValue(
        entry.fn,
        target,
        args,
        realm.objectPrototype,
      );
      if (called.error !== "none") throw called.value;
    }
    return true;
  }
  function fallbackAddListener(
    receiver: unknown,
    args: readonly unknown[],
    once: boolean,
    prepend: boolean,
  ): ScriptObject {
    const { target, state } = fallbackState(receiver, true);
    if (state === undefined) return target;
    const key = fallbackKey(args[0]);
    const fn = viewObjectValue(args[1], realm.objectPrototype);
    if (fn === undefined || !isCallableObject<ScriptPropertyKey, unknown>(fn))
      return invalidArgType('The "listener" argument must be of type function');
    if (state.listeners.has("newListener")) {
      const nlArgs: unknown[] = [key, fn];
      fallbackEmit(target, state, "newListener", nlArgs);
    }
    let registered = fn;
    if (once) {
      let fired = false;
      const wrapper = createCallableObject<ScriptPropertyKey, unknown>(
        realm.functionPrototype,
        (thisArg, callArgs): unknown => {
          if (fired) return undefined;
          fired = true;
          const called = callObjectValue(
            fn,
            thisArg,
            callArgs,
            realm.objectPrototype,
          );
          if (called.error !== "none") throw called.value;
          return called.value;
        },
        realm.executionContext,
      );
      builtinProperty(wrapper, "listener", fn, true, true, hooks);
      registered = wrapper;
    }
    const entry: FallbackListenerEntry = { fn: registered, original: fn, once };
    let list = state.listeners.get(key);
    if (list === undefined) {
      list = [entry];
      state.listeners.set(key, list);
    } else if (prepend) {
      list.unshift(entry);
    } else {
      list.push(entry);
    }
    return target;
  }
  const fallbackOnFn = method(
    fallbackEmitterPrototype,
    "on",
    2,
    (receiver, args): unknown =>
      fallbackAddListener(receiver, args, false, false),
  );
  builtinProperty(
    fallbackEmitterPrototype,
    "addListener",
    fallbackOnFn,
    true,
    true,
    hooks,
  );
  const fallbackOnceFn = method(
    fallbackEmitterPrototype,
    "once",
    2,
    (receiver, args): unknown =>
      fallbackAddListener(receiver, args, true, false),
  );
  method(
    fallbackEmitterPrototype,
    "prependListener",
    2,
    (receiver, args): unknown =>
      fallbackAddListener(receiver, args, false, true),
  );
  method(
    fallbackEmitterPrototype,
    "prependOnceListener",
    2,
    (receiver, args): unknown =>
      fallbackAddListener(receiver, args, true, true),
  );
  const fallbackRemoveFn = method(
    fallbackEmitterPrototype,
    "removeListener",
    2,
    (receiver, args): unknown => {
      const { target, state } = fallbackState(receiver, false);
      const fn = viewObjectValue(args[1], realm.objectPrototype);
      if (fn === undefined || !isCallableObject<ScriptPropertyKey, unknown>(fn))
        return invalidArgType(
          'The "listener" argument must be of type function',
        );
      if (state === undefined) return target;
      const key = fallbackKey(args[0]);
      const list = state.listeners.get(key);
      if (list === undefined) return target;
      for (let i = list.length - 1; i >= 0; i--) {
        const entry = list[i];
        if (entry !== undefined && (entry.fn === fn || entry.original === fn)) {
          list.splice(i, 1);
          if (list.length === 0) state.listeners.delete(key);
          if (state.listeners.has("removeListener")) {
            const rlArgs: unknown[] = [key, entry.original];
            fallbackEmit(target, state, "removeListener", rlArgs);
          }
          break;
        }
      }
      return target;
    },
  );
  builtinProperty(
    fallbackEmitterPrototype,
    "off",
    fallbackRemoveFn,
    true,
    true,
    hooks,
  );
  method(
    fallbackEmitterPrototype,
    "removeAllListeners",
    0,
    (receiver, args): unknown => {
      const { target, state } = fallbackState(receiver, false);
      if (state === undefined) return target;
      if (args.length === 0) {
        const hasRemove = state.listeners.has("removeListener");
        if (!hasRemove) {
          state.listeners.clear();
          return target;
        }
        const keys: ScriptPropertyKey[] = [];
        for (const [k] of state.listeners) {
          if (k !== "removeListener") keys.push(k);
        }
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (k === undefined) continue;
          const entries = state.listeners.get(k)?.slice();
          state.listeners.delete(k);
          if (entries !== undefined) {
            for (let j = entries.length - 1; j >= 0; j--) {
              const entry = entries[j];
              if (entry !== undefined) {
                const rlArgs: unknown[] = [k, entry.original];
                fallbackEmit(target, state, "removeListener", rlArgs);
              }
            }
          }
        }
        state.listeners.delete("removeListener");
        return target;
      }
      const key = fallbackKey(args[0]);
      const entries = state.listeners.get(key)?.slice();
      state.listeners.delete(key);
      if (entries !== undefined && state.listeners.has("removeListener")) {
        for (let j = entries.length - 1; j >= 0; j--) {
          const entry = entries[j];
          if (entry !== undefined) {
            const rlArgs: unknown[] = [key, entry.original];
            fallbackEmit(target, state, "removeListener", rlArgs);
          }
        }
      }
      return target;
    },
  );
  const fallbackEmitFn = method(
    fallbackEmitterPrototype,
    "emit",
    1,
    (receiver, args): unknown => {
      const { target, state } = fallbackState(receiver, false);
      const key = fallbackKey(args[0]);
      const rest: unknown[] = [];
      for (let i = 1; i < args.length; i++) rest.push(args[i]);
      return fallbackEmit(target, state, key, rest);
    },
  );
  method(
    fallbackEmitterPrototype,
    "listeners",
    1,
    (receiver, args): unknown => {
      const { state } = fallbackState(receiver, false);
      const list = state?.listeners.get(fallbackKey(args[0]));
      const out: unknown[] = [];
      if (list !== undefined) {
        for (let i = 0; i < list.length; i++) {
          const entry = list[i];
          if (entry !== undefined) out.push(entry.original);
        }
      }
      return createArrayFromList(out, 0, realm.arrayPrototype, realm, hooks);
    },
  );
  method(
    fallbackEmitterPrototype,
    "rawListeners",
    1,
    (receiver, args): unknown => {
      const { state } = fallbackState(receiver, false);
      const list = state?.listeners.get(fallbackKey(args[0]));
      const out: unknown[] = [];
      if (list !== undefined) {
        for (let i = 0; i < list.length; i++) {
          const entry = list[i];
          if (entry !== undefined) out.push(entry.fn);
        }
      }
      return createArrayFromList(out, 0, realm.arrayPrototype, realm, hooks);
    },
  );
  method(
    fallbackEmitterPrototype,
    "listenerCount",
    1,
    (receiver, args): unknown => {
      const { state } = fallbackState(receiver, false);
      const list = state?.listeners.get(fallbackKey(args[0]));
      if (list === undefined) return 0;
      const filter = args[1];
      if (filter === undefined) return list.length;
      let count = 0;
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (
          entry !== undefined &&
          (entry.fn === filter || entry.original === filter)
        )
          count++;
      }
      return count;
    },
  );
  method(
    fallbackEmitterPrototype,
    "eventNames",
    0,
    (receiver, _args): unknown => {
      const { state } = fallbackState(receiver, false);
      const names: unknown[] = [];
      if (state !== undefined) {
        for (const [k, list] of state.listeners) {
          if (list.length > 0) names.push(k);
        }
      }
      return createArrayFromList(names, 0, realm.arrayPrototype, realm, hooks);
    },
  );
  method(
    fallbackEmitterPrototype,
    "setMaxListeners",
    1,
    (receiver, args): unknown => {
      const { target, state } = fallbackState(receiver, true);
      const limit = args[0];
      if (typeof limit !== "number")
        return invalidArgType('The "n" argument must be of type number.');
      if (Number.isNaN(limit) || limit < 0)
        return rangeError(
          "ERR_OUT_OF_RANGE",
          'The value of "setMaxListeners" is out of range. It must be >= 0. Received ' +
            String(limit),
        );
      if (state !== undefined) state.maxListeners = limit;
      return target;
    },
  );
  method(
    fallbackEmitterPrototype,
    "getMaxListeners",
    0,
    (receiver, _args): unknown => {
      const { state } = fallbackState(receiver, false);
      return state?.maxListeners ?? fallbackDefaultMaxListeners;
    },
  );
  const FallbackEventEmitter = createConstructorObject<
    ScriptPropertyKey,
    unknown
  >(
    realm.functionPrototype,
    (receiver, _args): unknown => {
      if (viewObjectValue(receiver, realm.objectPrototype) !== undefined)
        fallbackState(receiver, true);
      return undefined;
    },
    (_args, target): unknown => {
      const parent =
        viewObjectValue(
          read(ensureObject(target), "prototype"),
          realm.objectPrototype,
        ) ?? fallbackEmitterPrototype;
      const obj = createObject<ScriptPropertyKey, unknown>(parent);
      fallbackState(obj, true);
      return obj;
    },
  );
  header(FallbackEventEmitter, fallbackEmitterPrototype, "EventEmitter", 0);
  builtinProperty(
    FallbackEventEmitter,
    "errorMonitor",
    fallbackErrorMonitor,
    false,
    true,
    hooks,
  );
  let activeEventEmitter: ScriptObject = FallbackEventEmitter;
  let activeEmitterProto: ScriptObject = fallbackEmitterPrototype;
  let activeEeOn: unknown = fallbackOnFn;
  let activeEeAddListener: unknown = fallbackOnFn;
  let activeEeOnce: unknown = fallbackOnceFn;
  let activeEeEmit: unknown = fallbackEmitFn;
  let hasExternalEventEmitter = false;
  let eventEmitterProvider: (() => void) | undefined = undefined;
  function ensureEventEmitter(): void {
    if (hasExternalEventEmitter) return;
    const provider = eventEmitterProvider;
    if (provider === undefined) return;
    eventEmitterProvider = undefined;
    provider();
  }

  function workerHasJsListener(target: ScriptObject, event: string): boolean {
    if (!hasExternalEventEmitter) {
      const id = exoticSlots(target).internalIdentity;
      const state = id === 0 ? undefined : fallbackEmitters.get(id);
      if (state === undefined) return false;
      const list = state.listeners.get(event);
      if (list !== undefined && list.length > 0) return true;
      if (event === "error") {
        const mon = state.listeners.get(fallbackErrorMonitor);
        return mon !== undefined && mon.length > 0;
      }
      return false;
    }
    const lcFn = read(target, "listenerCount");
    const lcObj = viewObjectValue(lcFn, realm.objectPrototype);
    if (
      lcObj !== undefined &&
      isCallableObject<ScriptPropertyKey, unknown>(lcObj)
    ) {
      const lcArgs: unknown[] = [event];
      const res = callObjectValue(lcObj, target, lcArgs, realm.objectPrototype);
      const count = res.value;
      if (res.error === "none" && typeof count === "number" && count > 0)
        return true;
    }
    if (event === "error") {
      const monSym = read(activeEventEmitter, "errorMonitor");
      if (
        monSym !== undefined &&
        lcObj !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(lcObj)
      ) {
        const monArgs: unknown[] = [monSym];
        const res = callObjectValue(
          lcObj,
          target,
          monArgs,
          realm.objectPrototype,
        );
        const count = res.value;
        if (res.error === "none" && typeof count === "number" && count > 0)
          return true;
      }
    }
    return false;
  }
  function workerCanSkipJsEmit(target: ScriptObject): boolean {
    if (!hasExternalEventEmitter) {
      const id = exoticSlots(target).internalIdentity;
      const state = id === 0 ? undefined : fallbackEmitters.get(id);
      if (state !== undefined && state.listeners.size > 0) return false;
      return read(target, "emit") === activeEeEmit;
    }
    const tintEvents = viewObjectValue(
      read(target, "_tintEvents"),
      realm.objectPrototype,
    );
    if (tintEvents !== undefined) {
      const listenersObj = viewObjectValue(
        read(tintEvents, "listeners"),
        realm.objectPrototype,
      );
      if (listenersObj !== undefined) {
        const mapData = exoticSlots(listenersObj).internalMapData;
        if (
          mapData !== undefined
            ? mapData.size > 0
            : ownKeys<ScriptPropertyKey, unknown>(
                listenersObj,
                scriptPropertyKeyOrder,
              ).length > 0
        )
          return false;
      }
    }
    return read(target, "emit") === activeEeEmit;
  }
  function invokeTypedListeners(
    endpoint: Endpoint,
    event: string,
    hasArg: boolean,
    arg: unknown,
  ): boolean {
    const all = endpoint.listeners;
    let first: Listener | undefined;
    let snapshot: Listener[] | undefined;
    for (let index = 0; index < all.length; index++) {
      const entry = all[index];
      if (entry === undefined || !entry.active || entry.event !== event)
        continue;
      if (first === undefined) first = entry;
      else {
        if (snapshot === undefined) snapshot = [first];
        snapshot.push(entry);
      }
    }
    if (first === undefined) return false;
    if (snapshot === undefined) {
      if (hasArg) invokeListenerOne(endpoint, first, arg);
      else invokeListener(endpoint, first, emptyArgs);
      return true;
    }
    for (let index = 0; index < snapshot.length; index++) {
      const listener = snapshot[index];
      if (listener !== undefined) {
        if (hasArg) invokeListenerOne(endpoint, listener, arg);
        else invokeListener(endpoint, listener, emptyArgs);
      }
    }
    return true;
  }
  function emitZero(endpoint: Endpoint, event: string): void {
    const hadTyped = invokeTypedListeners(endpoint, event, false, undefined);
    const target = endpointObject(endpoint);
    if (target === undefined) return;
    if (hadTyped && workerCanSkipJsEmit(target)) return;
    const emitFn = read(target, "emit");
    const emitObj = viewObjectValue(emitFn, realm.objectPrototype);
    if (
      emitObj === undefined ||
      !isCallableObject<ScriptPropertyKey, unknown>(emitObj)
    )
      return;
    const emitArgs: unknown[] = [event];
    const called = callObjectValue(
      emitObj,
      target,
      emitArgs,
      realm.objectPrototype,
    );
    if (called.error !== "none") throw called.value;
  }
  function emitOne(endpoint: Endpoint, event: string, arg: unknown): void {
    const hadTyped = invokeTypedListeners(endpoint, event, true, arg);
    const target = endpointObject(endpoint);
    if (target === undefined) {
      if (!hadTyped && event === "error") throw arg;
      return;
    }
    if (hadTyped) {
      if (event === "error") {
        if (!workerHasJsListener(target, "error")) return;
      } else if (workerCanSkipJsEmit(target)) {
        return;
      }
    }
    const emitFn = read(target, "emit");
    const emitObj = viewObjectValue(emitFn, realm.objectPrototype);
    if (
      emitObj === undefined ||
      !isCallableObject<ScriptPropertyKey, unknown>(emitObj)
    ) {
      if (!hadTyped && event === "error") throw arg;
      return;
    }
    const emitArgs: unknown[] = [event, arg];
    const called = callObjectValue(
      emitObj,
      target,
      emitArgs,
      realm.objectPrototype,
    );
    if (called.error !== "none") throw called.value;
  }
  function removeWorkerListeners(
    endpoint: Endpoint,
    target: ScriptObject | undefined,
    event?: string,
  ): void {
    if (event === undefined) {
      endpoint.listeners.length = 0;
    } else {
      for (let i = endpoint.listeners.length - 1; i >= 0; i--) {
        const entry = endpoint.listeners[i];
        if (entry !== undefined && entry.event === event)
          endpoint.listeners.splice(i, 1);
      }
    }
    if (target === undefined) return;
    const removeAllFn = read(target, "removeAllListeners");
    const removeAllObj = viewObjectValue(removeAllFn, realm.objectPrototype);
    if (
      removeAllObj !== undefined &&
      isCallableObject<ScriptPropertyKey, unknown>(removeAllObj)
    ) {
      const removeArgs: readonly unknown[] =
        event === undefined ? emptyArgs : [event];
      callObjectValue(removeAllObj, target, removeArgs, realm.objectPrototype);
    }
    if (event === undefined && !hasExternalEventEmitter) {
      const id = exoticSlots(target).internalIdentity;
      if (id !== 0) fallbackEmitters.delete(id);
    }
  }
  const neverExited = (_receiver: unknown): boolean => false;
  function pruneTransferred(list: readonly unknown[]): void {
    for (let i = 0; i < list.length; i++) {
      const object = viewObjectValue(list[i], realm.objectPrototype);
      if (object === undefined) continue;
      const endpoint = lookupPortObject(object);
      if (endpoint !== undefined && !endpoint.closed && !endpoint.port.isOpen())
        closePort(endpoint, false);
    }
  }
  function syncPortWatch(endpoint: Endpoint): void {
    if (endpoint.isWorker || endpoint.closed || !endpoint.port.isOpen()) return;
    if (
      endpoint.started ||
      endpoint.referenced ||
      portListenerCount(endpoint, "close") > 0
    )
      watch(endpoint, (): void => closePort(endpoint, true));
    const handle = endpoint.watch;
    if (handle !== undefined) {
      if (endpoint.referenced) handle.ref();
      else handle.unref();
    }
  }
  function closePort(endpoint: Endpoint, notify: boolean): void {
    if (endpoint.closed) return;
    endpoint.closed = true;
    endpoint.watch = undefined;
    removeLiveEndpoint(endpoint);
    if (
      pendingPeerCloses.length > 0 &&
      pendingPeerCloses[pendingPeerCloses.length - 1] === endpoint
    )
      pendingPeerCloses.pop();
    const targetObject = endpointObject(endpoint);
    let closeEntries: WebEventListenerEntry[] | undefined;
    if (!endpoint.isWorker) {
      const state = endpoint.targetState;
      if (
        notify &&
        targetObject !== undefined &&
        state !== undefined &&
        state.listeners.length > 0
      ) {
        for (let i = 0; i < state.listeners.length; i++) {
          const entry = state.listeners[i];
          if (entry !== undefined && !entry.removed && entry.type === "close") {
            if (closeEntries === undefined) closeEntries = [entry];
            else closeEntries.push(entry);
          }
        }
      }
      if (state !== undefined) {
        for (let i = 0; i < state.listeners.length; i++) {
          const entry = state.listeners[i];
          if (entry !== undefined) {
            entry.removed = true;
            entry.unsubscribe?.();
          }
        }
        state.listeners.length = 0;
        state.abortListeners = 0;
      }
      endpoint.onmessage = undefined;
      endpoint.onmessageEntry = undefined;
      endpoint.onmessageerror = undefined;
      endpoint.onmessageerrorEntry = undefined;
      endpoint.listeners.length = 0;
      endpoint.pinnedObject = undefined;
      endpoint.weakObject = undefined;
      markPortClosedInMap(endpoint);
    }
    endpoint.port.close();
    if (closeEntries !== undefined && targetObject !== undefined) {
      const pending = closeEntries;
      const target = targetObject;
      reactor.loop.enqueueClose((): void => {
        let closeEvent: ScriptObject | undefined;
        for (let i = 0; i < pending.length; i++) {
          const entry = pending[i];
          if (entry === undefined) continue;
          if (entry.nodeStyle) {
            const direct = entry.typed;
            if (direct !== undefined) {
              direct(undefined);
              continue;
            }
            const called = callObjectValue(
              entry.callback,
              target,
              emptyArgs,
              realm.objectPrototype,
            );
            if (called.error !== "none") throw called.value;
          } else {
            if (closeEvent === undefined)
              closeEvent = createWebCustomEvent(
                realm,
                "close",
                undefined,
                target,
              );
            invokeWebEntry(entry, target, closeEvent);
          }
        }
        if (closeEvent !== undefined) finishWebEventDispatch(closeEvent);
      });
    }
  }
  function watch(endpoint: Endpoint, onClose: () => void): void {
    if (
      endpoint.watch !== undefined ||
      endpoint.closed ||
      !endpoint.port.isOpen()
    )
      return;
    if (endpoint.pinnedObject === undefined)
      endpoint.pinnedObject = endpointObject(endpoint);
    endpoint.watch = endpoint.port.watch((entry): void => {
      if (endpoint.isWorker) {
        if (messages.isOnlineControl(entry)) {
          endpoint.port.release(entry.packet);
          if (!endpoint.onlineEmitted) {
            endpoint.onlineEmitted = true;
            emitZero(endpoint, "online");
          }
          return;
        }
        let value: unknown;
        try {
          value = messages.receive(endpoint.port, entry);
        } catch (error) {
          if (
            options.control?.heapExhausted() === true ||
            typeof error === "function"
          )
            throw error;
          emitOne(endpoint, "messageerror", error);
          return;
        }
        emitOne(endpoint, "message", value);
        return;
      }
      const needPorts = hasWebPortListener(endpoint, "message");
      const transferredPorts: unknown[] | undefined = needPorts
        ? []
        : undefined;
      let value: unknown;
      try {
        value = messages.receive(endpoint.port, entry, transferredPorts);
      } catch (error) {
        if (
          options.control?.heapExhausted() === true ||
          typeof error === "function"
        )
          throw error;
        deliverPortEvent(endpoint, "messageerror", error, undefined);
        return;
      }
      deliverPortEvent(endpoint, "message", value, transferredPorts);
    }, onClose);
  }
  function makePort(port: NativeMessagePort): ScriptObject {
    const object = createObject<ScriptPropertyKey, unknown>(portPrototype);
    const id = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(object).internalIdentity = id;
    const weakObject = weak === undefined ? object : weak.create(object);
    const endpoint: Endpoint = {
      id,
      isWorker: false,
      liveIndex: -1,
      weakObject,
      pinnedObject: undefined,
      portSlot: undefined,
      port,
      listeners: [],
      targetState: undefined,
      onmessage: undefined,
      onmessageEntry: undefined,
      onmessageerror: undefined,
      onmessageerrorEntry: undefined,
      watch: undefined,
      started: false,
      closed: false,
      referenced: false,
      onlineEmitted: false,
    };
    endpoint.targetState = initWebEventTarget(
      object,
      (type, _count): void => {
        if (endpoint.closed || !endpoint.port.isOpen()) return;
        if (type === "message") {
          endpoint.started = true;
          endpoint.referenced = true;
          syncPortWatch(endpoint);
        } else if (type === "close") {
          syncPortWatch(endpoint);
        }
      },
      (type, count): void => {
        if (endpoint.closed || !endpoint.port.isOpen()) return;
        if (type === "message" && count === 0) {
          endpoint.referenced = false;
          syncPortWatch(endpoint);
        }
      },
    );
    if (weak === undefined) portObjects.set(id, endpoint);
    else {
      const slot: PortSlot = { weakObject, endpoint };
      endpoint.portSlot = slot;
      portSlots.set(id, slot);
      portSlotIds.push(id);
      if (portSlotIds.length >= portSlotsPurgeAt) purgePortSlots();
    }
    addLiveEndpoint(endpoint);
    if (weak !== undefined) {
      if (liveEndpoints.length >= nextReapAt) reapAbandonedPorts();
      armGcCanary();
    }
    port.observePeerClose((): void => schedulePeerClose(endpoint));
    return object;
  }
  const ports = createNativeMessagePorts(
    options.memory,
    options.parking,
    options.threads,
    reactor,
    (entry): void => messages.discard(entry),
    (): boolean => options.control?.heapExhausted() === true,
  );
  const messages: NativeWorkerMessages = createNativeWorkerMessages({
    realm,
    shared: options.shared,
    ...(options.sharedBlockAt === undefined
      ? {}
      : { sharedBlockAt: options.sharedBlockAt }),
    backing,
    ports,
    packets: options.packets,
    ...(options.strings === undefined ? {} : { strings: options.strings }),
    portForObject: (object): NativeMessagePort | undefined =>
      lookupPortObject(object)?.port,
    objectForPort: makePort,
  });
  realm.bufferAllocator = backing.allocate;

  function addNodeTargetListener(
    receiver: unknown,
    args: readonly unknown[],
    once: boolean,
  ): unknown {
    const state = ensureEventTarget(receiver);
    const name = args[0];
    if (typeof name !== "string")
      return invalidArgType('The "type" argument must be of type string');
    const fn = viewObjectValue(args[1], realm.objectPrototype);
    if (fn === undefined || !isCallableObject<ScriptPropertyKey, unknown>(fn))
      return invalidArgType('The "listener" argument must be of type function');
    const port = lookupPortObject(state.owner);
    if (port !== undefined && port.closed) return receiver;
    addWebEventTargetListener(state, name, fn, once, true);
    return receiver;
  }
  const nodeTargetOn: ObjectCall<unknown> = (receiver, args): unknown =>
    addNodeTargetListener(receiver, args, false);
  const nodeOnFn = method(nodeEventTargetPrototype, "on", 2, nodeTargetOn);
  const nodeOnId = realm.agent.nextObjectIdentity++;
  ensureExoticSlots(nodeOnFn).internalIdentity = nodeOnId;
  listenMethods.push({ identity: nodeOnId, once: false, state: ensurePort });
  const nodeAddListenerFn = method(
    nodeEventTargetPrototype,
    "addListener",
    2,
    nodeTargetOn,
  );
  const nodeAddListenerId = realm.agent.nextObjectIdentity++;
  ensureExoticSlots(nodeAddListenerFn).internalIdentity = nodeAddListenerId;
  listenMethods.push({
    identity: nodeAddListenerId,
    once: false,
    state: ensurePort,
  });
  const nodeOnceFn = method(
    nodeEventTargetPrototype,
    "once",
    2,
    (receiver, args): unknown => addNodeTargetListener(receiver, args, true),
  );
  const nodeOnceId = realm.agent.nextObjectIdentity++;
  ensureExoticSlots(nodeOnceFn).internalIdentity = nodeOnceId;
  listenMethods.push({ identity: nodeOnceId, once: true, state: ensurePort });
  const nodeTargetRemove: ObjectCall<unknown> = (receiver, args): unknown => {
    const state = ensureEventTarget(receiver);
    const name = args[0];
    const fn = args[1];
    for (let index = state.listeners.length - 1; index >= 0; index--) {
      const entry = state.listeners[index];
      if (
        entry !== undefined &&
        !entry.removed &&
        entry.type === name &&
        entry.callback === fn
      ) {
        removeWebEventTargetListener(state, entry);
        break;
      }
    }
    return receiver;
  };
  method(nodeEventTargetPrototype, "removeListener", 2, nodeTargetRemove);
  method(nodeEventTargetPrototype, "off", 2, nodeTargetRemove);
  method(nodeEventTargetPrototype, "emit", 1, (receiver, args): unknown => {
    const state = ensureEventTarget(receiver);
    const name = args[0];
    if (typeof name !== "string") return false;
    const matched: WebEventListenerEntry[] = [];
    let needsWebEvent = false;
    for (let index = 0; index < state.listeners.length; index++) {
      const entry = state.listeners[index];
      if (entry !== undefined && !entry.removed && entry.type === name) {
        matched.push(entry);
        if (!entry.nodeStyle) needsWebEvent = true;
      }
    }
    if (matched.length === 0) return false;
    const rest: unknown[] = [];
    for (let index = 1; index < args.length; index++) rest.push(args[index]);
    const customEvent = needsWebEvent
      ? createWebCustomEvent(realm, name, args[1], state.owner)
      : undefined;
    try {
      for (let index = 0; index < matched.length; index++) {
        const entry = matched[index];
        if (entry === undefined || entry.removed) continue;
        if (entry.once) removeWebEventTargetListener(state, entry);
        if (entry.nodeStyle) {
          const direct = entry.typed;
          if (direct !== undefined) {
            direct(args[1]);
            continue;
          }
          const called = callObjectValue(
            entry.callback,
            state.owner,
            rest,
            realm.objectPrototype,
          );
          if (called.error !== "none") throw called.value;
        } else if (customEvent !== undefined) {
          invokeWebEntry(entry, state.owner, customEvent);
        }
      }
    } finally {
      if (customEvent !== undefined) finishWebEventDispatch(customEvent);
    }
    return true;
  });
  method(
    nodeEventTargetPrototype,
    "listenerCount",
    1,
    (receiver, args): unknown => {
      const state = ensureEventTarget(receiver);
      const name = args[0];
      let count = 0;
      for (let index = 0; index < state.listeners.length; index++) {
        const entry = state.listeners[index];
        if (entry !== undefined && !entry.removed && entry.type === name)
          count++;
      }
      return count;
    },
  );
  method(
    nodeEventTargetPrototype,
    "removeAllListeners",
    0,
    (receiver, args): unknown => {
      const state = ensureEventTarget(receiver);
      const filter = args[0];
      const toRemove: WebEventListenerEntry[] = [];
      for (let index = 0; index < state.listeners.length; index++) {
        const entry = state.listeners[index];
        if (
          entry !== undefined &&
          !entry.removed &&
          (filter === undefined || entry.type === filter)
        )
          toRemove.push(entry);
      }
      const port = lookupPortObject(state.owner);
      for (let index = 0; index < toRemove.length; index++) {
        const entry = toRemove[index];
        if (entry === undefined) continue;
        if (port !== undefined) {
          if (port.onmessageEntry === entry) {
            port.onmessage = undefined;
            port.onmessageEntry = undefined;
          } else if (port.onmessageerrorEntry === entry) {
            port.onmessageerror = undefined;
            port.onmessageerrorEntry = undefined;
          }
        }
        removeWebEventTargetListener(state, entry);
      }
      return receiver;
    },
  );
  method(
    nodeEventTargetPrototype,
    "eventNames",
    0,
    (receiver, _args): unknown => {
      const state = ensureEventTarget(receiver);
      const names: unknown[] = [];
      for (let index = 0; index < state.listeners.length; index++) {
        const entry = state.listeners[index];
        if (
          entry !== undefined &&
          !entry.removed &&
          !names.includes(entry.type)
        )
          names.push(entry.type);
      }
      return createArrayFromList(names, 0, realm.arrayPrototype, realm, hooks);
    },
  );
  method(
    nodeEventTargetPrototype,
    "setMaxListeners",
    1,
    (receiver, args): unknown => {
      const state = ensureEventTarget(receiver);
      const limit = args[0];
      if (typeof limit !== "number")
        return invalidArgType('The "n" argument must be of type number.');
      if (Number.isNaN(limit) || limit < 0)
        return rangeError(
          "ERR_OUT_OF_RANGE",
          'The value of "setMaxListeners" is out of range. It must be >= 0. Received ' +
            String(limit),
        );
      state.maxListeners = limit;
      return undefined;
    },
  );
  method(
    nodeEventTargetPrototype,
    "getMaxListeners",
    0,
    (receiver, _args): unknown => {
      const limit = ensureEventTarget(receiver).maxListeners;
      return limit >= 0 ? limit : 10;
    },
  );
  const NodeEventTarget = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, _args): unknown =>
      typeError("Illegal NodeEventTarget constructor"),
    (_receiver, _args): unknown =>
      typeError("Illegal NodeEventTarget constructor"),
  );
  header(NodeEventTarget, nodeEventTargetPrototype, "NodeEventTarget", 0);

  const portPost = method(
    portPrototype,
    "postMessage",
    2,
    (receiver, args): unknown => {
      const endpoint = ensurePort(receiver);
      const list = transferList(args[1], true);
      messages.send(endpoint.port, args[0], list);
      if (list.length !== 0) pruneTransferred(list);
      return undefined;
    },
  );
  const portPostId = realm.agent.nextObjectIdentity++;
  ensureExoticSlots(portPost).internalIdentity = portPostId;
  postMethods.push({
    identity: portPostId,
    state: ensurePort,
    exited: neverExited,
  });
  function portEventHandler(
    name: "onmessage" | "onmessageerror",
    eventType: "message" | "messageerror",
  ): void {
    builtinAccessor(
      portPrototype,
      name,
      builtinFunction(
        realm.functionPrototype,
        "get " + name,
        0,
        (receiver, _args): unknown => {
          const endpoint = ensurePort(receiver);
          return (
            (name === "onmessage"
              ? endpoint.onmessage
              : endpoint.onmessageerror) ?? null
          );
        },
        hooks,
      ),
      builtinFunction(
        realm.functionPrototype,
        "set " + name,
        1,
        (receiver, args): unknown => {
          const endpoint = ensurePort(receiver);
          const state = endpoint.targetState;
          const previousEntry =
            name === "onmessage"
              ? endpoint.onmessageEntry
              : endpoint.onmessageerrorEntry;
          if (previousEntry !== undefined && state !== undefined)
            removeWebEventTargetListener(state, previousEntry);
          if (name === "onmessage") {
            endpoint.onmessage = undefined;
            endpoint.onmessageEntry = undefined;
          } else {
            endpoint.onmessageerror = undefined;
            endpoint.onmessageerrorEntry = undefined;
          }
          const candidate = viewObjectValue(args[0], realm.objectPrototype);
          if (
            candidate !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(candidate)
          ) {
            const entry =
              state !== undefined && !endpoint.closed
                ? addWebEventTargetListener(
                    state,
                    eventType,
                    candidate,
                    false,
                    false,
                  )
                : undefined;
            if (name === "onmessage") {
              endpoint.onmessage = candidate;
              endpoint.onmessageEntry = entry;
            } else {
              endpoint.onmessageerror = candidate;
              endpoint.onmessageerrorEntry = entry;
            }
          }
          return undefined;
        },
        hooks,
      ),
      hooks,
    );
  }
  portEventHandler("onmessage", "message");
  portEventHandler("onmessageerror", "messageerror");
  method(portPrototype, "start", 0, (receiver, _args): unknown => {
    const endpoint = ensurePort(receiver);
    if (endpoint.closed || !endpoint.port.isOpen()) return undefined;
    endpoint.started = true;
    syncPortWatch(endpoint);
    return undefined;
  });
  method(portPrototype, "close", 0, (receiver, args): unknown => {
    const port = ensurePort(receiver);
    if (port.closed) return undefined;
    const callback = args[0];
    if (callback !== undefined) {
      const fn = viewObjectValue(callback, realm.objectPrototype);
      if (fn === undefined || !isCallableObject<ScriptPropertyKey, unknown>(fn))
        return invalidArgType(
          'The "callback" argument must be of type function',
        );
      const targetState = port.targetState;
      if (targetState !== undefined)
        addWebEventTargetListener(targetState, "close", fn, true, true);
    }
    closePort(port, true);
    return undefined;
  });
  method(portPrototype, "ref", 0, (receiver, _args): unknown => {
    const port = ensurePort(receiver);
    if (port.closed || !port.port.isOpen()) return receiver;
    port.referenced = true;
    syncPortWatch(port);
    return receiver;
  });
  method(portPrototype, "unref", 0, (receiver, _args): unknown => {
    const port = ensurePort(receiver);
    if (port.closed || !port.port.isOpen()) return receiver;
    port.referenced = false;
    syncPortWatch(port);
    return receiver;
  });
  method(portPrototype, "hasRef", 0, (receiver, _args): unknown => {
    const port = ensurePort(receiver);
    return !port.closed && port.watch?.hasRef() === true;
  });
  const MessagePort = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, _args): unknown => typeError("Illegal MessagePort constructor"),
    (_receiver, _args): unknown => typeError("Illegal MessagePort constructor"),
  );
  header(MessagePort, portPrototype, "MessagePort", 0);
  const MessageChannel = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, _args): unknown =>
      typeError("MessageChannel must be constructed with new"),
    (_args, target): unknown => {
      const parent =
        viewObjectValue(
          read(ensureObject(target), "prototype"),
          realm.objectPrototype,
        ) ?? channelPrototype;
      const object = createObject<ScriptPropertyKey, unknown>(parent);
      const pair = ports.create();
      property(object, "port1", makePort(pair.first));
      property(object, "port2", makePort(pair.second));
      return object;
    },
  );
  header(MessageChannel, channelPrototype, "MessageChannel", 0);

  // --- Environment Data (per-isolate Map, structured-cloned into Worker boot) ---
  let environmentDataObject: ScriptObject | undefined = undefined;
  let environmentDataMap: ScriptMap | undefined = undefined;
  function ensureEnvironmentData(): ScriptMap {
    if (environmentDataMap !== undefined) return environmentDataMap;
    const map = createScriptMap();
    const obj = createObject<ScriptPropertyKey, unknown>(realm.mapPrototype);
    ensureExoticSlots(obj).internalMapData = map;
    environmentDataObject = obj;
    environmentDataMap = map;
    return map;
  }
  const setEnvironmentData = builtinFunction(
    realm.functionPrototype,
    "setEnvironmentData",
    2,
    (_receiver, args): unknown => {
      const key = args[0];
      const value = args[1];
      if (args.length < 2 || value === undefined) {
        if (environmentDataMap !== undefined)
          deleteScriptMap(environmentDataMap, key);
      } else {
        const map = ensureEnvironmentData();
        scriptMapSet(map, key, value);
      }
      return undefined;
    },
    hooks,
  );
  const getEnvironmentData = builtinFunction(
    realm.functionPrototype,
    "getEnvironmentData",
    1,
    (_receiver, args): unknown => {
      if (environmentDataMap === undefined) return undefined;
      return scriptMapGet(environmentDataMap, args[0]);
    },
    hooks,
  );

  // --- markAsUntransferable / isMarkedAsUntransferable / markAsUncloneable ---
  const markAsUntransferable = builtinFunction(
    realm.functionPrototype,
    "markAsUntransferable",
    1,
    (_receiver, args): unknown => {
      const target = viewObjectValue(args[0], realm.objectPrototype);
      if (target !== undefined)
        ensureExoticSlots(target).internalUntransferable = true;
      return undefined;
    },
    hooks,
  );
  const isMarkedAsUntransferable = builtinFunction(
    realm.functionPrototype,
    "isMarkedAsUntransferable",
    1,
    (_receiver, args): unknown => {
      const target = viewObjectValue(args[0], realm.objectPrototype);
      return target !== undefined && exoticSlots(target).internalUntransferable;
    },
    hooks,
  );
  const markAsUncloneable = builtinFunction(
    realm.functionPrototype,
    "markAsUncloneable",
    1,
    (_receiver, args): unknown => {
      const target = viewObjectValue(args[0], realm.objectPrototype);
      if (target !== undefined)
        ensureExoticSlots(target).internalUncloneable = true;
      return undefined;
    },
    hooks,
  );

  // --- Shared cross-isolate coordination (BroadcastChannel, postMessageToThread, locks) ---
  const openBroadcastChannels = new Map<string, BroadcastChannelState[]>();
  const broadcastChannelObjects = new Map<number, BroadcastChannelState>();
  const pendingWorkerMessages = new Map<number, PendingWorkerMessage>();
  const pendingLockRequests = new Map<number, PendingLockRequest>();
  const heldLockCaps = new Map<number, ScriptPromiseCapability>();
  const localLockEntries: LocalLockEntry[] = [];
  let localLockSeq = 1;
  let workerMessageEmitter:
    ((value: unknown, sourceThreadId: number) => boolean) | undefined =
    undefined;
  let coordination: WorkerCoordination | undefined = undefined;

  function dispatchBroadcastEvent(
    state: BroadcastChannelState,
    eventType: "message" | "messageerror",
    data: unknown,
  ): void {
    if (state.closed) return;
    const targetState = state.targetState;
    const all = targetState.listeners;
    let first: WebEventListenerEntry | undefined;
    let snapshot: WebEventListenerEntry[] | undefined;
    for (let i = 0; i < all.length; i++) {
      const entry = all[i];
      if (entry === undefined || entry.removed || entry.type !== eventType)
        continue;
      if (first === undefined) first = entry;
      else {
        if (snapshot === undefined) snapshot = [first];
        snapshot.push(entry);
      }
    }
    if (first === undefined) return;
    const eventObject = createWebMessageEvent(
      realm,
      eventType,
      data,
      emptyTransfer,
      state.object,
    );
    try {
      if (snapshot === undefined) {
        if (!first.removed) {
          if (first.once) removeWebEventTargetListener(targetState, first);
          invokeWebEntry(first, state.object, eventObject);
        }
        return;
      }
      for (let i = 0; i < snapshot.length; i++) {
        const entry = snapshot[i];
        if (entry === undefined || entry.removed) continue;
        if (entry.once) removeWebEventTargetListener(targetState, entry);
        invokeWebEntry(entry, state.object, eventObject);
      }
    } finally {
      finishWebEventDispatch(eventObject);
    }
  }

  function cloneViaLocalPort(value: unknown): unknown {
    const pair = ports.create();
    try {
      messages.send(pair.first, value, emptyTransfer);
      pair.first.close();
      const entry = pair.second.take();
      if (entry === undefined) return undefined;
      return messages.receive(pair.second, entry);
    } finally {
      pair.first.close();
      pair.second.close();
    }
  }

  function handleIncomingBroadcast(
    channelName: string,
    grant: NativeMessagePortGrant,
  ): void {
    const adopted = ports.adopt(grant);
    const list = openBroadcastChannels.get(channelName);
    const targets: BroadcastChannelState[] = [];
    if (list !== undefined) {
      for (let i = 0; i < list.length; i++) {
        const ch = list[i];
        if (ch !== undefined && !ch.closed) targets.push(ch);
      }
    }
    const entry = adopted.take();
    if (entry === undefined || targets.length === 0) {
      if (entry !== undefined) {
        try {
          messages.discard(entry);
        } finally {
          adopted.release(entry.packet);
        }
      }
      adopted.close();
      return;
    }
    let firstValue: unknown = undefined;
    let decoded = false;
    try {
      firstValue = messages.receive(adopted, entry);
      decoded = true;
    } catch {
      decoded = false;
    } finally {
      adopted.close();
    }
    if (!decoded) {
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        if (target !== undefined && !target.closed)
          dispatchBroadcastEvent(target, "messageerror", null);
      }
      return;
    }
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (target === undefined || target.closed) continue;
      if (i === 0) {
        dispatchBroadcastEvent(target, "message", firstValue);
      } else {
        let cloned: unknown = undefined;
        let ok = false;
        try {
          cloned = cloneViaLocalPort(firstValue);
          ok = true;
        } catch {
          ok = false;
        }
        if (ok) dispatchBroadcastEvent(target, "message", cloned);
        else dispatchBroadcastEvent(target, "messageerror", null);
      }
    }
  }

  function handleIncomingWorkerMessage(
    msgId: number,
    sourceThreadId: number,
    grant: NativeMessagePortGrant,
  ): void {
    const adopted = ports.adopt(grant);
    const entry = adopted.take();
    if (entry === undefined) {
      adopted.close();
      coordination?.sendWorkerMessageAck(sourceThreadId, msgId, "failed");
      return;
    }
    let payload: unknown = undefined;
    try {
      payload = messages.receive(adopted, entry);
    } catch {
      adopted.close();
      coordination?.sendWorkerMessageAck(sourceThreadId, msgId, "failed");
      return;
    }
    adopted.close();
    const emitter = workerMessageEmitter;
    if (emitter === undefined) {
      coordination?.sendWorkerMessageAck(sourceThreadId, msgId, "failed");
      return;
    }
    let delivered = false;
    try {
      delivered = emitter(payload, sourceThreadId);
    } catch (err) {
      coordination?.sendWorkerMessageAck(sourceThreadId, msgId, "errored");
      throw err;
    }
    coordination?.sendWorkerMessageAck(
      sourceThreadId,
      msgId,
      delivered ? "ok" : "failed",
    );
  }

  function handleWorkerMessageAck(
    msgId: number,
    status: "ok" | "failed" | "errored",
  ): void {
    const pending = pendingWorkerMessages.get(msgId);
    if (pending === undefined) return;
    pendingWorkerMessages.delete(msgId);
    pending.loopRef.close();
    const timer = pending.timeoutHandle;
    if (timer !== undefined) {
      pending.timeoutHandle = undefined;
      timer.close();
    }
    if (status === "ok") {
      pending.cap.resolve(undefined);
    } else if (status === "errored") {
      pending.cap.reject(
        makeCodedError(
          "error",
          "ERR_WORKER_MESSAGING_ERRORED",
          "The destination thread threw an error while processing the message",
        ),
      );
    } else {
      pending.cap.reject(
        makeCodedError(
          "error",
          "ERR_WORKER_MESSAGING_FAILED",
          "Cannot find the destination thread or listener",
        ),
      );
    }
  }

  // --- Web Locks API helpers ---
  const lockPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  builtinProperty(
    lockPrototype,
    wellKnownSymbol(realm.symbolRegistry, "toStringTag"),
    "Lock",
    false,
    true,
    hooks,
  );
  const lockManagerPrototype = createObject<ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  builtinProperty(
    lockManagerPrototype,
    wellKnownSymbol(realm.symbolRegistry, "toStringTag"),
    "LockManager",
    false,
    true,
    hooks,
  );
  function createLockObject(
    name: string,
    mode: "exclusive" | "shared",
  ): ScriptObject {
    const obj = createObject<ScriptPropertyKey, unknown>(lockPrototype);
    builtinProperty(obj, "name", name, false, true, hooks);
    builtinProperty(obj, "mode", mode, false, true, hooks);
    return obj;
  }
  function localAcquireLock(
    name: string,
    mode: "exclusive" | "shared",
    ifAvailable: boolean,
    steal: boolean,
  ): {
    readonly granted: boolean;
    readonly reqId: number;
    readonly stolenLocal: readonly number[];
  } {
    const stolenLocal: number[] = [];
    if (steal) {
      for (let i = localLockEntries.length - 1; i >= 0; i--) {
        const item = localLockEntries[i];
        if (item !== undefined && item.name === name && item.state === "held") {
          stolenLocal.push(item.reqId);
          localLockEntries.splice(i, 1);
        }
      }
    }
    let hasConflict = false;
    let hasPending = false;
    for (let i = 0; i < localLockEntries.length; i++) {
      const item = localLockEntries[i];
      if (item === undefined || item.name !== name) continue;
      if (item.state === "pending") hasPending = true;
      else if (mode === "exclusive" || item.mode === "exclusive")
        hasConflict = true;
    }
    const grantNow = steal || (!hasConflict && !hasPending);
    if (!grantNow && ifAvailable)
      return { granted: false, reqId: 0, stolenLocal };
    const reqId = localLockSeq++;
    localLockEntries.push({
      reqId,
      name,
      mode,
      state: grantNow ? "held" : "pending",
    });
    return { granted: grantNow, reqId, stolenLocal };
  }
  function localReleaseLock(reqId: number): number[] {
    let name: string | undefined = undefined;
    for (let i = 0; i < localLockEntries.length; i++) {
      const item = localLockEntries[i];
      if (item !== undefined && item.reqId === reqId) {
        name = item.name;
        localLockEntries.splice(i, 1);
        break;
      }
    }
    const promoted: number[] = [];
    if (name === undefined) return promoted;
    let heldCount = 0;
    let heldExclusive = false;
    for (let i = 0; i < localLockEntries.length; i++) {
      const item = localLockEntries[i];
      if (item !== undefined && item.name === name && item.state === "held") {
        heldCount++;
        if (item.mode === "exclusive") heldExclusive = true;
      }
    }
    for (let i = 0; i < localLockEntries.length; i++) {
      const item = localLockEntries[i];
      if (item === undefined || item.name !== name || item.state !== "pending")
        continue;
      if (item.mode === "exclusive") {
        if (heldCount !== 0) break;
        item.state = "held";
        heldCount = 1;
        heldExclusive = true;
        promoted.push(item.reqId);
        break;
      } else {
        if (heldExclusive) break;
        item.state = "held";
        heldCount++;
        promoted.push(item.reqId);
      }
    }
    return promoted;
  }
  function localQueryLocks(): {
    readonly held: readonly SharedLockInfo[];
    readonly pending: readonly SharedLockInfo[];
  } {
    const held: SharedLockInfo[] = [];
    const pending: SharedLockInfo[] = [];
    const clientId = "tint-" + String(options.threadId);
    for (let i = 0; i < localLockEntries.length; i++) {
      const item = localLockEntries[i];
      if (item === undefined) continue;
      const info: SharedLockInfo = {
        name: item.name,
        mode: item.mode,
        clientId,
      };
      if (item.state === "held") held.push(info);
      else pending.push(info);
    }
    return { held, pending };
  }
  function releaseLockAndDispatch(reqId: number): void {
    const promoted =
      coordination !== undefined
        ? coordination.releaseLock(reqId)
        : localReleaseLock(reqId);
    for (let i = 0; i < promoted.length; i++) {
      const nextId = promoted[i];
      if (nextId !== undefined) handleLockGranted(nextId);
    }
  }
  function settleCallbackResult(
    result: unknown,
    onDone: (ok: boolean, value: unknown) => void,
  ): void {
    const promiseCtor = realm.promiseConstructor;
    const resolveFn =
      promiseCtor === undefined
        ? undefined
        : viewObjectValue(read(promiseCtor, "resolve"), realm.objectPrototype);
    let wrapped: unknown = result;
    if (
      promiseCtor !== undefined &&
      resolveFn !== undefined &&
      isCallableObject<ScriptPropertyKey, unknown>(resolveFn)
    ) {
      const resolved = callObjectValue(
        resolveFn,
        promiseCtor,
        [result],
        realm.objectPrototype,
      );
      if (resolved.error !== "none") {
        onDone(false, resolved.value);
        return;
      }
      wrapped = resolved.value;
    }
    const wrappedObj = viewObjectValue(wrapped, realm.objectPrototype);
    const thenFn =
      wrappedObj === undefined
        ? undefined
        : viewObjectValue(read(wrappedObj, "then"), realm.objectPrototype);
    if (
      wrappedObj !== undefined &&
      thenFn !== undefined &&
      isCallableObject<ScriptPropertyKey, unknown>(thenFn)
    ) {
      let settled = false;
      const onFulfilled = createCallableObject<ScriptPropertyKey, unknown>(
        realm.functionPrototype,
        (_r, args): unknown => {
          if (settled) return undefined;
          settled = true;
          onDone(true, args[0]);
          return undefined;
        },
        realm.executionContext,
      );
      const onRejected = createCallableObject<ScriptPropertyKey, unknown>(
        realm.functionPrototype,
        (_r, args): unknown => {
          if (settled) return undefined;
          settled = true;
          onDone(false, args[0]);
          return undefined;
        },
        realm.executionContext,
      );
      const callThen = callObjectValue(
        thenFn,
        wrapped,
        [onFulfilled, onRejected],
        realm.objectPrototype,
      );
      if (callThen.error !== "none" && !settled) {
        settled = true;
        onDone(false, callThen.value);
      }
      return;
    }
    onDone(true, wrapped);
  }
  function handleLockStolen(reqId: number): void {
    const cap = heldLockCaps.get(reqId);
    if (cap === undefined) return;
    heldLockCaps.delete(reqId);
    cap.reject(makeDomException("The operation was aborted", "AbortError"));
  }
  function runGrantedLockCallback(
    reqId: number,
    name: string,
    mode: "exclusive" | "shared",
    callback: ScriptObject,
    cap: ScriptPromiseCapability,
  ): void {
    heldLockCaps.set(reqId, cap);
    const lockObj = createLockObject(name, mode);
    const called = callObjectValue(
      callback,
      undefined,
      [lockObj],
      realm.objectPrototype,
    );
    if (called.error !== "none") {
      const stillHeld = heldLockCaps.delete(reqId);
      releaseLockAndDispatch(reqId);
      if (stillHeld) cap.reject(called.value);
      return;
    }
    settleCallbackResult(called.value, (ok, val): void => {
      const stillHeld = heldLockCaps.delete(reqId);
      releaseLockAndDispatch(reqId);
      if (stillHeld) {
        if (ok) cap.resolve(val);
        else cap.reject(val);
      }
    });
  }
  function handleLockGranted(reqId: number): void {
    const pending = pendingLockRequests.get(reqId);
    if (pending === undefined) return;
    pendingLockRequests.delete(reqId);
    const cleanup = pending.abortCleanup;
    if (cleanup !== undefined) {
      pending.abortCleanup = undefined;
      cleanup();
    }
    pending.loopRef.close();
    enqueueScriptJob(
      realm.agent,
      (): void => {
        runGrantedLockCallback(
          pending.reqId,
          pending.name,
          pending.mode,
          pending.callback,
          pending.cap,
        );
      },
      realm.executionContext,
    );
  }

  const hubBase = options.coordination;
  if (hubBase !== undefined && hubBase > 0) {
    coordination = attachWorkerCoordination({
      memory: options.memory,
      parking: options.parking,
      threads: options.threads,
      reactor,
      hubBase,
      threadId: options.threadId,
      isOwner: options.control === undefined,
      onBroadcastMessage: handleIncomingBroadcast,
      onWorkerMessage: handleIncomingWorkerMessage,
      onWorkerMessageAck: handleWorkerMessageAck,
      onLockGranted: handleLockGranted,
      onLockStolen: handleLockStolen,
      onDiscardPortGrant: (grant): void => ports.discard(grant),
    });
    setWorkerMessageListenerObserver((count: number): void => {
      coordination?.setHasWorkerMessageListener(count > 0);
    });
  }

  // --- BroadcastChannel ---
  const broadcastChannelPrototype = createObject<ScriptPropertyKey, unknown>(
    eventTargetPrototype,
  );
  function ensureBroadcastChannel(receiver: unknown): BroadcastChannelState {
    const obj = viewObjectValue(receiver, realm.objectPrototype);
    const id = obj === undefined ? 0 : exoticSlots(obj).internalIdentity;
    const state = id === 0 ? undefined : broadcastChannelObjects.get(id);
    if (state === undefined)
      return invalidArgType('Value of "this" must be of type BroadcastChannel');
    return state;
  }
  function closeBroadcastChannel(state: BroadcastChannelState): void {
    if (state.closed) return;
    state.closed = true;
    const handle = state.refHandle;
    if (handle !== undefined) {
      state.refHandle = undefined;
      handle.close();
    }
    state.referenced = false;
    const list = openBroadcastChannels.get(state.name);
    if (list !== undefined) {
      const idx = list.indexOf(state);
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) openBroadcastChannels.delete(state.name);
    }
    coordination?.unsubscribeBroadcast(state.name);
  }
  const BroadcastChannel = createConstructorObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (_receiver, _args): unknown =>
      typeError(
        "Class constructor BroadcastChannel cannot be invoked without new",
      ),
    (args, target): unknown => {
      const name = args.length === 0 ? "undefined" : toScriptString(args[0]);
      const parentProto =
        viewObjectValue(
          read(ensureObject(target), "prototype"),
          realm.objectPrototype,
        ) ?? broadcastChannelPrototype;
      const obj = createObject<ScriptPropertyKey, unknown>(parentProto);
      const id = realm.agent.nextObjectIdentity++;
      ensureExoticSlots(obj).internalIdentity = id;
      const targetState = initWebEventTarget(obj);
      const state: BroadcastChannelState = {
        id,
        name,
        object: obj,
        targetState,
        closed: false,
        referenced: true,
        refHandle: reactor.loop.retain(),
        onmessage: undefined,
        onmessageEntry: undefined,
        onmessageerror: undefined,
        onmessageerrorEntry: undefined,
      };
      broadcastChannelObjects.set(id, state);
      let list = openBroadcastChannels.get(name);
      if (list === undefined) {
        list = [state];
        openBroadcastChannels.set(name, list);
      } else {
        list.push(state);
      }
      coordination?.subscribeBroadcast(name);
      return obj;
    },
  );
  header(BroadcastChannel, broadcastChannelPrototype, "BroadcastChannel", 1);
  getter(broadcastChannelPrototype, "name", (receiver, _args): unknown => {
    return ensureBroadcastChannel(receiver).name;
  });
  function broadcastEventHandler(
    name: "onmessage" | "onmessageerror",
    eventType: "message" | "messageerror",
  ): void {
    builtinAccessor(
      broadcastChannelPrototype,
      name,
      builtinFunction(
        realm.functionPrototype,
        "get " + name,
        0,
        (receiver, _args): unknown => {
          const state = ensureBroadcastChannel(receiver);
          return (
            (name === "onmessage" ? state.onmessage : state.onmessageerror) ??
            null
          );
        },
        hooks,
      ),
      builtinFunction(
        realm.functionPrototype,
        "set " + name,
        1,
        (receiver, args): unknown => {
          const state = ensureBroadcastChannel(receiver);
          const previousEntry =
            name === "onmessage"
              ? state.onmessageEntry
              : state.onmessageerrorEntry;
          if (previousEntry !== undefined)
            removeWebEventTargetListener(state.targetState, previousEntry);
          if (name === "onmessage") {
            state.onmessage = undefined;
            state.onmessageEntry = undefined;
          } else {
            state.onmessageerror = undefined;
            state.onmessageerrorEntry = undefined;
          }
          const candidate = viewObjectValue(args[0], realm.objectPrototype);
          if (
            candidate !== undefined &&
            isCallableObject<ScriptPropertyKey, unknown>(candidate)
          ) {
            const entry = addWebEventTargetListener(
              state.targetState,
              eventType,
              candidate,
              false,
              false,
            );
            if (name === "onmessage") {
              state.onmessage = candidate;
              state.onmessageEntry = entry;
            } else {
              state.onmessageerror = candidate;
              state.onmessageerrorEntry = entry;
            }
          }
          return undefined;
        },
        hooks,
      ),
      hooks,
    );
  }
  broadcastEventHandler("onmessage", "message");
  broadcastEventHandler("onmessageerror", "messageerror");
  method(
    broadcastChannelPrototype,
    "postMessage",
    1,
    (receiver, args): unknown => {
      const sender = ensureBroadcastChannel(receiver);
      if (sender.closed)
        throw makeDomException(
          "BroadcastChannel is closed.",
          "InvalidStateError",
        );
      const value = args[0];
      const list = openBroadcastChannels.get(sender.name);
      const localReceivers: BroadcastChannelState[] = [];
      if (list !== undefined) {
        for (let i = 0; i < list.length; i++) {
          const ch = list[i];
          if (ch !== undefined && ch !== sender && !ch.closed)
            localReceivers.push(ch);
        }
      }
      let validated = false;
      if (localReceivers.length > 0) {
        const clonedPairs: {
          readonly receiver: BroadcastChannelState;
          readonly port: NativeMessagePort;
        }[] = [];
        try {
          for (let i = 0; i < localReceivers.length; i++) {
            const target = localReceivers[i];
            if (target === undefined) continue;
            const pair = ports.create();
            try {
              messages.send(pair.first, value, emptyTransfer);
              pair.first.close();
              clonedPairs.push({ receiver: target, port: pair.second });
              validated = true;
            } catch (err) {
              pair.first.close();
              pair.second.close();
              throw err;
            }
          }
        } catch (err) {
          for (let i = 0; i < clonedPairs.length; i++) {
            const item = clonedPairs[i];
            if (item !== undefined) item.port.close();
          }
          throw err;
        }
        for (let i = 0; i < clonedPairs.length; i++) {
          const item = clonedPairs[i];
          if (item === undefined) continue;
          reactor.loop.enqueueIO((): void => {
            const entry = item.port.take();
            if (entry === undefined || item.receiver.closed) {
              if (entry !== undefined) {
                try {
                  messages.discard(entry);
                } finally {
                  item.port.release(entry.packet);
                }
              }
              item.port.close();
              return;
            }
            let data: unknown = undefined;
            let decoded = false;
            try {
              data = messages.receive(item.port, entry);
              decoded = true;
            } catch {
              decoded = false;
            } finally {
              item.port.close();
            }
            if (decoded) dispatchBroadcastEvent(item.receiver, "message", data);
            else dispatchBroadcastEvent(item.receiver, "messageerror", null);
          });
        }
      }
      if (coordination !== undefined) {
        coordination.broadcastToRemoteIsolates(
          sender.name,
          (): NativeMessagePortGrant => {
            const pair = ports.create();
            try {
              pair.second.inspect();
              messages.send(pair.first, value, emptyTransfer);
              pair.first.close();
              validated = true;
              return pair.second.transfer();
            } catch (err) {
              pair.first.close();
              pair.second.close();
              throw err;
            }
          },
        );
      }
      if (!validated) {
        // Even with zero receivers, HTML/Node spec requires structured-clone validation.
        const probe = ports.create();
        try {
          messages.send(probe.first, value, emptyTransfer);
        } finally {
          probe.first.close();
          probe.second.close();
        }
      }
      return undefined;
    },
  );
  method(broadcastChannelPrototype, "close", 0, (receiver, _args): unknown => {
    closeBroadcastChannel(ensureBroadcastChannel(receiver));
    return undefined;
  });
  method(broadcastChannelPrototype, "ref", 0, (receiver, _args): unknown => {
    const state = ensureBroadcastChannel(receiver);
    if (!state.closed && !state.referenced) {
      state.referenced = true;
      state.refHandle = reactor.loop.retain();
    }
    return receiver;
  });
  method(broadcastChannelPrototype, "unref", 0, (receiver, _args): unknown => {
    const state = ensureBroadcastChannel(receiver);
    if (state.referenced) {
      state.referenced = false;
      const handle = state.refHandle;
      if (handle !== undefined) {
        state.refHandle = undefined;
        handle.close();
      }
    }
    return receiver;
  });

  // --- postMessageToThread ---
  const postMessageToThread = builtinFunction(
    realm.functionPrototype,
    "postMessageToThread",
    4,
    (_receiver, args): unknown => {
      const promiseCtor = realm.promiseConstructor;
      if (promiseCtor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
      const cap = newPromiseCapability(promiseCtor, realm, hooks);
      try {
        const targetId = args[0];
        const value = args[1];
        let rawTransfer: unknown = undefined;
        let rawTimeout: unknown = undefined;
        if (args.length === 3 && typeof args[2] === "number") {
          rawTimeout = args[2];
        } else {
          rawTransfer = args[2];
          rawTimeout = args[3];
        }
        if (targetId === options.threadId) {
          cap.reject(
            makeCodedError(
              "error",
              "ERR_WORKER_MESSAGING_SAME_THREAD",
              "Cannot send a message to the same thread",
            ),
          );
          return cap.promise;
        }
        if (rawTimeout !== undefined) {
          if (typeof rawTimeout !== "number") {
            cap.reject(
              makeCodedError(
                "type",
                "ERR_INVALID_ARG_TYPE",
                'The "timeout" argument must be of type number.',
              ),
            );
            return cap.promise;
          }
          if (Number.isNaN(rawTimeout) || rawTimeout < 0) {
            cap.reject(
              makeCodedError(
                "range",
                "ERR_OUT_OF_RANGE",
                'The value of "timeout" is out of range. It must be >= 0. Received ' +
                  String(rawTimeout),
              ),
            );
            return cap.promise;
          }
        }
        const hub = coordination;
        if (
          typeof targetId !== "number" ||
          !Number.isSafeInteger(targetId) ||
          targetId < 0 ||
          hub === undefined ||
          !hub.canReceiveWorkerMessage(targetId)
        ) {
          cap.reject(
            makeCodedError(
              "error",
              "ERR_WORKER_MESSAGING_FAILED",
              "Cannot find the destination thread or listener",
            ),
          );
          return cap.promise;
        }
        const list = transferList(rawTransfer, false);
        const pair = ports.create();
        let grant: NativeMessagePortGrant;
        try {
          pair.second.inspect();
          messages.send(pair.first, value, list);
          if (list.length !== 0) pruneTransferred(list);
          pair.first.close();
          grant = pair.second.transfer();
        } catch (err) {
          pair.first.close();
          pair.second.close();
          throw err;
        }
        const msgId = hub.nextSequence();
        const loopRef = reactor.loop.retain();
        let timeoutHandle: EventLoopHandle | undefined = undefined;
        if (typeof rawTimeout === "number" && Number.isFinite(rawTimeout)) {
          timeoutHandle = reactor.loop.scheduleDeadline((): void => {
            const pending = pendingWorkerMessages.get(msgId);
            if (pending === undefined) return;
            pendingWorkerMessages.delete(msgId);
            pending.timeoutHandle = undefined;
            pending.loopRef.close();
            pending.cap.reject(
              makeCodedError(
                "error",
                "ERR_WORKER_MESSAGING_TIMEOUT",
                "Sending a message to another thread timed out",
              ),
            );
          }, nowMs() + rawTimeout);
        }
        const pendingRecord: PendingWorkerMessage = {
          cap,
          loopRef,
          timeoutHandle,
        };
        pendingWorkerMessages.set(msgId, pendingRecord);
        const sent = hub.sendWorkerMessage(
          targetId,
          msgId,
          options.threadId,
          grant,
        );
        if (!sent) {
          pendingWorkerMessages.delete(msgId);
          loopRef.close();
          if (timeoutHandle !== undefined) timeoutHandle.close();
          ports.discard(grant);
          cap.reject(
            makeCodedError(
              "error",
              "ERR_WORKER_MESSAGING_FAILED",
              "Cannot find the destination thread or listener",
            ),
          );
        }
      } catch (err) {
        cap.reject(err);
      }
      return cap.promise;
    },
    hooks,
  );

  // --- locks (Web Locks API: LockManager) ---
  method(lockManagerPrototype, "request", 2, (_receiver, args): unknown => {
    const promiseCtor = realm.promiseConstructor;
    if (promiseCtor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
    const cap = newPromiseCapability(promiseCtor, realm, hooks);
    try {
      if (args.length < 2) {
        cap.reject(
          makeCodedError(
            "type",
            "ERR_MISSING_ARGS",
            "locks.request requires at least 2 arguments",
          ),
        );
        return cap.promise;
      }
      const name = toScriptString(args[0]);
      const rawOptions = args.length >= 3 ? args[1] : undefined;
      const rawCallback = args.length >= 3 ? args[2] : args[1];
      const callback = viewObjectValue(rawCallback, realm.objectPrototype);
      if (
        callback === undefined ||
        !isCallableObject<ScriptPropertyKey, unknown>(callback)
      ) {
        cap.reject(
          makeCodedError(
            "type",
            "ERR_INVALID_ARG_TYPE",
            'The "callback" argument must be of type function.',
          ),
        );
        return cap.promise;
      }
      let mode: "exclusive" | "shared" = "exclusive";
      let ifAvailable = false;
      let steal = false;
      let signalObj: ScriptObject | undefined = undefined;
      if (rawOptions !== undefined && rawOptions !== null) {
        const opts = viewObjectValue(rawOptions, realm.objectPrototype);
        if (opts === undefined) {
          cap.reject(
            makeCodedError(
              "type",
              "ERR_INVALID_ARG_TYPE",
              'The "options" argument must be of type object.',
            ),
          );
          return cap.promise;
        }
        const rawMode = read(opts, "mode");
        if (rawMode !== undefined) {
          const modeStr = toScriptString(rawMode);
          if (modeStr !== "exclusive" && modeStr !== "shared") {
            cap.reject(
              makeCodedError(
                "type",
                "ERR_INVALID_ARG_VALUE",
                "mode value '" +
                  modeStr +
                  "' is not a valid enum value of type LockMode.",
              ),
            );
            return cap.promise;
          }
          mode = modeStr;
        }
        ifAvailable = toBool(read(opts, "ifAvailable"));
        steal = toBool(read(opts, "steal"));
        const rawSignal = read(opts, "signal");
        if (rawSignal !== undefined) {
          const sig = viewObjectValue(rawSignal, realm.objectPrototype);
          if (sig === undefined || getWebEventTargetState(sig) === undefined) {
            cap.reject(
              makeCodedError(
                "type",
                "ERR_INVALID_ARG_TYPE",
                'The "options.signal" property must be an instance of AbortSignal.',
              ),
            );
            return cap.promise;
          }
          signalObj = sig;
        }
      }
      if (name.startsWith("-")) {
        cap.reject(
          makeDomException(
            "Lock name may not start with hyphen",
            "NotSupportedError",
          ),
        );
        return cap.promise;
      }
      if (steal && ifAvailable) {
        cap.reject(
          makeDomException(
            "ifAvailable and steal are mutually exclusive",
            "NotSupportedError",
          ),
        );
        return cap.promise;
      }
      if (steal && mode !== "exclusive") {
        cap.reject(
          makeDomException(
            'mode: "shared" and steal are mutually exclusive',
            "NotSupportedError",
          ),
        );
        return cap.promise;
      }
      if (signalObj !== undefined && (steal || ifAvailable)) {
        cap.reject(
          makeDomException(
            "signal cannot be used with steal or ifAvailable",
            "NotSupportedError",
          ),
        );
        return cap.promise;
      }
      if (signalObj !== undefined && read(signalObj, "aborted") === true) {
        const reason = read(signalObj, "reason");
        cap.reject(
          reason !== undefined
            ? reason
            : makeDomException("The operation was aborted", "AbortError"),
        );
        return cap.promise;
      }
      const acquired =
        coordination !== undefined
          ? coordination.acquireLock(name, mode, ifAvailable, steal)
          : localAcquireLock(name, mode, ifAvailable, steal);
      const stolenLocal = acquired.stolenLocal;
      for (let i = 0; i < stolenLocal.length; i++) {
        const stolenId = stolenLocal[i];
        if (stolenId !== undefined) handleLockStolen(stolenId);
      }
      if (acquired.granted) {
        enqueueScriptJob(
          realm.agent,
          (): void => {
            runGrantedLockCallback(acquired.reqId, name, mode, callback, cap);
          },
          realm.executionContext,
        );
        return cap.promise;
      }
      if (ifAvailable) {
        enqueueScriptJob(
          realm.agent,
          (): void => {
            const called = callObjectValue(
              callback,
              undefined,
              [null],
              realm.objectPrototype,
            );
            if (called.error !== "none") {
              cap.reject(called.value);
              return;
            }
            settleCallbackResult(called.value, (ok, val): void => {
              if (ok) cap.resolve(val);
              else cap.reject(val);
            });
          },
          realm.executionContext,
        );
        return cap.promise;
      }
      const reqId = acquired.reqId;
      const loopRef = reactor.loop.retain();
      let abortCleanup: (() => void) | undefined = undefined;
      if (signalObj !== undefined) {
        const sigTarget = signalObj;
        const sigState = getWebEventTargetState(sigTarget);
        if (sigState !== undefined) {
          const onAbortFn = createCallableObject<ScriptPropertyKey, unknown>(
            realm.functionPrototype,
            (_r, _a): unknown => {
              const pending = pendingLockRequests.get(reqId);
              if (pending === undefined) return undefined;
              pendingLockRequests.delete(reqId);
              pending.abortCleanup = undefined;
              pending.loopRef.close();
              releaseLockAndDispatch(reqId);
              const reason = read(sigTarget, "reason");
              pending.cap.reject(
                reason !== undefined
                  ? reason
                  : makeDomException("The operation was aborted", "AbortError"),
              );
              return undefined;
            },
            realm.executionContext,
          );
          const entry = addWebEventTargetListener(
            sigState,
            "abort",
            onAbortFn,
            true,
            false,
          );
          abortCleanup = (): void => {
            removeWebEventTargetListener(sigState, entry);
          };
        }
      }
      pendingLockRequests.set(reqId, {
        reqId,
        name,
        mode,
        callback,
        cap,
        loopRef,
        abortCleanup,
      });
    } catch (err) {
      cap.reject(err);
    }
    return cap.promise;
  });
  method(lockManagerPrototype, "query", 0, (_receiver, _args): unknown => {
    const promiseCtor = realm.promiseConstructor;
    if (promiseCtor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
    const cap = newPromiseCapability(promiseCtor, realm, hooks);
    try {
      const snapshot =
        coordination !== undefined
          ? coordination.queryLocks()
          : localQueryLocks();
      const heldValues: unknown[] = [];
      for (let i = 0; i < snapshot.held.length; i++) {
        const item = snapshot.held[i];
        if (item === undefined) continue;
        const infoObj = createObject<ScriptPropertyKey, unknown>(
          realm.objectPrototype,
        );
        property(infoObj, "name", item.name);
        property(infoObj, "mode", item.mode);
        property(infoObj, "clientId", item.clientId);
        heldValues.push(infoObj);
      }
      const pendingValues: unknown[] = [];
      for (let i = 0; i < snapshot.pending.length; i++) {
        const item = snapshot.pending[i];
        if (item === undefined) continue;
        const infoObj = createObject<ScriptPropertyKey, unknown>(
          realm.objectPrototype,
        );
        property(infoObj, "name", item.name);
        property(infoObj, "mode", item.mode);
        property(infoObj, "clientId", item.clientId);
        pendingValues.push(infoObj);
      }
      const result = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      property(
        result,
        "held",
        createArrayFromList(heldValues, 0, realm.arrayPrototype, realm, hooks),
      );
      property(
        result,
        "pending",
        createArrayFromList(
          pendingValues,
          0,
          realm.arrayPrototype,
          realm,
          hooks,
        ),
      );
      cap.resolve(result);
    } catch (err) {
      cap.reject(err);
    }
    return cap.promise;
  });
  const locks = createObject<ScriptPropertyKey, unknown>(lockManagerPrototype);

  // --- moveMessagePortToContext ---
  const moveMessagePortToContext = builtinFunction(
    realm.functionPrototype,
    "moveMessagePortToContext",
    2,
    (_receiver, args): unknown => {
      const endpoint = ensurePort(args[0]);
      const sandboxObj = viewObjectValue(args[1], realm.objectPrototype);
      const lookupContextRealm = realm.vmContextRealm;
      const targetRealm =
        sandboxObj === undefined || lookupContextRealm === undefined
          ? undefined
          : lookupContextRealm(sandboxObj);
      if (targetRealm === undefined)
        return invalidArgType("Invalid context argument");
      const targetHooks = targetRealm.objectHooks;
      const ctxPortProto = createObject<ScriptPropertyKey, unknown>(
        targetRealm.objectPrototype,
      );
      let movedPort: ScriptObject;
      if (endpoint.closed || !endpoint.port.isOpen()) {
        movedPort = createObject<ScriptPropertyKey, unknown>(ctxPortProto);
        builtinProperty(
          movedPort,
          "postMessage",
          builtinFunction(
            targetRealm.functionPrototype,
            "postMessage",
            2,
            (_r, _a): unknown => undefined,
            targetHooks,
          ),
          true,
          true,
          targetHooks,
        );
        builtinProperty(
          movedPort,
          "start",
          builtinFunction(
            targetRealm.functionPrototype,
            "start",
            0,
            (_r, _a): unknown => undefined,
            targetHooks,
          ),
          true,
          true,
          targetHooks,
        );
        builtinProperty(
          movedPort,
          "close",
          builtinFunction(
            targetRealm.functionPrototype,
            "close",
            0,
            (_r, _a): unknown => undefined,
            targetHooks,
          ),
          true,
          true,
          targetHooks,
        );
        builtinProperty(
          movedPort,
          "ref",
          builtinFunction(
            targetRealm.functionPrototype,
            "ref",
            0,
            (r, _a): unknown => r,
            targetHooks,
          ),
          true,
          true,
          targetHooks,
        );
        builtinProperty(
          movedPort,
          "unref",
          builtinFunction(
            targetRealm.functionPrototype,
            "unref",
            0,
            (r, _a): unknown => r,
            targetHooks,
          ),
          true,
          true,
          targetHooks,
        );
        return movedPort;
      }
      const grant = endpoint.port.transfer();
      closePort(endpoint, false);
      const adopted = ports.adopt(grant);
      const adoptedPort = makePort(adopted);
      const adoptedEndpoint = lookupPortObject(adoptedPort);
      setPrototype<ScriptPropertyKey, unknown>(adoptedPort, ctxPortProto);
      builtinProperty(
        ctxPortProto,
        "postMessage",
        builtinFunction(
          targetRealm.functionPrototype,
          "postMessage",
          2,
          (_r, callArgs): unknown => {
            if (adoptedEndpoint === undefined) return undefined;
            const list = transferList(callArgs[1], true);
            messages.send(adoptedEndpoint.port, callArgs[0], list);
            if (list.length !== 0) pruneTransferred(list);
            return undefined;
          },
          targetHooks,
        ),
        true,
        true,
        targetHooks,
      );
      builtinProperty(
        ctxPortProto,
        "start",
        builtinFunction(
          targetRealm.functionPrototype,
          "start",
          0,
          (_r, _a): unknown => {
            if (
              adoptedEndpoint !== undefined &&
              !adoptedEndpoint.closed &&
              adoptedEndpoint.port.isOpen()
            ) {
              adoptedEndpoint.started = true;
              syncPortWatch(adoptedEndpoint);
            }
            return undefined;
          },
          targetHooks,
        ),
        true,
        true,
        targetHooks,
      );
      builtinProperty(
        ctxPortProto,
        "close",
        builtinFunction(
          targetRealm.functionPrototype,
          "close",
          0,
          (_r, _a): unknown => {
            if (adoptedEndpoint !== undefined && !adoptedEndpoint.closed)
              closePort(adoptedEndpoint, true);
            return undefined;
          },
          targetHooks,
        ),
        true,
        true,
        targetHooks,
      );
      builtinProperty(
        ctxPortProto,
        "ref",
        builtinFunction(
          targetRealm.functionPrototype,
          "ref",
          0,
          (r, _a): unknown => {
            if (adoptedEndpoint !== undefined && !adoptedEndpoint.closed) {
              adoptedEndpoint.referenced = true;
              syncPortWatch(adoptedEndpoint);
            }
            return r;
          },
          targetHooks,
        ),
        true,
        true,
        targetHooks,
      );
      builtinProperty(
        ctxPortProto,
        "unref",
        builtinFunction(
          targetRealm.functionPrototype,
          "unref",
          0,
          (r, _a): unknown => {
            if (adoptedEndpoint !== undefined && !adoptedEndpoint.closed) {
              adoptedEndpoint.referenced = false;
              syncPortWatch(adoptedEndpoint);
            }
            return r;
          },
          targetHooks,
        ),
        true,
        true,
        targetHooks,
      );
      builtinAccessor(
        ctxPortProto,
        "onmessage",
        builtinFunction(
          targetRealm.functionPrototype,
          "get onmessage",
          0,
          (_r, _a): unknown => adoptedEndpoint?.onmessage ?? null,
          targetHooks,
        ),
        builtinFunction(
          targetRealm.functionPrototype,
          "set onmessage",
          1,
          (_r, setArgs): unknown => {
            if (adoptedEndpoint === undefined) return undefined;
            const state = adoptedEndpoint.targetState;
            const prev = adoptedEndpoint.onmessageEntry;
            if (prev !== undefined && state !== undefined)
              removeWebEventTargetListener(state, prev);
            adoptedEndpoint.onmessage = undefined;
            adoptedEndpoint.onmessageEntry = undefined;
            const fn = viewObjectValue(setArgs[0], targetRealm.objectPrototype);
            if (
              fn !== undefined &&
              isCallableObject<ScriptPropertyKey, unknown>(fn) &&
              state !== undefined &&
              !adoptedEndpoint.closed
            ) {
              adoptedEndpoint.onmessage = fn;
              adoptedEndpoint.onmessageEntry = addWebEventTargetListener(
                state,
                "message",
                fn,
                false,
                false,
              );
              adoptedEndpoint.started = true;
              adoptedEndpoint.referenced = true;
              syncPortWatch(adoptedEndpoint);
            }
            return undefined;
          },
          targetHooks,
        ),
        targetHooks,
      );
      return adoptedPort;
    },
    hooks,
  );

  function toBool(value: unknown): boolean {
    if (
      value === undefined ||
      value === null ||
      value === false ||
      value === 0 ||
      value === ""
    )
      return false;
    if (typeof value === "number" && Number.isNaN(value)) return false;
    return true;
  }
  function limits(value: unknown): WorkerResourceLimits {
    const object = viewObjectValue(value, realm.objectPrototype);
    function amount(name: string): number | undefined {
      if (object === undefined) return undefined;
      const setting = read(object, name);
      if (
        typeof setting !== "number" ||
        !Number.isFinite(setting) ||
        setting <= 0
      )
        return undefined;
      return setting;
    }
    return {
      maxYoungGenerationSizeMb: amount("maxYoungGenerationSizeMb"),
      maxOldGenerationSizeMb: amount("maxOldGenerationSizeMb"),
      codeRangeSizeMb: amount("codeRangeSizeMb"),
      stackSizeMb: amount("stackSizeMb"),
    };
  }
  function limitsObject(
    limits: WorkerResourceLimits | undefined,
  ): ScriptObject {
    const object = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    if (limits !== undefined) {
      property(
        object,
        "maxYoungGenerationSizeMb",
        limits.maxYoungGenerationSizeMb ?? 0,
      );
      property(
        object,
        "maxOldGenerationSizeMb",
        limits.maxOldGenerationSizeMb ?? 0,
      );
      property(object, "codeRangeSizeMb", limits.codeRangeSizeMb ?? 0);
      property(object, "stackSizeMb", limits.stackSizeMb ?? 0);
    }
    return object;
  }
  function createFallbackReadable(initialEnded: boolean): WorkerStdioReadable {
    const stream = createObject<ScriptPropertyKey, unknown>(activeEmitterProto);
    const id = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(stream).internalIdentity = id;
    if (hasExternalEventEmitter) {
      callObjectValue(
        activeEventEmitter,
        stream,
        emptyArgs,
        realm.objectPrototype,
      );
    }
    const queue: unknown[] = [];
    let encoding: string | undefined = undefined;
    let ended = initialEnded;
    let endEmitted = false;
    let flowing = false;
    const waiters: ScriptPromiseCapability[] = [];
    function formatChunk(chunk: unknown): unknown {
      if (encoding === undefined) return chunk;
      if (typeof chunk === "string") return chunk;
      const obj = viewObjectValue(chunk, realm.objectPrototype);
      if (obj !== undefined) {
        const buf = exoticSlots(obj).internalTypedArrayData;
        if (buf !== undefined) {
          const abData = exoticSlots(buf.buffer).internalArrayBufferData?.data;
          if (abData !== undefined) {
            const len =
              buf.length !== undefined
                ? buf.length
                : Math.max(0, abData.length - buf.byteOffset);
            const slice = abData.subarray(
              buf.byteOffset,
              Math.min(abData.length, buf.byteOffset + len),
            );
            return new TextDecoder().decode(slice);
          }
        }
      }
      return toScriptString(chunk);
    }
    function emitStream(event: string, arg?: unknown): void {
      const emitFn = read(stream, "emit");
      const emitObj = viewObjectValue(emitFn, realm.objectPrototype);
      if (
        emitObj !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(emitObj)
      ) {
        const emitArgs: unknown[] = arg === undefined ? [event] : [event, arg];
        callObjectValue(emitObj, stream, emitArgs, realm.objectPrototype);
      }
    }
    function makeIterResult(value: unknown, done: boolean): ScriptObject {
      const r = createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
      property(r, "value", value);
      property(r, "done", done);
      return r;
    }
    function flush(): void {
      while (waiters.length > 0 && queue.length > 0) {
        const waiter = waiters.shift();
        const item = queue.shift();
        if (waiter !== undefined)
          waiter.resolve(makeIterResult(formatChunk(item), false));
      }
      if (flowing) {
        while (queue.length > 0) {
          const item = queue.shift();
          emitStream("data", formatChunk(item));
        }
      }
      if (ended && queue.length === 0) {
        while (waiters.length > 0) {
          const waiter = waiters.shift();
          if (waiter !== undefined)
            waiter.resolve(makeIterResult(undefined, true));
        }
        if (flowing && !endEmitted) {
          endEmitted = true;
          emitStream("end");
          emitStream("close");
        }
      }
    }
    property(stream, "readable", true);
    method(stream, "setEncoding", 1, (_r, args): unknown => {
      encoding = args[0] === undefined ? undefined : toScriptString(args[0]);
      return stream;
    });
    method(stream, "read", 0, (_r, _args): unknown => {
      if (queue.length === 0) return null;
      return formatChunk(queue.shift());
    });
    method(stream, "resume", 0, (_r, _args): unknown => {
      flowing = true;
      flush();
      return stream;
    });
    method(stream, "pause", 0, (_r, _args): unknown => {
      flowing = false;
      return stream;
    });
    method(stream, "destroy", 0, (_r, _args): unknown => {
      ended = true;
      queue.length = 0;
      flush();
      return stream;
    });
    const baseOn = read(stream, "on");
    const baseOnObj = viewObjectValue(baseOn, realm.objectPrototype);
    const wrapOn: ObjectCall<unknown> = (receiver, args): unknown => {
      if (
        baseOnObj !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(baseOnObj)
      ) {
        const res = callObjectValue(
          baseOnObj,
          receiver,
          args,
          realm.objectPrototype,
        );
        if (res.error !== "none") throw res.value;
      }
      if (args[0] === "data") {
        flowing = true;
        reactor.loop.enqueuePending(flush);
      }
      return receiver;
    };
    method(stream, "on", 2, wrapOn);
    method(stream, "addListener", 2, wrapOn);
    const asyncIterSym = wellKnownSymbol(realm.symbolRegistry, "asyncIterator");
    const asyncIterFn = builtinFunction(
      realm.functionPrototype,
      "[Symbol.asyncIterator]",
      0,
      (_r, _args): unknown => {
        const iterator = createObject<ScriptPropertyKey, unknown>(
          realm.objectPrototype,
        );
        method(iterator, "next", 0, (_ir, _ia): unknown => {
          const ctor = realm.promiseConstructor;
          if (ctor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
          const cap = newPromiseCapability(ctor, realm, hooks);
          if (queue.length > 0) {
            cap.resolve(makeIterResult(formatChunk(queue.shift()), false));
          } else if (ended) {
            cap.resolve(makeIterResult(undefined, true));
          } else {
            waiters.push(cap);
          }
          return cap.promise;
        });
        method(iterator, "return", 0, (_ir, _ia): unknown => {
          const ctor = realm.promiseConstructor;
          if (ctor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
          const cap = newPromiseCapability(ctor, realm, hooks);
          cap.resolve(makeIterResult(undefined, true));
          return cap.promise;
        });
        builtinProperty(
          iterator,
          asyncIterSym,
          builtinFunction(
            realm.functionPrototype,
            "[Symbol.asyncIterator]",
            0,
            (_ir, _ia): unknown => iterator,
            hooks,
          ),
          true,
          true,
          hooks,
        );
        return iterator;
      },
      hooks,
    );
    builtinProperty(stream, asyncIterSym, asyncIterFn, true, true, hooks);
    return {
      stream,
      push(chunk: unknown): void {
        if (ended) return;
        queue.push(chunk);
        flush();
      },
      end(): void {
        if (ended) return;
        ended = true;
        flush();
      },
    };
  }
  function createParentReadable(initialEnded: boolean): WorkerStdioReadable {
    const ctors = resolveStreamConstructors();
    if (ctors !== undefined) {
      const opts = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      method(opts, "read", 0, (_r, _a): unknown => undefined);
      const ctorArgs: unknown[] = [opts];
      const built = constructObject<ScriptPropertyKey, unknown>(
        ctors.Readable,
        ctorArgs,
        { object: ctors.Readable, value: ctors.Readable },
        undefined,
      );
      if (built.error === "none") {
        const stream = viewObjectValue(built.value, realm.objectPrototype);
        if (stream !== undefined) {
          let ended = false;
          const pushMethod = read(stream, "push");
          const pushObj = viewObjectValue(pushMethod, realm.objectPrototype);
          const wrapper: WorkerStdioReadable = {
            stream,
            push(chunk: unknown): void {
              if (ended || pushObj === undefined) return;
              const pushArgs: unknown[] = [chunk];
              callObjectValue(pushObj, stream, pushArgs, realm.objectPrototype);
            },
            end(): void {
              if (ended || pushObj === undefined) return;
              ended = true;
              const endArgs: unknown[] = [null];
              callObjectValue(pushObj, stream, endArgs, realm.objectPrototype);
            },
          };
          if (initialEnded) wrapper.end();
          return wrapper;
        }
      }
    }
    return createFallbackReadable(initialEnded);
  }
  function createParentWritable(
    onWrite: (chunk: unknown) => void,
    onEnd: () => void,
  ): ScriptObject {
    const ctors = resolveStreamConstructors();
    if (ctors !== undefined) {
      const opts = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      method(opts, "write", 3, (_r, args): unknown => {
        onWrite(args[0]);
        const cb = viewObjectValue(args[2], realm.objectPrototype);
        if (
          cb !== undefined &&
          isCallableObject<ScriptPropertyKey, unknown>(cb)
        )
          callObjectValue(cb, undefined, emptyArgs, realm.objectPrototype);
        return undefined;
      });
      method(opts, "final", 1, (_r, args): unknown => {
        onEnd();
        const cb = viewObjectValue(args[0], realm.objectPrototype);
        if (
          cb !== undefined &&
          isCallableObject<ScriptPropertyKey, unknown>(cb)
        )
          callObjectValue(cb, undefined, emptyArgs, realm.objectPrototype);
        return undefined;
      });
      const ctorArgs: unknown[] = [opts];
      const built = constructObject<ScriptPropertyKey, unknown>(
        ctors.Writable,
        ctorArgs,
        { object: ctors.Writable, value: ctors.Writable },
        undefined,
      );
      if (built.error === "none") {
        const stream = viewObjectValue(built.value, realm.objectPrototype);
        if (stream !== undefined) return stream;
      }
    }
    const stream = createObject<ScriptPropertyKey, unknown>(activeEmitterProto);
    const id = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(stream).internalIdentity = id;
    if (hasExternalEventEmitter) {
      callObjectValue(
        activeEventEmitter,
        stream,
        emptyArgs,
        realm.objectPrototype,
      );
    }
    property(stream, "writable", true);
    method(stream, "write", 1, (_r, args): unknown => {
      onWrite(args[0]);
      const maybeCb =
        typeof args[1] === "function" ||
        viewObjectValue(args[1], realm.objectPrototype) !== undefined
          ? args[1]
          : args[2];
      const cb = viewObjectValue(maybeCb, realm.objectPrototype);
      if (cb !== undefined && isCallableObject<ScriptPropertyKey, unknown>(cb))
        callObjectValue(cb, undefined, emptyArgs, realm.objectPrototype);
      return true;
    });
    method(stream, "end", 0, (_r, args): unknown => {
      if (args.length > 0 && args[0] !== undefined) {
        const firstObj = viewObjectValue(args[0], realm.objectPrototype);
        if (
          firstObj !== undefined &&
          isCallableObject<ScriptPropertyKey, unknown>(firstObj)
        ) {
          onEnd();
          callObjectValue(
            firstObj,
            undefined,
            emptyArgs,
            realm.objectPrototype,
          );
          return stream;
        }
        onWrite(args[0]);
      }
      onEnd();
      const cb = viewObjectValue(args[args.length - 1], realm.objectPrototype);
      if (cb !== undefined && isCallableObject<ScriptPropertyKey, unknown>(cb))
        callObjectValue(cb, undefined, emptyArgs, realm.objectPrototype);
      return stream;
    });
    method(stream, "destroy", 0, (_r, _args): unknown => {
      onEnd();
      return stream;
    });
    return stream;
  }
  function parseWorkerFilename(
    input: unknown,
    evalMode: boolean,
  ): {
    readonly raw: string;
    readonly path: string;
    readonly isUrl: boolean;
  } {
    if (typeof input === "string") {
      return { raw: input, path: input, isUrl: false };
    }
    if (evalMode) {
      return invalidArgType('The "filename" argument must be of type string.');
    }
    const obj = viewObjectValue(input, realm.objectPrototype);
    if (obj !== undefined) {
      const isUrlSlot = exoticSlots(obj).internalURL !== undefined;
      const href = read(obj, "href");
      const protocol = read(obj, "protocol");
      const origin = read(obj, "origin");
      if (
        isUrlSlot ||
        (typeof href === "string" &&
          typeof protocol === "string" &&
          typeof origin === "string")
      ) {
        if (protocol !== "file:")
          return typeErrorCoded(
            "ERR_INVALID_URL_SCHEME",
            "The URL must be of scheme file",
          );
        const hostname = read(obj, "hostname");
        if (
          typeof hostname === "string" &&
          hostname !== "" &&
          hostname !== "localhost"
        )
          return typeErrorCoded(
            "ERR_INVALID_FILE_URL_HOST",
            'File URL host must be "localhost" or empty',
          );
        const pathname = read(obj, "pathname");
        if (typeof pathname !== "string")
          return typeErrorCoded(
            "ERR_INVALID_FILE_URL_PATH",
            "File URL path must be a string",
          );
        const decoded = decodeFileUrlPathname(pathname);
        if (decoded === undefined)
          return typeErrorCoded(
            "ERR_INVALID_FILE_URL_PATH",
            "File URL path must not include encoded / characters",
          );
        return {
          raw: typeof href === "string" ? href : decoded,
          path: decoded,
          isUrl: true,
        };
      }
    }
    return invalidArgType(
      'The "filename" argument must be of type string or an instance of URL.',
    );
  }
  function createWorkerPerformance(state: WorkerState): ScriptObject {
    const perf = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    method(perf, "eventLoopUtilization", 0, (_r, args): unknown => {
      const util1 = args[0];
      const util2 = args[1];
      function readUtil(
        val: unknown,
        label: string,
      ): { readonly idle: number; readonly active: number } | undefined {
        if (val === undefined) return undefined;
        const obj = viewObjectValue(val, realm.objectPrototype);
        if (obj === undefined)
          return invalidArgType(
            'The "' + label + '" argument must be of type object.',
          );
        const idleVal = read(obj, "idle");
        const activeVal = read(obj, "active");
        if (typeof idleVal !== "number")
          return invalidArgType(
            'The "' + label + '.idle" property must be of type number.',
          );
        if (typeof activeVal !== "number")
          return invalidArgType(
            'The "' + label + '.active" property must be of type number.',
          );
        return { idle: idleVal, active: activeVal };
      }
      const first = readUtil(util1, "utilization1");
      const second = readUtil(util2, "utilization2");
      let idle = 0;
      let active = 0;
      const metricsFn = state.exited
        ? undefined
        : state.child?.lifecycle.metrics;
      const metrics: NativeWorkerMetrics | undefined =
        metricsFn !== undefined ? metricsFn() : undefined;
      if (metrics !== undefined && metrics.loopStartUs > 0) {
        idle = metrics.loopIdleUs / 1000;
        const elapsedMs = Math.max(idle, nowMs() - metrics.loopStartUs / 1000);
        active = Math.max(0, elapsedMs - idle);
      }
      const recentIdle = second === undefined ? idle : (first?.idle ?? idle);
      const recentActive =
        second === undefined ? active : (first?.active ?? active);
      const prior = second ?? first;
      const deltaIdle = recentIdle - (prior?.idle ?? 0);
      const deltaActive = recentActive - (prior?.active ?? 0);
      const total = deltaIdle + deltaActive;
      const out = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      property(out, "idle", deltaIdle);
      property(out, "active", deltaActive);
      property(out, "utilization", total === 0 ? 0 : deltaActive / total);
      return out;
    });
    return perf;
  }
  function createWorker(
    filename: unknown,
    settings: unknown,
    prototype: ScriptObject,
  ): ScriptObject {
    ensureEventEmitter();
    const config =
      settings === undefined || settings === null
        ? undefined
        : viewObjectValue(settings, realm.objectPrototype);
    const evalMode =
      config === undefined ? false : toBool(read(config, "eval"));
    const parsedFile = parseWorkerFilename(filename, evalMode);
    // Validate name
    let workerThreadName = "WorkerThread";
    if (config !== undefined) {
      const rawName = read(config, "name");
      if (rawName !== undefined) {
        if (typeof rawName !== "string")
          return invalidArgType(
            'The "options.name" property must be of type string.',
          );
        if (rawName.length > 0) workerThreadName = rawName;
      }
    }
    // Validate argv
    let workerArgv: string[] | undefined = undefined;
    if (config !== undefined) {
      const rawArgv = read(config, "argv");
      if (rawArgv !== undefined) {
        const argvObj = isArrayObject(rawArgv);
        if (argvObj === undefined)
          return invalidArgType(
            'The "options.argv" property must be an instance of Array.',
          );
        const elems = arrayLikeValues(argvObj, realm, hooks);
        workerArgv = [];
        for (let i = 0; i < elems.length; i++)
          workerArgv.push(toScriptString(elems[i]));
      }
    }
    // Validate execArgv
    let workerExecArgv: string[] | undefined = undefined;
    if (config !== undefined) {
      const rawExecArgv = read(config, "execArgv");
      if (rawExecArgv !== undefined) {
        const execObj = isArrayObject(rawExecArgv);
        if (execObj === undefined)
          return invalidArgType(
            'The "options.execArgv" property must be an instance of Array.',
          );
        const elems = arrayLikeValues(execObj, realm, hooks);
        workerExecArgv = [];
        for (let i = 0; i < elems.length; i++) {
          const item = elems[i];
          if (typeof item !== "string")
            return invalidArgType(
              'The "options.execArgv[' +
                String(i) +
                ']" property must be of type string.',
            );
          workerExecArgv.push(item);
        }
        const invalidFlags = findInvalidExecArgvFlags(workerExecArgv);
        if (invalidFlags.length > 0)
          return errorCoded(
            "ERR_WORKER_INVALID_EXEC_ARGV",
            "Initiated Worker with invalid execArgv flags: " +
              invalidFlags.join(", "),
          );
      }
    }
    // Validate env
    let envMode = "inherit";
    let envCopyObject: ScriptObject | undefined = undefined;
    if (config !== undefined) {
      const rawEnv = read(config, "env");
      if (rawEnv === undefined || rawEnv === null) {
        const snapFn = workerEnvSnapshot();
        const snapObj = viewObjectValue(snapFn, realm.objectPrototype);
        if (
          snapObj !== undefined &&
          isCallableObject<ScriptPropertyKey, unknown>(snapObj)
        ) {
          const snapped = callObjectValue(
            snapObj,
            undefined,
            emptyArgs,
            realm.objectPrototype,
          );
          if (snapped.error === "none") {
            const snappedObj = viewObjectValue(
              snapped.value,
              realm.objectPrototype,
            );
            if (snappedObj !== undefined) {
              envMode = "copy";
              envCopyObject = snappedObj;
            }
          }
        }
      } else if (rawEnv === shareEnvSymbol) {
        envMode = "share";
      } else {
        const envObj = viewObjectValue(rawEnv, realm.objectPrototype);
        if (envObj === undefined)
          return invalidArgType(
            'The "options.env" property must be of type object or one of undefined, null, or worker_threads.SHARE_ENV.',
          );
        envMode = "copy";
        envCopyObject = createObject<ScriptPropertyKey, unknown>(
          realm.objectPrototype,
        );
        const envKeys = ownKeys<ScriptPropertyKey, unknown>(
          envObj,
          scriptPropertyKeyOrder,
        );
        for (let i = 0; i < envKeys.length; i++) {
          const key = envKeys[i];
          if (typeof key !== "string") continue;
          const desc = getOwnProperty<ScriptPropertyKey, unknown>(envObj, key);
          if (desc === undefined || !desc.enumerable) continue;
          const val = read(envObj, key);
          if (viewSymbolValue(val) !== undefined)
            return typeError("Cannot convert a Symbol value to a string");
          property(envCopyObject, key, toScriptString(val));
        }
      }
    } else {
      const snapFn = workerEnvSnapshot();
      const snapObj = viewObjectValue(snapFn, realm.objectPrototype);
      if (
        snapObj !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(snapObj)
      ) {
        const snapped = callObjectValue(
          snapObj,
          undefined,
          emptyArgs,
          realm.objectPrototype,
        );
        if (snapped.error === "none") {
          const snappedObj = viewObjectValue(
            snapped.value,
            realm.objectPrototype,
          );
          if (snappedObj !== undefined) {
            envMode = "copy";
            envCopyObject = snappedObj;
          }
        }
      }
    }
    const captureStdout =
      config === undefined ? false : toBool(read(config, "stdout"));
    const captureStderr =
      config === undefined ? false : toBool(read(config, "stderr"));
    const captureStdin =
      config === undefined ? false : toBool(read(config, "stdin"));
    // Accept trackUnmanagedFds (boolean coerced, no-op in managed runtime).
    if (config !== undefined) read(config, "trackUnmanagedFds");

    const selected = limits(
      config === undefined ? undefined : read(config, "resourceLimits"),
    );
    const data = config === undefined ? undefined : read(config, "workerData");
    const userTransfer = transferList(
      config === undefined ? undefined : read(config, "transferList"),
      false,
    );
    if (evalMode && options.hasEvalService !== true)
      return errorCoded(
        "ERR_WORKER_EVAL_UNSUPPORTED",
        "Worker option eval: true requires a script-service-enabled image",
      );
    const plan = options.prepare(parsedFile.path, selected, evalMode);
    if (plan === undefined) {
      if (
        !evalMode &&
        !parsedFile.isUrl &&
        !isValidWorkerPathString(parsedFile.raw)
      )
        return typeErrorCoded(
          "ERR_WORKER_PATH",
          "The worker script or module filename must be an absolute path or a relative path starting with './' or '../'. Received \"" +
            parsedFile.raw +
            '"',
        );
      return errorCoded(
        "ERR_MODULE_NOT_FOUND",
        "Cannot find worker module '" + parsedFile.raw + "' in the image",
      );
    }

    const needStdioPort = captureStdout || captureStderr || captureStdin;
    const stdioPair = needStdioPort ? ports.create() : undefined;
    let stdioChildPortObject: ScriptObject | undefined = undefined;
    const boot = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    property(boot, "data", data);
    property(boot, "limits", limitsObject(plan.resourceLimits));
    property(boot, "name", workerThreadName);
    property(boot, "filename", parsedFile.path);
    property(boot, "eval", evalMode);
    if (evalMode) property(boot, "evalSource", parsedFile.path);
    if (workerArgv !== undefined) {
      const argvValues: unknown[] = [];
      for (let i = 0; i < workerArgv.length; i++)
        argvValues.push(workerArgv[i]);
      property(
        boot,
        "argv",
        createArrayFromList(argvValues, 0, realm.arrayPrototype, realm, hooks),
      );
    }
    if (workerExecArgv !== undefined) {
      const execValues: unknown[] = [];
      for (let i = 0; i < workerExecArgv.length; i++)
        execValues.push(workerExecArgv[i]);
      property(
        boot,
        "execArgv",
        createArrayFromList(execValues, 0, realm.arrayPrototype, realm, hooks),
      );
    }
    property(boot, "envMode", envMode);
    if (envCopyObject !== undefined) property(boot, "env", envCopyObject);
    if (
      environmentDataObject !== undefined &&
      environmentDataMap !== undefined &&
      environmentDataMap.size > 0
    ) {
      property(boot, "environmentData", environmentDataObject);
    }
    property(boot, "stdout", captureStdout);
    property(boot, "stderr", captureStderr);
    property(boot, "stdin", captureStdin);
    let bootTransfer: readonly unknown[] = userTransfer;
    if (stdioPair !== undefined) {
      stdioChildPortObject = makePort(stdioPair.second);
      property(boot, "stdio", stdioChildPortObject);
      const merged: unknown[] = [];
      for (let i = 0; i < userTransfer.length; i++)
        merged.push(userTransfer[i]);
      merged.push(stdioChildPortObject);
      bootTransfer = merged;
    }

    const pair = ports.create();
    const object = createObject<ScriptPropertyKey, unknown>(prototype);
    const id = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(object).internalIdentity = id;
    if (hasExternalEventEmitter) {
      callObjectValue(
        activeEventEmitter,
        object,
        emptyArgs,
        realm.objectPrototype,
      );
    }
    const weakObject = weak === undefined ? object : weak.create(object);
    const endpoint: Endpoint = {
      id,
      isWorker: true,
      liveIndex: -1,
      weakObject,
      pinnedObject: object,
      portSlot: undefined,
      port: pair.first,
      listeners: [],
      targetState: undefined,
      onmessage: undefined,
      onmessageEntry: undefined,
      onmessageerror: undefined,
      onmessageerrorEntry: undefined,
      watch: undefined,
      started: true,
      closed: false,
      referenced: true,
      onlineEmitted: false,
    };
    let status: number | undefined;
    let eof = false;
    let serializedFailure: Uint8Array | undefined;
    let failure: string | undefined;
    let failureCode: string | undefined;
    function deliverParentStdio(
      worker: WorkerState,
      parentStdio: NativeMessagePort,
      entry: NativeAgentPacketEntry,
    ): void {
      let payload: unknown;
      try {
        payload = messages.receive(parentStdio, entry);
      } catch {
        return;
      }
      const msgObj = viewObjectValue(payload, realm.objectPrototype);
      if (msgObj === undefined) return;
      const ch = read(msgObj, "c");
      const chunk = read(msgObj, "d");
      if (ch === 1) worker.stdoutStream?.push(chunk);
      else if (ch === 2) worker.stderrStream?.push(chunk);
    }
    function finishStdio(worker: WorkerState): void {
      const watchHandle = worker.stdioWatch;
      if (watchHandle !== undefined) {
        watchHandle.close();
        worker.stdioWatch = undefined;
      }
      const stdioPort = worker.stdioPort;
      if (stdioPort !== undefined) {
        if (worker.captureStdout || worker.captureStderr) {
          while (stdioPort.isOpen()) {
            const pkt = stdioPort.take();
            if (pkt === undefined) break;
            deliverParentStdio(worker, stdioPort, pkt);
          }
        }
        stdioPort.close();
        worker.stdioPort = undefined;
      }
      worker.stdoutStream?.end();
      worker.stderrStream?.end();
      removeStdioWorker(worker);
    }
    function complete(): void {
      if (!eof || status === undefined) return;
      const worker = liveWorkers.get(id);
      if (worker === undefined || worker.exited) return;
      worker.exited = true;
      const target = endpointObject(endpoint);
      try {
        if (serializedFailure !== undefined) {
          let errorValue: unknown = undefined;
          let decoded = false;
          try {
            errorValue = deserializeWorkerError(serializedFailure, realm);
            decoded = true;
          } catch (decodeError) {
            if (
              options.control?.heapExhausted() === true ||
              typeof decodeError === "function"
            )
              throw decodeError;
          }
          if (decoded) {
            emitOne(endpoint, "error", errorValue);
          } else {
            const error = createRuntimeError(
              realm,
              "error",
              workerUnserializableErrorMessage,
            );
            createDataProperty<ScriptPropertyKey, unknown>(
              error,
              "code",
              workerUnserializableErrorCode,
              hooks,
            );
            emitOne(endpoint, "error", error);
          }
        } else if (failure !== undefined) {
          const error = createRuntimeError(realm, "error", failure);
          if (failureCode !== undefined)
            createDataProperty<ScriptPropertyKey, unknown>(
              error,
              "code",
              failureCode,
              hooks,
            );
          emitOne(endpoint, "error", error);
        }
      } finally {
        for (const termination of worker.terminations)
          termination.resolve(status);
        worker.terminations.length = 0;
        removeWorkerListeners(endpoint, target, "message");
        removeWorkerListeners(endpoint, target, "messageerror");
        try {
          emitOne(endpoint, "exit", status);
        } finally {
          removeWorkerListeners(endpoint, target);
          finishStdio(worker);
          endpoint.pinnedObject = undefined;
          endpoint.weakObject = undefined;
          markWorkerExitedInMap(worker);
        }
      }
    }
    let child: NodeWorkerChild;
    let grant: NativeMessagePortGrant | undefined;
    try {
      // Workers always cross threads; materialize the shared pair before
      // encoding the boot message so the isolate-local packet pool is untouched.
      pair.second.inspect();
      messages.send(pair.first, boot, bootTransfer);
      if (bootTransfer.length !== 0) pruneTransferred(bootTransfer);
      grant = pair.second.transfer();
      const lifecycle = plan.launch({
        parentPort: grant,
        onUnclaimedParentPort: (port): void => ports.discard(port),
        onSerializedError: (bytes): void => {
          serializedFailure = bytes;
        },
        onError: (message, code): void => {
          failure = message;
          failureCode = code;
        },
        onExit: (code): void => {
          status = code;
          complete();
        },
      });
      child = { lifecycle, resourceLimits: plan.resourceLimits };
    } catch (error) {
      pair.first.close();
      if (grant === undefined) pair.second.close();
      else ports.discard(grant);
      if (stdioPair !== undefined) {
        stdioPair.first.close();
        if (stdioChildPortObject !== undefined) {
          const childEp = lookupPortObject(stdioChildPortObject);
          if (childEp !== undefined && !childEp.closed)
            closePort(childEp, false);
        }
      }
      throw error;
    }
    const state: WorkerState = {
      id,
      workerSlot: undefined,
      endpoint,
      child,
      terminations: [],
      exited: false,
      threadName: workerThreadName,
      captureStdout,
      captureStderr,
      captureStdin,
      stdoutStream: captureStdout ? createParentReadable(false) : undefined,
      stderrStream: captureStderr ? createParentReadable(false) : undefined,
      stdinStream: null,
      stdioPort: stdioPair?.first,
      stdioWatch: undefined,
    };
    if (captureStdin && stdioPair !== undefined) {
      const parentStdio = stdioPair.first;
      state.stdinStream = createParentWritable(
        (chunk): void => {
          if (state.exited || !parentStdio.isOpen()) return;
          const msg = createObject<ScriptPropertyKey, unknown>(
            realm.objectPrototype,
          );
          property(msg, "c", 0);
          property(msg, "d", chunk);
          messages.send(parentStdio, msg, emptyTransfer);
        },
        (): void => {
          if (state.exited || !parentStdio.isOpen()) return;
          const msg = createObject<ScriptPropertyKey, unknown>(
            realm.objectPrototype,
          );
          property(msg, "c", 0);
          property(msg, "e", true);
          messages.send(parentStdio, msg, emptyTransfer);
        },
      );
    }
    if ((captureStdout || captureStderr) && stdioPair !== undefined) {
      const parentStdio = stdioPair.first;
      const stdioHandle = parentStdio.watch(
        (entry): void => {
          deliverParentStdio(state, parentStdio, entry);
        },
        (): void => {
          state.stdioWatch = undefined;
          state.stdoutStream?.end();
          state.stderrStream?.end();
          if (state.stdioPort === parentStdio) {
            state.stdioPort = undefined;
            parentStdio.close();
          }
        },
      );
      stdioHandle.unref();
      state.stdioWatch = stdioHandle;
    }
    property(object, "performance", createWorkerPerformance(state));
    if (weak === undefined) workerObjects.set(id, state);
    else {
      const slot: WorkerSlot = { weakObject, worker: state };
      state.workerSlot = slot;
      workerSlots.set(id, slot);
      workerSlotIds.push(id);
      if (workerSlotIds.length >= workerSlotsPurgeAt) purgeWorkerSlots();
    }
    liveWorkers.set(id, state);
    if (stdioPair !== undefined) activeStdioWorkers.push(state);
    addLiveEndpoint(endpoint);
    watch(endpoint, (): void => {
      eof = true;
      closePort(endpoint, false);
      complete();
    });
    const publishWorker = workerThreadsChannelPublish();
    if (publishWorker !== undefined)
      callObjectValue(
        publishWorker,
        undefined,
        [object],
        realm.objectPrototype,
      );
    return object;
  }
  const Worker = createConstructorObject<ScriptPropertyKey, unknown>(
    FallbackEventEmitter,
    (_receiver, _args): unknown =>
      typeError("Worker must be constructed with new"),
    (args, target): unknown =>
      createWorker(
        args[0],
        args[1],
        viewObjectValue(
          read(ensureObject(target), "prototype"),
          realm.objectPrototype,
        ) ?? workerPrototype,
      ),
  );
  setPrototype<ScriptPropertyKey, unknown>(
    workerPrototype,
    fallbackEmitterPrototype,
  );
  header(Worker, workerPrototype, "Worker", 1);
  const workerPost = method(
    workerPrototype,
    "postMessage",
    2,
    (receiver, args): unknown => {
      const worker = ensureWorker(receiver);
      if (worker.exited) return undefined;
      const list = transferList(args[1], true);
      messages.send(worker.endpoint.port, args[0], list);
      if (list.length !== 0) pruneTransferred(list);
      return undefined;
    },
  );
  const workerPostId = realm.agent.nextObjectIdentity++;
  ensureExoticSlots(workerPost).internalIdentity = workerPostId;
  postMethods.push({
    identity: workerPostId,
    state: (receiver): Endpoint => ensureWorker(receiver).endpoint,
    exited: (receiver): boolean => ensureWorker(receiver).exited,
  });
  getter(workerPrototype, "threadId", (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    const child = worker.child;
    return worker.exited || child === undefined ? -1 : child.lifecycle.threadId;
  });
  getter(workerPrototype, "threadName", (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    return worker.exited || worker.child === undefined
      ? null
      : worker.threadName;
  });
  getter(workerPrototype, "stdin", (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    return worker.stdinStream;
  });
  getter(workerPrototype, "stdout", (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    let out = worker.stdoutStream;
    if (out === undefined) {
      out = createParentReadable(worker.exited);
      worker.stdoutStream = out;
    }
    return out.stream;
  });
  getter(workerPrototype, "stderr", (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    let err = worker.stderrStream;
    if (err === undefined) {
      err = createParentReadable(worker.exited);
      worker.stderrStream = err;
    }
    return err.stream;
  });
  getter(workerPrototype, "resourceLimits", (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    const child = worker.child;
    return limitsObject(
      worker.exited || child === undefined ? undefined : child.resourceLimits,
    );
  });
  method(workerPrototype, "ref", 0, (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    const child = worker.child;
    if (worker.exited || child === undefined) return receiver;
    child.lifecycle.ref();
    if (!worker.endpoint.closed) worker.endpoint.watch?.ref();
    return receiver;
  });
  method(workerPrototype, "unref", 0, (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    const child = worker.child;
    if (worker.exited || child === undefined) return receiver;
    child.lifecycle.unref();
    if (!worker.endpoint.closed) worker.endpoint.watch?.unref();
    return receiver;
  });
  function terminateWorker(worker: WorkerState): ScriptPromiseCapability {
    const constructor = realm.promiseConstructor;
    if (constructor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
    const result = newPromiseCapability(constructor, realm, hooks);
    const child = worker.child;
    if (worker.exited || child === undefined) result.resolve(undefined);
    else {
      worker.terminations.push(result);
      child.lifecycle.ref();
      worker.endpoint.watch?.ref();
      child.lifecycle.requestStop();
    }
    return result;
  }
  method(workerPrototype, "terminate", 0, (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    return terminateWorker(worker).promise;
  });
  function isWorkerRunning(worker: WorkerState): boolean {
    const child = worker.child;
    if (worker.exited || child === undefined) return false;
    if (worker.endpoint.onlineEmitted) return true;
    const checkOnline = child.lifecycle.isOnline;
    return checkOnline !== undefined && checkOnline();
  }
  function readWorkerMetrics(
    worker: WorkerState,
  ): NativeWorkerMetrics | undefined {
    const child = worker.child;
    if (worker.exited || child === undefined) return undefined;
    const readMetrics = child.lifecycle.metrics;
    return readMetrics !== undefined ? readMetrics() : undefined;
  }
  function notRunningError(): ScriptObject {
    return makeCodedError(
      "error",
      "ERR_WORKER_NOT_RUNNING",
      "Worker instance not running",
    );
  }
  method(
    workerPrototype,
    "getHeapStatistics",
    0,
    (receiver, _args): unknown => {
      const worker = ensureWorker(receiver);
      const constructor = realm.promiseConstructor;
      if (constructor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
      const cap = newPromiseCapability(constructor, realm, hooks);
      if (!isWorkerRunning(worker)) {
        cap.reject(notRunningError());
        return cap.promise;
      }
      const child = worker.child;
      const metrics = readWorkerMetrics(worker);
      const fallbackLimit =
        ((child?.resourceLimits.maxOldGenerationSizeMb ?? 0) +
          (child?.resourceLimits.maxYoungGenerationSizeMb ?? 0)) *
        1048576;
      const limit =
        metrics !== undefined && metrics.heapLimitBytes > 0
          ? metrics.heapLimitBytes
          : fallbackLimit;
      const total =
        metrics !== undefined && metrics.heapTotalBytes > 0
          ? metrics.heapTotalBytes
          : limit;
      const used =
        metrics !== undefined && metrics.heapUsedBytes > 0
          ? metrics.heapUsedBytes
          : 0;
      const available = Math.max(0, limit - used);
      const stats = createObject<ScriptPropertyKey, unknown>(undefined);
      property(stats, "total_heap_size", total);
      property(stats, "total_heap_size_executable", 0);
      property(stats, "total_physical_size", total);
      property(stats, "total_available_size", available);
      property(stats, "used_heap_size", used);
      property(stats, "heap_size_limit", limit);
      property(stats, "malloced_memory", 0);
      property(stats, "peak_malloced_memory", 0);
      property(stats, "does_zap_garbage", false);
      property(stats, "number_of_native_contexts", 1);
      property(stats, "number_of_detached_contexts", 0);
      property(stats, "total_global_handles_size", 0);
      property(stats, "used_global_handles_size", 0);
      property(stats, "external_memory", 0);
      cap.resolve(stats);
      return cap.promise;
    },
  );
  method(workerPrototype, "cpuUsage", 0, (receiver, args): unknown => {
    const worker = ensureWorker(receiver);
    const constructor = realm.promiseConstructor;
    if (constructor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
    const cap = newPromiseCapability(constructor, realm, hooks);
    const prev = args[0];
    let prevUser = 0;
    let prevSystem = 0;
    if (prev !== undefined) {
      const prevObj = viewObjectValue(prev, realm.objectPrototype);
      if (prevObj === undefined) {
        cap.reject(
          makeCodedError(
            "type",
            "ERR_INVALID_ARG_TYPE",
            'The "prevValue" argument must be of type object.',
          ),
        );
        return cap.promise;
      }
      const pu = read(prevObj, "user");
      const ps = read(prevObj, "system");
      if (typeof pu !== "number") {
        cap.reject(
          makeCodedError(
            "type",
            "ERR_INVALID_ARG_TYPE",
            'The "prevValue.user" property must be of type number.',
          ),
        );
        return cap.promise;
      }
      if (!Number.isFinite(pu) || pu < 0) {
        cap.reject(
          makeCodedError(
            "range",
            "ERR_OUT_OF_RANGE",
            'The value of "prevValue.user" is out of range. It must be >= 0.',
          ),
        );
        return cap.promise;
      }
      if (typeof ps !== "number") {
        cap.reject(
          makeCodedError(
            "type",
            "ERR_INVALID_ARG_TYPE",
            'The "prevValue.system" property must be of type number.',
          ),
        );
        return cap.promise;
      }
      if (!Number.isFinite(ps) || ps < 0) {
        cap.reject(
          makeCodedError(
            "range",
            "ERR_OUT_OF_RANGE",
            'The value of "prevValue.system" is out of range. It must be >= 0.',
          ),
        );
        return cap.promise;
      }
      prevUser = pu;
      prevSystem = ps;
    }
    if (!isWorkerRunning(worker)) {
      cap.reject(notRunningError());
      return cap.promise;
    }
    const metrics = readWorkerMetrics(worker);
    let userUs = 0;
    let systemUs = 0;
    if (metrics !== undefined) {
      if (metrics.cpuUserUs > 0) {
        userUs = metrics.cpuUserUs;
        systemUs = metrics.cpuSystemUs;
      } else if (metrics.loopStartUs > 0) {
        const elapsedUs = Math.max(
          0,
          Math.round(nowMs() * 1000) - metrics.loopStartUs,
        );
        userUs = Math.max(0, elapsedUs - metrics.loopIdleUs);
      }
    }
    const result = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    property(result, "user", userUs - prevUser);
    property(result, "system", systemUs - prevSystem);
    cap.resolve(result);
    return cap.promise;
  });
  method(workerPrototype, "getHeapSnapshot", 0, (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    const constructor = realm.promiseConstructor;
    if (constructor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
    const cap = newPromiseCapability(constructor, realm, hooks);
    if (!isWorkerRunning(worker)) {
      cap.reject(notRunningError());
      return cap.promise;
    }
    cap.reject(
      makeCodedError(
        "error",
        "ERR_NOT_IMPLEMENTED",
        "Worker.prototype.getHeapSnapshot() is not implemented",
      ),
    );
    return cap.promise;
  });
  const asyncDisposeSym = wellKnownSymbol(realm.symbolRegistry, "asyncDispose");
  const asyncDisposeFn = builtinFunction(
    realm.functionPrototype,
    "[Symbol.asyncDispose]",
    0,
    (receiver, _args): unknown => {
      const worker = ensureWorker(receiver);
      const constructor = realm.promiseConstructor;
      if (constructor === undefined) throw "NODE_WORKER_PROMISE_CONSTRUCTOR";
      const termCap = terminateWorker(worker);
      const doneCap = newPromiseCapability(constructor, realm, hooks);
      const termPromise = viewObjectValue(
        termCap.promise,
        realm.objectPrototype,
      );
      const thenFn =
        termPromise === undefined ? undefined : read(termPromise, "then");
      const thenObj = viewObjectValue(thenFn, realm.objectPrototype);
      if (
        termPromise !== undefined &&
        thenObj !== undefined &&
        isCallableObject<ScriptPropertyKey, unknown>(thenObj)
      ) {
        const onSettled = createCallableObject<ScriptPropertyKey, unknown>(
          realm.functionPrototype,
          (_r, _a): unknown => {
            doneCap.resolve(undefined);
            return undefined;
          },
          realm.executionContext,
        );
        const onRejected = createCallableObject<ScriptPropertyKey, unknown>(
          realm.functionPrototype,
          (_r, errArgs): unknown => {
            doneCap.reject(errArgs[0]);
            return undefined;
          },
          realm.executionContext,
        );
        const thenArgs: unknown[] = [onSettled, onRejected];
        callObjectValue(
          thenObj,
          termCap.promise,
          thenArgs,
          realm.objectPrototype,
        );
      } else {
        doneCap.resolve(undefined);
      }
      return doneCap.promise;
    },
    hooks,
  );
  builtinProperty(
    workerPrototype,
    asyncDisposeSym,
    asyncDisposeFn,
    true,
    true,
    hooks,
  );

  const parent = options.control?.claimParentPort(ports);
  const receiveMessageOnPort = builtinFunction(
    realm.functionPrototype,
    "receiveMessageOnPort",
    1,
    (_receiver, args): unknown => {
      const endpoint = ensurePort(args[0]);
      if (endpoint.closed || !endpoint.port.isOpen()) return undefined;
      const entry = endpoint.port.take();
      if (entry === undefined) return undefined;
      const result = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      property(result, "message", messages.receive(endpoint.port, entry));
      return result;
    },
    hooks,
  );
  let data: unknown = null;
  let resources = limitsObject(undefined);
  let currentThreadName = "";
  let childEvalMode = false;
  let childEvalSource: string | undefined = undefined;
  let childStdioPort: NativeMessagePort | undefined = undefined;
  let childStdioWatch: EventLoopHandle | undefined = undefined;
  let childCaptureStdout = false;
  let childCaptureStderr = false;
  let childCaptureStdin = false;
  if (parent !== undefined) {
    const entry = parent.take();
    if (entry === undefined) throw "NODE_WORKER_DATA_PACKET";
    const envelope = ensureObject(messages.receive(parent, entry));
    data = read(envelope, "data");
    resources = ensureObject(read(envelope, "limits"));
    const nameVal = read(envelope, "name");
    currentThreadName =
      typeof nameVal === "string" && nameVal.length > 0
        ? nameVal
        : "WorkerThread";
    childEvalMode = read(envelope, "eval") === true;
    const evalSrc = read(envelope, "evalSource");
    if (typeof evalSrc === "string") childEvalSource = evalSrc;
    const envModeVal = read(envelope, "envMode");
    const childEnvMode =
      typeof envModeVal === "string" ? envModeVal : "inherit";
    const childEnvObject = read(envelope, "env");
    const rawEnvData = read(envelope, "environmentData");
    const envDataObj = viewObjectValue(rawEnvData, realm.objectPrototype);
    if (envDataObj !== undefined) {
      const envDataSlots = exoticSlots(envDataObj).internalMapData;
      if (envDataSlots !== undefined) {
        environmentDataObject = envDataObj;
        environmentDataMap = envDataSlots;
      }
    }
    const rawChildArgv = read(envelope, "argv");
    const rawChildFilename = read(envelope, "filename");
    const childArgvItems: string[] = [];
    if (!childEvalMode && typeof rawChildFilename === "string")
      childArgvItems.push(rawChildFilename);
    const childArgvObj = isArrayObject(rawChildArgv);
    if (childArgvObj !== undefined) {
      const elems = arrayLikeValues(childArgvObj, realm, hooks);
      for (let i = 0; i < elems.length; i++) {
        const elem = elems[i];
        childArgvItems.push(
          typeof elem === "string"
            ? elem
            : stringValue(elem, hooks, realm).value,
        );
      }
    }
    const rawChildExecArgv = read(envelope, "execArgv");
    let childExecArgvItems: string[] | undefined = undefined;
    const childExecArgvObj = isArrayObject(rawChildExecArgv);
    if (childExecArgvObj !== undefined) {
      childExecArgvItems = [];
      const elems = arrayLikeValues(childExecArgvObj, realm, hooks);
      for (let i = 0; i < elems.length; i++) {
        const elem = elems[i];
        childExecArgvItems.push(
          typeof elem === "string"
            ? elem
            : stringValue(elem, hooks, realm).value,
        );
      }
    }
    childCaptureStdout = read(envelope, "stdout") === true;
    childCaptureStderr = read(envelope, "stderr") === true;
    childCaptureStdin = read(envelope, "stdin") === true;
    const rawStdio = read(envelope, "stdio");
    const stdioObj = viewObjectValue(rawStdio, realm.objectPrototype);
    if (stdioObj !== undefined) {
      const stdioEp = lookupPortObject(stdioObj);
      if (stdioEp !== undefined) {
        // Take direct ownership of the internal stdio port and detach its JS
        // MessagePort shell so user code and GC port reaping never see it.
        childStdioPort = stdioEp.port;
        stdioEp.closed = true;
        removeLiveEndpoint(stdioEp);
        markPortClosedInMap(stdioEp);
      }
    }
    const sendStdioChunk = (channel: number, chunk: unknown): void => {
      const port = childStdioPort;
      if (port === undefined || !port.isOpen()) return;
      const msg = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      property(msg, "c", channel);
      property(msg, "d", chunk);
      messages.send(port, msg, emptyTransfer);
    };
    const stdoutWriteFn = childCaptureStdout
      ? createCallableObject<ScriptPropertyKey, unknown>(
          realm.functionPrototype,
          (_r, args): unknown => {
            sendStdioChunk(1, args[0]);
            return undefined;
          },
          realm.executionContext,
        )
      : undefined;
    const stderrWriteFn = childCaptureStderr
      ? createCallableObject<ScriptPropertyKey, unknown>(
          realm.functionPrototype,
          (_r, args): unknown => {
            sendStdioChunk(2, args[0]);
            return undefined;
          },
          realm.executionContext,
        )
      : undefined;
    let stdinOnData: ScriptObject | undefined = undefined;
    let stdinOnEnd: ScriptObject | undefined = undefined;
    let stdinEnded = false;
    const stdinBuffer: unknown[] = [];
    function flushChildStdin(): void {
      const dataFn = stdinOnData;
      if (dataFn !== undefined) {
        while (stdinBuffer.length > 0) {
          const item = stdinBuffer.shift();
          const dataArgs: unknown[] = [item];
          callObjectValue(dataFn, undefined, dataArgs, realm.objectPrototype);
        }
      }
      const endFn = stdinOnEnd;
      if (stdinEnded && stdinBuffer.length === 0 && endFn !== undefined) {
        stdinOnEnd = undefined;
        callObjectValue(endFn, undefined, emptyArgs, realm.objectPrototype);
      }
    }
    function startChildStdinWatch(): void {
      const port = childStdioPort;
      if (childStdioWatch !== undefined || port === undefined || !port.isOpen())
        return;
      childStdioWatch = port.watch(
        (pkt): void => {
          let payload: unknown;
          try {
            payload = messages.receive(port, pkt);
          } catch {
            return;
          }
          const msgObj = viewObjectValue(payload, realm.objectPrototype);
          if (msgObj === undefined) return;
          if (read(msgObj, "c") !== 0) return;
          if (read(msgObj, "e") === true) {
            stdinEnded = true;
            const watchHandle = childStdioWatch;
            if (watchHandle !== undefined) {
              watchHandle.close();
              childStdioWatch = undefined;
            }
            flushChildStdin();
            return;
          }
          stdinBuffer.push(read(msgObj, "d"));
          flushChildStdin();
        },
        (): void => {
          childStdioWatch = undefined;
          stdinEnded = true;
          flushChildStdin();
        },
      );
    }
    const stdinSubscribeFn = childCaptureStdin
      ? createCallableObject<ScriptPropertyKey, unknown>(
          realm.functionPrototype,
          (_r, args): unknown => {
            stdinOnData = viewObjectValue(args[0], realm.objectPrototype);
            stdinOnEnd = viewObjectValue(args[1], realm.objectPrototype);
            flushChildStdin();
            return undefined;
          },
          realm.executionContext,
        )
      : undefined;
    const stdinStartFn = childCaptureStdin
      ? createCallableObject<ScriptPropertyKey, unknown>(
          realm.functionPrototype,
          (_r, _args): unknown => {
            startChildStdinWatch();
            return undefined;
          },
          realm.executionContext,
        )
      : undefined;
    installWorkerProcessState(
      childArgvItems,
      childExecArgvItems,
      childEnvMode,
      childEnvObject,
      stdoutWriteFn,
      stderrWriteFn,
      stdinSubscribeFn,
      stdinStartFn,
    );
  }
  let onlineSent = false;
  function notifyOnline(): void {
    if (onlineSent || parent === undefined || !parent.isOpen()) return;
    onlineSent = true;
    const mark = options.control?.markOnline;
    if (mark !== undefined) mark();
    messages.sendOnline(parent);
  }
  function attachWorkerMessageEmitter(
    emitter: (value: unknown, sourceThreadId: number) => boolean,
  ): void {
    workerMessageEmitter = emitter;
  }
  function attachEventEmitter(
    ctor: ScriptObject,
    prototype: ScriptObject,
  ): void {
    eventEmitterProvider = undefined;
    activeEventEmitter = ctor;
    activeEmitterProto = prototype;
    hasExternalEventEmitter = true;
    setPrototype<ScriptPropertyKey, unknown>(Worker, ctor);
    setPrototype<ScriptPropertyKey, unknown>(workerPrototype, prototype);
    activeEeOn = read(prototype, "on");
    activeEeAddListener = read(prototype, "addListener");
    activeEeOnce = read(prototype, "once");
    activeEeEmit = read(prototype, "emit");
  }
  function attachEventEmitterProvider(provider: () => void): void {
    if (!hasExternalEventEmitter) eventEmitterProvider = provider;
  }
  function attachStreamProvider(
    provider: () => NodeWorkerStreamConstructors | undefined,
  ): void {
    streamProvider = provider;
    cachedStreamConstructors = undefined;
  }
  function writeStdio(fd: number, text: string): boolean {
    const port = childStdioPort;
    if (port === undefined || !port.isOpen()) return false;
    if ((fd === 1 && childCaptureStdout) || (fd === 2 && childCaptureStderr)) {
      const msg = createObject<ScriptPropertyKey, unknown>(
        realm.objectPrototype,
      );
      property(msg, "c", fd);
      property(msg, "d", text);
      messages.send(port, msg, emptyTransfer);
      return true;
    }
    return false;
  }
  return {
    Worker,
    MessagePort,
    MessageChannel,
    BroadcastChannel,
    SHARE_ENV: shareEnvSymbol,
    threadId: options.threadId,
    threadName: currentThreadName,
    isMainThread: options.threadId === 0,
    isInternalThread: false,
    receiveMessageOnPort,
    parentPort: parent === undefined ? null : makePort(parent),
    workerData: data,
    resourceLimits: resources,
    setEnvironmentData,
    getEnvironmentData,
    markAsUntransferable,
    isMarkedAsUntransferable,
    markAsUncloneable,
    postMessageToThread,
    moveMessagePortToContext,
    locks,
    attachWorkerMessageEmitter,
    attachEventEmitter,
    attachEventEmitterProvider,
    attachStreamProvider,
    isEvalMode: (): boolean => childEvalMode,
    evalSource: (): string | undefined => childEvalSource,
    writeStdio,
    notifyOnline,
    post: (object, method, value, transfer): boolean => {
      const fn = viewObjectValue(method, realm.objectPrototype);
      if (fn === undefined) return false;
      const identity = exoticSlots(fn).internalIdentity;
      for (const entry of postMethods)
        if (entry.identity === identity) {
          const endpoint = entry.state(object);
          if (entry.exited(object)) return true;
          const list = transfer === undefined ? emptyTransfer : transfer;
          messages.send(endpoint.port, value, list);
          if (list.length !== 0) pruneTransferred(list);
          return true;
        }
      return false;
    },
    listen: (object, method, name, listener, once): boolean => {
      const fn = viewObjectValue(method, realm.objectPrototype);
      if (fn === undefined) return false;
      const worker = lookupWorkerObject(object);
      if (worker !== undefined) {
        const matchesWorkerMethod = once
          ? fn === activeEeOnce
          : fn === activeEeOn || fn === activeEeAddListener;
        if (!matchesWorkerMethod) return false;
        if (worker.exited) return true;
        const callback = createCallableObject<ScriptPropertyKey, unknown>(
          realm.functionPrototype,
          (_receiver, args): unknown => {
            listener(args[0]);
            return undefined;
          },
          realm.executionContext,
        );
        worker.endpoint.listeners.push({
          event: name,
          fn: callback,
          typed: listener,
          once,
          active: true,
        });
        return true;
      }
      const identity = exoticSlots(fn).internalIdentity;
      for (const entry of listenMethods)
        if (entry.identity === identity && entry.once === once) {
          const endpoint = entry.state(object);
          if (endpoint.closed && !endpoint.isWorker) return true;
          const callback = createCallableObject<ScriptPropertyKey, unknown>(
            realm.functionPrototype,
            (_receiver, args): unknown => {
              listener(args[0]);
              return undefined;
            },
            realm.executionContext,
          );
          const targetState = endpoint.targetState;
          if (targetState !== undefined) {
            addWebEventTargetListener(
              targetState,
              name,
              callback,
              once,
              true,
              listener,
            );
          } else {
            endpoint.listeners.push({
              event: name,
              fn: callback,
              typed: listener,
              once,
              active: true,
            });
            syncPortWatch(endpoint);
          }
          return true;
        }
      return false;
    },
    checkpoint,
    debugCounts: (): {
      readonly liveEndpoints: number;
      readonly liveWorkers: number;
      readonly trackedPorts: number;
      readonly trackedWorkers: number;
    } => {
      if (weak !== undefined) {
        reapAbandonedPorts();
        purgePortSlots();
        purgeWorkerSlots();
      }
      return {
        liveEndpoints: liveEndpoints.length,
        liveWorkers: liveWorkers.size,
        trackedPorts: weak !== undefined ? portSlots.size : portObjects.size,
        trackedWorkers:
          weak !== undefined ? workerSlots.size : workerObjects.size,
      };
    },
    close: (): void => {
      try {
        setWorkerMessageListenerObserver(undefined);
        const bcToClose: BroadcastChannelState[] = [];
        for (const [, ch] of broadcastChannelObjects) {
          if (ch !== undefined && !ch.closed) bcToClose.push(ch);
        }
        for (let i = 0; i < bcToClose.length; i++) {
          const ch = bcToClose[i];
          if (ch !== undefined) closeBroadcastChannel(ch);
        }
        broadcastChannelObjects.clear();
        openBroadcastChannels.clear();
        for (const [, pending] of pendingWorkerMessages) {
          if (pending !== undefined) {
            pending.loopRef.close();
            pending.timeoutHandle?.close();
          }
        }
        pendingWorkerMessages.clear();
        for (const [, pending] of pendingLockRequests) {
          if (pending !== undefined) {
            pending.abortCleanup?.();
            pending.loopRef.close();
          }
        }
        pendingLockRequests.clear();
        heldLockCaps.clear();
        localLockEntries.length = 0;
        const coord = coordination;
        if (coord !== undefined) {
          coordination = undefined;
          coord.close();
        }
        const watchHandle = childStdioWatch;
        if (watchHandle !== undefined) {
          watchHandle.close();
          childStdioWatch = undefined;
        }
        const stdioPort = childStdioPort;
        if (stdioPort !== undefined) {
          stdioPort.close();
          childStdioPort = undefined;
        }
        pendingPeerCloses.length = 0;
        while (liveEndpoints.length > 0) {
          const endpoint = liveEndpoints[liveEndpoints.length - 1];
          if (endpoint === undefined) {
            liveEndpoints.pop();
            continue;
          }
          closePort(endpoint, false);
          endpoint.listeners.length = 0;
          endpoint.pinnedObject = undefined;
          if (endpoint.liveIndex >= 0) removeLiveEndpoint(endpoint);
        }
        while (activeStdioWorkers.length > 0) {
          const worker = activeStdioWorkers.pop();
          if (worker === undefined) continue;
          const stdioWatch = worker.stdioWatch;
          if (stdioWatch !== undefined) {
            stdioWatch.close();
            worker.stdioWatch = undefined;
          }
          const workerStdioPort = worker.stdioPort;
          if (workerStdioPort !== undefined) {
            workerStdioPort.close();
            worker.stdioPort = undefined;
          }
        }
        liveWorkers.clear();
        fallbackEmitters.clear();
      } finally {
        try {
          ports.close();
        } finally {
          backing.close();
        }
      }
    },
  };
}
