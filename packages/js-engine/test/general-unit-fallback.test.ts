import assert from "node:assert/strict";
import { test } from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { bindJavaScriptModule } from "@tint/typescript/binding";
import { parseModule } from "@tint/typescript/syntax";
import { createGeneralLowering } from "../src/program/index.ts";

const body = `function kernel(): number { return 6 * 7; }
function read(): number { return kernel() - arguments.length; }`;
const text = body + "\nexport function run(): number { return read(); }";

function lower(text: string, sourceValidated = true) {
  const parsed = parseModule(createSourceTextView(text));
  assert.ok(parsed.ok);
  const owner = parsed.value.statements.find(
    (statement) => statement.kind === "function" && statement.name === "read",
  );
  assert.ok(owner);
  const main = { id: "main", module: parsed.value, dependencies: new Map() };
  const lowering = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
    functionFallback: true,
  });
  const result = lowering.lower({
    modules: [main],
    available: [main],
    entry: "main",
    start: "run",
    boundaries: [],
    sourceValidated,
    trigger: {
      phase: "link",
      code: "UNKNOWN_NAME",
      capability: "arguments-object",
      location: { module: "main", start: owner.start, end: owner.end },
      owner: {
        kind: "function",
        module: "main",
        start: owner.start,
        end: owner.end,
      },
    },
  });
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

test("an arguments fallback retains ordinary siblings and wires both call directions", () => {
  const mixed = lower(text);
  assert.deepEqual(mixed.functions, [
    {
      module: "main",
      name: "read",
      start: body.indexOf("function read"),
      end: body.length,
    },
  ]);
  const typed = mixed.modules.find(({ id }) => id === "$typed:main");
  assert.ok(typed);
  assert.deepEqual(
    typed.module.statements
      .filter((statement) => statement.kind === "function")
      .map(({ name }) => name),
    ["kernel", "run"],
  );
  assert.equal(typed.dependencies.get("$general-host:main"), mixed.entry);
  const host = mixed.modules.find(({ id }) => id === mixed.entry);
  assert.equal(host?.dependencies.get(typed.id), typed.id);
});

test("identity-sensitive uses retain the whole-module path", () => {
  const result = lower(
    body +
      "\nexport function run(): number { const escaped = read; return escaped(); }",
  );
  assert.equal(result.functions, undefined);
  assert.ok(!result.modules.some(({ id }) => id === "$typed:main"));
});

test("unit fallback requires successful original source validation", () => {
  assert.equal(lower(text, false).functions, undefined);
});

test("annotated general functions carry primitive parameter and result contracts regardless of source validation", () => {
  const source = `function read(value: number = 21): number {
  if (arguments.length > 1) throw { value };
  return value * 2;
}
export function run(): number { return read(); }`;
  for (const validated of [true, false]) {
    const lowered = lower(source, validated);
    const general = lowered.modules.find(({ id }) => id === "$general:main");
    const helpers = general?.module.imports.flatMap(({ bindings }) =>
      bindings.map(({ imported }) => imported),
    );
    assert.equal(helpers?.includes("checkPrimitiveContract"), true);
    assert.equal(helpers?.includes("createCheckedSourceFunction"), true);
  }
});

test("a mixed unit with defaults keeps omitted and explicit arguments distinct", () => {
  const mixed = lower(`function kernel(): number { return 20; }
function read(value: number = kernel()): number {
  const observed = arguments.length;
  return value + observed;
}
export function run(): number { return read() + read(undefined) + 1; }`);
  assert.equal(mixed.functions?.[0]?.name, "read");
  const host = mixed.modules.find(({ id }) => id === mixed.entry);
  const adapters = host?.module.statements.filter(
    (statement) =>
      statement.kind === "function" &&
      /^\$tintCallUnit\d$/.test(statement.name),
  );
  assert.equal(adapters?.length, 2);
});

test("a reassignable typed callee retains the whole-module path", () => {
  const result = lower(
    body +
      "\nexport function run(): number { kernel = (): number => 42; return read(); }",
  );
  assert.equal(result.functions, undefined);
});

test("numeric rest arguments retain their annotation in the typed entry", () => {
  const mixed =
    lower(`function read(...values: number[]): number { return arguments.length; }
export function run(): number { return read(11, 12) - read(); }`);
  assert.equal(mixed.functions?.[0]?.name, "read");
  assert.equal(mixed.runtimes, undefined);
  const host = mixed.modules.find(({ id }) => id === mixed.entry);
  const call = host?.module.statements.find(
    (statement) =>
      statement.kind === "function" && statement.name === "$tintCallUnit",
  );
  assert.ok(call?.kind === "function");
  assert.equal(call.parameters[0]?.rest, true);
  assert.equal(call.parameters[0]?.type?.kind, "array");
});

test("a reentrant call can select a branch using the captured argument count", () => {
  const mixed = lower(`function kernel(): number { return read() + 22; }
function read(...values: number[]): number { return arguments.length === 0 ? 17 : kernel() + arguments.length; }
export function run(): number { return read(1, 2, 3); }`);
  assert.equal(mixed.functions?.[0]?.name, "read");
});

test("numeric arguments cross in both call directions", () => {
  const mixed =
    lower(`function kernel(left: number, right: number): number { return left * 10 + right; }
function read(value: number): number { return kernel(value, arguments.length) + 1; }
export function run(): number { return read(4); }`);
  assert.equal(mixed.functions?.[0]?.name, "read");
  assert.equal(mixed.usesRealm, false);
  assert.equal(mixed.runtimes, undefined);
  const host = mixed.modules.find(({ id }) => id === mixed.entry);
  const call = host?.module.statements.find(
    (statement) =>
      statement.kind === "function" && statement.name === "$tintCallUnit",
  );
  assert.ok(call?.kind === "function");
  assert.equal(call.parameters.length, 1);
  assert.equal(call.parameters[0]?.type?.kind, "named");
  assert.ok(host);
  const bound = bindJavaScriptModule(host.module);
  assert.ok(bound.ok);
  assert.equal(
    bound.value.references.some(({ global }) => global === "toRealmError"),
    false,
  );
  const general = mixed.modules.find(({ id }) => id === "$general:main");
  assert.equal(general?.dependencies.get("$typed:main"), "$typed:main");
  const leaf = general?.module.statements.find(
    (statement) =>
      statement.kind === "function" && statement.name === "$tintPrimitive",
  );
  assert.ok(leaf?.kind === "function");
  assert.equal(leaf.parameters[0]?.type?.kind, "named");
  if (leaf.parameters[0]?.type?.kind === "named")
    assert.equal(leaf.parameters[0].type.name, "unknown");
});

test("the Web networking prelude follows network access rather than unrelated realm access", () => {
  const lowering = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
    nodeEventLoop: {
      globals: "events",
      driver: "driver",
      clock: "clock",
      reactor: "reactor",
      console: "console",
      webStreams: "streams",
      webNetwork: "network",
    },
  });
  const nodeConsole = lowering.globalPreludes?.find(
    ({ module }) => module === "console",
  );
  const streams = lowering.globalPreludes?.find(
    ({ module }) => module === "streams",
  );
  const network = lowering.globalPreludes?.find(
    ({ module }) => module === "network",
  );
  assert.ok(nodeConsole);
  assert.ok(streams);
  assert.ok(network);
  function needsPrelude(
    prelude: NonNullable<typeof network>,
    text: string,
    id = "app/main.ts",
  ): boolean {
    const parsed = parseModule(createSourceTextView(text));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    return prelude.neededBy({
      id,
      module: parsed.value,
      dependencies: new Map(),
    });
  }
  const needsConsole = (text: string, id = "app/main.ts"): boolean =>
    needsPrelude(nodeConsole!, text, id);
  const needsNetwork = (text: string, id = "app/main.ts"): boolean =>
    needsPrelude(network!, text, id);
  const needsStreams = (text: string, id = "app/main.ts"): boolean =>
    needsPrelude(streams!, text, id);
  assert.equal(needsConsole("console.log(1);"), true);
  assert.equal(needsConsole("globalThis.console;"), true);
  assert.equal(needsConsole("'console' in globalThis;"), true);
  assert.equal(
    needsConsole("function f(console) { return console.log(1); }"),
    false,
  );
  assert.equal(
    needsConsole("function f(globalThis) { return globalThis.console; }"),
    false,
  );
  assert.equal(needsConsole("fetch(url); 'process' in globalThis;"), false);
  assert.equal(
    needsConsole(
      "Reflect.get(globalThis, 'console');",
      "packages/native-runtime/src/node/events.ts",
    ),
    false,
  );
  assert.equal(
    needsNetwork("globalThis.ReadableStream; 'process' in globalThis;"),
    false,
  );
  assert.equal(needsStreams("ReadableStream;"), true);
  assert.equal(needsStreams("globalThis.WritableStream;"), true);
  assert.equal(needsStreams("'TransformStream' in globalThis;"), true);
  for (const name of [
    "ReadableByteStreamController",
    "ReadableStreamBYOBReader",
    "ReadableStreamBYOBRequest",
    "TextEncoderStream",
    "TextDecoderStream",
    "CompressionStream",
    "DecompressionStream",
  ]) {
    assert.equal(needsStreams(`${name};`), true, `direct ${name}`);
    assert.equal(needsStreams(`globalThis.${name};`), true, `member ${name}`);
    assert.equal(needsStreams(`'${name}' in globalThis;`), true, `in ${name}`);
    assert.equal(
      needsStreams(`function f(${name}) { return ${name}; }`),
      false,
      `shadowed ${name}`,
    );
  }
  assert.equal(needsStreams("fetch(url);"), false);
  assert.equal(needsStreams("'process' in globalThis;"), false);
  assert.equal(
    needsStreams(
      "function f(globalThis) { return globalThis.ReadableStream; }",
    ),
    false,
  );
  assert.equal(
    needsNetwork(
      "Object.defineProperty(globalThis, name, descriptor);",
      "packages/native-runtime/src/node/stream-web.ts",
    ),
    false,
  );
  assert.equal(needsNetwork("fetch(url);"), true);
  assert.equal(needsNetwork('globalThis["fetch"];'), true);
  assert.equal(needsNetwork("globalThis?.WebSocket;"), true);
  assert.equal(needsNetwork("'EventSource' in (globalThis);"), true);
  assert.equal(
    needsNetwork("function f(globalThis) { return globalThis.fetch; }"),
    false,
  );
  assert.equal(needsNetwork("globalThis[name];"), true);
  assert.equal(needsNetwork("eval(source);"), true);
  assert.equal(needsNetwork("globalThis.eval(source);"), true);
  assert.equal(needsNetwork("globalThis.globalThis.fetch;"), true);
  assert.equal(needsNetwork("'eval' in globalThis;"), false);
});

test("built-in native-runtime modules skip general-path contract injection while user modules enforce theirs", () => {
  const builtin = parseModule(
    createSourceTextView(
      `export function join(...paths: string[]): string { return paths.join("/"); }`,
    ),
  );
  const user = parseModule(
    createSourceTextView(
      `import { join } from "node:path";
export function run(x: string): string { return join(x); }`,
    ),
  );
  assert.ok(builtin.ok && user.ok);
  const builtinId = "packages/native-runtime/src/node/path-core.ts";
  const builtinModule = {
    id: builtinId,
    module: builtin.value,
    dependencies: new Map(),
  };
  const userModule = {
    id: "main",
    module: user.value,
    dependencies: new Map([["node:path", builtinId]]),
  };
  const lowering = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
  });
  const result = lowering.lower({
    modules: [builtinModule, userModule],
    available: [builtinModule, userModule],
    entry: "main",
    start: "run",
    boundaries: [],
    sourceValidated: false,
  });
  assert.ok(result.ok, result.ok ? "" : result.error);
  const loweredBuiltin = result.value.modules.find(
    ({ id }) => id === "$general:" + builtinId,
  );
  const loweredUser = result.value.modules.find(
    ({ id }) => id === "$general:main",
  );
  const importedHelpers = (mod: typeof loweredUser) =>
    mod?.module.imports.flatMap(({ bindings }) =>
      bindings.map(({ imported }) => imported),
    ) ?? [];
  assert.equal(
    importedHelpers(loweredBuiltin).includes("checkPrimitiveContract"),
    false,
  );
  assert.equal(
    importedHelpers(loweredBuiltin).includes("createCheckedSourceFunction"),
    false,
  );
  assert.equal(
    importedHelpers(loweredUser).includes("checkPrimitiveContract"),
    true,
  );
  assert.equal(
    importedHelpers(loweredUser).includes("createCheckedSourceFunction"),
    true,
  );
});

test("global preludes install lazily so isolates do not evaluate unused preludes at startup", () => {
  const mk = (id: string, source: string) => {
    const parsed = parseModule(createSourceTextView(source));
    assert.ok(parsed.ok, id);
    return {
      id,
      module: parsed.value,
      dependencies: new Map<string, string>(),
    };
  };
  const consoleMod = mk("prelude-console", `export const c = 1;`);
  const perfMod = mk(
    "prelude-perf",
    `export const performance = {};
export class Performance {}
export class PerformanceEntry {}
export class PerformanceMark {}
export class PerformanceMeasure {}
export class PerformanceObserver {}
export class PerformanceObserverEntryList {}
export class PerformanceResourceTiming {}`,
  );
  const streamsMod = mk(
    "prelude-streams",
    `export class ReadableStream {}
export class ReadableStreamDefaultReader {}
export class ReadableStreamDefaultController {}
export class ReadableByteStreamController {}
export class ReadableStreamBYOBReader {}
export class ReadableStreamBYOBRequest {}
export class WritableStream {}
export class WritableStreamDefaultWriter {}
export class WritableStreamDefaultController {}
export class TransformStream {}
export class TransformStreamDefaultController {}
export class ByteLengthQueuingStrategy {}
export class CountQueuingStrategy {}
export class TextEncoderStream {}
export class TextDecoderStream {}
export class CompressionStream {}
export class DecompressionStream {}`,
  );
  const networkMod = mk(
    "prelude-network",
    `export function fetch() {}
export class Headers {}
export class Request {}
export class Response {}
export class WebSocket {}
export class EventSource {}
export class Blob {}
export class File {}
export class FormData {}
export class CloseEvent {}`,
  );
  const entry = mk(
    "main",
    `export function run() {
  return typeof console + typeof performance + typeof ReadableStream + typeof fetch;
}`,
  );
  const lowering = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
    nodeEventLoop: {
      globals: "ev-globals",
      driver: "ev-driver",
      clock: "ev-clock",
      reactor: "ev-reactor",
      console: consoleMod.id,
      performance: perfMod.id,
      webStreams: streamsMod.id,
      webNetwork: networkMod.id,
    },
  });
  const modules = [entry, consoleMod, perfMod, streamsMod, networkMod];
  const result = lowering.lower({
    modules,
    available: modules,
    entry: entry.id,
    start: "run",
    boundaries: [],
    sourceValidated: false,
  });
  assert.ok(result.ok, result.ok ? "" : result.error);
  const host = result.value.modules.find(({ id }) => id === result.value.entry);
  assert.ok(host);
  const objectImports =
    host.module.imports
      .find((imp) => imp.specifier === "objects")
      ?.bindings.map(({ imported }) => imported) ?? [];
  assert.equal(objectImports.includes("defineOwnProperty"), true);
  assert.equal(objectImports.includes("getOwnProperty"), true);
  const startFn = host.module.statements.find(
    (s) => s.kind === "function" && s.name === "run",
  );
  assert.ok(startFn && startFn.kind === "function");
  const lazyCalls: number[] = [];
  let hasInstallLazyDecl = false;
  let hasInstallLazyConsoleCall = false;
  let networkHasPerfPrerequisite = false;
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record.kind === "function" && record.name === "installLazyPrelude")
      hasInstallLazyDecl = true;
    if (
      record.kind === "call" &&
      typeof record.callee === "object" &&
      record.callee !== null &&
      (record.callee as Record<string, unknown>).kind === "identifier"
    ) {
      const calleeName = (record.callee as Record<string, unknown>).name;
      if (calleeName === "installLazyConsole") hasInstallLazyConsoleCall = true;
      if (calleeName === "installLazyPrelude") {
        const args = Array.isArray(record.arguments) ? record.arguments : [];
        const firstArg = args[0] as Record<string, unknown> | undefined;
        if (firstArg?.kind === "number" && typeof firstArg.value === "number")
          lazyCalls.push(firstArg.value);
        const thirdArg = args[2] as Record<string, unknown> | undefined;
        if (
          thirdArg?.kind === "identifier" &&
          thirdArg.name === "ensurePerfPrelude"
        )
          networkHasPerfPrerequisite = true;
      }
    }
    for (const value of Object.values(record)) visit(value);
  };
  visit(startFn.body);
  assert.equal(hasInstallLazyDecl, true);
  assert.equal(hasInstallLazyConsoleCall, true);
  assert.equal(lazyCalls.length, 3);
  assert.equal(networkHasPerfPrerequisite, true);
  // Without any prelude modules, lazy helpers and accessor imports are omitted.
  const noPreludes = lowering.lower({
    modules: [entry],
    available: [entry],
    entry: entry.id,
    start: "run",
    boundaries: [],
    sourceValidated: false,
  });
  assert.ok(noPreludes.ok, noPreludes.ok ? "" : noPreludes.error);
  const noPreludeHost = noPreludes.value.modules.find(
    ({ id }) => id === noPreludes.value.entry,
  );
  assert.ok(noPreludeHost);
  const noPreludeObjectImports =
    noPreludeHost.module.imports
      .find((imp) => imp.specifier === "objects")
      ?.bindings.map(({ imported }) => imported) ?? [];
  assert.equal(noPreludeObjectImports.includes("defineOwnProperty"), false);
  assert.equal(noPreludeObjectImports.includes("getOwnProperty"), false);
});

test("Web networking prelude installs granular lazy sub-module getters and lazy module loader", () => {
  const mk = (id: string, text: string) => {
    const parsed = parseModule(createSourceTextView(text));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    return {
      id,
      module: parsed.value,
      dependencies: new Map<string, string>(),
    };
  };
  const entry = mk(
    "app/main.ts",
    "export function run(): number { return typeof Headers === 'function' && typeof fetch === 'function' ? 42 : 0; }\n",
  );
  const sub = (id: string, body: string) =>
    mk("packages/native-runtime/src/node/" + id, body);
  const fetchTypesMod = sub(
    "web-fetch-types.ts",
    "export class Headers {}\nexport class Request {}\nexport class Response {}\nexport class Blob {}\nexport class File {}\nexport class FormData {}\n",
  );
  const fetchMod = sub("web-fetch.ts", "export async function fetch() {}\n");
  const wsMod = sub("web-socket.ts", "export class WebSocket {}\n");
  const esMod = sub("web-event-source.ts", "export class EventSource {}\n");
  const eventsMod = sub(
    "web-network-events.ts",
    "export class CloseEvent {}\nexport class MessageEvent {}\n",
  );
  const httpClientMod = sub("http-client.ts", "export function request() {}\n");
  const httpsMod = sub("https.ts", "export function request() {}\n");
  const netMod = sub("net.ts", "export class Socket {}\n");
  const perfMod = sub("perf-hooks.ts", "export const performance = {};\n");
  const dcMod = sub("diagnostics-channel.ts", "export function channel() {}\n");
  const decodeMod = sub(
    "web-fetch-decode.ts",
    "export function createContentDecoder() {}\n",
  );
  const networkMod = sub("web-network.ts", "export const stub = 1;\n");
  const lowering = createGeneralLowering({
    runtime: {
      objects: "objects",
      modules: "modules",
      globalEnvironment: "global",
      environmentRecords: "records",
    },
    nodeEventLoop: {
      globals: "ev-globals",
      driver: "ev-driver",
      clock: "ev-clock",
      reactor: "ev-reactor",
      performance: perfMod.id,
      webNetwork: networkMod.id,
    },
  });
  const modules = [
    entry,
    networkMod,
    fetchTypesMod,
    fetchMod,
    wsMod,
    esMod,
    eventsMod,
    httpClientMod,
    httpsMod,
    netMod,
    perfMod,
    dcMod,
    decodeMod,
  ];
  const result = lowering.lower({
    modules,
    available: modules,
    entry: entry.id,
    start: "run",
    boundaries: [],
    sourceValidated: false,
  });
  assert.ok(result.ok, result.ok ? "" : result.error);
  const host = result.value.modules.find(({ id }) => id === result.value.entry);
  assert.ok(host);
  const objectImports =
    host.module.imports
      .find((imp) => imp.specifier === "objects")
      ?.bindings.map(({ imported }) => imported) ?? [];
  assert.equal(objectImports.includes("registeredSymbol"), true);
  const startFn = host.module.statements.find(
    (s) => s.kind === "function" && s.name === "run",
  );
  assert.ok(startFn && startFn.kind === "function");
  const lazyTargetIndices: number[] = [];
  let hasLoaderSymbol = false;
  let hasEnsurePerfPrerequisite = false;
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record.kind === "string" && record.value === "tint.network.loadModule")
      hasLoaderSymbol = true;
    if (
      record.kind === "call" &&
      typeof record.callee === "object" &&
      record.callee !== null &&
      (record.callee as Record<string, unknown>).kind === "identifier" &&
      (record.callee as Record<string, unknown>).name === "installLazyPrelude"
    ) {
      const args = Array.isArray(record.arguments) ? record.arguments : [];
      const firstArg = args[0] as Record<string, unknown> | undefined;
      if (firstArg?.kind === "number" && typeof firstArg.value === "number")
        lazyTargetIndices.push(firstArg.value);
      const thirdArg = args[2] as Record<string, unknown> | undefined;
      if (
        thirdArg?.kind === "identifier" &&
        thirdArg.name === "ensurePerfPrelude"
      )
        hasEnsurePerfPrerequisite = true;
    }
    for (const value of Object.values(record)) visit(value);
  };
  visit(startFn.body);
  // 1 performance prelude + 5 granular networking sub-module preludes (never aggregate web-network.ts).
  assert.equal(lazyTargetIndices.length, 6);
  assert.equal(lazyTargetIndices.includes(1), false);
  assert.equal(hasLoaderSymbol, true);
  assert.equal(hasEnsurePerfPrerequisite, false);
});
