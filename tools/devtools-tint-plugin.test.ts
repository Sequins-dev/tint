// The DevTools bridge's Tint plugin on a Tint debug build
// (tools/devtools-fixture.ts): values as JavaScript RemoteObjects, frame
// names, heap snapshots streamed as chunks, sampling heap profiles through
// the allocation hook, and forced major collections at a safepoint.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { testNativeLaunch } from "./gate/native-launch-test.ts";
import { findLldbDap } from "./devtools/backend.ts";
import { Bridge } from "./devtools/bridge.ts";
import { DapClient, DapError } from "./devtools/dap-client.ts";
import { serveDevTools } from "./devtools/server.ts";
import { CdpTestClient } from "./devtools/test-client.ts";
import { TintPlugin, tintFrameName } from "./devtools/tint-plugin.ts";
import {
  fixtureLines,
  localScope,
  properties,
  tintSession,
  type Frame,
  type Property,
} from "./devtools-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";

const available = findLldbDap() !== undefined;
const supportedTarget = nativeFixtureTarget().arch === "aarch64";
const tintDebugSkip =
  (!available && "needs lldb-dap") ||
  (!supportedTarget &&
    "Tint debug-build DWARF inlines and heap introspection require aarch64");

const byName = (list: Property[], name: string): Property["value"] => {
  const found = list.find((property) => property.name === name);
  assert.ok(found !== undefined, name + " in " + JSON.stringify(list));
  return found.value;
};

test("Tint frame names drop module prefixes and suffixes", () => {
  assert.equal(tintFrameName("program:fixture:run [@1:value:3$255]"), "run");
  assert.equal(tintFrameName("fixture:weight"), "weight");
  assert.equal(tintFrameName("program:__tint_invoke$256"), "__tint_invoke");
  assert.equal(
    tintFrameName("packages/native-runtime/src/generational.ts:collect"),
    "collect",
  );
  assert.equal(tintFrameName("tint:process-entry"), "tint:process-entry");
  assert.equal(tintFrameName("start"), "start");
});

test("an internal heap operation waits for an inspectable stop", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let pauseRequests = 0;
  let inspectable = false;
  dap.request = async <T>(command: string): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "pause") {
      // The debugger makes the same stop inspectable without another event.
      inspectable = ++pauseRequests > 1;
      if (pauseRequests === 1)
        dap.emit("event", {
          event: "stopped",
          body: { reason: "pause", threadId: 1 },
        });
    }
    return {} as T;
  };
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      command: async () => {
        assert.ok(inspectable, "the debugger cannot read a running process");
        return "disarmed";
      },
      close: () => dap.kill(),
    },
  });
  try {
    await bridge.ready;
    assert.equal(
      await bridge.internal(
        (operation) => operation.command("tint-heap sample-stop"),
        async () => inspectable,
      ),
      "disarmed",
    );
    assert.equal(pauseRequests, 2);
    assert.equal(bridge.state(), "running");
  } finally {
    await bridge.close();
  }
});

test("internal operations use backend.inspectableStop by default", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let pauseRequests = 0;
  let inspectable = false;
  dap.request = async <T>(command: string): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "pause") {
      inspectable = ++pauseRequests > 1;
      if (pauseRequests === 1)
        dap.emit("event", {
          event: "stopped",
          body: { reason: "pause", threadId: 1 },
        });
    }
    return {} as T;
  };
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      inspectableStop: async () => inspectable,
      command: async () => {
        assert.ok(inspectable, "the debugger cannot read a running process");
        return "armed";
      },
      close: () => dap.kill(),
    },
  });
  try {
    await bridge.ready;
    assert.equal(
      await bridge.internal((operation) =>
        operation.command("tint-heap arm 1"),
      ),
      "armed",
    );
    assert.equal(pauseRequests, 2);
    assert.equal(bridge.state(), "running");
  } finally {
    await bridge.close();
  }
});

test("Debugger.resume still continues after a late continued event leaves the inferior stopped", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let stopped = false;
  let continues = 0;
  dap.request = async <T>(command: string): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "stackTrace") return { stackFrames: [] } as T;
    if (command === "continue") {
      continues++;
      stopped = false;
    }
    return {} as T;
  };
  const sent: Record<string, unknown>[] = [];
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      inspectableStop: async () => stopped,
      close: () => dap.kill(),
    },
  });
  bridge.connect({
    send: async (message) => {
      sent.push(message as Record<string, unknown>);
    },
  });
  try {
    await bridge.ready;
    await bridge.dispatch({ id: 1, method: "Runtime.enable" });
    await bridge.dispatch({ id: 2, method: "Debugger.enable" });
    stopped = true;
    dap.emit("event", {
      event: "stopped",
      body: { reason: "pause", threadId: 1 },
    });
    // Wait for presentPause to finish, then inject a stale DAP `continued`
    // while the inferior is actually still stopped.
    await new Promise((resolve) => setTimeout(resolve, 20));
    dap.emit("event", {
      event: "continued",
      body: { threadId: 1, allThreadsContinued: true },
    });
    await bridge.dispatch({ id: 3, method: "Debugger.resume" });
    assert.equal(continues, 1);
    assert.equal(stopped, false);
    // Exiting the adapter after `exited` without `terminated` still destroys
    // the execution context.
    dap.emit("event", { event: "exited", body: { exitCode: 42 } });
    dap.kill();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(bridge.exitStatus(), 42);
    assert.ok(
      sent.some(
        (message) => message.method === "Runtime.executionContextDestroyed",
      ),
    );
  } finally {
    await bridge.close();
  }
});

test("Debugger.resume retries when a stale continued event arrives before continue fails", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let stopped = false;
  let continues = 0;
  dap.request = async <T>(command: string): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "stackTrace") return { stackFrames: [] } as T;
    if (command === "continue") {
      continues++;
      if (continues === 1) {
        // A stale `continued` event arrives while the inferior is still
        // stopped, and this `continue` request subsequently fails.
        dap.emit("event:continued", { threadId: 1, allThreadsContinued: true });
        await new Promise((resolve) => setTimeout(resolve, 80));
        throw new DapError("continue", "Resume timed out.");
      }
      stopped = false;
    }
    return {} as T;
  };
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      inspectableStop: async () => stopped,
      close: () => dap.kill(),
    },
  });
  try {
    await bridge.ready;
    stopped = true;
    dap.emit("event", {
      event: "stopped",
      body: { reason: "pause", threadId: 1 },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await bridge.dispatch({ id: 1, method: "Debugger.resume" });
    assert.equal(continues, 2);
    assert.equal(stopped, false);
    assert.equal(bridge.state(), "running");
  } finally {
    await bridge.close();
  }
});

test("Debugger.resume still continues when inspectableStop fails after a late continued event", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let stopped = false;
  let continues = 0;
  let inspectCalls = 0;
  dap.request = async <T>(command: string): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "stackTrace") return { stackFrames: [] } as T;
    if (command === "continue") {
      continues++;
      stopped = false;
    }
    return {} as T;
  };
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      inspectableStop: async () => {
        if (++inspectCalls === 1) throw new Error("transient inspect error");
        return stopped;
      },
      close: () => dap.kill(),
    },
  });
  try {
    await bridge.ready;
    stopped = true;
    dap.emit("event", {
      event: "stopped",
      body: { reason: "pause", threadId: 1 },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Clear `this.pause` with a stale `continued` event while still stopped.
    dap.emit("event", {
      event: "continued",
      body: { threadId: 1, allThreadsContinued: true },
    });
    await bridge.dispatch({ id: 1, method: "Debugger.resume" });
    assert.equal(inspectCalls, 1);
    assert.equal(continues, 1);
    assert.equal(stopped, false);
    assert.equal(bridge.state(), "running");
  } finally {
    await bridge.close();
  }
});

test("internal operations retry clearing function breakpoints on cleanup failure", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let clearAttempts = 0;
  let activeBreakpoints: string[] = [];
  dap.request = async <T>(
    command: string,
    args?: Record<string, unknown>,
  ): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "pause") {
      dap.emit("event", {
        event: "stopped",
        body: { reason: "pause", threadId: 1 },
      });
    }
    if (command === "setFunctionBreakpoints") {
      const names = ((args?.breakpoints as { name: string }[]) ?? []).map(
        (entry) => entry.name,
      );
      if (names.length === 0 && ++clearAttempts === 1)
        throw new DapError("setFunctionBreakpoints", "transient failure");
      activeBreakpoints = names;
      return {
        breakpoints: names.map((_, index) => ({ id: index + 1 })),
      } as T;
    }
    return {} as T;
  };
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      inspectableStop: async () => true,
      close: () => dap.kill(),
    },
  });
  try {
    await bridge.ready;
    await bridge.internal(async (operation) => {
      const ids = await operation.setFunctionBreakpoints([
        "__tint_allocation_sample_thunk",
      ]);
      assert.deepEqual(ids, [1]);
      assert.deepEqual(activeBreakpoints, ["__tint_allocation_sample_thunk"]);
    });
    assert.equal(clearAttempts, 2);
    assert.deepEqual(activeBreakpoints, []);
  } finally {
    await bridge.close();
  }
});

test("sampling stop queued behind stopSampling does not leak Debugger.paused into collectGarbage", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let stopped = false;
  let sampleRecords = 0;
  let releaseFirstSampleContinue: (() => void) | undefined;
  let onFirstSampleContinue: (() => void) | undefined;
  const firstSampleContinue = new Promise<void>((resolve) => {
    onFirstSampleContinue = resolve;
  });
  let samplingBpId = -1;
  let thunkBpId = -1;
  let nextBpId = 1;
  let inCollect = false;

  dap.request = async <T>(
    command: string,
    args?: Record<string, unknown>,
  ): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "stackTrace") return { stackFrames: [] } as T;
    if (command === "pause") {
      stopped = true;
      dap.emit("event", {
        event: "stopped",
        body: { reason: "pause", threadId: 1 },
      });
    }
    if (command === "setFunctionBreakpoints") {
      const names = ((args?.breakpoints as { name: string }[]) ?? []).map(
        (entry) => entry.name,
      );
      samplingBpId = -1;
      thunkBpId = -1;
      const breakpoints = names.map((name) => {
        const id = nextBpId++;
        if (name === "__tint_allocation_sample") samplingBpId = id;
        if (name === "__tint_allocation_sample_thunk") thunkBpId = id;
        return { id };
      });
      return { breakpoints } as T;
    }
    if (command === "continue") {
      stopped = false;
      if (sampleRecords === 1 && releaseFirstSampleContinue === undefined) {
        await new Promise<void>((resolve) => {
          releaseFirstSampleContinue = resolve;
          onFirstSampleContinue?.();
        });
        return {} as T;
      }
      if (thunkBpId > 0) {
        queueMicrotask(() => {
          stopped = true;
          dap.emit("event", {
            event: "stopped",
            body: {
              reason: "breakpoint",
              threadId: 1,
              hitBreakpointIds: [thunkBpId],
            },
          });
        });
      }
    }
    return {} as T;
  };

  const sent: Record<string, unknown>[] = [];
  const bridge = new Bridge({
    attachPid: 1,
    plugins: [new TintPlugin()],
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      inspectableStop: async () => stopped,
      command: async (text) => {
        if (text === "tint-heap sample-record") {
          sampleRecords++;
          return "";
        }
        const out = /--out '([^']+)'/.exec(text);
        if (
          text.startsWith("tint-heap sample-stop") &&
          out?.[1] !== undefined
        ) {
          writeFileSync(
            out[1],
            JSON.stringify({
              interval: 65536,
              image: { loadAddress: 4096, path: "test", uuid: "0" },
            }) + "\n",
          );
          return "";
        }
        if (text === "tint-heap collect-begin") {
          inCollect = true;
          return "";
        }
        if (text === "tint-heap collect-end") {
          assert.ok(inCollect);
          inCollect = false;
          return "status=1 reclaimed=1024\n";
        }
        return "";
      },
      close: () => dap.kill(),
    },
  });
  bridge.connect({
    send: async (message) => {
      sent.push(message as Record<string, unknown>);
    },
  });

  try {
    await bridge.ready;
    await bridge.dispatch({ id: 1, method: "Runtime.enable" });
    await bridge.dispatch({ id: 2, method: "Debugger.enable" });
    await bridge.dispatch({
      id: 3,
      method: "HeapProfiler.startSampling",
      params: { samplingInterval: 65536 },
    });
    assert.ok(samplingBpId > 0);

    // Hit sampling stop #1; pause its `continue` request in flight.
    stopped = true;
    dap.emit("event", {
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 1,
        hitBreakpointIds: [samplingBpId],
      },
    });
    await firstSampleContinue;

    // Queue stopSampling ahead of sampling stop #2, then deliver stop #2
    // while stop #1's continue is still awaiting its DAP response.
    const stopSampling = bridge.dispatch({
      id: 4,
      method: "HeapProfiler.stopSampling",
    });
    await Promise.resolve();
    stopped = true;
    dap.emit("event", {
      event: "stopped",
      body: {
        reason: "breakpoint",
        threadId: 1,
        hitBreakpointIds: [samplingBpId],
      },
    });
    releaseFirstSampleContinue?.();
    await stopSampling;

    const mark = sent.length;
    await bridge.dispatch({ id: 5, method: "HeapProfiler.collectGarbage" });
    assert.ok(
      !sent.slice(mark).some((event) => event.method === "Debugger.paused"),
      "running collectGarbage after stopSampling must not leak Debugger.paused",
    );
    assert.equal(sampleRecords, 2, "stop #2 was recorded before stopping");
    assert.equal(bridge.state(), "running");
  } finally {
    await bridge.close();
  }
});

test("user stop queued behind an internal operation is still presented once", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  let stopped = false;
  let releaseSampleContinue: (() => void) | undefined;
  let onSampleContinue: (() => void) | undefined;
  const sampleContinue = new Promise<void>((resolve) => {
    onSampleContinue = resolve;
  });
  let samplingActive = true;

  dap.request = async <T>(command: string): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    if (command === "stackTrace") return { stackFrames: [] } as T;
    if (command === "continue") {
      stopped = false;
      if (releaseSampleContinue === undefined) {
        await new Promise<void>((resolve) => {
          releaseSampleContinue = resolve;
          onSampleContinue?.();
        });
      }
    }
    return {} as T;
  };

  const sent: Record<string, unknown>[] = [];
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      inspectableStop: async () => stopped,
      close: () => dap.kill(),
    },
  });
  bridge.addStopHandler(
    async (event) =>
      samplingActive && (event.hitBreakpointIds ?? []).includes(1),
  );
  bridge.connect({
    send: async (message) => {
      sent.push(message as Record<string, unknown>);
    },
  });

  try {
    await bridge.ready;
    await bridge.dispatch({ id: 1, method: "Runtime.enable" });
    await bridge.dispatch({ id: 2, method: "Debugger.enable" });

    // Sampling stop #1 holds the exclusive queue in resumeInternally.
    stopped = true;
    dap.emit("event", {
      event: "stopped",
      body: { reason: "breakpoint", threadId: 1, hitBreakpointIds: [1] },
    });
    await sampleContinue;

    // Queue an internal operation ahead of a user breakpoint stop.
    const internalOp = bridge.internal(async () => {
      samplingActive = false;
    });
    stopped = true;
    dap.emit("event", {
      event: "stopped",
      body: { reason: "breakpoint", threadId: 1, hitBreakpointIds: [99] },
    });
    releaseSampleContinue?.();
    await internalOp;
    await new Promise((resolve) => setTimeout(resolve, 20));

    const pauses = sent.filter((event) => event.method === "Debugger.paused");
    assert.equal(pauses.length, 1, "user breakpoint presented exactly once");
    assert.equal(stopped, true, "inferior remains paused at user breakpoint");
    assert.equal(bridge.state(), "paused");
  } finally {
    await bridge.close();
  }
});

test("tint_heap.arm keeps youngLimit below publishedYoungLimit while armed and clears sampleLimit on disarm", () => {
  const debuggerDir = fileURLToPath(new URL("./debugger", import.meta.url));
  const script = `
import struct, sys
sys.path.insert(0, sys.argv[1])
import tint_heap as core

class FakeInferior:
    def __init__(self):
        self.mem = bytearray(4096)
    def read(self, addr, length):
        return bytes(self.mem[addr:addr + length])
    def write(self, addr, data):
        self.mem[addr:addr + len(data)] = data

class FakeDescriptor:
    def __init__(self, inferior, addr, state_addr):
        self.inferior = inferior
        self.address = addr
        self.state_address = state_addr
        self.state_index = {"youngLimit": 1}
    @property
    def state(self):
        top = struct.unpack_from("<I", self.inferior.mem, self.state_address)[0]
        limit = struct.unpack_from("<I", self.inferior.mem, self.state_address + 4)[0]
        return {"youngTop": top, "youngLimit": limit}

inf = FakeInferior()
desc_addr = 0
state_addr = 256
# Initial nursery: youngTop=0, youngLimit=1 MiB (1048576).
struct.pack_into("<II", inf.mem, state_addr, 0, 1048576)
d = FakeDescriptor(inf, desc_addr, state_addr)

# Arming at 65536 stores youngLimit - 1 in sampleLimit so youngLimit stays
# strictly below publishedYoungLimit even when youngTop + interval >= 1 MiB.
core.arm(d, 65536)
assert struct.unpack_from("<Q", inf.mem, desc_addr + 24)[0] == 65536
assert struct.unpack_from("<Q", inf.mem, desc_addr + 32)[0] == 1048575
assert struct.unpack_from("<I", inf.mem, state_addr + 4)[0] == 65536

# Near the end of the nursery, clamping to sampleLimit stays below 1048576.
struct.pack_into("<I", inf.mem, state_addr, 1020000)
core.arm(d, 65536)
assert struct.unpack_from("<I", inf.mem, state_addr + 4)[0] == 1048575

# Disarming restores the aligned 1 MiB limit and clears sampleLimit to 0.
core.arm(d, 0)
assert struct.unpack_from("<Q", inf.mem, desc_addr + 24)[0] == 0
assert struct.unpack_from("<Q", inf.mem, desc_addr + 32)[0] == 0
assert struct.unpack_from("<I", inf.mem, state_addr + 4)[0] == 1048576

# Runtime grows the nursery to 8 MiB; re-arming and disarming preserves 8 MiB.
struct.pack_into("<II", inf.mem, state_addr, 2000000, 8388608)
core.arm(d, 1)
assert struct.unpack_from("<Q", inf.mem, desc_addr + 32)[0] == 8388607
assert struct.unpack_from("<I", inf.mem, state_addr + 4)[0] == 2000001
core.arm(d, 0)
assert struct.unpack_from("<Q", inf.mem, desc_addr + 32)[0] == 0
assert struct.unpack_from("<I", inf.mem, state_addr + 4)[0] == 8388608
`;
  const run = spawnSync("python3", ["-c", script, debuggerDir], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
});

test("CdpTestClient.next timeout includes bridge diagnostics and recent events", async () => {
  const dap = new DapClient(process.execPath, ["-e", "process.stdin.resume()"]);
  dap.request = async <T>(command: string): Promise<T> => {
    if (command === "attach") {
      dap.emit("event:initialized", {});
      dap.emit("event", {
        event: "thread",
        body: { reason: "started", threadId: 1 },
      });
    }
    return {} as T;
  };
  const bridge = new Bridge({
    attachPid: 1,
    backend: {
      name: "scripted adapter",
      dap,
      launchArguments: () => ({}),
      attachArguments: () => ({}),
      close: () => dap.kill(),
    },
  });
  await bridge.ready;
  const server = await serveDevTools(bridge, { port: 0 });
  const client = await CdpTestClient.connect(server.webSocketUrl, () =>
    bridge.diagnostics(),
  );
  try {
    await client.send("Runtime.enable");
    bridge.log("resume: diagnostic test marker");
    await assert.rejects(
      client.next("Runtime.executionContextDestroyed", () => true, 50, 0),
      (error: unknown) => {
        const message = String(error);
        assert.match(
          message,
          /timed out waiting for Runtime\.executionContextDestroyed/,
        );
        assert.match(
          message,
          /eventsSinceMark=\[Runtime\.executionContextCreated\]/,
        );
        assert.match(message, /state=running/);
        assert.match(message, /dapRunning=true/);
        assert.match(message, /resume: diagnostic test marker/);
        return true;
      },
    );
  } finally {
    client.close();
    await server.close();
    await bridge.close();
  }
});

testNativeLaunch(
  "Tint plugin formats strings, lists, records, Map, Set and generals",
  { skip: tintDebugSkip, timeout: 300000 },
  async (onAdmitted) => {
    const { client, url, close } = await tintSession(
      [new TintPlugin()],
      onAdmitted,
    );
    try {
      await client.send("Debugger.setBreakpointByUrl", {
        url,
        lineNumber: fixtureLines.inspect - 1,
      });
      const mark = client.events.length;
      await client.send("Runtime.runIfWaitingForDebugger");
      const paused = await client.next(
        "Debugger.paused",
        () => true,
        60000,
        mark,
      );
      const frames = paused.params.callFrames as Frame[];
      assert.equal(frames[0]?.functionName, "inspect");
      assert.equal(frames[1]?.functionName, "run");
      const locals = await properties(client, localScope(frames[0]));
      const holder = byName(locals, "holder");
      assert.equal(holder.type, "object");
      assert.equal(holder.className, "Object");
      assert.match(
        holder.description ?? "",
        /^\{items, names, numbers, index, tags, anything, note\}$/,
      );
      const fields = await properties(client, holder.objectId);
      assert.ok(
        !fields.some((field) => field.name.startsWith("__")),
        "no header",
      );
      const items = byName(fields, "items");
      assert.deepEqual(
        [items.subtype, items.className, items.description],
        ["array", "Array", "Array(3)"],
      );
      const elements = await properties(client, items.objectId);
      assert.deepEqual(
        elements.map((element) => element.name),
        ["0", "1", "2"],
      );
      const third = await properties(client, byName(elements, "2").objectId);
      assert.deepEqual(
        third.map((field) => [field.name, field.value.type, field.value.value]),
        [
          ["x", "number", 2],
          ["y", "number", 4],
          ["label", "string", "p2"],
        ],
      );
      const names = await properties(client, byName(fields, "names").objectId);
      assert.deepEqual(
        names.map((entry) => entry.value.value),
        ["alpha", "beta"],
      );
      const numbers = await properties(
        client,
        byName(fields, "numbers").objectId,
      );
      assert.deepEqual(
        numbers.map((entry) => entry.value.value),
        [1.5, 2.5, 3.5],
      );
      const index = byName(fields, "index");
      assert.deepEqual([index.subtype, index.className], ["map", "Map"]);
      const entries = await properties(client, index.objectId);
      assert.deepEqual(
        entries.map((entry) => [entry.name, entry.value.description]),
        [
          ["first", "{x, y, label}"],
          ["second", "{x, y, label}"],
        ],
      );
      const tags = byName(fields, "tags");
      assert.deepEqual([tags.subtype, tags.className], ["set", "Set"]);
      assert.deepEqual(
        (await properties(client, tags.objectId)).map(
          (entry) => entry.value.value,
        ),
        ["red", "green"],
      );
      assert.deepEqual(byName(fields, "note"), {
        type: "string",
        value: "dynamic",
      });
      // A general value holding an object expands to the object's fields.
      const anything = byName(fields, "anything");
      assert.equal(anything.description, "{x, y, label}");
      const general = await properties(client, anything.objectId);
      assert.deepEqual(
        general.map((field) => [field.name, field.value.value]),
        [
          ["x", 2],
          ["y", 4],
          ["label", "p2"],
        ],
      );
      // An opaque reference retyped from its header.
      const retained = byName(locals, "retained");
      assert.equal(retained.description, "{value, next}");
      const node = await properties(client, retained.objectId);
      assert.deepEqual(byName(node, "value"), {
        type: "number",
        value: 4999,
        description: "4999",
      });
      assert.equal(byName(node, "next").description, "{value, next}");
    } finally {
      await close();
    }
  },
);

interface Snapshot {
  snapshot: {
    meta: { node_fields: string[]; edge_fields: string[] };
    node_count: number;
    edge_count: number;
  };
  nodes: number[];
  edges: number[];
  strings: string[];
}
interface HeapNode {
  callFrame: { functionName: string; url: string; scriptId: string };
  selfSize: number;
  id: number;
  children: HeapNode[];
}

testNativeLaunch(
  "Tint plugin: heap snapshots, sampling heap profiles and collectGarbage",
  { skip: tintDebugSkip, timeout: 300000 },
  async (onAdmitted) => {
    const { client, url, session, close } = await tintSession(
      [new TintPlugin()],
      onAdmitted,
    );
    try {
      await client.send("HeapProfiler.enable");
      const inspect = await client.send<{ breakpointId: string }>(
        "Debugger.setBreakpointByUrl",
        { url, lineNumber: fixtureLines.inspect - 1 },
      );
      let mark = client.events.length;
      await client.send("Runtime.runIfWaitingForDebugger");
      await client.next("Debugger.paused", () => true, 60000, mark);

      // A snapshot while paused: streamed chunks, then the pause again.
      mark = client.events.length;
      await client.send("HeapProfiler.takeHeapSnapshot", {
        reportProgress: true,
      });
      const chunks = client.events
        .slice(mark)
        .filter((event) => event.method === "HeapProfiler.addHeapSnapshotChunk")
        .map((event) => String(event.params.chunk));
      assert.ok(chunks.length > 0);
      const progress = client.events
        .slice(mark)
        .filter(
          (event) => event.method === "HeapProfiler.reportHeapSnapshotProgress",
        );
      assert.equal(progress.at(-1)?.params.finished, true);
      const repaused = await client.next(
        "Debugger.paused",
        () => true,
        10000,
        mark,
      );
      assert.equal(
        (repaused.params.callFrames as Frame[])[0]?.functionName,
        "inspect",
      );
      const snapshot = JSON.parse(chunks.join("")) as Snapshot;
      const nodeFields = snapshot.snapshot.meta.node_fields.length;
      assert.equal(
        snapshot.nodes.length,
        snapshot.snapshot.node_count * nodeFields,
      );
      assert.equal(
        snapshot.edges.length,
        snapshot.snapshot.edge_count *
          snapshot.snapshot.meta.edge_fields.length,
      );
      let chain = 0,
        edges = 0;
      for (let at = 0; at < snapshot.nodes.length; at += nodeFields) {
        if (snapshot.strings[snapshot.nodes[at + 1] ?? 0] === "{value, next}")
          chain++;
        edges += snapshot.nodes[at + 4] ?? 0;
      }
      assert.equal(edges, snapshot.snapshot.edge_count);
      assert.equal(chain, 5000, "the retained chain, exactly");
      assert.ok(
        snapshot.strings.includes("p2") &&
          snapshot.strings.includes("(Stack roots)"),
      );
      // Root frames by source name: inspect's and run's frames (including when
      // inspect is inlined into run and formatted as `inspect (...) ← run (...)`).
      assert.ok(
        snapshot.strings.some((text) =>
          /^inspect \(fixture:\d+\)(?: ←|$)/.test(text),
        ),
        snapshot.strings.filter((text) => /fixture/.test(text)).join("\n"),
      );

      // Heap usage while paused.
      const usage = await client.send<{ usedSize: number; totalSize: number }>(
        "Runtime.getHeapUsage",
      );
      assert.ok(usage.usedSize > 120000 && usage.totalSize >= usage.usedSize);

      // Sampling heap profile across the allocation-heavy tail.
      await client.send("Debugger.removeBreakpoint", {
        breakpointId: inspect.breakpointId,
      });
      await client.send("HeapProfiler.startSampling", {
        samplingInterval: 65536,
      });
      mark = client.events.length;
      await client.send("Debugger.resume");
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const partial = await client.send<{ profile: { samples: unknown[] } }>(
        "HeapProfiler.getSamplingProfile",
      );
      assert.ok(partial.profile.samples.length > 0, "samples while running");
      const sampled = await client.send<{
        profile: {
          head: HeapNode;
          samples: { nodeId: number; size: number }[];
        };
      }>("HeapProfiler.stopSampling");
      assert.ok(
        !client.events
          .slice(mark)
          .some((event) => event.method === "Debugger.paused"),
        "sampling never pauses the frontend",
      );
      const nodes = new Map<number, HeapNode>();
      let makeChain = 0,
        total = 0;
      const walk = (node: HeapNode, inChain: boolean): void => {
        nodes.set(node.id, node);
        const here = inChain || node.callFrame.functionName === "makeChain";
        total += node.selfSize;
        if (here) makeChain += node.selfSize;
        for (const child of node.children) walk(child, here);
      };
      walk(sampled.profile.head, false);
      assert.ok(sampled.profile.samples.length > 10);
      for (const sample of sampled.profile.samples)
        assert.ok(nodes.has(sample.nodeId));
      assert.ok(
        makeChain > total * 0.9,
        `${makeChain} of ${total} in makeChain`,
      );
      const frame = [...nodes.values()].find(
        (node) => node.callFrame.functionName === "makeChain",
      );
      assert.equal(frame?.callFrame.url, url);
      assert.notEqual(frame?.callFrame.scriptId, "0");

      // A forced major collection while the tail runs: no pause shows.
      mark = client.events.length;
      await client.send("HeapProfiler.collectGarbage");
      assert.ok(
        !client.events
          .slice(mark)
          .some((event) => event.method === "Debugger.paused"),
      );
      // And while paused mid-tail: the nursery is evacuated and only live
      // data stays in the old space. Let the tail allocate after the running
      // collection above so the pause observes non-empty garbage to reclaim.
      const info = async (): Promise<{
        sampleLimit: number;
        state: { youngTop: number; youngLimit: number; oldTop: number };
      }> =>
        JSON.parse(
          (await session.bridge.command("tint-heap info --json")).trim(),
        ) as {
          sampleLimit: number;
          state: { youngTop: number; youngLimit: number; oldTop: number };
        };
      let before = {
        sampleLimit: 0,
        state: { youngTop: 0, youngLimit: 0, oldTop: 0 },
      };
      for (let attempt = 0; attempt < 10; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        mark = client.events.length;
        await client.send("Debugger.pause");
        await client.next("Debugger.paused", () => true, 30000, mark);
        before = await info();
        if (before.state.youngTop > 0) break;
        await client.send("Debugger.resume");
      }
      assert.ok(before.state.youngTop > 0, "tail allocated before pause");
      assert.equal(
        before.sampleLimit,
        0,
        "stopSampling cleared saved sampleLimit",
      );
      assert.ok(
        before.state.youngTop <= before.state.youngLimit,
        `youngTop ${before.state.youngTop} exceeds youngLimit ${before.state.youngLimit}`,
      );
      mark = client.events.length;
      await client.send("HeapProfiler.collectGarbage");
      await client.next("Debugger.paused", () => true, 10000, mark);
      const after = await info();
      assert.equal(after.sampleLimit, 0, "collectGarbage cleared sampleLimit");
      assert.equal(after.state.youngTop, 0, "nursery evacuated");
      assert.ok(
        after.state.oldTop < 1 << 20,
        `live old space ${after.state.oldTop}`,
      );
      assert.ok(
        after.state.oldTop + after.state.youngTop <
          before.state.oldTop + before.state.youngTop,
      );
      // The program still completes correctly.
      mark = client.events.length;
      await client.send("Debugger.resume");
      await client.next(
        "Runtime.executionContextDestroyed",
        () => true,
        120000,
        mark,
      );
      assert.equal(session.bridge.exitStatus(), 42);
      await assert.rejects(
        client.send("HeapProfiler.collectGarbage", {}, 5000),
        /exited/,
      );
    } finally {
      await close();
    }
  },
);
