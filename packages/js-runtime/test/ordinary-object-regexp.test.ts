import { after, test } from "node:test";
import assert from "node:assert/strict";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
import type {
  ObjectHooks,
  OrdinaryObject,
  ScriptPropertyKey,
} from "../src/objects/index.ts";

const views = bindHostRecordViews();
after(() => views.deregister());
const objects = await import("../src/objects/index.ts");
type ObjectValue = OrdinaryObject<ScriptPropertyKey, unknown>;
const hooks: ObjectHooks<unknown> = {
  undefinedValue: undefined,
  sameValue: Object.is,
  call: () => {
    throw new Error("unexpected user code during intrinsic installation");
  },
};
test("RegExp constructor and accessors have standard descriptors without invoking user code", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installRegExpIntrinsics(global, realm, hooks);
  const constructor = objects.getOwnProperty(global, "RegExp")!
    .value as ObjectValue;
  assert.equal(objects.getOwnProperty(constructor, "name")?.value, "RegExp");
  assert.equal(objects.getOwnProperty(constructor, "length")?.value, 2);
  const prototype = objects.getOwnProperty(constructor, "prototype")!;
  assert.equal(prototype.value, realm.regexpPrototype);
  assert.equal(prototype.writable, false);
  assert.equal(prototype.configurable, false);
  for (const name of [
    "source",
    "flags",
    "global",
    "hasIndices",
    "ignoreCase",
    "multiline",
    "dotAll",
    "unicode",
    "unicodeSets",
    "sticky",
  ]) {
    const descriptor = objects.getOwnProperty(realm.regexpPrototype, name)!;
    assert.equal(descriptor.accessor, true);
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.configurable, true);
    assert.equal(descriptor.set, undefined);
    const getter = descriptor.get as ObjectValue;
    assert.equal(objects.getOwnProperty(getter, "name")?.value, "get " + name);
    assert.equal(objects.getOwnProperty(getter, "length")?.value, 0);
  }
  for (const name of ["exec", "test", "toString"]) {
    const descriptor = objects.getOwnProperty(realm.regexpPrototype, name)!;
    assert.equal(descriptor.writable, true);
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.configurable, true);
  }
  assert.equal(
    objects.exoticSlots(realm.regexpPrototype).internalRegExpData,
    undefined,
  );
});

test("RegExp source spelling preserves escaped delimiters and line terminators", async () => {
  const { regexpSource } = await import("../src/objects/regexp-runtime.ts");
  for (const source of [
    "",
    "/",
    "[/]",
    String.raw`\/`,
    String.raw`\\/`,
    "\n",
    "\r",
    "\u2028",
    "\u2029",
    "\\\n",
    "\\\r",
    "[\n]",
    "a/b",
    String.raw`\n`,
  ]) {
    assert.equal(
      regexpSource(source),
      new RegExp(source).source,
      JSON.stringify(source),
    );
  }
});

test("RegExp search is a nonconstructable symbol method with standard metadata", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installRegExpIntrinsics(global, realm, hooks);
  const key = objects.wellKnownSymbol(realm.symbolRegistry, "search");
  const descriptor = objects.getOwnProperty(realm.regexpPrototype, key);
  assert.ok(descriptor);
  const method = descriptor.value as ObjectValue;
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, true);
  assert.equal(descriptor.configurable, true);
  assert.equal(
    objects.getOwnProperty(method, "name")?.value,
    "[Symbol.search]",
  );
  assert.equal(objects.getOwnProperty(method, "length")?.value, 1);
  assert.equal(method.internalRareSlots?.internalConstruct, undefined);
});

test("RegExp match is installed with its symbol name and arity", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installRegExpIntrinsics(global, realm, hooks);
  const method = objects.getOwnProperty(
    realm.regexpPrototype,
    objects.wellKnownSymbol(realm.symbolRegistry, "match"),
  )?.value as ObjectValue;
  assert.ok(method);
  assert.equal(objects.getOwnProperty(method, "name")?.value, "[Symbol.match]");
  assert.equal(objects.getOwnProperty(method, "length")?.value, 1);
});

test("String RegExp protocol entrypoints expose standard method arities", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installPrimitiveIntrinsics(global, realm, hooks);
  for (const name of [
    "match",
    "matchAll",
    "search",
    "replace",
    "replaceAll",
    "split",
  ]) {
    const descriptor = objects.getOwnProperty(realm.stringPrototype, name);
    assert.ok(descriptor, name);
    const method = descriptor.value as ObjectValue;
    assert.equal(
      objects.getOwnProperty(method, "length")?.value,
      name.startsWith("replace") || name === "split" ? 2 : 1,
    );
    assert.equal(descriptor.enumerable, false);
  }
});

test("RegExp split is a symbol method with two formal parameters", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installRegExpIntrinsics(global, realm, hooks);
  const method = objects.getOwnProperty(
    realm.regexpPrototype,
    objects.wellKnownSymbol(realm.symbolRegistry, "split"),
  )?.value as ObjectValue;
  assert.ok(method);
  assert.equal(objects.getOwnProperty(method, "name")?.value, "[Symbol.split]");
  assert.equal(objects.getOwnProperty(method, "length")?.value, 2);
});

test("RegExp matchAll is installed with its standard symbol metadata", () => {
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, hooks);
  objects.installRegExpIntrinsics(global, realm, hooks);
  const method = objects.getOwnProperty(
    realm.regexpPrototype,
    objects.wellKnownSymbol(realm.symbolRegistry, "matchAll"),
  )?.value as ObjectValue;
  assert.ok(method);
  assert.equal(
    objects.getOwnProperty(method, "name")?.value,
    "[Symbol.matchAll]",
  );
  assert.equal(objects.getOwnProperty(method, "length")?.value, 1);
});

function createCallableRealm() {
  const callHooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: (callee, receiver, args) => {
      const fn = callee as ObjectValue;
      const invoke = fn.internalRareSlots?.internalCall;
      if (invoke === undefined) throw new Error("not callable");
      return invoke(receiver, args);
    },
  };
  const global = objects.createObject<ScriptPropertyKey, unknown>(undefined);
  const realm = objects.createErrorRealm(global, callHooks);
  objects.installPrimitiveIntrinsics(global, realm, callHooks);
  objects.installRegExpIntrinsics(global, realm, callHooks);
  const regexpConstructor = objects.getOwnProperty(global, "RegExp")!
    .value as ObjectValue;
  const symbolReplace = objects.wellKnownSymbol(
    realm.symbolRegistry,
    "replace",
  );
  const regexpReplace = objects.getOwnProperty(
    realm.regexpPrototype,
    symbolReplace,
  )!.value as ObjectValue;
  const stringReplace = objects.getOwnProperty(
    realm.stringPrototype,
    "replace",
  )!.value as ObjectValue;
  const stringReplaceAll = objects.getOwnProperty(
    realm.stringPrototype,
    "replaceAll",
  )!.value as ObjectValue;
  function makeRegExp(pattern: string, flags: string): ObjectValue {
    return objects.createRegExpLiteral(pattern, flags, realm, callHooks);
  }
  function call(
    fn: ObjectValue,
    receiver: unknown,
    args: readonly unknown[],
  ): unknown {
    return callHooks.call(fn, receiver, args);
  }
  return {
    hooks: callHooks,
    global,
    realm,
    regexpConstructor,
    regexpReplace,
    stringReplace,
    stringReplaceAll,
    makeRegExp,
    call,
  };
}

test("RegExp[Symbol.replace] fast path handles plain/template/named/sticky/unicode/legacy semantics", () => {
  const env = createCallableRealm();

  // Plain template global replace (no '$') across many matches + zero matches + full erasure.
  const repeated = "tag=plain;".repeat(2000);
  const reGlobal = env.makeRegExp("plain", "g");
  objects.setProperty(
    reGlobal,
    "lastIndex",
    17,
    { object: reGlobal, value: reGlobal },
    env.hooks,
  );
  assert.equal(
    env.call(env.regexpReplace, reGlobal, [repeated, "PLAIN"]),
    "tag=PLAIN;".repeat(2000),
  );
  assert.equal(objects.getOwnProperty(reGlobal, "lastIndex")?.value, 0);
  assert.equal(
    env.call(env.regexpReplace, env.makeRegExp("absent", "g"), [
      "hello",
      "WORLD",
    ]),
    "hello",
  );
  assert.equal(
    env.call(env.regexpReplace, env.makeRegExp("abc", "g"), ["abc", ""]),
    "",
  );

  // Dollar substitutions, numbered captures, named & duplicate named captures.
  const reCaptures = env.makeRegExp("(?<k>a)(b)?|(?<k>c)", "g");
  assert.equal(
    env.call(env.regexpReplace, reCaptures, [
      "xabcz",
      "[$&|$1|$2|$<k>|$<missing>|$$|$`|$']",
    ]),
    "x[ab|a|b|a||$|x|cz][c|||c||$|xab|z]z",
  );
  // Legacy state reflects the final match from the fast path.
  assert.equal(
    objects.getProperty(
      env.regexpConstructor,
      "lastMatch",
      env.regexpConstructor,
      env.hooks,
    ),
    "c",
  );
  assert.equal(
    objects.getProperty(
      env.regexpConstructor,
      "$1",
      env.regexpConstructor,
      env.hooks,
    ),
    "",
  );
  assert.equal(
    objects.getProperty(
      env.regexpConstructor,
      "leftContext",
      env.regexpConstructor,
      env.hooks,
    ),
    "xab",
  );
  assert.equal(
    objects.getProperty(
      env.regexpConstructor,
      "rightContext",
      env.regexpConstructor,
      env.hooks,
    ),
    "z",
  );

  // Zero-length matches advance by code unit vs code point (/u).
  const astral = "\ud83d\ude00";
  assert.equal(
    env.call(env.regexpReplace, env.makeRegExp("(?:)", "gu"), [astral, "|"]),
    "|" + astral + "|",
  );
  assert.equal(
    env.call(env.regexpReplace, env.makeRegExp("(?:)", "g"), [astral, "|"]),
    "|\ud83d|\ude00|",
  );

  // Sticky /y and global+sticky /gy preserve exact lastIndex transitions.
  const reSticky = env.makeRegExp("a", "y");
  objects.setProperty(
    reSticky,
    "lastIndex",
    1,
    { object: reSticky, value: reSticky },
    env.hooks,
  );
  assert.equal(env.call(env.regexpReplace, reSticky, ["baa", "X"]), "bXa");
  assert.equal(objects.getOwnProperty(reSticky, "lastIndex")?.value, 2);
  objects.setProperty(
    reSticky,
    "lastIndex",
    0,
    { object: reSticky, value: reSticky },
    env.hooks,
  );
  assert.equal(env.call(env.regexpReplace, reSticky, ["baa", "X"]), "baa");
  assert.equal(objects.getOwnProperty(reSticky, "lastIndex")?.value, 0);

  const reGlobalSticky = env.makeRegExp("a", "gy");
  assert.equal(
    env.call(env.regexpReplace, reGlobalSticky, ["aab", "X"]),
    "XXb",
  );
  assert.equal(objects.getOwnProperty(reGlobalSticky, "lastIndex")?.value, 0);
});

test("RegExp[Symbol.replace] bails out of fast path on observable overrides and non-writable lastIndex", () => {
  const env = createCallableRealm();

  // Prime cleanRegExpPrototypeEpoch via an unmodified call first.
  assert.equal(
    env.call(env.regexpReplace, env.makeRegExp("a", "g"), ["aba", "X"]),
    "XbX",
  );

  // Own exec override must be invoked.
  const reOwnExec = env.makeRegExp("a", "g");
  let ownExecCalls = 0;
  objects.createDataProperty(
    reOwnExec,
    "exec",
    objects.createCallableObject<ScriptPropertyKey, unknown>(
      env.realm.functionPrototype,
      () => {
        ownExecCalls++;
        return null;
      },
    ),
    env.hooks,
  );
  assert.equal(env.call(env.regexpReplace, reOwnExec, ["aba", "X"]), "aba");
  assert.equal(ownExecCalls, 1);

  // Non-writable lastIndex on /g must throw TypeError.
  const reReadonly = env.makeRegExp("a", "g");
  objects.defineOwnProperty(
    reReadonly,
    "lastIndex",
    {
      fields: 2, // writableField
      value: 0,
      writable: false,
      get: undefined,
      set: undefined,
      enumerable: false,
      configurable: false,
    },
    env.hooks,
  );
  assert.throws(() => {
    env.call(env.regexpReplace, reReadonly, ["aba", "X"]);
  });

  // Non-global non-number lastIndex must invoke valueOf.
  const reNonGlobal = env.makeRegExp("a", "");
  let valueOfCalls = 0;
  const boxedIndex = objects.createObject<ScriptPropertyKey, unknown>(
    env.realm.objectPrototype,
  );
  objects.createDataProperty(
    boxedIndex,
    "valueOf",
    objects.createCallableObject<ScriptPropertyKey, unknown>(
      env.realm.functionPrototype,
      () => {
        valueOfCalls++;
        return 0;
      },
    ),
    env.hooks,
  );
  objects.setProperty(
    reNonGlobal,
    "lastIndex",
    boxedIndex,
    { object: reNonGlobal, value: reNonGlobal },
    env.hooks,
  );
  assert.equal(env.call(env.regexpReplace, reNonGlobal, ["aba", "X"]), "Xba");
  assert.equal(valueOfCalls, 1);

  // Mutating RegExp.prototype.exec must invalidate the prototype epoch cache.
  const origExec = objects.getOwnProperty(
    env.realm.regexpPrototype,
    "exec",
  )!.value;
  let protoExecCalls = 0;
  objects.setProperty(
    env.realm.regexpPrototype,
    "exec",
    objects.createCallableObject<ScriptPropertyKey, unknown>(
      env.realm.functionPrototype,
      () => {
        protoExecCalls++;
        return null;
      },
    ),
    { object: env.realm.regexpPrototype, value: env.realm.regexpPrototype },
    env.hooks,
  );
  assert.equal(
    env.call(env.regexpReplace, env.makeRegExp("a", "g"), ["aba", "X"]),
    "aba",
  );
  assert.equal(protoExecCalls, 1);
  objects.setProperty(
    env.realm.regexpPrototype,
    "exec",
    origExec,
    { object: env.realm.regexpPrototype, value: env.realm.regexpPrototype },
    env.hooks,
  );
});

test("String.prototype.replace and replaceAll build results linearly with exact substitution", () => {
  const env = createCallableRealm();
  const text = "k=plain;".repeat(2000);
  assert.equal(
    env.call(env.stringReplaceAll, text, ["plain", "PLAIN"]),
    "k=PLAIN;".repeat(2000),
  );
  assert.equal(
    env.call(env.stringReplace, "a-b-c", ["-", "[$&|$$|$`|$']"]),
    "a[-|$|a|b-c]b-c",
  );
  assert.equal(env.call(env.stringReplaceAll, "ab", ["", "-"]), "-a-b-");
  assert.equal(env.call(env.stringReplaceAll, "abc", ["z", "X"]), "abc");
});
