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
  createArrayFromList,
  createCallableObject,
  createConstructorObject,
  createDataProperty,
  createObject,
  createRuntimeError,
  createWebCustomEvent,
  createWebMessageEvent,
  deserializeWorkerError,
  ensureExoticSlots,
  exoticSlots,
  finishWebEventDispatch,
  getProperty,
  getScriptIterator,
  getWebEventTargetState,
  hasProperty,
  initWebEventTarget,
  installWebEventIntrinsics,
  isCallableObject,
  newPromiseCapability,
  ownKeys,
  removeWebEventTargetListener,
  scriptPropertyKeyOrder,
  stepScriptIterator,
  viewObjectValue,
  wellKnownSymbol,
  type ErrorRealm,
  type ObjectCall,
  type OrdinaryObject,
  type ScriptPromiseCapability,
  type ScriptPropertyKey,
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
  type NativeWorkerLifecycle,
  type NativeWorkerThreadHost,
  type NativeWorkerTurnControl,
} from "../worker-lifecycle.ts";
import { workerThreadsChannelPublish } from "./scheduling.ts";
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
  prepare(
    filename: string,
    resourceLimits: WorkerResourceLimits,
  ): NodeWorkerPlan;
}
export interface NodeWorkerThreads {
  readonly Worker: ScriptObject;
  readonly MessageChannel: ScriptObject;
  readonly MessagePort: ScriptObject;
  readonly threadId: number;
  readonly isMainThread: boolean;
  readonly isInternalThread: boolean;
  readonly receiveMessageOnPort: ScriptObject;
  readonly parentPort: ScriptObject | null;
  readonly workerData: unknown;
  readonly resourceLimits: ScriptObject;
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
interface WorkerState {
  readonly id: number;
  workerSlot: WorkerSlot | undefined;
  readonly endpoint: Endpoint;
  child: NodeWorkerChild | undefined;
  readonly terminations: ScriptPromiseCapability[];
  exited: boolean;
}

const resourceNames: readonly string[] = [
  "maxYoungGenerationSizeMb",
  "maxOldGenerationSizeMb",
  "codeRangeSizeMb",
  "stackSizeMb",
];
const emptyTransfer: readonly unknown[] = [];
const emptyArgs: readonly unknown[] = [];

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
  function invalidArgType(message: string): never {
    const error = createRuntimeError(realm, "type");
    builtinProperty(error, "message", message, true, true, hooks);
    builtinProperty(error, "code", "ERR_INVALID_ARG_TYPE", true, true, hooks);
    throw error;
  }
  function rangeError(code: string, message: string): never {
    const error = createRuntimeError(realm, "range");
    builtinProperty(error, "message", message, true, true, hooks);
    builtinProperty(error, "code", code, true, true, hooks);
    throw error;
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
    if (weak === undefined) {
      if (workerObjects.has(worker.id))
        workerObjects.set(worker.id, exitedWorkerState);
      return;
    }
    const slot = worker.workerSlot;
    if (slot !== undefined) {
      worker.workerSlot = undefined;
      slot.worker = exitedWorkerState;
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
  function emitZero(endpoint: Endpoint, event: string): void {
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
    if (first === undefined) return;
    if (snapshot === undefined) {
      invokeListener(endpoint, first, emptyArgs);
      return;
    }
    for (let index = 0; index < snapshot.length; index++) {
      const listener = snapshot[index];
      if (listener !== undefined) invokeListener(endpoint, listener, emptyArgs);
    }
  }
  function emitOne(endpoint: Endpoint, event: string, arg: unknown): void {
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
    if (first === undefined) {
      if (event === "error") throw arg;
      return;
    }
    if (snapshot === undefined) {
      invokeListenerOne(endpoint, first, arg);
      return;
    }
    for (let index = 0; index < snapshot.length; index++) {
      const listener = snapshot[index];
      if (listener !== undefined) invokeListenerOne(endpoint, listener, arg);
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
  function eventMethods(
    prototype: ScriptObject,
    state: (receiver: unknown) => Endpoint,
    exited: (receiver: unknown) => boolean,
  ): void {
    function add(
      receiver: unknown,
      args: readonly unknown[],
      once: boolean,
    ): unknown {
      const endpoint = state(receiver);
      const name = args[0];
      if (typeof name !== "string")
        return invalidArgType('The "type" argument must be of type string');
      const fn = viewObjectValue(args[1], realm.objectPrototype);
      if (fn === undefined || !isCallableObject<ScriptPropertyKey, unknown>(fn))
        return invalidArgType(
          'The "listener" argument must be of type function',
        );
      if (endpoint.closed && (!endpoint.isWorker || exited(receiver)))
        return receiver;
      endpoint.listeners.push({ event: name, fn, once, active: true });
      syncPortWatch(endpoint);
      return receiver;
    }
    const on: ObjectCall<unknown> = (receiver, args): unknown =>
      add(receiver, args, false);
    const onFn = method(prototype, "on", 2, on);
    const onId = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(onFn).internalIdentity = onId;
    listenMethods.push({ identity: onId, once: false, state });
    const addListenerFn = method(prototype, "addListener", 2, on);
    const addListenerId = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(addListenerFn).internalIdentity = addListenerId;
    listenMethods.push({
      identity: addListenerId,
      once: false,
      state,
    });
    const onceFn = method(prototype, "once", 2, (receiver, args): unknown =>
      add(receiver, args, true),
    );
    const onceId = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(onceFn).internalIdentity = onceId;
    listenMethods.push({
      identity: onceId,
      once: true,
      state,
    });
    const remove: ObjectCall<unknown> = (receiver, args): unknown => {
      const endpoint = state(receiver);
      for (let index = endpoint.listeners.length - 1; index >= 0; index--) {
        const listener = endpoint.listeners[index];
        if (
          listener !== undefined &&
          listener.active &&
          listener.event === args[0] &&
          listener.fn === args[1]
        ) {
          endpoint.listeners.splice(index, 1);
          syncPortWatch(endpoint);
          break;
        }
      }
      return receiver;
    };
    method(prototype, "removeListener", 2, remove);
    method(prototype, "off", 2, remove);
    const post = method(
      prototype,
      "postMessage",
      2,
      (receiver, args): unknown => {
        const endpoint = state(receiver);
        if (exited(receiver)) return undefined;
        const list = transferList(args[1], true);
        messages.send(endpoint.port, args[0], list);
        if (list.length !== 0) pruneTransferred(list);
        return undefined;
      },
    );
    const postId = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(post).internalIdentity = postId;
    postMethods.push({ identity: postId, state, exited });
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
    (receiver, _args): unknown => ensureEventTarget(receiver).maxListeners,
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

  function limits(value: unknown): WorkerResourceLimits {
    const object = value === undefined ? undefined : ensureObject(value);
    const names =
      object === undefined
        ? []
        : ownKeys<ScriptPropertyKey, unknown>(object, scriptPropertyKeyOrder);
    for (const name of names)
      if (typeof name !== "string" || !resourceNames.includes(name))
        return typeError("Unsupported Worker resource limit");
    function amount(name: string): number | undefined {
      const setting = object === undefined ? undefined : read(object, name);
      if (setting === undefined) return undefined;
      if (
        typeof setting !== "number" ||
        !Number.isFinite(setting) ||
        setting <= 0
      )
        return typeError("Invalid Worker resource limit " + name);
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
      if (limits.maxYoungGenerationSizeMb !== undefined)
        property(
          object,
          "maxYoungGenerationSizeMb",
          limits.maxYoungGenerationSizeMb,
        );
      if (limits.maxOldGenerationSizeMb !== undefined)
        property(
          object,
          "maxOldGenerationSizeMb",
          limits.maxOldGenerationSizeMb,
        );
      if (limits.codeRangeSizeMb !== undefined)
        property(object, "codeRangeSizeMb", limits.codeRangeSizeMb);
      if (limits.stackSizeMb !== undefined)
        property(object, "stackSizeMb", limits.stackSizeMb);
    }
    return object;
  }
  function createWorker(
    filename: unknown,
    settings: unknown,
    prototype: ScriptObject,
  ): ScriptObject {
    if (typeof filename !== "string" || filename.length === 0)
      return typeError("Worker requires an image-local module filename");
    const config = settings === undefined ? undefined : ensureObject(settings);
    if (config !== undefined) {
      const keys = ownKeys<ScriptPropertyKey, unknown>(
        config,
        scriptPropertyKeyOrder,
      );
      for (const key of keys)
        if (
          key !== "workerData" &&
          key !== "transferList" &&
          key !== "resourceLimits"
        )
          return typeError(
            "Unsupported Worker option " +
              (typeof key === "string" ? key : "symbol"),
          );
    }
    const selected = limits(
      config === undefined ? undefined : read(config, "resourceLimits"),
    );
    const data = config === undefined ? undefined : read(config, "workerData");
    const transfer = transferList(
      config === undefined ? undefined : read(config, "transferList"),
      false,
    );
    const plan = options.prepare(filename, selected);
    const boot = createObject<ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    property(boot, "data", data);
    property(boot, "limits", limitsObject(plan.resourceLimits));
    const pair = ports.create();
    const object = createObject<ScriptPropertyKey, unknown>(prototype);
    const id = realm.agent.nextObjectIdentity++;
    ensureExoticSlots(object).internalIdentity = id;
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
    function complete(): void {
      if (!eof || status === undefined) return;
      const worker = liveWorkers.get(id);
      if (worker === undefined || worker.exited) return;
      worker.exited = true;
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
        try {
          emitOne(endpoint, "exit", status);
        } finally {
          endpoint.listeners.length = 0;
          endpoint.pinnedObject = undefined;
          endpoint.weakObject = undefined;
          worker.child = undefined;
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
      messages.send(pair.first, boot, transfer);
      if (transfer.length !== 0) pruneTransferred(transfer);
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
      throw error;
    }
    const state: WorkerState = {
      id,
      workerSlot: undefined,
      endpoint,
      child,
      terminations: [],
      exited: false,
    };
    if (weak === undefined) workerObjects.set(id, state);
    else {
      const slot: WorkerSlot = { weakObject, worker: state };
      state.workerSlot = slot;
      workerSlots.set(id, slot);
      workerSlotIds.push(id);
      if (workerSlotIds.length >= workerSlotsPurgeAt) purgeWorkerSlots();
    }
    liveWorkers.set(id, state);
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
    realm.functionPrototype,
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
  header(Worker, workerPrototype, "Worker", 1);
  eventMethods(
    workerPrototype,
    (receiver): Endpoint => ensureWorker(receiver).endpoint,
    (receiver): boolean => ensureWorker(receiver).exited,
  );
  getter(workerPrototype, "threadId", (receiver, _args): unknown => {
    const worker = ensureWorker(receiver);
    const child = worker.child;
    return worker.exited || child === undefined ? -1 : child.lifecycle.threadId;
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
  method(workerPrototype, "terminate", 0, (receiver, _args): unknown => {
    const worker = ensureWorker(receiver),
      constructor = realm.promiseConstructor;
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
    return result.promise;
  });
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
  if (parent !== undefined) {
    const entry = parent.take();
    if (entry === undefined) throw "NODE_WORKER_DATA_PACKET";
    const envelope = ensureObject(messages.receive(parent, entry));
    data = read(envelope, "data");
    resources = ensureObject(read(envelope, "limits"));
  }
  let onlineSent = false;
  function notifyOnline(): void {
    if (onlineSent || parent === undefined || !parent.isOpen()) return;
    onlineSent = true;
    messages.sendOnline(parent);
  }
  return {
    Worker,
    MessagePort,
    MessageChannel,
    threadId: options.threadId,
    isMainThread: options.threadId === 0,
    isInternalThread: false,
    receiveMessageOnPort,
    parentPort: parent === undefined ? null : makePort(parent),
    workerData: data,
    resourceLimits: resources,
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
        liveWorkers.clear();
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
