import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import {
  generalRunDispatcher,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";
import {
  m4p2HttpMixedSource,
  m4p2HttpTypedSource,
  m4p2HttpUntypedSource,
  runNodeNetSuiteCase,
  type NodeNetSuiteCaseName,
} from "./node-net-suite.ts";

const nodeModules = "packages/native-runtime/src/node/";
const pem = (name: string): string =>
  JSON.stringify(
    readFileSync(
      new URL("./fixtures/node-tls/" + name + ".pem", import.meta.url),
      "utf8",
    ),
  );

const alsKeepAliveSource = `
import { AsyncLocalStorage } from "node:async_hooks";
import { once } from "node:events";
import http, { Agent as HttpAgent, createServer as createHttpServer, get as httpGet, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, createServer as createHttpsServer, request as httpsRequest } from "node:https";

const ca: string = ${pem("ca")};
const cert: string = ${pem("server")};
const key: string = ${pem("server-key")};

interface RequestTrace {
  socket: unknown;
  atSocket: string | undefined;
  atResponse: string | undefined;
  atData: string | undefined;
  atEnd: string | undefined;
  atClose: string | undefined;
  reused: boolean;
  body: string;
}

export async function run(): Promise<number> {
  const als = new AsyncLocalStorage<string>();
  const httpServerEntryStores: (string | undefined)[] = [];
  const httpsServerEntryStores: (string | undefined)[] = [];
  let serverCount = 0;
  const stallTimers: ReturnType<typeof setTimeout>[] = [];

  const handleRequest = (
    entryStores: (string | undefined)[],
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void => {
    entryStores.push(als.getStore());
    const id = serverCount++;
    const url = req.url ?? "/";
    if (url === "/stall") {
      const t = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) res.end("stalled");
      }, 250);
      t.unref();
      stallTimers.push(t);
      res.on("close", () => clearTimeout(t));
      return;
    }
    if (url === "/slow-q0") {
      als.run("srv-" + id, () => {
        setTimeout(() => {
          res.end("slow-q0");
        }, 30);
      });
      return;
    }
    if (url === "/close-q0") {
      res.setHeader("Connection", "close");
      als.run("srv-close-" + id, () => {
        setTimeout(() => {
          res.end("close-q0");
        }, 20);
      });
      return;
    }
    if (id % 2 === 1) {
      als.enterWith("srv-enter-" + id);
      res.end("ok:" + url);
      return;
    }
    als.run("srv-run-" + id, () => {
      res.end("ok:" + url);
    });
  };

  const httpServer = createHttpServer((req, res) =>
    handleRequest(httpServerEntryStores, req, res),
  );
  httpServer.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  const httpPort: number = (httpServer.address() as { port: number }).port;

  const httpsServer = createHttpsServer({ key, cert }, (req, res) =>
    handleRequest(httpsServerEntryStores, req, res),
  );
  httpsServer.listen(0, "127.0.0.1");
  await once(httpsServer, "listening");
  const httpsPort: number = (httpsServer.address() as { port: number }).port;

  const runHttp = (
    tag: string | undefined,
    opts: http.RequestOptions,
    useHttps: boolean = false,
  ): Promise<RequestTrace> => {
    const start = (): Promise<RequestTrace> =>
      new Promise((resolve, reject) => {
        const trace: RequestTrace = {
          socket: null,
          atSocket: "UNSET",
          atResponse: "UNSET",
          atData: "UNSET",
          atEnd: "UNSET",
          atClose: "UNSET",
          reused: false,
          body: "",
        };
        const submit = useHttps ? httpsRequest : httpRequest;
        const req = submit(opts, (res) => {
          trace.atResponse = als.getStore();
          trace.reused = req.reusedSocket;
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            if (trace.atData === "UNSET") trace.atData = als.getStore();
            trace.body += chunk;
          });
          res.on("end", () => {
            trace.atEnd = als.getStore();
          });
          res.on("error", reject);
        });
        req.on("socket", (sock) => {
          trace.socket = sock;
          trace.atSocket = als.getStore();
        });
        req.on("close", () => {
          trace.atClose = als.getStore();
          resolve(trace);
        });
        req.on("error", reject);
        req.end();
      });
    return tag === undefined ? start() : als.run(tag, start);
  };

  const checkTrace = (
    trace: RequestTrace,
    expectedStore: string | undefined,
    expectedBody: string,
    expectedReused: boolean | undefined,
  ): boolean =>
    trace.atSocket === expectedStore &&
    trace.atResponse === expectedStore &&
    trace.atData === expectedStore &&
    trace.atEnd === expectedStore &&
    trace.atClose === expectedStore &&
    trace.body === expectedBody &&
    (expectedReused === undefined || trace.reused === expectedReused);

  const agent = new HttpAgent({ keepAlive: true, maxSockets: 1 });
  const closeQueueAgent = new HttpAgent({ keepAlive: true, maxSockets: 1 });
  const tlsAgent = new HttpsAgent({ keepAlive: true, maxSockets: 1, ca });
  try {
    // 1. Sequential keep-alive on maxSockets: 1 (including reset back to undefined).
    const c0 = await runHttp("c0", { host: "127.0.0.1", port: httpPort, path: "/seq/0", agent });
    if (!checkTrace(c0, "c0", "ok:/seq/0", false)) return 10;
    const c1 = await runHttp("c1", { host: "127.0.0.1", port: httpPort, path: "/seq/1", agent });
    if (!checkTrace(c1, "c1", "ok:/seq/1", true)) return 11;
    const cu = await runHttp(undefined, { host: "127.0.0.1", port: httpPort, path: "/seq/u", agent });
    if (!checkTrace(cu, undefined, "ok:/seq/u", true)) return 12;
    const c2 = await runHttp("c2", { host: "127.0.0.1", port: httpPort, path: "/seq/2", agent });
    if (!checkTrace(c2, "c2", "ok:/seq/2", true)) return 13;

    // 2. Queued concurrent requests on maxSockets: 1 (socket freed while q0 is active).
    const [q0, q1] = await Promise.all([
      runHttp("q0", { host: "127.0.0.1", port: httpPort, path: "/slow-q0", agent }),
      runHttp("q1", { host: "127.0.0.1", port: httpPort, path: "/seq/q1", agent }),
    ]);
    if (!checkTrace(q0, "q0", "slow-q0", true)) return 14;
    if (!checkTrace(q1, "q1", "ok:/seq/q1", undefined) || q1.socket !== q0.socket) return 15;

    // 3. Queued concurrent request whose predecessor closes (new socket created in qc1 context).
    const [qc0, qc1] = await Promise.all([
      runHttp("qc0", { host: "127.0.0.1", port: httpPort, path: "/close-q0", agent: closeQueueAgent }),
      runHttp("qc1", { host: "127.0.0.1", port: httpPort, path: "/seq/qc1", agent: closeQueueAgent }),
    ]);
    if (!checkTrace(qc0, "qc0", "close-q0", false)) return 16;
    if (!checkTrace(qc1, "qc1", "ok:/seq/qc1", false)) return 17;

    // 4. Timeout callback on a reused keep-alive socket runs in the new request's context.
    const timeoutResult = await als.run(
      "t1",
      () =>
        new Promise<{ store: string | undefined; reused: boolean }>((resolve, reject) => {
          let store: string | undefined = "UNSET";
          const req = httpRequest({ host: "127.0.0.1", port: httpPort, path: "/stall", agent });
          req.setTimeout(35, () => {
            store = als.getStore();
            req.destroy();
          });
          req.on("error", () => {});
          req.on("close", () => {
            resolve({ store, reused: req.reusedSocket });
          });
          req.on("response", () => reject(new Error("unexpected response")));
          req.end();
        }),
    );
    if (!timeoutResult.reused || timeoutResult.store !== "t1") return 18;

    // 5. Default http.get (globalAgent) + fetch() keep-alive isolation.
    const base = "http://127.0.0.1:" + httpPort;
    for (let i = 0; i < 3; i++) {
      const tag = "g" + i;
      const got = await als.run(
        tag,
        () =>
          new Promise<{ atRes: string | undefined; atData: string | undefined; atEnd: string | undefined; body: string }>((resolve, reject) => {
            let atData: string | undefined = "UNSET";
            let atEnd: string | undefined = "UNSET";
            let body = "";
            httpGet(base + "/global/" + i, (res) => {
              const atRes = als.getStore();
              res.setEncoding("utf8");
              res.on("data", (chunk: string) => {
                if (atData === "UNSET") atData = als.getStore();
                body += chunk;
              });
              res.on("end", () => {
                atEnd = als.getStore();
                resolve({ atRes, atData, atEnd, body });
              });
              res.on("error", reject);
            }).on("error", reject);
          }),
      );
      if (got.atRes !== tag || got.atData !== tag || got.atEnd !== tag || got.body !== "ok:/global/" + i)
        return 20 + i;
    }

    for (let i = 0; i < 3; i++) {
      const tag = "f" + i;
      const fetched = await als.run(tag, async () => {
        const res = await fetch(base + "/fetch/" + i);
        const atRes = als.getStore();
        const body = await res.text();
        const atBody = als.getStore();
        return { atRes, atBody, body };
      });
      if (fetched.atRes !== tag || fetched.atBody !== tag || fetched.body !== "ok:/fetch/" + i)
        return 25 + i;
    }

    // Reusing the globalAgent socket after fetch() outside als.run must see undefined.
    const afterFetch = await new Promise<{ atRes: string | undefined; atEnd: string | undefined; body: string }>((resolve, reject) => {
      let body = "";
      httpGet(base + "/after-fetch", (res) => {
        const atRes = als.getStore();
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => { body += chunk; });
        res.on("end", () => resolve({ atRes, atEnd: als.getStore(), body }));
        res.on("error", reject);
      }).on("error", reject);
    });
    if (afterFetch.atRes !== undefined || afterFetch.atEnd !== undefined || afterFetch.body !== "ok:/after-fetch")
      return 29;

    // 6. Server-side keep-alive never leaks stores across requests on the same connection.
    if (httpServerEntryStores.length < 10) return 30;
    for (const store of httpServerEntryStores) {
      if (store !== undefined) return 31;
    }

    // 7. HTTPS keep-alive (TLS socket) sequential + reset to undefined + queued concurrent.
    const s0 = await runHttp("s0", { host: "127.0.0.1", port: httpsPort, path: "/tls/0", agent: tlsAgent }, true);
    if (!checkTrace(s0, "s0", "ok:/tls/0", false)) return 32;
    const s1 = await runHttp("s1", { host: "127.0.0.1", port: httpsPort, path: "/tls/1", agent: tlsAgent }, true);
    if (!checkTrace(s1, "s1", "ok:/tls/1", true)) return 33;
    const su = await runHttp(undefined, { host: "127.0.0.1", port: httpsPort, path: "/tls/u", agent: tlsAgent }, true);
    if (!checkTrace(su, undefined, "ok:/tls/u", true)) return 34;
    const [sq0, sq1] = await Promise.all([
      runHttp("sq0", { host: "127.0.0.1", port: httpsPort, path: "/slow-q0", agent: tlsAgent }, true),
      runHttp("sq1", { host: "127.0.0.1", port: httpsPort, path: "/tls/sq1", agent: tlsAgent }, true),
    ]);
    if (!checkTrace(sq0, "sq0", "slow-q0", true)) return 35;
    if (!checkTrace(sq1, "sq1", "ok:/tls/sq1", undefined) || sq1.socket !== sq0.socket) return 36;
    if (httpsServerEntryStores.length !== 5) return 37;
    for (const store of httpsServerEntryStores) {
      if (store !== undefined) return 38;
    }

    return 42;
  } finally {
    for (const t of stallTimers) clearTimeout(t);
    agent.destroy();
    closeQueueAgent.destroy();
    tlsAgent.destroy();
    http.globalAgent.destroy();
    const c1 = once(httpServer, "close");
    const c2 = once(httpsServer, "close");
    httpServer.close();
    httpsServer.close();
    httpServer.closeAllConnections();
    httpsServer.closeAllConnections();
    await Promise.all([c1, c2]);
  }
}
`;

function buildAlsKeepAliveImage(): string {
  const cases = [
    {
      name: "als-keepalive",
      specifier: "./als-keepalive.ts",
      id: "fixture:als-keepalive",
      text: alsKeepAliveSource,
      deps: [
        ["node:async_hooks", nodeModules + "async-hooks.ts"],
        ["node:events", nodeModules + "events.ts"],
        ["node:http", nodeModules + "http.ts"],
        ["node:https", nodeModules + "https.ts"],
      ] as readonly [string, string][],
    },
  ];
  const dispatcher = generalRunDispatcher(cases);
  return sharedFixtureImage(
    "node-http-als-keepalive",
    [dispatcher, alsKeepAliveSource],
    () =>
      prepareHostedFixture(
        dispatcher,
        "node-http-als-keepalive",
        [
          ["node:process", nodeProcessModule],
          ["./als-keepalive.ts", "fixture:als-keepalive"],
        ],
        cases.map(({ id, text, deps }) => parseFixtureModule(id, text, deps)),
        [],
        [],
        {
          nodeEventLoop: true,
          managedBytes: 268435456,
          allocationCapacity: 2097152,
        },
      ),
  );
}

const fixtures: readonly [string, NodeNetSuiteCaseName, string][] = [
  ["mixed", "m4p2-http-mixed", m4p2HttpMixedSource],
  ["typed", "m4p2-http-typed", m4p2HttpTypedSource],
  ["untyped", "m4p2-http-untyped", m4p2HttpUntypedSource],
];
for (const [name, caseName, source] of fixtures) {
  test("HTTP " + name + " loopback matches Node", () => {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          '\nconsole.log("fixture=" + await run());',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^fixture=42$/m);
  });

  test("HTTP " + name + " loopback runs natively", () => {
    runNodeNetSuiteCase(caseName);
  });
}

test("HTTP/HTTPS/fetch keep-alive AsyncLocalStorage isolation matches Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(alsKeepAliveSource) +
        '\nconsole.log("fixture=" + await run());',
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^fixture=42$/m);
});

test("HTTP/HTTPS/fetch keep-alive AsyncLocalStorage isolation runs natively", () => {
  runNativeSuiteCase(buildAlsKeepAliveImage(), ["als-keepalive"], {
    cleanup: true,
  });
});
