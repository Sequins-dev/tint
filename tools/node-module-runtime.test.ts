import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const source = `
import mod, { builtinModules, isBuiltin, registerHooks, SourceMap, setSourceMapsSupport, getSourceMapsSupport, constants } from "node:module";
import { parse as parseQuery } from "node:querystring";

function expect(actual, expected) {
  if (!Object.is(actual, expected))
    throw new Error("Expected " + String(expected) + ", got " + String(actual));
}
export async function run(): Promise<number> {
  const tint = builtinModules.includes("node:module");
  expect(isBuiltin("node:module"), true);
  expect(isBuiltin("node:not-a-real-module"), false);
  expect(mod.SourceMap, SourceMap);
  expect((await import("node:module")).registerHooks, registerHooks);
  if (tint) {
    expect(builtinModules.every(name => name.startsWith("node:")), true);
    expect(isBuiltin("querystring"), false);
    expect(isBuiltin("node:querystring"), true);
    expect(mod.createRequire, undefined);
    try { mod.register("file:///async-loader.mjs", { data: {} }); return 7; }
    catch (error) { expect(error.code, "ERR_METHOD_NOT_IMPLEMENTED"); }
  }

  const order: string[] = [];
  const first = registerHooks({
    resolve(specifier, context, nextResolve) {
      order.push("resolve:" + specifier);
      return nextResolve(specifier === "example:query" ? "node:querystring" : specifier, context);
    },
    load(url, context, nextLoad) {
      order.push("load:" + url);
      expect(context.format, undefined);
      const result = nextLoad(url, context);
      expect(result.format, "builtin");
      return result;
    },
  });
  const second = registerHooks({
    resolve(specifier, context, nextResolve) {
      order.push("second:" + specifier);
      expect(context.parentURL.startsWith("file:"), true);
      return nextResolve(specifier);
    },
    load(url, context, nextLoad) {
      order.push("outer-load:" + url);
      return nextLoad(url, context);
    },
  });
  const redirected = await import("example:query");
  expect(redirected.parse, parseQuery);
  expect(order.slice(0, 2).join(","), "second:example:query,resolve:example:query");
  order.length = 0;
  expect(typeof (await import("node:string_decoder")).StringDecoder, "function");
  expect(order.join(","), "second:node:string_decoder,resolve:node:string_decoder,outer-load:node:string_decoder,load:node:string_decoder");
  second.deregister();
  second.deregister();
  order.length = 0;
  expect(await import("example:query"), redirected);
  expect(order[0], "resolve:example:query");
  first.deregister();
  order.length = 0;
  expect(await import("node:querystring"), redirected);
  expect(order.length, 0);

  try { registerHooks({ resolve: 42 }); return 2; }
  catch (error) { expect(error.code, "ERR_INVALID_ARG_TYPE"); }
  const interrupted = registerHooks({ resolve() { return { url:"node:querystring" }; } });
  try { await import("example:query"); return 3; }
  catch (error) { expect(error.code, "ERR_INVALID_RETURN_PROPERTY_VALUE"); }
  finally { interrupted.deregister(); }
  const redirectedAgain = registerHooks({
    resolve() { return { url:"node:querystring", format:"builtin", shortCircuit:true }; },
  });
  expect(await import("example:query"), redirected);
  redirectedAgain.deregister();
  const changed = registerHooks({ resolve(_specifier, context, nextResolve) { return nextResolve("node:string_decoder", context); } });
  expect(typeof (await import("example:query")).StringDecoder, "function");
  changed.deregister();
  if (tint) {
    const badFormat = registerHooks({ resolve() { return {url:"node:querystring", format:"commonjs", shortCircuit:true}; } });
    try { await import("example:query"); return 8; }
    catch (error) { expect(error.code, "ERR_UNKNOWN_MODULE_FORMAT"); }
    finally { badFormat.deregister(); }

    const replacement = registerHooks({
      load() { return {format:"module", source:"export default -1", shortCircuit:true}; },
    });
    try { await import("./captured-fixture.mjs"); return 9; }
    catch (error) { expect(error.code, "ERR_METHOD_NOT_IMPLEMENTED"); }
    finally { replacement.deregister(); }
    let loads = 0;
    const local = registerHooks({
      resolve(specifier, context, nextResolve) {
        return nextResolve(specifier === "example:local" ? "./captured-fixture.mjs" : specifier, context);
      },
      load(url, context, nextLoad) {
        loads++;
        expect(url.startsWith("file:"), true);
        const result = nextLoad(url, context);
        expect(result.source, null);
        return result;
      },
    });
    const captured = await import("example:local");
    expect(captured.default, 42);
    expect(await import("./captured-fixture.mjs"), captured);
    expect(loads, 1);
    local[Symbol.dispose]();
  }

  const document = { version:3, sources:["src.ts"], names:["x"], mappings:"EAAAA,K;AACA" };
  const map = new SourceMap(document);
  document.sources[0] = "changed";
  expect(map.payload.sources[0], "src.ts");
  map.payload.sources[0] = "changed again";
  expect(map.payload.sources[0], "src.ts");
  expect(Object.keys(map.findEntry(0, 1)).length, 0);
  expect(map.findEntry(0, 2).name, "x");
  expect(map.findEntry(0, 7).originalSource, undefined);
  expect(map.findOrigin(1, 5).columnNumber, 3);
  expect(map.findOrigin(2, 1).lineNumber, 2);
  expect(new SourceMap({
    version:3, sections:[{offset:{line:3,column:2},
      map:{version:3,sources:["part.ts"],names:[],mappings:"AAAA;AACA"}}]
  }).findEntry(4, 0).originalSource, "part.ts");
  const initial = getSourceMapsSupport();
  setSourceMapsSupport(true, { nodeModules:true });
  expect(getSourceMapsSupport().enabled, true);
  expect(getSourceMapsSupport().nodeModules, true);
  expect(getSourceMapsSupport().generatedCode, false);
  setSourceMapsSupport(initial.enabled, initial);
  expect(constants.compileCacheStatus.DISABLED, 3);
  return 42;
}
`;

test("module utilities and hook ordering match Node", () => {
  const result = spawnSync(
    process.env.NODE26 ?? process.execPath,
    [
      "--input-type=module",
      "-e",
      stripTypeScriptTypes(source) + "\nconsole.log('fixture=' + await run());",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fixture=42/);
});

test("native ESM hooks share the captured graph and canonical module identities", () => {
  const target = parseModule(createSourceTextView("export default 42;"));
  assert.ok(target.ok);
  verifyHostedFixture(
    source,
    "m2p4-node-module",
    [
      ["node:module", "packages/native-runtime/src/node/module.ts"],
      ["node:querystring", "packages/native-runtime/src/node/querystring.ts"],
      [
        "node:string_decoder",
        "packages/native-runtime/src/node/string-decoder.ts",
      ],
      ["./captured-fixture.mjs", "captured-fixture.mjs"],
    ],
    [
      {
        id: "captured-fixture.mjs",
        module: target.value,
        dependencies: new Map(),
      },
    ],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 1048576,
    },
  );
});
