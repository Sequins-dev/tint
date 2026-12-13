import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bindHostRecordViews } from "../../js-runtime/test/ordinary-object-host-record-views.ts";
import type { NativeSharedMemoryHost } from "../src/shared-memory-host.ts";
import type { NativeWaiterParkingHost } from "../src/shared-waiters.ts";
import type { NativeWorkerThreadHost } from "../src/worker-lifecycle.ts";
import type { ReactorEventLoop } from "../src/event-loop-reactor.ts";
import type { EventLoopHandle } from "../src/event-loop.ts";
import type { NativePacketMemory } from "../src/packet-memory.ts";
import {
  attachWorkerCoordination,
  createWorkerCoordinationHub,
} from "../src/worker-coordination.ts";
import {
  BroadcastChannel as StandaloneBroadcastChannel,
  MessageChannel as StandaloneMessageChannel,
  MessagePort as StandaloneMessagePort,
} from "../src/node/web-channels.ts";

const views = bindHostRecordViews();
after(() => views.deregister());
const o = await import("@tint/js-runtime/objects");
const { createNodeWorkerThreads } =
  await import("../src/node/worker-threads.ts");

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
    readSharedUnsigned(address, _len, offset, width, _order): number {
      const { bytes, at } = locate(address, offset, width);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return width === 1
        ? dv.getUint8(at)
        : width === 2
          ? dv.getUint16(at, true)
          : dv.getUint32(at, true);
    },
    writeSharedUnsigned(address, _len, offset, width, value, _order): number {
      const { bytes, at } = locate(address, offset, width);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (width === 1) dv.setUint8(at, value);
      else if (width === 2) dv.setUint16(at, value, true);
      else dv.setUint32(at, value >>> 0, true);
      return 0;
    },
    readSharedWord64(address, _len, offset, _order, scratch): number {
      const { bytes, at } = locate(address, offset, 8);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      scratch[0] = dv.getUint32(at, true);
      scratch[1] = dv.getUint32(at + 4, true);
      return 0;
    },
    writeSharedWord64(address, _len, offset, _order, lo, hi): number {
      const { bytes, at } = locate(address, offset, 8);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      dv.setUint32(at, lo >>> 0, true);
      dv.setUint32(at + 4, hi >>> 0, true);
      return 0;
    },
    compareExchangeSharedWord64(
      address,
      _len,
      offset,
      expectedLo,
      expectedHi,
      replacementLo,
      replacementHi,
      scratch,
    ): number {
      const { bytes, at } = locate(address, offset, 8);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const curLo = dv.getUint32(at, true);
      const curHi = dv.getUint32(at + 4, true);
      scratch[0] = curLo;
      scratch[1] = curHi;
      if (curLo === expectedLo >>> 0 && curHi === expectedHi >>> 0) {
        dv.setUint32(at, replacementLo >>> 0, true);
        dv.setUint32(at, replacementLo >>> 0, true);
        dv.setUint32(at + 4, replacementHi >>> 0, true);
      }
      return 0;
    },
  };
  const parking: NativeWaiterParkingHost = {
    park(): number {
      return 0;
    },
    wake(): number {
      return 0;
    },
  };
  let nextFd = 10;
  const pipeBuffers = new Map<number, number[]>();
  const pipePeers = new Map<number, number>();
  const fdWatchers = new Map<number, () => void>();
  const threads: NativeWorkerThreadHost = {
    entry: 0,
    wouldBlock: -35,
    exitPipe() {
      const a = nextFd++;
      const b = nextFd++;
      const c = nextFd++;
      return { input: a, childOutput: b, childReadGuard: c };
    },
    controlPipe() {
      const input = nextFd++;
      const output = nextFd++;
      pipeBuffers.set(input, []);
      pipePeers.set(output, input);
      return { input, output };
    },
    read(fd, bytes): number {
      const buf = pipeBuffers.get(fd);
      if (buf === undefined || buf.length === 0) return -35;
      const count = Math.min(bytes.length, buf.length);
      for (let i = 0; i < count; i++) bytes[i] = buf.shift() ?? 0;
      return count;
    },
    write(fd, bytes): number {
      const target = pipePeers.get(fd);
      if (target === undefined) return -9;
      const buf = pipeBuffers.get(target);
      if (buf === undefined) return -9;
      for (let i = 0; i < bytes.length; i++) buf.push(bytes[i] ?? 0);
      return bytes.length;
    },
    close(fd): void {
      pipeBuffers.delete(fd);
      pipePeers.delete(fd);
      fdWatchers.delete(fd);
    },
    start(): number {
      return 1;
    },
    detach(): number {
      return 0;
    },
  };
  const ioQueue: (() => void)[] = [];
  const closeQueue: (() => void)[] = [];
  let activeRefs = 0;
  function makeHandle(): EventLoopHandle {
    let alive = true;
    let reffed = true;
    activeRefs++;
    const handle: EventLoopHandle = {
      kind: "handle",
      ref(): EventLoopHandle {
        if (alive && !reffed) {
          reffed = true;
          activeRefs++;
        }
        return handle;
      },
      unref(): EventLoopHandle {
        if (alive && reffed) {
          reffed = false;
          activeRefs--;
        }
        return handle;
      },
      hasRef(): boolean {
        return alive && reffed;
      },
      close(): void {
        if (alive) {
          alive = false;
          if (reffed) {
            reffed = false;
            activeRefs--;
          }
        }
      },
    };
    return handle;
  }
  const reactor: ReactorEventLoop = {
    loop: {
      run() {},
      checkpoint() {},
      isAlive: () => activeRefs > 0,
      idleTime: () => 0,
      retain: makeHandle,
      scheduleDeadline: (_cb: () => void, _deadline: number) => makeHandle(),
      enqueueIO(cb: () => void) {
        ioQueue.push(cb);
      },
      enqueueClose(cb: () => void) {
        closeQueue.push(cb);
      },
      enqueuePending(cb: () => void) {
        ioQueue.push(cb);
      },
      enqueueImmediate(cb: () => void) {
        ioQueue.push(cb);
      },
    } as unknown as ReactorEventLoop["loop"],
    watchReadable(fd: number, cb: () => void) {
      fdWatchers.set(fd, cb);
      const h = makeHandle();
      return {
        ...h,
        close() {
          fdWatchers.delete(fd);
          h.close();
        },
      };
    },
    watchWritable: () => makeHandle(),
    wakeTarget: () => 0,
    markEnvironment() {},
    close() {},
  } as unknown as ReactorEventLoop;
  const packets: NativePacketMemory = {
    view(address, byteLength) {
      const { bytes, at } = locate(address, 0, byteLength);
      return bytes.subarray(at, at + byteLength);
    },
    readFloat64(address, byteLength, offset) {
      const { bytes, at } = locate(address, offset, 8);
      return new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      ).getFloat64(at, true);
    },
    writeFloat64(address, byteLength, offset, value) {
      const { bytes, at } = locate(address, offset, 8);
      new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setFloat64(
        at,
        value,
        true,
      );
      return 0;
    },
    readString(address, _len, offset, units) {
      const { bytes, at } = locate(address, offset, units * 2);
      let out = "";
      for (let i = 0; i < units; i++) {
        out += String.fromCharCode(
          (bytes[at + i * 2] ?? 0) | ((bytes[at + i * 2 + 1] ?? 0) << 8),
        );
      }
      return out;
    },
    writeString(address, _len, offset, value) {
      const { bytes, at } = locate(address, offset, value.length * 2);
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        bytes[at + i * 2] = code & 255;
        bytes[at + i * 2 + 1] = code >>> 8;
      }
      return 0;
    },
  };
  function pumpFds(): void {
    for (const [fd, cb] of [...fdWatchers]) {
      const buf = pipeBuffers.get(fd);
      if (buf !== undefined && buf.length > 0) cb();
    }
  }
  function drainLoop(realm?: typeof o extends never ? never : any): void {
    for (let round = 0; round < 20; round++) {
      pumpFds();
      while (ioQueue.length > 0) ioQueue.shift()?.();
      while (closeQueue.length > 0) closeQueue.shift()?.();
      if (realm !== undefined) {
        o.drainScriptJobs(
          realm.agent,
          (err) => {
            throw err;
          },
          undefined,
          true,
        );
      }
    }
  }
  return {
    memory,
    parking,
    threads,
    reactor,
    packets,
    regions,
    pumpFds,
    drainLoop,
    activeRefs: () => activeRefs,
  };
}

function createTestRealm() {
  const core = o.programRealmCore(true);
  const { object, realm, hooks } = core;
  realm.bufferMaxBytes = Number.MAX_SAFE_INTEGER;
  o.installErrorIntrinsics(object, realm, hooks);
  o.installArrayIntrinsics(object, realm, hooks);
  o.installArrayBufferIntrinsics(object, realm, hooks);
  o.installTypedArrayIntrinsics(object, realm, hooks, "little");
  o.installWebEventIntrinsics(object, realm, hooks);
  o.installMapIntrinsics(object, realm, hooks);
  o.installSetIntrinsics(object, realm, hooks);
  o.installRegExpIntrinsics(object, realm, hooks);
  o.installPromiseIntrinsics(object, realm, hooks, () => {});
  o.installStructuredClone(object, realm, hooks);
  return { object, realm, hooks };
}

test("worker-coordination hub routes BroadcastChannel, workerMessage, and Web Locks across simulated isolates and cleans up on teardown", () => {
  const host = createFakeHost();
  const hubBase = createWorkerCoordinationHub(host.memory);
  const mainReceivedBc: string[] = [];
  const workerReceivedBc: string[] = [];
  const workerReceivedWm: { msgId: number; src: number; base: number }[] = [];
  const mainAcks: { msgId: number; status: string }[] = [];
  const workerLocksGranted: number[] = [];
  const discarded: number[] = [];

  const main = attachWorkerCoordination({
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    reactor: host.reactor,
    hubBase,
    threadId: 0,
    isOwner: true,
    onBroadcastMessage(name, grant) {
      mainReceivedBc.push(name + ":" + String(grant.base));
    },
    onWorkerMessage() {},
    onWorkerMessageAck(msgId, status) {
      mainAcks.push({ msgId, status });
    },
    onLockGranted() {},
    onDiscardPortGrant(g) {
      discarded.push(g.base);
    },
  });

  const worker = attachWorkerCoordination({
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    reactor: host.reactor,
    hubBase,
    threadId: 1,
    isOwner: false,
    onBroadcastMessage(name, grant) {
      workerReceivedBc.push(name + ":" + String(grant.base));
    },
    onWorkerMessage(msgId, sourceThreadId, grant) {
      workerReceivedWm.push({ msgId, src: sourceThreadId, base: grant.base });
      worker.sendWorkerMessageAck(sourceThreadId, msgId, "ok");
    },
    onWorkerMessageAck() {},
    onLockGranted(reqId) {
      workerLocksGranted.push(reqId);
    },
    onDiscardPortGrant(g) {
      discarded.push(g.base);
    },
  });

  // BroadcastChannel routing
  worker.subscribeBroadcast("news");
  main.subscribeBroadcast("news");
  main.broadcastToRemoteIsolates("news", () => ({
    base: 1001,
    side: 1,
    generation: 1,
  }));
  host.pumpFds();
  assert.deepEqual(workerReceivedBc, ["news:1001"]);
  assert.deepEqual(mainReceivedBc, []);

  // postMessageToThread routing + ack
  assert.equal(main.canReceiveWorkerMessage(1), false);
  worker.setHasWorkerMessageListener(true);
  assert.equal(main.canReceiveWorkerMessage(1), true);
  const msgId = main.nextSequence();
  assert.equal(
    main.sendWorkerMessage(1, msgId, 0, { base: 2002, side: 0, generation: 2 }),
    true,
  );
  host.pumpFds();
  host.pumpFds();
  assert.deepEqual(workerReceivedWm, [{ msgId, src: 0, base: 2002 }]);
  assert.deepEqual(mainAcks, [{ msgId, status: "ok" }]);

  // Cross-isolate Web Locks: exclusive contention + FIFO promotion on release
  const mainHold = main.acquireLock("res", "exclusive", false, false);
  assert.equal(mainHold.granted, true);
  const workerWait = worker.acquireLock("res", "exclusive", false, false);
  assert.equal(workerWait.granted, false);
  const availCheck = worker.acquireLock("res", "exclusive", true, false);
  assert.equal(availCheck.granted, false);
  assert.equal(availCheck.reqId, 0);

  const q = main.queryLocks();
  assert.equal(q.held.length, 1);
  assert.equal(q.held[0]?.clientId, "tint-0");
  assert.equal(q.pending.length, 1);
  assert.equal(q.pending[0]?.clientId, "tint-1");

  main.releaseLock(mainHold.reqId);
  host.pumpFds();
  assert.deepEqual(workerLocksGranted, [workerWait.reqId]);

  // Teardown of worker releases worker's held lock cleanly; main teardown unmaps hub.
  worker.close();
  const afterWorkerExit = main.queryLocks();
  assert.equal(afterWorkerExit.held.length, 0);
  assert.equal(afterWorkerExit.pending.length, 0);
  main.close();
  assert.equal(host.regions.size, 0);
});

test("node/worker-threads exports BroadcastChannel, environmentData, markAsUntransferable/Uncloneable, locks, postMessageToThread, and moveMessagePortToContext", () => {
  const host = createFakeHost();
  const { object, realm, hooks } = createTestRealm();
  const hubBase = createWorkerCoordinationHub(host.memory);
  const wt = createNodeWorkerThreads({
    threadId: 0,
    control: undefined,
    realm,
    memory: host.memory,
    parking: host.parking,
    threads: host.threads,
    reactor: host.reactor,
    shared: undefined,
    packets: host.packets,
    coordination: hubBase,
    prepare: () => undefined,
  });
  // Node-hosted unit test has no native FFI allocator; use JS Uint8Array backing.
  realm.bufferAllocator = undefined;

  function call(fn: unknown, receiver: unknown, args: unknown[] = []): unknown {
    const res = o.callObjectValue(fn, receiver, args, realm.objectPrototype);
    if (res.error !== "none") throw res.value;
    return res.value;
  }
  function construct(ctor: any, args: unknown[] = []): any {
    const res = o.constructObject(
      ctor,
      args,
      { object: ctor, value: ctor },
      undefined,
    );
    if (res.error !== "none") throw res.value;
    return res.value;
  }

  // setEnvironmentData / getEnvironmentData
  call(wt.setEnvironmentData, undefined, ["k1", "v1"]);
  assert.equal(call(wt.getEnvironmentData, undefined, ["k1"]), "v1");
  call(wt.setEnvironmentData, undefined, ["k1", undefined]);
  assert.equal(call(wt.getEnvironmentData, undefined, ["k1"]), undefined);

  // markAsUntransferable / isMarkedAsUntransferable / markAsUncloneable
  assert.equal(call(wt.isMarkedAsUntransferable, undefined, [null]), false);
  assert.equal(call(wt.isMarkedAsUntransferable, undefined, [42]), false);
  const abCtor = o.getProperty(object, "ArrayBuffer", object, hooks);
  const ab = construct(abCtor, [16]);
  assert.equal(call(wt.isMarkedAsUntransferable, undefined, [ab]), false);
  call(wt.markAsUntransferable, undefined, [ab]);
  assert.equal(call(wt.isMarkedAsUntransferable, undefined, [ab]), true);

  const mc = construct(wt.MessageChannel, []);
  const port1 = o.getProperty(mc, "port1", mc, hooks);
  const port2 = o.getProperty(mc, "port2", mc, hooks);
  const postMsg = o.getProperty(port1, "postMessage", port1, hooks);
  const transferArr = o.createArrayFromList(
    [ab],
    0,
    realm.arrayPrototype,
    realm,
    hooks,
  );
  let transferErr: any;
  try {
    call(postMsg, port1, [ab, transferArr]);
  } catch (e) {
    transferErr = e;
  }
  assert.ok(transferErr !== undefined);
  assert.equal(
    o.getProperty(transferErr, "name", transferErr, hooks),
    "DataCloneError",
  );
  assert.equal(o.getProperty(ab, "byteLength", ab, hooks), 16);

  // structuredClone also rejects untransferable transfer and uncloneable clone
  const scFn = o.getProperty(object, "structuredClone", object, hooks);
  const scOpts = o.createObject(realm.objectPrototype);
  o.createDataProperty(scOpts, "transfer", transferArr, hooks);
  let scErr: any;
  try {
    call(scFn, undefined, [ab, scOpts]);
  } catch (e) {
    scErr = e;
  }
  assert.ok(scErr !== undefined);
  assert.equal(o.getProperty(scErr, "name", scErr, hooks), "DataCloneError");
  assert.equal(o.getProperty(ab, "byteLength", ab, hooks), 16);

  const uncloneableObj = o.createObject(realm.objectPrototype);
  call(wt.markAsUncloneable, undefined, [uncloneableObj]);
  let ucErr: any;
  try {
    call(postMsg, port1, [uncloneableObj]);
  } catch (e) {
    ucErr = e;
  }
  assert.ok(ucErr !== undefined);
  assert.equal(o.getProperty(ucErr, "name", ucErr, hooks), "DataCloneError");

  // BroadcastChannel same-isolate delivery + sender exclusion + closed InvalidStateError
  const bc1 = construct(wt.BroadcastChannel, ["updates"]);
  const bc2 = construct(wt.BroadcastChannel, ["updates"]);
  assert.equal(o.getProperty(bc1, "name", bc1, hooks), "updates");
  const seen1: unknown[] = [];
  const seen2: unknown[] = [];
  const onMsg1 = o.createCallableObject(
    realm.functionPrototype,
    (_r, args) => {
      seen1.push(o.getProperty(args[0] as any, "data", args[0] as any, hooks));
      return undefined;
    },
    realm.executionContext,
  );
  const onMsg2 = o.createCallableObject(
    realm.functionPrototype,
    (_r, args) => {
      seen2.push(o.getProperty(args[0] as any, "data", args[0] as any, hooks));
      return undefined;
    },
    realm.executionContext,
  );
  o.setProperty(bc1, "onmessage", onMsg1, { object: bc1, value: bc1 }, hooks);
  o.setProperty(bc2, "onmessage", onMsg2, { object: bc2, value: bc2 }, hooks);
  call(o.getProperty(bc1, "postMessage", bc1, hooks), bc1, ["hello-bc"]);
  host.drainLoop(realm);
  assert.deepEqual(seen1, []);
  assert.deepEqual(seen2, ["hello-bc"]);

  call(o.getProperty(bc1, "close", bc1, hooks), bc1, []);
  let closedBcErr: any;
  try {
    call(o.getProperty(bc1, "postMessage", bc1, hooks), bc1, ["after-close"]);
  } catch (e) {
    closedBcErr = e;
  }
  assert.ok(closedBcErr !== undefined);
  assert.equal(
    o.getProperty(closedBcErr, "name", closedBcErr, hooks),
    "InvalidStateError",
  );
  call(o.getProperty(bc2, "close", bc2, hooks), bc2, []);

  // moveMessagePortToContext argument validation
  let moveErr: any;
  try {
    call(wt.moveMessagePortToContext, undefined, [
      port1,
      o.createObject(realm.objectPrototype),
    ]);
  } catch (e) {
    moveErr = e;
  }
  assert.ok(moveErr !== undefined);
  assert.equal(
    o.getProperty(moveErr, "code", moveErr, hooks),
    "ERR_INVALID_ARG_TYPE",
  );

  call(o.getProperty(port1, "close", port1, hooks), port1, []);
  call(o.getProperty(port2, "close", port2, hooks), port2, []);
  wt.close();
  assert.equal(host.regions.size, 0);
});

test("standalone web-channels prelude provides in-isolate MessageChannel, MessagePort, and BroadcastChannel without OS pipes", async () => {
  const ch = new StandaloneMessageChannel();
  assert.equal(ch.port1 instanceof StandaloneMessagePort, true);
  assert.equal(ch.port2 instanceof StandaloneMessagePort, true);
  const received = await new Promise<unknown>((resolve) => {
    ch.port2.onmessage = (ev) => {
      resolve(Reflect.get(ev, "data"));
    };
    const buf = new ArrayBuffer(4);
    new Uint8Array(buf).set([7, 8, 9, 10]);
    ch.port1.postMessage({ buf }, [buf]);
    assert.equal(buf.byteLength, 0);
  });
  const gotBuf = Reflect.get(received as object, "buf") as ArrayBuffer;
  assert.deepEqual(Array.from(new Uint8Array(gotBuf)), [7, 8, 9, 10]);
  ch.port1.close();
  ch.port2.close();

  const bcA = new StandaloneBroadcastChannel("solo-test");
  const bcB = new StandaloneBroadcastChannel("solo-test");
  assert.equal(bcA.name, "solo-test");
  let senderSaw = false;
  bcA.onmessage = () => {
    senderSaw = true;
  };
  const bcMsg = await new Promise<unknown>((resolve) => {
    bcB.onmessage = (ev) => resolve(Reflect.get(ev, "data"));
    bcA.postMessage({ ok: true });
  });
  assert.equal(senderSaw, false);
  assert.deepEqual(bcMsg, { ok: true });
  bcA.close();
  assert.throws(
    () => bcA.postMessage("nope"),
    (err: unknown) =>
      err instanceof DOMException && err.name === "InvalidStateError",
  );
  bcB.close();
});
