import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const source = `
import fs, {readFile} from "node:fs";
import promises, {open, writeFile} from "node:fs/promises";
import {AsyncLocalStorage} from "node:async_hooks";
import {Buffer} from "node:buffer";
import {argv} from "node:process";
import {pipeline} from "node:stream/promises";
import {once} from "node:events";
function check(ok, message) { if (!ok) throw new Error(message); }
async function typedWrite(path: string): Promise<void> {
  await writeFile(path, "hé");
}
export async function run(): Promise<number> {
  const dir = fs.mkdtempSync((argv[1] ?? "/tmp") + "/tint-async-fs-");
  let stage = "identity";
  try {
    const path = dir + "/file";
    check(fs.promises === promises && (await import("node:fs/promises")).open === open, "identity");
    stage = "promise write";
    await typedWrite(path);
    const store = new AsyncLocalStorage();
    let returned = false;
    stage = "callback read";
    await new Promise((resolve, reject) => {
      store.run("submitted", () => {
        readFile(path, "utf8", (error, data) => {
          try {
            check(returned && store.getStore() === "submitted", "async callback context");
            if (error) throw error;
            check(data === "hé", "callback data");
            resolve();
          } catch (failure) { reject(failure); }
        });
      });
      returned = true;
    });
    stage = "file handle";
    const handle = await open(path, "r");
    const bytes = Buffer.alloc(4);
    const pending = handle.read(bytes, 1, 3, 0);
    const closing = handle.close();
    const result = await pending;
    check(result.bytesRead === 3 && result.buffer === bytes && bytes[1] === 104, "descriptor read");
    await closing;
    check(handle.fd === -1, "descriptor close");
    await new Promise((resolve, reject) => {
      fs.access(path, (...args) => {
        if (args[0]) reject(args[0]);
        else if (args.length !== 1) reject(new Error("status callback arity"));
        else resolve();
      });
    });
    try { await promises.readFile(path + ".missing"); return 2; }
    catch (error) { check(error.code === "ENOENT" && error.path === path + ".missing", "filesystem error"); }
    try { await promises.readFile(path, {signal: AbortSignal.abort("stop")}); return 3; }
    catch (error) { check(error.code === "ABORT_ERR" && error.cause === "stop", "abort"); }
    stage = "streams";
    const copied = dir + "/copy";
    const reader = fs.createReadStream(path, {highWaterMark: 1});
    const writer = fs.createWriteStream(copied, {highWaterMark: 1});
    const opened = [];
    reader.on("open", () => opened.push("open"));
    reader.on("ready", () => opened.push("ready"));
    await pipeline(reader, writer);
    check(await promises.readFile(copied, "utf8") === "hé", "pipe data");
    check(reader.bytesRead === 3 && writer.bytesWritten === 3, "pipe counts");
    check(opened.join(",") === "open,ready", "open order");
    let contents = "";
    for await (const chunk of fs.createReadStream(path, {encoding:"utf8", highWaterMark:1}))
      contents += chunk;
    check(contents === "hé", "streaming UTF-8 decode");
    const webHandle = await open(path, "r");
    try {
      const webReader = webHandle.readableWebStream().getReader();
      const data = await webReader.read();
      check(!data.done && Buffer.from(data.value).toString() === "hé", "Web stream");
      await webReader.cancel();
    } finally { await webHandle.close(); }
    stage = "directory";
    const directory = await promises.opendir(dir);
    let entries = 0;
    for await (const entry of directory) {
      check(entry.isFile(), "directory item");
      entries++;
    }
    check(entries === 2, "directory items");
    stage = "watchers";
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort("watch timeout"), 2000);
    try {
      const watcher = fs.watch(path, {signal:controller.signal});
      check(watcher.unref().ref() === watcher, "watcher references");
      const changed = once(watcher, "change", {signal:controller.signal});
      await promises.appendFile(path, "!");
      const [kind, name] = await changed;
      check(kind === "change" && name === "file", "file event");
      const closed = once(watcher, "close");
      watcher.close();
      await closed;
      const changes = promises.watch(dir, {signal:controller.signal});
      const next = changes.next();
      await promises.writeFile(dir + "/new", "x");
      let event = await next;
      while (!event.done && event.value.filename !== "new") event = await changes.next();
      check(!event.done && event.value.filename === "new", "promise watch event");
      await changes.return();
      const stat = new Promise((resolve, reject) => {
        const unsubscribe = () => fs.unwatchFile(path);
        controller.signal.addEventListener("abort", () => { unsubscribe(); reject(controller.signal.reason); }, {once:true});
        fs.watchFile(path, {interval: 20}, (current, previous) => {
          unsubscribe();
          if (current.size === 5 && previous.size === 4) resolve();
          else reject(new Error("stat watcher size"));
        });
      });
      await promises.appendFile(path, "?");
      await stat;
    } finally {
      clearTimeout(deadline);
      controller.abort();
    }
  } catch (error) {
    console.log(stage + ": " + String(error));
    throw error;
  } finally { fs.rmSync(dir, {recursive:true,force:true}); }
  return 42;
}
`;

test("the asynchronous filesystem fixture matches Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-fs-async-oracle-"));
  try {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        stripTypeScriptTypes(source) +
          "\nconsole.log('fixture=' + await run());",
        dir,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture=42/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native async filesystem preserves identity, context, and descriptor lifetime", () => {
  verifyHostedFixture(
    source,
    "m3p2-node-fs-async",
    [
      ["node:fs", "packages/native-runtime/src/node/fs.ts"],
      ["node:fs/promises", "packages/native-runtime/src/node/fs-promises.ts"],
      ["node:async_hooks", "packages/native-runtime/src/node/async-hooks.ts"],
      ["node:buffer", "packages/native-runtime/src/node/buffer.ts"],
      ["node:process", "packages/native-runtime/src/node/process.ts"],
      [
        "node:stream/promises",
        "packages/native-runtime/src/node/stream-promises.ts",
      ],
      ["node:events", "packages/native-runtime/src/node/events.ts"],
    ],
    [],
    [],
    [],
    {
      nodeEventLoop: true,
      onGeneralFallback(modules) {
        assert.ok(
          !modules.includes("packages/native-runtime/src/node/web-network.ts"),
          "Web networking must stay out of an async filesystem program",
        );
      },
      managedBytes: 134217728,
      allocationCapacity: 1048576,
    },
  );
});
