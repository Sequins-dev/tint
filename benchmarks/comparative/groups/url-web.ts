import { hashMix, hashString, runBenchmarkGroup } from "../harness.ts";

const sampleUrls = [
  "https://api.example.com:8443/v2/projects/tint/builds?limit=50&offset=100&sort=desc#summary",
  "http://user:pass@localhost:3000/a/b/../c/./d?foo=bar&baz=qux%201",
  "https://cdn.example.org/assets/bundle.min.js?v=20261215&hash=abcdef0123456789",
  "https://sub.domain.co.uk/search?q=typescript+compiler&lang=en&page=3",
];
const queryStr =
  "a=1&b=hello%20world&c=3&d=four&e=five&a=2&z=last&m=middle&k=value%2Fpath";

const cloneSource = {
  id: 1024,
  title: "structured-clone benchmark object",
  flags: [true, false, true, false],
  nested: {
    map: new Map([
      ["alpha", 1],
      ["beta", 2],
      ["gamma", 3],
    ]),
    set: new Set(["x", "y", "z"]),
    bytes: new Uint8Array([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]),
    date: new Date(1700000000000),
  },
};

runBenchmarkGroup("url-web", "default", [
  {
    name: "url-parse-and-format-10k",
    operations: 10_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 10_000; i++) {
        const u = new URL(sampleUrls[i % sampleUrls.length]!);
        h = hashMix(h, u.pathname.length + u.href.length + u.hostname.length);
      }
      return h >>> 0;
    },
  },
  {
    name: "url-search-params-10k",
    operations: 10_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 10_000; i++) {
        const sp = new URLSearchParams(queryStr);
        sp.set("page", String(i & 31));
        sp.sort();
        const out = sp.toString();
        h = hashMix(h, out.length + (sp.get("b")?.length ?? 0));
      }
      return h >>> 0;
    },
  },
  {
    name: "headers-ops-10k",
    operations: 10_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 10_000; i++) {
        const headers = new Headers([
          ["Content-Type", "application/json; charset=utf-8"],
          ["X-Request-Id", "abc-123"],
          ["Cache-Control", "no-cache"],
        ]);
        headers.append("X-Trace", "span-1");
        headers.append("X-Trace", "span-2");
        let count = 0;
        for (const [k, v] of headers) count += k.length + v.length;
        h = hashMix(h, count + (headers.get("x-trace")?.length ?? 0));
      }
      return h >>> 0;
    },
  },
  {
    name: "event-target-dispatch-20k",
    operations: 20_000,
    run: () => {
      const target = new EventTarget();
      let seen = 0;
      const l1 = () => {
        seen += 1;
      };
      const l2 = () => {
        seen += 2;
      };
      target.addEventListener("ping", l1);
      target.addEventListener("ping", l2);
      for (let i = 0; i < 20_000; i++) {
        target.dispatchEvent(new Event("ping"));
      }
      target.removeEventListener("ping", l1);
      target.removeEventListener("ping", l2);
      return seen;
    },
  },
  {
    name: "abort-controller-10k",
    operations: 10_000,
    run: () => {
      let aborted = 0;
      for (let i = 0; i < 10_000; i++) {
        const ac = new AbortController();
        ac.signal.addEventListener("abort", () => {
          aborted++;
        });
        ac.abort("done");
      }
      return aborted;
    },
  },
  {
    name: "structured-clone-5k",
    operations: 5_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 5_000; i++) {
        const copy = structuredClone(cloneSource);
        h = hashMix(
          h,
          copy.id +
            copy.nested.map.size +
            copy.nested.set.size +
            copy.nested.bytes.byteLength,
        );
      }
      return hashMix(h, hashString(cloneSource.title));
    },
  },
]);
