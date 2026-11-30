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
