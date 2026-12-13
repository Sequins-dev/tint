import assert from "node:assert/strict";
import test from "node:test";
import { createSourceTextView } from "@tint/source/text";
import {
  eraseTypeSyntax,
  parseModule,
  parseScript,
  rewriteModule,
} from "@tint/typescript/syntax";
import { lowerScript, lowerSourceTextModule } from "../src/lowering/index.ts";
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

test("outer mutable ScalarObjectSlot eliminates Color/blend/limit/shadowInfo allocations and preserves fallback semantics", () => {
  const source = [
    "var Class = { create: function() { return function() { this.initialize.apply(this, arguments); }; } };",
    "var RT = {};",
    "RT.Color = Class.create();",
    "RT.Color.prototype = {",
    "  initialize: function(r, g) {",
    "    if (!r) r = 0.0; if (!g) g = 0.0;",
    "    this.red = r; this.green = g; this.blue = r + g;",
    "  },",
    "  add: function(c1, c2) {",
    "    var result = new RT.Color(0, 0);",
    "    result.red = c1.red + c2.red; result.green = c1.green + c2.green; result.blue = c1.blue + c2.blue;",
    "    return result;",
    "  },",
    "  multiplyScalar: function(c1, f) {",
    "    var result = new RT.Color(0, 0);",
    "    result.red = c1.red * f; result.green = c1.green * f; result.blue = c1.blue * f;",
    "    return result;",
    "  },",
    "  blend: function(c1, c2) {",
    "    var result = new RT.Color(0, 0);",
    "    result = RT.Color.prototype.add(",
    "      RT.Color.prototype.multiplyScalar(c1, 0.5),",
    "      RT.Color.prototype.multiplyScalar(c2, 0.5)",
    "    );",
    "    return result;",
    "  },",
    "  limit: function() {",
    "    this.red = (this.red > 0.0) ? ((this.red > 1.0) ? 1.0 : this.red) : 0.0;",
    "    this.green = (this.green > 0.0) ? ((this.green > 1.0) ? 1.0 : this.green) : 0.0;",
    "    this.blue = (this.blue > 0.0) ? ((this.blue > 1.0) ? 1.0 : this.blue) : 0.0;",
    "  }",
    "};",
    "RT.Info = Class.create();",
    "RT.Info.prototype = { isHit: false, initialize: function() { this.color = new RT.Color(0, 0); } };",
    "var gBase = null, gOther = null, gOverride = null;",
    "function shade(useOverride) {",
    "  var color = RT.Color.prototype.multiplyScalar(gBase, 0.5);",
    "  var oldColor = color;",
    "  color = RT.Color.prototype.add(color, gOther);",
    "  color = RT.Color.prototype.blend(color, gOther);",
    "  var shadowInfo = new RT.Info();",
    "  if (useOverride) { shadowInfo = gOverride; }",
    "  if (shadowInfo.isHit) {",
    "    color = RT.Color.prototype.multiplyScalar(color, 0.5);",
    "  }",
    "  color.limit();",
    "  return color;",
    "}",
    "gBase = new RT.Color(0.8, 0.4);",
    "gOther = new RT.Color(0.2, 0.6);",
    "var hit = { isHit: true };",
    "var miss = { isHit: false };",
    // Hot path with override (hit) and without override (shadowInfo materializes!)
    "gOverride = hit;",
    "var r1 = shade(true);",
    "print(r1.red + ':' + r1.green + ':' + r1.blue);",
    "var r2 = shade(false);",
    "print(r2.red + ':' + r2.green + ':' + r2.blue);",
    "print(r1 instanceof RT.Color);",
    // Monkey-patch Color.prototype.limit -> must take slow path and observe patched method
    "gOverride = miss;",
    "var origLimit = RT.Color.prototype.limit;",
    "RT.Color.prototype.limit = function() { this.red = 7; };",
    "var r3 = shade(true);",
    "print(r3.red + ':' + r3.green);",
    "RT.Color.prototype.limit = origLimit;",
    // Monkey-patch Color.prototype.blend -> must fall back cleanly
    "var origBlend = RT.Color.prototype.blend;",
    "RT.Color.prototype.blend = function(c1, c2) { return new RT.Color(0.1, 0.2); };",
    "var r4 = shade(true);",
    "print(r4.red + ':' + r4.green + ':' + r4.blue);",
    "RT.Color.prototype.blend = origBlend;",
    // Monkey-patch RT.Color constructor -> nested new RT.Color() inside new RT.Info() must run patched ctor
    "var ctorHits = 0;",
    "var OrigColor = RT.Color;",
    "RT.Color = function(r, g) { ctorHits = ctorHits + 1; return new OrigColor(r, g); };",
    "RT.Color.prototype = OrigColor.prototype;",
    "var r5 = shade(true);",
    "print(ctorHits > 0);",
    "RT.Color = OrigColor;",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let inlDoneCount = 0;
  let inlNewDoneCount = 0;
  rewriteModule(lowered.value, {
    statement(node) {
      if (node.kind === "variable") {
        for (const d of node.declarations) {
          if (
            d !== undefined &&
            d.kind !== "object-binding" &&
            d.kind !== "array-binding"
          ) {
            if (d.name.startsWith("$inlDone")) inlDoneCount++;
            if (d.name.startsWith("$inlNewDone")) inlNewDoneCount++;
          }
        }
      }
      return node;
    },
  });
  assert.ok(
    inlDoneCount >= 5,
    "expected multiplyScalar, add, blend, multiplyScalar, and limit to inline into shade",
  );
  assert.ok(
    inlNewDoneCount >= 1,
    "expected new RT.Info() to inline into scalar slot",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "0.2:0.35:0.55",
    "0.4:0.7:1",
    "true",
    "7:0.7",
    "0.1:0.2:0.30000000000000004",
    "true",
  ]);
});

test("outer ScalarObjectSlot preserves rollback on mutating-method bailout, self-alias, throwing getters, aliases, and prototype setters", () => {
  const source = [
    "function Vec(x, y) { this.x = x; this.y = y; this.z = x + y; }",
    "Vec.prototype.add = function(a, b) { return new Vec(a.x + b.x, a.y + b.y); };",
    "Vec.prototype.scale = function(a, k) { return new Vec(a.x * k, a.y * k); };",
    "Vec.prototype.bump = function() { this.x = this.x + 1; this.y = this.y + 1; this.z = this.z + 1; };",
    "Vec.prototype.copyPlus = function(other) { this.x = this.x + 10; this.y = other.x + 1; };",
    // 1. Throwing getter in reassigned RHS must NOT corrupt existing scalar local
    "function testThrowInReassign(v1, bad) {",
    "  var cur = Vec.prototype.scale(v1, 2);",
    "  try {",
    "    cur = Vec.prototype.add(cur, bad);",
    "  } catch (e) {",
    "    return cur.x + ':' + cur.y + ':' + cur.z + ':' + e;",
    "  }",
    "  return 'no-throw';",
    "}",
    "var log = '';",
    "var badObj = { y: 1, z: 1 };",
    "Object.defineProperty(badObj, 'x', { get: function() { log = log + 'gx'; throw 'boom'; } });",
    "print(testThrowInReassign(new Vec(1, 2), badObj) + ':' + log);",
    // 2. Bailout midway through mutating method must NOT double-mutate `this.x`!
    "function testMutateBailout(yVal) {",
    "  var v = new Vec(5, yVal);",
    "  v.bump();",
    "  return v.x + ':' + v.y + ':' + v.z;",
    "}",
    "var yCalls = 0;",
    "var weirdY = { valueOf: function() { yCalls = yCalls + 1; return 10; } };",
    "print(testMutateBailout(10));",
    "print(testMutateBailout(weirdY) + ':yc=' + yCalls);",
    // 3. Self-aliased mutating method `v.copyPlus(v)` must observe updated `this.x` via `other.x`
    "function testSelfAlias() {",
    "  var v = new Vec(3, 0);",
    "  v.copyPlus(v);",
    "  return v.x + ':' + v.y;",
    "}",
    "print(testSelfAlias());",
    // 4. Chained anonymous intermediates + strict left-to-right argument evaluation order
    "var gKObj = null;",
    "function testChainOrder(a, b) {",
    "  var r = Vec.prototype.add(a, Vec.prototype.scale(b, gKObj.k));",
    "  return r.x + ':' + r.y + ':' + r.z;",
    "}",
    "var order = '';",
    "var aG = { y: 2, z: 3 };",
    "Object.defineProperty(aG, 'x', { get: function() { order = order + 'ax'; return 1; } });",
    "gKObj = {};",
    "Object.defineProperty(gKObj, 'k', { get: function() { order = order + 'k,'; return 10; } });",
    "print(testChainOrder(aG, new Vec(2, 3)) + ':' + order);",
    // 5. Prototype setter installed BEFORE construction must be invoked; installed AFTER must not shadow own prop
    "var setterHits = '';",
    "function testSetterAfter() {",
    "  var v = new Vec(1, 2);",
    "  Object.defineProperty(Vec.prototype, 'x', { set: function(val) { setterHits = setterHits + val + ','; }, configurable: true });",
    "  v.x = 99;",
    "  return v.x;",
    "}",
    "print(testSetterAfter() + ':after=' + setterHits);",
    "function testSetterBefore() {",
    "  var v = new Vec(4, 5);",
    "  return v.y;",
    "}",
    "print(testSetterBefore() + ':before=' + setterHits);",
    "delete Vec.prototype.x;",
    // 6. Escape/alias identity preserved across mutation and subsequent scalar reassignment
    "function testAliasIdentity() {",
    "  var c = new Vec(1, 2);",
    "  var alias = c;",
    "  c.x = 99;",
    "  c = Vec.prototype.scale(c, 2);",
    "  return alias.x + ':' + c.x + ':' + (alias === c);",
    "}",
    "print(testAliasIdentity());",
  ].join("\n");
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "2:4:6:boom:gx",
    "6:11:16",
    "6:11:16:yc=2",
    "13:14",
    "21:32:53:k,ax",
    "99:after=",
    "5:before=4,",
    "99:198:false",
  ]);
});

test("outer ScalarObjectSlot respects explicit TypeScript type contracts and does not bypass contract projection", () => {
  const source = [
    "function Pt(x: any, y: any) { this.x = x; this.y = y; }",
    "Pt.prototype.scale = function(a: any, k: any) { return new (Pt as any)(a.x * k, a.y * k); };",
    "export function checked() {",
    "  let p: { x: number; y: number } = new (Pt as any)(1, 2);",
    "  p = Pt.prototype.scale(p, 3);",
    "  return p.x + p.y;",
    "}",
  ].join("\n");
  const parsed = parseModule(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerSourceTextModule(
    eraseTypeSyntax(parsed.value, { typeExport: () => false }),
    undefined,
    undefined,
    true,
    false,
    parsed.value,
    true,
  );
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let contractProjections = 0;
  rewriteModule(lowered.value, {
    expression(node) {
      if (
        node.kind === "call" &&
        node.callee.kind === "identifier" &&
        node.callee.name === "projectPropertyContract"
      ) {
        contractProjections++;
      }
      return node;
    },
  });
  assert.ok(
    contractProjections >= 2,
    "expected projectPropertyContract on both declaration and reassignment of typed local p",
  );
});

test("base class constructors inline via createConstructedObject0..N and scalar-replace non-escaping instances", () => {
  const source = [
    "class Empty {}",
    "class Pair {",
    "  constructor(a, b) { this.a = a; this.b = b; }",
    "  sum() { return this.a + this.b; }",
    "}",
    "const ExprPair = class {",
    "  constructor(x, y) { this.x = x; this.y = y; }",
    "};",
    "class TreeNode {",
    "  constructor(left, right) { this.left = left; this.right = right; }",
    "}",
    "function buildTree(d) {",
    "  return d > 0 ? new TreeNode(buildTree(d - 1), buildTree(d - 1)) : new TreeNode(null, null);",
    "}",
    "function countTree(n) {",
    "  return n.left === null ? 1 : 1 + countTree(n.left) + countTree(n.right);",
    "}",
    "function testAll() {",
    "  let s = 0;",
    "  for (let i = 0; i < 5; i++) {",
    "    const e = new Empty();",
    "    if (e instanceof Empty && Object.getPrototypeOf(e) === Empty.prototype) s += 1;",
    "    const p = new Pair(i, i + 10);",
    "    s += p.a + p.b;",
    "    const ep = new ExprPair(i, 2);",
    "    s += ep.x * ep.y;",
    "  }",
    "  const escaping = new Pair(3, 4);",
    "  return s + ':' + escaping.sum() + ':' + (escaping instanceof Pair) + ':' + (escaping.constructor === Pair) + ':' + countTree(buildTree(3));",
    "}",
    "print(testAll());",
  ].join("\n");
  const parsed = parseScript(createSourceTextView(source));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const lowered = lowerWithInline(parsed.value, source);
  assert.ok(lowered.ok, JSON.stringify(lowered));
  let ctor0Calls = 0;
  let ctor2Calls = 0;
  let warmCalls = 0;
  let scriptEntryConstructs = 0;
  rewriteModule(lowered.value, {
    expression(node) {
      if (node.kind === "call" && node.callee.kind === "identifier") {
        if (node.callee.name === "createConstructedObject0") ctor0Calls++;
        if (node.callee.name === "createConstructedObject2") ctor2Calls++;
        if (node.callee.name === "warmConstructSite") warmCalls++;
        if (node.callee.name === "resolveScriptConstructEntry")
          scriptEntryConstructs++;
      }
      return node;
    },
  });
  assert.ok(
    ctor0Calls >= 1,
    "expected createConstructedObject0 for new Empty()",
  );
  assert.ok(
    ctor2Calls >= 2,
    "expected createConstructedObject2 for escaping TreeNode/Pair",
  );
  assert.ok(
    warmCalls >= 3,
    "expected warmConstructSite for class constructors",
  );
  assert.ok(
    scriptEntryConstructs >= 1,
    "expected resolveScriptConstructEntry fallback path",
  );
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, ["95:7:true:true:15"]);
});

test("base class fast paths preserve full ECMAScript class semantics and edge cases", () => {
  const source = [
    "class Empty {}",
    "class Pair {",
    "  constructor(a, b) { this.a = a; this.b = b; }",
    "  tag() { return this.a + ':' + this.b; }",
    "}",
    // Non-inlined base class (loop in constructor -> uses direct script entry)
    "class Accum {",
    "  constructor(n) {",
    "    let total = 0;",
    "    for (let i = 1; i <= n; i++) total += i;",
    "    this.total = total;",
    "  }",
    "}",
    // Default parameter side effect must NOT run when called without `new`
    "let defaultRan = 0;",
    "class Guarded {",
    "  constructor(x = (defaultRan++, 1)) { this.x = x; }",
    "}",
    // Explicit object vs primitive return values
    "const overrideObj = { custom: 99 };",
    "class ReturnTest {",
    "  constructor(mode) {",
    "    this.orig = 1;",
    "    if (mode === 'obj') return overrideObj;",
    "    if (mode === 'num') return 42;",
    "    if (mode === 'str') return 'hi';",
    "    if (mode === 'null') return null;",
    "  }",
    "}",
    // new.target observation
    "class TargetCheck {",
    "  constructor() { this.nt = new.target; }",
    "}",
    // Subclassing / extends / super()
    "class SubPair extends Pair {",
    "  constructor(a, b, c) { super(a, b); this.c = c; }",
    "  tag() { return super.tag() + ':' + this.c; }",
    "}",
    "class ImplicitSub extends Pair {}",
    "class NullBase extends null {",
    "  constructor() { return Object.create(new.target.prototype); }",
    "}",
    // Fields, private fields, private methods, static blocks
    "const order = [];",
    "class WithElements {",
    "  #secret = (order.push('privField'), 7);",
    "  pub = (order.push('pubField'), 11);",
    "  #getSecret() { return this.#secret; }",
    "  constructor(x) { order.push('ctor'); this.x = x + this.#getSecret(); }",
    "}",
    // Named class expression immutable inner binding
    "let OuterAlias = class InnerClass {",
    "  constructor() { this.self = InnerClass; }",
    "};",
    "const OrigInner = OuterAlias;",
    "OuterAlias = function() {};",
    // 1. Calling classes without `new` throws TypeError (both inline-eligible, empty, and non-inlined)
    "function checkNoNew(fn) {",
    "  try { fn(); return 'no-throw'; } catch (e) { return e instanceof TypeError ? 'TypeError' : 'other'; }",
    "}",
    "let directCallErr = '';",
    "try { Empty(); } catch (e) { directCallErr += (e instanceof TypeError ? 'E' : 'x'); }",
    "try { Pair(1, 2); } catch (e) { directCallErr += (e instanceof TypeError ? 'P' : 'x'); }",
    "try { Accum(3); } catch (e) { directCallErr += (e instanceof TypeError ? 'A' : 'x'); }",
    "try { Guarded(); } catch (e) { directCallErr += (e instanceof TypeError ? 'G' : 'x'); }",
    "try { Pair.call(null, 1, 2); } catch (e) { directCallErr += (e instanceof TypeError ? 'C' : 'x'); }",
    "try { Reflect.apply(Pair, null, [1, 2]); } catch (e) { directCallErr += (e instanceof TypeError ? 'R' : 'x'); }",
    "print('noNew=' + directCallErr + ':' + checkNoNew(Empty) + ':' + checkNoNew(Pair) + ':' + defaultRan);",
    // 2. Dynamic construction via helper (hits direct script entry, not static inline)
    "function makeDyn(C, a, b) { return new C(a, b); }",
    "const dynEmpty = makeDyn(Empty);",
    "const dynPair = makeDyn(Pair, 5, 6);",
    "const dynAccum = makeDyn(Accum, 4);",
    "print('dyn=' + (dynEmpty instanceof Empty) + ':' + dynPair.tag() + ':' + dynAccum.total);",
    // 3. Explicit object vs primitive return
    "const rObj = new ReturnTest('obj');",
    "const rNum = new ReturnTest('num');",
    "const rStr = new ReturnTest('str');",
    "const rNull = new ReturnTest('null');",
    "print('ret=' + (rObj === overrideObj) + ':' + (rNum instanceof ReturnTest) + ':' + rNum.orig + ':' + (rStr instanceof ReturnTest) + ':' + (rNull instanceof ReturnTest));",
    // 4. new.target & Reflect.construct
    "function OtherTarget() {}",
    "OtherTarget.prototype.marker = 'other';",
    "const tDirect = new TargetCheck();",
    "const tReflect = Reflect.construct(TargetCheck, [], OtherTarget);",
    "const pReflect = Reflect.construct(Pair, [8, 9], OtherTarget);",
    "print('nt=' + (tDirect.nt === TargetCheck) + ':' + (tReflect.nt === OtherTarget) + ':' + (Object.getPrototypeOf(tReflect) === OtherTarget.prototype) + ':' + pReflect.marker + ':' + pReflect.a + ':' + pReflect.b);",
    // 5. Subclasses & super()
    "const sp = new SubPair(1, 2, 3);",
    "const isub = new ImplicitSub(4, 5);",
    "const nb = new NullBase();",
    "print('sub=' + sp.tag() + ':' + (sp instanceof Pair) + ':' + (sp instanceof SubPair) + ':' + isub.tag() + ':' + (nb instanceof NullBase) + ':' + (Object.getPrototypeOf(NullBase.prototype) === null));",
    // 6. Fields, private fields/methods, initialization order
    "const we = new WithElements(10);",
    "print('el=' + order.join(',') + ':' + we.pub + ':' + we.x);",
    // 7. Inner immutable class name preserved after outer reassignment
    "const innerInst = new OrigInner();",
    "print('inner=' + (innerInst.self === OrigInner));",
    // 8. Non-writable / non-configurable prototype
    "const pDesc = Object.getOwnPropertyDescriptor(Pair, 'prototype');",
    "print('pdesc=' + pDesc.writable + ':' + pDesc.enumerable + ':' + pDesc.configurable);",
    // 9. Prototype mutation invalidates cached ConstructSite via propertyEpochTick
    "const setterLog = [];",
    "function makePair(a, b) { return new Pair(a, b); }",
    "const p1 = makePair(1, 2);",
    "Object.defineProperty(Pair.prototype, 'a', { set(v) { setterLog.push(v); }, configurable: true });",
    "const p2 = makePair(77, 88);",
    "delete Pair.prototype.a;",
    "print('protoMut=' + p1.a + ':' + setterLog.join(',') + ':' + ('a' in p2) + ':' + p2.b);",
    // 10. Reassigning class binding invalidates inline guard
    "class Reassignable { constructor(v) { this.v = v; } }",
    "function makeR(v) { return new Reassignable(v); }",
    "const r1 = makeR(10);",
    "Reassignable = class { constructor(v) { this.v = v * 100; } };",
    "const r2 = makeR(10);",
    "print('reassign=' + r1.v + ':' + r2.v);",
    // 11. Proxy wrapping a base class
    "let proxyCalls = 0;",
    "const PProxy = new Proxy(Pair, { construct(t, args, nt) { proxyCalls++; return Reflect.construct(t, args, nt); } });",
    "const pp = new PProxy(3, 4);",
    "print('proxy=' + proxyCalls + ':' + pp.a + ':' + pp.b);",
  ].join("\n");
  const realm = createLoweredRealm(lowerWithInline);
  assert.equal(realm.run(source), "none");
  assert.deepEqual(realm.printed, [
    "noNew=EPAGCR:TypeError:TypeError:0",
    "dyn=true:5:6:10",
    "ret=true:true:1:true:true",
    "nt=true:true:true:other:8:9",
    "sub=1:2:3:true:true:4:5:true:true",
    "el=privField,pubField,ctor:11:17",
    "inner=true",
    "pdesc=false:false:false",
    "protoMut=1:77:false:88",
    "reassign=10:1000",
    "proxy=1:3:4",
  ]);
});
