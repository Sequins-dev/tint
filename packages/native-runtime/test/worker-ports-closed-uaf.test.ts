import { promiseRecordState } from "@tint/js-runtime/promises";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  adoptByteStorage,
  byteStorageData,
  detachByteStorage,
  type ByteStorage,
} from "@tint/js-runtime/bytes";
import type * as objects from "@tint/js-runtime/objects";
import { bindHostRecordViews } from "../../js-runtime/test/ordinary-object-host-record-views.ts";
import { createNativeMessagePorts } from "../src/worker-ports.ts";
import type { NativeSharedMemoryHost } from "../src/shared-memory-host.ts";
import type { NativeWaiterParkingHost } from "../src/shared-waiters.ts";
import type { NativeWorkerThreadHost } from "../src/worker-lifecycle.ts";
import type { ReactorEventLoop } from "../src/event-loop-reactor.ts";
import type { EventLoopHandle } from "../src/event-loop.ts";
import type { NativePacketMemory } from "../src/packet-memory.ts";
import type {
  NativeWorkerBacking,
  NativeWorkerBackingGrant,
} from "../src/worker-backing.ts";

const views = bindHostRecordViews();
const { objectPrototype } = await import("@tint/js-runtime/objects");
after(() => views.deregister());
const o = await import("@tint/js-runtime/objects");
const { createNativeWorkerMessages } =
  await import("../src/worker-messages.ts");
const { createNodeWorkerThreads } =
  await import("../src/node/worker-threads.ts");
const { resolveWorkerModuleId } = await import("../src/node/worker-host.ts");
type ObjectValue = objects.OrdinaryObject<objects.ScriptPropertyKey, unknown>;

function createFakeHost() {
  const regions = new Map<number, Uint8Array>();
  let nextAddress = 0x100000;
  function locate(
    address: number,
    offset: number,
    width: number,
  ): { bytes: Uint8Array; at: number } {
    for (const [base, bytes] of regions) {
      if (
        address >= base &&
        address + offset >= base &&
        address + offset + width <= base + bytes.byteLength
      )
        return { bytes, at: address - base + offset };
    }
    throw new Error("UNMAPPED access at 0x" + (address + offset).toString(16));
  }
  const memory: NativeSharedMemoryHost = {
    mapMemory(length: number): number {
      const base = nextAddress;
      nextAddress += Math.max(length, 16384) + 16384;
      regions.set(base, new Uint8Array(length));
      return base;
    },
    unmapMemory(address: number, length: number): number {
      const existing = regions.get(address);
      if (existing === undefined || existing.byteLength !== length)
        throw new Error(
          "INVALID unmap at 0x" + address.toString(16) + " len=" + length,
        );
      regions.delete(address);
      return 0;
    },
    readSharedUnsigned(
      address: number,
      _length: number,
      offset: number,
      width: number,
      _order: number,
    ): number {
      const { bytes, at } = locate(address, offset, width);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return width === 1
        ? dv.getUint8(at)
        : width === 2
          ? dv.getUint16(at, true)
          : dv.getUint32(at, true);
    },
    writeSharedUnsigned(
      address: number,
      _length: number,
      offset: number,
      width: number,
      value: number,
      _order: number,
    ): number {
      const { bytes, at } = locate(address, offset, width);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (width === 1) dv.setUint8(at, value);
      else if (width === 2) dv.setUint16(at, value, true);
      else dv.setUint32(at, value >>> 0, true);
      return 0;
    },
    readSharedWord64(
      address: number,
      _length: number,
      offset: number,
      _order: number,
      scratch: Uint32Array,
    ): number {
      const { bytes, at } = locate(address, offset, 8);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      scratch[0] = dv.getUint32(at, true);
      scratch[1] = dv.getUint32(at + 4, true);
      return 0;
    },
    writeSharedWord64(
      address: number,
      _length: number,
      offset: number,
      _order: number,
      lo: number,
      hi: number,
    ): number {
      const { bytes, at } = locate(address, offset, 8);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      dv.setUint32(at, lo >>> 0, true);
      dv.setUint32(at + 4, hi >>> 0, true);
      return 0;
    },
    compareExchangeSharedWord64(
      address: number,
      _length: number,
      offset: number,
      eLo: number,
      eHi: number,
      rLo: number,
      rHi: number,
      scratch: Uint32Array,
    ): number {
      const { bytes, at } = locate(address, offset, 8);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const lo = dv.getUint32(at, true);
      const hi = dv.getUint32(at + 4, true);
      scratch[0] = lo;
      scratch[1] = hi;
      if (lo === eLo >>> 0 && hi === eHi >>> 0) {
        dv.setUint32(at, rLo >>> 0, true);
        dv.setUint32(at + 4, rHi >>> 0, true);
      }
      return 0;
    },
  };
  const packets: NativePacketMemory = {
    view(address: number, byteLength: number): Uint8Array {
      const { bytes, at } = locate(address, 0, byteLength);
      return bytes.subarray(at, at + byteLength);
    },
    readFloat64(address: number, _length: number, offset: number): number {
      const { bytes, at } = locate(address, offset, 8);
      return new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      ).getFloat64(at, true);
    },
    writeFloat64(
      address: number,
      _length: number,
      offset: number,
      value: number,
    ): number {
      const { bytes, at } = locate(address, offset, 8);
      new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setFloat64(
        at,
        value,
        true,
      );
      return 0;
    },
    readString(
      address: number,
      _length: number,
      offset: number,
      units: number,
    ): string {
      const { bytes, at } = locate(address, offset, units * 2);
      let out = "";
      for (let i = 0; i < units; i++)
        out += String.fromCharCode(
          (bytes[at + i * 2] ?? 0) + (bytes[at + i * 2 + 1] ?? 0) * 256,
        );
      return out;
    },
    writeString(
      address: number,
      _length: number,
      offset: number,
      value: string,
    ): number {
      const { bytes, at } = locate(address, offset, value.length * 2);
      for (let i = 0; i < value.length; i++) {
        const unit = value.charCodeAt(i);
        bytes[at + i * 2] = unit & 255;
        bytes[at + i * 2 + 1] = unit >> 8;
      }
      return 0;
    },
  };
  const parking: NativeWaiterParkingHost = { park: () => 0, wake: () => 0 };
  let nextFd = 100;
  const openFds = new Set<number>();
  const readableListeners = new Map<number, () => void>();
  const pipePeers = new Map<number, number>();
  const ioQueue: (() => void)[] = [];
  const closeQueue: (() => void)[] = [];
  const threads: NativeWorkerThreadHost = {
    entry: 0,
    exitPipe() {
      throw new Error("unexpected exitPipe");
    },
    controlPipe() {
      const input = nextFd++;
      const output = nextFd++;
      openFds.add(input);
      openFds.add(output);
      pipePeers.set(output, input);
      return { input, output };
    },
    write(fd: number): number {
      const peer = pipePeers.get(fd);
      if (peer !== undefined) {
        const listener = readableListeners.get(peer);
        if (listener !== undefined) ioQueue.push(listener);
      }
      return 1;
    },
    read(): number {
      return -35;
    },
    close(fd: number): void {
      openFds.delete(fd);
      readableListeners.delete(fd);
    },
    start(): number {
      throw new Error("unexpected start");
    },
    detach(): number {
      return 0;
    },
    wouldBlock: -35,
  };
  const reactor = {
    watchReadable(fd: number, callback: () => void): EventLoopHandle {
      let refed = true;
      readableListeners.set(fd, callback);
      const handle: EventLoopHandle = {
        kind: "handle",
        ref: () => {
          refed = true;
          return handle;
        },
        unref: () => {
          refed = false;
          return handle;
        },
        hasRef: () => refed,
        close: () => {
          readableListeners.delete(fd);
        },
      };
      return handle;
    },
    pollWhileIdle(): () => void {
      return () => {};
    },
    loop: {
      retain(): EventLoopHandle {
        let refed = true;
        const handle: EventLoopHandle = {
          kind: "handle",
          ref: () => {
            refed = true;
            return handle;
          },
          unref: () => {
            refed = false;
            return handle;
          },
          hasRef: () => refed,
          close: () => {
            refed = false;
          },
        };
        return handle;
      },
      enqueueIO(task: () => void): void {
        ioQueue.push(task);
      },
      enqueueClose(task: () => void): void {
        closeQueue.push(task);
      },
      checkpointWithin(): void {},
    },
  } as unknown as ReactorEventLoop;

  function drainTasks(): void {
    for (let rounds = 0; rounds < 64; rounds++) {
      if (ioQueue.length === 0 && closeQueue.length === 0) return;
      while (ioQueue.length > 0) ioQueue.shift()!();
      while (closeQueue.length > 0) closeQueue.shift()!();
    }
  }

  return {
    memory,
    packets,
    parking,
    threads,
    reactor,
    regions,
    openFds,
    drainTasks,
  };
}

function createRealmAndHooks() {
  const root = o.createObject<objects.ScriptPropertyKey, unknown>(undefined);
  const hooks: objects.ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: (fn, receiver, args) => {
      const result = o.callObject(fn as ObjectValue, receiver, args, undefined);
      if (result.error !== "none") throw result.value;
      return result.value;
    },
  };
  const realm = o.createErrorRealm(root, hooks);
  return { realm, hooks };
}

function createFakeBacking(): {
  backing: NativeWorkerBacking;
  mapped: Map<number, Uint8Array>;
} {
  const mapped = new Map<number, Uint8Array>();
  let nextAddress = 0x80000000;
  function allocate(length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    mapped.set(nextAddress, bytes);
    nextAddress += 16384;
    return bytes;
  }
  const backing: NativeWorkerBacking = {
    allocate,
    inspect(storage): NativeWorkerBackingGrant | undefined {
      for (const [address, bytes] of mapped)
        if (bytes === byteStorageData(storage))
          return {
            address,
            length: bytes.length,
            maximum: storage.maxByteLength,
            resizable: storage.resizable,
          };
      return undefined;
    },
    move(storage, grant): void {
      assert.equal(mapped.get(grant.address), byteStorageData(storage));
      detachByteStorage(storage);
    },
    adopt(grant, limit): ByteStorage {
      const bytes = mapped.get(grant.address);
      assert.ok(bytes);
      const storage = adoptByteStorage(
        bytes,
        grant.maximum,
        grant.resizable,
        limit,
        allocate,
      );
      assert.ok(storage.ok);
      return storage.value;
    },
    discard(grant): void {
      assert.ok(mapped.delete(grant.address));
    },
    close(): void {
      mapped.clear();
    },
  };
  return { backing, mapped };
}

test("NativeMessagePort guards owned on allocate, release, watch, take, transfer and never touches unmapped memory", () => {
  const host = createFakeHost();
  const ports = createNativeMessagePorts(
    host.memory,
    host.parking,
    host.threads,
    host.reactor,
    () => {},
    () => false,
  );
  const pair = ports.create();
  // Local channels allocate no OS pages or fds until materialized.
  assert.equal(host.regions.size, 0);
  assert.equal(host.openFds.size, 0);
  assert.ok(pair.first.inspect() !== undefined);
  assert.equal(host.regions.size, 3);
  assert.equal(host.openFds.size, 4);

  // Allocate one packet before closing both ends to verify detached release.
  const openPacket = pair.first.allocate(0);
  pair.first.close();
  assert.throws(() => pair.first.allocate(0), /message port is closed/);
  assert.throws(
    () =>
      pair.first.watch(
        () => {},
        () => {},
      ),
    /message port is closed/,
  );
  assert.throws(() => pair.first.transfer(), /message port is closed/);
  assert.equal(pair.first.take(), undefined);
  assert.equal(pair.first.inspect(), undefined);

  pair.second.close();
  // Pair page and both mailboxes are unmapped; only the carved segment remains.
  assert.equal(host.openFds.size, 0);
  assert.equal(host.regions.size, 1);

  assert.throws(() => pair.first.allocate(0), /message port is closed/);
  assert.throws(() => pair.second.allocate(0), /message port is closed/);
  assert.equal(pair.first.send(openPacket, 0), false);

  // Releasing the in-flight packet after both ends closed unmaps its segment
  // cleanly without touching the unmapped mailbox registry.
  pair.first.release(openPacket);
  assert.equal(host.regions.size, 0);
  assert.equal(host.openFds.size, 0);
});

test("worker-messages send() on closed port serializes on local scratch, detaches transfers, and never touches unmapped memory", () => {
  const host = createFakeHost();
  const { realm, hooks } = createRealmAndHooks();
  const { backing, mapped } = createFakeBacking();
  const portMap = new Map<number, ReturnType<typeof ports.create>["first"]>();
  const ports = createNativeMessagePorts(
    host.memory,
    host.parking,
    host.threads,
    host.reactor,
    () => {},
    () => false,
  );
  const messages = createNativeWorkerMessages({
    realm,
    shared: undefined,
    backing,
    ports,
    packets: host.packets,
    portForObject: (object) =>
      portMap.get(o.ensureExoticSlots(object).internalIdentity),
    objectForPort: () => {
      throw new Error("unexpected receive");
    },
  });

  function makeArrayBuffer(size: number): ObjectValue {
    const object = o.createObject<objects.ScriptPropertyKey, unknown>(
      realm.arrayBufferPrototype,
    );
    const bytes = backing.allocate(size);
    assert.ok(bytes !== undefined);
    const adopted = adoptByteStorage(
      bytes,
      size,
      false,
      realm.bufferMaxBytes,
      backing.allocate,
    );
    assert.ok(adopted.ok);
    o.ensureExoticSlots(object).internalArrayBufferData = adopted.value;
    return object;
  }

  function wrapPort(
    port: ReturnType<typeof ports.create>["first"],
  ): ObjectValue {
    const object = o.createObject<objects.ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    const id = realm.agent.nextObjectIdentity++;
    o.ensureExoticSlots(object).internalIdentity = id;
    portMap.set(id, port);
    return object;
  }

  // Case 1: Both ends closed before send().
  {
    const pair = ports.create();
    pair.first.close();
    pair.second.close();
    assert.equal(host.regions.size, 0);

    const transferred = ports.create();
    let peerClosed = false;
    transferred.second.watch(
      () => {},
      () => {
        peerClosed = true;
      },
    );
    const tpObj = wrapPort(transferred.first);
    const bufObj = makeArrayBuffer(16);
    let gets = 0;
    const payload = o.createObject<objects.ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    const getter = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      () => {
        gets++;
        return "x".repeat(4096); // exceeds initial 256-byte scratch
      },
      realm.executionContext,
    );
    o.createAccessorProperty(payload, "g", getter, false, hooks);
    o.createDataProperty(payload, "buf", bufObj, hooks);
    o.createDataProperty(payload, "tp", tpObj, hooks);

    messages.send(pair.first, payload, [bufObj, tpObj]);
    assert.equal(gets, 1);
    assert.equal(
      byteStorageData(o.ensureExoticSlots(bufObj).internalArrayBufferData!),
      undefined,
      "ArrayBuffer must be detached",
    );
    assert.equal(mapped.size, 0, "discarded transferred ArrayBuffer backing");
    assert.equal(
      transferred.first.inspect(),
      undefined,
      "transferred port must be closed",
    );
    host.drainTasks();
    assert.equal(peerClosed, true, "transferred port peer must see close");
    transferred.second.close();
    assert.equal(host.regions.size, 0);
    assert.equal(host.openFds.size, 0);
  }

  // Case 2: Reentrant getter closes BOTH ends mid-serialization and forces
  // sink.grow() past the initial packet size.
  {
    const pair = ports.create();
    const bufObj = makeArrayBuffer(32);
    let gets = 0;
    const payload = o.createObject<objects.ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    const getter = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      () => {
        gets++;
        pair.first.close();
        pair.second.close();
        return "y".repeat(65536);
      },
      realm.executionContext,
    );
    o.createAccessorProperty(payload, "trigger", getter, false, hooks);
    o.createDataProperty(payload, "buf", bufObj, hooks);

    messages.send(pair.first, payload, [bufObj]);
    assert.equal(gets, 1);
    assert.equal(
      byteStorageData(o.ensureExoticSlots(bufObj).internalArrayBufferData!),
      undefined,
    );
    ports.close();
    assert.equal(host.regions.size, 0, "no leaked shared regions");
    assert.equal(host.openFds.size, 0, "no leaked fds");
  }
});

test("node/worker-threads guards closed MessagePort and exited Worker on JS and typed post() paths", () => {
  const host = createFakeHost();
  const { realm, hooks } = createRealmAndHooks();
  let triggerWorkerExit: ((code: number) => void) | undefined;
  let launchedParentGrant:
    import("../src/worker-ports.ts").NativeMessagePortGrant | undefined;
  const module = createNodeWorkerThreads({
    realm,
    control: undefined,
    shared: undefined,
    reactor: host.reactor,
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    packets: host.packets,
    threadId: 0,
    prepare: (_filename, limits) => ({
      resourceLimits: limits,
      launch: (launchOptions) => {
        launchedParentGrant = launchOptions.parentPort;
        triggerWorkerExit = launchOptions.onExit;
        return {
          threadId: 1,
          ref() {},
          unref() {},
          hasRef: () => false,
          requestStop() {},
        };
      },
    }),
  });

  function callMethod(
    receiver: ObjectValue,
    name: string,
    args: readonly unknown[] = [],
  ): unknown {
    const fn = o.getProperty(receiver, name, receiver, hooks) as ObjectValue;
    const res = o.callObject(fn, receiver, args, undefined);
    if (res.error !== "none") throw res.value;
    return res.value;
  }

  // MessageChannel: close both ends, test postMessage, typed post(), start/ref/unref/hasRef/receiveMessageOnPort.
  const constructed = o.constructObject(
    module.MessageChannel,
    [],
    { value: module.MessageChannel, object: module.MessageChannel },
    undefined,
  );
  assert.equal(constructed.error, "none");
  const channel = constructed.value as ObjectValue;
  const port1 = o.getProperty(channel, "port1", channel, hooks) as ObjectValue;
  const port2 = o.getProperty(channel, "port2", channel, hooks) as ObjectValue;
  callMethod(port1, "close");
  callMethod(port2, "close");
  assert.equal(host.regions.size, 0);

  callMethod(port1, "postMessage", ["after-close"]);
  const postFn = o.getProperty(port1, "postMessage", port1, hooks);
  assert.equal(
    module.post(port1, postFn, "typed-after-close", undefined),
    true,
  );
  callMethod(port1, "start");
  callMethod(port1, "ref");
  callMethod(port1, "unref");
  assert.equal(callMethod(port1, "hasRef"), false);
  const recv = o.callObject(
    module.receiveMessageOnPort,
    undefined,
    [port1],
    undefined,
  );
  assert.equal(recv.error, "none");
  assert.equal(recv.value, undefined);

  // Worker: simulate child closing its port and exiting, then post via JS & typed post().
  const workerCtor = o.constructObject(
    module.Worker,
    ["./fake-worker.mjs"],
    { value: module.Worker, object: module.Worker },
    undefined,
  );
  assert.equal(workerCtor.error, "none");
  const worker = workerCtor.value as ObjectValue;
  assert.ok(launchedParentGrant !== undefined);
  assert.ok(triggerWorkerExit !== undefined);

  // Simulate child adopting and closing its parentPort (triggers EOF on parent).
  const childPorts = createNativeMessagePorts(
    host.memory,
    host.parking,
    host.threads,
    host.reactor,
    () => {},
    () => false,
  );
  const childPort = childPorts.adopt(launchedParentGrant);
  childPort.close();
  host.drainTasks();
  // Endpoint is now closed at EOF even before onExit runs!
  callMethod(worker, "postMessage", ["during-eof-race"]);
  const workerPostFn = o.getProperty(worker, "postMessage", worker, hooks);
  assert.equal(
    module.post(worker, workerPostFn, "typed-eof-race", undefined),
    true,
  );

  // Now deliver exit: worker.exited === true, pair + mailboxes are unmapped.
  triggerWorkerExit(0);
  host.drainTasks();
  assert.equal(host.regions.size, 0);
  assert.equal(o.getProperty(worker, "threadId", worker, hooks), -1);

  let gets = 0;
  const payload = o.createObject<objects.ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  const getter = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    () => {
      gets++;
      return 1;
    },
    realm.executionContext,
  );
  o.createAccessorProperty(payload, "g", getter, false, hooks);
  callMethod(worker, "postMessage", [payload]);
  assert.equal(module.post(worker, workerPostFn, payload, undefined), true);
  assert.equal(gets, 0, "postMessage on exited Worker is an immediate no-op");
  callMethod(worker, "ref");
  callMethod(worker, "unref");

  module.close();
  assert.equal(host.regions.size, 0);
  assert.equal(host.openFds.size, 0);
});

test("lazy local channels use zero fds, auto-close unwatched peers, prune registries, and reclaim abandoned ports on GC", () => {
  const host = createFakeHost();
  const { realm, hooks } = createRealmAndHooks();
  const { backing } = createFakeBacking();

  // Deterministic fake WeakStorageService so we can simulate GC clearing weak slots.
  interface FakeCell {
    key: unknown;
    value: unknown;
    ephemeron: boolean;
    cleared: boolean;
  }
  const allCells: FakeCell[] = [];
  const deadKeys = new Set<unknown>();
  const weakStorage: objects.WeakStorageService = {
    create(key, value, ephemeron) {
      const cell: FakeCell = { key, value, ephemeron, cleared: false };
      allCells.push(cell);
      return cell;
    },
    key(cell) {
      const c = cell as FakeCell;
      if (c.cleared || deadKeys.has(c.key)) return undefined;
      return c.key;
    },
    value(cell) {
      const c = cell as FakeCell;
      if (c.cleared || deadKeys.has(c.key)) return undefined;
      return c.value;
    },
    setValue(cell, value) {
      const c = cell as FakeCell;
      if (!c.cleared) c.value = value;
    },
    clear(cell) {
      const c = cell as FakeCell;
      c.cleared = true;
      c.key = undefined;
      c.value = undefined;
    },
  };
  realm.agent.weakStorage = weakStorage;

  let launchedParentGrant:
    import("../src/worker-ports.ts").NativeMessagePortGrant | undefined;
  let triggerWorkerExit: ((code: number) => void) | undefined;

  const module = createNodeWorkerThreads({
    threadId: 0,
    control: undefined,
    realm,
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    reactor: host.reactor,
    shared: undefined,
    packets: host.packets,
    prepare() {
      return {
        resourceLimits: {
          maxYoungGenerationSizeMb: undefined,
          maxOldGenerationSizeMb: undefined,
          codeRangeSizeMb: undefined,
          stackSizeMb: undefined,
        },
        launch(request) {
          launchedParentGrant = request.parentPort;
          triggerWorkerExit = (code: number) => request.onExit(code);
          return {
            threadId: 9,
            ref() {},
            unref() {},
            hasRef() {
              return true;
            },
            requestStop() {},
          };
        },
      };
    },
  });

  function callMethod(
    receiver: ObjectValue,
    name: string,
    args: readonly unknown[] = [],
  ): unknown {
    const fn = o.getProperty(receiver, name, receiver, hooks);
    const result = o.callObjectValue(fn, receiver, args, realm.objectPrototype);
    assert.equal(result.error, "none", `unexpected throw in ${name}`);
    return result.value;
  }

  function newChannel(): { port1: ObjectValue; port2: ObjectValue } {
    const constructed = o.constructObject(
      module.MessageChannel,
      [],
      { value: module.MessageChannel, object: module.MessageChannel },
      undefined,
    );
    assert.equal(constructed.error, "none");
    const ch = constructed.value as ObjectValue;
    return {
      port1: o.getProperty(ch, "port1", ch, hooks) as ObjectValue,
      port2: o.getProperty(ch, "port2", ch, hooks) as ObjectValue,
    };
  }

  // 1. 100 unclosed local channels allocate 0 fds and 0 regions.
  const openChannels: { port1: ObjectValue; port2: ObjectValue }[] = [];
  for (let i = 0; i < 100; i++) openChannels.push(newChannel());
  assert.equal(host.openFds.size, 0, "100 unclosed local channels use 0 fds");
  assert.equal(
    host.regions.size,
    0,
    "100 unclosed local channels map 0 regions",
  );
  assert.equal(module.debugCounts().liveEndpoints, 200);

  // 2. Closing only port1 of each auto-closes unwatched port2 on close phase.
  for (const ch of openChannels) {
    callMethod(ch.port1, "close");
    deadKeys.add(ch.port1);
    deadKeys.add(ch.port2);
  }
  host.drainTasks();
  assert.equal(host.openFds.size, 0);
  assert.equal(
    module.debugCounts().liveEndpoints,
    0,
    "closing port1 auto-closes unwatched port2",
  );

  // 3. Closing both ends in a loop prunes registries and leaves 0 live endpoints.
  for (let i = 0; i < 200; i++) {
    const { port1, port2 } = newChannel();
    const listener = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      () => undefined,
      realm.executionContext,
    );
    callMethod(port1, "on", ["message", listener]);
    callMethod(port1, "close");
    callMethod(port2, "close");
    deadKeys.add(port1);
    deadKeys.add(port2);
  }
  host.drainTasks();
  assert.equal(module.debugCounts().liveEndpoints, 0);
  assert.equal(module.debugCounts().trackedPorts, 0);
  assert.equal(host.openFds.size, 0);

  // 4. Abandoned unclosed port is reclaimed on GC and notifies surviving peer.
  {
    const { port1, port2 } = newChannel();
    let peerClosed = false;
    const onClose = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      () => {
        peerClosed = true;
        return undefined;
      },
      realm.executionContext,
    );
    callMethod(port2, "on", ["close", onClose]);
    assert.equal(module.debugCounts().liveEndpoints, 2);
    // Simulate GC collecting port1 (unwatched, unreachable).
    deadKeys.add(port1);
    // debugCounts() triggers reapAbandonedPorts(); drainTasks() runs peer close.
    assert.equal(module.debugCounts().liveEndpoints, 1);
    host.drainTasks();
    assert.equal(peerClosed, true, "surviving peer receives close on GC");
    assert.equal(module.debugCounts().liveEndpoints, 0);
  }

  // 5. Materialized cross-thread channel releases all 4 fds & 3 regions when
  //    ONLY the remote end closes (unwatched local peer auto-closes).
  {
    const workerCtor = o.constructObject(
      module.Worker,
      ["./fake-worker.mjs"],
      { value: module.Worker, object: module.Worker },
      undefined,
    );
    assert.equal(workerCtor.error, "none");
    const worker = workerCtor.value as ObjectValue;
    assert.ok(launchedParentGrant !== undefined);
    assert.ok(triggerWorkerExit !== undefined);
    assert.equal(module.debugCounts().liveWorkers, 1);

    // Transfer port2 of a new channel (with a pre-queued message) to the worker.
    const { port1, port2 } = newChannel();
    const transferArr = o.createArrayFromList(
      [port2],
      0,
      realm.arrayPrototype,
      realm,
      hooks,
    );
    callMethod(worker, "postMessage", [port2, transferArr]);
    // port1 is unwatched! Now adopt the worker's parentPort + transferred port2
    // and close them both from the child side without touching port1.
    const childPorts = createNativeMessagePorts(
      host.memory,
      host.parking,
      host.threads,
      host.reactor,
      (entry) => {
        // Discard any transferred port grants in the discarded packet.
        childMessages.discard(entry);
      },
      () => false,
    );
    const childMessages = createNativeWorkerMessages({
      realm,
      shared: undefined,
      backing,
      ports: childPorts,
      packets: host.packets,
      portForObject: () => undefined,
      objectForPort: () => {
        throw new Error("unexpected objectForPort");
      },
    });
    const childParent = childPorts.adopt(launchedParentGrant);
    // Drain boot message + transferred port message by closing childParent (which
    // discards the queued transferred-port grant, closing port2's side!).
    childParent.close();
    host.drainTasks();
    triggerWorkerExit(0);
    host.drainTasks();
    // Both the worker AND port1 (unwatched peer of discarded port2) must be closed!
    assert.equal(
      host.openFds.size,
      0,
      "closing remote end releases all 4 fds of materialized channel",
    );
    assert.equal(host.regions.size, 0, "all shared regions unmapped");
    assert.equal(module.debugCounts().liveWorkers, 0);
    assert.equal(module.debugCounts().liveEndpoints, 0);
    deadKeys.add(worker);
    deadKeys.add(port1);
    deadKeys.add(port2);
    assert.equal(module.debugCounts().trackedWorkers, 0);
    childPorts.close();
  }

  // 6. port1.postMessage + port1.close() -> receiveMessageOnPort(port2) delivers
  //    queued message, then returns undefined and auto-closes port2.
  {
    const { port1, port2 } = newChannel();
    callMethod(port1, "postMessage", [123]);
    callMethod(port1, "close");
    host.drainTasks();
    const first = o.callObjectValue(
      module.receiveMessageOnPort,
      undefined,
      [port2],
      realm.objectPrototype,
    );
    assert.equal(first.error, "none");
    assert.equal(
      o.getProperty(first.value as ObjectValue, "message", first.value, hooks),
      123,
    );
    const second = o.callObjectValue(
      module.receiveMessageOnPort,
      undefined,
      [port2],
      realm.objectPrototype,
    );
    assert.equal(second.error, "none");
    assert.equal(second.value, undefined);
    host.drainTasks();
    assert.equal(module.debugCounts().liveEndpoints, 0);
  }

  module.close();
  assert.equal(host.regions.size, 0);
  assert.equal(host.openFds.size, 0);
});

test("MessagePort inherits NodeEventTarget -> EventTarget, delivers MessageEvent, updates ref, and throws DOMException/ERR_INVALID_ARG_TYPE", () => {
  const host = createFakeHost();
  const { realm, hooks } = createRealmAndHooks();
  const module = createNodeWorkerThreads({
    realm,
    control: undefined,
    shared: undefined,
    reactor: host.reactor,
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    packets: host.packets,
    threadId: 0,
    prepare: (_filename, limits) => ({
      resourceLimits: limits,
      launch: () => ({
        threadId: 1,
        ref() {},
        unref() {},
        hasRef: () => false,
        requestStop() {},
      }),
    }),
  });
  try {
    function callMethod(
      receiver: ObjectValue,
      name: string,
      args: readonly unknown[] = [],
    ): unknown {
      const fn = o.getProperty(receiver, name, receiver, hooks) as ObjectValue;
      const res = o.callObject(fn, receiver, args, undefined);
      if (res.error !== "none") throw res.value;
      return res.value;
    }
    function newChannel(): { port1: ObjectValue; port2: ObjectValue } {
      const constructed = o.constructObject(
        module.MessageChannel,
        [],
        { value: module.MessageChannel, object: module.MessageChannel },
        undefined,
      );
      assert.equal(constructed.error, "none");
      const channel = constructed.value as ObjectValue;
      return {
        port1: o.getProperty(channel, "port1", channel, hooks) as ObjectValue,
        port2: o.getProperty(channel, "port2", channel, hooks) as ObjectValue,
      };
    }

    const { port1, port2 } = newChannel();
    // Prototype chain: MessagePort -> NodeEventTarget -> EventTarget
    const portProto = objectPrototype(port1)!;
    const netProto = objectPrototype(portProto)!;
    const etProto = objectPrototype(netProto)!;
    const netCtor = o.getProperty(
      netProto,
      "constructor",
      netProto,
      hooks,
    ) as ObjectValue;
    const etCtor = o.getProperty(
      etProto,
      "constructor",
      etProto,
      hooks,
    ) as ObjectValue;
    assert.equal(
      o.getProperty(netCtor, "name", netCtor, hooks),
      "NodeEventTarget",
    );
    assert.equal(o.getProperty(etCtor, "name", etCtor, hooks), "EventTarget");

    // hasRef sequence: [false, true, false, true, false]
    const noop = o.createCallableObject(
      realm.functionPrototype,
      () => undefined,
      realm.executionContext,
    );
    const seq: unknown[] = [callMethod(port1, "hasRef")];
    callMethod(port1, "on", ["message", noop]);
    seq.push(callMethod(port1, "hasRef"));
    callMethod(port1, "unref");
    seq.push(callMethod(port1, "hasRef"));
    callMethod(port1, "ref");
    seq.push(callMethod(port1, "hasRef"));
    callMethod(port1, "off", ["message", noop]);
    seq.push(callMethod(port1, "hasRef"));
    assert.deepEqual(seq, [false, true, false, true, false]);

    // onmessage auto-starts port and delivers MessageEvent
    const seen: unknown[] = [];
    const omHandler = o.createCallableObject(
      realm.functionPrototype,
      (_receiver, args) => {
        const ev = args[0] as ObjectValue;
        seen.push({
          type: o.getProperty(ev, "type", ev, hooks),
          data: o.getProperty(ev, "data", ev, hooks),
          origin: o.getProperty(ev, "origin", ev, hooks),
          lastEventId: o.getProperty(ev, "lastEventId", ev, hooks),
          source: o.getProperty(ev, "source", ev, hooks),
        });
        return undefined;
      },
      realm.executionContext,
    );
    o.setProperty(
      port2,
      "onmessage",
      omHandler,
      { value: port2, object: port2 },
      hooks,
    );
    assert.equal(callMethod(port2, "hasRef"), true);
    callMethod(port1, "postMessage", ["hello-om"]);
    host.drainTasks();
    assert.deepEqual(seen, [
      {
        type: "message",
        data: "hello-om",
        origin: "",
        lastEventId: "",
        source: null,
      },
    ]);
    o.setProperty(
      port2,
      "onmessage",
      null,
      { value: port2, object: port2 },
      hooks,
    );
    assert.equal(callMethod(port2, "hasRef"), false);
    assert.equal(callMethod(port2, "listenerCount", ["message"]), 0);

    // DataCloneError is a real DOMException with code 25
    let caught: unknown;
    try {
      callMethod(port1, "postMessage", [noop]);
    } catch (e) {
      caught = e;
    }
    assert.ok(caught !== undefined);
    const errObj = caught as ObjectValue;
    assert.equal(
      o.getProperty(errObj, "name", errObj, hooks),
      "DataCloneError",
    );
    assert.equal(o.getProperty(errObj, "code", errObj, hooks), 25);

    // receiveMessageOnPort bad arg throws ERR_INVALID_ARG_TYPE
    let badRecvCaught: unknown;
    try {
      o.callObjectValue(
        module.receiveMessageOnPort,
        undefined,
        [o.createObject(realm.objectPrototype)],
        realm.objectPrototype,
      );
    } catch (e) {
      badRecvCaught = e;
    }
    assert.ok(badRecvCaught !== undefined);
    const badRecvErr = badRecvCaught as ObjectValue;
    assert.equal(
      o.getProperty(badRecvErr, "code", badRecvErr, hooks),
      "ERR_INVALID_ARG_TYPE",
    );

    callMethod(port1, "close");
    callMethod(port2, "close");
  } finally {
    module.close();
  }
  assert.equal(host.regions.size, 0);
  assert.equal(host.openFds.size, 0);
});

test("Worker emits online once before message, skips online on init failure, and delivers structured errors", () => {
  const host = createFakeHost();
  const { realm, hooks } = createRealmAndHooks();
  o.installErrorIntrinsics(
    o.createObject<objects.ScriptPropertyKey, unknown>(realm.objectPrototype),
    realm,
    hooks,
  );
  type LaunchCapture = {
    parentPort: import("../src/worker-ports.ts").NativeMessagePortGrant;
    onUnclaimedParentPort: (
      grant: import("../src/worker-ports.ts").NativeMessagePortGrant,
    ) => void;
    onSerializedError?: (bytes: Uint8Array) => void;
    onError: (message: string, code?: string) => void;
    onExit: (code: number) => void;
  };
  let captured: LaunchCapture | undefined;
  const parentModule = createNodeWorkerThreads({
    realm,
    control: undefined,
    shared: undefined,
    reactor: host.reactor,
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    packets: host.packets,
    threadId: 0,
    prepare: (_filename, limits) => ({
      resourceLimits: limits,
      launch: (launch) => {
        captured = launch;
        return {
          threadId: 7,
          ref() {},
          unref() {},
          hasRef: () => false,
          requestStop() {},
        };
      },
    }),
  });

  function callMethod(
    receiver: ObjectValue,
    name: string,
    args: readonly unknown[] = [],
  ): unknown {
    const fn = o.getProperty(receiver, name, receiver, hooks) as ObjectValue;
    const res = o.callObject(fn, receiver, args, undefined);
    assert.equal(res.error, "none");
    return res.value;
  }

  try {
    // 1. Worker that fails initialization never emits 'online'.
    const initEvents: string[] = [];
    const badWorker = o.constructObject(
      parentModule.Worker,
      ["bad.js"],
      { value: parentModule.Worker, object: parentModule.Worker },
      undefined,
    ).value as ObjectValue;
    callMethod(badWorker, "on", [
      "online",
      o.createCallableObject(realm.functionPrototype, () => {
        initEvents.push("online");
        return undefined;
      }),
    ]);
    callMethod(badWorker, "on", [
      "error",
      o.createCallableObject(realm.functionPrototype, (_r, args) => {
        const err = args[0] as ObjectValue;
        initEvents.push(
          "error:" + String(o.getProperty(err, "message", err, hooks)),
        );
        return undefined;
      }),
    ]);
    callMethod(badWorker, "on", [
      "exit",
      o.createCallableObject(realm.functionPrototype, (_r, args) => {
        initEvents.push("exit:" + String(args[0]));
        return undefined;
      }),
    ]);
    assert.ok(captured !== undefined);
    captured.onUnclaimedParentPort(captured.parentPort);
    captured.onError("worker isolate initialization failed");
    captured.onExit(70);
    host.drainTasks();
    assert.deepEqual(initEvents, [
      "error:worker isolate initialization failed",
      "exit:70",
    ]);

    // 2. Worker that enters JS emits 'online' (0 args) before 'message', then structured 'error' and 'exit'.
    const events: string[] = [];
    const worker = o.constructObject(
      parentModule.Worker,
      ["ok.js"],
      { value: parentModule.Worker, object: parentModule.Worker },
      undefined,
    ).value as ObjectValue;
    callMethod(worker, "on", [
      "online",
      o.createCallableObject(realm.functionPrototype, (_r, args) => {
        events.push("online:" + String(args.length));
        return undefined;
      }),
    ]);
    callMethod(worker, "on", [
      "message",
      o.createCallableObject(realm.functionPrototype, (_r, args) => {
        events.push("message:" + String(args[0]));
        return undefined;
      }),
    ]);
    callMethod(worker, "on", [
      "error",
      o.createCallableObject(realm.functionPrototype, (_r, args) => {
        const err = args[0] as ObjectValue;
        events.push(
          "error:" +
            String(objectPrototype(err) === realm.prototypes.get("type")) +
            ":" +
            String(o.getProperty(err, "message", err, hooks)) +
            ":" +
            String(o.getProperty(err, "code", err, hooks)) +
            ":" +
            String(o.getProperty(err, "extra", err, hooks)),
        );
        return undefined;
      }),
    ]);
    callMethod(worker, "on", [
      "exit",
      o.createCallableObject(realm.functionPrototype, (_r, args) => {
        events.push("exit:" + String(args[0]));
        return undefined;
      }),
    ]);
    const launch = captured!;
    const child = createRealmAndHooks();
    o.installErrorIntrinsics(
      o.createObject<objects.ScriptPropertyKey, unknown>(
        child.realm.objectPrototype,
      ),
      child.realm,
      child.hooks,
    );
    const childModule = createNodeWorkerThreads({
      realm: child.realm,
      control: {
        input: 0,
        recordBase: 0,
        stopRequested: () => false,
        heapExhausted: () => false,
        waiters: undefined,
        engine: undefined,
        stackBytes: 0,
        heapBytes: 0,
        parkWait: () => undefined,
        interruptibleWaiting: (w) => w,
        claimParentPort: (ports) => ports.adopt(launch.parentPort),
        reportSerializedError: () => true,
        reportUnserializableError: () => {},
      },
      shared: undefined,
      reactor: host.reactor,
      memory: host.memory,
      parking: host.parking,
      threads: host.threads,
      packets: host.packets,
      threadId: 7,
      prepare: () => {
        throw new Error("unexpected child worker");
      },
    });
    try {
      childModule.notifyOnline();
      childModule.notifyOnline(); // second call must be a no-op
      const parentPort = childModule.parentPort!;
      const postFn = o.getProperty(
        parentPort,
        "postMessage",
        parentPort,
        child.hooks,
      ) as ObjectValue;
      assert.equal(
        o.callObject(postFn, parentPort, ["hello"], undefined).error,
        "none",
      );
      const err = o.createRuntimeError(child.realm, "type", "tt");
      o.createDataProperty(err, "code", "E_CUSTOM", child.hooks);
      o.createDataProperty(err, "extra", 5, child.hooks);
      const encoded = o.serializeWorkerError(err, child.realm);
      assert.ok(encoded !== undefined);
      launch.onSerializedError?.(encoded);
      launch.onExit(1);
    } finally {
      childModule.close();
    }
    host.drainTasks();
    assert.deepEqual(events, [
      "online:0",
      "message:hello",
      "error:true:tt:E_CUSTOM:5",
      "exit:1",
    ]);
  } finally {
    parentModule.close();
  }
  assert.equal(host.regions.size, 0);
  assert.equal(host.openFds.size, 0);
});

test("resolveWorkerModuleId matches exact, normalized, leading-slash, relative, and cwd paths", () => {
  const names = [
    "worker-threads-suite.mjs",
    "tools/demo/peer.ts",
    "/abs/project/worker.mjs",
  ];
  assert.equal(resolveWorkerModuleId("worker-threads-suite.mjs", names), 0);
  assert.equal(resolveWorkerModuleId("./worker-threads-suite.mjs", names), 0);
  assert.equal(resolveWorkerModuleId("/worker-threads-suite.mjs", names), 0);
  assert.equal(
    resolveWorkerModuleId("./sub/../worker-threads-suite.mjs", names),
    0,
  );
  assert.equal(resolveWorkerModuleId("/tools/demo/peer.ts", names), 1);
  assert.equal(resolveWorkerModuleId("./tools/demo/peer.ts", names), 1);
  assert.equal(
    resolveWorkerModuleId("/repo/tools/demo/peer.ts", names, "/repo"),
    1,
  );
  assert.equal(resolveWorkerModuleId("./worker.mjs", names, "/abs/project"), 2);
  assert.equal(
    resolveWorkerModuleId("/abs/project/sub/../worker.mjs", names),
    2,
  );
  assert.equal(resolveWorkerModuleId("missing.mjs", names), undefined);
  assert.equal(resolveWorkerModuleId("./missing.mjs", names), undefined);
  assert.equal(
    resolveWorkerModuleId("/abs/project/missing.mjs", names),
    undefined,
  );
});

test("Worker constructor options, URL resolution, fallback EventEmitter surface, metrics, and disposal", () => {
  const host = createFakeHost();
  const { realm, hooks } = createRealmAndHooks();
  const global = o.createObject<objects.ScriptPropertyKey, unknown>(
    realm.objectPrototype,
  );
  o.installPromiseIntrinsics(global, realm, hooks, () => {});
  o.installURLIntrinsics(global, realm, hooks);
  let nowValue = 1000;
  let workerOnline = false;
  let lastLaunch:
    import("../src/node/worker-threads.ts").NodeWorkerLaunch | undefined;
  let stopRequested = false;

  const module = createNodeWorkerThreads({
    realm,
    control: undefined,
    shared: undefined,
    reactor: host.reactor,
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    packets: host.packets,
    threadId: 0,
    now: () => nowValue,
    hasEvalService: false,
    prepare(filename, limits) {
      if (filename !== "worker.mjs" && filename !== "/worker.mjs")
        return undefined;
      return {
        resourceLimits: {
          maxYoungGenerationSizeMb: limits.maxYoungGenerationSizeMb ?? 16,
          maxOldGenerationSizeMb: limits.maxOldGenerationSizeMb ?? 128,
          codeRangeSizeMb: limits.codeRangeSizeMb ?? 0,
          stackSizeMb: limits.stackSizeMb ?? 4,
        },
        launch(request) {
          lastLaunch = request;
          stopRequested = false;
          return {
            threadId: 11,
            ref() {},
            unref() {},
            hasRef: () => true,
            requestStop() {
              stopRequested = true;
              request.onExit(1);
            },
            isOnline: () => workerOnline,
            metrics: () => ({
              online: workerOnline,
              loopStartUs: 500_000,
              loopIdleUs: 200_000,
              heapLimitBytes: 128 * 1048576,
              heapTotalBytes: 64 * 1048576,
              heapUsedBytes: 12 * 1048576,
              cpuUserUs: 300_000,
              cpuSystemUs: 5_000,
            }),
          };
        },
      };
    },
  });

  function constructWorkerRaw(args: readonly unknown[]) {
    return o.constructObject(
      module.Worker,
      args,
      { value: module.Worker, object: module.Worker },
      undefined,
    );
  }
  function expectErrorCode(
    args: readonly unknown[],
    expectedCode: string,
  ): void {
    let caught: unknown = undefined;
    try {
      const res = constructWorkerRaw(args);
      assert.equal(res.error, "throw");
      caught = res.value;
    } catch (error) {
      caught = error;
    }
    const errObj = caught as ObjectValue;
    assert.equal(o.getProperty(errObj, "code", errObj, hooks), expectedCode);
  }
  function callMethod(
    receiver: ObjectValue,
    name: objects.ScriptPropertyKey,
    args: readonly unknown[] = [],
  ): unknown {
    const fn = o.getProperty(receiver, name, receiver, hooks) as ObjectValue;
    const res = o.callObjectValue(fn, receiver, args, realm.objectPrototype);
    assert.equal(res.error, "none", `unexpected throw in ${String(name)}`);
    return res.value;
  }
  function makeOptions(entries: Record<string, unknown>): ObjectValue {
    const obj = o.createObject<objects.ScriptPropertyKey, unknown>(
      realm.objectPrototype,
    );
    for (const [k, v] of Object.entries(entries))
      o.createDataProperty(obj, k, v, hooks);
    return obj;
  }

  try {
    // Module exports
    assert.equal(module.threadName, "");
    assert.equal(
      module.SHARE_ENV,
      o.registeredSymbol(
        realm.symbolRegistry,
        "nodejs.worker_threads.SHARE_ENV",
      ),
    );

    // Coded validation errors
    expectErrorCode([123], "ERR_INVALID_ARG_TYPE");
    expectErrorCode([""], "ERR_WORKER_PATH");
    expectErrorCode(["bare-missing.mjs"], "ERR_WORKER_PATH");
    expectErrorCode(["./missing.mjs"], "ERR_MODULE_NOT_FOUND");
    expectErrorCode(["/missing.mjs"], "ERR_MODULE_NOT_FOUND");
    expectErrorCode(
      ["1 + 1", makeOptions({ eval: true })],
      "ERR_WORKER_EVAL_UNSUPPORTED",
    );
    expectErrorCode([123, makeOptions({ eval: true })], "ERR_INVALID_ARG_TYPE");
    expectErrorCode(
      [
        "worker.mjs",
        makeOptions({
          execArgv: o.createArrayFromList(
            [123],
            0,
            realm.arrayPrototype,
            realm,
            hooks,
          ),
        }),
      ],
      "ERR_INVALID_ARG_TYPE",
    );
    expectErrorCode(
      [
        "worker.mjs",
        makeOptions({
          execArgv: o.createArrayFromList(
            ["--bogus-flag"],
            0,
            realm.arrayPrototype,
            realm,
            hooks,
          ),
        }),
      ],
      "ERR_WORKER_INVALID_EXEC_ARGV",
    );

    // Construct with options (name, unknown resourceLimits key, eval: false, trackUnmanagedFds)
    const built = constructWorkerRaw([
      "/worker.mjs",
      makeOptions({
        name: "unit-worker",
        eval: false,
        trackUnmanagedFds: true,
        resourceLimits: makeOptions({ stackSizeMb: 6, unknownKey: 99 }),
      }),
    ]);
    assert.equal(built.error, "none");
    const worker = built.value as ObjectValue;
    assert.equal(
      o.getProperty(worker, "threadName", worker, hooks),
      "unit-worker",
    );

    // 4-key resourceLimits
    const limits = o.getProperty(
      worker,
      "resourceLimits",
      worker,
      hooks,
    ) as ObjectValue;
    assert.deepEqual(o.ownKeys(limits, o.scriptPropertyKeyOrder).sort(), [
      "codeRangeSizeMb",
      "maxOldGenerationSizeMb",
      "maxYoungGenerationSizeMb",
      "stackSizeMb",
    ]);
    assert.equal(o.getProperty(limits, "stackSizeMb", limits, hooks), 6);

    // Fallback EventEmitter prototype & methods
    const workerProto = o.getPrototype(worker);
    const eeProto = workerProto ? o.getPrototype(workerProto) : undefined;
    assert.ok(eeProto !== undefined);
    const eeCtor = o.getProperty(
      eeProto,
      "constructor",
      eeProto,
      hooks,
    ) as ObjectValue;
    assert.equal(o.getProperty(eeCtor, "name", eeCtor, hooks), "EventEmitter");
    const order: string[] = [];
    const fn1 = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      () => {
        order.push("first");
        return undefined;
      },
      realm.executionContext,
    );
    const fn2 = o.createCallableObject<objects.ScriptPropertyKey, unknown>(
      realm.functionPrototype,
      () => {
        order.push("second");
        return undefined;
      },
      realm.executionContext,
    );
    callMethod(worker, "on", ["ev", fn2]);
    callMethod(worker, "prependListener", ["ev", fn1]);
    assert.equal(callMethod(worker, "listenerCount", ["ev"]), 2);
    callMethod(worker, "emit", ["ev"]);
    assert.deepEqual(order, ["first", "second"]);

    // Typed listen() fast path works on Worker
    const typedSeen: unknown[] = [];
    const onFn = o.getProperty(worker, "on", worker, hooks);
    assert.equal(
      module.listen(
        worker,
        onFn,
        "exit",
        (code) => typedSeen.push(code),
        false,
      ),
      true,
    );

    // Before online: getHeapStatistics / cpuUsage / getHeapSnapshot reject with ERR_WORKER_NOT_RUNNING
    for (const methodName of [
      "getHeapStatistics",
      "cpuUsage",
      "getHeapSnapshot",
    ]) {
      const p = callMethod(worker, methodName) as ObjectValue;
      const pd = o.promiseData(p);
      assert.equal(promiseRecordState(pd), "rejected");
      const errObj = pd?.result as ObjectValue;
      assert.equal(
        o.getProperty(errObj, "code", errObj, hooks),
        "ERR_WORKER_NOT_RUNNING",
      );
    }

    // Once online: metrics, getHeapStatistics, cpuUsage succeed; getHeapSnapshot rejects ERR_NOT_IMPLEMENTED
    workerOnline = true;
    const perf = o.getProperty(
      worker,
      "performance",
      worker,
      hooks,
    ) as ObjectValue;
    const elu = callMethod(perf, "eventLoopUtilization") as ObjectValue;
    assert.equal(o.getProperty(elu, "idle", elu, hooks), 200);
    assert.equal(o.getProperty(elu, "active", elu, hooks), 300);
    assert.equal(o.getProperty(elu, "utilization", elu, hooks), 0.6);

    const heapPromise = callMethod(worker, "getHeapStatistics") as ObjectValue;
    const heapData = o.promiseData(heapPromise);
    assert.equal(promiseRecordState(heapData), "fulfilled");
    const heapStats = heapData?.result as ObjectValue;
    assert.equal(
      o.getProperty(heapStats, "used_heap_size", heapStats, hooks),
      12 * 1048576,
    );
    assert.equal(
      o.getProperty(heapStats, "heap_size_limit", heapStats, hooks),
      128 * 1048576,
    );

    const cpuPromise = callMethod(worker, "cpuUsage") as ObjectValue;
    const cpuData = o.promiseData(cpuPromise);
    assert.equal(promiseRecordState(cpuData), "fulfilled");
    const cpuVal = cpuData?.result as ObjectValue;
    assert.equal(o.getProperty(cpuVal, "user", cpuVal, hooks), 300_000);
    assert.equal(o.getProperty(cpuVal, "system", cpuVal, hooks), 5_000);

    const snapPromise = callMethod(worker, "getHeapSnapshot") as ObjectValue;
    const snapData = o.promiseData(snapPromise);
    assert.equal(promiseRecordState(snapData), "rejected");
    const snapErr = snapData?.result as ObjectValue;
    assert.equal(
      o.getProperty(snapErr, "code", snapErr, hooks),
      "ERR_NOT_IMPLEMENTED",
    );

    // [kOnExit]: message & messageerror removed before 'exit', all listeners removed after 'exit'
    let countsDuringExit: { msg: unknown; msgErr: unknown } | undefined;
    callMethod(worker, "on", ["message", fn1]);
    callMethod(worker, "on", ["messageerror", fn1]);
    callMethod(worker, "on", [
      "exit",
      o.createCallableObject<objects.ScriptPropertyKey, unknown>(
        realm.functionPrototype,
        () => {
          countsDuringExit = {
            msg: callMethod(worker, "listenerCount", ["message"]),
            msgErr: callMethod(worker, "listenerCount", ["messageerror"]),
          };
          return undefined;
        },
        realm.executionContext,
      ),
    ]);

    // [Symbol.asyncDispose] calls terminate() and resolves to undefined
    assert.ok(lastLaunch !== undefined);
    const adoptedChildPort = createNativeMessagePorts(
      host.memory,
      host.parking,
      host.threads,
      host.reactor,
      () => {},
    );
    const childSide = adoptedChildPort.adopt(lastLaunch.parentPort);
    const disposeSym = o.wellKnownSymbol(realm.symbolRegistry, "asyncDispose");
    const disposePromise = callMethod(worker, disposeSym) as ObjectValue;
    assert.equal(stopRequested, true);
    childSide.close();
    adoptedChildPort.close();
    host.drainTasks();
    o.drainScriptJobs(realm.agent, (e) => {
      throw e;
    });
    assert.deepEqual(countsDuringExit, { msg: 0, msgErr: 0 });
    assert.deepEqual(typedSeen, [1]);
    const namesAfter = callMethod(worker, "eventNames") as ObjectValue;
    assert.equal(o.getProperty(namesAfter, "length", namesAfter, hooks), 0);
    assert.equal(o.getProperty(worker, "threadId", worker, hooks), -1);
    assert.equal(o.getProperty(worker, "threadName", worker, hooks), null);
    const disposeData = o.promiseData(disposePromise);
    assert.equal(promiseRecordState(disposeData), "fulfilled");
    assert.equal(disposeData?.result, undefined);
  } finally {
    module.close();
  }
  assert.equal(host.regions.size, 0);
  assert.equal(host.openFds.size, 0);
});
