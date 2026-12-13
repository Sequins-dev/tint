import wtDefault, {
  BroadcastChannel,
  MessageChannel,
  MessagePort,
  SHARE_ENV,
  Worker,
  getEnvironmentData,
  isInternalThread,
  isMainThread,
  isMarkedAsUntransferable,
  locks,
  markAsUncloneable,
  markAsUntransferable,
  moveMessagePortToContext,
  parentPort,
  postMessageToThread,
  receiveMessageOnPort,
  resourceLimits,
  setEnvironmentData,
  threadId,
  threadName,
  workerData,
} from "node:worker_threads";

if (!isMainThread && workerData.mode === "noop") {
  parentPort.close();
} else if (!isMainThread && workerData.mode === "inspect-options") {
  import("node:process").then(({ default: proc }) => {
    if (workerData.mutateEnvKey) {
      proc.env[workerData.mutateEnvKey] = workerData.mutateEnvVal;
    }
    parentPort.postMessage({
      threadName,
      argvTail: proc.argv.slice(-(workerData.argvLen ?? 0)),
      execArgv: proc.execArgv,
      envVal: workerData.checkEnvKey
        ? proc.env[workerData.checkEnvKey]
        : undefined,
      numEnvVal: workerData.checkNumEnvKey
        ? proc.env[workerData.checkNumEnvKey]
        : undefined,
      limitsKeys: Object.keys(resourceLimits).sort(),
      stackSizeMb: resourceLimits.stackSizeMb,
    });
    parentPort.close();
  });
} else if (!isMainThread && workerData.mode === "stdio-echo") {
  import("node:process").then(({ default: proc }) => {
    console.log("worker-stdout-line");
    proc.stdout.write("worker-stdout-raw");
    console.error("worker-stderr-line");
    proc.stderr.write("worker-stderr-raw");
    let received = "";
    proc.stdin.setEncoding("utf8");
    proc.stdin.on("data", (chunk) => {
      received += chunk;
    });
    proc.stdin.on("end", () => {
      parentPort.postMessage(received);
      parentPort.close();
    });
  });
} else if (!isMainThread && workerData.mode === "hold-until-msg") {
  parentPort.postMessage("ready");
  parentPort.once("message", () => {
    parentPort.close();
  });
} else if (!isMainThread && workerData.mode === "drain-transferred") {
  parentPort.once("message", (port) => {
    port.on("message", (value) => {
      parentPort.postMessage("drained:" + String(value));
      port.close();
      parentPort.close();
    });
  });
} else if (!isMainThread && workerData.mode === "notify") {
  const words = new Int32Array(workerData.shared);
  Atomics.wait(words, 1, 0, 5000);
  Atomics.store(words, 2, Atomics.notify(words, 0, 1));
  Atomics.wait(words, 3, 0, 5000);
  parentPort.close();
} else if (!isMainThread && workerData.mode === "prelude-globals") {
  checkPreludeGlobals()
    .then((status) => {
      parentPort.postMessage(status);
      parentPort.close();
    })
    .catch((error) => {
      parentPort.postMessage(
        "err:" + (error && error.message ? error.message : String(error)),
      );
      parentPort.close();
    });
} else if (!isMainThread && workerData.mode === "online") {
  parentPort.postMessage("hello");
  parentPort.close();
} else if (!isMainThread && workerData.mode === "throw-typed") {
  const err = new TypeError("tt");
  err.code = "E_CUSTOM";
  err.extra = 5;
  throw err;
} else if (!isMainThread && workerData.mode === "throw-value") {
  throw 42;
} else if (!isMainThread && workerData.mode === "throw-object") {
  throw { plain: true };
} else if (!isMainThread && workerData.mode === "reject") {
  Promise.reject(new RangeError("rr"));
} else if (!isMainThread && workerData.mode === "reject-handled") {
  const p = Promise.reject(new Error("handled"));
  p.catch(() => {});
  parentPort.close();
} else if (!isMainThread && workerData.mode === "late-throw") {
  parentPort.once("message", () => {
    throw new SyntaxError("late-syntax");
  });
  parentPort.postMessage("ready");
} else if (!isMainThread && workerData.mode === "late-reject") {
  parentPort.once("message", () => {
    Promise.reject(new URIError("late-uri"));
  });
  parentPort.postMessage("ready");
} else if (!isMainThread && workerData.mode === "throw-after-close") {
  parentPort.close();
  throw new EvalError("after-close");
} else if (!isMainThread && workerData.mode === "throw-unserializable") {
  throw {
    fn() {},
    [Symbol.for("nodejs.util.inspect.custom")]() {
      throw new Error("no inspect");
    },
  };
} else if (!isMainThread && workerData.mode === "bc-fanout") {
  const bc = new BroadcastChannel(workerData.channel);
  bc.onmessage = (ev) => {
    parentPort.postMessage({
      worker: workerData.tag,
      data: ev.data,
      isEvent: ev instanceof MessageEvent,
      globalSame: globalThis.BroadcastChannel === BroadcastChannel,
    });
    bc.close();
    parentPort.close();
  };
  parentPort.postMessage("bc-ready");
} else if (!isMainThread && workerData.mode === "env-data-check") {
  const cfg = getEnvironmentData("cfg");
  const deleted = getEnvironmentData("deleted");
  if (cfg && typeof cfg === "object") cfg.mutated = true;
  setEnvironmentData("workerOnly", 123);
  parentPort.postMessage({
    tag: cfg ? cfg.tag : null,
    count: cfg ? cfg.count : -1,
    deleted,
  });
  parentPort.close();
} else if (!isMainThread && workerData.mode === "pmtt-echo") {
  import("node:process").then(({ default: proc }) => {
    const keep = setInterval(() => {}, 1000);
    proc.once("workerMessage", async (val, source) => {
      try {
        await postMessageToThread(source, {
          echoed: val.text,
          bufLen: val.buf ? val.buf.byteLength : -1,
          fromThread: threadId,
          sawSource: source,
        });
      } finally {
        clearInterval(keep);
        parentPort.close();
      }
    });
    parentPort.postMessage("pmtt-ready");
  });
} else if (!isMainThread && workerData.mode === "pmtt-throw") {
  import("node:process").then(({ default: proc }) => {
    const keep = setTimeout(() => {
      parentPort.close();
    }, 500);
    proc.once("workerMessage", () => {
      clearTimeout(keep);
      throw new Error("workerMessage-boom");
    });
    parentPort.postMessage("pmtt-throw-ready");
  });
} else if (!isMainThread && workerData.mode === "locks-contend") {
  const shared = new Int32Array(workerData.shared);
  const keep = setInterval(() => {}, 1000);
  locks
    .request(workerData.lockName, async (lock) => {
      const prev = Atomics.add(shared, 0, 1);
      if (prev !== 0) Atomics.store(shared, 1, 1); // overlap detected!
      await new Promise((r) => setTimeout(r, 25));
      Atomics.add(shared, 2, 1);
      Atomics.sub(shared, 0, 1);
      return lock.name + ":" + lock.mode;
    })
    .then((res) => {
      clearInterval(keep);
      parentPort.postMessage(res);
      parentPort.close();
    });
} else if (!isMainThread && workerData.mode === "oom-callback") {
  parentPort.on("message", (msg) => {
    if (msg === "boom") {
      parentPort.postMessage("queued-before-oom");
      const retained = [];
      for (;;) retained.push(new Array(2048).fill(1));
    }
  });
  parentPort.postMessage("ready");
} else if (!isMainThread) {
  if (workerData.mode === "error") throw new Error("worker failed");
  if (workerData.mode === "stop") {
    parentPort.postMessage("running");
    let length = 0;
    for (;;) {
      const bytes = new Uint8Array(32 + (length & 1));
      length = bytes.length;
    }
  }
  const shared = new Int32Array(workerData.shared);
  Atomics.store(shared, 0, 42);
  parentPort.postMessage({
    direct: workerData.alias === workerData.graph,
    cyclic: workerData.graph.self === workerData.graph,
    id: threadId,
    stackSizeMb: resourceLimits.stackSizeMb,
  });
  parentPort.once("message", (message) => {
    message.port.postMessage(message.buffer, [message.buffer]);
    message.port.close();
    parentPort.close();
  });
}

function once(target, event) {
  return new Promise((resolve) => target.once(event, resolve));
}

function rejectedTransfer(port, value, list) {
  try {
    port.postMessage(value, list);
    return false;
  } catch (error) {
    return error.name === "DataCloneError";
  }
}

async function verifyLocalClone() {
  const { port1, port2 } = new MessageChannel();
  try {
    if (!(port1 instanceof MessagePort) || !(port2 instanceof MessagePort))
      return 2;
    const list = [];
    list.length = 3;
    list[1] = "x";
    const sharedChild = { value: 11 };
    let gets = 0;
    const payload = {
      left: sharedChild,
      right: sharedChild,
      list,
      map: new Map([[sharedChild, list]]),
      set: new Set([sharedChild]),
      date: new Date(12345),
      expression: /ab/giu,
      error: new TypeError("bad"),
      big: 9007199254740993n,
      zero: -0,
      nan: NaN,
      get exposed() {
        gets++;
        return 21;
      },
    };
    payload.hidden = 1;
    Object.defineProperty(payload, "hidden", { enumerable: false });
    payload.self = payload;
    const unwired = new ArrayBuffer(8);
    if (!rejectedTransfer(port1, unwired, [unwired, unwired])) return 3;
    if (!rejectedTransfer(port1, () => {}, [])) return 4;
    if (!rejectedTransfer(port1, 0, [new SharedArrayBuffer(4)])) return 5;
    if (unwired.byteLength !== 8) return 6;
    const pending = once(port2, "message");
    port1.postMessage(payload, [unwired]);
    if (gets !== 1 || unwired.byteLength !== 0) return 7;
    const clone = await pending;
    if (
      clone.self !== clone ||
      clone.left !== clone.right ||
      clone.left === sharedChild ||
      clone.list.length !== 3 ||
      0 in clone.list ||
      clone.list[1] !== "x" ||
      2 in clone.list ||
      clone.map.get(clone.left) !== clone.list ||
      !clone.set.has(clone.left) ||
      clone.date.getTime() !== 12345 ||
      clone.expression.source !== "ab" ||
      clone.expression.flags !== "giu" ||
      !(clone.error instanceof TypeError) ||
      clone.error.message !== "bad" ||
      clone.big !== 9007199254740993n ||
      !Object.is(clone.zero, -0) ||
      !Number.isNaN(clone.nan) ||
      clone.exposed !== 21 ||
      "hidden" in clone
    )
      return 8;
    port2.ref();
    const closed = once(port2, "close");
    port1.close();
    await closed;
    return 42;
  } finally {
    port1.close();
    port2.close();
  }
}

async function verifyWorker(filename) {
  const graph = {};
  graph.self = graph;
  const shared = new SharedArrayBuffer(4);
  const worker = new Worker(filename, {
    workerData: { mode: "echo", graph, alias: graph, shared },
    resourceLimits: { stackSizeMb: 8 },
  });
  const { port1, port2 } = new MessageChannel();
  const childError = new Promise((resolve, reject) => {
    worker.once("error", reject);
  });
  try {
    const exit = once(worker, "exit");
    const response = await Promise.race([once(worker, "message"), childError]);
    if (
      !response.direct ||
      !response.cyclic ||
      response.id <= 0 ||
      response.id !== worker.threadId ||
      response.stackSizeMb !== 8 ||
      worker.resourceLimits.stackSizeMb !== 8 ||
      Atomics.load(new Int32Array(shared), 0) !== 42
    )
      return 9;
    const original = new Uint8Array([11, 21, 31, 41]);
    const responsePort = once(port2, "message");
    worker.postMessage({ buffer: original.buffer, port: port1 }, [
      original.buffer,
      port1,
    ]);
    if (original.byteLength !== 0) return 10;
    const returned = new Uint8Array(
      await Promise.race([responsePort, childError]),
    );
    if (returned.length !== 4 || returned[0] !== 11 || returned[3] !== 41)
      return 11;
    if ((await exit) !== 0 || worker.threadId !== -1) return 12;
    return 42;
  } finally {
    port1.close();
    port2.close();
    await worker.terminate();
  }
}

async function verifyLargeBufferClone() {
  const { port1, port2 } = new MessageChannel();
  try {
    const length = 8 * 1024 * 1024;
    const buffer = new ArrayBuffer(length, { maxByteLength: length + 8 });
    const view = new Uint8Array(buffer);
    view[0] = 11;
    view[length - 1] = 42;
    const message = once(port2, "message");
    port1.postMessage({ buffer, view });
    view[0] = 99;
    const copy = await message;
    if (
      !copy.buffer.resizable ||
      copy.buffer.maxByteLength !== length + 8 ||
      copy.view.buffer !== copy.buffer ||
      copy.view.byteLength !== length ||
      copy.view[0] !== 11 ||
      copy.view[length - 1] !== 42 ||
      buffer.byteLength !== length ||
      view[0] !== 99
    )
      return 19;
    return 42;
  } finally {
    port1.close();
    port2.close();
  }
}

async function verifyLifecycle(filename) {
  const worker = new Worker(filename, { workerData: { mode: "error" } });
  const order = [];
  worker.once("error", (error) => order.push(error.message));
  worker.once("exit", () => order.push("exit"));
  if (
    (await once(worker, "exit")) !== 1 ||
    order.join(",") !== "worker failed,exit"
  )
    return 13;

  // w.online: 'online' fires once with 0 args before any 'message' and 'exit'.
  {
    const w = new Worker(filename, { workerData: { mode: "online" } });
    const events = [];
    let onlineCount = 0;
    let onlineArgCount = -1;
    w.on("online", (...args) => {
      onlineCount++;
      onlineArgCount = args.length;
      events.push("online");
    });
    w.on("message", (m) => events.push("message:" + String(m)));
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 0 ||
      onlineCount !== 1 ||
      onlineArgCount !== 0 ||
      events.join(",") !== "online,message:hello,exit:0"
    )
      return 105;
  }

  // w.throwTyped: built-in Error subclass, name, message, stack, own props.
  {
    const w = new Worker(filename, { workerData: { mode: "throw-typed" } });
    const events = [];
    let caught = null;
    w.on("online", () => events.push("online"));
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,error,exit:1" ||
      !(caught instanceof TypeError) ||
      caught.name !== "TypeError" ||
      caught.message !== "tt" ||
      caught.code !== "E_CUSTOM" ||
      caught.extra !== 5 ||
      typeof caught.stack !== "string" ||
      !caught.stack.includes("tt")
    )
      return 106;
  }

  // w.throwValue: primitive 42 arrives as 42.
  {
    const w = new Worker(filename, { workerData: { mode: "throw-value" } });
    const events = [];
    let caught;
    w.on("online", () => events.push("online"));
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,error,exit:1" ||
      caught !== 42
    )
      return 107;
  }

  // w.throwObject: plain object arrives cloned as-is.
  {
    const w = new Worker(filename, { workerData: { mode: "throw-object" } });
    const events = [];
    let caught = null;
    w.on("online", () => events.push("online"));
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,error,exit:1" ||
      caught === null ||
      typeof caught !== "object" ||
      caught instanceof Error ||
      caught.plain !== true
    )
      return 108;
  }

  // w.reject: top-level unhandled rejection emits 'online', 'error'(RangeError), 'exit'(1).
  {
    const w = new Worker(filename, { workerData: { mode: "reject" } });
    const events = [];
    let caught = null;
    w.on("online", () => events.push("online"));
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,error,exit:1" ||
      !(caught instanceof RangeError) ||
      caught.name !== "RangeError" ||
      caught.message !== "rr" ||
      typeof caught.stack !== "string" ||
      !caught.stack.includes("rr")
    )
      return 109;
  }

  // Handled rejection does not emit 'error' and exits with code 0.
  {
    const w = new Worker(filename, { workerData: { mode: "reject-handled" } });
    const events = [];
    w.on("online", () => events.push("online"));
    w.on("error", () => events.push("error"));
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (code !== 0 || events.join(",") !== "online,exit:0") return 110;
  }

  // w.lateThrow: throw in a message handler preserves SyntaxError class & order.
  {
    const w = new Worker(filename, { workerData: { mode: "late-throw" } });
    const events = [];
    let caught = null;
    w.on("online", () => events.push("online"));
    w.on("message", (m) => {
      events.push("message:" + String(m));
      if (m === "ready") w.postMessage("go");
    });
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,message:ready,error,exit:1" ||
      !(caught instanceof SyntaxError) ||
      caught.name !== "SyntaxError" ||
      caught.message !== "late-syntax"
    )
      return 111;
  }

  // Unhandled rejection in a message handler emits 'error'(URIError) and 'exit'(1).
  {
    const w = new Worker(filename, { workerData: { mode: "late-reject" } });
    const events = [];
    let caught = null;
    w.on("online", () => events.push("online"));
    w.on("message", (m) => {
      events.push("message:" + String(m));
      if (m === "ready") w.postMessage("go");
    });
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,message:ready,error,exit:1" ||
      !(caught instanceof URIError) ||
      caught.message !== "late-uri"
    )
      return 112;
  }

  // Throw after parentPort.close() still delivers structured EvalError.
  {
    const w = new Worker(filename, {
      workerData: { mode: "throw-after-close" },
    });
    const events = [];
    let caught = null;
    w.on("online", () => events.push("online"));
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,error,exit:1" ||
      !(caught instanceof EvalError) ||
      caught.message !== "after-close"
    )
      return 113;
  }

  // Unserializable throw emits ERR_WORKER_UNSERIALIZABLE_ERROR.
  {
    const w = new Worker(filename, {
      workerData: { mode: "throw-unserializable" },
    });
    const events = [];
    let caught = null;
    w.on("online", () => events.push("online"));
    w.on("error", (e) => {
      caught = e;
      events.push("error");
    });
    const code = await new Promise((resolve) => {
      w.on("exit", (c) => {
        events.push("exit:" + String(c));
        resolve(c);
      });
    });
    if (
      code !== 1 ||
      events.join(",") !== "online,error,exit:1" ||
      !(caught instanceof Error) ||
      caught.code !== "ERR_WORKER_UNSERIALIZABLE_ERROR" ||
      caught.message !== "Serializing an uncaught exception failed"
    )
      return 114;
  }

  const running = new Worker(filename, { workerData: { mode: "stop" } });
  try {
    const childError = new Promise((resolve, reject) => {
      running.once("error", reject);
    });
    if (
      (await Promise.race([once(running, "message"), childError])) !== "running"
    )
      return 14;
    const exit = once(running, "exit");
    if ((await running.terminate()) !== 1 || (await exit) !== 1) return 15;
    return 42;
  } finally {
    await running.terminate();
  }
}

async function verifyWaitAsync(filename) {
  const shared = new SharedArrayBuffer(16);
  const words = new Int32Array(shared);
  const worker = new Worker(filename, {
    workerData: { mode: "notify", shared },
  });
  let deadline;
  try {
    const exit = once(worker, "exit");
    const wait = Atomics.waitAsync(words, 0, 0, 2147483648);
    if (!wait.async) return 16;
    const timeout = new Promise((resolve) => {
      deadline = setTimeout(() => resolve("missing wake"), 3000);
    });
    Atomics.store(words, 1, 1);
    Atomics.notify(words, 1);
    if ((await Promise.race([wait.value, timeout])) !== "ok") return 17;
    Atomics.store(words, 3, 1);
    Atomics.notify(words, 3);
    return (await exit) === 0 && Atomics.load(words, 2) === 1 ? 42 : 18;
  } finally {
    clearTimeout(deadline);
    await worker.terminate();
  }
}

async function verifyOutOfMemory(filename) {
  const worker = new Worker(filename, {
    workerData: { mode: "oom-callback" },
    resourceLimits: { maxOldGenerationSizeMb: 8 },
  });
  let deadline;
  try {
    if ((await once(worker, "message")) !== "ready") return 20;
    const order = [];
    const done = new Promise((resolve) => {
      worker.on("message", (msg) => order.push(`msg:${msg}`));
      worker.once("error", (error) =>
        order.push(`err:${error.code ?? ""}:${error.message}`),
      );
      worker.once("exit", (code) => {
        order.push(`exit:${code}`);
        resolve(code);
      });
    });
    const timeout = new Promise((resolve) => {
      deadline = setTimeout(() => resolve("timeout"), 5000);
    });
    worker.postMessage("boom");
    worker.postMessage("after-boom");
    const status = await Promise.race([done, timeout]);
    if (status !== 1) return 21;
    if (
      order.join("|") !==
      "msg:queued-before-oom|err:ERR_WORKER_OUT_OF_MEMORY:Worker terminated due to reaching memory limit: JS heap out of memory|exit:1"
    )
      return 22;
    return 42;
  } finally {
    clearTimeout(deadline);
    await worker.terminate();
  }
}

async function verifyClosedPosts(filename) {
  // 1. Both ends closed: no fault, getters run once, transfers detach/close,
  // invalid payloads/transfers still throw DataCloneError, control ops no-op.
  {
    const { port1, port2 } = new MessageChannel();
    port1.close();
    port2.close();
    port1.postMessage("after-both-closed");
    let gets = 0;
    const buf = new ArrayBuffer(16);
    const { port1: tp1, port2: tp2 } = new MessageChannel();
    tp2.ref();
    const tp2Closed = once(tp2, "close");
    try {
      port1.postMessage(
        {
          get exposed() {
            gets++;
            return 1;
          },
          buf,
          tp1,
        },
        [buf, tp1],
      );
      if (gets !== 1 || buf.byteLength !== 0) return 23;
      await tp2Closed;
    } finally {
      tp1.close();
      tp2.close();
    }
    if (!rejectedTransfer(port1, () => {}, [])) return 24;
    const dup = new ArrayBuffer(8);
    if (!rejectedTransfer(port1, dup, [dup, dup]) || dup.byteLength !== 8)
      return 25;
    if (!rejectedTransfer(port1, port1, [port1])) return 26;
    port1.start();
    port1.ref();
    port1.unref();
    if (port1.hasRef() !== false) return 27;
    if (receiveMessageOnPort(port1) !== undefined) return 28;
  }

  // 2. Peer closed and 'close' delivered: post runs getters & commits transfers.
  {
    const { port1, port2 } = new MessageChannel();
    port1.ref();
    const closed = once(port1, "close");
    port2.close();
    await closed;
    let gets = 0;
    const buf = new ArrayBuffer(16);
    const { port1: tp1, port2: tp2 } = new MessageChannel();
    tp2.ref();
    const tp2Closed = once(tp2, "close");
    try {
      port1.postMessage(
        {
          get exposed() {
            gets++;
            return 2;
          },
          buf,
          tp1,
        },
        [buf, tp1],
      );
      if (gets !== 1 || buf.byteLength !== 0) return 29;
      await tp2Closed;
    } finally {
      port1.close();
      tp1.close();
      tp2.close();
    }
  }

  // 3. Getter closes both ends mid-serialization and returns a large payload
  // that forces sink growth: must switch off the shared mailbox without fault.
  {
    const { port1, port2 } = new MessageChannel();
    let gets = 0;
    const buf = new ArrayBuffer(32);
    port1.postMessage(
      {
        get trigger() {
          gets++;
          port1.close();
          port2.close();
          return "x".repeat(65536);
        },
        buf,
      },
      [buf],
    );
    if (gets !== 1 || buf.byteLength !== 0) return 30;
  }

  // 4. Worker.postMessage after 'exit': silent no-op (no fault, no getter/detach).
  {
    const w = new Worker(filename, { workerData: { mode: "noop" } });
    const status = await once(w, "exit");
    if (status !== 0 || w.threadId !== -1) return 31;
    let gets = 0;
    const buf = new ArrayBuffer(16);
    w.postMessage("after-exit");
    w.postMessage(
      {
        get g() {
          gets++;
          return 1;
        },
        buf,
      },
      [buf],
    );
    if (gets !== 0 || buf.byteLength !== 16) return 32;
    if ((await w.terminate()) !== undefined) return 33;
  }

  // 5. Racing worker.postMessage in a loop while the worker exits on its own.
  {
    const w = new Worker(filename, { workerData: { mode: "noop" } });
    let exited = false;
    const done = once(w, "exit").then((code) => {
      exited = true;
      return code;
    });
    for (let i = 0; i < 64; i++) {
      w.postMessage({ seq: i, text: "race-" + String(i) });
      if (exited) break;
      await Promise.resolve();
    }
    if ((await done) !== 0) return 34;
    for (let i = 0; i < 8; i++) w.postMessage("post-race-" + String(i));
  }

  return 42;
}

async function verifyChannelLifecycle(filename) {
  // 1. Queued message before peer close is still readable via receiveMessageOnPort.
  {
    const { port1, port2 } = new MessageChannel();
    port1.postMessage(123);
    port1.close();
    const first = receiveMessageOnPort(port2);
    if (first === undefined || first.message !== 123) return 35;
    if (receiveMessageOnPort(port2) !== undefined) return 36;
  }

  // 2. Queued message before peer close delivers message then 'close' when watched.
  {
    const { port1, port2 } = new MessageChannel();
    const order = [];
    port1.postMessage(10);
    port1.close();
    const closed = once(port2, "close").then(() => order.push("close"));
    port2.on("message", (v) => order.push("m:" + String(v)));
    await closed;
    if (order.join(",") !== "m:10,close") return 37;
  }

  // 3. Synchronously added 'close' listener on peer after port1.close() fires;
  //    a listener added after the close phase does not.
  {
    const { port1, port2 } = new MessageChannel();
    port1.close();
    let fired = false;
    port2.on("close", () => {
      fired = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (!fired) return 38;
    // Already-closed port ignores invalid close callback argument.
    port1.close(123);
  }
  {
    const { port1, port2 } = new MessageChannel();
    port1.close();
    await new Promise((resolve) => setTimeout(resolve, 15));
    let lateFired = false;
    port2.on("close", () => {
      lateFired = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (lateFired) return 39;
  }

  // 4. Transferring a local port that already has a queued message migrates it.
  {
    const worker = new Worker(filename, {
      workerData: { mode: "drain-transferred" },
    });
    try {
      const exit = once(worker, "exit");
      const reply = once(worker, "message");
      const { port1, port2 } = new MessageChannel();
      port1.postMessage("queued-before-transfer");
      worker.postMessage(port2, [port2]);
      if ((await reply) !== "drained:queued-before-transfer") return 40;
      port1.close();
      if ((await exit) !== 0) return 41;
    } finally {
      await worker.terminate();
    }
  }

  // 5. High-volume create+close (both ends and single end) must not exhaust fds
  //    or managed heap.
  for (let i = 0; i < 10000; i++) {
    const { port1, port2 } = new MessageChannel();
    port1.on("message", () => {});
    port1.close();
    port2.close();
  }
  for (let i = 0; i < 2000; i++) {
    const { port1 } = new MessageChannel();
    port1.close();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));

  return 42;
}

async function verifyMessagePortSurface() {
  // Note: this file intentionally never references DOMException, EventTarget,
  // or MessageEvent by global name so native builds prove those intrinsics are
  // installed automatically for worker_threads programs.
  const { port1, port2 } = new MessageChannel();
  try {
    // 1. Prototype chain and surface
    const netProto = Object.getPrototypeOf(MessagePort.prototype);
    const etProto = Object.getPrototypeOf(netProto);
    if (
      netProto?.constructor?.name !== "NodeEventTarget" ||
      etProto?.constructor?.name !== "EventTarget"
    )
      return 50;
    const expectedMethods = [
      "addEventListener",
      "removeEventListener",
      "dispatchEvent",
      "on",
      "once",
      "off",
      "addListener",
      "removeListener",
      "emit",
      "listenerCount",
      "removeAllListeners",
      "eventNames",
      "setMaxListeners",
      "getMaxListeners",
    ];
    for (const name of expectedMethods) {
      if (typeof port1[name] !== "function") return 51;
    }
    if (!("onmessage" in port1) || !("onmessageerror" in port1)) return 52;
    if (port1.onmessage !== null || port1.onmessageerror !== null) return 53;

    // 2. onmessage auto-starts port and delivers MessageEvent shape
    let omEvent = null;
    const omDone = new Promise((resolve) => {
      port2.onmessage = (e) => {
        omEvent = {
          type: e.type,
          data: e.data,
          ctor: e.constructor?.name,
          origin: e.origin,
          lastEventId: e.lastEventId,
          source: e.source,
          portsLen: Array.isArray(e.ports) ? e.ports.length : -1,
          portsFrozen: Object.isFrozen(e.ports),
          targetMatch: e.target === port2,
          currentTargetMatch: e.currentTarget === port2,
        };
        resolve();
      };
    });
    port1.postMessage("om");
    await omDone;
    if (
      omEvent === null ||
      omEvent.type !== "message" ||
      omEvent.data !== "om" ||
      omEvent.ctor !== "MessageEvent" ||
      omEvent.origin !== "" ||
      omEvent.lastEventId !== "" ||
      omEvent.source !== null ||
      omEvent.portsLen !== 0 ||
      !omEvent.portsFrozen ||
      !omEvent.targetMatch ||
      !omEvent.currentTargetMatch
    )
      return 54;
    port2.onmessage = null;
    if (port2.onmessage !== null || port2.hasRef() !== false) return 55;

    // 3. onmessage with transferred ports (both in data and outside data)
    {
      const chA = new MessageChannel();
      const chB = new MessageChannel();
      let seen = null;
      const done = new Promise((resolve) => {
        port2.onmessage = (e) => {
          seen = {
            dataIsPort: e.data === e.ports[0],
            portsLen: e.ports.length,
            frozen: Object.isFrozen(e.ports),
          };
          e.ports[0].close();
          e.ports[1].close();
          resolve();
        };
      });
      port1.postMessage(chA.port1, [chA.port1, chB.port1]);
      await done;
      chA.port2.close();
      chB.port2.close();
      port2.onmessage = null;
      if (
        seen === null ||
        !seen.dataIsPort ||
        seen.portsLen !== 2 ||
        !seen.frozen
      )
        return 56;
    }

    // 4. addEventListener + on + listenerCount + eventNames + emit + maxListeners
    const aeGot = [];
    const onGot = [];
    const aeHandler = (e) =>
      aeGot.push({ type: e.type, data: e.data, ctor: e.constructor?.name });
    const onHandler = (d) => onGot.push(d);
    port2.addEventListener("message", aeHandler);
    port2.on("message", onHandler);
    if (port2.listenerCount("message") !== 2) return 57;
    if (!port2.eventNames().includes("message")) return 58;
    const bothDone = new Promise((resolve) => {
      port2.once("message", () => resolve());
    });
    port1.postMessage("ae");
    await bothDone;
    if (
      aeGot.length !== 1 ||
      aeGot[0].type !== "message" ||
      aeGot[0].data !== "ae" ||
      aeGot[0].ctor !== "MessageEvent" ||
      onGot.length !== 1 ||
      onGot[0] !== "ae"
    )
      return 59;
    port2.removeEventListener("message", aeHandler);
    if (port2.listenerCount("message") !== 1) return 60;
    port2.removeAllListeners("message");
    if (port2.listenerCount("message") !== 0) return 61;

    const customGot = [];
    port2.on("custom", (v) => customGot.push("on:" + String(v)));
    port2.addEventListener("custom", (e) =>
      customGot.push("ae:" + String(e.detail)),
    );
    if (port2.emit("custom", 77) !== true) return 62;
    if (customGot.join(",") !== "on:77,ae:77") return 63;
    if (port2.emit("none") !== false) return 64;
    if (port2.getMaxListeners() !== 10) return 65;
    if (port2.setMaxListeners(20) !== undefined) return 66;
    if (port2.getMaxListeners() !== 20) return 67;
    let badMaxOk = false;
    try {
      port2.setMaxListeners(-1);
    } catch (e) {
      badMaxOk = e instanceof RangeError && e.code === "ERR_OUT_OF_RANGE";
    }
    if (!badMaxOk) return 68;
  } finally {
    port1.close();
    port2.close();
  }

  // 5. hasRef sequence: EventEmitter style and Web style
  {
    const { port1: p1, port2: p2 } = new MessageChannel();
    try {
      const seq = [p1.hasRef()];
      const fn = () => {};
      p1.on("message", fn);
      seq.push(p1.hasRef());
      p1.unref();
      seq.push(p1.hasRef());
      p1.ref();
      seq.push(p1.hasRef());
      p1.off("message", fn);
      seq.push(p1.hasRef());
      if (seq.join(",") !== "false,true,false,true,false") return 69;

      const webSeq = [p2.hasRef()];
      p2.addEventListener("message", fn);
      webSeq.push(p2.hasRef());
      p2.removeEventListener("message", fn);
      webSeq.push(p2.hasRef());
      p2.onmessage = fn;
      webSeq.push(p2.hasRef());
      p2.onmessage = null;
      webSeq.push(p2.hasRef());
      if (webSeq.join(",") !== "false,true,false,true,false") return 70;
    } finally {
      p1.close();
      p2.close();
    }
  }

  // 6. postMessage transferList: options bag, Set iterable, null, invalid iterables
  {
    const { port1: p1, port2: p2 } = new MessageChannel();
    try {
      p1.postMessage(1, null);
      p1.postMessage(1, {});
      p1.postMessage(1, { transfer: [] });
      p1.postMessage(1, { transfer: undefined });

      const b1 = new ArrayBuffer(8);
      p1.postMessage(b1, { transfer: [b1] });
      if (b1.byteLength !== 0) return 71;

      const b2 = new ArrayBuffer(8);
      p1.postMessage(b2, new Set([b2]));
      if (b2.byteLength !== 0) return 72;

      const b3 = new ArrayBuffer(8);
      p1.postMessage(b3, { transfer: new Set([b3]) });
      if (b3.byteLength !== 0) return 73;

      let strErr = null;
      try {
        p1.postMessage(1, "abc");
      } catch (e) {
        strErr = e;
      }
      if (
        !(strErr instanceof TypeError) ||
        strErr.code !== "ERR_INVALID_ARG_TYPE" ||
        strErr.message !== "Optional transferList argument must be an iterable"
      )
        return 74;

      let optErr = null;
      try {
        p1.postMessage(1, { transfer: 123 });
      } catch (e) {
        optErr = e;
      }
      if (
        !(optErr instanceof TypeError) ||
        optErr.code !== "ERR_INVALID_ARG_TYPE" ||
        optErr.message !==
          "Optional options.transfer argument must be an iterable"
      )
        return 75;

      // 7. DataCloneError is a real DOMException (code 25) with V8 messages
      const cloneChecks = [
        [() => p1.postMessage(() => {}), "() => {} could not be cloned."],
        [() => p1.postMessage(Symbol("s")), "Symbol(s) could not be cloned."],
        [() => p1.postMessage(Symbol()), "Symbol() could not be cloned."],
        [() => p1.postMessage(1, [{}]), "Found invalid value in transferList."],
      ];
      for (let i = 0; i < cloneChecks.length; i++) {
        let caught = null;
        try {
          cloneChecks[i][0]();
        } catch (e) {
          caught = e;
        }
        if (
          caught === null ||
          caught.constructor?.name !== "DOMException" ||
          caught.name !== "DataCloneError" ||
          caught.code !== 25 ||
          caught.message !== cloneChecks[i][1]
        )
          return 76 + i;
      }

      // 8. receiveMessageOnPort bad args throw ERR_INVALID_ARG_TYPE
      for (const bad of [{}, null, undefined]) {
        let caught = null;
        try {
          receiveMessageOnPort(bad);
        } catch (e) {
          caught = e;
        }
        if (
          !(caught instanceof TypeError) ||
          caught.code !== "ERR_INVALID_ARG_TYPE" ||
          caught.message !==
            'The "port" argument must be a MessagePort instance'
        )
          return 80;
      }
    } finally {
      p1.close();
      p2.close();
    }
  }

  return 42;
}

async function checkPreludeGlobals() {
  if (
    typeof performance !== "object" ||
    performance === null ||
    typeof performance.now !== "function" ||
    !(performance.now() >= 0) ||
    typeof performance.timeOrigin !== "number" ||
    !(performance.timeOrigin > 0)
  )
    return 81;
  if (typeof MessageEvent !== "function") return 82;
  const msgEvent = new MessageEvent("message", { data: "hello" });
  if (msgEvent.type !== "message" || msgEvent.data !== "hello") return 83;
  if (typeof DOMException !== "function") return 84;
  const domErr = new DOMException("aborted", "AbortError");
  if (domErr.name !== "AbortError" || domErr.message !== "aborted") return 85;
  if (typeof EventTarget !== "function") return 86;
  const target = new EventTarget();
  let seen = 0;
  const onPing = (event) => {
    if (event.type === "ping") seen++;
  };
  target.addEventListener("ping", onPing);
  target.dispatchEvent(new Event("ping"));
  target.removeEventListener("ping", onPing);
  target.dispatchEvent(new Event("ping"));
  if (seen !== 1) return 87;
  if (typeof structuredClone !== "function") return 88;
  const cloned = structuredClone({ items: [1, 2], label: "ok" });
  if (cloned.items[1] !== 2 || cloned.label !== "ok") return 89;
  if (typeof import.meta.url !== "string" || import.meta.url.length === 0)
    return 90;
  if (typeof fetch !== "function") return 91;
  if (typeof Headers !== "function") return 92;
  const headers = new Headers({ "x-test": "42" });
  if (headers.get("x-test") !== "42") return 93;
  if (typeof Request !== "function") return 94;
  const request = new Request("https://example.com/worker");
  if (request.url !== "https://example.com/worker") return 95;
  if (typeof Response !== "function") return 96;
  if ((await new Response("worker-body").text()) !== "worker-body") return 97;
  if (typeof Blob !== "function") return 98;
  if ((await new Blob(["hi", " ", "worker"]).text()) !== "hi worker") return 99;
  // Once accessed, lazy prelude globals materialize as normal data properties.
  const blobDesc = Object.getOwnPropertyDescriptor(globalThis, "Blob");
  if (!blobDesc || blobDesc.value !== Blob || blobDesc.writable !== true)
    return 100;
  if (typeof ReadableStream !== "function") return 101;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue("chunk");
      controller.close();
    },
  });
  const reader = stream.getReader();
  const first = await reader.read();
  const second = await reader.read();
  if (first.done !== false || first.value !== "chunk" || second.done !== true)
    return 102;
  return 42;
}

async function verifyPreludeGlobals(filename) {
  const mainStatus = await checkPreludeGlobals();
  if (mainStatus !== 42) return mainStatus;
  const worker = new Worker(filename, {
    workerData: { mode: "prelude-globals" },
  });
  let deadline;
  try {
    const exit = once(worker, "exit");
    const result = await Promise.race([
      once(worker, "message"),
      new Promise((resolve) => {
        deadline = setTimeout(() => resolve("timeout"), 10000);
      }),
    ]);
    if (result !== 42) return typeof result === "number" ? result : 103;
    return (await exit) === 0 ? 42 : 104;
  } finally {
    clearTimeout(deadline);
    await worker.terminate();
  }
}

async function verifyWorkerSurfaceAndOptions(filename) {
  const {
    EventEmitter,
    errorMonitor,
    once: eventsOnce,
  } = await import("node:events");
  const { default: proc } = await import("node:process");
  const { Readable, Writable } = await import("node:stream");
  const { fileURLToPath } = await import("node:url");

  // 1. Module exports: SHARE_ENV, threadName, resourceLimits
  if (SHARE_ENV !== Symbol.for("nodejs.worker_threads.SHARE_ENV")) return 120;
  if (threadName !== "") return 121;
  if (Object.keys(resourceLimits).length !== 0) return 122;

  // 2. Worker inherits EventEmitter (prototype chain + instanceof + all methods)
  if (
    Object.getPrototypeOf(Worker.prototype) !== EventEmitter.prototype ||
    Object.getPrototypeOf(Worker) !== EventEmitter ||
    !(Worker.prototype instanceof EventEmitter)
  )
    return 123;

  // 3. Constructor validation error codes
  const badCases = [
    [() => new Worker(123), TypeError, "ERR_INVALID_ARG_TYPE"],
    [() => new Worker(""), TypeError, "ERR_WORKER_PATH"],
    [
      () => new Worker("nonexistent-bare-worker.mjs"),
      TypeError,
      "ERR_WORKER_PATH",
    ],
    [
      () => new Worker(new URL("http://example.com/worker.mjs")),
      TypeError,
      "ERR_INVALID_URL_SCHEME",
    ],
    [
      () => new Worker(filename, { name: 123 }),
      TypeError,
      "ERR_INVALID_ARG_TYPE",
    ],
    [
      () => new Worker(filename, { argv: "abc" }),
      TypeError,
      "ERR_INVALID_ARG_TYPE",
    ],
    [
      () => new Worker(filename, { execArgv: "abc" }),
      TypeError,
      "ERR_INVALID_ARG_TYPE",
    ],
    [
      () =>
        new Worker(filename, { execArgv: ["--definitely-not-a-valid-flag"] }),
      Error,
      "ERR_WORKER_INVALID_EXEC_ARGV",
    ],
    [
      () => new Worker(filename, { execArgv: ["--max-old-space-size=64"] }),
      Error,
      "ERR_WORKER_INVALID_EXEC_ARGV",
    ],
    [
      () => new Worker(filename, { env: 123 }),
      TypeError,
      "ERR_INVALID_ARG_TYPE",
    ],
    [
      () => new Worker(filename, { env: Symbol("bad") }),
      TypeError,
      "ERR_INVALID_ARG_TYPE",
    ],
  ];
  for (let i = 0; i < badCases.length; i++) {
    const [fn, ctor, code] = badCases[i];
    let caught = null;
    try {
      const w = fn();
      await w.terminate();
    } catch (e) {
      caught = e;
    }
    if (caught === null || !(caught instanceof ctor) || caught.code !== code)
      return 124 + i;
  }

  // 4. URL filename & fileURLToPath resolution
  {
    const wUrl = new Worker(new URL(import.meta.url), {
      workerData: { mode: "noop" },
      eval: false,
      trackUnmanagedFds: true,
    });
    if ((await once(wUrl, "exit")) !== 0) return 136;

    const wPath = new Worker(fileURLToPath(new URL(import.meta.url)), {
      workerData: { mode: "noop" },
      trackUnmanagedFds: false,
    });
    if ((await once(wPath, "exit")) !== 0) return 137;
  }

  // 5. EventEmitter methods, prependListener, errorMonitor, captureRejections,
  //    events.once with AbortSignal, and [kOnExit] listener removal
  {
    const w = new Worker(filename, { workerData: { mode: "hold-until-msg" } });
    const readyP = once(w, "message");
    try {
      if (!(w instanceof EventEmitter)) return 138;
      const eeMethods = [
        "on",
        "addListener",
        "once",
        "prependListener",
        "prependOnceListener",
        "off",
        "removeListener",
        "removeAllListeners",
        "emit",
        "listeners",
        "rawListeners",
        "listenerCount",
        "eventNames",
        "setMaxListeners",
        "getMaxListeners",
        "getHeapStatistics",
        "getHeapSnapshot",
        "cpuUsage",
      ];
      for (const m of eeMethods) {
        if (typeof w[m] !== "function") return 139;
      }
      if (typeof w[Symbol.asyncDispose] !== "function") return 140;
      if (
        typeof w.performance !== "object" ||
        w.performance === null ||
        typeof w.performance.eventLoopUtilization !== "function"
      )
        return 141;
      if (
        w.stdin !== null ||
        typeof w.stdout !== "object" ||
        w.stdout === null ||
        typeof w.stderr !== "object" ||
        w.stderr === null
      )
        return 142;

      // Default threadName & 4-key resourceLimits
      if (w.threadName !== "WorkerThread") return 143;
      const keys = Object.keys(w.resourceLimits).sort().join(",");
      if (
        keys !==
        "codeRangeSizeMb,maxOldGenerationSizeMb,maxYoungGenerationSizeMb,stackSizeMb"
      )
        return 144;

      // prependListener order & EventEmitter.listenerCount
      const customOrder = [];
      w.on("custom-ev", () => customOrder.push("second"));
      w.prependListener("custom-ev", () => customOrder.push("first"));
      if (EventEmitter.listenerCount(w, "custom-ev") !== 2) return 145;
      w.emit("custom-ev");
      if (customOrder.join(",") !== "first,second") return 146;

      // events.once with AbortSignal (aborted before exit)
      const ac = new AbortController();
      const abortedWait = eventsOnce(w, "exit", { signal: ac.signal });
      ac.abort();
      let abortedOk = false;
      try {
        await abortedWait;
      } catch (e) {
        abortedOk = e?.name === "AbortError" || e?.code === "ABORT_ERR";
      }
      if (!abortedOk) return 147;

      // Wait until worker is online and ready
      if ((await readyP) !== "ready") return 148;

      // performance.eventLoopUtilization(), getHeapStatistics(), cpuUsage() while running
      const elu1 = w.performance.eventLoopUtilization();
      if (
        typeof elu1.idle !== "number" ||
        typeof elu1.active !== "number" ||
        typeof elu1.utilization !== "number"
      )
        return 149;
      const elu2 = w.performance.eventLoopUtilization(elu1);
      if (typeof elu2.utilization !== "number") return 150;
      const heap = await w.getHeapStatistics();
      if (
        typeof heap !== "object" ||
        heap === null ||
        typeof heap.total_heap_size !== "number" ||
        typeof heap.used_heap_size !== "number" ||
        typeof heap.heap_size_limit !== "number" ||
        typeof heap.total_available_size !== "number"
      )
        return 151;
      const cpu1 = await w.cpuUsage();
      if (typeof cpu1.user !== "number" || typeof cpu1.system !== "number")
        return 152;
      const cpu2 = await w.cpuUsage(cpu1);
      if (typeof cpu2.user !== "number" || typeof cpu2.system !== "number")
        return 153;

      // [kOnExit]: 'message' removed before 'exit', all listeners removed after 'exit'
      w.on("message", () => {});
      let msgCountDuringExit = -1;
      w.on("exit", () => {
        msgCountDuringExit = w.listenerCount("message");
      });
      const ac2 = new AbortController();
      const exitWait = eventsOnce(w, "exit", { signal: ac2.signal });
      w.postMessage("go");
      const [exitCode] = await exitWait;
      if (exitCode !== 0 || msgCountDuringExit !== 0) return 154;
      if (w.eventNames().length !== 0) return 155;
      if (
        w.threadId !== -1 ||
        w.threadName !== null ||
        Object.keys(w.resourceLimits).length !== 0
      )
        return 156;
      const eluAfter = w.performance.eventLoopUtilization();
      if (
        eluAfter.idle !== 0 ||
        eluAfter.active !== 0 ||
        eluAfter.utilization !== 0
      )
        return 157;

      // After exit, getHeapStatistics / cpuUsage / getHeapSnapshot reject with ERR_WORKER_NOT_RUNNING
      for (const call of [
        () => w.getHeapStatistics(),
        () => w.cpuUsage(),
        () => w.getHeapSnapshot(),
      ]) {
        let errCode = "";
        try {
          await call();
        } catch (e) {
          errCode = e?.code ?? "";
        }
        if (errCode !== "ERR_WORKER_NOT_RUNNING") return 158;
      }
    } finally {
      await w.terminate();
    }
  }

  // 6. errorMonitor on Worker
  {
    const w = new Worker(filename, { workerData: { mode: "error" } });
    const seen = [];
    w.on(errorMonitor, (err) => seen.push("mon:" + err.message));
    w.on("error", (err) => seen.push("err:" + err.message));
    const code = await once(w, "exit");
    if (code !== 1 || seen.join(",") !== "mon:worker failed,err:worker failed")
      return 159;
  }

  // 7. captureRejections on Worker
  {
    const prevCapture = EventEmitter.captureRejections;
    EventEmitter.captureRejections = true;
    let w;
    try {
      w = new Worker(filename, { workerData: { mode: "hold-until-msg" } });
    } finally {
      EventEmitter.captureRejections = prevCapture;
    }
    try {
      const captured = new Promise((resolve) => {
        w.once("error", (err) => resolve(err.message));
      });
      w.once("message", async () => {
        throw new Error("async-msg-boom");
      });
      if ((await captured) !== "async-msg-boom") return 160;
      w.postMessage("go");
      if ((await once(w, "exit")) !== 0) return 161;
    } finally {
      await w.terminate();
    }
  }

  // 8. Options: name, argv, env (copy), execArgv, unknown resourceLimits key
  {
    const w = new Worker(filename, {
      name: "alpha-worker",
      argv: ["arg-one", 42],
      execArgv: ["--no-warnings"],
      env: { TINT_WORKER_ENV_KEY: "hello-env", TINT_WORKER_NUM: 7 },
      resourceLimits: { stackSizeMb: 8, unknownLimitOption: 999 },
      workerData: {
        mode: "inspect-options",
        argvLen: 2,
        checkEnvKey: "TINT_WORKER_ENV_KEY",
        checkNumEnvKey: "TINT_WORKER_NUM",
        mutateEnvKey: "TINT_ISOLATED_MUTATION",
        mutateEnvVal: "child-only",
      },
    });
    if (w.threadName !== "alpha-worker") return 162;
    const msgP = once(w, "message");
    const exitP = once(w, "exit");
    const info = await msgP;
    if ((await exitP) !== 0) return 163;
    if (
      info.threadName !== "alpha-worker" ||
      info.argvTail.join(",") !== "arg-one,42" ||
      info.execArgv.join(",") !== "--no-warnings" ||
      info.envVal !== "hello-env" ||
      info.numEnvVal !== "7" ||
      info.stackSizeMb !== 8 ||
      info.limitsKeys.join(",") !==
        "codeRangeSizeMb,maxOldGenerationSizeMb,maxYoungGenerationSizeMb,stackSizeMb" ||
      proc.env.TINT_ISOLATED_MUTATION !== undefined
    )
      return 164;
  }

  // 9. env: SHARE_ENV shares mutations with parent process.env
  {
    delete proc.env.TINT_SHARE_ENV_TEST;
    try {
      const w = new Worker(filename, {
        env: SHARE_ENV,
        workerData: {
          mode: "inspect-options",
          argvLen: 0,
          mutateEnvKey: "TINT_SHARE_ENV_TEST",
          mutateEnvVal: "shared-ok",
        },
      });
      await once(w, "exit");
      if (proc.env.TINT_SHARE_ENV_TEST !== "shared-ok") return 165;
    } finally {
      delete proc.env.TINT_SHARE_ENV_TEST;
    }
  }

  // 10. stdout / stderr / stdin: true streams
  {
    const w = new Worker(filename, {
      stdout: true,
      stderr: true,
      stdin: true,
      workerData: { mode: "stdio-echo" },
    });
    if (
      !(w.stdout instanceof Readable) ||
      !(w.stderr instanceof Readable) ||
      !(w.stdin instanceof Writable)
    )
      return 166;
    let outText = "";
    let errText = "";
    w.stdout.setEncoding("utf8");
    w.stderr.setEncoding("utf8");
    const outDone = (async () => {
      for await (const chunk of w.stdout) outText += chunk;
    })();
    const errDone = (async () => {
      for await (const chunk of w.stderr) errText += chunk;
    })();
    const msgP = once(w, "message");
    const exitP = once(w, "exit");
    w.stdin.write("ping-");
    w.stdin.end("stdin");
    const echoed = await msgP;
    if ((await exitP) !== 0) return 167;
    await Promise.all([outDone, errDone]);
    if (
      echoed !== "ping-stdin" ||
      !outText.includes("worker-stdout-line") ||
      !outText.includes("worker-stdout-raw") ||
      !errText.includes("worker-stderr-line") ||
      !errText.includes("worker-stderr-raw")
    )
      return 168;
  }

  // 11. await using (Symbol.asyncDispose)
  {
    let disposedRef = null;
    {
      await using w = new Worker(filename, {
        workerData: { mode: "hold-until-msg" },
      });
      disposedRef = w;
      if ((await once(w, "message")) !== "ready") return 169;
    }
    if (disposedRef === null || disposedRef.threadId !== -1) return 170;
  }

  return 42;
}

async function verifyMissingExportsAndGlobals(filename) {
  const { default: proc } = await import("node:process");

  // 1. All 21 named exports + default export object parity + global constructor identity
  const expectedExports = [
    "BroadcastChannel",
    "MessageChannel",
    "MessagePort",
    "SHARE_ENV",
    "Worker",
    "getEnvironmentData",
    "isInternalThread",
    "isMainThread",
    "isMarkedAsUntransferable",
    "locks",
    "markAsUncloneable",
    "markAsUntransferable",
    "moveMessagePortToContext",
    "parentPort",
    "postMessageToThread",
    "receiveMessageOnPort",
    "resourceLimits",
    "setEnvironmentData",
    "threadId",
    "threadName",
    "workerData",
  ];
  for (const name of expectedExports) {
    if (!(name in wtDefault)) return 171;
  }
  if (
    globalThis.MessageChannel !== MessageChannel ||
    globalThis.MessagePort !== MessagePort ||
    globalThis.BroadcastChannel !== BroadcastChannel ||
    isInternalThread !== false
  )
    return 172;

  // 2. BroadcastChannel fan-out to two workers + sender exclusion + closed InvalidStateError
  {
    const channelName = "tint-fanout-test";
    const sender = new BroadcastChannel(channelName);
    let senderReceived = false;
    sender.onmessage = () => {
      senderReceived = true;
    };
    const w1 = new Worker(filename, {
      workerData: { mode: "bc-fanout", channel: channelName, tag: "w1" },
    });
    const w2 = new Worker(filename, {
      workerData: { mode: "bc-fanout", channel: channelName, tag: "w2" },
    });
    try {
      const ready1 = once(w1, "message");
      const ready2 = once(w2, "message");
      const e1 = once(w1, "exit");
      const e2 = once(w2, "exit");
      const [r1, r2] = await Promise.all([ready1, ready2]);
      if (r1 !== "bc-ready" || r2 !== "bc-ready") return 173;
      const p1 = once(w1, "message");
      const p2 = once(w2, "message");
      sender.postMessage({ seq: 99, label: "fanout" });
      const [m1, m2] = await Promise.all([p1, p2]);
      await Promise.all([e1, e2]);
      if (
        senderReceived ||
        m1.worker !== "w1" ||
        m2.worker !== "w2" ||
        m1.data.seq !== 99 ||
        m2.data.seq !== 99 ||
        m1.data.label !== "fanout" ||
        m2.data.label !== "fanout" ||
        !m1.isEvent ||
        !m2.isEvent ||
        !m1.globalSame ||
        !m2.globalSame
      )
        return 174;
      // Uncloneable value throws DataCloneError synchronously
      let uncloneErr = null;
      try {
        sender.postMessage(() => {});
      } catch (e) {
        uncloneErr = e;
      }
      if (!uncloneErr || uncloneErr.name !== "DataCloneError") return 175;
      // ref/unref return this
      if (sender.unref() !== sender || sender.ref() !== sender) return 176;
      sender.close();
      // postMessage after close throws InvalidStateError
      let closedErr = null;
      try {
        sender.postMessage("after-close");
      } catch (e) {
        closedErr = e;
      }
      if (!closedErr || closedErr.name !== "InvalidStateError") return 177;
    } finally {
      sender.close();
      await w1.terminate();
      await w2.terminate();
    }
  }

  // 3. setEnvironmentData / getEnvironmentData across workers
  {
    const cfg = { tag: "env-ok", count: 7 };
    setEnvironmentData("cfg", cfg);
    setEnvironmentData("deleted", "temp");
    setEnvironmentData("deleted", undefined);
    if (
      getEnvironmentData("cfg") !== cfg ||
      getEnvironmentData("deleted") !== undefined
    )
      return 178;
    const w = new Worker(filename, {
      workerData: { mode: "env-data-check" },
    });
    try {
      const exitP = once(w, "exit");
      const msg = await once(w, "message");
      await exitP;
      if (
        msg.tag !== "env-ok" ||
        msg.count !== 7 ||
        msg.deleted !== undefined ||
        cfg.mutated === true ||
        getEnvironmentData("workerOnly") !== undefined
      )
        return 179;
    } finally {
      setEnvironmentData("cfg", undefined);
      await w.terminate();
    }
  }

  // 4. markAsUntransferable / isMarkedAsUntransferable / markAsUncloneable
  {
    const buf = new ArrayBuffer(16);
    if (isMarkedAsUntransferable(buf) || isMarkedAsUntransferable(null))
      return 180;
    markAsUntransferable(buf);
    if (!isMarkedAsUntransferable(buf)) return 181;
    const { port1, port2 } = new MessageChannel();
    try {
      let transferErr = null;
      try {
        port1.postMessage(buf, [buf]);
      } catch (e) {
        transferErr = e;
      }
      if (
        !transferErr ||
        transferErr.name !== "DataCloneError" ||
        buf.byteLength !== 16
      )
        return 182;
      let scErr = null;
      try {
        structuredClone(buf, { transfer: [buf] });
      } catch (e) {
        scErr = e;
      }
      if (!scErr || scErr.name !== "DataCloneError" || buf.byteLength !== 16)
        return 183;
      // Cloning untransferable buffer WITHOUT transfer succeeds
      const copy = structuredClone(buf);
      if (copy.byteLength !== 16 || isMarkedAsUntransferable(copy)) return 184;

      const blocked = { secret: 1 };
      markAsUncloneable(blocked);
      let ucPortErr = null;
      try {
        port1.postMessage(blocked);
      } catch (e) {
        ucPortErr = e;
      }
      if (!ucPortErr || ucPortErr.name !== "DataCloneError") return 185;
      let ucScErr = null;
      try {
        structuredClone(blocked);
      } catch (e) {
        ucScErr = e;
      }
      if (!ucScErr || ucScErr.name !== "DataCloneError") return 186;
    } finally {
      port1.close();
      port2.close();
    }
  }

  // 5. postMessageToThread + process.on('workerMessage') + ERR_WORKER_MESSAGING_*
  {
    let sameErr = null;
    try {
      await postMessageToThread(threadId, "self");
    } catch (e) {
      sameErr = e;
    }
    if (!sameErr || sameErr.code !== "ERR_WORKER_MESSAGING_SAME_THREAD")
      return 187;

    let missingErr = null;
    try {
      await postMessageToThread(999999, "nobody");
    } catch (e) {
      missingErr = e;
    }
    if (!missingErr || missingErr.code !== "ERR_WORKER_MESSAGING_FAILED")
      return 188;

    const w = new Worker(filename, { workerData: { mode: "pmtt-echo" } });
    try {
      if ((await once(w, "message")) !== "pmtt-ready") return 189;
      const exitP = once(w, "exit");
      const replyP = new Promise((resolve) => {
        proc.once("workerMessage", (val, src) => resolve({ val, src }));
      });
      const transferBuf = new ArrayBuffer(12);
      await postMessageToThread(
        w.threadId,
        { text: "direct-hi", buf: transferBuf },
        [transferBuf],
      );
      if (transferBuf.byteLength !== 0) return 190;
      const reply = await replyP;
      await exitP;
      if (
        reply.val.echoed !== "direct-hi" ||
        reply.val.bufLen !== 12 ||
        reply.val.sawSource !== 0 ||
        reply.src !== reply.val.fromThread
      )
        return 191;
    } finally {
      await w.terminate();
    }

    // Destination listener throws -> ERR_WORKER_MESSAGING_ERRORED
    const wErr = new Worker(filename, { workerData: { mode: "pmtt-throw" } });
    wErr.on("error", () => {});
    try {
      if ((await once(wErr, "message")) !== "pmtt-throw-ready") return 192;
      let destErr = null;
      try {
        await postMessageToThread(wErr.threadId, "boom", 1000);
      } catch (e) {
        destErr = e;
      }
      if (!destErr || destErr.code !== "ERR_WORKER_MESSAGING_ERRORED")
        return 193;
    } finally {
      await wErr.terminate();
    }
  }

  // 6. Web Locks API (`locks.request`, `locks.query`, cross-worker mutual exclusion, ifAvailable, steal, signal)
  {
    const q0 = await locks.query();
    if (!Array.isArray(q0.held) || !Array.isArray(q0.pending)) return 194;

    // Cross-worker mutual exclusion
    const shared = new SharedArrayBuffer(12);
    const words = new Int32Array(shared);
    const w1 = new Worker(filename, {
      workerData: { mode: "locks-contend", lockName: "mutex-a", shared },
    });
    const w2 = new Worker(filename, {
      workerData: { mode: "locks-contend", lockName: "mutex-a", shared },
    });
    try {
      const e1 = once(w1, "exit");
      const e2 = once(w2, "exit");
      const [r1, r2] = await Promise.all([
        once(w1, "message"),
        once(w2, "message"),
      ]);
      await Promise.all([e1, e2]);
      if (
        r1 !== "mutex-a:exclusive" ||
        r2 !== "mutex-a:exclusive" ||
        Atomics.load(words, 1) !== 0 ||
        Atomics.load(words, 2) !== 2
      )
        return 195;
    } finally {
      await w1.terminate();
      await w2.terminate();
    }

    // ifAvailable, steal, signal, shared, query
    let outerStepCode = 42;
    let innerRan = false;
    const heldPromise = locks.request("local-lock", async (lock) => {
      if (lock.name !== "local-lock" || lock.mode !== "exclusive") {
        outerStepCode = 196;
        return;
      }
      const q = await locks.query();
      if (!q.held.some((h) => h.name === "local-lock")) {
        outerStepCode = 197;
        return;
      }
      const avail = await locks.request(
        "local-lock",
        { ifAvailable: true },
        (l) => l,
      );
      if (avail !== null) {
        outerStepCode = 198;
        return;
      }
      // Abort a pending lock request via AbortController
      const ac = new AbortController();
      const pendingP = locks.request(
        "local-lock",
        { signal: ac.signal },
        () => {
          innerRan = true;
        },
      );
      ac.abort(new Error("cancel-lock"));
      let abortErr = null;
      try {
        await pendingP;
      } catch (e) {
        abortErr = e;
      }
      if (!abortErr || abortErr.message !== "cancel-lock" || innerRan) {
        outerStepCode = 199;
        return;
      }
      // Steal breaks held lock immediately and rejects heldPromise with AbortError
      const stolen = await locks.request(
        "local-lock",
        { steal: true },
        (l) => l.name,
      );
      if (stolen !== "local-lock") {
        outerStepCode = 200;
        return;
      }
    });
    let stealErr = null;
    try {
      await heldPromise;
    } catch (e) {
      stealErr = e;
    }
    if (outerStepCode !== 42) return outerStepCode;
    if (!stealErr || stealErr.name !== "AbortError") return 201;

    // Shared locks can overlap
    let sharedOverlap = 0;
    let maxOverlap = 0;
    await Promise.all([
      locks.request("shared-lock", { mode: "shared" }, async (l) => {
        if (l.mode !== "shared") throw new Error("bad mode");
        sharedOverlap++;
        if (sharedOverlap > maxOverlap) maxOverlap = sharedOverlap;
        await new Promise((r) => setTimeout(r, 20));
        sharedOverlap--;
      }),
      locks.request("shared-lock", { mode: "shared" }, async (l) => {
        if (l.mode !== "shared") throw new Error("bad mode");
        sharedOverlap++;
        if (sharedOverlap > maxOverlap) maxOverlap = sharedOverlap;
        await new Promise((r) => setTimeout(r, 20));
        sharedOverlap--;
      }),
    ]);
    if (maxOverlap < 2) return 202;
  }

  // 7. moveMessagePortToContext argument validation
  {
    const { port1, port2 } = new MessageChannel();
    try {
      let badPortErr = null;
      try {
        moveMessagePortToContext({}, {});
      } catch (e) {
        badPortErr = e;
      }
      if (!badPortErr || badPortErr.code !== "ERR_INVALID_ARG_TYPE") return 203;
      let badCtxErr = null;
      try {
        moveMessagePortToContext(port1, {});
      } catch (e) {
        badCtxErr = e;
      }
      if (!badCtxErr || badCtxErr.code !== "ERR_INVALID_ARG_TYPE") return 204;
    } finally {
      port1.close();
      port2.close();
    }
  }

  return 42;
}

/** Hosts give Worker the module designation for this same source. */
export async function run(filename) {
  if (
    !isMainThread ||
    threadId !== 0 ||
    parentPort !== null ||
    workerData !== null
  )
    return 1;
  const local = await verifyLocalClone();
  if (local !== 42) return local;
  const portSurface = await verifyMessagePortSurface();
  if (portSurface !== 42) return portSurface;
  const large = await verifyLargeBufferClone();
  if (large !== 42) return large;
  const worker = await verifyWorker(filename);
  if (worker !== 42) return worker;
  const surfaceAndOptions = await verifyWorkerSurfaceAndOptions(filename);
  if (surfaceAndOptions !== 42) return surfaceAndOptions;
  const missingExportsAndGlobals =
    await verifyMissingExportsAndGlobals(filename);
  if (missingExportsAndGlobals !== 42) return missingExportsAndGlobals;
  const lifecycle = await verifyLifecycle(filename);
  if (lifecycle !== 42) return lifecycle;
  const closed = await verifyClosedPosts(filename);
  if (closed !== 42) return closed;
  const channelLifecycle = await verifyChannelLifecycle(filename);
  if (channelLifecycle !== 42) return channelLifecycle;
  const wait = await verifyWaitAsync(filename);
  if (wait !== 42) return wait;
  const preludes = await verifyPreludeGlobals(filename);
  return preludes === 42 ? verifyOutOfMemory(filename) : preludes;
}
