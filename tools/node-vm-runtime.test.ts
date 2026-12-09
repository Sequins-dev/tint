import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import {
  prepareHostedFixture,
  sharedFixtureImage,
  verifyHostedFixtureImage,
} from "./hosted-fixture.ts";

const source = `
import vm, { Script, createContext, isContext, runInContext, runInNewContext, runInThisContext, compileFunction, constants } from "node:vm";
export async function run(): Promise<number> {
  if (vm.Script !== Script || (await import("node:vm")).createContext !== createContext) return 2;
  const sandbox = { value: 5 };
  if (createContext(sandbox, {name: "sandbox"}) !== sandbox || !isContext(sandbox) || isContext({})) return 3;
  const other = createContext({value: 20});
  const script = new Script("let step = 3; value += step; ({ value, Array, global: globalThis })", { filename: "fixture.js" });
  const first = script.runInContext(sandbox);
  const second = script.runInContext(other);
  if (first.value !== 8 || sandbox.value !== 8 || other.value !== 23 || first.Array === Array || first.Array === second.Array || first.global === sandbox) return 4;
  if (runInContext("step", sandbox) !== 3 || runInContext("typeof process + typeof Buffer + typeof require", sandbox) !== "undefinedundefinedundefined") return 5;
  sandbox.value = 9;
  if (runInContext("value", sandbox) !== 9 || !runInContext("delete value", sandbox) || "value" in sandbox) return 6;
  const global = createContext(constants.DONT_CONTEXTIFY);
  if (runInContext("globalThis", global) !== global || global.Array === Array) return 7;
  if (runInNewContext("x+1", { x: 40 }) !== 41 || new Script("6*7").runInNewContext() !== 42) return 8;
  if (runInThisContext("Array") !== Array || new Script("Array").runInThisContext() !== Array) return 9;
  const ext = { factor: 2 };
  const f = compileFunction("return factor * n + value", ["n"], {parsingContext: other, contextExtensions: [ext]});
  if (f(3) !== 29) return 10;
  ext.factor = 4;
  if (f(3) !== 35) return 11;
  try { runInContext("42", {}); return 12; } catch (error) { if (error.code !== "ERR_INVALID_ARG_TYPE") return 13; }
  try { new Script("let =", {filename: "broken.js", lineOffset: 3}); return 14; } catch (error) { if (error.name !== "SyntaxError" || !String(error.stack).includes("broken.js:4")) return 15; }
  try { runInContext("throw new TypeError('child')", sandbox, {filename:"runtime.js",lineOffset:2}); return 16; } catch (error) { if (error.name !== "TypeError" || error instanceof TypeError || error.message !== "child" || !String(error.stack).includes("runtime.js:3")) return 17; }

  // Full ECMAScript + ECMA-402 + V8 console intrinsic table in both context modes;
  // host/Web APIs remain absent.
  const intrinsicSpec = [
    ["WeakMap", "function"],
    ["WeakSet", "function"],
    ["WeakRef", "function"],
    ["FinalizationRegistry", "function"],
    ["Atomics", "object"],
    ["SharedArrayBuffer", "function"],
    ["Intl", "object"],
    ["DisposableStack", "function"],
    ["AsyncDisposableStack", "function"],
    ["JSON", "object"],
    ["Date", "function"],
    ["BigInt", "function"],
    ["ArrayBuffer", "function"],
    ["DataView", "function"],
    ["console", "object"],
    ["escape", "function"],
    ["unescape", "function"],
    ["AggregateError", "function"],
    ["Iterator", "function"],
    ["parseInt", "function"],
    ["encodeURIComponent", "function"],
    ["structuredClone", "undefined"],
    ["URL", "undefined"],
    ["TextEncoder", "undefined"],
    ["TextDecoder", "undefined"],
    ["queueMicrotask", "undefined"],
    ["setTimeout", "undefined"],
    ["process", "undefined"],
    ["Buffer", "undefined"],
    ["require", "undefined"],
  ];
  const checkTableCode = "(" + JSON.stringify(intrinsicSpec) + ").every(([name, kind]) => typeof globalThis[name] === kind)";
  if (!runInNewContext(checkTableCode)) return 18;
  if (!runInContext(checkTableCode, global)) return 19;

  // Functional round trips in both runInNewContext and DONT_CONTEXTIFY.
  const roundTripCode = \`(async () => {
    const wm = new WeakMap();
    const k1 = {};
    wm.set(k1, 7);
    if (!wm.has(k1) || wm.get(k1) !== 7 || !wm.delete(k1) || wm.has(k1)) return 1;

    const ws = new WeakSet();
    const k2 = {};
    ws.add(k2);
    if (!ws.has(k2) || !ws.delete(k2) || ws.has(k2)) return 2;

    const k3 = { v: 9 };
    if (new WeakRef(k3).deref() !== k3) return 3;

    const reg = new FinalizationRegistry(() => {});
    const target = {};
    const token = {};
    reg.register(target, "held", token);
    if (reg.unregister(token) !== true) return 4;

    let syncDisposed = 0;
    const ds = new DisposableStack();
    ds.defer(() => { syncDisposed += 1; });
    ds.dispose();
    if (syncDisposed !== 1) return 5;

    let asyncDisposed = 0;
    const ads = new AsyncDisposableStack();
    ads.defer(() => { asyncDisposed += 2; });
    await ads.disposeAsync();
    if (asyncDisposed !== 2) return 6;

    const sab = new SharedArrayBuffer(4);
    const view = new Int32Array(sab);
    Atomics.store(view, 0, 10);
    Atomics.add(view, 0, 5);
    if (Atomics.load(view, 0) !== 15) return 7;

    if (new Intl.NumberFormat("en-US").format(1234.5) !== "1,234.5") return 8;
    if (Intl.getCanonicalLocales("EN-us")[0] !== "en-US") return 9;

    const consoleDesc = Object.getOwnPropertyDescriptor(globalThis, "console");
    if (!consoleDesc || consoleDesc.writable !== true || consoleDesc.enumerable !== false || consoleDesc.configurable !== true) return 10;
    if (Object.prototype.toString.call(console) !== "[object console]") return 11;
    if (console.log("ok") !== undefined || console.warn("w") !== undefined || console.error("e") !== undefined || console.info("i") !== undefined || console.debug("d") !== undefined || console.assert(false, "a") !== undefined || console.time("t") !== undefined || console.timeEnd("t") !== undefined) return 12;
    if (typeof console.context("c") !== "object") return 13;
    if (console.createTask("t").run(() => 11) !== 11) return 14;

    return 0;
  })()\`;
  if ((await runInNewContext(roundTripCode)) !== 0) return 20;
  if ((await runInContext(roundTripCode, global)) !== 0) return 21;

  // Per-context intrinsic identity distinctness across contexts and outer realm.
  const identityNames = [
    "WeakMap",
    "WeakSet",
    "WeakRef",
    "FinalizationRegistry",
    "Atomics",
    "SharedArrayBuffer",
    "Intl",
    "DisposableStack",
    "AsyncDisposableStack",
    "console",
  ];
  const captureCode = "(() => { const out = {}; for (const n of " + JSON.stringify(identityNames) + ") out[n] = globalThis[n]; return out; })()";
  const aIntrinsics = runInNewContext(captureCode);
  const bIntrinsics = runInNewContext(captureCode);
  const outer = globalThis as Record<string, unknown>;
  for (const name of identityNames) {
    if (aIntrinsics[name] === undefined || bIntrinsics[name] === undefined) return 22;
    if (aIntrinsics[name] === outer[name] || aIntrinsics[name] === bIntrinsics[name]) return 23;
  }

  // Shared agent: global symbol registry and promise microtask queue.
  if (runInNewContext("Symbol.for('vm.shared.key')") !== Symbol.for("vm.shared.key")) return 24;
  if ((await runInNewContext("Promise.resolve(7).then((v) => v * 6)")) !== 42) return 25;

  return 42;
}
`;

test("VM contexts and compilation match Node", () => {
  const child = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(source) + "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /fixture=42/);
});

test("VM contexts and compilation use the native program realm", () => {
  const image = sharedFixtureImage("m2p2-node-vm", [source], () =>
    prepareHostedFixture(
      source,
      "m2p2-node-vm",
      [["node:vm", "node:vm"]],
      [],
      [],
      [],
      {
        allowJit: true,
        trustedExecutableCode: true,
        nodeVm: true,
        optimization: "compact",
        runtimeEntry: "initializeGenerationalRuntime",
        managedBytes: 268435456,
        allocationCapacity: 8388608,
        rootCapacity: 16384,
        stackBytes: 16777216,
      },
    ),
  );
  verifyHostedFixtureImage(image, "m2p2-node-vm");
});
