import { EventEmitter } from "node:events";
import { hashMix, runBenchmarkGroup } from "../harness.ts";

runBenchmarkGroup("events-timers", "default", [
  {
    name: "event-emitter-emit-3-listeners-50k",
    operations: 50_000,
    run: () => {
      const ee = new EventEmitter();
      let acc = 0;
      const a = (v: number) => {
        acc += v;
      };
      const b = (v: number) => {
        acc += v * 2;
      };
      const c = (v: number) => {
        acc += v * 3;
      };
      ee.on("data", a);
      ee.on("data", b);
      ee.on("data", c);
      for (let i = 0; i < 50_000; i++) {
        ee.emit("data", i & 15);
      }
      ee.off("data", a);
      ee.off("data", b);
      ee.off("data", c);
      return acc;
    },
  },
  {
    name: "settimeout-schedule-cancel-10k",
    operations: 10_000,
    run: () => {
      const handles: ReturnType<typeof setTimeout>[] = [];
      let h = 0x811c9dc5;
      for (let i = 0; i < 10_000; i++) {
        handles.push(setTimeout(() => {}, 10_000 + (i & 255)));
      }
      for (let i = 0; i < handles.length; i++) {
        clearTimeout(handles[i]!);
        h = hashMix(h, i);
      }
      return h >>> 0;
    },
  },
  {
    name: "setimmediate-chain-2k",
    operations: 2_000,
    run: async () => {
      let count = 0;
      await new Promise<void>((resolve) => {
        const step = () => {
          count++;
          if (count >= 2_000) resolve();
          else setImmediate(step);
        };
        setImmediate(step);
      });
      return count;
    },
  },
  {
    name: "promise-microtask-chain-10k",
    operations: 10_000,
    run: async () => {
      let acc = 0;
      for (let i = 0; i < 10_000; i++) {
        acc += await Promise.resolve(i & 7);
      }
      return acc;
    },
  },
]);
