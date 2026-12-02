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
