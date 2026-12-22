import type {
  ObjectHooks,
  OrdinaryObject,
  ScriptPropertyKey,
  WeakStorageService,
} from "../src/objects/index.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { bindHostRecordViews } from "./ordinary-object-host-record-views.ts";
import { exoticSlots } from "../src/objects/operations.ts";

const views = bindHostRecordViews();
after(() => views.deregister());
const o = await import("../src/objects/index.ts");

type Obj = OrdinaryObject<ScriptPropertyKey, unknown>;

interface MockCell {
  key: unknown;
  cleared: boolean;
}

/** Deterministic weak storage whose liveness is controlled by `collect(...)`. */
function createControllableWeakStorage() {
  const cells: MockCell[] = [];
  const service: WeakStorageService = {
    create(key: unknown, _value: unknown, _ephemeron: boolean): unknown {
      const cell: MockCell = { key, cleared: false };
      cells.push(cell);
      return cell;
    },
    key(handle: unknown): unknown {
      const cell = handle as MockCell;
      return cell.cleared ? undefined : cell.key;
    },
    value(_handle: unknown): unknown {
      return undefined;
    },
    setValue(_handle: unknown, _value: unknown): void {},
    clear(handle: unknown): void {
      const cell = handle as MockCell;
      cell.cleared = true;
      cell.key = undefined;
    },
  };
  function collect(dead: ReadonlySet<unknown>): void {
    for (const cell of cells) {
      if (!cell.cleared && dead.has(cell.key)) cell.key = undefined;
    }
  }
  return { service, cells, collect };
}

function setup(withWeakStorage = true) {
  const root = o.createObject<ScriptPropertyKey, unknown>(undefined);
  const hooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: Object.is,
    call: (fn, receiver, args) => {
      const r = o.callObjectValue(fn, receiver, args, root);
      assert.equal(r.error, "none");
      return r.value;
    },
  };
  const realm = o.createErrorRealm(root, hooks);
  const weak = withWeakStorage ? createControllableWeakStorage() : undefined;
  if (weak !== undefined) realm.agent.weakStorage = weak.service;
  o.installWebEventIntrinsics(root, realm, hooks);

  const get = (object: Obj, name: ScriptPropertyKey) =>
    o.getProperty(object, name, object, hooks);
  const set = (object: Obj, name: ScriptPropertyKey, value: unknown) =>
    o.setProperty(object, name, value, { value: object, object }, hooks);
  const make = (name: string) => {
    const ctor = get(root, name) as Obj;
    const r = o.constructObjectValue(ctor, [], root);
    assert.equal(r.error, "none");
    return r.value as Obj;
  };
  const call = (object: Obj, name: ScriptPropertyKey, args: unknown[] = []) => {
    const r = o.callObjectValue(get(object, name), object, args, root);
    assert.equal(r.error, "none");
    return r.value;
  };
  const fn = (body: (args: readonly unknown[]) => unknown) =>
    o.builtinFunction(
      realm.functionPrototype,
      "listener",
      1,
      (_r, a) => body(a),
      hooks,
    );
  const list = (items: unknown[]) =>
    o.createArrayFromList(items, 0, realm.arrayPrototype, realm, hooks);
  const anySignal = (signals: Obj[]) =>
    call(get(root, "AbortSignal") as Obj, "any", [list(signals)]) as Obj;
  const signalState = (sig: Obj) => exoticSlots(sig).internalWebEvents!.signal!;

  return {
    root,
    realm,
    hooks,
    weak,
    get,
    set,
    make,
    call,
    fn,
    anySignal,
    signalState,
  };
}

test("unobserved AbortSignal.any composites stay weakly referenced and purge dead cells", () => {
  const f = setup(true);
  const rootController = f.make("AbortController");
  const rootSignal = f.get(rootController, "signal") as Obj;
  const rootState = f.signalState(rootSignal);

  const dead = new Set<unknown>();
  for (let i = 0; i < 300; i++) {
    const child = f.make("AbortController");
    const childSignal = f.get(child, "signal") as Obj;
    const composite = f.anySignal([rootSignal, childSignal]);
    assert.equal(rootState.pinned, undefined);
    dead.add(composite);
    dead.add(childSignal);
    if (i % 40 === 39) f.weak!.collect(dead);
  }
  f.weak!.collect(dead);
  // One more composite triggers purge once identities hits purgeAt.
  const survivor = f.anySignal([rootSignal]);
  assert.ok(rootState.weakDependents !== undefined);
  assert.ok(
    rootState.weakDependents.identities.length < 128,
    `expected bounded identities after dead-cell purges, got ${rootState.weakDependents.identities.length}`,
  );
  assert.equal(rootState.pinned, undefined);

  f.call(rootController, "abort", ["done"]);
  assert.equal(f.get(survivor, "aborted"), true);
  assert.equal(f.get(survivor, "reason"), "done");
  assert.equal(rootState.weakDependents, undefined);
});

test("observed AbortSignal.any composites pin while observed and unpin when listeners/algorithms are removed", () => {
  const f = setup(true);
  const rootController = f.make("AbortController");
  const rootSignal = f.get(rootController, "signal") as Obj;
  const isPinned = (sig: Obj) =>
    f.signalState(rootSignal).pinned?.has(sig) === true;

  // 1. addEventListener("abort") pins, removeEventListener("abort") unpins.
  const s1 = f.anySignal([rootSignal]);
  const l1 = f.fn(() => undefined);
  assert.equal(f.signalState(rootSignal).pinned, undefined);
  f.call(s1, "addEventListener", ["abort", l1]);
  assert.equal(isPinned(s1), true);
  f.call(s1, "removeEventListener", ["abort", l1]);
  assert.equal(isPinned(s1), false);

  // 2. onabort setter pins, onabort = null unpins.
  const s2 = f.anySignal([rootSignal]);
  const l2 = f.fn(() => undefined);
  f.set(s2, "onabort", l2);
  assert.equal(isPinned(s2), true);
  f.set(s2, "onabort", null);
  assert.equal(isPinned(s2), false);

  // 3. subscribeAbort pins, dispose() unpins.
  const subscribe = o.registeredSymbol(
    f.realm.symbolRegistry,
    "tint.web.subscribeAbort",
  );
  const s3 = f.anySignal([rootSignal]);
  const dispose = f.call(s3, subscribe, [f.fn(() => undefined)]) as Obj;
  assert.equal(isPinned(s3), true);
  const r = o.callObjectValue(dispose, undefined, [], f.root);
  assert.equal(r.error, "none");
  assert.equal(isPinned(s3), false);

  // 4. EventTarget.addEventListener(..., { signal: composite }) pins, removing listener unpins.
  const s4 = f.anySignal([rootSignal]);
  const target = f.make("EventTarget");
  const handler = f.fn(() => undefined);
  const opts = o.createObject<ScriptPropertyKey, unknown>(
    f.realm.objectPrototype,
  );
  f.set(opts, "signal", s4);
  f.call(target, "addEventListener", ["ping", handler, opts]);
  assert.equal(isPinned(s4), true);
  f.call(target, "removeEventListener", ["ping", handler]);
  assert.equal(isPinned(s4), false);

  // 5. Still-observed composite fires on abort even if earlier unobserved ones died.
  const fired: string[] = [];
  const kept = f.anySignal([rootSignal]);
  f.call(kept, "addEventListener", [
    "abort",
    f.fn(() => {
      fired.push(String(f.get(kept, "reason")));
      return undefined;
    }),
  ]);
  assert.equal(isPinned(kept), true);
  f.weak!.collect(new Set([s1, s2, s3, s4]));
  f.call(rootController, "abort", ["boom"]);
  assert.deepEqual(fired, ["boom"]);
  assert.equal(f.signalState(rootSignal).pinned, undefined);
});

test("aborting one source unlinks composite from sibling sources and preserves abort order", () => {
  const f = setup(true);
  const c1 = f.make("AbortController");
  const c2 = f.make("AbortController");
  const sig1 = f.get(c1, "signal") as Obj;
  const sig2 = f.get(c2, "signal") as Obj;

  const order: string[] = [];
  const d1 = f.anySignal([sig1, sig2]);
  const d2 = f.anySignal([sig1, sig1]); // duplicate source deduplicated

  f.call(sig1, "addEventListener", [
    "abort",
    f.fn(() => {
      order.push(`src:${f.get(d1, "aborted")}:${f.get(d2, "aborted")}`);
      return undefined;
    }),
  ]);
  f.call(d1, "addEventListener", [
    "abort",
    f.fn(() => {
      order.push("d1");
      return undefined;
    }),
  ]);
  f.call(d2, "addEventListener", [
    "abort",
    f.fn(() => {
      order.push("d2");
      return undefined;
    }),
  ]);

  assert.equal(f.signalState(sig2).pinned?.has(d1), true);
  f.call(c1, "abort", ["first"]);
  assert.deepEqual(order, ["src:true:true", "d1", "d2"]);
  assert.equal(f.signalState(sig2).pinned?.has(d1), false);
  assert.equal(f.signalState(d1).weakSources?.length ?? 0, 0);
  assert.equal(f.signalState(d2).weakSources?.length ?? 0, 0);
});

test("AbortSignal.any([]) and dead-source composites are never linked as plain sources", () => {
  const f = setup(true);
  const empty = f.anySignal([]);
  const wrappedEmpty = f.anySignal([empty]);
  assert.equal(f.signalState(empty).composite, true);
  assert.equal(f.signalState(empty).weakDependents, undefined);
  assert.equal(f.signalState(wrappedEmpty).weakSources?.length ?? 0, 0);

  const ephemeral = f.make("AbortController");
  const ephemeralSignal = f.get(ephemeral, "signal") as Obj;
  const nested = f.anySignal([ephemeralSignal]);
  f.weak!.collect(new Set([ephemeralSignal]));
  const wrappedDead = f.anySignal([nested]);
  assert.equal(f.signalState(nested).weakDependents, undefined);
  assert.equal(f.signalState(wrappedDead).weakSources?.length ?? 0, 0);
});

test("AbortSignal.any falls back cleanly when weakStorage is absent", () => {
  const f = setup(false);
  const c1 = f.make("AbortController");
  const c2 = f.make("AbortController");
  const sig1 = f.get(c1, "signal") as Obj;
  const sig2 = f.get(c2, "signal") as Obj;
  const composite = f.anySignal([sig1, sig2]);
  let called = 0;
  f.call(composite, "addEventListener", [
    "abort",
    f.fn(() => {
      called += 1;
      return undefined;
    }),
  ]);
  f.call(c1, "abort", ["fallback"]);
  assert.equal(called, 1);
  assert.equal(f.get(composite, "aborted"), true);
  assert.equal(f.get(composite, "reason"), "fallback");
  assert.equal(f.signalState(sig2).strongDependents?.size ?? 0, 0);
});

test("EventTarget native max-listeners hook enforces default and per-target limits without wrapping addEventListener", () => {
  const f = setup(true);
  const targetProto = f.realm.prototypes.get("event-target")!;
  const origAdd = f.get(targetProto, "addEventListener");
  const configureSym = o.registeredSymbol(
    f.realm.symbolRegistry,
    "tint.web.eventTargetConfigureMaxListeners",
  );
  const setTargetSym = o.registeredSymbol(
    f.realm.symbolRegistry,
    "tint.web.eventTargetSetMaxListeners",
  );
  const warnings: [unknown, unknown, unknown, unknown][] = [];
  const warnFn = f.fn((args) => {
    warnings.push([args[0], args[1], args[2], args[3]]);
    return undefined;
  });
  f.call(targetProto, configureSym, [2, warnFn]);
  assert.equal(f.get(targetProto, "addEventListener"), origAdd);

  // Default limit (2): 2 listeners stay silent, 3rd warns.
  const t1 = f.make("EventTarget");
  f.call(t1, "addEventListener", ["ping", f.fn(() => undefined)]);
  f.call(t1, "addEventListener", ["ping", f.fn(() => undefined)]);
  assert.equal(warnings.length, 0);
  f.call(t1, "addEventListener", ["ping", f.fn(() => undefined)]);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0], [t1, "ping", 3, 2]);

  // Per-target limit (1) overrides default limit.
  const t2 = f.make("EventTarget");
  f.call(t2, setTargetSym, [1]);
  f.call(t2, "addEventListener", ["x", f.fn(() => undefined)]);
  assert.equal(warnings.length, 1);
  f.call(t2, "addEventListener", ["x", f.fn(() => undefined)]);
  assert.equal(warnings.length, 2);
  assert.deepEqual(warnings[1], [t2, "x", 2, 1]);

  // Per-target limit 0 disables warnings for that target.
  const t3 = f.make("EventTarget");
  f.call(t3, setTargetSym, [0]);
  for (let i = 0; i < 5; i++)
    f.call(t3, "addEventListener", ["y", f.fn(() => undefined)]);
  assert.equal(warnings.length, 2);
});
