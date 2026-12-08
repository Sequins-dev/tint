import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import {
  cleanupNativeBinary,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

function nodeOracleBinary(): string {
  if (process.env.NODE26 !== undefined) return process.env.NODE26;
  if (existsSync("/opt/homebrew/bin/node")) return "/opt/homebrew/bin/node";
  return process.execPath;
}

const parityFixtureSource = String.raw`
import {
  ChildProcess,
  exec,
  execFile,
  execFileSync,
  execSync,
  spawn,
  spawnSync,
} from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  createWriteStream,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Writable } from "node:stream";
import { promisify } from "node:util";

function fail(code: number, detail: string): number {
  console.error("FAIL[" + code + "]: " + detail);
  return code;
}

async function runMain(): Promise<number> {
  // === 1. Signal names from waitpid (SEGV, ABRT, USR1, USR2, QUIT, ALRM, BUS) ===
  {
    const signals = ["SEGV", "ABRT", "USR1", "USR2", "QUIT", "ALRM", "BUS"];
    for (let i = 0; i < signals.length; i++) {
      const sig = signals[i]!;
      const r = spawnSync("/bin/sh", ["-c", "kill -" + sig + " $$"]);
      if (r.status !== null || r.signal !== "SIG" + sig) {
        return fail(1, "spawnSync " + sig + " got status=" + r.status + " signal=" + r.signal);
      }
    }
    // Async exit/close signal name
    const p = spawn("/bin/sh", ["-c", "kill -USR1 $$"], { stdio: "ignore" });
    const [code, sig] = await once(p, "close");
    if (code !== null || sig !== "SIGUSR1" || p.signalCode !== "SIGUSR1") {
      return fail(2, "async SIGUSR1 got code=" + code + " sig=" + sig + " signalCode=" + p.signalCode);
    }
  }

  // === 2. child.kill(sig) valid signals, case-insensitivity, 0, and ERR_UNKNOWN_SIGNAL ===
  {
    for (const sig of ["SIGUSR2", "sigusr2", "SIGQUIT", "SIGUSR1", "SIGPIPE", "SIGALRM"]) {
      const p = spawn("/bin/sleep", ["5"], { stdio: "ignore" });
      const closed = once(p, "close");
      const ret = p.kill(sig);
      if (ret !== true || p.killed !== true) {
        return fail(3, "kill(" + sig + ") ret=" + ret + " killed=" + p.killed);
      }
      const [code, signal] = await closed;
      if (code !== null || signal !== sig.toUpperCase()) {
        return fail(4, "kill(" + sig + ") close got code=" + code + " signal=" + signal);
      }
    }
    // kill(0) checks existence and returns true
    {
      const p = spawn("/bin/sleep", ["5"], { stdio: "ignore" });
      if (p.kill(0) !== true) return fail(5, "kill(0) did not return true");
      const closed = once(p, "close");
      p.kill("SIGKILL");
      await closed;
    }
    // Unknown signal name & out-of-range numbers throw TypeError [ERR_UNKNOWN_SIGNAL]
    {
      const p: any = spawn("/bin/sleep", ["5"], { stdio: "ignore" });
      const invalidSignals: any[] = ["SIGFOO", 99, -1, 1.5, null];
      if (process.platform === "darwin") invalidSignals.push(32, 7);
      for (const bad of invalidSignals) {
        let caught: any;
        try {
          p.kill(bad);
        } catch (e) {
          caught = e;
        }
        if (
          !(caught instanceof TypeError) ||
          caught?.code !== "ERR_UNKNOWN_SIGNAL"
        ) {
          p.kill("SIGKILL");
          return fail(6, "kill(" + String(bad) + ") error=" + caught?.name + " " + caught?.code);
        }
      }
      const closed = once(p, "close");
      p.kill("SIGKILL");
      await closed;
    }
    // options.killSignal validation (untyped)
    {
      const badKill: any[] = [
        ["SIGFOO", "ERR_UNKNOWN_SIGNAL"],
        [99, "ERR_UNKNOWN_SIGNAL"],
        [0, "ERR_UNKNOWN_SIGNAL"],
        [{}, "ERR_INVALID_ARG_TYPE"],
      ];
      for (const [val, expectedCode] of badKill) {
        let caught: any;
        try {
          (spawnSync as any)("/bin/sh", ["-c", "exit 0"], { killSignal: val });
        } catch (e) {
          caught = e;
        }
        if (!(caught instanceof TypeError) || caught?.code !== expectedCode) {
          return fail(7, "killSignal=" + String(val) + " got " + caught?.name + " " + caught?.code);
        }
      }
    }
  }

  // === 3. Missing command: spawn error shape & non-null stdio streams, spawnSync shape ===
  {
    const p: any = spawn("tint-no-such-cmd-xyz", ["a1"]);
    if (p.pid !== undefined) return fail(8, "missing spawn pid=" + p.pid);
    if (p.stdin === null || p.stdout === null || p.stderr === null) {
      return fail(9, "missing spawn stdio streams were null");
    }
    if (
      !Array.isArray(p.stdio) ||
      p.stdio.length !== 3 ||
      p.stdio[0] !== p.stdin ||
      p.stdio[1] !== p.stdout ||
      p.stdio[2] !== p.stderr
    ) {
      return fail(10, "missing spawn child.stdio mismatch");
    }
    if (
      p.spawnfile !== "tint-no-such-cmd-xyz" ||
      JSON.stringify(p.spawnargs) !== JSON.stringify(["tint-no-such-cmd-xyz", "a1"]) ||
      p.connected !== false
    ) {
      return fail(11, "missing spawn metadata mismatch");
    }
    // Must not throw synchronously
    p.stdout.on("data", () => {});
    const events: string[] = [];
    let errObj: any;
    let closeCode: any;
    let closeSig: any;
    await new Promise<void>((resolve) => {
      p.on("error", (e: any) => {
        errObj = e;
        events.push("error:" + String(p.stdout.destroyed));
      });
      p.on("close", (c: any, s: any) => {
        closeCode = c;
        closeSig = s;
        events.push("close:" + String(p.stdout.destroyed));
        resolve();
      });
    });
    if (events.join(",") !== "error:false,close:true") {
      return fail(12, "missing spawn events=" + events.join(","));
    }
    if (
      errObj?.code !== "ENOENT" ||
      errObj?.errno !== -2 ||
      errObj?.syscall !== "spawn tint-no-such-cmd-xyz" ||
      errObj?.path !== "tint-no-such-cmd-xyz" ||
      JSON.stringify(errObj?.spawnargs) !== JSON.stringify(["a1"]) ||
      errObj?.message !== "spawn tint-no-such-cmd-xyz ENOENT"
    ) {
      return fail(13, "missing spawn error=" + JSON.stringify({
        code: errObj?.code,
        errno: errObj?.errno,
        syscall: errObj?.syscall,
        path: errObj?.path,
        spawnargs: errObj?.spawnargs,
        message: errObj?.message,
      }));
    }
    if (closeCode !== -2 || closeSig !== null || p.exitCode !== -2) {
      return fail(14, "missing spawn close=" + closeCode + "," + closeSig + " exitCode=" + p.exitCode);
    }

    // spawnSync missing command
    const rs: any = spawnSync("tint-no-such-cmd-xyz", ["q"]);
    if (
      rs.pid !== 0 ||
      rs.status !== null ||
      rs.signal !== null ||
      rs.output !== null ||
      rs.stdout !== undefined ||
      rs.stderr !== undefined ||
      !("stdout" in rs)
    ) {
      return fail(15, "missing spawnSync shape=" + JSON.stringify({
        pid: rs.pid,
        status: rs.status,
        signal: rs.signal,
        output: rs.output,
        stdout: rs.stdout,
        stderr: rs.stderr,
      }));
    }
    const se = rs.error;
    if (
      se?.code !== "ENOENT" ||
      se?.errno !== -2 ||
      se?.syscall !== "spawnSync tint-no-such-cmd-xyz" ||
      se?.path !== "tint-no-such-cmd-xyz" ||
      JSON.stringify(se?.spawnargs) !== JSON.stringify(["q"]) ||
      se?.message !== "spawnSync tint-no-such-cmd-xyz ENOENT"
    ) {
      return fail(16, "missing spawnSync error=" + JSON.stringify({
        code: se?.code,
        errno: se?.errno,
        syscall: se?.syscall,
        path: se?.path,
        spawnargs: se?.spawnargs,
        message: se?.message,
      }));
    }

    // spawnSync ETIMEDOUT & ENOBUFS error shapes
    const rt: any = spawnSync("/bin/sleep", ["2"], { timeout: 30 });
    if (
      rt.error?.code !== "ETIMEDOUT" ||
      rt.error?.syscall !== "spawnSync /bin/sleep" ||
      rt.error?.message !== "spawnSync /bin/sleep ETIMEDOUT" ||
      rt.error?.path !== "/bin/sleep" ||
      !(rt.error?.errno < 0)
    ) {
      return fail(17, "timeout error=" + JSON.stringify(rt.error));
    }
    const rb: any = spawnSync("/bin/sh", ["-c", "head -c 200 /dev/zero"], { maxBuffer: 50 });
    if (
      rb.error?.code !== "ENOBUFS" ||
      rb.error?.syscall !== "spawnSync /bin/sh" ||
      rb.error?.message !== "spawnSync /bin/sh ENOBUFS" ||
      !(rb.error?.errno < 0)
    ) {
      return fail(18, "maxBuffer error=" + JSON.stringify(rb.error));
    }
  }

  // === 4. exec / execFile error.cmd + promisify(exec/execFile) ===
  {
    const e1: any = await new Promise((resolve) =>
      exec("echo out; echo err 1>&2; exit 3", (err, stdout, stderr) =>
        resolve({ err, stdout, stderr }),
      ),
    );
    if (
      e1.err?.code !== 3 ||
      e1.err?.killed !== false ||
      e1.err?.signal !== null ||
      e1.err?.cmd !== "echo out; echo err 1>&2; exit 3" ||
      e1.stdout !== "out\n" ||
      e1.stderr !== "err\n"
    ) {
      return fail(19, "exec exit 3 mismatch=" + JSON.stringify({
        code: e1.err?.code,
        killed: e1.err?.killed,
        signal: e1.err?.signal,
        cmd: e1.err?.cmd,
        stdout: e1.stdout,
        stderr: e1.stderr,
      }));
    }

    const e2: any = await new Promise((resolve) =>
      execFile("/bin/sh", ["-c", "exit 4"], (err) => resolve(err)),
    );
    if (e2?.code !== 4 || e2?.cmd !== "/bin/sh -c exit 4") {
      return fail(20, "execFile exit 4 cmd=" + e2?.cmd);
    }

    const e3: any = await new Promise((resolve) =>
      execFile("tint-no-such-cmd-xyz", ["a1"], (err) => resolve(err)),
    );
    if (e3?.code !== "ENOENT" || e3?.cmd !== "tint-no-such-cmd-xyz a1") {
      return fail(21, "execFile missing cmd=" + e3?.cmd + " code=" + e3?.code);
    }

    const e4: any = await new Promise((resolve) =>
      exec("head -c 200 /dev/zero", { maxBuffer: 50 }, (err) => resolve(err)),
    );
    if (
      e4?.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ||
      e4?.cmd !== "head -c 200 /dev/zero"
    ) {
      return fail(22, "exec maxBuffer cmd=" + e4?.cmd + " code=" + e4?.code);
    }

    const execAsync = promisify(exec);
    const pr = await execAsync("printf hi");
    if (pr.stdout !== "hi" || pr.stderr !== "") return fail(23, "promisify(exec) ok");
    let pErr: any;
    try {
      await execAsync("printf o; printf e >&2; exit 2");
    } catch (e) {
      pErr = e;
    }
    if (pErr?.cmd !== "printf o; printf e >&2; exit 2" || pErr?.stdout !== "o" || pErr?.stderr !== "e") {
      return fail(24, "promisify(exec) err cmd=" + pErr?.cmd);
    }
  }

  // === 5. env coercion, inherited enumerable keys, NUL bytes, custom env.PATH ===
  {
    const proto = { INHERITED_KEY: "from-proto" };
    const env: any = Object.create(proto);
    env.NUM = 42;
    env.BOOL = true;
    env.UNDEF = undefined;
    env.NULLV = null;
    const out = (execFileSync as any)(
      "/bin/sh",
      ["-c", 'printf "%s|%s|%s|%s|%s" "$INHERITED_KEY" "$NUM" "$BOOL" "$UNDEF" "$NULLV"'],
      { env, encoding: "utf8" },
    );
    if (out !== "from-proto|42|true||null") {
      return fail(25, "env coerce got=" + JSON.stringify(out));
    }

    // NUL byte in env key and env value
    for (const badEnv of [{ "A\x00B": "1" }, { A: "1\x002" }]) {
      let caught: any;
      try {
        (spawnSync as any)("/bin/sh", ["-c", "exit 0"], { env: badEnv });
      } catch (e) {
        caught = e;
      }
      if (!(caught instanceof TypeError) || caught?.code !== "ERR_INVALID_ARG_VALUE") {
        return fail(26, "env NUL error=" + caught?.name + " " + caught?.code);
      }
    }

    // Custom env.PATH lookup (must search env.PATH, not parent PATH)
    const dir = mkdtempSync(join(tmpdir(), "tint-cp-path-"));
    try {
      const cmdPath = join(dir, "tint-custom-path-tool");
      writeFileSync(cmdPath, "#!/bin/sh\nprintf FOUND_IN_CUSTOM_PATH\n", { mode: 0o755 });
      const found = spawnSync("tint-custom-path-tool", [], {
        env: { PATH: dir },
        encoding: "utf8",
      });
      if (found.status !== 0 || found.stdout !== "FOUND_IN_CUSTOM_PATH") {
        return fail(27, "custom PATH found=" + JSON.stringify({ status: found.status, stdout: found.stdout, err: found.error?.code }));
      }
      // Standard command not in custom PATH must fail with ENOENT
      const missingFromPath = spawnSync("echo", ["hi"], {
        env: { PATH: dir },
        encoding: "utf8",
      });
      if (missingFromPath.error?.code !== "ENOENT") {
        return fail(28, "echo with restricted PATH should be ENOENT, got " + missingFromPath.status);
      }
      // Empty env (no PATH key) falls back to default POSIX path (/usr/bin:/bin)
      const emptyEnv = spawnSync("echo", ["hi"], { env: {}, encoding: "utf8" });
      if (emptyEnv.status !== 0 || emptyEnv.stdout !== "hi\n") {
        return fail(29, "empty env echo got status=" + emptyEnv.status + " out=" + emptyEnv.stdout);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // === 6. ChildProcess metadata fields & options (argv0, detached, windowsHide) ===
  {
    const p1 = spawn("/bin/echo", ["x"], { stdio: "ignore" });
    const c1 = once(p1, "close");
    if (
      !Array.isArray(p1.stdio) ||
      p1.stdio.length !== 3 ||
      p1.stdio[0] !== null ||
      p1.stdio[1] !== null ||
      p1.stdio[2] !== null ||
      p1.spawnfile !== "/bin/echo" ||
      JSON.stringify(p1.spawnargs) !== JSON.stringify(["/bin/echo", "x"]) ||
      p1.connected !== false
    ) {
      return fail(30, "spawn ignore fields mismatch");
    }
    await c1;

    const p2 = spawn("/bin/echo", ["x"], { argv0: "myprog", stdio: "ignore" });
    const c2 = once(p2, "close");
    if (
      p2.spawnfile !== "/bin/echo" ||
      JSON.stringify(p2.spawnargs) !== JSON.stringify(["myprog", "x"])
    ) {
      return fail(31, "spawn argv0 fields mismatch");
    }
    await c2;

    // argv0 actually changes $0 in the child
    const rArgv0 = spawnSync("/bin/sh", ["-c", 'printf %s "$0"'], {
      argv0: "custom-argv0",
      encoding: "utf8",
    });
    if (rArgv0.status !== 0 || rArgv0.stdout !== "custom-argv0") {
      return fail(32, "argv0 $0 got=" + JSON.stringify(rArgv0.stdout));
    }

    // detached: true places child in its own process group (pgid === pid)
    const rDet = spawnSync("/bin/sh", ["-c", "ps -o pid=,pgid= -p $$"], {
      detached: true,
      encoding: "utf8",
    });
    const parts = (rDet.stdout ?? "").trim().split(/\s+/);
    if (
      rDet.status !== 0 ||
      parts.length < 2 ||
      parts[0] !== parts[1] ||
      Number(parts[0]) === process.pid
    ) {
      return fail(33, "detached ps=" + JSON.stringify(rDet.stdout));
    }

    // windowsHide / windowsVerbatimArguments / serialization accepted
    const rWin = spawnSync("/bin/sh", ["-c", "printf ok"], {
      windowsHide: true,
      windowsVerbatimArguments: false,
      serialization: "json",
      encoding: "utf8",
    });
    if (rWin.status !== 0 || rWin.stdout !== "ok") return fail(34, "windowsHide failed");

    // Invalid option types throw ERR_INVALID_ARG_TYPE / ERR_OUT_OF_RANGE
    // (Node 24 threw ERR_INVALID_ARG_TYPE for non-int32 uid/gid; Node 26+ throws ERR_OUT_OF_RANGE).
    const isNode24 =
      !(process as any).versions?.tint &&
      typeof (process as any).versions?.node === "string" &&
      String((process as any).versions.node).startsWith("24.");
    const nonIntIdCode = isNode24 ? "ERR_INVALID_ARG_TYPE" : "ERR_OUT_OF_RANGE";
    for (const [opt, code] of [
      [{ detached: "bad" }, "ERR_INVALID_ARG_TYPE"],
      [{ argv0: 123 }, "ERR_INVALID_ARG_TYPE"],
      [{ windowsHide: "bad" }, "ERR_INVALID_ARG_TYPE"],
      [{ uid: "bad" }, "ERR_INVALID_ARG_TYPE"],
      [{ gid: "bad" }, "ERR_INVALID_ARG_TYPE"],
      [{ uid: 1.5 }, nonIntIdCode],
      [{ gid: 1.5 }, nonIntIdCode],
    ] as [any, string][]) {
      let caught: any;
      try {
        (spawnSync as any)("/bin/sh", ["-c", "exit 0"], opt);
      } catch (e) {
        caught = e;
      }
      if (caught?.code !== code) {
        return fail(35, "opt " + JSON.stringify(opt) + " expected " + code + " got " + caught?.code);
      }
    }
  }

  // === 7. Stdio: non-clobbering dup2, Stream with .fd, extra piped fd 3 ===
  {
    const dir = mkdtempSync(join(tmpdir(), "tint-cp-stdio-"));
    try {
      // Stream with .fd (fs.createWriteStream)
      const fStream = join(dir, "stream.txt");
      const sfd = openSync(fStream, "w+");
      const ws = createWriteStream(fStream, { fd: sfd, autoClose: false });
      const rStream = spawnSync("/bin/sh", ["-c", "printf VIA_STREAM"], {
        stdio: ["ignore", ws as any, "ignore"],
      });
      closeSync(sfd);
      if (rStream.status !== 0 || readFileSync(fStream, "utf8") !== "VIA_STREAM") {
        return fail(36, "stream stdio content=" + JSON.stringify(readFileSync(fStream, "utf8")));
      }

      // Stream without .fd throws ERR_INVALID_ARG_VALUE
      {
        const noFd = new Writable({ write(_c, _e, cb) { cb(); } });
        let caught: any;
        try {
          spawnSync("/bin/sh", ["-c", "exit 0"], { stdio: ["ignore", noFd as any, "ignore"] });
        } catch (e) {
          caught = e;
        }
        if (caught?.code !== "ERR_INVALID_ARG_VALUE") {
          return fail(37, "stream without fd got " + caught?.code);
        }
      }

      // Non-clobbering swap of two fds: child fd 1 -> fA, child fd 2 -> fB, and O_CLOEXEC cleared
      const fA = join(dir, "a.txt");
      const fB = join(dir, "b.txt");
      const fdA = openSync(fA, "w+");
      const fdB = openSync(fB, "w+");
      const rSwap = spawnSync("/bin/sh", ["-c", "printf OUT1; printf OUT2 >&2"], {
        stdio: ["ignore", fdA, fdB],
      });
      closeSync(fdA);
      closeSync(fdB);
      if (
        rSwap.status !== 0 ||
        readFileSync(fA, "utf8") !== "OUT1" ||
        readFileSync(fB, "utf8") !== "OUT2"
      ) {
        return fail(38, "fd redirect mismatch");
      }

      // Extra piped fd (index 3) in spawnSync
      const rExtra = spawnSync("/bin/sh", ["-c", "printf FD3_DATA >&3"], {
        stdio: ["ignore", "pipe", "pipe", "pipe"],
        encoding: "utf8",
      });
      if (
        rExtra.status !== 0 ||
        !Array.isArray(rExtra.output) ||
        rExtra.output.length !== 4 ||
        rExtra.output[3] !== "FD3_DATA"
      ) {
        return fail(39, "spawnSync fd3 output=" + JSON.stringify(rExtra.output));
      }

      // Extra piped fd (index 3) in async spawn
      const pExtra = spawn("/bin/sh", ["-c", "printf ASYNC_FD3 >&3"], {
        stdio: ["ignore", "pipe", "pipe", "pipe"],
      });
      if (pExtra.stdio.length !== 4 || pExtra.stdio[3] === null) {
        return fail(40, "spawn fd3 stdio len=" + pExtra.stdio.length);
      }
      let fd3Text = "";
      const readFd3 = (async () => {
        for await (const chunk of pExtra.stdio[3] as any) {
          fd3Text += chunk.toString();
        }
      })();
      const [extraCode] = await once(pExtra, "close");
      await readFd3;
      if (extraCode !== 0 || fd3Text !== "ASYNC_FD3") {
        return fail(41, "spawn fd3 code=" + extraCode + " text=" + JSON.stringify(fd3Text));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  return 42;
}

export async function run(mode: string): Promise<number> {
  if (mode === "main") return runMain();
  if (mode === "stdio-alias") {
    const r = spawnSync("/bin/sh", ["-c", "printf OUT_PIPE; printf ERR_TO_STDOUT >&2"], {
      stdio: ["ignore", "pipe", 1],
      encoding: "utf8",
    });
    if (r.status !== 0 || r.stdout !== "OUT_PIPE" || r.stderr !== null) {
      return fail(50, "stdio-alias stdout=" + JSON.stringify(r.stdout) + " stderr=" + JSON.stringify(r.stderr));
    }
    return 42;
  }
  if (mode === "execsync-stderr") {
    const out = execSync("printf SYNC_OUT; printf SYNC_ERR_FWD >&2", { encoding: "utf8" });
    return out === "SYNC_OUT" ? 42 : fail(51, "execsync-stderr out=" + JSON.stringify(out));
  }
  if (mode === "execsync-pipe") {
    const out = execSync("printf SYNC_OUT; printf SYNC_ERR_HIDDEN >&2", {
      stdio: "pipe",
      encoding: "utf8",
    });
    return out === "SYNC_OUT" ? 42 : fail(52, "execsync-pipe out=" + JSON.stringify(out));
  }
  if (mode === "execsync-fail-stderr") {
    let caught: any;
    try {
      execSync("printf FAIL_ERR_FWD >&2; exit 2", { encoding: "utf8" });
      return fail(53, "expected throw");
    } catch (e) {
      caught = e;
    }
    if (caught?.status !== 2 || caught?.stderr !== "FAIL_ERR_FWD") {
      return fail(54, "execsync-fail status=" + caught?.status + " stderr=" + JSON.stringify(caught?.stderr));
    }
    return 42;
  }
  if (mode === "tint-only") {
    // uid/gid rejected explicitly on unsupported platform
    for (const opt of [{ uid: 1000 }, { gid: 1000 }]) {
      let caught: any;
      try {
        spawnSync("/bin/sh", ["-c", "exit 0"], opt);
      } catch (e) {
        caught = e;
      }
      if (caught?.code !== "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
        return fail(60, "uid/gid opt=" + JSON.stringify(opt) + " got " + caught?.code);
      }
    }
    // 'ipc' in stdio throws ERR_INVALID_ARG_VALUE instead of being silently ignored
    let ipcErr: any;
    try {
      spawn("/bin/sh", ["-c", "exit 0"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    } catch (e) {
      ipcErr = e;
    }
    if (!(ipcErr instanceof TypeError) || ipcErr?.code !== "ERR_INVALID_ARG_VALUE") {
      return fail(61, "ipc stdio got " + ipcErr?.name + " " + ipcErr?.code);
    }
    return 42;
  }
  return 99;
}
`;

const nativeEntrySource = `
import process, { argv } from "node:process";
import { run } from "./parity.ts";
process.exitCode = await run(argv[1] ?? "main");
`;

function runNodeOracleMode(mode: string): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
} {
  const js =
    stripTypeScriptTypes(parityFixtureSource) +
    `\nprocess.exitCode = await run(${JSON.stringify(mode)});\n`;
  const result = spawnSync(
    nodeOracleBinary(),
    ["--input-type=module", "-e", js],
    {
      encoding: "utf8",
      timeout: 20000,
    },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

test("node:child_process parity fixture matches Node 26 oracle", () => {
  const main = runNodeOracleMode("main");
  assert.equal(main.status, 42, main.stderr);

  const alias = runNodeOracleMode("stdio-alias");
  assert.equal(alias.status, 42, alias.stderr);
  assert.equal(alias.stdout, "ERR_TO_STDOUT");

  const fwd = runNodeOracleMode("execsync-stderr");
  assert.equal(fwd.status, 42, fwd.stderr);
  assert.equal(fwd.stderr, "SYNC_ERR_FWD");

  const piped = runNodeOracleMode("execsync-pipe");
  assert.equal(piped.status, 42, piped.stderr);
  assert.equal(piped.stderr, "");

  const failFwd = runNodeOracleMode("execsync-fail-stderr");
  assert.equal(failFwd.status, 42, failFwd.stderr);
  assert.equal(failFwd.stderr, "FAIL_ERR_FWD");
});

test("node:child_process parity fixture runs natively under LLDB", () => {
  const osModule = nativeFixtureTarget().name.startsWith("darwin")
    ? runtime + "os-darwin.ts"
    : runtime + "os-linux.ts";
  const binary = prepareHostedFixture(
    nativeEntrySource,
    "node-child-process-parity",
    [
      ["node:process", runtime + "process-stdio.ts"],
      ["./parity.ts", "fixture:child-process-parity"],
    ],
    [
      parseFixtureModule("fixture:child-process-parity", parityFixtureSource, [
        ["node:child_process", runtime + "child-process.ts"],
        ["node:events", runtime + "events.ts"],
        ["node:fs", runtime + "fs.ts"],
        ["node:os", osModule],
        ["node:path", runtime + "path.ts"],
        ["node:process", runtime + "process-stdio.ts"],
        ["node:stream", runtime + "stream.ts"],
        ["node:util", runtime + "util.ts"],
      ]),
    ],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 2097152,
    },
  );
  try {
    runNativeSuiteCase(binary, ["main"], { expectedStatus: 42, runs: 1 });

    const aliasRes = runNativeSuiteCase(binary, ["stdio-alias"], {
      expectedStatus: 42,
      runs: 1,
    });
    if (aliasRes[0] !== undefined) {
      assert.equal(aliasRes[0].stdout, "ERR_TO_STDOUT");
    }

    const fwdRes = runNativeSuiteCase(binary, ["execsync-stderr"], {
      expectedStatus: 42,
      runs: 1,
    });
    if (fwdRes[0] !== undefined) {
      assert.equal(fwdRes[0].stderr, "SYNC_ERR_FWD");
    }

    const pipeRes = runNativeSuiteCase(binary, ["execsync-pipe"], {
      expectedStatus: 42,
      runs: 1,
    });
    if (pipeRes[0] !== undefined) {
      assert.equal(pipeRes[0].stderr, "");
    }

    const failFwdRes = runNativeSuiteCase(binary, ["execsync-fail-stderr"], {
      expectedStatus: 42,
      runs: 1,
    });
    if (failFwdRes[0] !== undefined) {
      assert.equal(failFwdRes[0].stderr, "FAIL_ERR_FWD");
    }

    runNativeSuiteCase(binary, ["tint-only"], { expectedStatus: 42, runs: 1 });
  } finally {
    cleanupNativeBinary(binary);
  }
});
