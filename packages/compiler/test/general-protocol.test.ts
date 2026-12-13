import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import {
  decodeGeneralRpcRequest,
  decodeGeneralRpcResponse,
  encodeGeneralRpcRequest,
  encodeGeneralRpcResponse,
  preludeNeededByKind,
} from "../src/general-protocol.ts";

describe("general-lowering binary RPC protocol", () => {
  it("round-trips describe requests and responses", () => {
    const req = {
      kind: "describe" as const,
      targetOS: "darwin" as const,
      targetArch: "aarch64" as const,
      options: {
        nodeEventLoop: true,
        nodeWorkers: {
          managedBytes: 67108864,
          stackBytes: 16777216,
          nodeHosted: false,
        },
        timeZonePath: "/etc/localtime",
      },
    };
    assert.deepEqual(decodeGeneralRpcRequest(encodeGeneralRpcRequest(req)), {
      ...req,
      options: {
        functionFallback: undefined,
        nativeScriptCalls: undefined,
        htmlDDAObjects: undefined,
        nodeEventLoop: true,
        nodeVm: undefined,
        nodeWorkers: req.options.nodeWorkers,
        timeZonePath: "/etc/localtime",
      },
    });

    const res = {
      kind: "describe" as const,
      value: {
        runtimeModules: ["packages/js-runtime/src/objects/index.ts"],
        recordBindings: [
          {
            module: "packages/js-runtime/src/objects/index.ts",
            name: "viewObjectValue",
            operation: "view" as const,
          },
        ],
        runtimes: [
          {
            module: "packages/js-runtime/src/objects/index.ts",
            namespace: "general-object-views",
            retainedExports: ["viewObjectValue"],
          },
        ],
        syntheticModules: ["node:worker_threads", "node:crypto"],
        globalPreludes: [
          {
            kind: "console" as const,
            module: "packages/native-runtime/src/node/console.ts",
          },
          {
            kind: "performance" as const,
            module: "packages/native-runtime/src/node/perf-hooks.ts",
          },
          {
            kind: "streams" as const,
            module: "packages/native-runtime/src/node/stream-web.ts",
          },
          {
            kind: "network" as const,
            module: "packages/native-runtime/src/node/web-network.ts",
          },
          {
            kind: "channels" as const,
            module: "packages/native-runtime/src/node/web-channels.ts",
          },
        ],
        hasPrepareTypedWorkers: true,
        hasPrepareTypedEventLoop: true,
      },
    };
    assert.deepEqual(
      decodeGeneralRpcResponse(encodeGeneralRpcResponse(res)),
      res,
    );
  });

  it("round-trips lower requests and program responses", () => {
    const parsed = parseModule(
      createSourceTextView(
        "export const x = 42;\nconsole.log(performance.now());\n",
      ),
    );
    assert.equal(parsed.ok, true);
    const mod = {
      id: "app.mjs",
      module: parsed.value,
      dependencies: new Map([
        ["node:path", "packages/native-runtime/src/node/path.ts"],
      ]),
    };
    assert.equal(preludeNeededByKind("console", mod), true);
    assert.equal(preludeNeededByKind("performance", mod), true);
    assert.equal(preludeNeededByKind("streams", mod), false);
    assert.equal(preludeNeededByKind("network", mod), false);
    assert.equal(preludeNeededByKind("channels", mod), false);
    for (const name of ["MessageChannel", "MessagePort", "BroadcastChannel"]) {
      const chParsed = parseModule(
        createSourceTextView(`export const ctor = ${name};\n`),
      );
      assert.equal(chParsed.ok, true);
      assert.equal(
        preludeNeededByKind("channels", {
          id: "app.mjs",
          module: chParsed.value,
          dependencies: new Map(),
        }),
        true,
        `expected channels prelude for ${name}`,
      );
    }
    for (const name of [
      "PerformanceObserverEntryList",
      "PerformanceResourceTiming",
    ]) {
      const perfParsed = parseModule(
        createSourceTextView(`export const ctor = ${name};\n`),
      );
      assert.equal(perfParsed.ok, true);
      assert.equal(
        preludeNeededByKind("performance", {
          id: "app.mjs",
          module: perfParsed.value,
          dependencies: new Map(),
        }),
        true,
        `expected performance prelude for ${name}`,
      );
    }
    for (const [source, expected] of [
      ["export const x = 42;\n", false],
      ["export function f(console: unknown) { return console; }\n", false],
      ["export const c = globalThis.console;\n", true],
      ["export const has = 'console' in globalThis;\n", true],
      ["export const has = 'process' in globalThis;\n", false],
    ] as const) {
      const consoleParsed = parseModule(createSourceTextView(source));
      assert.equal(consoleParsed.ok, true);
      assert.equal(
        preludeNeededByKind("console", {
          id: "app.mjs",
          module: consoleParsed.value,
          dependencies: new Map(),
        }),
        expected,
        `unexpected console prelude result for ${source}`,
      );
    }
    for (const name of [
      "ReadableByteStreamController",
      "ReadableStreamBYOBReader",
      "ReadableStreamBYOBRequest",
      "TextEncoderStream",
      "TextDecoderStream",
      "CompressionStream",
      "DecompressionStream",
    ]) {
      const streamParsed = parseModule(
        createSourceTextView(`export const ctor = ${name};\n`),
      );
      assert.equal(streamParsed.ok, true);
      assert.equal(
        preludeNeededByKind("streams", {
          id: "app.mjs",
          module: streamParsed.value,
          dependencies: new Map(),
        }),
        true,
        `expected streams prelude for ${name}`,
      );
    }

    const req = {
      kind: "lower" as const,
      targetOS: "linux" as const,
      targetArch: "x86_64" as const,
      options: { nodeEventLoop: true },
      request: {
        modules: [mod],
        available: [mod],
        entry: "app.mjs",
        boundaries: [],
      },
    };
    const decodedReq = decodeGeneralRpcRequest(encodeGeneralRpcRequest(req));
    assert.equal(decodedReq.kind, "lower");
    assert.equal(decodedReq.request.entry, "app.mjs");
    assert.equal(decodedReq.request.modules.length, 1);
    assert.equal(
      decodedReq.request.modules[0]?.dependencies.get("node:path"),
      "packages/native-runtime/src/node/path.ts",
    );

    const res = {
      kind: "program" as const,
      result: {
        ok: true as const,
        value: {
          modules: [mod],
          entry: "app.mjs",
          usesRealm: true,
          workerModules: ["worker.mjs"],
        },
      },
    };
    const decodedRes = decodeGeneralRpcResponse(encodeGeneralRpcResponse(res));
    assert.equal(decodedRes.kind, "program");
    assert.equal(decodedRes.result.ok, true);
    if (decodedRes.result.ok) {
      assert.equal(decodedRes.result.value.entry, "app.mjs");
      assert.equal(decodedRes.result.value.usesRealm, true);
      assert.deepEqual(decodedRes.result.value.workerModules, ["worker.mjs"]);
    }

    const eventLoopReq = {
      kind: "prepare-typed-event-loop" as const,
      targetOS: "darwin" as const,
      targetArch: "aarch64" as const,
      options: {
        nodeEventLoop: true,
      },
      request: {
        available: [mod],
        modules: [],
        entry: "app.mjs",
        start: "run",
        boundaries: [],
      },
    };
    const decodedLoop = decodeGeneralRpcRequest(
      encodeGeneralRpcRequest(eventLoopReq),
    );
    assert.equal(decodedLoop.kind, "prepare-typed-event-loop");
    if (decodedLoop.kind === "prepare-typed-event-loop") {
      assert.equal(decodedLoop.request.entry, "app.mjs");
      assert.equal(decodedLoop.request.start, "run");
      assert.equal(decodedLoop.request.modules.length, 0);
    }
  });
});
