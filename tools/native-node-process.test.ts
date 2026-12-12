// Native `node:process` (`argv` and `exitCode` via explicit ESM import only —
// no global `process` object) and pure top-level ESM / dynamic `import()`
// execution semantics.
//
// Tests typed and general/untyped pure top-level ESM execution (including
// top-level `await` and `await import(...)`), 0 args, multiple args,
// empty-string args, UTF-8 multi-byte and emoji args, `process.exitCode`
// (default 0, explicit 42, overwrite, reset to undefined, uncaught error /
// rejected promise / unsettled promise exiting 1),
// `typeof globalThis.process === "undefined"`, lazy evaluation of unselected
// dynamic import subgraphs (both side-effect and typed-helper static deps),
// exact ESM post-order / diamond deduplication / TLA reconciliation / cached
// namespace identity on re-import, Linux x86-64 ELF compilation, and Node
// reference semantics.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { parseFixtureModule } from "./native-suite-runner.ts";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";

const nodeProcessModule = "packages/native-runtime/src/node/process.ts";
const nodeProcessStdioModule =
  "packages/native-runtime/src/node/process-stdio.ts";
const nodeChildProcessModule =
  "packages/native-runtime/src/node/child-process.ts";

function runBinaryCases(
  binary: string,
  cases: readonly {
    readonly args: readonly string[];
    readonly expectedStatus: number;
    readonly expectedStdout?: string | RegExp;
    readonly expectedStderr?: string | RegExp;
    readonly absentStdout?: string | RegExp;
  }[],
): void {
  const target = nativeFixtureTarget();
  try {
    const artifact = nativeArtifact(
      target.name,
      binary,
      binary + ".manifest.json",
    );
    const results = runNativeBatch(
      cases.map(({ args }) => ({ artifact, args: [...args] })),
    );
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      const expected = cases[i];
      if (result?.kind === "execution-unavailable")
        throw Error("execution unavailable: " + result.reason);
      assert.ok(
        result?.kind === "exited" &&
          expected !== undefined &&
          result.status === expected.expectedStatus,
        `case ${i} (${JSON.stringify(expected)}): ${JSON.stringify(result)}`,
      );
      if (expected.expectedStdout !== undefined) {
        if (typeof expected.expectedStdout === "string")
          assert.equal(result.stdout, expected.expectedStdout, `case ${i}`);
        else assert.match(result.stdout, expected.expectedStdout, `case ${i}`);
      }
      if (expected.expectedStderr !== undefined) {
        if (typeof expected.expectedStderr === "string")
          assert.equal(result.stderr, expected.expectedStderr, `case ${i}`);
        else assert.match(result.stderr, expected.expectedStderr, `case ${i}`);
      }
      if (expected.absentStdout !== undefined) {
        if (typeof expected.absentStdout === "string")
          assert.ok(
            !result.stdout.includes(expected.absentStdout),
            `case ${i}: unexpected stdout ${JSON.stringify(result.stdout)}`,
          );
        else
          assert.doesNotMatch(
            result.stdout,
            expected.absentStdout,
            `case ${i}`,
          );
      }
    }
  } finally {
    if (process.env.TINT_KEEP_NATIVE !== "1")
      rmSync(dirname(binary), { recursive: true, force: true });
  }
}

test("node:process argv and exitCode work on the typed top-level ESM path", () => {
  const binary = prepareHostedFixture(
    `import process, { argv } from "node:process";
function dispatch(): void {
  if (process.argv !== argv) { process.exitCode = 1; return; }
  if (process.exitCode !== undefined) { process.exitCode = 2; return; }
  if (argv.length < 1) { process.exitCode = 3; return; }
  const program = argv[0] ?? "";
  if (program.length === 0) { process.exitCode = 4; return; }
  // 0 user args: only argv[0] (the executable path), leaving exitCode undefined -> exit 0.
  if (argv.length === 1) return;
  const mode = argv[1];
  if (mode === "explicit") {
    process.exitCode = 42;
    if (process.exitCode !== 42) process.exitCode = 5;
    return;
  }
  if (mode === "overwrite") {
    process.exitCode = 17;
    if (process.exitCode !== 17) { process.exitCode = 6; return; }
    process.exitCode = 42;
    return;
  }
  if (mode === "reset") {
    process.exitCode = 42;
    process.exitCode = undefined;
    if (process.exitCode !== undefined) process.exitCode = 7;
    return;
  }
  if (mode === "multi") {
    process.exitCode =
      argv.length === 5 &&
      argv[2] === "alpha" &&
      argv[3] === "beta" &&
      argv[4] === "gamma"
        ? 42
        : 10;
    return;
  }
  if (mode === "empty") {
    process.exitCode =
      argv.length === 5 && argv[2] === "" && argv[3] === "mid" && argv[4] === ""
        ? 42
        : 20;
    return;
  }
  if (mode === "utf8") {
    process.exitCode =
      argv.length === 5 &&
      argv[2] === "héllo" &&
      argv[3] === "日本語" &&
      argv[4] === "🌍"
        ? 42
        : 30;
    return;
  }
  process.exitCode = 99;
}
dispatch();
`,
    "node-process-typed",
    [["node:process", nodeProcessModule]],
    [],
    [],
    [],
    {
      requireTyped: true,
      managedBytes: 4194304,
      allocationCapacity: 65536,
    },
  );
  if (process.env.TINT_BUILD_ONLY === "1") return;
  runBinaryCases(binary, [
    { args: [], expectedStatus: 0 },
    { args: ["explicit"], expectedStatus: 42 },
    { args: ["overwrite"], expectedStatus: 42 },
    { args: ["reset"], expectedStatus: 0 },
    { args: ["multi", "alpha", "beta", "gamma"], expectedStatus: 42 },
    { args: ["empty", "", "mid", ""], expectedStatus: 42 },
    { args: ["utf8", "héllo", "日本語", "🌍"], expectedStatus: 42 },
  ]);
});

const esmTraceExpectation =
  "diamond,tla:before,sync,side-effect,tla:after,entry";

const esmGraphSources = {
  log: `export const trace = [];
`,
  diamond: `import { trace } from "./esm-log.mjs";
export let evalCount = 0;
evalCount += 1;
trace.push("diamond");
export const diamondValue = 10;
`,
  tla: `import { trace } from "./esm-log.mjs";
import { diamondValue } from "./esm-diamond.mjs";
trace.push("tla:before");
const resolved = await Promise.resolve(20);
trace.push("tla:after");
export const tlaValue = resolved + diamondValue - diamondValue;
`,
  sync: `import { trace } from "./esm-log.mjs";
import { diamondValue } from "./esm-diamond.mjs";
trace.push("sync");
export const syncValue = diamondValue + 2;
`,
  sideEffect: `import { trace } from "./esm-log.mjs";
trace.push("side-effect");
`,
  entry: `import { trace } from "./esm-log.mjs";
import { evalCount, diamondValue } from "./esm-diamond.mjs";
import { tlaValue } from "./esm-tla.mjs";
import { syncValue } from "./esm-sync.mjs";
import "./esm-side-effect.mjs";
trace.push("entry");
export const summary = diamondValue + tlaValue + syncValue;
export const diamondEvaluations = evalCount;
export const traceSnapshot = trace.join(",");
`,
};

test("node:process argv, exitCode and spec-compliant dynamic await import() work on the general path without globalThis.process", () => {
  const leafA = parseFixtureModule(
    "fixture:case-a",
    `import process, { argv } from "node:process";
if (typeof globalThis.process !== "undefined") {
  process.exitCode = 1;
} else if (!Array.isArray(argv) || argv[1] !== "case-a" || argv[2] !== "héllo") {
  process.exitCode = 2;
} else {
  process.exitCode = 42;
}
`,
    [["node:process", nodeProcessModule]],
  );
  const leafB = parseFixtureModule(
    "fixture:case-b",
    `import process from "node:process";
if (typeof globalThis.process !== "undefined") {
  process.exitCode = 1;
} else if (process.argv[1] !== "case-b" || process.argv[2] !== "" || process.argv[3] !== "🌍") {
  process.exitCode = 2;
} else {
  process.exitCode = await Promise.resolve(42);
}
`,
    [["node:process", nodeProcessModule]],
  );
  // Unselected dynamic import branch whose static dependencies (both a
  // side-effect-only import and a typed helper with top-level side effects)
  // throw unconditionally. Neither may execute at program startup.
  const boomSideEffect = parseFixtureModule(
    "fixture:boom-side-effect",
    `throw new Error("unselected side-effect dependency ran eagerly");
`,
  );
  const boomTypedHelper = parseFixtureModule(
    "fixture:boom-typed-helper",
    `throw new Error("unselected typed helper dependency ran eagerly");
export function boomValue(): number { return 1; }
`,
  );
  const unselectedBoom = parseFixtureModule(
    "fixture:unselected-boom",
    `import "./boom-side-effect.ts";
import { boomValue } from "./boom-typed-helper.ts";
export const unreachable = boomValue();
`,
    [
      ["./boom-side-effect.ts", "fixture:boom-side-effect"],
      ["./boom-typed-helper.ts", "fixture:boom-typed-helper"],
    ],
  );
  // Selected dynamic import subgraph exercising post-order evaluation, shared
  // diamond deduplication, TLA settlement before importer execution, and
  // cached namespace identity on re-import.
  const esmLog = parseFixtureModule("fixture:esm-log", esmGraphSources.log);
  const esmDiamond = parseFixtureModule(
    "fixture:esm-diamond",
    esmGraphSources.diamond,
    [["./esm-log.mjs", "fixture:esm-log"]],
  );
  const esmTla = parseFixtureModule("fixture:esm-tla", esmGraphSources.tla, [
    ["./esm-log.mjs", "fixture:esm-log"],
    ["./esm-diamond.mjs", "fixture:esm-diamond"],
  ]);
  const esmSync = parseFixtureModule("fixture:esm-sync", esmGraphSources.sync, [
    ["./esm-log.mjs", "fixture:esm-log"],
    ["./esm-diamond.mjs", "fixture:esm-diamond"],
  ]);
  const esmSideEffect = parseFixtureModule(
    "fixture:esm-side-effect",
    esmGraphSources.sideEffect,
    [["./esm-log.mjs", "fixture:esm-log"]],
  );
  const esmEntry = parseFixtureModule(
    "fixture:esm-entry",
    esmGraphSources.entry,
    [
      ["./esm-log.mjs", "fixture:esm-log"],
      ["./esm-diamond.mjs", "fixture:esm-diamond"],
      ["./esm-tla.mjs", "fixture:esm-tla"],
      ["./esm-sync.mjs", "fixture:esm-sync"],
      ["./esm-side-effect.mjs", "fixture:esm-side-effect"],
    ],
  );

  const entrySource = `import process, { argv } from "node:process";
import * as proc from "node:process";
if (typeof globalThis.process !== "undefined") {
  process.exitCode = 1;
} else if (!Array.isArray(argv) || !(argv instanceof Array)) {
  process.exitCode = 2;
} else if (process.argv !== argv || proc.argv !== argv || proc.default !== process) {
  process.exitCode = 3;
} else if (process.exitCode !== undefined) {
  process.exitCode = 4;
} else if (argv.length < 1 || typeof argv[0] !== "string" || argv[0].length === 0) {
  process.exitCode = 5;
} else if (argv.length > 1) {
  switch (argv[1]) {
    case "explicit":
      process.exitCode = 42;
      if (process.exitCode !== 42) process.exitCode = 6;
      break;
    case "overwrite":
      process.exitCode = 17;
      if (process.exitCode !== 17) {
        process.exitCode = 7;
      } else {
        process.exitCode = 42;
      }
      break;
    case "reset":
      process.exitCode = 42;
      process.exitCode = undefined;
      if (process.exitCode !== undefined) process.exitCode = 8;
      break;
    case "multi":
      process.exitCode =
        argv.length === 4 && argv[2] === "one" && argv[3] === "two" ? 42 : 10;
      break;
    case "case-a":
      await import("./case-a.ts");
      break;
    case "case-b":
      await import("./case-b.ts");
      break;
    case "unselected":
      await import("./unselected-boom.ts");
      break;
    case "esm-graph": {
      const first = await import("./esm-entry.mjs");
      const second = await import("./esm-entry.mjs");
      const syncFirst = await import("./esm-sync.mjs");
      const syncSecond = await import("./esm-sync.mjs");
      const logMod = await import("./esm-log.mjs");
      if (first !== second || syncFirst !== syncSecond) {
        process.exitCode = 11;
      } else if (first.diamondEvaluations !== 1 || first.summary !== 42) {
        process.exitCode = 12;
      } else if (
        first.traceSnapshot !== ${JSON.stringify(esmTraceExpectation)} ||
        logMod.trace.join(",") !== ${JSON.stringify(esmTraceExpectation)}
      ) {
        process.exitCode = 13;
      } else {
        process.exitCode = 42;
      }
      break;
    }
    case "throw":
      process.exitCode = 42;
      throw new Error("uncaught top-level error");
    case "reject":
      process.exitCode = 42;
      await Promise.reject(new Error("rejected top-level await"));
      break;
    case "unsettled":
      process.exitCode = 42;
      await new Promise(() => {});
      break;
    default:
      process.exitCode = 99;
      break;
  }
}
`;
  const binary = sharedFixtureImage(
    "node-process-general",
    [entrySource, esmGraphSources, esmTraceExpectation],
    () => {
      let generalModules: readonly string[] | undefined;
      const built = prepareHostedFixture(
        entrySource,
        "node-process-general",
        [
          ["node:process", nodeProcessModule],
          ["./case-a.ts", "fixture:case-a"],
          ["./case-b.ts", "fixture:case-b"],
          ["./unselected-boom.ts", "fixture:unselected-boom"],
          ["./esm-entry.mjs", "fixture:esm-entry"],
          ["./esm-sync.mjs", "fixture:esm-sync"],
          ["./esm-log.mjs", "fixture:esm-log"],
        ],
        [
          leafA,
          leafB,
          boomSideEffect,
          boomTypedHelper,
          unselectedBoom,
          esmLog,
          esmDiamond,
          esmTla,
          esmSync,
          esmSideEffect,
          esmEntry,
        ],
        [],
        [],
        {
          managedBytes: 67108864,
          allocationCapacity: 1048576,
          onGeneralFallback(modules) {
            generalModules = modules;
          },
        },
      );
      assert.ok(generalModules !== undefined, "expected general fallback");
      assert.ok(
        !generalModules.includes(
          "packages/native-runtime/src/node/process-host.ts",
        ),
        "process-host must remain on the typed side of the boundary",
      );
      assert.ok(
        generalModules.includes("fixture:boom-side-effect") &&
          generalModules.includes("fixture:boom-typed-helper"),
        "observable static dependencies of dynamic imports must remain lazy general module records",
      );
      return built;
    },
  );
  if (
    process.env.TINT_BUILD_ONLY === "1" ||
    process.env.TINT_BUILD_ONLY === "defer-admission"
  )
    return;
  runBinaryCases(binary, [
    { args: [], expectedStatus: 0 },
    { args: ["explicit"], expectedStatus: 42 },
    { args: ["overwrite"], expectedStatus: 42 },
    { args: ["reset"], expectedStatus: 0 },
    { args: ["multi", "one", "two"], expectedStatus: 42 },
    { args: ["case-a", "héllo"], expectedStatus: 42 },
    { args: ["case-b", "", "🌍"], expectedStatus: 42 },
    { args: ["esm-graph"], expectedStatus: 42 },
    { args: ["unselected"], expectedStatus: 1 },
    { args: ["throw"], expectedStatus: 1 },
    { args: ["reject"], expectedStatus: 1 },
    { args: ["unsettled"], expectedStatus: 1 },
  ]);
});

test("node:process top-level ESM compiles cleanly for Linux x86-64 ELF", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { prepareHostedFixture } from ${JSON.stringify(new URL("./hosted-fixture.ts", import.meta.url).href)};
const binary = prepareHostedFixture(
  \`import process, { argv } from "node:process";
function main(): void {
  if (process.argv !== argv || argv.length < 1) { process.exitCode = 1; return; }
  process.exitCode = argv[1] === "héllo" ? 42 : 2;
}
main();
\`,
  "node-process-x64",
  [["node:process", "packages/native-runtime/src/node/process.ts"]],
  [],
  [],
  [],
  { requireTyped: true, managedBytes: 4194304, allocationCapacity: 65536 },
);
console.log("BINARY:" + binary);`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        TINT_NATIVE_TARGET: "linux-x86_64",
        TINT_BUILD_ONLY: "1",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const line = result.stdout
    .split("\n")
    .find((entry) => entry.startsWith("BINARY:"));
  assert.ok(line, result.stdout);
  const binary = line.slice("BINARY:".length).trim();
  try {
    const elf = readFileSync(binary);
    assert.equal(elf.readUInt32BE(0), 0x7f454c46, "expected ELF magic");
    assert.equal(elf.readUInt16LE(18), 62, "expected EM_X86_64");
  } finally {
    rmSync(dirname(binary), { recursive: true, force: true });
  }
});

test("documents Tint AOT argv[0..n], exitCode, and dynamic ESM graph semantics vs Node", () => {
  // In Node: `node -e ... a b` places user args at argv[1..] (same as a
  // standalone native executable where argv[0] is the binary path), while
  // `node script.mjs a b` inserts script.mjs at argv[1] so user args begin at
  // argv[2]. In both, `process.exitCode` defaults to `undefined` (exit 0) and
  // sets the process exit status when assigned an integer.
  const evalResult = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import process, { argv } from "node:process"; console.log(JSON.stringify(argv)); process.exitCode = 42;',
      "arg1",
      "arg2",
    ],
    { encoding: "utf8" },
  );
  assert.equal(evalResult.status, 42, evalResult.stderr);
  const evalArgv = JSON.parse(evalResult.stdout) as string[];
  assert.deepEqual(evalArgv.slice(1), ["arg1", "arg2"]);

  const directory = mkdtempSync(join(tmpdir(), "tint-node-process-ref-"));
  try {
    const script = join(directory, "script.mjs");
    writeFileSync(
      script,
      'import { argv } from "node:process"; console.log(JSON.stringify(argv));\n',
    );
    const scriptResult = spawnSync(process.execPath, [script, "arg1", "arg2"], {
      encoding: "utf8",
    });
    assert.equal(scriptResult.status, 0, scriptResult.stderr);
    const scriptArgv = JSON.parse(scriptResult.stdout) as string[];
    assert.equal(basename(scriptArgv[1] ?? ""), "script.mjs");
    assert.deepEqual(scriptArgv.slice(2), ["arg1", "arg2"]);

    // Cross-check exact ESM post-order + TLA + diamond + re-import trace in Node.
    writeFileSync(join(directory, "esm-log.mjs"), esmGraphSources.log);
    writeFileSync(join(directory, "esm-diamond.mjs"), esmGraphSources.diamond);
    writeFileSync(join(directory, "esm-tla.mjs"), esmGraphSources.tla);
    writeFileSync(join(directory, "esm-sync.mjs"), esmGraphSources.sync);
    writeFileSync(
      join(directory, "esm-side-effect.mjs"),
      esmGraphSources.sideEffect,
    );
    writeFileSync(join(directory, "esm-entry.mjs"), esmGraphSources.entry);
    const driver = join(directory, "driver.mjs");
    writeFileSync(
      driver,
      `import process from "node:process";
const first = await import("./esm-entry.mjs");
const second = await import("./esm-entry.mjs");
const logMod = await import("./esm-log.mjs");
if (first === second && first.diamondEvaluations === 1 && first.summary === 42 &&
    first.traceSnapshot === ${JSON.stringify(esmTraceExpectation)} &&
    logMod.trace.join(",") === ${JSON.stringify(esmTraceExpectation)}) {
  process.exitCode = 42;
} else {
  console.error(first.traceSnapshot, logMod.trace.join(","));
  process.exitCode = 1;
}
`,
    );
    const graphResult = spawnSync(process.execPath, [driver], {
      encoding: "utf8",
    });
    assert.equal(graphResult.status, 42, graphResult.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("typed uncaught entry exceptions report diagnostics to stderr and exit 1", () => {
  const binary = prepareHostedFixture(
    `import process, { argv } from "node:process";
function dispatch(): void {
  const mode = argv[1] ?? "";
  if (mode === "typeerror") throw new TypeError("typed-boom");
  if (mode === "string") throw "typed-str";
  if (mode === "number") throw 42;
  process.exitCode = 42;
}
dispatch();
`,
    "uncaught-typed",
    [["node:process", nodeProcessModule]],
    [],
    [],
    [],
    {
      requireTyped: true,
      managedBytes: 4194304,
      allocationCapacity: 65536,
    },
  );
  if (
    process.env.TINT_BUILD_ONLY === "1" ||
    process.env.TINT_BUILD_ONLY === "defer-admission"
  )
    return;
  runBinaryCases(binary, [
    { args: ["ok"], expectedStatus: 42, expectedStderr: "" },
    {
      args: ["typeerror"],
      expectedStatus: 1,
      expectedStderr: "Uncaught TypeError: typed-boom\n",
    },
    {
      args: ["string"],
      expectedStatus: 1,
      expectedStderr: "Uncaught typed-str\n",
    },
    {
      args: ["number"],
      expectedStatus: 1,
      expectedStderr: "Uncaught 42\n",
    },
  ]);
});

test("general uncaught exceptions, unhandled promise rejections, and process error events match Node semantics", () => {
  const binary = prepareHostedFixture(
    `import process, { argv } from "node:process";
export async function run(): Promise<number> {
  const mode = argv[1] ?? "";
  if (mode === "throw-typeerror") {
    throw new TypeError("gen-boom");
  }
  if (mode === "throw-primitive") {
    throw "plain-boom";
  }
  if (mode === "throw-bad-tostring") {
    throw { toString() { throw new Error("nope"); } };
  }
  if (mode === "reject-entry") {
    await Promise.resolve();
    throw new Error("async-entry-boom");
  }
  if (mode === "unhandled-return-42") {
    Promise.reject(new Error("x"));
    return 42;
  }
  if (mode === "same-tick-catch") {
    const p = Promise.reject(new Error("caught-same-tick"));
    p.catch(() => {});
    return 42;
  }
  if (mode === "delayed-catch") {
    const p = Promise.reject(new Error("delayed-catch"));
    setTimeout(() => {
      console.log("timer-ran");
      p.catch(() => {});
    }, 10);
    return 42;
  }
  if (mode === "non-error-reject") {
    Promise.reject("plain-reason");
    return 42;
  }
  if (mode === "unhandled-listener") {
    let tracked: unknown;
    let handledMatch = false;
    process.on("unhandledRejection", (reason: unknown, promise: unknown) => {
      tracked = promise;
      console.log("unhandled:" + String(reason));
    });
    process.on("rejectionHandled", (promise: unknown) => {
      handledMatch = promise === tracked;
      console.log("handled:" + String(handledMatch));
    });
    const p = Promise.reject("caught-by-listener");
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        p.catch(() => {});
        setTimeout(() => resolve(), 5);
      }, 5);
    });
    return handledMatch ? 42 : 2;
  }
  if (mode === "uncaught-listener") {
    let seen = "";
    process.on("uncaughtException", (err: unknown, origin: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      seen = msg + ":" + String(origin);
      console.log("caught:" + seen);
    });
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        throw new Error("timer-caught");
      }, 1);
      setTimeout(() => resolve(), 15);
    });
    return seen === "timer-caught:uncaughtException" ? 42 : 3;
  }
  if (mode === "uncaught-listener-throws") {
    process.on("uncaughtException", () => {
      throw new Error("handler-boom");
    });
    setTimeout(() => {
      throw new Error("original-boom");
    }, 1);
    return 42;
  }
  if (mode === "timer-throw") {
    setTimeout(() => {
      throw new TypeError("timer-boom");
    }, 1);
    setTimeout(() => {
      console.log("after-timer");
    }, 20);
    return 42;
  }
  if (mode === "nexttick-throw") {
    process.nextTick(() => {
      throw new Error("tick-boom");
    });
    setTimeout(() => {
      console.log("after-tick");
    }, 10);
    return 42;
  }
  if (mode === "heap-exhaustion") {
    const kept: string[] = [];
    let chunk = "0123456789abcdef";
    for (let i = 0; i < 10; i++) chunk = chunk + chunk;
    for (let i = 0; i < 100000; i++) kept.push(chunk + String(i));
    return kept.length;
  }
  return 99;
}
`,
    "runtime-errors-rejections",
    [["node:process", nodeProcessModule]],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 32 * 1024 * 1024,
      allocationCapacity: 524288,
    },
  );
  if (
    process.env.TINT_BUILD_ONLY === "1" ||
    process.env.TINT_BUILD_ONLY === "defer-admission"
  )
    return;
  runBinaryCases(binary, [
    {
      args: ["throw-typeerror"],
      expectedStatus: 1,
      expectedStderr: /TypeError: gen-boom[\s\S]*Node\.js v26\.13\.1/,
    },
    {
      args: ["throw-primitive"],
      expectedStatus: 1,
      expectedStderr: /plain-boom[\s\S]*Node\.js v26\.13\.1/,
    },
    {
      args: ["throw-bad-tostring"],
      expectedStatus: 1,
      expectedStderr: /Node\.js v26\.13\.1/,
    },
    {
      args: ["reject-entry"],
      expectedStatus: 1,
      expectedStderr: /Error: async-entry-boom[\s\S]*Node\.js v26\.13\.1/,
    },
    {
      args: ["unhandled-return-42"],
      expectedStatus: 1,
      expectedStderr: /Error: x[\s\S]*Node\.js v26\.13\.1/,
    },
    {
      args: ["same-tick-catch"],
      expectedStatus: 42,
      expectedStderr: "",
    },
    {
      args: ["delayed-catch"],
      expectedStatus: 1,
      expectedStderr: /Error: delayed-catch[\s\S]*Node\.js v26\.13\.1/,
      absentStdout: "timer-ran",
    },
    {
      args: ["non-error-reject"],
      expectedStatus: 1,
      expectedStderr:
        /plain-reason[\s\S]*ERR_UNHANDLED_REJECTION[\s\S]*Node\.js v26\.13\.1/,
    },
    {
      args: ["unhandled-listener"],
      expectedStatus: 42,
      expectedStdout: "unhandled:caught-by-listener\nhandled:true\n",
      expectedStderr: "",
    },
    {
      args: ["uncaught-listener"],
      expectedStatus: 42,
      expectedStdout: "caught:timer-caught:uncaughtException\n",
      expectedStderr: "",
    },
    {
      args: ["uncaught-listener-throws"],
      expectedStatus: 7,
      expectedStderr: /Error: handler-boom[\s\S]*Node\.js v26\.13\.1/,
    },
    {
      args: ["timer-throw"],
      expectedStatus: 1,
      expectedStderr: /TypeError: timer-boom[\s\S]*Node\.js v26\.13\.1/,
      absentStdout: "after-timer",
    },
    {
      args: ["nexttick-throw"],
      expectedStatus: 1,
      expectedStderr: /Error: tick-boom[\s\S]*Node\.js v26\.13\.1/,
      absentStdout: "after-tick",
    },
    {
      args: ["heap-exhaustion"],
      expectedStatus: 134,
      expectedStderr:
        /FATAL ERROR: managed heap exhausted \(limit: (heap bytes|allocation capacity), heap 33554432 bytes, allocation capacity 524288\)/,
    },
  ]);
});

test("validated general contract TypeError escaping entry reports TypeError and exits 1", () => {
  const source = `function dynamicValue(): any {
  return arguments[0];
}
export function run(): number {
  let n: number = 1;
  n = dynamicValue("not-a-number");
  return n;
}
`;
  const binary = sharedFixtureImage("uncaught-contract", [source], () =>
    prepareHostedFixture(source, "uncaught-contract", [], [], [], [], {
      validateSource: () => [],
      managedBytes: 16 * 1024 * 1024,
      allocationCapacity: 262144,
    }),
  );
  if (
    process.env.TINT_BUILD_ONLY === "1" ||
    process.env.TINT_BUILD_ONLY === "defer-admission"
  )
    return;
  runBinaryCases(binary, [
    {
      args: [],
      expectedStatus: 1,
      expectedStderr: /TypeError[\s\S]*Node\.js v26\.13\.1/,
    },
  ]);
});

test("engine runtime errors emit V8-compatible messages natively and on uncaught stderr", () => {
  const sharedScript = `
function capture(label, fn) {
  try {
    fn();
    return label + ": NO_THROW";
  } catch (e) {
    const msg = String(e.message).split("\\n")[0];
    return label + ": " + e.name + ": " + msg;
  }
}
const lines = [
  capture("undeclared", () => { undeclaredVar = 1; }),
  capture("readonly", () => { const o = Object.freeze({ a: 1 }); o.a = 2; }),
  capture("getter-only", () => { const p = { get g() { return 1; } }; const o = Object.create(p); o.g = 2; }),
  capture("non-extensible", () => { const o = Object.preventExtensions({}); o.b = 1; }),
  capture("delete-non-config", () => { const o = Object.freeze({ a: 1 }); delete o.a; }),
  capture("json-bigint", () => { JSON.stringify({ b: 1n }); }),
  capture("json-cycle", () => { const a = {}; a.self = a; JSON.stringify(a); }),
  capture("invalid-array-len", () => { new Array(-1); }),
  capture("suppressed", () => {
    using r = { [Symbol.dispose]() { throw new Error("dispose"); } };
    throw new Error("body");
  }),
  capture("in-non-obj", () => { return "a" in 123; }),
  capture("instanceof-non-obj", () => { return ({}) instanceof 123; }),
  capture("instanceof-non-callable", () => { return ({}) instanceof {}; }),
  capture("read-undef", () => { const o = undefined; const k = "p"; return o[k]; }),
  capture("set-undef", () => { const o = undefined; const k = "p"; o[k] = 1; }),
  capture("local-tdz", () => { function f() { return x; let x = 1; } f(); }),
  capture("local-const", () => { function f() { const c = 1; c = 2; } f(); }),
  capture("call-undef", () => { (undefined)(); }),
  capture("call-null", () => { (null)(); }),
];
console.log(lines.join("\\n"));
`;
  const nodeRef = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", sharedScript],
    { encoding: "utf8" },
  );
  assert.equal(nodeRef.status, 0, nodeRef.stderr);
  const expectedNodeStdout = nodeRef.stdout;

  const engineErrorSource = `import process from "node:process";
function untypedWrite(obj: any, key: any, value: any): void {
  obj[key] = value;
}
function callAny(fn: any): any {
  return fn(1);
}
let missingImportReport = "missing-import: PENDING";
import("./does-not-exist.ts").then(
  () => {
    missingImportReport = "missing-import: NO_THROW";
  },
  (e: any) => {
    missingImportReport =
      "missing-import: " +
      (e instanceof Error) +
      "|" +
      (e instanceof TypeError) +
      "|" +
      e.name +
      "|" +
      e.code +
      "|" +
      e.message;
  },
);
let missingPkgReport = "missing-pkg: PENDING";
import("does-not-exist-pkg").then(
  () => {
    missingPkgReport = "missing-pkg: NO_THROW";
  },
  (e: any) => {
    missingPkgReport =
      "missing-pkg: " +
      (e instanceof Error) +
      "|" +
      (e instanceof TypeError) +
      "|" +
      e.name +
      "|" +
      e.code +
      "|" +
      e.message;
  },
);
export function run(): number {
  const mode = process.argv[1] ?? "all";
  if (mode === "uncaught-ref") {
    missingGlobalVar = 1;
    return 0;
  }
  if (mode === "uncaught-contract") {
    const p: { x: number } = { x: 1 };
    untypedWrite(p, "x", "bad");
    return p.x;
  }
  ${sharedScript}
  try {
    const p: { x: number } = { x: 1 };
    untypedWrite(p, "x", "bad");
    console.log("contract: NO_THROW");
  } catch (e: any) {
    console.log("contract: " + e.name + ": " + e.message);
  }
  try {
    callAny(42);
    console.log("call-num: NO_THROW");
  } catch (e: any) {
    console.log("call-num: " + e.name + ": " + e.message);
  }
  try {
    let contractedNum: number = 1;
    const writeBad: any = (v: any) => { contractedNum = v; };
    writeBad("bad");
    console.log("prim-contract: NO_THROW " + contractedNum);
  } catch (e: any) {
    console.log("prim-contract: " + e.name + ": " + e.message);
  }
  console.log(missingImportReport);
  console.log(missingPkgReport);
  return 42;
}
`;
  const binary = sharedFixtureImage(
    "engine-error-messages",
    [engineErrorSource],
    () =>
      prepareHostedFixture(
        engineErrorSource,
        "engine-error-messages",
        [["node:process", nodeProcessModule]],
        [],
        [],
        [],
        {
          validateSource: () => [],
          managedBytes: 32 * 1024 * 1024,
          allocationCapacity: 524288,
        },
      ),
  );
  if (
    process.env.TINT_BUILD_ONLY === "1" ||
    process.env.TINT_BUILD_ONLY === "defer-admission"
  )
    return;
  runBinaryCases(binary, [
    {
      args: ["all"],
      expectedStatus: 42,
      expectedStdout:
        expectedNodeStdout +
        "contract: TypeError: Cannot assign string to 'x' (number) of contracted object\n" +
        "call-num: TypeError: 42 is not a function\n" +
        "prim-contract: TypeError: Cannot assign string to contracted number\n" +
        "missing-import: true|false|Error|ERR_MODULE_NOT_FOUND|Cannot find module './does-not-exist.ts'\n" +
        "missing-pkg: true|false|Error|ERR_MODULE_NOT_FOUND|Cannot find package 'does-not-exist-pkg'\n",
      expectedStderr: "",
    },
    {
      args: ["uncaught-ref"],
      expectedStatus: 1,
      expectedStderr:
        /ReferenceError: missingGlobalVar is not defined[\s\S]*Node\.js v26\.13\.1/,
    },
    {
      args: ["uncaught-contract"],
      expectedStatus: 1,
      expectedStderr:
        /TypeError: Cannot assign string to 'x' \(number\) of contracted object[\s\S]*Node\.js v26\.13\.1/,
    },
  ]);
});

test("node:process full surface parity (env, exit/beforeExit, exitCode validation, signals, hrtime, memoryUsage, cpuUsage, resourceUsage, chdir, umask, kill, metadata)", () => {
  const target = nativeFixtureTarget();
  const nodeOsModule =
    target.os === "darwin"
      ? "packages/native-runtime/src/node/os-darwin.ts"
      : "packages/native-runtime/src/node/os-linux.ts";
  const paritySource = `import process from "node:process";
import os from "node:os";
import { spawnSync } from "node:child_process";

const mode = process.argv[1] ?? "";

if (mode === "env") {
  const env: any = process.env;
  env.TINT_NUM = 42;
  env.TINT_BOOL = true;
  env.TINT_UNDEF = undefined;
  let symErr = "";
  try {
    env.TINT_SYM = Symbol("x");
  } catch (e: any) {
    symErr = e.name;
  }
  const hasBefore = "TINT_NUM" in env && Object.hasOwn(env, "TINT_NUM");
  const keys = Object.keys(env);
  const hasKeys = keys.includes("PATH") && keys.includes("TINT_NUM");
  delete env.TINT_NUM;
  const hasAfter = "TINT_NUM" in env;

  const savedTmp = env.TMPDIR;
  const savedHome = env.HOME;
  env.TMPDIR = "/tmp/tint-env-tmp";
  env.HOME = "/tmp/tint-env-home";
  const tmpMatches = os.tmpdir() === "/tmp/tint-env-tmp";
  const homeMatches = os.homedir() === "/tmp/tint-env-home";
  if (savedTmp === undefined) delete env.TMPDIR;
  else env.TMPDIR = savedTmp;
  if (savedHome === undefined) delete env.HOME;
  else env.HOME = savedHome;

  env.TINT_CHILD_PROP = "from-parent-42";
  const child = spawnSync("/bin/sh", ["-c", "printf %s \\"$TINT_CHILD_PROP\\""], {
    encoding: "utf8",
  });
  delete env.TINT_CHILD_PROP;
  delete env.TINT_BOOL;
  delete env.TINT_UNDEF;

  const ok =
    typeof env.TINT_NUM === "undefined" &&
    symErr === "TypeError" &&
    hasBefore &&
    hasKeys &&
    !hasAfter &&
    tmpMatches &&
    homeMatches &&
    child.status === 0 &&
    child.stdout === "from-parent-42";
  console.log("env-ok:" + String(ok));
  process.exitCode = ok ? 42 : 1;
} else if (mode === "exit-code-validation") {
  const p: any = process;
  const results: string[] = [];
  p.exitCode = "3";
  results.push("str3:" + String(p.exitCode));
  p.exitCode = "-5";
  results.push("str-5:" + String(p.exitCode));
  p.exitCode = null;
  results.push("null:" + String(p.exitCode));
  for (const [label, val] of [
    ["1.5", 1.5],
    ["NaN", NaN],
    ["empty", ""],
    ["abc", "abc"],
    ["obj", {}],
  ] as const) {
    try {
      p.exitCode = val;
      results.push(label + ":NO_THROW");
    } catch (e: any) {
      results.push(label + ":" + e.name + ":" + e.code);
    }
  }
  console.log(results.join("|"));
  p.exitCode = "42";
} else if (mode === "before-exit-revive") {
  let count = 0;
  process.on("beforeExit", (code: unknown) => {
    count++;
    console.log("beforeExit:" + count + ":" + String(code));
    if (count === 1) {
      setTimeout(() => {
        console.log("revived");
        process.exitCode = 42;
      }, 5);
    }
  });
  process.on("exit", (code: unknown) => {
    console.log("exit:" + String(code));
  });
} else if (mode === "explicit-exit") {
  process.on("beforeExit", () => {
    console.log("beforeExit-should-not-run");
  });
  process.on("exit", (code: unknown) => {
    console.log("exit:" + String(code));
  });
  setTimeout(() => {
    console.log("timer-should-not-run");
  }, 50);
  process.exit(7);
} else if (mode === "signals") {
  let killErr = "";
  let stopErr = "";
  let unknownSigErr = "";
  try {
    process.on("SIGKILL", () => {});
  } catch (e: any) {
    killErr = e.code ?? "";
  }
  try {
    process.on("SIGSTOP", () => {});
  } catch (e: any) {
    stopErr = e.code ?? "";
  }
  try {
    process.kill(process.pid, "NO_SUCH_SIGNAL");
  } catch (e: any) {
    unknownSigErr = e.code ?? "";
  }
  const alive = process.kill(process.pid, 0);
  process.once("SIGUSR1", (sigName: unknown, sigNum: unknown) => {
    console.log(
      "sig:" +
        String(sigName) +
        ":" +
        String(typeof sigNum === "number" && sigNum > 0) +
        ":" +
        killErr +
        ":" +
        stopErr +
        ":" +
        unknownSigErr +
        ":" +
        String(alive),
    );
    process.exitCode = 42;
  });
  setTimeout(() => {
    process.kill(process.pid, "SIGUSR1");
  }, 5);
} else if (mode === "metrics-and-metadata") {
  const hr0 = process.hrtime();
  const bi0 = process.hrtime.bigint();
  const cpu0 = process.cpuUsage();
  let spin = 0;
  for (let i = 0; i < 20000; i++) spin += i;
  const hrDiff = process.hrtime(hr0);
  const bi1 = process.hrtime.bigint();
  const cpuDiff = process.cpuUsage(cpu0);
  const mem = process.memoryUsage();
  const rssDirect = process.memoryUsage.rss();
  const ru = process.resourceUsage();

  const origCwd = process.cwd();
  process.chdir("/tmp");
  const afterChdir = process.cwd();
  process.chdir(origCwd);
  let chdirErr = "";
  try {
    process.chdir("/nonexistent-tint-dir-xyz");
  } catch (e: any) {
    chdirErr = e.code + "|" + e.syscall + "|" + e.message;
  }

  const oldMask = process.umask(0o027);
  const newMask = process.umask();
  process.umask(oldMask);

  let warningInfo = "";
  process.on("warning", (w: any) => {
    warningInfo = w.name + ":" + w.code + ":" + w.message;
  });
  process.emitWarning("test-warn", "CustomWarning", "WARN001");

  const memKeys = Object.keys(mem).join(",");
  const ok =
    spin > 0 &&
    process.version === "v26.13.1" &&
    process.versions.node === "26.13.1" &&
    process.release.name === "node" &&
    typeof process.execPath === "string" &&
    process.execPath.length > 0 &&
    Array.isArray(process.execArgv) &&
    process.execArgv.length === 0 &&
    typeof process.title === "string" &&
    typeof process.ppid === "number" &&
    process.ppid > 0 &&
    process.uptime() >= 0 &&
    hr0.length === 2 &&
    hrDiff.length === 2 &&
    hrDiff[0] >= 0 &&
    hrDiff[1] >= 0 &&
    typeof bi0 === "bigint" &&
    bi1 >= bi0 &&
    memKeys === "rss,heapTotal,heapUsed,external,arrayBuffers" &&
    mem.rss > 0 &&
    rssDirect > 0 &&
    cpuDiff.user >= 0 &&
    cpuDiff.system >= 0 &&
    typeof ru.userCPUTime === "number" &&
    typeof ru.maxRSS === "number" &&
    typeof ru.involuntaryContextSwitches === "number" &&
    process.getuid() >= 0 &&
    process.geteuid() >= 0 &&
    process.getgid() >= 0 &&
    process.getegid() >= 0 &&
    Array.isArray(process.getgroups()) &&
    afterChdir.endsWith("/tmp") &&
    process.cwd() === origCwd &&
    chdirErr ===
      "ENOENT|chdir|ENOENT: no such file or directory, chdir '" +
        origCwd +
        "' -> '/nonexistent-tint-dir-xyz'" &&
    newMask === 0o027;

  process.nextTick(() => {
    console.log("meta-ok:" + String(ok) + "|warn:" + warningInfo);
    process.exitCode = ok && warningInfo === "CustomWarning:WARN001:test-warn" ? 42 : 1;
  });
} else {
  process.exitCode = 99;
}
`;
  const binary = sharedFixtureImage(
    "node-process-surface-parity",
    [paritySource, target.name],
    () =>
      prepareHostedFixture(
        paritySource,
        "node-process-surface-parity",
        [
          ["node:process", nodeProcessStdioModule],
          ["node:os", nodeOsModule],
          ["node:child_process", nodeChildProcessModule],
        ],
        [],
        [],
        [],
        {
          nodeEventLoop: true,
          managedBytes: 64 * 1024 * 1024,
          allocationCapacity: 524288,
        },
      ),
  );
  if (
    process.env.TINT_BUILD_ONLY === "1" ||
    process.env.TINT_BUILD_ONLY === "defer-admission"
  )
    return;
  runBinaryCases(binary, [
    {
      args: ["env"],
      expectedStatus: 42,
      expectedStdout: "env-ok:true\n",
      expectedStderr: "",
    },
    {
      args: ["exit-code-validation"],
      expectedStatus: 42,
      expectedStdout:
        "str3:3|str-5:-5|null:undefined|1.5:RangeError:ERR_OUT_OF_RANGE|NaN:RangeError:ERR_OUT_OF_RANGE|empty:TypeError:ERR_INVALID_ARG_TYPE|abc:TypeError:ERR_INVALID_ARG_TYPE|obj:TypeError:ERR_INVALID_ARG_TYPE\n",
      expectedStderr: "",
    },
    {
      args: ["before-exit-revive"],
      expectedStatus: 42,
      expectedStdout: "beforeExit:1:0\nrevived\nbeforeExit:2:42\nexit:42\n",
      expectedStderr: "",
    },
    {
      args: ["explicit-exit"],
      expectedStatus: 7,
      expectedStdout: "exit:7\n",
      expectedStderr: "",
    },
    {
      args: ["signals"],
      expectedStatus: 42,
      expectedStdout:
        "sig:SIGUSR1:true:EINVAL:EINVAL:ERR_UNKNOWN_SIGNAL:true\n",
      expectedStderr: "",
    },
    {
      args: ["metrics-and-metadata"],
      expectedStatus: 42,
      expectedStdout: "meta-ok:true|warn:CustomWarning:WARN001:test-warn\n",
      expectedStderr: "",
    },
  ]);

  // Cross-check the same semantics against Node 26 (when installed) or the host Node.
  const node26Path = "/opt/homebrew/opt/node@26/bin/node";
  const referenceNode = existsSync(node26Path) ? node26Path : process.execPath;
  const refChecks: readonly {
    readonly code: string;
    readonly expectedStatus: number;
    readonly expectedStdout: string;
  }[] = [
    {
      code: `
        const p = process;
        const out = [];
        p.exitCode = "3"; out.push("str3:" + p.exitCode);
        p.exitCode = "-5"; out.push("str-5:" + p.exitCode);
        p.exitCode = null; out.push("null:" + p.exitCode);
        for (const [label, val] of [["1.5", 1.5], ["NaN", NaN], ["empty", ""], ["abc", "abc"], ["obj", {}]]) {
          try { p.exitCode = val; out.push(label + ":NO_THROW"); }
          catch (e) { out.push(label + ":" + e.name + ":" + e.code); }
        }
        console.log(out.join("|"));
        p.exitCode = "42";
      `,
      expectedStatus: 42,
      expectedStdout:
        "str3:3|str-5:-5|null:undefined|1.5:RangeError:ERR_OUT_OF_RANGE|NaN:RangeError:ERR_OUT_OF_RANGE|empty:TypeError:ERR_INVALID_ARG_TYPE|abc:TypeError:ERR_INVALID_ARG_TYPE|obj:TypeError:ERR_INVALID_ARG_TYPE\n",
    },
    {
      code: `
        let count = 0;
        process.on("beforeExit", (code) => {
          count++;
          console.log("beforeExit:" + count + ":" + code);
          if (count === 1) setTimeout(() => { console.log("revived"); process.exitCode = 42; }, 5);
        });
        process.on("exit", (code) => console.log("exit:" + code));
      `,
      expectedStatus: 42,
      expectedStdout: "beforeExit:1:0\nrevived\nbeforeExit:2:42\nexit:42\n",
    },
    {
      code: `
        process.on("beforeExit", () => console.log("beforeExit-should-not-run"));
        process.on("exit", (code) => console.log("exit:" + code));
        setTimeout(() => console.log("timer-should-not-run"), 50);
        process.exit(7);
      `,
      expectedStatus: 7,
      expectedStdout: "exit:7\n",
    },
  ];
  for (const check of refChecks) {
    const res = spawnSync(
      referenceNode,
      ["--input-type=module", "-e", check.code],
      {
        encoding: "utf8",
      },
    );
    assert.equal(res.status, check.expectedStatus, res.stderr);
    assert.equal(res.stdout, check.expectedStdout, res.stderr);
  }
});
