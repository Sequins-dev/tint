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
import vm, { Script, createContext, createScript, isContext, measureMemory, runInContext, runInNewContext, runInThisContext, compileFunction, constants } from "node:vm";
export async function run(): Promise<number> {
  if (vm.Script !== Script || (await import("node:vm")).createContext !== createContext) return 2;
  const sandbox = { value: 5 };
  if (createContext(sandbox, {name: "sandbox"}) !== sandbox || !isContext(sandbox) || isContext({})) return 3;
  const other = createContext({value: 20});
  const script = new Script("let step = 3; value += step; ({ value, Array, global: globalThis, host: typeof process + typeof Buffer + typeof require })", { filename: "fixture.js" });
  const first = script.runInContext(sandbox);
  const second = script.runInContext(other);
  if (first.value !== 8 || sandbox.value !== 8 || other.value !== 23 || first.Array === Array || first.Array === second.Array || first.global === sandbox) return 4;
  if (runInContext("step", sandbox) !== 3 || first.host !== "undefinedundefinedundefined") return 5;
  sandbox.value = 9;
  if (runInContext("value", sandbox) !== 9 || !runInContext("delete value", sandbox) || "value" in sandbox) return 6;
  const global = createContext(constants.DONT_CONTEXTIFY);
  if (runInContext("globalThis", global) !== global || global.Array === Array) return 7;
  if (runInNewContext("x+1", { x: 40 }) !== 41 || new Script("42").runInNewContext() !== 42) return 8;
  if (runInThisContext("Array") !== Array || new Script("Array").runInThisContext() !== Array) return 9;
  const mainLoaderOpt = { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER };
  const ext = { factor: 2 };
  const f = compileFunction("return n === 0 ? import('node:vm') : factor * n + value", ["n"], {parsingContext: other, contextExtensions: [ext], ...mainLoaderOpt});
  if (f(3) !== 29) return 10;
  ext.factor = 4;
  if (f(3) !== 35) return 11;
  try { runInContext("42", {}); return 12; } catch (error) { if (error.code !== "ERR_INVALID_ARG_TYPE") return 13; }
  try { new Script("let =", {filename: "broken.js", lineOffset: 3}); return 14; } catch (error) { if (error.name !== "SyntaxError" || !String(error.stack).includes("broken.js:4")) return 15; }
  try { runInContext("throw new TypeError('child')", sandbox, {filename:"runtime.js",lineOffset:2}); return 16; } catch (error) { if (error.name !== "TypeError" || error instanceof TypeError || error.message !== "child" || !String(error.stack).includes("runtime.js:3")) return 17; }

  // Full ECMAScript + ECMA-402 + V8 console intrinsic table, functional round
  // trips, and shared-agent symbol/microtask checks in both runInNewContext
  // and DONT_CONTEXTIFY modes; host/Web APIs remain absent.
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
  const roundTripCode = \`(async () => {
    const table = \` + JSON.stringify(intrinsicSpec) + \`;
    if (!table.every(([name, kind]) => typeof globalThis[name] === kind)) return { status: 15 };

    const wm = new WeakMap();
    const k1 = {};
    wm.set(k1, 7);
    if (!wm.has(k1) || wm.get(k1) !== 7 || !wm.delete(k1) || wm.has(k1)) return { status: 1 };

    const ws = new WeakSet();
    const k2 = {};
    ws.add(k2);
    if (!ws.has(k2) || !ws.delete(k2) || ws.has(k2)) return { status: 2 };

    const k3 = { v: 9 };
    if (new WeakRef(k3).deref() !== k3) return { status: 3 };

    const reg = new FinalizationRegistry(() => {});
    const target = {};
    const token = {};
    reg.register(target, "held", token);
    if (reg.unregister(token) !== true) return { status: 4 };

    let syncDisposed = 0;
    const ds = new DisposableStack();
    ds.defer(() => { syncDisposed += 1; });
    ds.dispose();
    if (syncDisposed !== 1) return { status: 5 };

    let asyncDisposed = 0;
    const ads = new AsyncDisposableStack();
    ads.defer(() => { asyncDisposed += 2; });
    await ads.disposeAsync();
    if (asyncDisposed !== 2) return { status: 6 };

    const sab = new SharedArrayBuffer(4);
    const view = new Int32Array(sab);
    Atomics.store(view, 0, 10);
    Atomics.add(view, 0, 5);
    if (Atomics.load(view, 0) !== 15) return { status: 7 };

    if (new Intl.NumberFormat("en-US").format(1234.5) !== "1,234.5") return { status: 8 };
    if (Intl.getCanonicalLocales("EN-us")[0] !== "en-US") return { status: 9 };

    const consoleDesc = Object.getOwnPropertyDescriptor(globalThis, "console");
    if (!consoleDesc || consoleDesc.writable !== true || consoleDesc.enumerable !== false || consoleDesc.configurable !== true) return { status: 10 };
    if (Object.prototype.toString.call(console) !== "[object console]") return { status: 11 };
    if (console.log("ok") !== undefined || console.warn("w") !== undefined || console.error("e") !== undefined || console.info("i") !== undefined || console.debug("d") !== undefined || console.assert(false, "a") !== undefined || console.time("t") !== undefined || console.timeEnd("t") !== undefined) return { status: 12 };
    if (typeof console.context("c") !== "object") return { status: 13 };
    if (console.createTask("t").run(() => 11) !== 11) return { status: 14 };

    const intrinsics = {};
    for (const n of \` + JSON.stringify(identityNames) + \`) intrinsics[n] = globalThis[n];

    return {
      status: 0,
      sharedSymbol: Symbol.for("vm.shared.key"),
      promised: await Promise.resolve(7).then((v) => v * 6),
      intrinsics,
    };
  })()\`;
  const newCtxResult = await runInNewContext(roundTripCode) as { status: number; sharedSymbol?: symbol; promised?: number; intrinsics?: Record<string, unknown> };
  if (newCtxResult.status !== 0) return newCtxResult.status === 15 ? 18 : 20;
  if (newCtxResult.sharedSymbol !== Symbol.for("vm.shared.key")) return 24;
  if (newCtxResult.promised !== 42) return 25;
  const globalCtxResult = await runInContext(roundTripCode, global) as { status: number; sharedSymbol?: symbol; promised?: number; intrinsics?: Record<string, unknown> };
  if (globalCtxResult.status !== 0) return globalCtxResult.status === 15 ? 19 : 21;
  if (globalCtxResult.sharedSymbol !== Symbol.for("vm.shared.key") || globalCtxResult.promised !== 42) return 25;

  // Per-context intrinsic identity distinctness across contexts and outer realm.
  const aIntrinsics = newCtxResult.intrinsics ?? {};
  const bIntrinsics = globalCtxResult.intrinsics ?? {};
  const outer = globalThis as Record<string, unknown>;
  for (const name of identityNames) {
    if (aIntrinsics[name] === undefined || bIntrinsics[name] === undefined) return 22;
    if (aIntrinsics[name] === outer[name] || aIntrinsics[name] === bIntrinsics[name]) return 23;
  }

  // Exports, frozen constants, typeof Script, Script() without new, createScript.
  if (Object.keys(vm).sort().join(",") !== "Script,compileFunction,constants,createContext,createScript,isContext,measureMemory,runInContext,runInNewContext,runInThisContext") return 26;
  if (vm.createScript !== createScript || vm.measureMemory !== measureMemory) return 27;
  if (Object.keys(constants).sort().join(",") !== "DONT_CONTEXTIFY,USE_MAIN_CONTEXT_DEFAULT_LOADER" || !Object.isFrozen(constants)) return 28;
  if (typeof constants.USE_MAIN_CONTEXT_DEFAULT_LOADER !== "symbol" || constants.USE_MAIN_CONTEXT_DEFAULT_LOADER === constants.DONT_CONTEXTIFY) return 29;
  if (typeof Script !== "function" || typeof Function.prototype.toString.call(Script) !== "string") return 30;
  try {
    (Script as unknown as (code: string) => unknown)("1");
    return 31;
  } catch (error) {
    const err = error as Error & { code?: string };
    if (!(err instanceof TypeError) || err.code !== undefined || err.message !== "Class constructor Script cannot be invoked without 'new'") return 32;
  }
  if (typeof createScript !== "function" || createScript === Script) return 33;
  const created = createScript("x+1");
  if (!(created instanceof Script) || created.runInNewContext({ x: 41 }) !== 42) return 34;
  if (!(new (createScript as unknown as new (code: string) => Script)("1") instanceof Script)) return 35;

  // Dynamic import() policies across runInThisContext, runInNewContext, runInContext, Script, compileFunction.
  const expectRejectCode = async (thunk: () => unknown, code: string): Promise<boolean> => {
    try {
      await thunk();
      return false;
    } catch (error) {
      const err = error as Error & { code?: string };
      return err instanceof TypeError && err.code === code;
    }
  };
  if (!(await expectRejectCode(() => runInThisContext("import('node:vm')"), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING"))) return 36;
  if (!(await expectRejectCode(() => runInNewContext("import('node:vm')"), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING"))) return 37;
  if (!(await expectRejectCode(() => runInContext("import('node:vm')", sandbox), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING"))) return 38;
  if (!(await expectRejectCode(() => new Script("import('node:vm')").runInThisContext(), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING"))) return 39;
  if (!(await expectRejectCode(() => new Script("import('node:vm')").runInNewContext(), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING"))) return 40;
  if (!(await expectRejectCode(() => compileFunction("return import('node:vm')")(), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING"))) return 41;

  const expectVmImport = async (promise: unknown): Promise<boolean> =>
    typeof ((await promise) as { Script?: unknown }).Script === "function";
  if (!(await expectVmImport(runInThisContext("import('node:vm')", mainLoaderOpt)))) return 43;
  if (!(await expectVmImport(runInNewContext("import('node:vm')", {}, mainLoaderOpt)))) return 44;
  if (!(await expectVmImport(runInContext("import('node:vm')", sandbox, mainLoaderOpt)))) return 45;
  if (!(await expectVmImport(new Script("import('node:vm')", mainLoaderOpt).runInNewContext()))) return 46;
  if (!(await expectVmImport(compileFunction("return import('node:vm')", [], mainLoaderOpt)()))) return 47;
  if (!(await expectVmImport(f(0)))) return 48;
  if (!(await expectVmImport(runInNewContext("eval(\\"import('node:vm')\\")", {}, mainLoaderOpt)))) return 49;
  const ctxWithLoader = createContext({}, mainLoaderOpt);
  const ctxEval = runInContext("eval", ctxWithLoader) as (code: string) => Promise<unknown>;
  if (!(await expectVmImport(ctxEval("import('node:vm')")))) return 50;

  const cbOpt = { importModuleDynamically: () => { throw new Error("unreachable"); } };
  if (!(await expectRejectCode(() => runInThisContext("import('node:vm')", cbOpt), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG"))) return 51;
  if (!(await expectRejectCode(() => runInNewContext("import('node:vm')", {}, cbOpt), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG"))) return 52;
  if (!(await expectRejectCode(() => compileFunction("return import('node:vm')", [], cbOpt)(), "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG"))) return 53;

  for (const bad of [
    () => new Script("1", { importModuleDynamically: 123 as unknown as never }),
    () => runInThisContext("1", { importModuleDynamically: "bad" as unknown as never }),
    () => createContext({}, { importModuleDynamically: 123 as unknown as never }),
    () => compileFunction("return 1", [], { importModuleDynamically: {} as unknown as never }),
  ]) {
    try {
      bad();
      return 54;
    } catch (error) {
      if ((error as { code?: string }).code !== "ERR_INVALID_ARG_TYPE") return 55;
    }
  }

  // createCachedData, cachedData, produceCachedData, sourceMapURL.
  const plainScript = new Script("1 + 1") as Script & { cachedData?: unknown; cachedDataProduced?: unknown; cachedDataRejected?: unknown; sourceMapURL?: unknown };
  if (typeof plainScript.createCachedData !== "function") return 56;
  const cachedBuf = plainScript.createCachedData();
  if (typeof cachedBuf !== "object" || !(cachedBuf instanceof Uint8Array)) return 57;
  if (plainScript.cachedData !== undefined || plainScript.cachedDataProduced !== undefined || plainScript.cachedDataRejected !== undefined || plainScript.sourceMapURL !== undefined) return 58;
  const producedScript = new Script("1 + 1", { produceCachedData: true }) as Script & { cachedData?: unknown; cachedDataProduced?: unknown };
  if (typeof producedScript.cachedData !== "object" || !(producedScript.cachedData instanceof Uint8Array) || producedScript.cachedDataProduced !== true) return 59;
  const rejectedScript = new Script("2 + 2", { cachedData: new Uint8Array(64).fill(0xff) }) as Script & { cachedDataRejected?: unknown };
  if (rejectedScript.cachedDataRejected !== true) return 60;
  const mappedScript = new Script("1 + 1\\n//# sourceMappingURL=app.js.map") as Script & { sourceMapURL?: unknown };
  if (mappedScript.sourceMapURL !== "app.js.map") return 61;
  try {
    new Script("1", { cachedData: "bad" as unknown as Uint8Array });
    return 62;
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_INVALID_ARG_TYPE") return 63;
  }
  try {
    new Script("1", { produceCachedData: "yes" as unknown as boolean });
    return 64;
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_INVALID_ARG_TYPE") return 65;
  }
  try {
    Script.prototype.createCachedData.call({});
    return 66;
  } catch (error) {
    if (!(error instanceof TypeError)) return 67;
  }

  // measureMemory summary, detailed, and argument validation.
  const summaryMem = await measureMemory({ execution: "eager" });
  if (typeof summaryMem.total.jsMemoryEstimate !== "number" || !Array.isArray(summaryMem.total.jsMemoryRange) || summaryMem.total.jsMemoryRange.length !== 2) return 68;
  const detailedMem = await measureMemory({ mode: "detailed", execution: "eager" }) as { total: { jsMemoryEstimate: number }; current: { jsMemoryEstimate: number }; other: unknown[] };
  if (typeof detailedMem.total.jsMemoryEstimate !== "number" || typeof detailedMem.current.jsMemoryEstimate !== "number" || !Array.isArray(detailedMem.other)) return 69;
  try {
    measureMemory(123 as unknown as never);
    return 70;
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_INVALID_ARG_TYPE") return 71;
  }
  for (const badMem of [{ mode: "bad" }, { execution: "bad" }]) {
    try {
      measureMemory(badMem as unknown as never);
      return 72;
    } catch (error) {
      if ((error as { code?: string }).code !== "ERR_INVALID_ARG_VALUE") return 73;
    }
  }

  // Error locations, displayErrors decoration, stack frames, offsets, and single-pass decoration.
  try {
    new Script("\\n\\nthrow new Error('boom')", { filename: "my.js", lineOffset: 10 }).runInThisContext();
    return 74;
  } catch (error) {
    const lines = String((error as Error).stack).split("\\n");
    if (lines[0] !== "my.js:13" || lines[1] !== "throw new Error('boom')" || lines[2] !== "^" || lines[3] !== "" || lines[4] !== "Error: boom") return 75;
    if (!String((error as Error).stack).includes("my.js:13:7") || String((error as Error).stack).includes("my.js:11")) return 76;
  }
  try {
    new Script("\\n\\nthrow new Error('boom')", { filename: "col2.js", columnOffset: 5 }).runInThisContext();
    return 77;
  } catch (error) {
    const stack = String((error as Error).stack);
    if (!stack.startsWith("col2.js:3\\nthrow new Error('boom')\\n^\\n\\nError: boom\\n") || !stack.includes("col2.js:3:7")) return 78;
  }
  try {
    new Script("throw new Error('col')", { filename: "col1.js", columnOffset: 5 }).runInThisContext();
    return 79;
  } catch (error) {
    const stack = String((error as Error).stack);
    if (!stack.startsWith("col1.js:1\\nthrow new Error('col')\\n^\\n\\nError: col\\n") || !stack.includes("col1.js:1:12")) return 80;
  }
  try {
    runInNewContext("throw new Error('col')", {}, { filename: "q.js", displayErrors: false });
    return 81;
  } catch (error) {
    const stack = String((error as Error).stack);
    const lines = stack.split("\\n");
    if (lines[0] !== "Error: col" || stack.startsWith("q.js:") || !stack.includes("q.js:1:7")) return 82;
  }
  try {
    runInNewContext("function inner() { throw new Error('deep'); }\\ninner();", {}, { filename: "frames.js" });
    return 83;
  } catch (error) {
    const stack = String((error as Error).stack);
    const lines = stack.split("\\n");
    if (lines[0] !== "frames.js:1" || lines[1] !== "function inner() { throw new Error('deep'); }" || lines[2]?.trim() !== "^" || lines[3] !== "" || lines[4] !== "Error: deep") return 84;
    if (!/at inner \\(frames\\.js:1:\\d+\\)/.test(stack) || !/at frames\\.js:2:1/.test(stack)) return 85;
  }
  try {
    new Script("let a = 1;\\nlet b = ;", { filename: "bad.js" });
    return 86;
  } catch (error) {
    const err = error as Error;
    const lines = String(err.stack).split("\\n");
    if (err.name !== "SyntaxError" || !(err instanceof SyntaxError) || lines[0] !== "bad.js:2" || lines[1] !== "let b = ;" || lines[2] !== "        ^" || lines[3] !== "" || !lines[4]?.startsWith("SyntaxError:")) return 87;
  }
  try {
    compileFunction("\\n\\nreturn )", [], { filename: "cf.js" });
    return 88;
  } catch (error) {
    const err = error as Error;
    const lines = String(err.stack).split("\\n");
    if (err.name !== "SyntaxError" || !(err instanceof SyntaxError) || lines[0] !== "cf.js:3" || lines[1] !== "return )" || lines[2] !== "       ^" || lines[3] !== "" || !lines[4]?.startsWith("SyntaxError:")) return 89;
  }
  try {
    const cf = compileFunction("function inner() {\\n  throw new Error('cf');\\n}\\ninner();", [], { filename: "cfs.js" }) as () => void;
    cf();
    return 90;
  } catch (error) {
    const stack = String((error as Error).stack);
    const lines = stack.split("\\n");
    if (lines[0] !== "Error: cf" || !/at inner \\(cfs\\.js:2:\\d+\\)/.test(stack) || !/at cfs\\.js:4:1/.test(stack)) return 91;
  }
  try {
    runInNewContext("\\nthrow new Error('s')", {}, "strname.js");
    return 92;
  } catch (error) {
    const stack = String((error as Error).stack);
    const lines = stack.split("\\n");
    if (lines[0] !== "strname.js:2" || lines[1] !== "throw new Error('s')" || lines[2] !== "^" || !stack.includes("strname.js:2:7")) return 93;
  }
  try {
    const repCtx = createContext({ e: new Error("rep") });
    try {
      runInContext("throw e;", repCtx, { filename: "rep.js" });
    } catch {
      runInContext("throw e;", repCtx, { filename: "rep.js" });
    }
    return 94;
  } catch (error) {
    const stack = String((error as Error).stack);
    const lines = stack.split("\\n");
    if (lines[0] !== "rep.js:1" || lines[1] !== "throw e;" || lines[2] !== "^" || stack.split("rep.js").length - 1 !== 1) return 95;
  }
  try {
    const laterFn = runInContext("function boom() {\\n  throw new Error('later');\\n}\\nboom;", sandbox, { filename: "later.js" }) as () => void;
    laterFn();
    return 96;
  } catch (error) {
    const stack = String((error as Error).stack);
    const lines = stack.split("\\n");
    if (lines[0] !== "Error: later" || stack.startsWith("later.js:") || !/at boom \\(later\\.js:2:\\d+\\)/.test(stack)) return 97;
  }

  // Option validation: timeout, breakOnSigint, microtaskMode, codeGeneration, contextCodeGeneration, name.
  const expectErrCode = (thunk: () => unknown, code: string, ctor?: new (...a: unknown[]) => Error): boolean => {
    try {
      thunk();
      return false;
    } catch (error) {
      const err = error as Error & { code?: string };
      if (err.code !== code) return false;
      if (ctor !== undefined && !(err instanceof ctor)) return false;
      return true;
    }
  };
  if (!expectErrCode(() => runInThisContext("1", { timeout: "x" as unknown as number }), "ERR_INVALID_ARG_TYPE", TypeError)) return 98;
  if (!expectErrCode(() => runInThisContext("1", { timeout: 0 }), "ERR_OUT_OF_RANGE", RangeError)) return 99;
  if (!expectErrCode(() => runInThisContext("1", { timeout: -1 }), "ERR_OUT_OF_RANGE", RangeError)) return 100;
  if (!expectErrCode(() => runInThisContext("1", { timeout: 1.5 }), "ERR_OUT_OF_RANGE", RangeError)) return 101;
  if (!expectErrCode(() => runInThisContext("1", { timeout: 4294967296 }), "ERR_OUT_OF_RANGE", RangeError)) return 102;
  if (!expectErrCode(() => runInThisContext("1", { breakOnSigint: "x" as unknown as boolean }), "ERR_INVALID_ARG_TYPE", TypeError)) return 103;
  if (!expectErrCode(() => createContext({}, { microtaskMode: "bogus" as unknown as "afterEvaluate" }), "ERR_INVALID_ARG_VALUE", TypeError)) return 104;
  if (!expectErrCode(() => runInNewContext("1", {}, { microtaskMode: "bogus" as unknown as "afterEvaluate" }), "ERR_INVALID_ARG_VALUE", TypeError)) return 105;
  if (!expectErrCode(() => createContext({}, { codeGeneration: "no" as unknown as { strings: boolean } }), "ERR_INVALID_ARG_TYPE", TypeError)) return 106;
  if (!expectErrCode(() => createContext({}, { codeGeneration: { strings: "no" as unknown as boolean } }), "ERR_INVALID_ARG_TYPE", TypeError)) return 107;
  if (!expectErrCode(() => createContext({}, { codeGeneration: { wasm: "no" as unknown as boolean } }), "ERR_INVALID_ARG_TYPE", TypeError)) return 108;
  if (!expectErrCode(() => runInNewContext("1", {}, { contextCodeGeneration: { strings: "no" as unknown as boolean } }), "ERR_INVALID_ARG_TYPE", TypeError)) return 109;
  if (!expectErrCode(() => createContext({}, { name: 1 as unknown as string }), "ERR_INVALID_ARG_TYPE", TypeError)) return 110;

  // codeGeneration / contextCodeGeneration: { strings: false }
  const noEvalCtx = createContext({ outerEvalError: EvalError }, { codeGeneration: { strings: false } });
  const noEvalStatus = runInContext(
    "(() => {" +
      "const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;" +
      "const GeneratorFunction = Object.getPrototypeOf(function*(){}).constructor;" +
      "const AsyncGeneratorFunction = Object.getPrototypeOf(async function*(){}).constructor;" +
      "const checks = [() => eval('1+1'), () => (0, eval)('1+1'), () => eval(123), () => new Function('return 1'), () => Function.prototype.constructor('return 1'), () => new AsyncFunction('return 1'), () => new GeneratorFunction('yield 1'), () => new AsyncGeneratorFunction('yield 1')];" +
      "for (let i = 0; i < checks.length; i++) {" +
      "  try { checks[i](); return 111; } catch (err) {" +
      "    if (!(err instanceof EvalError) || err instanceof outerEvalError || err.message !== 'Code generation from strings disallowed for this context') return 112;" +
      "  }" +
      "}" +
      "return 0;" +
      "})()",
    noEvalCtx,
  );
  if (noEvalStatus !== 0) return noEvalStatus;
  const ctxGenStatus = runInNewContext(
    "(() => {" +
      "for (const fn of [() => eval('2+2'), () => new Function('return 2')]) {" +
      "  try { fn(); return 113; } catch (err) {" +
      "    if (err.name !== 'EvalError' || err.message !== 'Code generation from strings disallowed for this context') return 114;" +
      "  }" +
      "}" +
      "return 0;" +
      "})()",
    {},
    { contextCodeGeneration: { strings: false } },
  );
  if (ctxGenStatus !== 0) return ctxGenStatus as number;

  // microtaskMode: 'afterEvaluate' drains private microtask queue synchronously after evaluation
  const mtLog: number[] = [];
  const mtCtx = createContext({ log: mtLog }, { microtaskMode: "afterEvaluate" });
  runInContext("Promise.resolve().then(() => log.push(1)); log.push(0);", mtCtx);
  if (mtLog.join(",") !== "0,1") return 115;

  // timeout enforcement: busy loop, infinite loop (non-catchable, skips finally), Script#runInContext, afterEvaluate microtask loop, and nested deadlines
  const expectTimeout = (thunk: () => unknown, ms: number): boolean => {
    try {
      thunk();
      return false;
    } catch (error) {
      const err = error as Error & { code?: string };
      return err.name === "Error" && err.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" && err.message === "Script execution timed out after " + String(ms) + "ms";
    }
  };
  const finallyBox = { ran: false };
  const timeoutCtx = createContext({ D: Date, box: finallyBox });
  if (!expectTimeout(() => runInContext("const s = D.now(); while (D.now() - s < 5000) {} 'done'", timeoutCtx, { timeout: 50 }), 50)) return 116;
  if (!expectTimeout(() => runInContext("try { while (true) {} } catch { box.ran = true; } finally { box.ran = true; }", timeoutCtx, { timeout: 50 }), 50)) return 117;
  if (finallyBox.ran !== false) return 118;
  const loopScript = new Script("while (true) {}");
  if (!expectTimeout(() => loopScript.runInContext(timeoutCtx, { timeout: 50 }), 50)) return 119;
  if (!expectTimeout(() => runInContext("function loop() { Promise.resolve().then(loop); } loop();", mtCtx, { timeout: 50 }), 50)) return 120;

  // Nested timeouts: inner shorter than outer (inner throws catchable error to outer), and outer shorter than inner (outer unwinds both)
  const nestedCtx = createContext({ loopScript, targetCtx: timeoutCtx, innerMs: 50, innerErr: "", caughtOuter: "" });
  const nestedScript = new Script("try { loopScript.runInContext(targetCtx, { timeout: innerMs }); } catch (e) { innerErr = e.code + ':' + e.message; caughtOuter = e.code; }");
  nestedScript.runInContext(nestedCtx, { timeout: 2000 });
  if (nestedCtx.innerErr !== "ERR_SCRIPT_EXECUTION_TIMEOUT:Script execution timed out after 50ms") return 121;
  nestedCtx.innerMs = 5000;
  nestedCtx.caughtOuter = "";
  if (!expectTimeout(() => nestedScript.runInContext(nestedCtx, { timeout: 50 }), 50)) return 122;
  if (nestedCtx.caughtOuter !== "") return 123;

  // Dynamic Function constructors in main realm and vm context (batched to minimize JIT invocations).
  const mainAdd = new Function("a", "b", "return a + b") as (a: number, b: number) => number;
  if (mainAdd(2, 3) !== 5 || !(mainAdd instanceof Function)) return 124;
  const MainAsyncFn = Object.getPrototypeOf(async function () {}).constructor as new (...a: string[]) => (a: number, b: number) => Promise<number>;
  if ((await new MainAsyncFn("a", "b", "return await Promise.resolve(a + b)")(20, 22)) !== 42) return 125;

  const fnCtx = createContext({ base: 10, outerFunction: Function });
  const fnStatus = await runInContext(
    "(async () => {" +
      "const add = new Function('a', 'b', 'return a + b');" +
      "if (add(2, 3) !== 5 || !(add instanceof Function) || add instanceof outerFunction) return 126;" +
      "if (new Function('return base')() !== 10 || new Function('return this')() !== globalThis) return 127;" +
      "const viaProto = Function.prototype.constructor('x', 'return x * 2');" +
      "if (viaProto(21) !== 42 || !(viaProto instanceof Function) || viaProto instanceof outerFunction) return 128;" +
      "const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;" +
      "const af = new AsyncFunction('a', 'b', 'return await Promise.resolve(a + b)');" +
      "if (!(af instanceof AsyncFunction) || !(af instanceof Function) || af instanceof outerFunction) return 129;" +
      "if ((await af(20, 22)) !== 42) return 130;" +
      "const GeneratorFunction = Object.getPrototypeOf(function* () {}).constructor;" +
      "const gf = new GeneratorFunction('a', 'yield a; yield a + 1; return a + 2;');" +
      "if (!(gf instanceof GeneratorFunction) || !(gf instanceof Function) || gf instanceof outerFunction) return 131;" +
      "const it = gf(10);" +
      "const g1 = it.next(), g2 = it.next(), g3 = it.next();" +
      "if (g1.value !== 10 || g1.done || g2.value !== 11 || g2.done || g3.value !== 12 || !g3.done) return 132;" +
      "const AsyncGeneratorFunction = Object.getPrototypeOf(async function* () {}).constructor;" +
      "const agf = new AsyncGeneratorFunction('a', 'yield await Promise.resolve(a); yield a + 1;');" +
      "if (!(agf instanceof AsyncGeneratorFunction) || !(agf instanceof Function) || agf instanceof outerFunction) return 133;" +
      "const ait = agf(10);" +
      "const a1 = await ait.next(), a2 = await ait.next(), a3 = await ait.next();" +
      "if (a1.value !== 10 || a1.done || a2.value !== 11 || a2.done || !a3.done) return 134;" +
      "return 0;" +
      "})()",
    fnCtx,
  );
  if (fnStatus !== 0) return fnStatus as number;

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
        nodeEventLoop: false,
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
  verifyHostedFixtureImage(image, "m2p2-node-vm", false, 300_000);
});
