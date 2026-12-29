import assert from "node:assert/strict";
import test from "node:test";
import type { Module } from "@tint/typescript/syntax";
import { parseDynamicFunction, rewriteModule } from "@tint/typescript/syntax";
import type {
  ScriptCompletionRecord,
  ScriptPropertyKey,
  ObjectHooks,
  ScriptAgent,
} from "@tint/js-runtime/objects";
import { bindHostRecordViews } from "../../js-runtime/test/ordinary-object-host-record-views.ts";
import type { ScriptEntryFrame } from "../src/native/script-entry.ts";
import type {
  ScriptCompileFailure,
  ScriptEvaluationFault,
  ScriptEvaluationHost,
} from "../src/script-evaluation.ts";
bindHostRecordViews();
const { objectPrototype } = await import("@tint/js-runtime/objects");
const runtime = await import("@tint/js-runtime/objects");
const { createGlobalEnvironment } =
  await import("@tint/js-runtime/environments/global");
const records = await import("@tint/js-runtime/environments/records");
const { emptyUpdate } = await import("@tint/js-runtime/descriptors");
const evaluation = await import("../src/script-evaluation.ts");
const { createScriptEvaluator, createIndirectEvaluator } = evaluation;
function caught(action: () => unknown): unknown {
  let threw = false,
    value: unknown;
  try {
    action();
  } catch (error) {
    threw = true;
    value = error;
  }
  assert.ok(threw, "expected a throw");
  return value;
}
function assertUnsupported(action: () => unknown): void {
  assert.equal(runtime.isUnsupportedExecutionAbort(caught(action)), true);
}
function fixture(
  kind: "script" | "indirect-eval" = "script",
  agent?: ScriptAgent,
  reusable = false,
) {
  const object = runtime.createObject<ScriptPropertyKey, unknown>(undefined);
  const hooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: (callee, receiver, args) => {
      const result = runtime.callObjectValue(callee, receiver, args, object);
      assert.equal(result.error, "none");
      return result.value;
    },
  };
  const realm = runtime.createErrorRealm(object, hooks, undefined, agent);
  runtime.installErrorIntrinsics(object, realm, hooks);
  runtime.installFunctionIntrinsics(object, realm, hooks);
  const global = createGlobalEnvironment<ScriptPropertyKey, unknown>(
      object,
      object,
      object,
      (name) => name,
      hooks,
    ),
    table = {};
  const modules: Module[] = [],
    frames: ScriptEntryFrame[] = [],
    faults: ScriptEvaluationFault[] = [];
  const state: {
    domain: number;
    stage: ScriptCompileFailure | undefined;
    result: ScriptCompletionRecord | undefined;
    compileAction: (() => void) | undefined;
    invokeAction: ((frame: ScriptEntryFrame) => void) | undefined;
    invokeError: unknown;
    throws: boolean;
  } = {
    domain: 17,
    stage: undefined,
    result: { error: "none", value: 42 },
    compileAction: undefined,
    invokeAction: undefined,
    invokeError: undefined,
    throws: false,
  };
  const host: ScriptEvaluationHost = {
    domain: () => state.domain,
    storage: {
      domain: 17,
      publish: () => assert.fail("evaluator must not publish code"),
    },
    table: () => table,
    compile: (module) => {
      modules.push(module);
      state.compileAction?.();
      if (state.stage !== undefined) return { ok: false, stage: state.stage };
      return reusable
        ? { ok: true, address: 4096, reusable: true }
        : { ok: true, address: 4096 };
    },
    invoke: (address, frame) => {
      assert.equal(address, 4096);
      frames.push(frame);
      state.invokeAction?.(frame);
      if (state.throws) throw state.invokeError;
      return state.result;
    },
    completion: (value) => (value === state.result ? state.result : undefined),
    fault: (reason) => {
      faults.push(reason);
    },
  };
  const indirect =
    kind === "indirect-eval"
      ? createIndirectEvaluator({ realm, global }, host)
      : undefined;
  const evaluate =
    indirect === undefined
      ? createScriptEvaluator({ realm, global }, host)
      : (source: unknown): unknown => {
          assert.ok(typeof source === "string");
          return indirect(source);
        };
  return {
    object,
    hooks,
    realm,
    global,
    table,
    modules,
    frames,
    faults,
    state,
    evaluate,
    host,
  };
}
for (const source of [undefined, 7, {}])
  test(
    "non-string Script input is sticky unsupported: " + String(source),
    () => {
      const f = fixture();
      assertUnsupported(() => f.evaluate(source));
      assert.equal(f.realm.unsupported, true);
      assertUnsupported(() => f.evaluate("40 + 2"));
      assert.equal(f.modules.length, 0);
    },
  );
for (const source of ["var", "let a;let a;", "return 1;", "\ud800"])
  test(
    "real Script grammar errors use the owning SyntaxError realm: " +
      JSON.stringify(source),
    () => {
      const f = fixture();
      const error = caught(() => f.evaluate(source));
      assert.equal(
        ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
          runtime.viewObjectValue(error, f.object),
        ),
        f.realm.prototypes.get("syntax"),
      );
      assert.equal(f.realm.unsupported, false);
      assert.equal(f.modules.length, 0);
    },
  );
test("parser resource limits are unsupported rather than SyntaxError", () => {
  const f = fixture();
  assertUnsupported(() => f.evaluate("(".repeat(200) + "0" + ")".repeat(200)));
  assert.equal(f.realm.unsupported, true);
  assert.equal(f.modules.length, 0);
});
test("Script source retains raw UTF-16 units without TextEncoder replacement", () => {
  const f = fixture(),
    unit = "\ud800",
    retained = "function f(){return '" + unit + "';}",
    source = retained + "f();";
  assert.equal(f.evaluate(source), 42);
  const strings: string[] = [];
  rewriteModule(f.modules[0]!, {
    expression: (node) => {
      if (node.kind === "string") strings.push(node.value);
      return node;
    },
  });
  assert.ok(strings.includes(unit));
  assert.ok(strings.includes(retained));
  assert.ok(!strings.includes("\ufffd"));
});
for (const stage of [
  "profile",
  "prepare",
  "lower",
  "emit",
  "select",
  "link",
  "budget",
  "publish",
] as const)
  test("compile failure is unsupported before invoke: " + stage, () => {
    const f = fixture();
    f.state.stage = stage;
    assertUnsupported(() => f.evaluate("40 + 2"));
    assert.equal(f.realm.unsupported, true);
    assert.equal(f.frames.length, 0);
  });
test("successful evaluations share the environment and table but get fresh Script records", () => {
  const f = fixture();
  assert.equal(f.evaluate("40 + 2"), 42);
  assert.equal(f.evaluate("40 + 2"), 42);
  assert.equal(f.modules.length, 2);
  assert.equal(f.frames.length, 2);
  const a = f.frames[0]!,
    b = f.frames[1]!;
  assert.notEqual(a.$argument1, b.$argument1);
  for (const frame of f.frames) {
    assert.equal(frame.$argument0, f.global);
    assert.equal(frame.$imports, f.table);
    assert.equal(frame.$argument1.realm, f.realm);
    assert.equal(frame.$argument1.kind, "script");
    assert.equal(frame.$argument1.hostDefined, undefined);
  }
});
test("Script completions preserve result and thrown-value identity", () => {
  const f = fixture();
  f.state.result = { error: "none", value: 7 };
  assert.equal(f.evaluate("3 + 4"), 7);
  const marker = {};
  f.state.result = { error: "throw", value: marker };
  assert.equal(
    caught(() => f.evaluate("throw 1")),
    marker,
  );
  assert.equal(f.realm.unsupported, false);
  f.state.result = { error: "unsupported", value: undefined };
  assertUnsupported(() => f.evaluate("40 + 2"));
  assert.equal(f.realm.unsupported, true);
});
test("invalid completion views and kinds are host faults", () => {
  for (const result of [undefined, { error: "unexpected", value: undefined }]) {
    const f = fixture();
    f.state.result = result;
    assertUnsupported(() => f.evaluate("40 + 2"));
    assert.equal(f.realm.unsupported, true);
    assert.deepEqual(f.faults, [
      result === undefined ? "completion-view" : "completion-kind",
    ]);
  }
});
test("an exception escaping the entry is a host fault rather than a Script throw", () => {
  const f = fixture();
  f.state.throws = true;
  f.state.invokeError = {};
  assertUnsupported(() => f.evaluate("40 + 2"));
  assert.equal(f.realm.unsupported, true);
  assert.deepEqual(f.faults, ["invoke-threw"]);
});
test("changed domains reject before parsing and again after compilation", () => {
  const a = fixture();
  a.state.domain = 18;
  assertUnsupported(() => a.evaluate("var"));
  assert.equal(a.modules.length, 0);
  const b = fixture();
  b.state.compileAction = () => {
    b.state.domain = 18;
  };
  assertUnsupported(() => b.evaluate("40 + 2"));
  assert.equal(b.modules.length, 1);
  assert.equal(b.frames.length, 0);
});
test("an entry must restore the outer execution context", () => {
  const f = fixture();
  f.state.invokeAction = (frame) => {
    f.realm.agent.activeContext = {
      realm: f.realm,
      scriptOrModule: frame.$argument1,
    };
  };
  assertUnsupported(() => f.evaluate("40 + 2"));
  assert.deepEqual(f.faults, ["context-leak"]);
  assert.equal(f.realm.unsupported, true);
});
test("evaluation leaves queued jobs and kept objects to the host checkpoint", () => {
  const f = fixture();
  let jobs = 0;
  f.realm.agent.keptAlive.push(f.object);
  f.state.invokeAction = () =>
    runtime.enqueueScriptJob(
      f.realm.agent,
      () => {
        jobs++;
      },
      undefined,
    );
  assert.equal(f.evaluate("40 + 2"), 42);
  assert.equal(jobs, 0);
  assert.equal(f.realm.agent.keptAlive.length, 1);
  runtime.drainScriptJobs(f.realm.agent, () => assert.fail());
  assert.equal(jobs, 1);
});
test("separate evaluators use their own realms and source strictness", () => {
  const a = fixture(),
    b = fixture();
  assert.equal(b.evaluate("with({}){}"), 42);
  assert.equal(a.frames.length, 0);
  assert.equal(b.frames[0]?.$argument1.realm, b.realm);
  const error = caught(() => b.evaluate('"use strict";with({}){}'));
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      runtime.viewObjectValue(error, b.object),
    ),
    b.realm.prototypes.get("syntax"),
  );
  assert.equal(a.realm.unsupported, false);
});

test("compiler invariant exceptions are host faults rather than Script exceptions", () => {
  const f = fixture();
  f.state.compileAction = () => {
    // Compiler invariants are thrown as strings; engine-internal references
    // are engine aborts (see the heap exhaustion test below).
    throw "COMPILER_INVARIANT";
  };
  assertUnsupported(() => f.evaluate("40 + 2"));
  assert.equal(f.realm.unsupported, true);
  assert.deepEqual(f.faults, ["compile-threw"]);
  assert.equal(f.frames.length, 0);
});
test("managed heap exhaustion while compiling is the code budget's resource failure", () => {
  // The embedded compiler runs in the managed heap; exhausting it is a resource
  // limit like the per-entry code budget, not a compiler invariant fault.
  for (const kind of ["script", "indirect-eval"] as const) {
    const budget = fixture(kind);
    budget.state.stage = "budget";
    assertUnsupported(() => budget.evaluate("40 + 2"));
    const exhausted = fixture(kind);
    exhausted.state.compileAction = () => {
      // The allocators throw a raw runtime closure on heap exhaustion.
      throw (): void => {};
    };
    assertUnsupported(() => exhausted.evaluate("40 + 2"));
    for (const f of [budget, exhausted]) {
      assert.equal(f.realm.unsupported, true);
      assert.deepEqual(f.faults, []);
      assert.equal(f.frames.length, 0);
    }
  }
});
test("indirect eval empty bodies and sole directives do not compile, while directives with code do", () => {
  const f = fixture("indirect-eval");
  for (const source of ["", " \n\t", "// comment", "/* comment */"])
    assert.equal(f.evaluate(source), undefined);
  assert.equal(f.modules.length, 0);
  assert.equal(f.frames.length, 0);
  assert.equal(f.evaluate('"use strict"'), "use strict");
  assert.equal(f.modules.length, 0);
  assert.equal(f.evaluate('"use strict"; 0 + 1'), 42);
  assert.equal(f.modules.length, 1);
});
test("indirect eval selects eval declarations without a Script declaration import", () => {
  const f = fixture("indirect-eval");
  f.evaluate("var v;let local;");
  const imports = f.modules[0]!.imports.flatMap((x) =>
    x.bindings.map((y) => y?.imported),
  );
  assert.ok(imports.includes("instantiateEvalDeclarations"));
  assert.ok(!imports.includes("instantiateGlobalDeclarations"));
  assert.equal(
    (f.frames[0]?.$argument1 as { hostDefined: unknown } | undefined)
      ?.hostDefined,
    undefined,
  );
});
test("cross-realm indirect eval carries the effective record through a real builtin context", () => {
  const a = fixture(),
    b = fixture("indirect-eval", a.realm.agent),
    record = runtime.createScriptRecord(a.realm, undefined);
  let sourceFunction: unknown;
  const jobs: unknown[] = [];
  b.state.invokeAction = (frame) => {
    assert.ok(
      b.realm.agent.activeContext?.realm === b.realm,
      "builtin owns eval realm",
    );
    assert.ok(
      b.realm.agent.activeContext?.scriptOrModule === record,
      "builtin preserves effective identity",
    );
    assert.ok(frame.$argument1.realm === b.realm, "carrier owns eval realm");
    assert.ok(
      frame.$argument1.hostDefined === record,
      "carrier preserves inherited identity",
    );
    assert.ok(frame.$argument1 !== record, "carrier is distinct from identity");
    const created = runtime.createSourceFunction(
      () => b.realm.agent.activeContext?.scriptOrModule,
      false,
      b.realm,
      b.hooks,
    );
    sourceFunction = created;
    runtime.enqueueScriptJob(
      b.realm.agent,
      () => {
        jobs.push(b.realm.agent.activeContext?.scriptOrModule);
      },
      created.internalRareSlots?.internalExecutionContext,
    );
  };
  const fn = runtime.createCallableObject<ScriptPropertyKey, unknown>(
    b.realm.functionPrototype,
    (_receiver, args) => b.evaluate(args[0]),
  );
  runtime.runScriptContext(
    a.realm.agent,
    { realm: a.realm, scriptOrModule: record },
    () => {
      for (let i = 0; i < 2; i++)
        assert.deepEqual(
          runtime.callObjectValue(fn, undefined, ["40 + 2"], a.object),
          { error: "none", value: 42 },
        );
    },
  );
  assert.equal(a.realm.agent.activeContext, undefined);
  assert.notEqual(b.frames[0]?.$argument1, b.frames[1]?.$argument1);
  assert.equal(jobs.length, 0);
  const invoked = runtime.callObjectValue(
    sourceFunction,
    undefined,
    [],
    b.object,
  );
  assert.equal(invoked.error, "none");
  assert.ok(
    invoked.value === record,
    "source function retains inherited identity",
  );
  runtime.drainScriptJobs(a.realm.agent, () => assert.fail());
  assert.equal(jobs.length, 2);
  assert.ok(
    jobs.every((value) => value === record),
    "jobs retain inherited identity",
  );
});
test("indirect eval grammar errors belong to its realm without compilation", () => {
  const a = fixture(),
    b = fixture("indirect-eval", a.realm.agent),
    record = runtime.createScriptRecord(a.realm, undefined);
  const fn = runtime.createCallableObject<ScriptPropertyKey, unknown>(
    b.realm.functionPrototype,
    (_receiver, args) => b.evaluate(args[0]),
  );
  for (const source of ["var", "let a;let a;"]) {
    const error = caught(() =>
      runtime.runScriptContext(
        a.realm.agent,
        { realm: a.realm, scriptOrModule: record },
        () => runtime.callObjectValue(fn, undefined, [source], a.object),
      ),
    );
    assert.equal(
      ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
        runtime.viewObjectValue(error, b.object),
      ),
      b.realm.prototypes.get("syntax"),
    );
    assert.equal(a.realm.unsupported, false);
    assert.equal(b.realm.unsupported, false);
  }
  assert.equal(b.modules.length, 0);
  assert.equal(b.frames.length, 0);
});
for (const stage of [
  "profile",
  "prepare",
  "lower",
  "emit",
  "select",
  "link",
  "budget",
  "publish",
] as const)
  test("indirect eval compilation failure stays unsupported: " + stage, () => {
    const f = fixture("indirect-eval");
    f.state.stage = stage;
    assertUnsupported(() => f.evaluate("40 + 2"));
    assert.equal(f.realm.unsupported, true);
    assert.equal(f.frames.length, 0);
  });
test("indirect eval shares fault classification, domain checks and thrown completion identity", () => {
  const f = fixture("indirect-eval"),
    marker = {};
  f.state.result = { error: "throw", value: marker };
  assert.equal(
    caught(() => f.evaluate("throw 1")),
    marker,
  );
  assert.equal(f.realm.unsupported, false);
  const fault = fixture("indirect-eval");
  fault.state.compileAction = () => {
    throw "COMPILER_INVARIANT";
  };
  assertUnsupported(() => fault.evaluate("40 + 2"));
  assert.deepEqual(fault.faults, ["compile-threw"]);
  const domain = fixture("indirect-eval");
  domain.state.compileAction = () => {
    domain.state.domain = 18;
  };
  assertUnsupported(() => domain.evaluate("40 + 2"));
  assert.equal(domain.frames.length, 0);
});
test("indirect eval source retains lone UTF-16 surrogates", () => {
  const f = fixture("indirect-eval"),
    source = "function f(){return '\ud800'}";
  assert.equal(f.evaluate(source), 42);
  const strings: string[] = [];
  rewriteModule(f.modules[0]!, {
    expression(node) {
      if (node.kind === "string") strings.push(node.value);
      return node;
    },
  });
  assert.ok(strings.some((s) => s.includes("\ud800")));
});
test("indirect eval shares invalid-completion, invocation and context-leak fault handling", () => {
  for (const mode of ["view", "kind", "invoke", "context"] as const) {
    const f = fixture("indirect-eval");
    if (mode === "view") f.state.result = undefined;
    if (mode === "kind")
      f.state.result = { error: "invalid", value: undefined };
    if (mode === "invoke") f.state.throws = true;
    if (mode === "context")
      f.state.invokeAction = (frame) => {
        f.realm.agent.activeContext = {
          realm: f.realm,
          scriptOrModule: frame.$argument1,
        };
      };
    assertUnsupported(() => f.evaluate("40 + 2"));
    assert.equal(f.realm.unsupported, true);
    assert.deepEqual(f.faults, [
      mode === "view"
        ? "completion-view"
        : mode === "kind"
          ? "completion-kind"
          : mode === "invoke"
            ? "invoke-threw"
            : "context-leak",
    ]);
  }
});
test("indirect eval checks domain before syntax and keeps parser limits unsupported", () => {
  const f = fixture("indirect-eval");
  f.state.domain = 18;
  assertUnsupported(() => f.evaluate("var"));
  assert.equal(f.realm.unsupported, true);
  assert.equal(f.modules.length, 0);
  const a = fixture(),
    b = fixture("indirect-eval", a.realm.agent);
  assertUnsupported(() => b.evaluate("(".repeat(200) + "0" + ")".repeat(200)));
  assert.equal(b.realm.unsupported, true);
  assert.equal(a.realm.unsupported, false);
  assert.equal(b.modules.length, 0);
});

function dynamicSyntax(
  kind: "normal" | "generator" | "async-generator" = "normal",
) {
  const syntax = parseDynamicFunction(kind, ["a=1"], "return a");
  assert.ok(syntax.ok);
  return syntax.value;
}
test("dynamic body service uses a supplied creation identity and returns its checked carrier", () => {
  const f = fixture(),
    identity = { creation: true };
  assert.equal(typeof evaluation.createDynamicFunctionBodyCompiler, "function");
  const carrier = runtime.createSourceFunction(
    (receiver, args, callee, newTarget) => 42,
    false,
    f.realm,
    f.hooks,
    "",
    0,
    undefined,
  );
  f.state.result = { error: "none", value: carrier };
  const compile = evaluation.createDynamicFunctionBodyCompiler(
    { realm: f.realm, global: f.global },
    f.host,
  );
  assert.equal(compile(dynamicSyntax(), identity), carrier);
  assert.ok(
    (f.frames[0]?.$argument1 as { hostDefined: unknown } | undefined)
      ?.hostDefined === identity,
  );
  assert.ok(f.frames[0]?.$argument0 === f.global);
  assert.deepEqual(f.faults, []);
});
for (const value of [undefined, {}, 7])
  test(
    "dynamic body service rejects a non-callable carrier " + String(value),
    () => {
      const f = fixture();
      assert.equal(
        typeof evaluation.createDynamicFunctionBodyCompiler,
        "function",
      );
      f.state.result = { error: "none", value };
      const compile = evaluation.createDynamicFunctionBodyCompiler(
        { realm: f.realm, global: f.global },
        f.host,
      );
      assertUnsupported(() => compile(dynamicSyntax(), undefined));
      assert.deepEqual(f.faults, ["completion-view"]);
      assert.equal(f.realm.unsupported, true);
    },
  );
test("dynamic entry throws are host faults rather than user body exceptions", () => {
  const f = fixture();
  assert.equal(typeof evaluation.createDynamicFunctionBodyCompiler, "function");
  f.state.result = { error: "throw", value: 7 };
  const compile = evaluation.createDynamicFunctionBodyCompiler(
    { realm: f.realm, global: f.global },
    f.host,
  );
  assertUnsupported(() => compile(dynamicSyntax(), undefined));
  assert.deepEqual(f.faults, ["completion-kind"]);
});
test("decorated dynamic classes reach the native module compiler", () => {
  const f = fixture();
  assert.equal(typeof evaluation.createDynamicFunctionBodyCompiler, "function");
  const carrier = runtime.createSourceFunction(
    (receiver, args, callee, newTarget) => 42,
    false,
    f.realm,
    f.hooks,
    "",
    0,
    undefined,
  );
  f.state.result = { error: "none", value: carrier };
  const compile = evaluation.createDynamicFunctionBodyCompiler(
    { realm: f.realm, global: f.global },
    f.host,
  );
  const syntax = parseDynamicFunction(
    "normal",
    [],
    "return @decorator class {}",
  );
  assert.ok(syntax.ok);
  assert.equal(compile(syntax.value, undefined), carrier);
  assert.equal(f.realm.unsupported, false);
  assert.equal(f.modules.length, 1);
  assert.deepEqual(f.faults, []);
});

test("indirect eval sees its calling function's definition Script across an outside Script call", () => {
  const a = fixture(),
    b = fixture("indirect-eval", a.realm.agent);
  const definition = runtime.createScriptRecord(a.realm, undefined),
    outside = runtime.createScriptRecord(a.realm, undefined);
  const intrinsic = runtime.installEvalIntrinsic(b.object, b.realm, b.hooks);
  runtime.installEvalCompiler(
    b.realm,
    createIndirectEvaluator({ realm: b.realm, global: b.global }, b.host),
  );
  b.state.invokeAction = (frame) => {
    assert.ok(frame.$argument1.hostDefined === definition);
    assert.ok(b.realm.agent.activeContext?.realm === b.realm);
    assert.ok(b.realm.agent.activeContext?.scriptOrModule === definition);
  };
  const source = runtime.runScriptContext(
    a.realm.agent,
    { realm: a.realm, scriptOrModule: definition },
    () =>
      runtime.createSourceFunction(
        () => {
          const result = runtime.callObjectValue(
            intrinsic,
            undefined,
            ["40 + 2"],
            a.object,
          );
          assert.equal(result.error, "none");
          return result.value;
        },
        false,
        a.realm,
        a.hooks,
      ),
  );
  const caller = { realm: a.realm, scriptOrModule: outside };
  runtime.runScriptContext(a.realm.agent, caller, () => {
    const result = runtime.callObjectValue(source, undefined, [], a.object);
    assert.equal(result.error, "none");
    assert.equal(result.value, 42);
    assert.ok(a.realm.agent.activeContext === caller);
  });
  assert.equal(b.frames.length, 1);
  assert.equal(a.realm.agent.activeContext, undefined);
});

function directFixture(reusable = false) {
  const f = fixture("script", undefined, reusable);
  assert.equal(typeof evaluation.createDirectEvaluator, "function");
  return {
    ...f,
    direct: evaluation.createDirectEvaluator(
      { realm: f.realm, global: f.global },
      f.host,
    ),
  };
}
test("direct eval carries the site rather than inheriting the active identity", () => {
  const f = directFixture(),
    site = {},
    identity = {};
  const outer = { realm: f.realm, scriptOrModule: identity };
  f.realm.agent.activeContext = outer;
  assert.equal(f.direct("0 + 1", 2, site), 42);
  assert.equal(f.modules.length, 1);
  assert.equal(
    (f.frames[0]?.$argument1 as { hostDefined: unknown } | undefined)
      ?.hostDefined,
    site,
  );
  assert.equal(f.frames[0]?.$argument1.realm, f.realm);
  assert.equal(f.realm.agent.activeContext, outer);
});
test("direct eval flags control strict declarations and new.target parsing", () => {
  for (const flags of [2, 3]) {
    const f = directFixture();
    assert.equal(f.direct("var v=1;new.target", flags, {}), 42);
    let target: unknown;
    rewriteModule(f.modules[0]!, {
      expression(node) {
        if (
          node.kind === "call" &&
          node.callee.kind === "identifier" &&
          node.callee.name === "instantiateDirectEvalDeclarations"
        )
          target = node.arguments[1];
        return node;
      },
    });
    assert.equal((target as any).kind, flags === 3 ? "identifier" : "member");
  }
  const f = directFixture();
  const error = caught(() => f.direct("new.target", 0, {}));
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      runtime.viewObjectValue(error, f.object),
    ),
    f.realm.prototypes.get("syntax"),
  );
  assert.equal(f.modules.length, 0);
  assert.equal(f.realm.unsupported, false);
});
test("direct eval rejects unavailable caller capabilities before syntax errors", () => {
  for (const flags of [4, 8, 16, 20, 24, 32, 10, 46, 64]) {
    const f = directFixture();
    assertUnsupported(() => f.direct("super.x", flags, {}));
    assert.equal(f.realm.unsupported, true);
    assert.equal(f.modules.length, 0);
  }
  const f = directFixture();
  assertUnsupported(() => f.direct("return 1", 2, undefined));
  assert.equal(f.realm.unsupported, true);
  assert.equal(f.modules.length, 0);
});
test("direct eval syntax and binding errors belong to its owning realm", () => {
  for (const [source, flags] of [
    ["super.x", 2],
    ["super()", 2],
    ["with(o){}", 1],
    ["return 1", 2],
    ["#x in o", 2],
    ["let a;let a", 2],
  ] as const) {
    const f = directFixture(),
      error = caught(() => f.direct(source, flags, {}));
    assert.equal(
      ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
        runtime.viewObjectValue(error, f.object),
      ),
      f.realm.prototypes.get("syntax"),
      source,
    );
    assert.equal(f.realm.unsupported, false);
    assert.equal(f.modules.length, 0);
  }
});
test("empty direct eval skips compilation while directives retain completion", () => {
  const f = directFixture();
  for (const source of ["", " /* c */ "]) {
    assert.equal(f.direct(source, 2, {}), undefined);
  }
  assert.equal(f.modules.length, 0);
  // A sole directive is a sole string literal: its completion is the string.
  assert.equal(f.direct("'use strict'", 2, {}), "use strict");
  assert.equal(f.modules.length, 0);
  assert.equal(f.direct("'use strict'; 0 + 1", 2, {}), 42);
  assert.equal(f.modules.length, 1);
});
test("direct eval completion and host-fault mapping matches other entries", () => {
  const thrown = directFixture(),
    marker = {};
  thrown.state.result = { error: "throw", value: marker };
  assert.equal(
    caught(() => thrown.direct("throw 1", 2, {})),
    marker,
  );
  assert.equal(thrown.realm.unsupported, false);
  for (const mode of [
    "unsupported",
    "view",
    "kind",
    "invoke",
    "context",
    "compile",
  ] as const) {
    const f = directFixture();
    if (mode === "unsupported")
      f.state.result = { error: "unsupported", value: undefined };
    if (mode === "view") f.state.result = undefined;
    if (mode === "kind") f.state.result = { error: "bad", value: undefined };
    if (mode === "invoke") f.state.throws = true;
    if (mode === "context")
      f.state.invokeAction = () => {
        f.realm.agent.activeContext = { realm: f.realm, scriptOrModule: {} };
      };
    if (mode === "compile")
      f.state.compileAction = () => {
        throw "COMPILER_INVARIANT";
      };
    assertUnsupported(() => f.direct("0 + 1", 2, {}));
    assert.equal(f.realm.unsupported, true);
    assert.deepEqual(
      f.faults,
      mode === "unsupported"
        ? []
        : [
            mode === "view"
              ? "completion-view"
              : mode === "kind"
                ? "completion-kind"
                : mode === "invoke"
                  ? "invoke-threw"
                  : mode === "context"
                    ? "context-leak"
                    : "compile-threw",
          ],
    );
  }
});
test("every direct eval compile failure is sticky before invocation", () => {
  for (const stage of [
    "profile",
    "prepare",
    "lower",
    "emit",
    "select",
    "link",
    "budget",
    "publish",
  ] as const) {
    const f = directFixture();
    f.state.stage = stage;
    assertUnsupported(() => f.direct("0 + 1", 2, {}));
    assert.equal(f.realm.unsupported, true);
    assert.equal(f.frames.length, 0);
  }
});
test("direct eval domain mismatch and parser limits remain unsupported", () => {
  const stale = directFixture();
  stale.state.domain = 18;
  assertUnsupported(() => stale.direct("return 1", 2, {}));
  assert.equal(stale.realm.unsupported, true);
  assert.equal(stale.modules.length, 0);
  const limited = directFixture();
  assertUnsupported(() =>
    limited.direct("(".repeat(200) + "1" + ")".repeat(200), 2, {}),
  );
  assert.equal(limited.realm.unsupported, true);
  assert.equal(limited.modules.length, 0);
});
test("direct eval preserves UTF-16 source code units", () => {
  const f = directFixture();
  // A sole string literal returns its UTF-16 value without compiling.
  assert.equal(f.direct("'\ud800'", 2, {}), "\ud800");
  assert.equal(f.modules.length, 0);
  assert.equal(f.direct("'\ud800' + ''", 2, {}), 42);
  const strings: string[] = [];
  rewriteModule(f.modules[0]!, {
    expression(node) {
      if (node.kind === "string") strings.push(node.value);
      return node;
    },
  });
  assert.ok(strings.some((s) => s.includes("\ud800")));
});
test("direct eval services isolate realms and sticky state", () => {
  const a = directFixture(),
    b = directFixture();
  const error = caught(() => b.direct("return 1", 2, {}));
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      runtime.viewObjectValue(error, b.object),
    ),
    b.realm.prototypes.get("syntax"),
  );
  assert.notEqual(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      runtime.viewObjectValue(error, b.object),
    ),
    a.realm.prototypes.get("syntax"),
  );
  assertUnsupported(() => b.direct("0 + 1", 16, {}));
  assert.equal(a.direct("0 + 1", 2, {}), 42);
  assert.equal(a.realm.unsupported, false);
  assert.equal(b.realm.unsupported, true);
});

test("direct eval compiles method, derived and field capabilities", () => {
  for (const [source, flags] of [
    ["super.x", 6],
    ["super.x", 7],
    ["super()", 15],
    ["super.x", 39],
    ["new.target", 39],
  ] as const) {
    const f = directFixture();
    assert.equal(f.direct(source, flags, {}), 42);
    assert.equal(f.modules.length, 1);
    assert.equal(f.realm.unsupported, false);
  }
});
test("direct eval applies method and field early errors in its own realm", () => {
  for (const [source, flags] of [
    ["super()", 7],
    ["arguments", 39],
    ["()=>arguments", 39],
    ["super.x", 3],
  ] as const) {
    const f = directFixture();
    const error = caught(() => f.direct(source, flags, {}));
    assert.equal(
      ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
        runtime.viewObjectValue(error, f.object),
      ),
      f.realm.prototypes.get("syntax"),
    );
    assert.equal(f.realm.unsupported, false);
    assert.equal(f.modules.length, 0);
  }
});

test("direct eval compiles a private environment while retaining unresolved-name validation", () => {
  for (const [source, flags] of [
    ["this.#x", 71],
    ["class C{m(){return this.#missing}}", 65],
    ["new.target;this.#x", 103],
  ] as const) {
    const f = directFixture();
    assert.equal(f.direct(source, flags, {}), 42);
    assert.equal(f.modules.length, 1);
    assert.equal(f.realm.unsupported, false);
  }
});

test("ShadowRealm evaluation separates syntax failures from executed throws and clears the referrer", () => {
  assert.equal(typeof evaluation.createShadowRealmEvaluator, "function");
  const f = fixture();
  const evaluate = evaluation.createShadowRealmEvaluator(
    { realm: f.realm, global: f.global },
    f.host,
  );
  assert.deepEqual(evaluate("return 1"), { error: "syntax", value: undefined });
  assert.deepEqual(evaluate("let x;let x;"), {
    error: "syntax",
    value: undefined,
  });
  assert.equal(f.modules.length, 0);
  const failure = runtime.createRuntimeError(f.realm, "syntax");
  f.state.result = { error: "throw", value: failure };
  assert.deepEqual(
    runtime.runScriptContext(
      f.realm.agent,
      { realm: f.realm, scriptOrModule: "outer" },
      () => evaluate("throw new SyntaxError()"),
    ),
    { error: "throw", value: failure },
  );
  assert.equal(
    (f.frames[0]?.$argument1 as { hostDefined: unknown } | undefined)
      ?.hostDefined,
    undefined,
  );
  f.state.result = { error: "none", value: 42 };
  assert.deepEqual(evaluate("40 + 2"), { error: "none", value: 42 });
  assert.deepEqual(evaluate(""), { error: "none", value: undefined });
  assert.equal(f.frames.length, 2);
});
for (const [label, source, kind, prepare] of [
  [
    "let over an earlier lexical binding",
    "var x; let taken;",
    "syntax",
    (f: ReturnType<typeof fixture>) =>
      records.createMutableBinding(f.global.lexical, "taken", false),
  ],
  [
    "var over an earlier lexical binding",
    "var x; var taken;",
    "syntax",
    (f: ReturnType<typeof fixture>) =>
      records.createMutableBinding(f.global.lexical, "taken", false),
  ],
  [
    "let over a restricted global property",
    "var x; let fixed;",
    "syntax",
    (f: ReturnType<typeof fixture>) =>
      runtime.defineOwnProperty(
        f.object,
        "fixed",
        {
          ...emptyUpdate(undefined),
          fields: 51,
          value: 1,
          writable: true,
          enumerable: true,
          configurable: false,
        },
        f.hooks,
      ),
  ],
  [
    "function over a non-writable global property",
    "var x; function fixed() {}",
    "type",
    (f: ReturnType<typeof fixture>) =>
      runtime.defineOwnProperty(
        f.object,
        "fixed",
        {
          ...emptyUpdate(undefined),
          fields: 51,
          value: 1,
          writable: false,
          enumerable: true,
          configurable: false,
        },
        f.hooks,
      ),
  ],
  [
    "var on a non-extensible global object",
    "var fresh;",
    "type",
    (f: ReturnType<typeof fixture>) => runtime.preventExtensions(f.object),
  ],
] as const)
  test(
    "Script declaration conflicts fail before native compilation: " + label,
    () => {
      const f = fixture();
      prepare(f);
      const error = caught(() => f.evaluate(source));
      assert.equal(
        ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
          runtime.viewObjectValue(error, f.object),
        ),
        f.realm.prototypes.get(kind),
      );
      assert.equal(f.realm.unsupported, false);
      assert.equal(f.modules.length, 0);
      assert.equal(f.frames.length, 0);
      assert.equal(runtime.getOwnProperty(f.object, "x"), undefined);
    },
  );
test("admitted Script declarations are instantiated only by compiled code", () => {
  const f = fixture();
  assert.equal(f.evaluate("var v; let l; function g() {}"), 42);
  assert.equal(f.modules.length, 1);
  assert.equal(f.frames.length, 1);
  assert.equal(runtime.getOwnProperty(f.object, "v"), undefined);
  assert.equal(runtime.getOwnProperty(f.object, "g"), undefined);
  assert.equal(records.hasBinding(f.global.lexical, "l"), false);
});
test("Script early errors take precedence over declaration admission", () => {
  const f = fixture();
  runtime.preventExtensions(f.object);
  const error = caught(() => f.evaluate("var fresh; let a; let a;"));
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      runtime.viewObjectValue(error, f.object),
    ),
    f.realm.prototypes.get("syntax"),
  );
  assert.equal(f.modules.length, 0);
});
test("indirect eval keeps eval declaration admission in compiled code", () => {
  const f = fixture("indirect-eval");
  runtime.preventExtensions(f.object);
  assert.equal(f.evaluate("var fresh;"), 42);
  assert.equal(f.modules.length, 1);
});
function regExpFixture(kind: "script" | "indirect-eval" = "script") {
  const f = fixture(kind);
  runtime.installRegExpIntrinsics(f.object, f.realm, f.hooks);
  return f;
}
function regExpParts(f: ReturnType<typeof fixture>, value: unknown) {
  const object = runtime.viewObjectValue(value, f.object);
  assert.ok(object);
  assert.equal(objectPrototype(object), f.realm.regexpPrototype);
  const read = (key: string): unknown =>
    runtime.getProperty(object, key, value, f.hooks);
  return { object, source: read("source"), flags: read("flags") };
}
test("direct eval of a sole RegExp literal creates it without native compilation", () => {
  const f = directFixture();
  runtime.installRegExpIntrinsics(f.object, f.realm, f.hooks);
  const keys = runtime.ownKeys(f.object, () => -1).length,
    activeContext = f.realm.agent.activeContext;
  for (const flags of [2, 3]) {
    const first = f.direct("/a\\u0041[b]/gi", flags, {}),
      second = f.direct("/a\\u0041[b]/gi;", flags, {});
    const a = regExpParts(f, first),
      b = regExpParts(f, second);
    assert.deepEqual([a.source, a.flags], ["a\\u0041[b]", "gi"]);
    assert.deepEqual([b.source, b.flags], ["a\\u0041[b]", "gi"]);
    assert.notEqual(a.object, b.object, "each evaluation creates a new object");
    assert.equal(runtime.getProperty(a.object, "lastIndex", first, f.hooks), 0);
  }
  // The shape admits no declarations: no global or lexical bindings appear and
  // no execution context is left behind.
  assert.equal(runtime.ownKeys(f.object, () => -1).length, keys);
  assert.equal(records.hasBinding(f.global.lexical, "a"), false);
  assert.equal(f.realm.agent.activeContext, activeContext);
  assert.equal(f.modules.length, 0);
  assert.equal(f.frames.length, 0);
});
for (const kind of ["script", "indirect-eval"] as const)
  test("sole RegExp literal " + kind + " skips native compilation", () => {
    const f = regExpFixture(kind);
    const parts = regExpParts(f, f.evaluate("/x/y"));
    assert.deepEqual([parts.source, parts.flags], ["x", "y"]);
    assert.equal(f.modules.length, 0);
  });
test("invalid RegExp literals remain early SyntaxErrors without compilation", () => {
  const f = directFixture();
  runtime.installRegExpIntrinsics(f.object, f.realm, f.hooks);
  for (const source of ["/(/", "/a/gg", "/\\u{110000}/u"]) {
    const error = caught(() => f.direct(source, 2, {}));
    assert.equal(
      ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
        runtime.viewObjectValue(error, f.object),
      ),
      f.realm.prototypes.get("syntax"),
    );
  }
  assert.equal(f.modules.length, 0);
});
test("RegExp literals inside larger programs still compile", () => {
  const f = directFixture();
  runtime.installRegExpIntrinsics(f.object, f.realm, f.hooks);
  for (const source of ["/a/; /b/", "(/a/)", "/a/.source", "var r = /a/;"])
    assert.equal(f.direct(source, 2, {}), 42);
  assert.equal(f.modules.length, 4);
});
test("direct eval of a sole primitive literal returns it without native compilation", () => {
  // staging/sm/expressions/octal-literals.js evaluates 1,024 distinct
  // `0o<digits>` programs; a sole literal statement has no declarations or
  // effects, so its completion value needs no compiled entry.
  const f = directFixture(),
    activeContext = f.realm.agent.activeContext;
  const cases: [string, unknown][] = [
    ["0o12", 10],
    ["0O777;", 511],
    ["0x1F", 31],
    ["1e400", Infinity],
    ["'abc'", "abc"],
    ['"use strict"', "use strict"],
    ["true", true],
    ["false;", false],
    ["null", null],
    ["42 // trailing comment", 42],
  ];
  for (const flags of [2, 3])
    for (const [source, value] of cases)
      assert.ok(Object.is(f.direct(source, flags, {}), value), source);
  assert.equal(f.realm.agent.activeContext, activeContext);
  assert.equal(f.modules.length, 0);
  assert.equal(f.frames.length, 0);
});
for (const kind of ["script", "indirect-eval"] as const)
  test("sole primitive literal " + kind + " skips native compilation", () => {
    const f = regExpFixture(kind);
    assert.equal(f.evaluate("0o17"), 15);
    assert.equal(f.evaluate("'s'"), "s");
    assert.equal(f.modules.length, 0);
  });
test("programs that are more than a sole primitive literal still compile", () => {
  const f = directFixture();
  for (const source of ["-1", "(1)", "1;;", "1; 2", "0n", "`t`", "x"])
    assert.equal(f.direct(source, 2, {}), 42, source);
  assert.equal(f.modules.length, 7);
});
test("identical eval source with the same entry shape reuses its compiled entry without reparsing", () => {
  const f = directFixture(),
    first = {},
    second = {};
  const host: ScriptEvaluationHost = {
    ...f.host,
    compile: (module) => {
      f.modules.push(module);
      return { ok: true, address: 4096, literals: ["shared"], reusable: true };
    },
  };
  const direct = evaluation.createDirectEvaluator(
    { realm: f.realm, global: f.global },
    host,
  );
  assert.equal(direct("v = 1", 2, first), 42);
  assert.equal(direct("v = 1", 2, second), 42);
  // One compile; each evaluation still gets its own Script record and site.
  assert.equal(f.modules.length, 1);
  assert.equal(f.frames.length, 2);
  assert.notEqual(f.frames[0]?.$argument1, f.frames[1]?.$argument1);
  assert.equal(
    (f.frames[1]?.$argument1 as { hostDefined: unknown }).hostDefined,
    second,
  );
  assert.deepEqual(
    (f.frames[1]?.$argument1 as { literals: readonly string[] }).literals,
    ["shared"],
  );
  // A different shape or text compiles again; syntax errors are never cached.
  direct("v = 1", 3, first);
  direct("v = 2", 2, first);
  assert.equal(f.modules.length, 3);
  for (let attempt = 0; attempt < 2; attempt++)
    assert.equal(
      ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
        runtime.viewObjectValue(
          caught(() => direct("new.target", 0, first)),
          f.object,
        ),
      ),
      f.realm.prototypes.get("syntax"),
    );
  assert.equal(f.modules.length, 3);
  // Indirect eval shares the cache discipline; Scripts always reparse because
  // global declaration admission reads the current global object.
  const indirect = fixture("indirect-eval", undefined, true);
  indirect.evaluate("0 + 1");
  indirect.evaluate("0 + 1");
  assert.equal(indirect.modules.length, 1);
  const script = fixture("script", undefined, true);
  script.evaluate("0 + 1");
  script.evaluate("0 + 1");
  assert.equal(script.modules.length, 2);
  // ShadowRealm evaluate retains successes; syntax results and empty bodies
  // are recomputed from a fresh parse each time.
  const shadow = fixture("script", undefined, true),
    shadowEvaluate = evaluation.createShadowRealmEvaluator(
      { realm: shadow.realm, global: shadow.global },
      shadow.host,
    );
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(shadowEvaluate("0 + 1"), { error: "none", value: 42 });
    assert.deepEqual(shadowEvaluate("return 1"), {
      error: "syntax",
      value: undefined,
    });
    assert.deepEqual(shadowEvaluate(""), { error: "none", value: undefined });
  }
  assert.equal(shadow.modules.length, 1);
  assert.equal(shadow.frames.length, 2);
  // Entries the compiler does not mark reusable are never retained.
  const plain = directFixture();
  plain.direct("v = 1", 2, {});
  plain.direct("v = 1", 2, {});
  assert.equal(plain.modules.length, 2);
});
test("the eval source cache is bounded by entry count and source length", () => {
  const f = directFixture(true);
  const sources: string[] = [];
  for (let index = 0; index <= evaluation.maxCachedEvalSources; index++)
    sources.push("v = " + String(index));
  for (const source of sources) f.direct(source, 2, {});
  assert.equal(f.modules.length, sources.length);
  // The newest entries stay; the oldest was evicted and compiles again.
  f.direct(sources[sources.length - 1]!, 2, {});
  assert.equal(f.modules.length, sources.length);
  f.direct(sources[0]!, 2, {});
  assert.equal(f.modules.length, sources.length + 1);
  const long = "v = " + "1".repeat(evaluation.maxCachedEvalSourceLength);
  f.direct(long, 2, {});
  f.direct(long, 2, {});
  assert.equal(f.modules.length, sources.length + 3);
  // Entries with large literal tables are not retained either.
  const compiled: Module[] = [];
  const literalHeavy = evaluation.createDirectEvaluator(
    { realm: f.realm, global: f.global },
    {
      ...f.host,
      compile: (module) => {
        compiled.push(module);
        return {
          ok: true,
          address: 4096,
          reusable: true,
          literals: Array.from(
            { length: evaluation.maxCachedEvalLiterals + 1 },
            () => "x",
          ),
        };
      },
    },
  );
  literalHeavy("v = 1", 2, {});
  literalHeavy("v = 1", 2, {});
  assert.equal(compiled.length, 2);
});
test("eval source caches are per realm and per evaluator", () => {
  // One host serves two realms' direct evaluators and a ShadowRealm
  // evaluator; each compiles its own entry for the same source.
  const a = fixture("script", undefined, true),
    b = fixture("script", undefined, true);
  const compiled: Module[] = [];
  const host: ScriptEvaluationHost = {
    ...a.host,
    compile: (module) => {
      compiled.push(module);
      return { ok: true, address: 4096, reusable: true };
    },
  };
  const first = evaluation.createDirectEvaluator(
      { realm: a.realm, global: a.global },
      host,
    ),
    second = evaluation.createDirectEvaluator(
      { realm: b.realm, global: b.global },
      host,
    ),
    shadow = evaluation.createShadowRealmEvaluator(
      { realm: b.realm, global: b.global },
      host,
    );
  for (let attempt = 0; attempt < 2; attempt++) {
    first("v = 1", 2, {});
    second("v = 1", 2, {});
    shadow("v = 1");
  }
  assert.equal(compiled.length, 3);
  assert.equal(a.frames.length, 6);
  // Records belong to the evaluating realm, hit or miss.
  assert.equal(a.frames[3]?.$argument1.realm, a.realm);
  assert.equal(a.frames[4]?.$argument1.realm, b.realm);
});

test("register calls select the callee Script and realm and restore the caller on throw", () => {
  const a = fixture();
  const b = fixture("indirect-eval", a.realm.agent);
  const aRecord = runtime.createScriptRecord(a.realm, undefined);
  const bRecord = runtime.createScriptRecord(b.realm, undefined);
  const aContext = { realm: a.realm, scriptOrModule: aRecord };
  const bContext = { realm: b.realm, scriptOrModule: bRecord };
  const thrown = {};
  const fn = runtime.runScriptContext(b.realm.agent, bContext, () =>
    runtime.createRegisterSourceFunction(
      (_callee, receiver, target, count, first, second) => {
        assert.equal(b.realm.agent.activeContext?.realm, b.realm);
        assert.equal(b.realm.agent.activeContext?.scriptOrModule, bRecord);
        assert.equal(target, undefined);
        assert.equal(receiver, a.object);
        assert.equal(count, 1);
        assert.equal(second, undefined);
        if (first === "abrupt") throw thrown;
        return first;
      },
      false,
      b.realm,
      b.hooks,
      "callee",
      1,
      undefined,
      "opaque",
    ),
  );
  for (const context of [aContext, bContext]) {
    runtime.runScriptContext(a.realm.agent, context, () => {
      assert.equal(
        runtime.callRegisterObjectValue(
          context.realm,
          1,
          fn,
          a.object,
          42,
          undefined,
        ),
        42,
      );
      assert.throws(
        () =>
          runtime.callRegisterObjectValue(
            context.realm,
            1,
            fn,
            a.object,
            "abrupt",
            undefined,
          ),
        (error) => error === thrown,
      );
      assert.equal(a.realm.agent.activeContext, context);
    });
  }
  assert.equal(a.realm.agent.activeContext, undefined);
});

test("typed export views keep the caller's Script and enter their realm only from another", () => {
  const a = fixture();
  const b = fixture("indirect-eval", a.realm.agent);
  const agent = b.realm.agent;
  const aRecord = runtime.createScriptRecord(a.realm, undefined);
  const bRecord = runtime.createScriptRecord(b.realm, undefined);
  const thrown = {};
  const seen: unknown[][] = [];
  const observe = (count: number, actuals: readonly unknown[]): unknown => {
    assert.equal(agent.activeContext?.realm, b.realm);
    seen.push([agent.activeContext?.scriptOrModule, count, ...actuals]);
    if (actuals[0] === "abrupt") throw thrown;
    return actuals[0];
  };
  const narrow = runtime.createTypedExportFunction(
    b.realm,
    "narrow",
    (_callee, _receiver, _target, count, first, second) =>
      observe(count, [first, second]),
  );
  const wide = runtime.createWideTypedExportFunction(
    b.realm,
    "wide",
    (_callee, _receiver, _target, count, a0, a1, a2, a3, a4, a5) =>
      observe(count, [a0, a1, a2, a3, a4, a5]),
  );
  const none = undefined;
  for (const context of [
    { realm: a.realm, scriptOrModule: aRecord },
    { realm: b.realm, scriptOrModule: bRecord },
  ]) {
    const script = context.scriptOrModule;
    const two = (fn: unknown, count: number, x: unknown, y: unknown): unknown =>
      runtime.callRegisterObjectValue(context.realm, count, fn, none, x, y);
    const three = (fn: unknown, x: unknown): unknown =>
      runtime.callWideRegisterObjectValue(
        context.realm,
        3,
        fn,
        none,
        x,
        2,
        3,
        none,
        none,
        none,
      );
    runtime.runScriptContext(agent, context, () => {
      seen.length = 0;
      assert.equal(two(narrow, 1, 7, none), 7);
      assert.equal(three(narrow, 8), 8);
      assert.equal(two(wide, 2, 9, 1), 9);
      assert.equal(three(wide, 10), 10);
      assert.deepEqual(seen, [
        [script, 1, 7, none],
        [script, 3, 8, 2],
        [script, 2, 9, 1, none, none, none, none],
        [script, 3, 10, 2, 3, none, none, none],
      ]);
      for (const call of [
        () => two(narrow, 1, "abrupt", none),
        () => three(narrow, "abrupt"),
        () => two(wide, 1, "abrupt", none),
        () => three(wide, "abrupt"),
      ])
        assert.throws(call, (error) => error === thrown);
      assert.equal(agent.activeContext, context);
    });
  }
  assert.equal(agent.activeContext, undefined);
  assert.equal(runtime.getFunctionRealm(narrow, a.realm), b.realm);
});

test("createScriptEvaluator attaches optional hostDefined metadata to the ScriptRecord", () => {
  const f = fixture();
  const evaluate = createScriptEvaluator(
    { realm: f.realm, global: f.global },
    f.host,
  );
  const policy = { mode: "missing" };
  evaluate("globalThis.x = 1", policy);
  assert.equal(f.frames.length, 1);
  assert.equal(f.frames[0]?.$argument1.hostDefined, policy);
  evaluate("globalThis.x = 2");
  assert.equal(f.frames.length, 2);
  assert.equal(f.frames[1]?.$argument1.hostDefined, undefined);
});

test("createPreparedScriptRunner compiles once and reuses across contexts while checking declarations", () => {
  const a = fixture("script", undefined, true),
    b = fixture("script", undefined, true);
  const compiled: Module[] = [];
  const host: ScriptEvaluationHost = {
    ...a.host,
    compile: (module) => {
      compiled.push(module);
      return { ok: true, address: 4096, reusable: true };
    },
  };
  const runner = evaluation.createPreparedScriptRunner(host);
  const first = runner.prepare("let x = 1; x + 1");
  assert.equal(first.ok, true);
  const policyA = { mode: "missing" };
  const policyB = { mode: "main-loader" };
  assert.equal(
    runner.run(first.value, { realm: a.realm, global: a.global }, policyA),
    42,
  );
  // Second prepare + run on another context reuses the cached compiled entry.
  const second = runner.prepare("let x = 1; x + 1");
  assert.equal(second.ok, true);
  assert.equal(second.value.kind, "compiled");
  assert.equal(
    runner.run(second.value, { realm: b.realm, global: b.global }, policyB),
    42,
  );
  assert.equal(compiled.length, 1);
  assert.equal(a.frames.length, 2);
  assert.equal(a.frames[0]?.$argument1.realm, a.realm);
  assert.equal(a.frames[0]?.$argument1.hostDefined, policyA);
  assert.equal(a.frames[1]?.$argument1.realm, b.realm);
  assert.equal(a.frames[1]?.$argument1.hostDefined, policyB);
  // GlobalDeclarationInstantiation still runs on cache hits.
  records.createMutableBinding(a.global.lexical, "x", false);
  const dup = caught(() =>
    runner.run(second.value, { realm: a.realm, global: a.global }, policyA),
  );
  assert.equal(
    ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
      runtime.viewObjectValue(dup, a.object),
    ),
    a.realm.prototypes.get("syntax"),
  );
  assert.equal(a.frames.length, 2);
});

test("createPreparedScriptRunner attaches per-execution ScriptOrigin without breaking cache reuse", () => {
  const a = fixture("script", undefined, true),
    b = fixture("script", undefined, true);
  const compiled: Module[] = [];
  const host: ScriptEvaluationHost = {
    ...a.host,
    compile: (module) => {
      compiled.push(module);
      return { ok: true, address: 4096, reusable: true };
    },
  };
  const runner = evaluation.createPreparedScriptRunner(host);
  const code = "function inner() { throw new Error('deep'); }\ninner();";
  const first = runner.prepare(code);
  assert.equal(first.ok, true);
  assert.equal(first.value.kind, "lowered");
  const locations = first.value.locations;
  assert.deepEqual(locations.topLevel.callSites?.get("inner"), {
    line: 2,
    column: 1,
  });
  const innerScope = locations.functions.get("inner");
  assert.ok(innerScope !== undefined);
  assert.deepEqual(innerScope.throwSite, { line: 1, column: 20 });
  assert.deepEqual(innerScope.errorSite, { line: 1, column: 26 });

  const originA = {
    filename: "a.js",
    lineOffset: 0,
    columnOffset: 0,
    wrapperLineOffset: 0,
    locations,
  };
  const originB = {
    filename: "b.js",
    lineOffset: 10,
    columnOffset: 5,
    wrapperLineOffset: 0,
    locations,
  };
  assert.equal(
    runner.run(
      first.value,
      { realm: a.realm, global: a.global },
      undefined,
      originA,
    ),
    42,
  );
  const second = runner.prepare(code);
  assert.equal(second.ok, true);
  assert.equal(second.value.kind, "compiled");
  assert.equal(
    runner.run(
      second.value,
      { realm: b.realm, global: b.global },
      undefined,
      originB,
    ),
    42,
  );
  assert.equal(compiled.length, 1);
  assert.equal(a.frames.length, 2);
  assert.equal(a.frames[0]?.$argument1.origin, originA);
  assert.equal(a.frames[1]?.$argument1.origin, originB);
  assert.equal(
    runtime.lookupScriptOrigin(a.realm.agent, a.frames[0]?.$argument1),
    originA,
  );
  assert.equal(
    runtime.lookupScriptOrigin(b.realm.agent, a.frames[1]?.$argument1),
    originB,
  );
});

test("prepared script runner restores agent state and rethrows host interrupts", () => {
  const f = fixture();
  const sentinel = Symbol("vm-interrupt");
  let interrupted = false;
  let cleared = false;
  const host: ScriptEvaluationHost = {
    ...f.host,
    invoke: (address, frame) => {
      assert.equal(address, 4096);
      // Simulate entering a script context and source call before being interrupted.
      f.realm.agent.activeContext = {
        realm: f.realm,
        scriptOrModule: frame.$argument1,
      };
      f.realm.agent.executionContextDepth += 1;
      interrupted = true;
      throw sentinel;
    },
    interrupt: {
      now: () => 100,
      setDeadline: () => {},
      isInterrupted: (error) => interrupted && error === sentinel,
      clearInterrupt: () => {
        cleared = true;
      },
    },
  };
  const runner = evaluation.createPreparedScriptRunner(host);
  const prepared = runner.prepare("1 + 2");
  assert.equal(prepared.ok, true);
  assert.equal(
    caught(() =>
      runner.run(prepared.value, { realm: f.realm, global: f.global }),
    ),
    sentinel,
  );
  assert.equal(f.realm.agent.activeContext, undefined);
  assert.equal(f.realm.agent.executionContextDepth, 0);
  assert.equal(f.realm.unsupported, false);
  assert.deepEqual(f.faults, []);
  assert.equal(cleared, false);
});

test("node:vm validates options, handles timeout/SIGINT interrupts, and rejects unsupported timeout hosts", async () => {
  const { createNodeVm } = await import("../src/node-vm.ts");
  const f = fixture();
  const sentinel = Symbol("interrupt");
  let now = 1000;
  let armedDeadline: number | undefined;
  let interrupted = false;
  let sigint = false;
  const host: ScriptEvaluationHost = {
    ...f.host,
    invoke: (_address, _frame) => {
      if (sigint || (armedDeadline !== undefined && now >= armedDeadline)) {
        interrupted = true;
        throw sentinel;
      }
      return f.state.result;
    },
    interrupt: {
      now: () => now,
      setDeadline: (deadline) => {
        armedDeadline = deadline;
      },
      isInterrupted: (error) => interrupted && error === sentinel,
      isSigint: () => sigint,
      clearInterrupt: () => {
        interrupted = false;
        sigint = false;
      },
    },
  };
  const vmObj = createNodeVm({ realm: f.realm, global: f.global }, host);
  const callVm = (name: string, args: unknown[]): unknown => {
    const fn = runtime.getProperty(vmObj, name, vmObj, f.hooks);
    const res = runtime.callObjectValue(fn, vmObj, args, f.object);
    if (res.error !== "none") throw res.value;
    return res.value;
  };
  const errCode = (err: unknown): unknown => {
    const obj = runtime.viewObjectValue(err, f.object);
    assert.ok(obj !== undefined);
    return runtime.getProperty(obj, "code", obj, f.hooks);
  };
  const errMessage = (err: unknown): unknown => {
    const obj = runtime.viewObjectValue(err, f.object);
    assert.ok(obj !== undefined);
    return runtime.getProperty(obj, "message", obj, f.hooks);
  };
  const mkObj = (entries: Record<string, unknown>) => {
    const obj = runtime.createObject<ScriptPropertyKey, unknown>(
      f.realm.objectPrototype,
    );
    for (const [k, v] of Object.entries(entries))
      runtime.createDataProperty(obj, k, v, f.hooks);
    return obj;
  };

  // Option validation
  assert.equal(
    errCode(
      caught(() =>
        callVm("runInThisContext", ["1+1", mkObj({ timeout: "x" })]),
      ),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
  assert.equal(
    errCode(
      caught(() => callVm("runInThisContext", ["1+1", mkObj({ timeout: 0 })])),
    ),
    "ERR_OUT_OF_RANGE",
  );
  assert.equal(
    errCode(
      caught(() =>
        callVm("runInThisContext", ["1+1", mkObj({ timeout: 4294967296 })]),
      ),
    ),
    "ERR_OUT_OF_RANGE",
  );
  assert.equal(
    errCode(
      caught(() =>
        callVm("runInThisContext", ["1+1", mkObj({ breakOnSigint: "x" })]),
      ),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
  assert.equal(
    errCode(
      caught(() =>
        callVm("createContext", [mkObj({}), mkObj({ microtaskMode: "bogus" })]),
      ),
    ),
    "ERR_INVALID_ARG_VALUE",
  );
  assert.equal(
    errCode(
      caught(() =>
        callVm("createContext", [mkObj({}), mkObj({ codeGeneration: "no" })]),
      ),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
  assert.equal(
    errCode(
      caught(() =>
        callVm("createContext", [
          mkObj({}),
          mkObj({ codeGeneration: mkObj({ strings: "no" }) }),
        ]),
      ),
    ),
    "ERR_INVALID_ARG_TYPE",
  );

  // SIGINT interrupt converts to ERR_SCRIPT_EXECUTION_INTERRUPTED
  sigint = true;
  const sigintErr = caught(() =>
    callVm("runInThisContext", ["1+1", mkObj({ breakOnSigint: true })]),
  );
  assert.equal(errCode(sigintErr), "ERR_SCRIPT_EXECUTION_INTERRUPTED");
  assert.equal(
    errMessage(sigintErr),
    "Script execution was interrupted by SIGINT",
  );
  assert.equal(interrupted, false);

  // Host without interrupt support rejects timeout with ERR_METHOD_NOT_IMPLEMENTED
  const fNoInt = fixture();
  const vmNoInt = createNodeVm(
    { realm: fNoInt.realm, global: fNoInt.global },
    fNoInt.host,
  );
  const runFn = runtime.getProperty(
    vmNoInt,
    "runInThisContext",
    vmNoInt,
    fNoInt.hooks,
  );
  const opts = runtime.createObject<ScriptPropertyKey, unknown>(
    fNoInt.realm.objectPrototype,
  );
  runtime.createDataProperty(opts, "timeout", 50, fNoInt.hooks);
  const noIntErr = caught(() => {
    const res = runtime.callObjectValue(
      runFn,
      vmNoInt,
      ["1+1", opts],
      fNoInt.object,
    );
    if (res.error !== "none") throw res.value;
  });
  const noIntObj = runtime.viewObjectValue(noIntErr, fNoInt.object);
  assert.ok(noIntObj !== undefined);
  assert.equal(
    runtime.getProperty(noIntObj, "code", noIntObj, fNoInt.hooks),
    "ERR_METHOD_NOT_IMPLEMENTED",
  );
});

test("createScriptDynamicFunctionCompiler compiles lazily, validates eagerly, and handles all function kinds", () => {
  const f = fixture();
  const compiler = evaluation.createScriptDynamicFunctionCompiler(
    { realm: f.realm, global: f.global },
    f.host,
  );
  const fnTarget = runtime.getOwnProperty(f.object, "Function")!.value;
  // Syntax and binding errors throw eagerly in the realm without compiling.
  for (const [params, body] of [
    [[], "return )"],
    [["x", "x"], '"use strict"; return x'],
  ] as const) {
    const err = caught(() => compiler("normal", params, body, fnTarget));
    assert.equal(
      ((_o) => (_o === undefined ? undefined : objectPrototype(_o)))(
        runtime.viewObjectValue(err, f.object),
      ),
      f.realm.prototypes.get("syntax"),
    );
  }
  assert.equal(f.modules.length, 0);
  assert.equal(f.realm.unsupported, false);

  // Lazy compilation: creating the function does not compile; calling compiles once.
  const identity = { scriptId: "main" };
  let carrierCalls = 0;
  const normalCarrier = runtime.createCallableObject<
    ScriptPropertyKey,
    unknown
  >(f.realm.functionPrototype, (_receiver, args) => {
    carrierCalls++;
    return Number(args[2]) + Number(args[3]);
  });
  f.state.result = { error: "none", value: normalCarrier };
  const fn = runtime.runScriptContext(
    f.realm.agent,
    { realm: f.realm, scriptOrModule: identity },
    () => compiler("normal", ["a", "b"], "return a + b", fnTarget),
  );
  assert.equal(f.modules.length, 0);
  assert.equal(runtime.getOwnProperty(fn, "length")?.value, 2);
  assert.equal(fn.internalRareSlots!.internalCall!(undefined, [2, 3]), 5);
  assert.equal(fn.internalRareSlots!.internalCall!(undefined, [10, 20]), 30);
  assert.equal(f.modules.length, 1);
  assert.equal(carrierCalls, 2);
  assert.equal(
    (f.frames[0]?.$argument1 as { hostDefined: unknown } | undefined)
      ?.hostDefined,
    identity,
  );

  // Async, generator, and async-generator constructors set the right prototypes.
  for (const [kind, expectedProto] of [
    ["async", f.realm.asyncFunctionPrototype],
    ["generator", f.realm.generatorFunctionPrototype],
    ["async-generator", f.realm.asyncGeneratorFunctionPrototype],
  ] as const) {
    const ctor = runtime.getOwnProperty(expectedProto, "constructor")!.value;
    const created = compiler(kind, ["x"], "return x", ctor);
    assert.equal(objectPrototype(created), expectedProto);
  }
  assert.equal(f.realm.unsupported, false);
});

test("createNodeVm installs dynamicFunctionCompiler on main realm and honors codeGeneration.strings", async () => {
  const { createNodeVm } = await import("../src/node-vm.ts");
  const f = fixture();
  runtime.installEvalIntrinsic(f.object, f.realm, f.hooks);
  assert.equal(f.realm.dynamicFunctionCompiler, undefined);

  const vmObj = createNodeVm({ realm: f.realm, global: f.global }, f.host);
  assert.equal(typeof f.realm.dynamicFunctionCompiler, "function");
  assert.equal(typeof f.realm.evalCompiler, "function");
  assert.equal(typeof f.realm.directEvalCompiler, "function");

  const callVm = (name: string, args: unknown[]): unknown => {
    const fn = runtime.getProperty(vmObj, name, vmObj, f.hooks);
    const res = runtime.callObjectValue(fn, vmObj, args, f.object);
    if (res.error !== "none") throw res.value;
    return res.value;
  };
  const mkObj = (entries: Record<string, unknown>) => {
    const obj = runtime.createObject<ScriptPropertyKey, unknown>(
      f.realm.objectPrototype,
    );
    for (const [k, v] of Object.entries(entries))
      runtime.createDataProperty(obj, k, v, f.hooks);
    return obj;
  };
  const bare = runtime.getProperty(
    runtime.viewObjectValue(
      runtime.getProperty(vmObj, "constants", vmObj, f.hooks),
      f.object,
    )!,
    "DONT_CONTEXTIFY",
    f.object,
    f.hooks,
  );
  // Context with codeGeneration.strings: false rejects all four Function constructors with context EvalError.
  const disallowedGlobal = runtime.viewObjectValue(
    callVm("createContext", [
      bare,
      mkObj({ codeGeneration: mkObj({ strings: false }) }),
    ]),
    f.object,
  )!;
  const ctxFunction = runtime.viewObjectValue(
    runtime.getProperty(
      disallowedGlobal,
      "Function",
      disallowedGlobal,
      f.hooks,
    ),
    f.object,
  )!;
  const ctxEvalError = runtime.getProperty(
    disallowedGlobal,
    "EvalError",
    disallowedGlobal,
    f.hooks,
  );
  const ctxEvalErrorProto = runtime.getProperty(
    runtime.viewObjectValue(ctxEvalError, f.object)!,
    "prototype",
    disallowedGlobal,
    f.hooks,
  );
  const thrown = caught(() => {
    const res = runtime.constructObjectValue(
      ctxFunction,
      ["return 1"],
      ctxFunction,
    );
    if (res.error !== "none") throw res.value;
  });
  const thrownObj = runtime.viewObjectValue(thrown, f.object);
  assert.ok(thrownObj !== undefined);
  assert.equal(objectPrototype(thrownObj), ctxEvalErrorProto);
  assert.equal(
    runtime.getProperty(thrownObj, "message", thrownObj, f.hooks),
    "Code generation from strings disallowed for this context",
  );
  assert.equal(f.realm.unsupported, false);
});

test("createNodeVm sets initial names on its own functions without leaking to unrelated functions", async () => {
  const { createNodeVm } = await import("../src/node-vm.ts");
  const f = fixture();
  const unrelatedBefore = runtime.createCallableObject(
    f.realm.functionPrototype,
    () => undefined,
  );
  const vmObj = createNodeVm({ realm: f.realm, global: f.global }, f.host);
  const unrelatedAfter = runtime.createCallableObject(
    f.realm.functionPrototype,
    () => undefined,
  );
  const scriptCtor = runtime.viewObjectValue(
    runtime.getProperty(vmObj, "Script", vmObj, f.hooks),
    f.object,
  )!;
  const createScriptFn = runtime.viewObjectValue(
    runtime.getProperty(vmObj, "createScript", vmObj, f.hooks),
    f.object,
  )!;
  assert.equal(runtime.initialName(scriptCtor), "Script");
  assert.equal(runtime.initialName(createScriptFn), "createScript");
  assert.equal(runtime.initialName(unrelatedBefore), undefined);
  assert.equal(runtime.initialName(unrelatedAfter), undefined);
});
