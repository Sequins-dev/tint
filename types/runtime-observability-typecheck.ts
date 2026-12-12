import {
  AsyncLocalStorage,
  AsyncResource,
  asyncWrapProviders,
  createHook,
  executionAsyncId,
  executionAsyncResource,
  triggerAsyncId,
} from "node:async_hooks";
import { EventEmitterAsyncResource } from "node:events";
import {
  BoundedChannel,
  boundedChannel,
  channel,
  tracingChannel,
} from "node:diagnostics_channel";
import hooks, {
  PerformanceObserver,
  type EventLoopUtilization,
} from "node:perf_hooks";

const stores = new AsyncLocalStorage({ defaultValue: 0 });
const result: number = stores.run(
  42,
  (offset: number) => (stores.getStore() ?? 0) + offset,
  1,
);
const restore = AsyncLocalStorage.snapshot();
const retained: string = restore((n: number) => String(n), result);
const resource = new AsyncResource("work", { triggerAsyncId: 10 });
const bound = resource.bind((value: number) => value > 0);
const scope = stores.withScope(99);
scope.dispose();
const eaid: number = executionAsyncId();
const taid: number = triggerAsyncId();
const ear: object = executionAsyncResource();
const providerId: number | undefined = asyncWrapProviders.PROMISE;
const hook = createHook({
  init(_id, _type, _trigger, _res) {},
  before(_id) {},
  after(_id) {},
  destroy(_id) {},
  promiseResolve(_id) {},
});
hook.enable().disable();
const emitter = new EventEmitterAsyncResource<{ tick: [number] }>({
  name: "ticker",
  triggerAsyncId: eaid,
  requireManualDestroy: true,
  captureRejections: true,
});
const emitterIds: readonly number[] = [
  emitter.asyncId,
  emitter.triggerAsyncId,
  eaid,
  taid,
  providerId ?? 0,
];
emitter.emit("tick", 1);
emitter.emitDestroy();
void [ear, emitterIds, emitter.asyncResource.eventEmitter];
const message = channel<{ id: number }>("message");
message.bindStore(stores, (data) => data.id);
message.subscribe(({ id }, name) => {
  void [bound(id), name];
});
const observed: Promise<number> = message.runStores(
  { id: 4 },
  async () => result,
);
const channelScope: Disposable = message.withStoreScope({ id: 5 });
channelScope[Symbol.dispose]();
const bounded: BoundedChannel<{ id: number }> = boundedChannel<{ id: number }>(
  "window",
);
bounded.subscribe({
  start: ({ id }) => {
    void id;
  },
  end: ({ id }) => {
    void id;
  },
});
const boundedScope: Disposable = bounded.withScope({ id: 6 });
boundedScope[Symbol.dispose]();
const boundedResult: number = bounded.run({ id: 7 }, () => result);
void boundedResult;
const trace = tracingChannel<{ id: number }>("work");
trace.subscribe({
  end: ({ id, result }) => {
    void [id, result];
  },
});
trace.tracePromise(() => observed, { id: 4 });

const observer = new PerformanceObserver((entries, current) => {
  const marks: PerformanceEntry[] = entries.getEntriesByType("mark");
  current.disconnect();
  void marks;
});
observer.observe({ type: "measure", buffered: true });
const measurement: PerformanceMeasure = performance.measure("work", {
  start: 0,
  end: 1,
});
const utilization: EventLoopUtilization = hooks.eventLoopUtilization();
void [retained, measurement, utilization];
// @ts-expect-error the store type is carried across scope operations
stores.enterWith("wrong");
// @ts-expect-error channel payload type is carried across publication
message.publish({ id: "wrong" });
// @ts-expect-error select either entryTypes or type
observer.observe({ type: "measure", entryTypes: ["mark"] });
// @ts-expect-error timing endpoints must be numeric or mark names
performance.measure("bad", { start: true });
