import { hashMix, hashString, runBenchmarkGroup } from "../harness.ts";

interface ApiRecord {
  readonly id: number;
  readonly name: string;
  readonly active: boolean;
  readonly score: number;
  readonly tags: readonly string[];
  readonly meta: {
    readonly region: string;
    readonly retries: number;
    readonly note: string | null;
  };
}

const smallObj = {
  ok: true,
  status: 200,
  requestId: "req-9876543210-abcdef",
  user: { id: 42, role: "admin", scopes: ["read", "write", "deploy"] },
  latencyMs: 1.75,
};
const smallJson = JSON.stringify(smallObj);

const records: ApiRecord[] = [];
for (let i = 0; i < 500; i++) {
  records.push({
    id: i,
    name: `service-node-${i}`,
    active: (i & 1) === 0,
    score: ((i * 37) % 1000) / 10,
    tags: ["prod", i % 3 === 0 ? "canary" : "stable", `zone-${i % 4}`],
    meta: {
      region: i % 2 === 0 ? "us-east-1" : "eu-west-1",
      retries: i % 5,
      note: i % 7 === 0 ? `escaped "quote" and \\slash\\ #${i}` : null,
    },
  });
}
const largePayload = { version: 2, count: records.length, items: records };
const largeJson = JSON.stringify(largePayload);

runBenchmarkGroup("json", "default", [
  {
    name: "json-parse-small-20k",
    operations: 20_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 20_000; i++) {
        const parsed = JSON.parse(smallJson) as typeof smallObj;
        h = hashMix(
          h,
          parsed.status + parsed.user.id + parsed.user.scopes.length,
        );
      }
      return h >>> 0;
    },
  },
  {
    name: "json-stringify-small-20k",
    operations: 20_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 20_000; i++) {
        const out = JSON.stringify(smallObj);
        h = hashMix(h, out.length);
      }
      return hashMix(h, hashString(JSON.stringify(smallObj)));
    },
  },
  {
    name: "json-parse-large-100",
    operations: 100,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 100; i++) {
        const parsed = JSON.parse(largeJson) as typeof largePayload;
        h = hashMix(
          h,
          parsed.count + parsed.items[i % parsed.items.length]!.id,
        );
      }
      return h >>> 0;
    },
  },
  {
    name: "json-stringify-large-100",
    operations: 100,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 100; i++) {
        const out = JSON.stringify(largePayload);
        h = hashMix(h, out.length);
      }
      return hashMix(h, hashString(JSON.stringify(largePayload)));
    },
  },
]);
