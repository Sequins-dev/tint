import { MessageChannel } from "node:worker_threads";
import { hashMix, runBenchmarkGroup } from "../harness.ts";

runBenchmarkGroup("worker-threads", "default", [
  {
    name: "message-channel-postmessage-5k",
    operations: 5_000,
    warmup: 1,
    samples: 5,
    run: async () => {
      const { port1, port2 } = new MessageChannel();
      let h = 0x811c9dc5;
      await new Promise<void>((resolve) => {
        let count = 0;
        port2.on("message", (msg: { seq: number; v: number }) => {
          h = hashMix(h, msg.seq + msg.v);
          count++;
          if (count >= 5_000) resolve();
        });
        for (let i = 0; i < 5_000; i++) {
          port1.postMessage({ seq: i, v: (i * 7) & 255 });
        }
      });
      port1.close();
      port2.close();
      return h >>> 0;
    },
  },
]);
