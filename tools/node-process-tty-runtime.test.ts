import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import nodeTty from "node:tty";
import {
  m3p3ProcessTtySource,
  runNodeCoreSuiteCase,
} from "./node-core-suite.ts";

interface TintTtyModule {
  WriteStream: {
    prototype: {
      getColorDepth(env?: Record<string, string | undefined>): number;
      hasColors(
        count?: unknown,
        env?: Record<string, string | undefined>,
      ): boolean;
    };
  };
}

interface TintConsoleModule {
  Console: new (options: {
    stdout: {
      write(text: string): boolean;
      isTTY?: boolean;
      hasColors?: () => boolean;
      getColorDepth?: () => number;
    };
    colorMode?: boolean | "auto";
    ignoreErrors?: boolean;
  }) => {
    log(...args: unknown[]): void;
  };
}

let cachedRuntimeModules:
  Promise<{ tty: TintTtyModule; nodeConsole: TintConsoleModule }> | undefined;

function loadTintTtyAndConsole(): Promise<{
  tty: TintTtyModule;
  nodeConsole: TintConsoleModule;
}> {
  if (cachedRuntimeModules !== undefined) return cachedRuntimeModules;
  const stubs: Record<string, string> = {
    "./posix-process.ts":
      'export const readEnvironmentText = () => ""; export const terminal = () => false; export const terminalRaw = () => 0; export const terminalSize = () => 0; export const terminalState = () => 0; export const terminalWindow = () => -1;',
    "./fs-common.ts": "export const checked = (x) => x;",
    "./descriptor-streams.ts":
      "export class DescriptorReadable {} export class DescriptorWritable {}",
    "./net-readiness.ts":
      "export const watchSignal = () => ({ unref() {}, close() {} });",
    "./readline.ts":
      "export const clearLine = () => true; export const clearScreenDown = () => true; export const cursorTo = () => true; export const moveCursor = () => true;",
    "./process-host.ts":
      'export const processArgumentAt = () => ""; export const processArgumentCount = () => 0; export const processArchitecture = () => process.arch; export const processId = () => process.pid; export const processPlatform = () => process.platform;',
    "./path-cwd.ts": "export const currentDirectory = () => process.cwd();",
    "../intrinsics/clock.ts": "export const monotonicMilliseconds = () => 0;",
  };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const stub = stubs[specifier];
      if (
        stub !== undefined &&
        context.parentURL?.includes("/packages/native-runtime/src/node/")
      ) {
        return {
          url: "data:text/javascript," + encodeURIComponent(stub),
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
  });
  cachedRuntimeModules = (async () => {
    try {
      const ttyUrl = new URL(
        "../packages/native-runtime/src/node/tty.ts",
        import.meta.url,
      ).href;
      const consoleUrl = new URL(
        "../packages/native-runtime/src/node/console.ts",
        import.meta.url,
      ).href;
      const tty = (await import(ttyUrl)) as unknown as TintTtyModule;
      const nodeConsole = (await import(
        consoleUrl
      )) as unknown as TintConsoleModule;
      return { tty, nodeConsole };
    } finally {
      hooks.deregister();
    }
  })();
  return cachedRuntimeModules;
}

test("tty getColorDepth and hasColors match Node across env cases", async () => {
  const { tty } = await loadTintTtyAndConsole();
  const tintDepth = tty.WriteStream.prototype.getColorDepth;
  const tintHasColors = tty.WriteStream.prototype.hasColors;
  const nodeDepth = nodeTty.WriteStream.prototype.getColorDepth;
  const nodeHasColors = nodeTty.WriteStream.prototype.hasColors as unknown as (
    count?: unknown,
    env?: Record<string, string | undefined>,
  ) => boolean;

  const envCases: Record<string, string | undefined>[] = [
    {},
    { TERM: "xterm" },
    { TERM: "screen" },
    { TERM: "foo" },
    { TERM: "xterm-256color" },
    { TERM: "dumb" },
    { TERM: "dumb", COLORTERM: "truecolor" },
    { TERM: "mosh" },
    { TERM: "xterm-kitty" },
    { TERM: "rxvt-unicode-24bit" },
    { TERM: "terminator" },
    { TERM: "eterm" },
    { TERM: "putty" },
    { TERM: "linux" },
    { TERM: "vt100" },
    { TERM: "vt220" },
    { TERM: "rxvt-unicode" },
    { TERM: "con80x25" },
    { TERM: "XTERM" },
    { TERM: "MOSH" },
    { TERM: "my-truecolor-term" },
    { FORCE_COLOR: "foo" },
    { FORCE_COLOR: "" },
    { FORCE_COLOR: "1" },
    { FORCE_COLOR: "true" },
    { FORCE_COLOR: "2" },
    { FORCE_COLOR: "3" },
    { FORCE_COLOR: "0" },
    { FORCE_COLOR: "false" },
    { FORCE_COLOR: "4" },
    { TMUX: "1" },
    { TF_BUILD: "1", AGENT_NAME: "agent" },
    { TF_BUILD: "1" },
    { TERM_PROGRAM: "iTerm.app", TERM_PROGRAM_VERSION: "3.4" },
    { TERM_PROGRAM: "iTerm.app", TERM_PROGRAM_VERSION: "2.9" },
    { TERM_PROGRAM: "iTerm.app" },
    { TERM_PROGRAM: "Apple_Terminal" },
    { TERM_PROGRAM: "HyperTerm" },
    { TERM_PROGRAM: "MacTerm" },
    { COLORTERM: "1" },
    { COLORTERM: "truecolor" },
    { COLORTERM: "24bit" },
    { COLORTERM: "1", TERM: "xterm-256color" },
    { CI: "1", GITHUB_ACTIONS: "true" },
    { CI: "1", GITEA_ACTIONS: "true" },
    { CI: "1", CIRCLECI: "true" },
    { CI: "1", TRAVIS: "true" },
    { CI: "1", GITLAB_CI: "true" },
    { CI: "1", APPVEYOR: "true" },
    { CI: "1", BUILDKITE: "true" },
    { CI: "1", DRONE: "true" },
    { CI: "1", CI_NAME: "codeship" },
    { CI: "1" },
    { TEAMCITY_VERSION: "9.1.0" },
    { TEAMCITY_VERSION: "9.01.0" },
    { TEAMCITY_VERSION: "10.0.0" },
    { TEAMCITY_VERSION: "9.0.0" },
    { TEAMCITY_VERSION: "8.1.0" },
    { TEAMCITY_VERSION: "" },
    { NO_COLOR: "" },
    { COLORTERM: "truecolor", NO_COLOR: "" },
    { COLORTERM: "truecolor", NO_COLOR: "1" },
    { COLORTERM: "truecolor", NODE_DISABLE_COLORS: "" },
    { COLORTERM: "truecolor", NODE_DISABLE_COLORS: "1" },
    { FORCE_COLOR: "0", NO_COLOR: "1" },
  ];

  for (const env of envCases) {
    assert.equal(
      tintDepth.call({}, env),
      nodeDepth.call({}, env),
      `getColorDepth(${JSON.stringify(env)})`,
    );
    assert.equal(
      tintHasColors.call({}, env),
      nodeHasColors.call({}, env),
      `hasColors(${JSON.stringify(env)})`,
    );
    for (const count of [2, 16, 17, 256, 257, 16777216, 16777217]) {
      assert.equal(
        tintHasColors.call({}, count, env),
        nodeHasColors.call({}, count, env),
        `hasColors(${count}, ${JSON.stringify(env)})`,
      );
    }
  }

  // Validation errors match Node's validateInteger(count, 'count', 2)
  const rangeInvalid: unknown[] = [
    1,
    0,
    -1,
    1.5,
    2.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ];
  for (const bad of rangeInvalid) {
    assert.throws(
      () => tintHasColors.call({}, bad, { COLORTERM: "truecolor" }),
      (err: unknown) =>
        err instanceof RangeError &&
        (err as { code?: unknown }).code === "ERR_OUT_OF_RANGE",
      `expected ERR_OUT_OF_RANGE for count=${String(bad)}`,
    );
  }

  const typeInvalid: unknown[] = ["x", null, true];
  for (const bad of typeInvalid) {
    assert.throws(
      () => tintHasColors.call({}, bad),
      (err: unknown) =>
        err instanceof TypeError &&
        (err as { code?: unknown }).code === "ERR_INVALID_ARG_TYPE",
      `expected ERR_INVALID_ARG_TYPE for count=${String(bad)}`,
    );
  }
  assert.throws(
    () => tintHasColors.call({}, undefined, {}),
    (err: unknown) =>
      err instanceof TypeError &&
      (err as { code?: unknown }).code === "ERR_INVALID_ARG_TYPE",
  );
});

test("tty default env tracks live process.env and Console colorMode auto", async () => {
  const { tty, nodeConsole } = await loadTintTtyAndConsole();
  const tintDepth = tty.WriteStream.prototype.getColorDepth;
  const tintHasColors = tty.WriteStream.prototype.hasColors;

  const keys = [
    "FORCE_COLOR",
    "NO_COLOR",
    "NODE_DISABLE_COLORS",
    "TERM",
    "COLORTERM",
    "TMUX",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "CI",
    "CI_NAME",
    "TF_BUILD",
    "AGENT_NAME",
    "TEAMCITY_VERSION",
  ];
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }

  const renderAuto = (mode: "hasColors" | "getColorDepth"): string => {
    let out = "";
    const stdout = {
      write(text: string) {
        out += text;
        return true;
      },
      isTTY: true,
      ...(mode === "hasColors"
        ? { hasColors: () => tintHasColors.call({}) }
        : { getColorDepth: () => tintDepth.call({}) }),
    };
    const c = new nodeConsole.Console({
      stdout,
      colorMode: "auto",
      ignoreErrors: false,
    });
    c.log(1);
    return out;
  };

  try {
    assert.equal(tintDepth.call({}), 1);
    assert.equal(tintHasColors.call({}), false);

    process.env.TERM = "xterm";
    assert.equal(tintDepth.call({}), 4);
    assert.equal(tintHasColors.call({}), true);
    assert.ok(renderAuto("hasColors").includes("\u001b["));
    assert.ok(renderAuto("getColorDepth").includes("\u001b["));

    process.env.NO_COLOR = "1";
    assert.equal(tintDepth.call({}), 1);
    assert.equal(tintHasColors.call({}), false);
    assert.equal(renderAuto("hasColors"), "1\n");
    assert.equal(renderAuto("getColorDepth"), "1\n");

    delete process.env.NO_COLOR;
    process.env.TERM = "dumb";
    assert.equal(tintDepth.call({}), 1);
    assert.equal(tintHasColors.call({}), false);
    assert.equal(renderAuto("hasColors"), "1\n");
    assert.equal(renderAuto("getColorDepth"), "1\n");

    // FORCE_COLOR overrides NO_COLOR and emits the deactivated-colors warning once.
    const warnings: string[] = [];
    const onWarning = (warning: Error) => {
      if (warning.name === "Warning" && warning.message.includes("FORCE_COLOR"))
        warnings.push(warning.message);
    };
    process.on("warning", onWarning);
    try {
      assert.equal(tintDepth.call({}, { FORCE_COLOR: "1", NO_COLOR: "1" }), 4);
      assert.equal(tintDepth.call({}, { FORCE_COLOR: "2", NO_COLOR: "1" }), 8);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("warning", onWarning);
    }
    assert.equal(warnings.length, 1);
    assert.equal(
      warnings[0],
      "The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.",
    );
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("process and terminal fixture matches Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(m3p3ProcessTtySource) +
        "\nconsole.log(await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^42\s*$/);
});

test("native process and terminal modules share streams and POSIX status", () => {
  runNodeCoreSuiteCase("m3p3-node-process-tty");
});
