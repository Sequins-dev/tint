import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import { parseScript, rewriteModule } from "@tint/typescript/syntax";
import { lowerScript } from "../src/lowering/index.ts";
import { createLoweredRealm } from "./lowered-node-host.ts";

const lowerWithInline = (
  script: Parameters<typeof lowerScript>[0],
  src?: string,
) => lowerScript(script, src, { nativeScriptCalls: true });

test("multi-candidate inline method dispatch uses tag-5 objectReferenceOrUndefined instead of viewObjectValue", () => {
  const source = [
    "function A() { this.x = 3; }",
    "A.prototype.exec = function() { return this.x + 1; };",
    "function B() { this.x = 4; }",
    "B.prototype.exec = function() { return this.x * 2; };",
    "var a1 = new A(); a1.x = 3;",
    "var b1 = new B(); b1.x = 4;",
    "var a2 = new A(); a2.x = 5;",
    "var items = [a1, b1, a2];",
    "function runAll() {",
    "  var sum = 0;",
    "  for (var i = 0; i < items.length; i++) {",
    "    sum = sum + items[i].exec();",
    "  }",
    "  return sum;",
    "}",
    "print(runAll());",
    "var nonObj = { exec: 1n };",
    "try { nonObj.exec(); } catch (e) { print('bigint-threw'); }",
    "var symObj = { exec: Symbol('f') };",
    "try { symObj.exec(); } catch (e) { print('sym-threw'); }",
    "var other = { x: 10, exec: function() { return this.x + 100; } };",
    "print(other.exec());",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let tag5Calls = 0;
  let viewObjInRunAll = 0;
  let inRunAll = false;
  rewriteModule(lowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "objectReferenceOrUndefined") tag5Calls++;
        if (inRunAll && node.callee.name === "viewObjectValue")
          viewObjInRunAll++;
      }
      return node;
    },
    statement(node) {
      if (node.kind === "function" && node.name === "runAll") inRunAll = true;
      return node;
    },
  });
  assert.ok(
    tag5Calls >= 1,
    "expected objectReferenceOrUndefined in polymorphic dispatch",
  );
  assert.equal(
    viewObjInRunAll,
    0,
    "expected no viewObjectValue in polymorphic dispatch",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, ["18", "bigint-threw", "sym-threw", "110"]);
});

test("committed method inlining coalesces this reads soundly across getters, setters, aliases, loops, and BigInt ===", () => {
  const source = [
    "function Box() { this.state = 0; this.other = null; this.cb = null; this.a = 0; this.b = 0; }",
    // Zero-param committed method (contains a while loop) reading this.state
    // twice across `this.other.probe`, writing this.state, reading it again,
    // calling `this.cb()`, and mutating this.state in a loop.
    "Box.prototype.work = function() {",
    "  var sum = this.state + this.other.probe + this.state;",
    "  this.state = sum;",
    "  var d = this.state;",
    "  if (this.cb != null) this.cb();",
    "  var e = this.state;",
    "  var n = 0;",
    "  while (n < 2) { this.state = this.state + 1; n = n + 1; }",
    "  return d + ':' + e + ':' + this.state;",
    "};",
    "Box.prototype.same = function() {",
    "  var eq = (this.a === this.b) ? 1 : 0;",
    "  var neq = (this.a !== this.b) ? 1 : 0;",
    "  return eq + ':' + neq;",
    "};",
    "var curBox = null;",
    "function driveWork() { return curBox.work(); }",
    "function driveSame() { return curBox.same(); }",
    "var b1 = new Box(); b1.state = 10; b1.other = { probe: 5 };",
    "curBox = b1; print(driveWork());",
    // Getter on `other.probe` mutates `this.state` between two reads of `this.state`!
    "var b2 = new Box(); b2.state = 10; b2.other = {};",
    "Object.defineProperty(b2.other, 'probe', { get: function() { b2.state = 99; return 1; } });",
    "curBox = b2; print(driveWork());",
    // Getter/setter on `this.state` itself must run on every read/write!
    "var gCount = 0;",
    "var gObj = { other: { probe: 0 }, cb: null, work: Box.prototype.work };",
    "Object.defineProperty(gObj, 'state', {",
    "  get: function() { gCount = gCount + 1; return gCount * 10; },",
    "  set: function(v) { gCount = v; }",
    "});",
    "curBox = gObj; print(driveWork());",
    // Aliased mutation inside helper callback must invalidate cached this.state!
    "var b3 = new Box(); b3.state = 2; b3.other = { probe: 3 };",
    "b3.cb = function() { b3.state = 50; };",
    "curBox = b3; print(driveWork());",
    // Strict equality on BigInt, Symbol, NaN inside inlined method.
    "curBox = b1;",
    "b1.a = 1n; b1.b = 1n; print(driveSame());",
    "b1.a = 1n; b1.b = 2n; print(driveSame());",
    "b1.a = 1n; b1.b = 1; print(driveSame());",
    "var s1 = Symbol('a'), s2 = Symbol('a');",
    "b1.a = s1; b1.b = s1; print(driveSame());",
    "b1.a = s1; b1.b = s2; print(driveSame());",
    "b1.a = NaN; b1.b = NaN; print(driveSame());",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let hasCleanFlag = false;
  let hasCoalescedThisRead = false;
  rewriteModule(lowered.value, {
    statement(node) {
      if (node.kind === "variable") {
        for (const d of node.declarations) {
          if (
            d === undefined ||
            d.kind === "object-binding" ||
            d.kind === "array-binding"
          )
            continue;
          if (d.name.startsWith("$icc")) hasCleanFlag = true;
          if (d.name.startsWith("$ifw")) hasCoalescedThisRead = true;
        }
      }
      return node;
    },
  });
  assert.ok(hasCleanFlag, "expected $icc clean flag in committed inline body");
  assert.ok(
    hasCoalescedThisRead,
    "expected coalesced $ifw read in committed inline body",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "25:25:27",
    "110:110:112",
    "310:320:33220",
    "7:50:52",
    "1:0",
    "0:1",
    "0:1",
    "1:0",
    "0:1",
    "0:1",
  ]);
});

test("boolean-returning inlined methods unbox condition result and avoid double negation on !=", () => {
  const source = [
    "var HELD = 2, SUSPENDED = 4;",
    "function TCB() { this.state = 0; }",
    "TCB.prototype.isHeldOrSuspended = function() {",
    "  return (this.state & HELD) != 0 || this.state == SUSPENDED;",
    "};",
    "var curTcb = null;",
    "function check() {",
    "  if (curTcb.isHeldOrSuspended()) return 'yes';",
    "  return 'no';",
    "}",
    "var t0 = new TCB(); t0.state = 0; curTcb = t0; print(check());",
    "var t2 = new TCB(); t2.state = 2; curTcb = t2; print(check());",
    "var t4 = new TCB(); t4.state = 4; curTcb = t4; print(check());",
    "var t3 = new TCB(); t3.state = 3; curTcb = t3; print(check());",
    "var k = 'isHeldOrSuspended';",
    "var o1 = {}; o1[k] = function() { return 'truthy-str'; };",
    "var o2 = {}; o2[k] = function() { return 0; };",
    "curTcb = o1; print(check());",
    "curTcb = o2; print(check());",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let boolInlRes = 0;
  rewriteModule(lowered.value, {
    statement(node) {
      if (node.kind === "variable") {
        for (const d of node.declarations) {
          if (
            d !== undefined &&
            d.kind !== "object-binding" &&
            d.kind !== "array-binding" &&
            d.name.startsWith("$inlRes") &&
            d.type?.kind === "named" &&
            d.type.name === "boolean"
          ) {
            boolInlRes++;
          }
        }
      }
      return node;
    },
  });
  assert.ok(
    boolInlRes >= 1,
    "expected unboxed boolean $inlRes for boolean-returning condition call",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, ["no", "yes", "yes", "yes", "yes", "no"]);
});

test("shape-keyed MethodDispatchSite with verified exactKeys and nested this.m() preserves full JS semantics", () => {
  const source = [
    "var gSuper = null, gV1 = null, gV2 = null, gK = 1, gList = null;",
    "Function.prototype.inheritsFrom = function() {",
    "  function Inheriter() {}",
    "  Inheriter.prototype = gSuper.prototype;",
    "  this.prototype = new Inheriter();",
    "  this.superConstructor = gSuper;",
    "};",
    "function Base() { this.v1 = gV1; this.v2 = gV2; this.dir = 1; }",
    "Base.prototype.output = function() { return this.dir === 1 ? this.v2 : this.v1; };",
    "Base.prototype.input = function() { return this.dir === 1 ? this.v1 : this.v2; };",
    "function Eq() { Eq.superConstructor.call(this); }",
    "gSuper = Base; Eq.inheritsFrom();",
    "Eq.prototype.exec = function() { this.output().val = this.input().val; };",
    "function Scale() { this.k = gK; Scale.superConstructor.call(this); }",
    "gSuper = Base; Scale.inheritsFrom();",
    "Scale.prototype.exec = function() { this.output().val = this.input().val * this.k; };",
    "function runPlan() {",
    "  for (var i = 0; i < gList.length; i++) {",
    "    var c = gList[i];",
    "    c.exec();",
    "  }",
    "}",
    "var a = { val: 3 }, b = { val: 0 }, d = { val: 0 };",
    "gV1 = a; gV2 = b; var e1 = new Eq();",
    "gV1 = b; gV2 = d; gK = 4; var s1 = new Scale();",
    "gList = [e1, s1]; runPlan();",
    "print(b.val + ',' + d.val);",
    // Own-property override of nested `output` method
    "var alt = { val: 99 };",
    "e1.output = function() { return alt; };",
    "a.val = 7;",
    "gList = [e1, s1]; runPlan();",
    "print(alt.val + ',' + b.val + ',' + d.val);",
    // Restore and mutate prototype of `Base.prototype.output`
    "delete e1.output;",
    "var origOut = Base.prototype.output;",
    "Base.prototype.output = function() { return alt; };",
    "a.val = 11;",
    "gList = [e1]; runPlan();",
    "print(alt.val);",
    "Base.prototype.output = origOut;",
    // Accessor on instance field (`v1` getter)
    "gV1 = a; gV2 = b; var e2 = new Eq();",
    "Object.defineProperty(e2, 'v1', { get: function() { return { val: 42 }; } });",
    "gList = [e2]; runPlan();",
    "print(b.val);",
    // Proxy receiver
    "var proxyHits = 0;",
    "gV1 = { val: 5 }; gV2 = b; var pTarget = new Eq();",
    "var p = new Proxy(pTarget, { get: function(t, k) { proxyHits++; return t[k]; } });",
    "gList = [p]; runPlan();",
    "print(b.val + ':' + (proxyHits > 0));",
    // Object.setPrototypeOf invalidation
    "gV1 = { val: 6 }; gV2 = b; var e3 = new Eq();",
    "Object.setPrototypeOf(e3, { exec: function() { b.val = 777; } });",
    "gList = [e3]; runPlan();",
    "print(b.val);",
    // Megamorphic (>4 distinct shapes)
    "gV1 = { val: 1 }; gV2 = b; var m1 = new Eq(); m1.z1 = 1;",
    "gV1 = { val: 2 }; gV2 = b; var m2 = new Eq(); m2.z2 = 1;",
    "gV1 = { val: 3 }; gV2 = b; var m3 = new Eq(); m3.z3 = 1;",
    "gV1 = { val: 4 }; gV2 = b; var m4 = new Eq(); m4.z4 = 1;",
    "gV1 = { val: 5 }; gV2 = b; var m5 = new Eq(); m5.z5 = 1;",
    "gList = [m1, m2, m3, m4, m5]; runPlan();",
    "print(b.val);",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let probeMD = 0;
  let readSlot = 0;
  rewriteModule(lowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "probeMethodDispatch") probeMD++;
        if (node.callee.name === "readInlineSlot") readSlot++;
      }
      return node;
    },
  });
  assert.ok(
    probeMD >= 1,
    "expected probeMethodDispatch for polymorphic c.exec()",
  );
  assert.ok(
    readSlot >= 4,
    "expected direct readInlineSlot for exactOrder subclass fields",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "3,12",
    "7,3,12",
    "11",
    "42",
    "5:true",
    "777",
    "5",
  ]);
});

test("whole-body exactOrder fast path guards shape and numeric fields soundly", () => {
  const source = [
    "function Counter(seed, count) { this.seed = seed; this.count = count; }",
    "Counter.prototype.step = function() {",
    "  this.count--;",
    "  if (this.count == 0) return -1;",
    "  this.seed = (this.seed >> 1) ^ 3;",
    "  return this.seed + this.count;",
    "};",
    "var c1 = new Counter(10, 3);",
    "print(c1.step());",
    "print(c1.step());",
    "print(c1.step());",
    // Non-numeric valueOf() object that deletes `seed` mid-operation must bail cleanly
    "var c2 = new Counter(8, 2);",
    "c2.count = { valueOf: function() { delete c2.seed; return 2; } };",
    "var r2 = c2.step();",
    "print(c2.count + ':' + r2);",
    // Non-writable property via Object.defineProperty must miss shape guard
    "var c3 = new Counter(10, 5);",
    "Object.defineProperty(c3, 'count', { value: 5, writable: false });",
    "c3.step();",
    "print(c3.count);",
    // Object-turned-prototype must invalidate cached shape for writes
    "var c4 = new Counter(10, 4);",
    "print(c4.step());",
    "var child = Object.create(c4);",
    "print(c4.step());",
    "print(child.count);",
    // Deleted property fallback
    "var c5 = new Counter(10, 4);",
    "delete c5.seed;",
    "c5.step();",
    "print(('seed' in c5) + ':' + c5.count);",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let matchShape = 0;
  let writeSlot = 0;
  rewriteModule(lowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "matchObjectShape") matchShape++;
        if (node.callee.name === "writeInlineSlot") writeSlot++;
      }
      return node;
    },
  });
  assert.ok(
    matchShape >= 1,
    "expected entry matchObjectShape on Counter.prototype.step",
  );
  assert.ok(writeSlot >= 2, "expected direct writeInlineSlot in fast body");
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "8",
    "1",
    "-1",
    "1:4",
    "5",
    "9",
    "2",
    "2",
    "true:3",
  ]);
});

test("CallDispatchSite handles polymorphic non-inlined methods, overrides, proxies, and non-callables", () => {
  const source = [
    "var gX = 3, gN = 4, gObj = null;",
    "function S1() { this.x = gX; }",
    "S1.prototype.compute = function() { var s = 0; try { for (var i = 0; i < gN; i++) s += this.x + i; } catch (e) {} return s; };",
    "function S2() { this.x = gX; this.y = 2; }",
    "S2.prototype.compute = function() { var s = 0; try { for (var i = 0; i < gN; i++) s += this.x * this.y + i; } catch (e) {} return s; };",
    "function runCompute() { var o = gObj; var r = o.compute(); return r; }",
    "var s1 = new S1();",
    "var s2 = new S2();",
    "gObj = s1; print(runCompute());",
    "gObj = s2; print(runCompute());",
    "gObj = s1; print(runCompute());",
    // Own-property override
    "s1.compute = function() { try { return gN * 100; } catch (e) { return -1; } };",
    "gObj = s1; print(runCompute());",
    "delete s1.compute;",
    // Prototype mutation
    "S1.prototype.compute = function() { try { return gN * 10; } catch (e) { return -1; } };",
    "gObj = s1; print(runCompute());",
    // Non-callable property throws TypeError
    "var bad = { compute: 123 };",
    "gObj = bad; try { runCompute(); print('no-throw'); } catch (e) { print(e.name); }",
    // Proxy receiver
    "var pr = new Proxy(s2, { get: function(t, k) { return k === 'compute' ? function() { try { return gN + 50; } catch (e) { return -1; } } : t[k]; } });",
    "gObj = pr; print(runCompute());",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let probeCD = 0;
  rewriteModule(lowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "probeCallDispatch") probeCD++;
      }
      return node;
    },
  });
  assert.ok(
    probeCD >= 1,
    "expected probeCallDispatch on non-inlined obj.compute(n)",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "18",
    "30",
    "18",
    "400",
    "40",
    "TypeError",
    "54",
  ]);
});

test("committed inlined method uses CallDispatchSite and preserves post-call and getter-miss semantics", () => {
  const source = [
    "var gArg = 0;",
    "function T1() { this.k = 5; }",
    "T1.prototype.dispatch = function() { try { return this.k + gArg; } catch (e) { return -1; } };",
    "function T2() { this.k = 3; this.m = 4; }",
    "T2.prototype.dispatch = function() { try { return this.k * this.m + gArg; } catch (e) { return -1; } };",
    "function T3() { this.k = 1; this.m = 2; this.b = 3; }",
    "T3.prototype.dispatch = function() { try { return this.k + this.m + this.b + gArg; } catch (e) { return -1; } };",
    "function T4() { this.cb = null; }",
    "T4.prototype.dispatch = function() { try { return this.cb(); } catch (e) { return -1; } };",
    "function Tcb() { this.state = 1; this.queue = 10; this.task = null; }",
    "Tcb.prototype.run = function() {",
    "  var q = this.queue;",
    "  this.state = this.state + 1;",
    "  gArg = this.state;",
    "  var r = this.task.dispatch();",
    "  return r + this.state + q;",
    "};",
    "function Sched() { this.cur = null; this.last = 0; }",
    "Sched.prototype.step = function() {",
    "  this.last = this.cur.run();",
    "  return this.last;",
    "};",
    "var s = new Sched();",
    "var tcb = new Tcb(); tcb.task = new T1();",
    "s.cur = tcb;",
    "print(s.step());",
    "tcb.task = new T2();",
    "print(s.step());",
    "tcb.task = new T3();",
    "print(s.step());",
    // Prototype override invalidates CallDispatchSite epoch
    "T2.prototype.dispatch = function() { try { return gArg * 100; } catch (e) { return -1; } };",
    "tcb.task = new T2();",
    "print(s.step());",
    // Call mutates `this` shape mid-committed-body (converts `state` to getter)
    "var getterReads = 0;",
    "var tcbMut = new Tcb(); tcbMut.queue = 5;",
    "var t4 = new T4();",
    "t4.cb = function() {",
    "  Object.defineProperty(tcbMut, 'state', { get: function() { getterReads++; return 70; }, configurable: true });",
    "  return gArg + 10;",
    "};",
    "tcbMut.task = t4;",
    "s.cur = tcbMut;",
    "print(s.step() + ':' + getterReads);",
    // Getter on `this.task.dispatch` mutates `this.state` BEFORE call returns
    "var tcbGet = new Tcb(); tcbGet.queue = 2; tcbGet.task = {};",
    "Object.defineProperty(tcbGet.task, 'dispatch', { get: function() {",
    "  Object.defineProperty(tcbGet, 'state', { get: function() { return 50; }, configurable: true });",
    "  return function() { return 100; };",
    "}, configurable: true });",
    "s.cur = tcbGet;",
    "print(s.step());",
    // Polymorphic/extra-property receiver must NOT skip committed body
    "var weird = Object.create(Tcb.prototype);",
    "weird.extra = 99; weird.state = 4; weird.queue = 6; weird.task = new T1();",
    "s.cur = weird;",
    "print(s.step());",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let probeCD = 0;
  rewriteModule(lowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "probeCallDispatch") probeCD++;
      }
      return node;
    },
  });
  assert.ok(
    probeCD >= 1,
    "expected probeCallDispatch inside committed Tcb.prototype.run",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "19",
    "28",
    "24",
    "515",
    "87:1",
    "152",
    "21",
  ]);
});

test("whole-body exactOrder fast path guards non-reassigned simple parameters alongside this", () => {
  const paramSource = [
    "function Packet(id, a1, a2) { this.id = id; this.a1 = a1; this.a2 = a2; }",
    "function Worker(v1, v2) { this.v1 = v1; this.v2 = v2; }",
    "Worker.prototype.mix = function(packet) {",
    "  this.v2 = this.v2 + packet.a1;",
    "  packet.a1 = packet.a1 + this.v1;",
    "  return this.v2 + packet.a1 + packet.id;",
    "};",
  ].join("\n");
  const paramParsed = parseScript(createSourceTextView(paramSource));
  assert.ok(paramParsed.ok, JSON.stringify(paramParsed));
  const paramLowered = lowerWithInline(paramParsed.value, paramSource);
  assert.ok(paramLowered.ok, JSON.stringify(paramLowered));
  let paramWarm = 0;
  let paramRead = 0;
  let paramWrite = 0;
  rewriteModule(paramLowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "warmShapeGroup") paramWarm++;
        if (node.callee.name === "readInlineSlot") paramRead++;
        if (node.callee.name === "writeInlineSlot") paramWrite++;
      }
      return node;
    },
  });
  assert.ok(paramWarm >= 2, "expected warmShapeGroup for both this and packet");
  assert.ok(paramRead >= 4, "expected readInlineSlot for this and packet");
  assert.ok(paramWrite >= 2, "expected writeInlineSlot for this and packet");
});

test("MethodDispatch hoists viewTypeofObject once across polymorphic exact-slot arms", () => {
  const source = [
    "function C1() { this.a = 2; this.b = 3; }",
    "C1.prototype.exec = function() { return this.a + this.b; };",
    "function C2() { this.a = 4; this.b = 5; this.c = 6; }",
    "C2.prototype.exec = function() { return this.a * this.b + this.c; };",
    "function C3() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; }",
    "C3.prototype.exec = function() { return this.a + this.b + this.c + this.d; };",
    "var items = [new C1(), new C2(), new C3()];",
    "function runAll() {",
    "  var total = 0;",
    "  for (var i = 0; i < items.length; i++) {",
    "    var c = items[i];",
    "    total += c.exec();",
    "  }",
    "  return total;",
    "}",
    "print(runAll());",
    "print(runAll());",
    "var weird = Object.create(C1.prototype); weird.z = 0; weird.a = 10; weird.b = 20;",
    "items = [weird];",
    "print(runAll());",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let probeMD = 0;
  let viewTO = 0;
  rewriteModule(lowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "probeMethodDispatch") probeMD++;
        if (node.callee.name === "viewTypeofObject") viewTO++;
      }
      return node;
    },
  });
  assert.ok(probeMD >= 1, "expected probeMethodDispatch on c.exec()");
  assert.equal(
    viewTO,
    1,
    "expected single hoisted viewTypeofObject across all 3 arms",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, ["41", "41", "30"]);
});
