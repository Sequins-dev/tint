import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { channel, tracingChannel } from "node:diagnostics_channel";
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
const message = channel<{ id: number }>("message");
message.bindStore(stores, (data) => data.id);
message.subscribe(({ id }, name) => {
  void [bound(id), name];
});
const observed: Promise<number> = message.runStores(
  { id: 4 },
  async () => result,
);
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
