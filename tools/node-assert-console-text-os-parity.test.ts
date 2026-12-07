import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as hostOs from "node:os";
import { dirname } from "node:path";
import { test } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { osModule } from "./native-os-fixtures.ts";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const paritySource = `
import assert, { AssertionError } from "node:assert";
import nodeConsole, { Console } from "node:console";
import os, {
  EOL,
  arch,
  availableParallelism,
  constants,
  cpus,
  devNull,
  endianness,
  freemem,
  getPriority,
  homedir,
  hostname,
  loadavg,
  machine,
  networkInterfaces,
  platform,
  release,
  setPriority,
  tmpdir,
  totalmem,
  type,
  uptime,
  userInfo,
  version,
} from "node:os";

function fail(code: number, detail: string): number {
  nodeConsole.error("FAIL[" + String(code) + "]: " + detail);
  return code;
}

function captureAssertion(fn: () => void): {
  code: unknown;
  operator: unknown;
  generatedMessage: unknown;
  message: string;
} {
  try {
    fn();
    throw new Error("expected assertion failure");
  } catch (err: any) {
    return {
      code: err.code,
      operator: err.operator,
      generatedMessage: err.generatedMessage,
      message: String(err.message),
    };
  }
}

function captureConsole(
  fn: (c: InstanceType<typeof Console>) => void,
  opts?: { colorMode?: boolean | "auto"; isTTY?: boolean; hasColors?: () => boolean },
): { out: string; err: string } {
  let out = "";
  let err = "";
  const noop = () => {};
  const stdout: any = {
    write(s: string) {
      out += s;
      return true;
    },
    on: noop,
    once: noop,
    removeListener: noop,
    listenerCount: () => 0,
  };
  const stderr: any = {
    write(s: string) {
      err += s;
      return true;
    },
    on: noop,
    once: noop,
    removeListener: noop,
    listenerCount: () => 0,
  };
  if (opts?.isTTY !== undefined) stdout.isTTY = opts.isTTY;
  if (opts?.hasColors !== undefined) stdout.hasColors = opts.hasColors;
  const c = new Console({
    stdout,
    stderr,
    colorMode: opts?.colorMode ?? false,
  });
  fn(c);
  return { out, err };
}

function checkAssert(): number {
  const cases: [number, () => void, string, string, boolean][] = [
    [
      10,
      () => assert.deepStrictEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] }),
      "deepStrictEqual",
      "Expected values to be strictly deep-equal:\\n+ actual - expected\\n\\n  {\\n    a: 1,\\n    b: [\\n      1,\\n+     2\\n-     3\\n    ]\\n  }\\n",
      true,
    ],
    [
      11,
      () => assert.strictEqual("a", "b"),
      "strictEqual",
      "Expected values to be strictly equal:\\n\\n'a' !== 'b'\\n",
      true,
    ],
    [
      12,
      () => assert.strictEqual({ a: 1 }, { a: 1 }),
      "strictEqual",
      "Values have same structure but are not reference-equal:\\n\\n{\\n  a: 1\\n}\\n",
      true,
    ],
    [
      13,
      () => assert.strictEqual({ a: 1 }, { a: 2 }),
      "strictEqual",
      'Expected "actual" to be reference-equal to "expected":\\n+ actual - expected\\n\\n  {\\n+   a: 1\\n-   a: 2\\n  }\\n',
      true,
    ],
    [
      14,
      () => assert.notStrictEqual(1, 1),
      "notStrictEqual",
      'Expected "actual" to be strictly unequal to: 1',
      true,
    ],
    [
      15,
      () => assert.notDeepStrictEqual({ a: 1 }, { a: 1 }),
      "notDeepStrictEqual",
      'Expected "actual" not to be strictly deep-equal to:\\n\\n{\\n  a: 1\\n}\\n',
      true,
    ],
    [
      16,
      () => assert.deepEqual({ a: 1 }, { a: 2 }),
      "deepEqual",
      "Expected values to be loosely deep-equal:\\n\\n{\\n  a: 1\\n}\\n\\nshould loosely deep-equal\\n\\n{\\n  a: 2\\n}",
      true,
    ],
    [
      17,
      () =>
        assert.throws(() => {
          throw new TypeError("tt");
        }, RangeError),
      "throws",
      'The error is expected to be an instance of "RangeError". Received "TypeError"\\n\\nError message:\\n\\ntt',
      true,
    ],
    [
      18,
      () =>
        assert.throws(
          () => {
            throw new Error("vv");
          },
          () => false,
        ),
      "throws",
      'The validation function is expected to return "true". Received false\\n\\nCaught error:\\n\\nError: vv',
      true,
    ],
    [
      19,
      () =>
        assert.throws(() => {
          throw new Error("vv");
        }, /zz/),
      "throws",
      "The input did not match the regular expression /zz/. Input:\\n\\n'Error: vv'\\n",
      true,
    ],
    [
      20,
      () =>
        assert.throws(
          () => {
            throw new Error("vv");
          },
          { message: "ww" },
        ),
      "throws",
      "Expected values to be strictly deep-equal:\\n+ actual - expected\\n\\n  Comparison {\\n+   message: 'vv'\\n-   message: 'ww'\\n  }\\n",
      true,
    ],
    [
      21,
      () => assert.match("abc", /x/),
      "match",
      "The input did not match the regular expression /x/. Input:\\n\\n'abc'\\n",
      true,
    ],
    [
      22,
      () => assert.doesNotMatch("abc", /b/),
      "doesNotMatch",
      "The input was expected to not match the regular expression /b/. Input:\\n\\n'abc'\\n",
      true,
    ],
    [
      23,
      () => assert.strictEqual("1234567", "1234568"),
      "strictEqual",
      "Expected values to be strictly equal:\\n+ actual - expected\\n\\n+ '1234567'\\n- '1234568'\\n         ^\\n",
      true,
    ],
    [
      24,
      () =>
        assert.doesNotThrow(() => {
          throw new Error("boom");
        }),
      "doesNotThrow",
      'Got unwanted exception.\\nActual message: "boom"',
      false,
    ],
  ];

  for (const [code, fn, expectedOp, expectedMsg, expectedGen] of cases) {
    const got = captureAssertion(fn);
    if (got.code !== "ERR_ASSERTION")
      return fail(code, "code=" + String(got.code));
    if (got.operator !== expectedOp)
      return fail(code, "op=" + String(got.operator) + " expected=" + expectedOp);
    if (got.generatedMessage !== expectedGen)
      return fail(code, "gen=" + String(got.generatedMessage));
    if (got.message !== expectedMsg)
      return fail(
        code,
        "msg mismatch:\\nGOT: " +
          JSON.stringify(got.message) +
          "\\nEXP: " +
          JSON.stringify(expectedMsg),
      );
  }

  // diff: "full" vs "simple"
  const fullErr = new AssertionError({
    actual: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9, j: 10 },
    expected: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 99, h: 8, i: 9, j: 10 },
    operator: "deepStrictEqual",
    diff: "full",
  });
  if (fullErr.diff !== "full" || !fullErr.message.includes("+   g: 7,") || !fullErr.message.includes("-   g: 99,"))
    return fail(25, "diff full: " + JSON.stringify(fullErr.message));

  return 0;
}

function checkConsole(): number {
  const arrObj = captureConsole((c) =>
    c.table([
      { a: 1, b: "x" },
      { a: 2, c: true },
    ]),
  ).out;
  const expArrObj = [
    "┌─────────┬───┬─────┬──────┐",
    "│ (index) │ a │ b   │ c    │",
    "├─────────┼───┼─────┼──────┤",
    "│ 0       │ 1 │ 'x' │      │",
    "│ 1       │ 2 │     │ true │",
    "└─────────┴───┴─────┴──────┘",
    "",
  ].join("\\n");
  if (arrObj !== expArrObj)
    return fail(30, "table arrObj:\\n" + arrObj + "\\nEXP:\\n" + expArrObj);

  const mapOut = captureConsole((c) =>
    c.table(
      new Map<string, unknown>([
        ["k1", "v1"],
        ["k2", { a: 1 }],
      ]),
    ),
  ).out;
  const expMap = [
    "┌───────────────────┬──────┬──────────┐",
    "│ (iteration index) │ Key  │ Values   │",
    "├───────────────────┼──────┼──────────┤",
    "│ 0                 │ 'k1' │ 'v1'     │",
    "│ 1                 │ 'k2' │ { a: 1 } │",
    "└───────────────────┴──────┴──────────┘",
    "",
  ].join("\\n");
  if (mapOut !== expMap) return fail(31, "table map:\\n" + mapOut);

  const setOut = captureConsole((c) => c.table(new Set(["x", "y"]))).out;
  const expSet = [
    "┌───────────────────┬────────┐",
    "│ (iteration index) │ Values │",
    "├───────────────────┼────────┤",
    "│ 0                 │ 'x'    │",
    "│ 1                 │ 'y'    │",
    "└───────────────────┴────────┘",
    "",
  ].join("\\n");
  if (setOut !== expSet) return fail(32, "table set:\\n" + setOut);

  const filterOut = captureConsole((c) =>
    c.table(
      [
        { a: 1, b: 2 },
        { a: 3, b: 4 },
      ],
      ["b"],
    ),
  ).out;
  const expFilter = [
    "┌─────────┬───┐",
    "│ (index) │ b │",
    "├─────────┼───┤",
    "│ 0       │ 2 │",
    "│ 1       │ 4 │",
    "└─────────┴───┘",
    "",
  ].join("\\n");
  if (filterOut !== expFilter) return fail(33, "table filter:\\n" + filterOut);

  const cjkOut = captureConsole((c) => c.table([{ a: "中文", b: "x" }])).out;
  const expCjk = [
    "┌─────────┬────────┬─────┐",
    "│ (index) │ a      │ b   │",
    "├─────────┼────────┼─────┤",
    "│ 0       │ '中文' │ 'x' │",
    "└─────────┴────────┴─────┘",
    "",
  ].join("\\n");
  if (cjkOut !== expCjk) return fail(34, "table cjk:\\n" + cjkOut);

  if (captureConsole((c) => c.table(42)).out !== "42\\n")
    return fail(35, "table primitive");

  // time / timeLog / timeEnd format (decimal + unit)
  const timeOut = captureConsole((c) => {
    c.time("t");
    let acc = 0;
    for (let i = 0; i < 50000; i++) acc += i;
    c.timeLog("t", "extra", { x: acc > 0 ? 1 : 0 });
    c.timeEnd("t");
  }).out;
  const timeLines = timeOut.trim().split("\\n");
  if (
    timeLines.length !== 2 ||
    !/^t: \\d+(?:\\.\\d{1,3})?ms extra \\{ x: 1 \\}$/.test(timeLines[0] ?? "") ||
    !/^t: \\d+(?:\\.\\d{1,3})?ms$/.test(timeLines[1] ?? "")
  )
    return fail(36, "time format: " + JSON.stringify(timeOut));

  // trace heading
  const traceOut = captureConsole((c) => c.trace("hello", 7)).err;
  if (!traceOut.startsWith("Trace: hello 7"))
    return fail(37, "trace: " + JSON.stringify(traceOut));

  // dir with showHidden
  const hiddenObj: Record<string, unknown> = { vis: 1 };
  Object.defineProperty(hiddenObj, "hid", { value: 2, enumerable: false });
  const dirOut = captureConsole((c) => c.dir(hiddenObj, { showHidden: true })).out;
  if (!dirOut.includes("[hid]: 2") || !dirOut.includes("vis: 1"))
    return fail(38, "dir showHidden: " + JSON.stringify(dirOut));

  // colorMode: 'auto'
  const autoColor = captureConsole((c) => c.log(1), {
    colorMode: "auto",
    isTTY: true,
    hasColors: () => true,
  }).out;
  if (!autoColor.includes("\\u001b["))
    return fail(39, "colorMode auto TTY: " + JSON.stringify(autoColor));

  const autoNoColor = captureConsole((c) => c.log(1), {
    colorMode: "auto",
    isTTY: false,
  }).out;
  if (autoNoColor !== "1\\n")
    return fail(40, "colorMode auto non-TTY: " + JSON.stringify(autoNoColor));

  // clear() on TTY vs non-TTY
  const clearNonTty = captureConsole((c) => c.clear(), { isTTY: false }).out;
  if (clearNonTty !== "") return fail(41, "clear non-TTY");
  const clearTty = captureConsole((c) => c.clear(), { isTTY: true }).out;
  if (clearTty !== "" && clearTty !== "\\u001b[1;1H\\u001b[0J")
    return fail(42, "clear TTY: " + JSON.stringify(clearTty));

  return 0;
}

function checkTextEncoding(): number {
  const rows: [number, () => void, string, string, string][] = [
    [
      50,
      () =>
        new TextDecoder("utf-8", { fatal: true }).decode(
          Uint8Array.of(0x41, 0xff),
        ),
      "TypeError",
      "ERR_ENCODING_INVALID_ENCODED_DATA",
      "The encoded data was not valid for encoding utf-8",
    ],
    [
      51,
      () =>
        new TextDecoder("utf-16le", { fatal: true }).decode(
          Uint8Array.of(0, 0xd8),
        ),
      "TypeError",
      "ERR_ENCODING_INVALID_ENCODED_DATA",
      "The encoded data was not valid for encoding utf-16le",
    ],
    [
      52,
      () => {
        new TextDecoder("nope");
      },
      "RangeError",
      "ERR_ENCODING_NOT_SUPPORTED",
      'The "nope" encoding is not supported',
    ],
    [
      53,
      () => new TextDecoder().decode(null as any),
      "TypeError",
      "ERR_INVALID_ARG_TYPE",
      'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
    ],
    [
      54,
      () => new TextDecoder().decode("abc" as any),
      "TypeError",
      "ERR_INVALID_ARG_TYPE",
      'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
    ],
    [
      55,
      () => new TextEncoder().encodeInto("a", new Uint8ClampedArray(3) as any),
      "TypeError",
      "ERR_INVALID_ARG_TYPE",
      'The "dest" argument must be an instance of Uint8Array. Received an instance of Uint8ClampedArray',
    ],
  ];

  for (const [code, fn, expName, expCode, expMsg] of rows) {
    try {
      fn();
      return fail(code, "did not throw");
    } catch (err: any) {
      if (err.name !== expName)
        return fail(code, "name=" + String(err.name) + " exp=" + expName);
      if (err.code !== expCode)
        return fail(code, "code=" + String(err.code) + " exp=" + expCode);
      if (err.message !== expMsg)
        return fail(
          code,
          "msg=" + JSON.stringify(err.message) + " exp=" + JSON.stringify(expMsg),
        );
    }
  }

  // Streaming fatal error resets state
  const dec = new TextDecoder("utf-8", { fatal: true });
  try {
    dec.decode(Uint8Array.of(0xc2), { stream: true });
    dec.decode(Uint8Array.of(0xff), { stream: true });
    return fail(56, "expected fatal stream error");
  } catch (err: any) {
    if (err.code !== "ERR_ENCODING_INVALID_ENCODED_DATA")
      return fail(57, "stream code=" + String(err.code));
  }
  if (dec.decode(Uint8Array.of(0x41)) !== "A")
    return fail(58, "stream reset failed");

  return 0;
}

function checkOs(expectedHostname: string, expectedTotalmem: number, expectedRelease: string): number {
  if (
    os.EOL !== EOL ||
    os.arch !== arch ||
    os.availableParallelism !== availableParallelism ||
    os.constants !== constants ||
    os.cpus !== cpus ||
    os.devNull !== devNull ||
    os.endianness !== endianness ||
    os.freemem !== freemem ||
    os.getPriority !== getPriority ||
    os.homedir !== homedir ||
    os.hostname !== hostname ||
    os.loadavg !== loadavg ||
    os.machine !== machine ||
    os.networkInterfaces !== networkInterfaces ||
    os.platform !== platform ||
    os.release !== release ||
    os.setPriority !== setPriority ||
    os.tmpdir !== tmpdir ||
    os.totalmem !== totalmem ||
    os.type !== type ||
    os.uptime !== uptime ||
    os.userInfo !== userInfo ||
    os.version !== version
  )
    return fail(60, "os export identity mismatch");

  const par = availableParallelism();
  if (!Number.isInteger(par) || par < 1) return fail(61, "par=" + String(par));

  const list = cpus();
  if (!Array.isArray(list) || list.length < 1)
    return fail(62, "cpus len=" + String(list.length));
  const first = list[0];
  if (
    first === undefined ||
    typeof first.model !== "string" ||
    first.model.length === 0 ||
    typeof first.speed !== "number" ||
    first.speed < 0 ||
    !Number.isInteger(first.times.user) ||
    first.times.user < 0 ||
    !Number.isInteger(first.times.nice) ||
    first.times.nice < 0 ||
    !Number.isInteger(first.times.sys) ||
    first.times.sys < 0 ||
    !Number.isInteger(first.times.idle) ||
    first.times.idle < 0 ||
    !Number.isInteger(first.times.irq) ||
    first.times.irq < 0
  )
    return fail(63, "cpu0=" + JSON.stringify(first));

  if (hostname() !== expectedHostname)
    return fail(64, "hostname=" + hostname() + " exp=" + expectedHostname);
  if (release() !== expectedRelease)
    return fail(65, "release=" + release() + " exp=" + expectedRelease);
  if (typeof version() !== "string" || version().length === 0)
    return fail(66, "version empty");
  if (typeof uptime() !== "number" || uptime() < 0)
    return fail(67, "uptime=" + String(uptime()));
  if (totalmem() !== expectedTotalmem)
    return fail(68, "totalmem=" + String(totalmem()) + " exp=" + String(expectedTotalmem));
  const free = freemem();
  if (typeof free !== "number" || free <= 0 || free > expectedTotalmem)
    return fail(69, "freemem=" + String(free));
  if (typeof homedir() !== "string" || homedir().length === 0)
    return fail(70, "homedir empty");
  if (typeof tmpdir() !== "string" || tmpdir().length === 0)
    return fail(71, "tmpdir empty");

  // constants
  if (
    constants.UV_UDP_REUSEADDR !== 4 ||
    constants.signals.SIGINT !== 2 ||
    constants.signals.SIGKILL !== 9 ||
    constants.signals.SIGTERM !== 15 ||
    constants.errno.ENOENT !== 2 ||
    typeof constants.errno.EADDRINUSE !== "number" ||
    constants.priority.PRIORITY_LOW !== 19 ||
    constants.priority.PRIORITY_HIGHEST !== -20 ||
    constants.dlopen.RTLD_LAZY !== 1 ||
    constants.dlopen.RTLD_NOW !== 2
  )
    return fail(72, "constants mismatch");

  // getPriority / setPriority
  const curPrio = getPriority();
  if (!Number.isInteger(curPrio) || curPrio < -20 || curPrio > 19)
    return fail(73, "getPriority=" + String(curPrio));
  if (getPriority(0) !== curPrio) return fail(74, "getPriority(0)");

  try {
    getPriority("abc" as any);
    return fail(75, "getPriority bad type");
  } catch (e: any) {
    if (e.code !== "ERR_INVALID_ARG_TYPE") return fail(76, "getPriority code=" + String(e.code));
  }
  try {
    getPriority(1.5);
    return fail(77, "getPriority float");
  } catch (e: any) {
    if (e.code !== "ERR_OUT_OF_RANGE") return fail(78, "getPriority float code=" + String(e.code));
  }
  try {
    getPriority(99999999);
    return fail(79, "getPriority missing pid");
  } catch (e: any) {
    if (e.code !== "ERR_SYSTEM_ERROR" || e.info?.code !== "ESRCH" || e.info?.syscall !== "uv_os_getpriority")
      return fail(80, "getPriority missing pid err=" + JSON.stringify({ code: e.code, info: e.info }));
  }
  try {
    setPriority(25);
    return fail(81, "setPriority out of range");
  } catch (e: any) {
    if (e.code !== "ERR_OUT_OF_RANGE") return fail(82, "setPriority range code=" + String(e.code));
  }
  try {
    setPriority(99999999, 0);
    return fail(83, "setPriority missing pid");
  } catch (e: any) {
    if (e.code !== "ERR_SYSTEM_ERROR" || e.info?.code !== "ESRCH" || e.info?.syscall !== "uv_os_setpriority")
      return fail(84, "setPriority missing pid err=" + JSON.stringify({ code: e.code, info: e.info }));
  }

  return 0;
}

export async function run(
  expectedHostname: string = "",
  expectedTotalmem: number = 0,
  expectedRelease: string = "",
): Promise<number> {
  let status = checkAssert();
  if (status !== 0) return status;
  status = checkConsole();
  if (status !== 0) return status;
  status = checkTextEncoding();
  if (status !== 0) return status;
  if (expectedHostname !== "") {
    status = checkOs(expectedHostname, expectedTotalmem, expectedRelease);
    if (status !== 0) return status;
  }
  return 42;
}
`;

const nativeSource = `
import process from "node:process";
${paritySource.replace("export async function run(", "async function runCore(")}
export async function run(): Promise<number> {
  const args = process.argv.slice(1);
  const expectedHostname = args[0] ?? "";
  const expectedTotalmem = Number(args[1] ?? "0");
  const expectedRelease = args[2] ?? "";
  const expectedTmpdir = args[3] ?? "";
  const status = await runCore(expectedHostname, expectedTotalmem, expectedRelease);
  if (status !== 42) return status;
  if (expectedTmpdir !== "" && tmpdir() !== expectedTmpdir) return 90;
  // Emit console warnings to stderr for child-process verification.
  let sink = "";
  const noop = () => {};
  const c = new Console({
    stdout: {
      write(s: string) {
        sink += s;
        return true;
      },
      on: noop,
      once: noop,
      removeListener: noop,
      listenerCount: () => 0,
    } as any,
    colorMode: false,
  });
  c.time("dup");
  c.time("dup");
  c.timeLog("never-started");
  c.timeEnd("never-started");
  c.countReset("missing-count");
  if (sink.length > 0) return 91;
  return 42;
}
`;

test("assert, console, TextEncoder/TextDecoder and os parity matches Node", async () => {
  const mod = (await import(
    "data:text/javascript," +
      encodeURIComponent(stripTypeScriptTypes(paritySource))
  )) as {
    run(hostname: string, totalmem: number, release: string): Promise<number>;
  };
  assert.equal(
    await mod.run(hostOs.hostname(), hostOs.totalmem(), hostOs.release()),
    42,
  );
});

test("assert, console, TextEncoder/TextDecoder and os parity runs natively under LLDB", () => {
  const name = "node-assert-console-text-os-parity";
  const image = sharedFixtureImage(name, [nativeSource, osModule], () =>
    prepareHostedFixture(
      nativeSource,
      name,
      [
        ["node:assert", runtime + "assert.ts"],
        ["node:console", runtime + "console.ts"],
        ["node:os", osModule],
        ["node:process", runtime + "process.ts"],
      ],
      [],
      [],
      [],
      {
        nodeEventLoop: true,
        managedBytes: 134217728,
        allocationCapacity: 1048576,
      },
    ),
  );

  const mode = process.env.TINT_BUILD_ONLY;
  if (mode === "defer-admission" || mode === "1") return;

  const previousTmpdir = process.env.TMPDIR;
  try {
    process.env.TMPDIR = "/tmp/tint-4b5-x/";
    const target = nativeFixtureTarget();
    const artifact = nativeArtifact(
      target.name,
      image,
      image + ".manifest.json",
    );
    const [result] = runNativeBatch([
      {
        artifact,
        args: [
          hostOs.hostname(),
          String(hostOs.totalmem()),
          hostOs.release(),
          "/tmp/tint-4b5-x",
        ],
      },
    ]);
    assert.ok(result);
    assert.equal(result.kind, "exited", JSON.stringify(result));
    assert.equal(result.status, 42, JSON.stringify(result));
    const stderr = result.stderr ?? "";
    assert.ok(
      stderr.includes("Warning: Label 'dup' already exists for console.time()"),
      stderr,
    );
    assert.ok(
      stderr.includes(
        "Warning: No such label 'never-started' for console.timeLog()",
      ),
      stderr,
    );
    assert.ok(
      stderr.includes(
        "Warning: No such label 'never-started' for console.timeEnd()",
      ),
      stderr,
    );
    assert.ok(
      stderr.includes("Warning: Count for 'missing-count' does not exist"),
      stderr,
    );
  } finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmpdir;
    if (process.env.TINT_KEEP_NATIVE !== "1")
      rmSync(dirname(image), { recursive: true, force: true });
  }
});
