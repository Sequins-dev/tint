import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createFunctionBuilder,
  type FunctionBuilder,
  type FunctionIR,
  type ModuleIR,
  type ScalarType,
} from "@tint/ir/scalar";
import { decodeStackMaps, emitModule } from "@tint/codegen/aarch64/scalar";
import {
  nativeStackMapCompactByteVersion,
  nativeStackMapTransitionTable,
} from "@tint/abi/host";
import { createNativeRootScan } from "@tint/native-runtime/tracing";
import type { ImageAddressTarget } from "@tint/abi/relocation";
import { encodeLayout, type Instruction } from "@tint/codegen/x86_64/isa";
import {
  emitModule as emitX64Module,
  imageRelocations,
} from "@tint/codegen/x86_64/scalar";
import { appendHostedEntry } from "@tint/codegen/x86_64/startup";
import { buildElfExecutable } from "@tint/image/linux/elf";
import {
  darwinAArch64Target,
  linuxAArch64Target,
  linuxX86_64Target,
} from "@tint/platform/target";
import {
  buildFreestandingScalarProgram,
  compileScalarModule,
} from "@tint/compiler/native/scalar";
import { nativeArtifact, runNativeBatch } from "./native-target-runner.ts";

const span = { start: 0, end: 0 };
class Fixture {
  readonly ir: FunctionBuilder;
  constructor(id = 0, types: readonly ScalarType[] = []) {
    this.ir = createFunctionBuilder(id, "fixture" + id, types, "number");
  }
  constant(value: number | boolean): number {
    const id = this.ir.next();
    this.ir.emit({ ...span, kind: "constant", id, value });
    return id;
  }
  unary(operator: string, operand: number): number {
    const id = this.ir.next();
    this.ir.emit({ ...span, kind: "unary", id, operator, operand });
    return id;
  }
  binary(operator: string, left: number, right: number): number {
    const id = this.ir.next();
    this.ir.emit({ ...span, kind: "binary", id, operator, left, right });
    return id;
  }
  wrap(value: number): number {
    const id = this.ir.next();
    this.ir.emit({ ...span, kind: "general-wrap", id, value });
    return id;
  }
  unboxNumber(value: number): number {
    const id = this.ir.next();
    this.ir.emit({ ...span, kind: "general-value", type: "number", id, value });
    return id;
  }
  call(target: number, args: number[]): number {
    const id = this.ir.next();
    this.ir.emit({ ...span, kind: "call", target, id, arguments: args });
    return id;
  }
  branch(condition: number, consequent: number, alternate: number): void {
    this.ir.end({ ...span, kind: "branch", condition, consequent, alternate });
  }
  finish(value: number): FunctionIR {
    this.ir.end({ ...span, kind: "return", value });
    return this.ir.finish();
  }
  check(checks: number[]): FunctionIR {
    let passed = this.constant(0);
    for (const check of checks)
      passed = this.binary("+", passed, this.unary("boolean-number", check));
    const success = this.ir.block();
    const failure = this.ir.block();
    this.branch(
      this.binary("===", passed, this.constant(checks.length)),
      success,
      failure,
    );
    this.ir.at(success);
    this.ir.end({ ...span, kind: "return", value: this.constant(42) });
    this.ir.at(failure);
    // Checks are accumulated in the entry. Give each group its own image.
    return this.finish(this.constant(1));
  }
}

function pressure(): ModuleIR {
  const main = new Fixture();
  const helper = new Fixture(1, ["number"]);
  const live = Array.from({ length: 48 }, (_, i) => main.constant(i + 1));
  const result = main.call(1, [main.constant(7)]);
  const sum = live.reduce((a, b) => main.binary("+", a, b), result);
  return {
    functions: [
      main.check([main.binary("===", sum, main.constant(1183))]),
      helper.finish(helper.ir.load(0)),
    ],
  };
}

function overflow(): ModuleIR {
  const types: ScalarType[] = ["general", "number", "boolean", "general"];
  types.push(
    ...Array<ScalarType>(8).fill("number"),
    "boolean",
    "number",
    "boolean",
  );
  const values = [
    31,
    19,
    false,
    37,
    2,
    3,
    5,
    7,
    11,
    13,
    17,
    23,
    false,
    29,
    true,
  ];
  const main = new Fixture();
  const helper = new Fixture(1, types);
  return {
    functions: [
      main.finish(
        main.call(
          1,
          values.map((value, i) => {
            const id = main.constant(value);
            return types[i] === "general" ? main.wrap(id) : id;
          }),
        ),
      ),
      helper.check(
        values.map((value, i) => {
          const id = helper.ir.load(i);
          return helper.binary(
            "===",
            types[i] === "general" ? helper.unboxNumber(id) : id,
            helper.constant(value),
          );
        }),
      ),
    ],
  };
}

function numbers(): ModuleIR {
  const f = new Fixture();
  const checks: number[] = [];
  for (const [operator, left, right, expected] of [
    ["+", 0.25, 0.5, 0.75],
    ["-", 3.5, 1.25, 2.25],
    ["*", -0.5, 2, -1],
    ["/", 1, -0, -Infinity],
    ["/", -2147483648, -1, 2147483648],
    ["/", 1, 0, Infinity],
    ["%", -2147483648, -1, -0],
    ["%", 1, 0, NaN],
    ["%", Infinity, 2, NaN],
    ["%", 3, Infinity, 3],
    ["%", Number.MAX_VALUE, 7, Number.MAX_VALUE % 7],
    ["%", Number.MIN_VALUE * 7, Number.MIN_VALUE * 3, Number.MIN_VALUE],
    ["min", -0, 0, -0],
    ["min", 1, NaN, NaN],
    ["max", -0, 0, 0],
    ["max", NaN, 1, NaN],
  ] as const) {
    const value = f.binary(operator, f.constant(left), f.constant(right));
    if (Number.isNaN(expected)) checks.push(f.binary("!==", value, value));
    else if (expected === 0)
      checks.push(
        f.binary(
          "===",
          f.binary("/", f.constant(1), value),
          f.constant(1 / expected),
        ),
      );
    else checks.push(f.binary("===", value, f.constant(expected)));
  }
  for (const [operator, input, expected] of [
    ["-", 0, -0],
    ["sqrt", -0, -0],
    ["sqrt", 9, 3],
    ["ceil", -0.5, -0],
    ["ceil", 0.25, 1],
    ["ceil", Infinity, Infinity],
    ["trunc", -0.5, -0],
    ["trunc", -2.75, -2],
    ["trunc", -(2 ** 60), -(2 ** 60)],
    ["is-integer", Infinity, false],
    ["is-integer", NaN, false],
    ["is-integer", 0.5, false],
    ["is-integer", 2 ** 60, true],
    ["is-integer", -0, true],
    ["!", NaN, true],
    ["!", -0, true],
    ["truthy", Infinity, true],
  ] as const) {
    const value = f.unary(operator, f.constant(input));
    checks.push(
      Object.is(expected, -0)
        ? f.binary(
            "===",
            f.binary("/", f.constant(1), value),
            f.constant(-Infinity),
          )
        : f.binary("===", value, f.constant(expected)),
    );
  }
  for (const operator of ["===", "==", "<", "<=", ">", ">="])
    checks.push(
      f.unary("!", f.binary(operator, f.constant(NaN), f.constant(1))),
    );
  for (const operator of ["!==", "!="])
    checks.push(f.binary(operator, f.constant(1), f.constant(NaN)));
  checks.push(f.binary("===", f.constant(-0), f.constant(0)));
  return { functions: [f.check(checks)] };
}

function words(): ModuleIR {
  const f = new Fixture();
  const checks: number[] = [];
  for (const [operator, left, right, expected] of [
    ["imul", 0x7fffffff, 2, -2],
    ["imul", -2147483648, -1, -2147483648],
    ["imul", 0xffffffff, 0, 0],
    ["imul", 2 ** 83 + 2 ** 31, 1, -2147483648],
    ["imul", 2 ** 84, 1, 0],
    ["|", -(2 ** 63 + 2048), 0, -2048],
    ["|", -123.9, 0, -123],
    ["|", NaN, 7, 7],
    ["&", Infinity, -1, 0],
    ["^", -1, 0x80000000, 0x7fffffff],
    ["<<", 1, 63, -2147483648],
    [">>", 0x80000000, 63, -1],
    [">>>", -1, 0, 0xffffffff],
  ] as const) {
    checks.push(
      f.binary(
        "===",
        f.binary(operator, f.constant(left), f.constant(right)),
        f.constant(expected),
      ),
    );
  }
  checks.push(f.binary("===", f.unary("~", f.constant(-0)), f.constant(-1)));
  return { functions: [f.check(checks)] };
}

function fusedBranchesAndWords(): ModuleIR {
  const f = new Fixture();
  const score = f.ir.slot("number");
  f.ir.save(score, f.constant(0));
  let expectedScore = 0;

  function expectBranch(
    makeCondition: () => number,
    expected: boolean,
    consequentFirst: boolean,
  ): void {
    expectedScore++;
    const consequent = f.ir.block();
    const alternate = f.ir.block();
    const next = f.ir.block();
    const first = consequentFirst ? consequent : alternate;
    const second = consequentFirst ? alternate : consequent;
    // Emit blocks in the requested order so both consequent-fallthrough and
    // alternate-fallthrough paths of emitBranchOnCc / emitFusedBranch execute.
    f.branch(makeCondition(), consequent, alternate);
    for (const block of [first, second]) {
      f.ir.at(block);
      if ((block === consequent) === expected)
        f.ir.save(score, f.binary("+", f.ir.load(score), f.constant(1)));
      f.ir.end({ ...span, kind: "jump", target: next });
    }
    f.ir.at(next);
  }

  const pairs: readonly (readonly [number, number])[] = [
    [1, 2],
    [2, 2],
    [3, 2],
    [-0, 0],
    [NaN, 1],
    [1, NaN],
    [NaN, NaN],
  ];
  const ops: readonly (readonly [string, (a: number, b: number) => boolean])[] =
    [
      ["<", (a, b) => a < b],
      ["<=", (a, b) => a <= b],
      [">", (a, b) => a > b],
      [">=", (a, b) => a >= b],
      ["===", (a, b) => a === b],
      ["!==", (a, b) => a !== b],
    ];
  for (const [operator, evalOp] of ops) {
    for (const [a, b] of pairs) {
      const expected = evalOp(a, b);
      for (const consequentFirst of [true, false]) {
        expectBranch(
          () => f.binary(operator, f.constant(a), f.constant(b)),
          expected,
          consequentFirst,
        );
      }
    }
  }
  for (const flag of [true, false]) {
    expectBranch(() => f.unary("!", f.constant(flag)), !flag, true);
    expectBranch(() => f.unary("truthy", f.constant(flag)), flag, false);
    expectBranch(
      () => f.binary("===", f.constant(flag), f.constant(true)),
      flag,
      true,
    );
    expectBranch(
      () => f.binary("!==", f.constant(flag), f.constant(true)),
      !flag,
      false,
    );
  }

  // Exercise wordBinaryImmediate (constant RHS and commutative constant LHS)
  // and both fast-path and slow-path branches of emitToWord.
  const dyn = f.ir.slot("number");
  for (const [operator, value, constant, expected, swap] of [
    ["&", 0x12345678, 0xff, 0x78, false],
    ["&", 0x12345678, -1, 0x12345678, false],
    ["&", 2 ** 32 + 5, 7, 5, true],
    ["|", -123.9, 0, -123, false],
    ["|", NaN, 7, 7, false],
    ["|", -2147483648, 0, -2147483648, false],
    ["^", 0x55555555, 0x0f0f0f0f, 0x5a5a5a5a, true],
    ["<<", 1, 31, -2147483648, false],
    ["<<", 2 ** 32 + 3, 2, 12, false],
    [">>", -8, 1, -4, false],
    [">>", 0x80000000, 31, -1, false],
    [">>>", -1, 0, 0xffffffff, false],
    [">>>", 2 ** 32 + 5, 0, 5, false],
    [">>>", 0x80000000, 1, 0x40000000, false],
    ["imul", 0x7fffffff, 2, -2, false],
    ["imul", -2147483648, -1, -2147483648, true],
    ["imul", Infinity, 3, 0, false],
  ] as const) {
    f.ir.save(dyn, f.constant(value));
    const lhs = swap ? f.constant(constant) : f.ir.load(dyn);
    const rhs = swap ? f.ir.load(dyn) : f.constant(constant);
    expectBranch(
      () => f.binary("===", f.binary(operator, lhs, rhs), f.constant(expected)),
      true,
      true,
    );
  }

  const ok = f.ir.block();
  const bad = f.ir.block();
  f.branch(
    f.binary("===", f.ir.load(score), f.constant(expectedScore)),
    ok,
    bad,
  );
  f.ir.at(ok);
  f.ir.end({ ...span, kind: "return", value: f.constant(42) });
  f.ir.at(bad);
  return { functions: [f.finish(f.constant(1))] };
}

function completion(caught: boolean): ModuleIR {
  const entry = new Fixture();
  const relay = new Fixture(1);
  const thrower = new Fixture(2);
  const value = thrower.constant(42);
  const boxed = thrower.wrap(value);
  thrower.ir.end({ ...span, kind: "throw", value: boxed });
  if (!caught)
    return {
      functions: [
        entry.finish(entry.call(1, [])),
        relay.finish(relay.call(2, [])),
        thrower.ir.finish(),
      ],
    };
  const exception = entry.ir.slot("general");
  const handler = entry.ir.block();
  entry.ir.end({ ...span, kind: "return", value: entry.call(1, []) });
  entry.ir.at(handler);
  const fn = entry.finish(entry.unboxNumber(entry.ir.load(exception)));
  return {
    functions: [
      {
        ...fn,
        blocks: [
          { ...fn.blocks[0]!, exception: { target: handler, slot: exception } },
          fn.blocks[1]!,
        ],
      },
      relay.finish(relay.call(2, [])),
      thrower.ir.finish(),
    ],
  };
}

function switchAndLoop(): ModuleIR {
  const f = new Fixture();
  const slot = f.ir.slot("number");
  const loop = f.ir.block();
  const secondCase = f.ir.block();
  const fallback = f.ir.block();
  const hit = f.ir.block();
  f.ir.save(slot, f.constant(0));
  f.ir.end({ ...span, kind: "jump", target: loop });
  // Scalar IR represents a lowered switch as a chain of conditional branches.
  f.ir.at(loop);
  f.branch(f.binary("===", f.ir.load(slot), f.constant(1)), hit, secondCase);
  f.ir.at(secondCase);
  f.branch(f.binary("===", f.ir.load(slot), f.constant(0)), fallback, hit);
  f.ir.at(fallback);
  f.ir.save(slot, f.binary("+", f.ir.load(slot), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: loop });
  f.ir.at(hit);
  return {
    functions: [f.finish(f.binary("+", f.ir.load(slot), f.constant(41)))],
  };
}

function integerSlotLoops(): ModuleIR {
  // Function 3: callee that also uses an integer slot register (r12) so caller's
  // callee-saved register preservation across calls is exercised.
  const idFn = new Fixture(3, ["number"]);
  const k = idFn.ir.slot("number");
  const out = idFn.ir.slot("number");
  const idHead = idFn.ir.block();
  const idBody = idFn.ir.block();
  const idDone = idFn.ir.block();
  idFn.ir.save(k, idFn.constant(0));
  idFn.ir.save(out, idFn.ir.load(0));
  idFn.ir.end({ ...span, kind: "jump", target: idHead });
  idFn.ir.at(idHead);
  idFn.branch(
    idFn.binary("<", idFn.ir.load(k), idFn.constant(2)),
    idBody,
    idDone,
  );
  idFn.ir.at(idBody);
  idFn.ir.save(out, idFn.binary("+", idFn.ir.load(out), idFn.constant(0)));
  idFn.ir.save(k, idFn.binary("+", idFn.ir.load(k), idFn.constant(1)));
  idFn.ir.end({ ...span, kind: "jump", target: idHead });
  idFn.ir.at(idDone);
  const idFunction: FunctionIR = {
    ...idFn.finish(idFn.ir.load(out)),
    integerSlots: [k, out],
  };

  // Function 1: 4 hot integer slots (i, limit, acc, mask -> r12..r15), covering
  // negative values, +, -, &, |, ^, <<, >>, >>>, imul, signed comparisons, and
  // non-whitelisted fallback materialization via call(idFn, [i]).
  const loopFn = new Fixture(1, ["number", "number"]);
  const iSlot = loopFn.ir.slot("number");
  const limitSlot = loopFn.ir.slot("number");
  const accSlot = loopFn.ir.slot("number");
  const maskSlot = loopFn.ir.slot("number");
  const head = loopFn.ir.block();
  const body = loopFn.ir.block();
  const done = loopFn.ir.block();
  loopFn.ir.save(iSlot, loopFn.ir.load(0));
  loopFn.ir.save(limitSlot, loopFn.ir.load(1));
  loopFn.ir.save(accSlot, loopFn.constant(0));
  loopFn.ir.save(maskSlot, loopFn.constant(0));
  loopFn.ir.end({ ...span, kind: "jump", target: head });
  loopFn.ir.at(head);
  loopFn.branch(
    loopFn.binary("<", loopFn.ir.load(iSlot), loopFn.ir.load(limitSlot)),
    body,
    done,
  );
  loopFn.ir.at(body);
  const echoed = loopFn.call(3, [loopFn.ir.load(iSlot)]);
  loopFn.ir.save(accSlot, loopFn.binary("+", loopFn.ir.load(accSlot), echoed));
  const scaled = loopFn.binary(
    "imul",
    loopFn.ir.load(iSlot),
    loopFn.constant(3),
  );
  loopFn.ir.save(accSlot, loopFn.binary("+", loopFn.ir.load(accSlot), scaled));
  const shl = loopFn.binary("<<", loopFn.ir.load(iSlot), loopFn.constant(1));
  const low = loopFn.binary("&", loopFn.ir.load(iSlot), loopFn.constant(3));
  loopFn.ir.save(maskSlot, loopFn.binary("^", loopFn.ir.load(maskSlot), shl));
  loopFn.ir.save(maskSlot, loopFn.binary("|", loopFn.ir.load(maskSlot), low));
  loopFn.ir.save(
    maskSlot,
    loopFn.binary(">>>", loopFn.ir.load(maskSlot), loopFn.constant(1)),
  );
  loopFn.ir.save(
    iSlot,
    loopFn.binary("+", loopFn.ir.load(iSlot), loopFn.constant(1)),
  );
  loopFn.ir.end({ ...span, kind: "jump", target: head });
  loopFn.ir.at(done);
  const sarCheck = loopFn.binary(
    "===",
    loopFn.binary(">>", loopFn.ir.load(0), loopFn.constant(1)),
    loopFn.constant(-2),
  );
  const geCheck = loopFn.binary(
    ">=",
    loopFn.ir.load(iSlot),
    loopFn.ir.load(limitSlot),
  );
  const combined = loopFn.binary(
    "+",
    loopFn.binary("+", loopFn.ir.load(accSlot), loopFn.ir.load(maskSlot)),
    loopFn.binary(
      "+",
      loopFn.unary("boolean-number", sarCheck),
      loopFn.unary("boolean-number", geCheck),
    ),
  );
  const loopFunction: FunctionIR = {
    ...loopFn.finish(combined),
    integerSlots: [iSlot, limitSlot, accSlot, maskSlot],
  };

  // Function 2: bounded safeIntegerSlots (> 2^31, <= 2^48).
  const safeFn = new Fixture(2, ["number", "number"]);
  const sIdx = safeFn.ir.slot("number");
  const sLimit = safeFn.ir.slot("number");
  const sAcc = safeFn.ir.slot("number");
  const sHead = safeFn.ir.block();
  const sBody = safeFn.ir.block();
  const sDone = safeFn.ir.block();
  safeFn.ir.save(sIdx, safeFn.constant(0));
  safeFn.ir.save(sLimit, safeFn.ir.load(1));
  safeFn.ir.save(sAcc, safeFn.ir.load(0));
  safeFn.ir.end({ ...span, kind: "jump", target: sHead });
  safeFn.ir.at(sHead);
  safeFn.branch(
    safeFn.binary("<", safeFn.ir.load(sIdx), safeFn.ir.load(sLimit)),
    sBody,
    sDone,
  );
  safeFn.ir.at(sBody);
  safeFn.ir.save(
    sAcc,
    safeFn.binary("+", safeFn.ir.load(sAcc), safeFn.constant(1000000000)),
  );
  safeFn.ir.save(
    sAcc,
    safeFn.binary("-", safeFn.ir.load(sAcc), safeFn.constant(100000000)),
  );
  safeFn.ir.save(
    sIdx,
    safeFn.binary("+", safeFn.ir.load(sIdx), safeFn.constant(1)),
  );
  safeFn.ir.end({ ...span, kind: "jump", target: sHead });
  safeFn.ir.at(sDone);
  const lowByte = safeFn.binary(
    "&",
    safeFn.ir.load(sAcc),
    safeFn.constant(0xff),
  );
  const safeFunction: FunctionIR = {
    ...safeFn.finish(safeFn.binary("+", safeFn.ir.load(sAcc), lowByte)),
    safeIntegerSlots: [sIdx, sLimit, sAcc],
    safeIntegerBounds: [100, 100, 0x100000000000],
  };

  let expectedAcc = 0;
  let expectedMask = 0;
  for (let i = -3; i < 6; i++) {
    expectedAcc += i + Math.imul(i, 3);
    expectedMask = ((expectedMask ^ (i << 1)) | (i & 3)) >>> 1;
  }
  const expectedLoop = expectedAcc + expectedMask + 2;
  const expectedSafe = 7700000000 + (7700000000 & 0xff);

  const main = new Fixture(0);
  const r1 = main.call(1, [main.constant(-3), main.constant(6)]);
  const r2 = main.call(2, [main.constant(5000000000), main.constant(3)]);
  return {
    functions: [
      main.check([
        main.binary("===", r1, main.constant(expectedLoop)),
        main.binary("===", r2, main.constant(expectedSafe)),
      ]),
      loopFunction,
      safeFunction,
      idFunction,
    ],
  };
}

function gotImportImage(): Uint8Array {
  const eax = { kind: "gpr", width: 32, index: 0 } as const;
  const edi = { kind: "gpr", width: 32, index: 7 } as const;
  const external = new Map<string, ImageAddressTarget>([
    ["pid", { kind: "import", name: "getpid" }],
  ]);
  const instructions: Instruction[] = [
    {
      op: "call",
      target: {
        kind: "mem",
        width: 64,
        address: { kind: "rip", disp: { kind: "label", label: "pid" } },
      },
    },
    { op: "mov", dst: edi, src: { kind: "imm32", value: 1 } },
    { op: "test", dst: eax, src: eax },
    { op: "jcc", cc: "le", target: { kind: "label", label: "exit" } },
    { op: "mov", dst: edi, src: { kind: "imm32", value: 42 } },
    { op: "label", name: "exit" },
    { op: "mov", dst: eax, src: { kind: "imm32", value: 60 } },
    { op: "syscall" },
  ];
  const encoded = encodeLayout(instructions, (name) => external.has(name));
  const image = buildElfExecutable({
    code: encoded.bytes,
    entryOffset: 0,
    maxByteLength: 1 << 20,
    linux: { arch: "x86_64" },
    imports: ["getpid"],
    ...imageRelocations(encoded.externalFixups, external),
  });
  assert.ok(image.ok, JSON.stringify(!image.ok && image.error));
  return image.value.bytes;
}

test("external RIP fixups use the complete instruction length and check signed reach", () => {
  const external = new Map<string, ImageAddressTarget>([
    ["data", { kind: "data", offset: 0 }],
  ]);
  const encoded = encodeLayout(
    [
      {
        op: "mov",
        dst: {
          kind: "mem",
          width: 32,
          address: {
            kind: "rip",
            disp: { kind: "label", label: "data", addend: 2 },
          },
        },
        src: { kind: "imm32", value: 42 },
      },
    ],
    (name) => external.has(name),
  );
  const { addressFixups, patchAddress } = imageRelocations(
    encoded.externalFixups,
    external,
  );
  const field = addressFixups[0]!.offset;
  const site = 0x100000000;
  const next = site + encoded.bytes.length - field;
  const view = new DataView(encoded.bytes.buffer);
  assert.equal(
    patchAddress(encoded.bytes, 0, field, next - 2 - 0x80000000, site),
    "complete",
  );
  assert.equal(view.getInt32(field, true), -0x80000000);
  assert.equal(
    patchAddress(encoded.bytes, 0, field, next - 2 + 0x7fffffff, site),
    "complete",
  );
  assert.equal(view.getInt32(field, true), 0x7fffffff);
  assert.equal(
    patchAddress(encoded.bytes, 0, field, next - 2 + 0x80000000, site),
    "range",
  );
  assert.equal(
    patchAddress(encoded.bytes, 0, field, next - 2 - 0x80000001, site),
    "range",
  );
  assert.equal(view.getInt32(encoded.bytes.length - 4, true), 42);
});

const fixtures = [
  {
    name: "call and live values across a branch",
    module: pressure(),
    status: 42,
  },
  { name: "mixed overflow arguments", module: overflow(), status: 42 },
  {
    name: "lowered switch and backward branch",
    module: switchAndLoop(),
    status: 42,
  },
  { name: "binary64 and unordered comparisons", module: numbers(), status: 42 },
  { name: "ToInt32 and wrapping arithmetic", module: words(), status: 42 },
  {
    name: "fused compare-branch and immediate bitwise ops",
    module: fusedBranchesAndWords(),
    status: 42,
  },
  {
    name: "callee-saved integer and safe-integer slot loops",
    module: integerSlotLoops(),
    status: 42,
  },
  {
    name: "caught completion across two calls",
    module: completion(true),
    status: 42,
  },
  {
    name: "uncaught completion across two calls",
    module: completion(false),
    status: 1,
  },
];

test("freestanding scalar dispatch emits x86-64 ELF images", () => {
  for (const fixture of fixtures) {
    const image = buildFreestandingScalarProgram(
      fixture.module,
      0,
      linuxX86_64Target,
    );
    assert.ok(image.ok, fixture.name + " " + JSON.stringify(image));
    assert.equal(new DataView(image.value.buffer).getUint16(18, true), 62);
  }
});

test("ARM scalar dispatch preserves bytes and metadata on both output targets", () => {
  const module = pressure();
  for (const target of [darwinAArch64Target, linuxAArch64Target]) {
    const emission = compileScalarModule(module, target);
    assert.deepEqual(emission, {
      arch: "aarch64",
      emission: emitModule(module, { hostABI: target.hostABI }),
    });
  }
});

test("x86-64 byte-PC maps relocate live homes across managed and transition frames", () => {
  const entry = new Fixture(0, ["Uint8Array", "general", "Uint8Array"]);
  const relay = new Fixture(1, ["Uint8Array", "general"]);
  const leaf = new Fixture(2);
  function keepAcrossCall(f: Fixture, target: number, args: number[]) {
    const array = f.ir.load(0);
    const value = f.call(target, args);
    const length = f.ir.next();
    f.ir.emit({ ...span, kind: "array-length", id: length, array });
    const number = f.unboxNumber(f.ir.load(1));
    return f.finish(f.binary("+", value, f.binary("+", length, number)));
  }
  const emitted = emitX64Module(
    {
      functions: [
        keepAcrossCall(entry, 1, [entry.ir.load(0), entry.ir.load(1)]),
        keepAcrossCall(relay, 2, []),
        leaf.finish(leaf.constant(0)),
      ],
    },
    linuxX86_64Target.hostABI,
  );
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const native = emitted.value;
  const table = native.stackMaps[0];
  assert.ok(table);
  const code = Buffer.from(native.code);
  assert.equal(
    code.readBigUInt64LE(table.tableOffset + 8),
    BigInt(nativeStackMapCompactByteVersion),
  );
  const maps = decodeStackMaps(native);
  assert.equal(maps?.length, 2);
  const [outer, inner] = maps ?? [];
  assert.ok(outer && inner);
  assert.ok([outer, inner].some((map) => map.offset % 4 !== 0));
  for (const [map, roots] of [
    [outer, 1],
    [inner, 1],
  ] as const) {
    assert.equal(code[map.offset - 5], 0xe8);
    assert.equal(map.references.length, roots);
    assert.equal(map.generals.length, roots);
    assert.deepEqual(map.registers, []);
    assert.deepEqual(map.saves, []);
  }
  const memory = new Map<number, number>();
  const load = (address: number) => memory.get(address);
  const scan = createNativeRootScan(load);
  const codeBase = 0x10000,
    registry = 0x20000,
    thunk = 0x30000;
  const start = 0x40000,
    transition = 0x40100;
  const outerFrame = 0x42000,
    entryFrame = 0x43000;
  const innerFrame = outerFrame - outer.frameBytes - 16;
  function words(address: number, values: number[]) {
    values.forEach((value, index) => memory.set(address + index * 8, value));
  }
  for (let offset = table.tableOffset; offset < code.length; offset += 8)
    memory.set(codeBase + offset, Number(code.readBigUInt64LE(offset)));
  words(registry, [
    2,
    2,
    start,
    0,
    codeBase,
    table.tableOffset,
    codeBase + table.tableOffset,
    thunk,
    16,
    nativeStackMapTransitionTable,
  ]);
  words(start, [transition, thunk + 5]);
  words(transition, [innerFrame]);
  memory.set(transition + 48, transition + 64);
  words(transition + 64, [innerFrame, codeBase + inner.offset]);
  words(innerFrame, [outerFrame, codeBase + outer.offset]);
  words(outerFrame, [entryFrame, 0]);
  words(entryFrame, [0]);
  const roots = new Map<number, number>();
  for (const [fp, map] of [
    [innerFrame, inner],
    [outerFrame, outer],
  ] as const) {
    const base = fp - map.frameBytes;
    for (const offset of map.references) {
      const ref = base + offset;
      words(ref, [0x50000]);
      roots.set(ref, 0x50010);
    }
    for (const offset of map.generals) {
      const tag = base + offset;
      words(tag, [5, 0x50008]);
      roots.set(tag + 8, 0x50018);
    }
  }
  assert.equal(
    scan(registry, (address, slot) => {
      memory.set(slot, address + 16);
      return true;
    }),
    "complete",
  );
  for (const [slot, expected] of roots) assert.equal(load(slot), expected);
  memory.set(innerFrame + 8, codeBase + outer.offset + 1);
  assert.equal(
    scan(registry, () => true),
    "invalid",
  );
});

test("x86-64 marks the thrown tag as a root only after the transfer", () => {
  const module = completion(true);
  const entry = module.functions[0]!;
  const handler = entry.blocks[1]!;
  const collect = createFunctionBuilder(3, "collect", [], "void");
  collect.end({ ...span, kind: "return", value: undefined });
  const compiled = emitX64Module(
    {
      functions: [
        {
          ...entry,
          blocks: [
            entry.blocks[0]!,
            {
              ...handler,
              instructions: [
                {
                  ...span,
                  kind: "call",
                  id: undefined,
                  target: 3,
                  arguments: [],
                },
                ...handler.instructions,
              ],
            },
          ],
        },
        ...module.functions.slice(1),
        collect.finish(),
      ],
    },
    linuxX86_64Target.hostABI,
  );
  assert.ok(compiled.ok, JSON.stringify(compiled));
  const [before, after] = decodeStackMaps(compiled.value) ?? [];
  assert.deepEqual(before?.generals, []);
  assert.equal(after?.generals.length, 1);
});

test("unsupported operations identify the operation and its source location", () => {
  const fn = new Fixture();
  const id = fn.ir.next();
  fn.ir.emit({
    kind: "string-literal",
    value: "unsupported",
    id,
    start: 2,
    end: 5,
  });
  const result = compileScalarModule(
    { functions: [fn.finish(fn.constant(0))] },
    linuxX86_64Target,
  );
  assert.deepEqual(result, {
    arch: "x86_64",
    emission: {
      ok: false,
      error: {
        code: "UNSUPPORTED",
        message: "x86-64 scalar: unsupported instruction string-literal",
        function: 0,
        block: 0,
        span: { start: 2, end: 5 },
      },
    },
  });
});

function overlappingArrayCopyImage(): Uint8Array {
  const f = new Fixture();
  const array = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-new",
    id: array,
    type: "Uint32Array",
    length: f.constant(4),
  });
  for (const [index, value] of [1, 2, 42, 4].entries())
    f.ir.emit({
      ...span,
      kind: "array-write",
      array,
      index: f.constant(index),
      value: f.constant(value),
    });
  const source = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-subarray",
    id: source,
    array,
    begin: f.constant(0),
    length: f.constant(3),
  });
  function copyAt(offset: number): number {
    const id = f.ir.next();
    f.ir.emit({
      ...span,
      kind: "array-copy",
      id,
      array,
      source,
      offset: f.constant(offset),
    });
    return id;
  }
  const copied = copyAt(1);
  const rejected = f.binary("===", copyAt(2), f.constant(false));
  const contents = [1, 1, 2, 42].map((expected, index) => {
    const id = f.ir.next();
    f.ir.emit({
      ...span,
      kind: "array-element",
      id,
      array,
      index: f.constant(index),
    });
    return f.binary("===", id, f.constant(expected));
  });
  return hostedFixtureImage({
    functions: [f.check([copied, rejected, ...contents])],
  });
}

function integerSlotIndexingImage(): Uint8Array {
  const f = new Fixture();
  const arrSlot = f.ir.slot("Uint32Array");
  const iSlot = f.ir.slot("number");
  const sumSlot = f.ir.slot("number");
  const arr = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-new",
    id: arr,
    type: "Uint32Array",
    length: f.constant(4),
  });
  f.ir.save(arrSlot, arr);
  f.ir.save(iSlot, f.constant(0));
  const wHead = f.ir.block();
  const wBody = f.ir.block();
  const rInit = f.ir.block();
  const rHead = f.ir.block();
  const rBody = f.ir.block();
  const done = f.ir.block();
  f.ir.end({ ...span, kind: "jump", target: wHead });
  f.ir.at(wHead);
  f.branch(f.binary("<", f.ir.load(iSlot), f.constant(4)), wBody, rInit);
  f.ir.at(wBody);
  const val = f.binary(
    "+",
    f.binary("imul", f.ir.load(iSlot), f.constant(10)),
    f.constant(1),
  );
  f.ir.emit({
    ...span,
    kind: "array-write",
    array: f.ir.load(arrSlot),
    index: f.ir.load(iSlot),
    value: val,
  });
  f.ir.save(iSlot, f.binary("+", f.ir.load(iSlot), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: wHead });
  f.ir.at(rInit);
  f.ir.save(iSlot, f.constant(0));
  f.ir.save(sumSlot, f.constant(0));
  f.ir.end({ ...span, kind: "jump", target: rHead });
  f.ir.at(rHead);
  f.branch(f.binary("<", f.ir.load(iSlot), f.constant(4)), rBody, done);
  f.ir.at(rBody);
  const elem = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-element",
    id: elem,
    array: f.ir.load(arrSlot),
    index: f.ir.load(iSlot),
  });
  f.ir.save(sumSlot, f.binary("+", f.ir.load(sumSlot), elem));
  f.ir.save(iSlot, f.binary("+", f.ir.load(iSlot), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: rHead });
  f.ir.at(done);
  // Negative integer-slot index must be rejected as out-of-bounds.
  f.ir.save(iSlot, f.constant(-1));
  const negValid = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-valid",
    id: negValid,
    array: f.ir.load(arrSlot),
    index: f.ir.load(iSlot),
  });
  const fn: FunctionIR = {
    ...f.check([
      f.binary("===", f.ir.load(sumSlot), f.constant(64)),
      f.binary("===", negValid, f.constant(false)),
    ]),
    integerSlots: [iSlot, sumSlot],
  };
  return hostedFixtureImage({ functions: [fn] });
}

function hostedFixtureImage(module: ModuleIR, managedBytes = 8192): Uint8Array {
  const target = linuxX86_64Target;
  const compiled = emitX64Module(module, target.hostABI);
  assert.ok(compiled.ok, JSON.stringify(compiled));
  const image = appendHostedEntry({
    native: compiled.value,
    host: target.hostABI,
    invocation: compiled.value.functions[0]!.offset,
    returnType: "number",
    managedBytes,
    stackBytes: 1048576,
    pageBytes: target.memoryPageBytes,
  });
  const written = buildElfExecutable({
    ...image,
    code: new Uint8Array(0),
    linux: { arch: "x86_64" },
  });
  assert.ok(written.ok, JSON.stringify(written));
  return written.value.bytes;
}

function guardedRecordImage(): Uint8Array {
  const f = new Fixture();
  const objectSlot = f.ir.slot("reference");
  const transfer = f.ir.slot("number");
  const failed = f.ir.block();
  const uninitialized = f.ir.block();
  const initialized = f.ir.block();
  const alreadyInitialized = f.ir.block();
  const rejectedLayout = f.ir.block();
  const read = f.ir.block();
  const object = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: object,
    record: 0,
    arguments: [undefined],
  });
  f.ir.save(objectSlot, object);
  f.ir.save(transfer, f.constant(42));
  function cell(
    operation: "read" | "initialize",
    consequent: number,
    alternate: number,
  ): void {
    f.ir.end({
      ...span,
      kind: "record-cell",
      operation,
      object: f.ir.load(objectSlot),
      record: 0,
      field: 0,
      slot: transfer,
      consequent,
      alternate,
    });
  }
  cell("read", failed, uninitialized);
  f.ir.at(uninitialized);
  cell("initialize", initialized, failed);
  f.ir.at(initialized);
  f.ir.save(transfer, f.constant(1));
  cell("initialize", failed, alreadyInitialized);
  f.ir.at(alreadyInitialized);
  f.ir.end({
    ...span,
    kind: "record",
    operation: "write",
    object: f.ir.load(objectSlot),
    record: 1,
    field: 0,
    slot: transfer,
    consequent: failed,
    alternate: rejectedLayout,
  });
  f.ir.at(rejectedLayout);
  cell("read", read, failed);
  f.ir.at(failed);
  f.ir.end({ ...span, kind: "return", value: f.constant(1) });
  f.ir.at(read);
  return hostedFixtureImage({
    records: [
      {
        byteLength: 24,
        fields: [{ type: "number", offset: 8, stateOffset: 16, mutable: true }],
      },
      {
        byteLength: 24,
        fields: [{ type: "number", offset: 8, mutable: true }],
      },
    ],
    functions: [f.finish(f.ir.load(transfer))],
  });
}

function referenceVectorImage(): Uint8Array {
  const f = new Fixture();
  const length = f.constant(3);
  const first = f.ir.next();
  f.ir.emit({ ...span, kind: "reference-vector-new", length, id: first });
  const other = f.ir.next();
  f.ir.emit({ ...span, kind: "reference-vector-new", length, id: other });
  function wrap(value: number): number {
    const id = f.ir.next();
    f.ir.emit({ ...span, kind: "reference-wrap", id, value });
    return id;
  }
  const self = wrap(first),
    destination = wrap(other);
  const zero = f.constant(0);
  f.ir.emit({
    ...span,
    kind: "reference-vector-write",
    vector: first,
    index: zero,
    value: self,
  });
  f.ir.emit({
    ...span,
    kind: "reference-vector-copy",
    source: first,
    target: other,
    count: length,
    rebase: true,
  });
  const value = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "reference-vector-read",
    vector: other,
    index: zero,
    id: value,
  });
  const invalid = f.ir.next();
  const fractional = f.constant(0.5);
  f.ir.emit({
    ...span,
    kind: "reference-vector-read",
    vector: other,
    index: fractional,
    id: invalid,
  });
  const absent = f.ir.next();
  f.ir.emit({ ...span, kind: "reference-none", id: absent });
  const branded = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "reference-vector-is",
    vector: destination,
    id: branded,
  });
  const capacity = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "reference-vector-length",
    vector: other,
    id: capacity,
  });
  return hostedFixtureImage({
    functions: [
      f.check([
        branded,
        f.binary("===", value, destination),
        f.binary("===", invalid, absent),
        f.binary("===", length, capacity),
      ]),
    ],
  });
}

function wordFactsAndInterferenceImage(): Uint8Array {
  // No explicit `fn.integerSlots`: relies purely on provenInductionWords +
  // provenWordFacts + interference-shared callee-saved GPRs + XMM slot homes.
  const f = new Fixture();
  const arrSlot = f.ir.slot("Float64Array");
  const i1 = f.ir.slot("number");
  const lim1 = f.ir.slot("number");
  const bits = f.ir.slot("number");
  const i2 = f.ir.slot("number");
  const lim2 = f.ir.slot("number");
  const acc = f.ir.slot("number");
  const optSlot = f.ir.slot("optional-number");
  const arr = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-new",
    id: arr,
    type: "Float64Array",
    length: f.constant(8),
  });
  f.ir.save(arrSlot, arr);
  const len1 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-length",
    id: len1,
    array: f.ir.load(arrSlot),
  });
  f.ir.save(lim1, len1);
  f.ir.save(i1, f.constant(0));
  f.ir.save(bits, f.constant(0));
  const wHead = f.ir.block();
  const wBody = f.ir.block();
  const rInit = f.ir.block();
  const rHead = f.ir.block();
  const rBody = f.ir.block();
  const done = f.ir.block();
  f.ir.end({ ...span, kind: "jump", target: wHead });
  f.ir.at(wHead);
  f.branch(f.binary("<", f.ir.load(i1), f.ir.load(lim1)), wBody, rInit);
  f.ir.at(wBody);
  // Write i * 0.5 and accumulate integer bitwise ops (~, ^, &, >>>, imul).
  const half = f.binary("*", f.ir.load(i1), f.constant(0.5));
  f.ir.emit({
    ...span,
    kind: "array-store",
    array: f.ir.load(arrSlot),
    index: f.ir.load(i1),
    value: half,
  });
  const mix = f.binary(
    "&",
    f.binary("^", f.ir.load(i1), f.constant(3)),
    f.constant(7),
  );
  const shifted = f.binary(">>>", f.unary("~", f.ir.load(i1)), f.constant(29));
  const scaled = f.binary("imul", mix, f.constant(2));
  f.ir.save(
    bits,
    f.binary(
      "|",
      f.binary("+", f.ir.load(bits), f.binary("+", scaled, shifted)),
      f.constant(0),
    ),
  );
  f.ir.save(i1, f.binary("+", f.ir.load(i1), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: wHead });
  // Second non-overlapping loop reuses the callee-saved GPRs via interference coloring.
  f.ir.at(rInit);
  const len2 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-length",
    id: len2,
    array: f.ir.load(arrSlot),
  });
  f.ir.save(lim2, len2);
  f.ir.save(i2, f.constant(0));
  f.ir.save(acc, f.constant(0));
  f.ir.end({ ...span, kind: "jump", target: rHead });
  f.ir.at(rHead);
  f.branch(f.binary("<", f.ir.load(i2), f.ir.load(lim2)), rBody, done);
  f.ir.at(rBody);
  const elem = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-element",
    id: elem,
    array: f.ir.load(arrSlot),
    index: f.ir.load(i2),
  });
  f.ir.save(acc, f.binary("+", f.ir.load(acc), elem));
  f.ir.save(i2, f.binary("+", f.ir.load(i2), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: rHead });
  f.ir.at(done);
  // Also exercise optional-number in XMM slot home.
  const undef = f.ir.next();
  f.ir.emit({ ...span, kind: "undefined", id: undef });
  f.ir.save(optSlot, undef);
  const optAbsentEq = f.binary("===", f.ir.load(optSlot), undef);
  const optFallback = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "optional-value-or",
    id: optFallback,
    value: f.ir.load(optSlot),
    fallback: f.constant(7.5),
  });
  const wrapped = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "optional-wrap",
    id: wrapped,
    value: f.constant(1.5),
  });
  f.ir.save(optSlot, wrapped);
  const optPresent = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "optional-present",
    id: optPresent,
    value: f.ir.load(optSlot),
  });
  const optValEq = f.binary("===", f.ir.load(optSlot), wrapped);
  // Sum of i * 0.5 for i=0..7 = 14.0.
  // For i=0..7: mix = (i^3)&7 = [3,2,1,0,7,6,5,4], sum(mix*2)=56;
  // (~i)>>>29 = 7 for all i=0..7, sum = 56; total bits = 112.
  return hostedFixtureImage({
    functions: [
      f.check([
        f.binary("===", f.ir.load(acc), f.constant(14)),
        f.binary("===", f.ir.load(bits), f.constant(112)),
        optAbsentEq,
        f.binary("===", optFallback, f.constant(7.5)),
        optPresent,
        optValEq,
      ]),
    ],
  });
}

function numericEdgeCasesImage(): Uint8Array {
  const f = new Fixture();
  const negZeroSlot = f.ir.slot("number");
  const nanSlot = f.ir.slot("number");
  const bigSlot = f.ir.slot("number");
  const arrSlot = f.ir.slot("Float64Array");
  f.ir.save(negZeroSlot, f.constant(-0));
  f.ir.save(nanSlot, f.constant(Number.NaN));
  // 2^53 - 1 exceeds maxSafeIntRegBound (2^48) and must stay exact in double/XMM.
  f.ir.save(bigSlot, f.constant(9007199254740991));
  const arr = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-new",
    id: arr,
    type: "Float64Array",
    length: f.constant(2),
  });
  f.ir.save(arrSlot, arr);
  f.ir.emit({
    ...span,
    kind: "array-store",
    array: f.ir.load(arrSlot),
    index: f.constant(0),
    value: f.ir.load(nanSlot),
  });
  f.ir.emit({
    ...span,
    kind: "array-store",
    array: f.ir.load(arrSlot),
    index: f.constant(1),
    value: f.ir.load(negZeroSlot),
  });
  // -0 sign preserved through XMM slot home and min/max.
  const invNegZero = f.binary("/", f.constant(1), f.ir.load(negZeroSlot));
  const minZero = f.binary("min", f.ir.load(negZeroSlot), f.constant(0));
  const invMinZero = f.binary("/", f.constant(1), minZero);
  const maxZero = f.binary("max", f.ir.load(negZeroSlot), f.constant(0));
  const invMaxZero = f.binary("/", f.constant(1), maxZero);
  // NaN comparisons in XMM registers.
  const nanEq = f.binary("===", f.ir.load(nanSlot), f.ir.load(nanSlot));
  const nanNe = f.binary("!==", f.ir.load(nanSlot), f.ir.load(nanSlot));
  const nanLt = f.binary("<", f.ir.load(nanSlot), f.constant(0));
  const nanGe = f.binary(">=", f.ir.load(nanSlot), f.constant(0));
  // array-read of stored NaN must be present (not confused with optional absence).
  const readNan = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-read",
    id: readNan,
    array: f.ir.load(arrSlot),
    index: f.constant(0),
  });
  const readNanPresent = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "optional-present",
    id: readNanPresent,
    value: readNan,
  });
  // Fractional, negative, and NaN indices must fail array-valid.
  const fracValid = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-valid",
    id: fracValid,
    array: f.ir.load(arrSlot),
    index: f.constant(0.5),
  });
  const negValid = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-valid",
    id: negValid,
    array: f.ir.load(arrSlot),
    index: f.constant(-1),
  });
  const nanValid = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-valid",
    id: nanValid,
    array: f.ir.load(arrSlot),
    index: f.ir.load(nanSlot),
  });
  // uint32 wrap and signed int32 wrap.
  const u32Wrap = f.binary(">>>", f.constant(-1), f.constant(0));
  const i32Wrap = f.binary("|", f.constant(2147483648), f.constant(0));
  // 2^53 - 1 minus 2^48 stays exact.
  const bigDiff = f.binary(
    "-",
    f.ir.load(bigSlot),
    f.constant(281474976710656),
  );
  return hostedFixtureImage({
    functions: [
      f.check([
        f.binary("===", invNegZero, f.constant(-Infinity)),
        f.binary("===", invMinZero, f.constant(-Infinity)),
        f.binary("===", invMaxZero, f.constant(Infinity)),
        f.binary("===", f.ir.load(negZeroSlot), f.constant(0)),
        f.binary("===", nanEq, f.constant(false)),
        nanNe,
        f.binary("===", nanLt, f.constant(false)),
        f.binary("===", nanGe, f.constant(false)),
        readNanPresent,
        f.binary("===", fracValid, f.constant(false)),
        f.binary("===", negValid, f.constant(false)),
        f.binary("===", nanValid, f.constant(false)),
        f.binary("===", u32Wrap, f.constant(4294967295)),
        f.binary("===", i32Wrap, f.constant(-2147483648)),
        f.binary(
          "===",
          bigDiff,
          f.constant(9007199254740991 - 281474976710656),
        ),
      ]),
    ],
  });
}

function stringCodeUnitLoopImage(): Uint8Array {
  const f = new Fixture();
  const strSlot = f.ir.slot("string");
  const iSlot = f.ir.slot("number");
  const lenSlot = f.ir.slot("number");
  const sumSlot = f.ir.slot("number");
  const lit = f.ir.next();
  f.ir.emit({ ...span, kind: "string-literal", id: lit, value: "ABCD" });
  f.ir.save(strSlot, lit);
  const len = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "string-length",
    id: len,
    string: f.ir.load(strSlot),
  });
  f.ir.save(lenSlot, len);
  f.ir.save(iSlot, f.constant(0));
  f.ir.save(sumSlot, f.constant(0));
  const head = f.ir.block();
  const body = f.ir.block();
  const done = f.ir.block();
  f.ir.end({ ...span, kind: "jump", target: head });
  f.ir.at(head);
  f.branch(f.binary("<", f.ir.load(iSlot), f.ir.load(lenSlot)), body, done);
  f.ir.at(body);
  const cu = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "string-code-unit",
    id: cu,
    string: f.ir.load(strSlot),
    index: f.ir.load(iSlot),
    inBounds: true,
    unitKind: "one-byte",
  });
  f.ir.save(sumSlot, f.binary("+", f.ir.load(sumSlot), cu));
  f.ir.save(iSlot, f.binary("+", f.ir.load(iSlot), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: head });
  f.ir.at(done);
  // Out-of-bounds and NaN indices must yield NaN.
  const oob = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "string-code-unit",
    id: oob,
    string: f.ir.load(strSlot),
    index: f.constant(99),
  });
  const nanIdx = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "string-code-unit",
    id: nanIdx,
    string: f.ir.load(strSlot),
    index: f.constant(Number.NaN),
  });
  // 'A' (65) + 'B' (66) + 'C' (67) + 'D' (68) = 266.
  return hostedFixtureImage({
    functions: [
      f.check([
        f.binary("===", f.ir.load(sumSlot), f.constant(266)),
        f.binary("!==", oob, oob),
        f.binary("===", nanIdx, f.constant(65)),
      ]),
    ],
  });
}

function optionalNumberParameterXmmImage(): Uint8Array {
  // Callee 1: leaf function whose optional-number parameters arrive via
  // integer registers (r8, r9) and stack (3rd non-number parameter) and are
  // each read multiple times so planSlotHomes assigns them xmm8..xmm15 homes.
  const callee = new Fixture(1, [
    "optional-number",
    "optional-number",
    "optional-number",
    "number",
  ]);
  const unwrapOr = (slot: number, fallback: number): number => {
    const present = callee.ir.next();
    callee.ir.emit({
      ...span,
      kind: "optional-present",
      id: present,
      value: callee.ir.load(slot),
    });
    const value = callee.ir.next();
    callee.ir.emit({
      ...span,
      kind: "optional-value-or",
      id: value,
      value: callee.ir.load(slot),
      fallback: callee.constant(fallback),
    });
    const presentNum = callee.ir.next();
    callee.ir.emit({
      ...span,
      kind: "unary",
      id: presentNum,
      operator: "boolean-number",
      operand: present,
    });
    // Encode presence in +1000 * present + value so present vs absent is distinct.
    return callee.binary(
      "+",
      callee.binary("*", presentNum, callee.constant(1000)),
      value,
    );
  };
  const part0 = unwrapOr(0, 11);
  const part1 = unwrapOr(1, 22);
  const part2 = unwrapOr(2, 33);
  const total = callee.binary(
    "+",
    callee.binary("+", callee.binary("+", part0, part1), part2),
    callee.ir.load(3),
  );

  // Callee 2: checks optional-number parameter arriving in r8 preserves -0 and NaN.
  const edgeCallee = new Fixture(2, ["optional-number", "optional-number"]);
  const negZeroVal = edgeCallee.ir.next();
  edgeCallee.ir.emit({
    ...span,
    kind: "optional-value-or",
    id: negZeroVal,
    value: edgeCallee.ir.load(0),
    fallback: edgeCallee.constant(99),
  });
  const negZeroPresent = edgeCallee.ir.next();
  edgeCallee.ir.emit({
    ...span,
    kind: "optional-present",
    id: negZeroPresent,
    value: edgeCallee.ir.load(0),
  });
  const nanPresent = edgeCallee.ir.next();
  edgeCallee.ir.emit({
    ...span,
    kind: "optional-present",
    id: nanPresent,
    value: edgeCallee.ir.load(1),
  });
  const nanVal = edgeCallee.ir.next();
  edgeCallee.ir.emit({
    ...span,
    kind: "optional-value-or",
    id: nanVal,
    value: edgeCallee.ir.load(1),
    fallback: edgeCallee.constant(0),
  });
  const invNegZero = edgeCallee.binary("/", edgeCallee.constant(1), negZeroVal);
  const b2n = (cond: number): number => {
    const num = edgeCallee.ir.next();
    edgeCallee.ir.emit({
      ...span,
      kind: "unary",
      id: num,
      operator: "boolean-number",
      operand: cond,
    });
    return num;
  };
  const edgeScore = edgeCallee.binary(
    "+",
    edgeCallee.binary(
      "+",
      b2n(
        edgeCallee.binary(
          "===",
          invNegZero,
          edgeCallee.constant(Number.NEGATIVE_INFINITY),
        ),
      ),
      b2n(negZeroPresent),
    ),
    edgeCallee.binary(
      "+",
      b2n(nanPresent),
      b2n(edgeCallee.binary("!==", nanVal, nanVal)),
    ),
  );

  const main = new Fixture(0);
  const undef0 = main.ir.next();
  main.ir.emit({ ...span, kind: "undefined", id: undef0 });
  const wrap = (n: number): number => {
    const w = main.ir.next();
    main.ir.emit({
      ...span,
      kind: "optional-wrap",
      id: w,
      value: main.constant(n),
    });
    return w;
  };
  // All absent: 11 + 22 + 33 + 100 = 166.
  const allAbsent = main.call(1, [undef0, undef0, undef0, main.constant(100)]);
  // All present: (1000+3) + (1000+5) + (1000+7) + 10 = 3025.
  const allPresent = main.call(1, [
    wrap(3),
    wrap(5),
    wrap(7),
    main.constant(10),
  ]);
  // Mixed absent/present: (1000+4) + 22 + (1000+8) + 2 = 2036.
  const mixed = main.call(1, [wrap(4), undef0, wrap(8), main.constant(2)]);
  // Edge values: -0 in r8, NaN in r9 (4 checks pass -> score 4).
  const edgeResult = main.call(2, [wrap(-0), wrap(Number.NaN)]);

  return hostedFixtureImage({
    functions: [
      main.check([
        main.binary("===", allAbsent, main.constant(166)),
        main.binary("===", allPresent, main.constant(3025)),
        main.binary("===", mixed, main.constant(2036)),
        main.binary("===", edgeResult, main.constant(4)),
      ]),
      callee.finish(total),
      edgeCallee.finish(edgeScore),
    ],
  });
}

function stringEqualityImage(): Uint8Array {
  const f = new Fixture();
  function lit(value: string): number {
    const id = f.ir.next();
    f.ir.emit({ ...span, kind: "string-literal", id, value });
    return id;
  }
  function concat(left: string, right: string): number {
    const id = f.ir.next();
    f.ir.emit({
      ...span,
      kind: "string-concat",
      id,
      left: lit(left),
      right: lit(right),
    });
    return id;
  }
  function wrapOpt(strId: number): number {
    const id = f.ir.next();
    f.ir.emit({ ...span, kind: "string-wrap", id, value: strId });
    return id;
  }
  function noneOpt(): number {
    const id = f.ir.next();
    f.ir.emit({ ...span, kind: "string-none", id });
    return id;
  }
  // Helper: accumulate each boolean check into `passedSlot` across blocks so
  // fused-branch tests can span multiple blocks without crossing block-local SSA.
  const passedSlot = f.ir.slot("number");
  f.ir.save(passedSlot, f.constant(0));
  let expectedCount = 0;
  function addCheck(cond: number): void {
    f.ir.save(
      passedSlot,
      f.binary("+", f.ir.load(passedSlot), f.unary("boolean-number", cond)),
    );
    expectedCount++;
  }
  function addFusedBranchCheck(cond: number): void {
    const yes = f.ir.block();
    const join = f.ir.block();
    f.branch(cond, yes, join);
    f.ir.at(yes);
    f.ir.save(passedSlot, f.binary("+", f.ir.load(passedSlot), f.constant(1)));
    f.ir.end({ ...span, kind: "jump", target: join });
    f.ir.at(join);
    expectedCount++;
  }

  // Dynamically constructed strings across every byte-length tier:
  // 0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 16, 20 (pool), 40 (>32 -> leaf helper),
  // Latin-1 high bytes (0xe9), and two-byte UTF-16 (\u0100, \u2603).
  const s0 = concat("", "");
  const s1 = concat("a", "");
  const s2 = concat("a", "b");
  const s3 = concat("ab", "c");
  const s4 = concat("ca", "ll");
  const s5 = concat("he", "llo");
  const s6 = concat("abc", "def");
  const s7 = concat("abc", "defg");
  const s8 = concat("abcd", "efgh");
  const s11 = concat("record-", "read");
  const s16 = concat("01234567", "89abcdef");
  const s20 = concat("0123456789", "abcdefghij");
  const s40a = concat("0123456789abcdefghij", "0123456789abcdefghij");
  const s40b = concat("0123456789abcdefghij", "0123456789abcdefghiX");
  const sLatin1 = concat("caf", "\u00e9");
  const sUtf16 = concat("caf", "\u0113");
  const sUtf16Short = concat("\u0100", "\u0203");
  const sUtf16Long = concat(
    "\u2603\u2604\u2605\u2606\u2607",
    "\u2608\u2609\u260a\u260b\u260c",
  );

  // Store values in slots so they survive across fused-branch blocks.
  const dynSlot = f.ir.slot("string");
  f.ir.save(dynSlot, s4);
  const utf16ShortSlot = f.ir.slot("string");
  f.ir.save(utf16ShortSlot, sUtf16Short);
  const s40Slot = f.ir.slot("string");
  f.ir.save(s40Slot, s40a);
  const optSlot = f.ir.slot("optional-string");
  f.ir.save(optSlot, noneOpt());
  const optPresentSlot = f.ir.slot("optional-string");
  f.ir.save(optPresentSlot, wrapOpt(s4));

  const block0Checks: number[] = [
    // Materialized inline literal equality across all byte lengths & sides
    f.binary("===", s0, lit("")),
    f.binary("!==", s0, lit("a")),
    f.binary("===", s1, lit("a")),
    f.binary("!==", s1, lit("b")),
    f.binary("===", s2, lit("ab")),
    f.binary("===", s3, lit("abc")),
    f.binary("!==", s3, lit("abd")),
    f.binary("===", s4, lit("call")),
    f.binary("===", lit("call"), s4),
    f.binary("!==", s4, lit("calx")),
    f.binary("===", s5, lit("hello")),
    f.binary("===", s6, lit("abcdef")),
    f.binary("===", s7, lit("abcdefg")),
    f.binary("!==", s7, lit("abcdefX")),
    f.binary("===", s8, lit("abcdefgh")),
    f.binary("===", s11, lit("record-read")),
    f.binary("!==", s11, lit("record-writ")),
    f.binary("===", s16, lit("0123456789abcdef")),
    f.binary("===", s20, lit("0123456789abcdefghij")),
    f.binary("!==", s20, lit("0123456789abcdefghiX")),
    // >32 units -> general string-equal leaf
    f.binary("===", s40a, lit("0123456789abcdefghij0123456789abcdefghij")),
    f.binary("!==", s40b, lit("0123456789abcdefghij0123456789abcdefghij")),
    f.binary(
      "===",
      s40a,
      concat("0123456789", "abcdefghij0123456789abcdefghij"),
    ),
    f.binary("!==", s40a, s40b),
    // Latin-1 vs UTF-16 (same length, different encoding / bytes)
    f.binary("===", sLatin1, lit("caf\u00e9")),
    f.binary("!==", sLatin1, lit("caf\u0113")),
    f.binary("===", sUtf16, lit("caf\u0113")),
    f.binary("!==", sUtf16, lit("caf\u00e9")),
    f.binary("!==", sLatin1, sUtf16),
    f.binary("===", sUtf16Short, lit("\u0100\u0203")),
    f.binary("!==", sUtf16Short, lit("ab")),
    f.binary(
      "===",
      sUtf16Long,
      lit("\u2603\u2604\u2605\u2606\u2607\u2608\u2609\u260a\u260b\u260c"),
    ),
    // Both operands literal (compile-time folded)
    f.binary("===", lit("same"), lit("same")),
    f.binary("!==", lit("same"), lit("diff")),
    // Optional strings (null vs literal, null === null, wrapped === literal)
    f.binary("!==", f.ir.load(optSlot), wrapOpt(lit("call"))),
    f.binary("===", f.ir.load(optSlot), noneOpt()),
    f.binary("===", f.ir.load(optPresentSlot), wrapOpt(lit("call"))),
    f.binary("!==", f.ir.load(optPresentSlot), wrapOpt(lit("jump"))),
    // general-equal with known string tags
    (() => {
      const id = f.ir.next();
      f.ir.emit({
        ...span,
        kind: "general-equal",
        id,
        left: f.wrap(s4),
        right: f.wrap(lit("call")),
      });
      return id;
    })(),
    (() => {
      const id = f.ir.next();
      f.ir.emit({
        ...span,
        kind: "general-equal",
        id,
        left: f.wrap(sLatin1),
        right: f.wrap(sUtf16),
      });
      return f.unary("!", id);
    })(),
  ];
  for (const c of block0Checks) addCheck(c);
  // Fused branch checks (each switches to its own join block)
  addFusedBranchCheck(f.binary("===", f.ir.load(dynSlot), lit("call")));
  addFusedBranchCheck(f.binary("!==", f.ir.load(dynSlot), lit("jump")));
  addFusedBranchCheck(
    f.binary("===", f.ir.load(utf16ShortSlot), lit("\u0100\u0203")),
  );
  addFusedBranchCheck(
    f.binary(
      "===",
      f.ir.load(s40Slot),
      concat("0123456789abcdefghij", "0123456789abcdefghij"),
    ),
  );
  return hostedFixtureImage(
    {
      functions: [
        f.check([
          f.binary("===", f.ir.load(passedSlot), f.constant(expectedCount)),
        ]),
      ],
    },
    16384,
  );
}

function fusedRecordDispatchImage(): Uint8Array {
  // Union of 3 records: A (field 0 at offset 8), B (field 0 at offset 8),
  // C (field 0 at offset 8, field 1 at offset 16). Helper reads field at offset 8
  // for A/B and offset 16 for C via a 3-block record guard chain that fuses.
  const records = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number" as const, mutable: true }],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "number" as const, mutable: true },
        { offset: 16, type: "number" as const, mutable: true },
      ],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "number" as const, mutable: true },
        { offset: 16, type: "number" as const, mutable: true },
      ],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number" as const, mutable: true }],
    },
  ];
  const reader = new Fixture(1, ["reference"]);
  const outSlot = reader.ir.slot("number");
  const tryB = reader.ir.block();
  const tryC = reader.ir.block();
  const hit = reader.ir.block();
  const fail = reader.ir.block();
  reader.ir.end({
    ...span,
    kind: "record",
    operation: "read",
    object: reader.ir.load(0),
    record: 0,
    field: 0,
    slot: outSlot,
    consequent: hit,
    alternate: tryB,
  });
  reader.ir.at(tryB);
  reader.ir.end({
    ...span,
    kind: "record",
    operation: "read",
    object: reader.ir.load(0),
    record: 1,
    field: 0,
    slot: outSlot,
    consequent: hit,
    alternate: tryC,
  });
  reader.ir.at(tryC);
  reader.ir.end({
    ...span,
    kind: "record",
    operation: "read",
    object: reader.ir.load(0),
    record: 2,
    field: 1,
    slot: outSlot,
    consequent: hit,
    alternate: fail,
  });
  reader.ir.at(hit);
  reader.ir.end({ ...span, kind: "return", value: reader.ir.load(outSlot) });
  reader.ir.at(fail);
  const readerFn = reader.finish(reader.constant(-1));

  const main = new Fixture(0);
  function makeRec(rec: number, args: number[]): number {
    const id = main.ir.next();
    main.ir.emit({
      ...span,
      kind: "record-new",
      id,
      record: rec,
      arguments: args,
    });
    return id;
  }
  const rA = makeRec(0, [main.constant(10)]);
  const rB = makeRec(1, [main.constant(20), main.constant(99)]);
  const rC = makeRec(2, [main.constant(88), main.constant(30)]);
  const rD = makeRec(3, [main.constant(77)]);
  return hostedFixtureImage({
    records,
    functions: [
      main.check([
        main.binary("===", main.call(1, [rA]), main.constant(10)),
        main.binary("===", main.call(1, [rB]), main.constant(20)),
        main.binary("===", main.call(1, [rC]), main.constant(30)),
        main.binary("===", main.call(1, [rD]), main.constant(-1)),
      ]),
      readerFn,
    ],
  });
}

function fusedPropertyAccessImage(): Uint8Array {
  // Layout 0: object with shape (optional-reference at 8) + prop0 (general at 16..31)
  // Layout 1: load IC site (shape0: reference at 8, wordIndex0: number at 16)
  // Layout 2: store IC site (shape0: reference at 8, wordIndex0: number at 16,
  //           newShape0: optional-reference at 24, epoch0: number at 32, epochRec: reference at 40)
  // Layout 3: epoch box / shape object (value: number at 8)
  const records = [
    {
      byteLength: 32,
      fields: [
        { offset: 8, type: "optional-reference" as const, mutable: true },
        { offset: 16, type: "general" as const, mutable: true },
      ],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "reference" as const, mutable: true },
        { offset: 16, type: "number" as const, mutable: true },
      ],
    },
    {
      byteLength: 48,
      fields: [
        { offset: 8, type: "reference" as const, mutable: true },
        { offset: 16, type: "number" as const, mutable: true },
        { offset: 24, type: "optional-reference" as const, mutable: true },
        { offset: 32, type: "number" as const, mutable: true },
        { offset: 40, type: "reference" as const, mutable: true },
      ],
    },
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number" as const, mutable: true }],
    },
  ];
  const f = new Fixture();
  const objSlot = f.ir.slot("general");
  const loadSiteSlot = f.ir.slot("reference");
  const storeSiteSlot = f.ir.slot("reference");
  const resSlot = f.ir.slot("general");
  const outSlot = f.ir.slot("number");

  const shape1 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: shape1,
    record: 3,
    arguments: [f.constant(1)],
  });
  const shape1Opt = f.ir.next();
  f.ir.emit({ ...span, kind: "reference-wrap", id: shape1Opt, value: shape1 });
  const noneRef = f.ir.next();
  f.ir.emit({ ...span, kind: "reference-none", id: noneRef });
  // Raw 64-bit integer 2 encoded as IEEE-754 subnormal bits (offset 16 = 2 * 8).
  const wordIdx = f.constant(2 * Number.MIN_VALUE);
  const epochBox = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: epochBox,
    record: 3,
    arguments: [f.constant(0)],
  });
  const objRaw = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: objRaw,
    record: 0,
    arguments: [shape1Opt, f.wrap(f.constant(17))],
  });
  f.ir.save(objSlot, f.wrap(objRaw));
  const loadSite = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: loadSite,
    record: 1,
    arguments: [shape1, wordIdx],
  });
  f.ir.save(loadSiteSlot, loadSite);
  const storeSite = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: storeSite,
    record: 2,
    arguments: [shape1, wordIdx, noneRef, f.constant(0), epochBox],
  });
  f.ir.save(storeSiteSlot, storeSite);

  // 1. Fused property-load hit (reads 17)
  const hit1 = f.ir.block();
  const miss1 = f.ir.block();
  const loaded1 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "property-load",
    id: loaded1,
    object: f.ir.load(objSlot),
    site: f.ir.load(loadSiteSlot),
    record: 0,
    field: 1,
    count: 1,
    siteRecord: 1,
    siteField: 0,
    entries: 1,
    inherited: false,
    epochRecord: 3,
    epochField: 0,
  });
  f.ir.save(resSlot, loaded1);
  const abs1 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "general-is",
    id: abs1,
    type: "absent",
    value: loaded1,
  });
  f.branch(abs1, miss1, hit1);

  f.ir.at(miss1);
  f.ir.end({ ...span, kind: "return", value: f.constant(1) });

  // 2. Fused property-store hit (knownObjectTag proven from hit1!) writing 25
  f.ir.at(hit1);
  f.ir.save(outSlot, f.unboxNumber(f.ir.load(resSlot)));
  const hit2 = f.ir.block();
  const miss2 = f.ir.block();
  const stored = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "property-store",
    id: stored,
    object: f.ir.load(objSlot),
    site: f.ir.load(storeSiteSlot),
    value: f.wrap(f.constant(25)),
    record: 0,
    field: 1,
    count: 1,
    siteRecord: 2,
    siteField: 0,
    entries: 1,
    epochRecord: 3,
    epochField: 0,
  });
  f.branch(stored, hit2, miss2);

  f.ir.at(miss2);
  f.ir.end({ ...span, kind: "return", value: f.constant(2) });

  // 3. Fused property-load hit again (reads 25) with a trailing store AFTER
  // the skipped `general-is` absent test in the same block, then miss on wrong
  // shape. Storing after the test verifies the emitter continues past the
  // skipped test instead of breaking out of the block loop.
  f.ir.at(hit2);
  const hit3 = f.ir.block();
  const miss3 = f.ir.block();
  const loaded2 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "property-load",
    id: loaded2,
    object: f.ir.load(objSlot),
    site: f.ir.load(loadSiteSlot),
    record: 0,
    field: 1,
    count: 1,
    siteRecord: 1,
    siteField: 0,
    entries: 1,
    inherited: false,
    epochRecord: 3,
    epochField: 0,
  });
  const abs2 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "general-is",
    id: abs2,
    type: "absent",
    value: loaded2,
  });
  f.ir.save(resSlot, loaded2);
  f.branch(abs2, miss3, hit3);

  f.ir.at(miss3);
  f.ir.end({ ...span, kind: "return", value: f.constant(3) });

  f.ir.at(hit3);
  f.ir.save(
    outSlot,
    f.binary("+", f.ir.load(outSlot), f.unboxNumber(f.ir.load(resSlot))),
  );
  // Create object with shape2 -> must take fused miss path!
  const shape2 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: shape2,
    record: 3,
    arguments: [f.constant(2)],
  });
  const shape2Opt = f.ir.next();
  f.ir.emit({ ...span, kind: "reference-wrap", id: shape2Opt, value: shape2 });
  const otherRaw = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "record-new",
    id: otherRaw,
    record: 0,
    arguments: [shape2Opt, f.wrap(f.constant(99))],
  });
  const otherSlot = f.ir.slot("general");
  f.ir.save(otherSlot, f.wrap(otherRaw));
  const hit4 = f.ir.block();
  const miss4 = f.ir.block();
  const loaded3 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "property-load",
    id: loaded3,
    object: f.ir.load(otherSlot),
    site: f.ir.load(loadSiteSlot),
    record: 0,
    field: 1,
    count: 1,
    siteRecord: 1,
    siteField: 0,
    entries: 1,
    inherited: false,
    epochRecord: 3,
    epochField: 0,
  });
  const abs3 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "general-is",
    id: abs3,
    type: "absent",
    value: loaded3,
  });
  f.branch(abs3, miss4, hit4);

  f.ir.at(hit4);
  f.ir.end({ ...span, kind: "return", value: f.constant(4) });

  f.ir.at(miss4);
  // 17 + 25 = 42!
  return hostedFixtureImage({
    records,
    functions: [f.finish(f.ir.load(outSlot))],
  });
}

const runnerFixtures = [
  ...fixtures.map(({ name, module, status }) => ({
    name,
    status,
    bytes: () => {
      const image = buildFreestandingScalarProgram(
        module,
        0,
        linuxX86_64Target,
      );
      assert.ok(image.ok, JSON.stringify(image));
      return image.value;
    },
  })),
  {
    name: "reference vector copies rebase the source identity",
    status: 42,
    bytes: referenceVectorImage,
  },
  {
    name: "guarded record and cell operations",
    status: 42,
    bytes: guardedRecordImage,
  },
  { name: "RIP-relative GOT import", status: 42, bytes: gotImportImage },
  {
    name: "overlapping hosted typed-array copy",
    status: 42,
    bytes: overlappingArrayCopyImage,
  },
  {
    name: "integer-slot typed-array indexing and negative bounds check",
    status: 42,
    bytes: integerSlotIndexingImage,
  },
  {
    name: "word-facts induction promotion, interference sharing, and optional-number XMM",
    status: 42,
    bytes: wordFactsAndInterferenceImage,
  },
  {
    name: "register-allocated numeric edge cases (NaN, -0, 2^53, uint32, fractional indices)",
    status: 42,
    bytes: numericEdgeCasesImage,
  },
  {
    name: "string code-unit loop with automatic induction-word promotion",
    status: 42,
    bytes: stringCodeUnitLoopImage,
  },
  {
    name: "XMM-homed optional-number parameters via r8, r9, and stack",
    status: 42,
    bytes: optionalNumberParameterXmmImage,
  },
  {
    name: "inline literal and general string equality (Latin-1, UTF-16, optional, lengths)",
    status: 42,
    bytes: stringEqualityImage,
  },
  {
    name: "fused union record-dispatch chains across same and different field offsets",
    status: 42,
    bytes: fusedRecordDispatchImage,
  },
  {
    name: "fused property-load and property-store with knownObjectTag",
    status: 42,
    bytes: fusedPropertyAccessImage,
  },
];

test("x86-64 emits bytes-load, bytes-store, and bytes-word64 ops for every DataView element", () => {
  const elements = [
    "i8",
    "u8",
    "i16",
    "u16",
    "i32",
    "u32",
    "f16",
    "f32",
    "f64",
  ] as const;
  const f = new Fixture(0, ["Uint8Array", "number", "boolean", "Uint32Array"]);
  const bytes = f.ir.next();
  f.ir.emit({ ...span, kind: "load", id: bytes, slot: 0 });
  const offset = f.ir.next();
  f.ir.emit({ ...span, kind: "load", id: offset, slot: 1 });
  const le = f.ir.next();
  f.ir.emit({ ...span, kind: "load", id: le, slot: 2 });
  const scratch = f.ir.next();
  f.ir.emit({ ...span, kind: "load", id: scratch, slot: 3 });
  let acc = f.constant(0);
  for (const element of elements) {
    f.ir.emit({
      ...span,
      kind: "bytes-store",
      array: bytes,
      offset,
      value: acc,
      element,
      littleEndian: le,
    });
    const loaded = f.ir.next();
    f.ir.emit({
      ...span,
      kind: "bytes-load",
      id: loaded,
      array: bytes,
      offset,
      element,
      littleEndian: le,
    });
    acc = f.binary("+", acc, loaded);
  }
  f.ir.emit({
    ...span,
    kind: "bytes-word64-load",
    array: bytes,
    offset,
    scratch,
    littleEndian: le,
  });
  f.ir.emit({
    ...span,
    kind: "bytes-word64-store",
    array: bytes,
    offset,
    scratch,
    littleEndian: le,
  });
  const module: ModuleIR = { functions: [f.finish(acc)] };
  const emitted = emitX64Module(module, linuxX86_64Target.hostABI);
  assert.ok(emitted.ok, JSON.stringify(emitted));
  assert.ok(emitted.value.code.length > 0);
});

test("x86-64 emits all unboxed word64 instructions cleanly", () => {
  const f = new Fixture(0, ["BigInt64Array", "number"]);
  const arr = f.ir.next();
  f.ir.emit({ ...span, kind: "load", id: arr, slot: 0 });
  const idx = f.ir.next();
  f.ir.emit({ ...span, kind: "load", id: idx, slot: 1 });
  const c1 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "word64-constant",
    id: c1,
    low: 0x12345678,
    high: 0x9abcdef0,
  });
  const fromN = f.ir.next();
  f.ir.emit({ ...span, kind: "word64-from-number", id: fromN, value: idx });
  const loaded = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-word64-element",
    id: loaded,
    array: arr,
    index: idx,
  });
  const ops = [
    "add",
    "sub",
    "mul",
    "and",
    "or",
    "xor",
    "shl",
    "sar",
    "shr",
  ] as const;
  let cur = loaded;
  for (const operator of ops) {
    const next = f.ir.next();
    f.ir.emit({
      ...span,
      kind: "word64-binary",
      id: next,
      operator,
      left: cur,
      right: operator === "add" ? fromN : c1,
    });
    cur = next;
  }
  const neg = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "word64-unary",
    id: neg,
    operator: "neg",
    operand: cur,
  });
  const not = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "word64-unary",
    id: not,
    operator: "not",
    operand: neg,
  });
  f.ir.emit({
    ...span,
    kind: "array-word64-store",
    array: arr,
    index: idx,
    value: not,
    unchecked: true,
  });
  f.ir.emit({
    ...span,
    kind: "array-word64-store",
    array: arr,
    index: idx,
    value: not,
  });
  const lo = f.ir.next();
  f.ir.emit({ ...span, kind: "word64-part", id: lo, value: not, half: "low" });
  const hi = f.ir.next();
  f.ir.emit({ ...span, kind: "word64-part", id: hi, value: not, half: "high" });
  const packed = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "word64-from-parts",
    id: packed,
    low: lo,
    high: hi,
  });
  const asSigned = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "word64-to-number",
    id: asSigned,
    value: packed,
    signed: true,
  });
  const asUnsigned = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "word64-to-number",
    id: asUnsigned,
    value: packed,
    signed: false,
  });
  const module: ModuleIR = {
    functions: [f.finish(f.binary("+", asSigned, asUnsigned))],
  };
  const emitted = emitX64Module(module, linuxX86_64Target.hostABI);
  assert.ok(emitted.ok, JSON.stringify(emitted));
  assert.ok(emitted.value.code.length > 0);
});

test("x86-64 byte-PC maps keep distinct roots when a slot is overwritten after a load", () => {
  const entry = new Fixture(0, [
    "Uint8Array",
    "general",
    "Uint8Array",
    "general",
  ]);
  const leaf = new Fixture(1);
  // Load slots 0 and 1, then overwrite BOTH slots before the call so slot
  // aliasing must NOT alias these loads; both the overwritten slots (used
  // after the call) and the loaded temporaries must remain distinct roots.
  const firstArr = entry.ir.load(0);
  const firstGen = entry.ir.load(1);
  entry.ir.save(0, entry.ir.load(2));
  entry.ir.save(1, entry.ir.load(3));
  const callResult = entry.call(1, []);
  const len1 = entry.ir.next();
  entry.ir.emit({ ...span, kind: "array-length", id: len1, array: firstArr });
  const len2 = entry.ir.next();
  entry.ir.emit({
    ...span,
    kind: "array-length",
    id: len2,
    array: entry.ir.load(0),
  });
  const n1 = entry.unboxNumber(firstGen);
  const n2 = entry.unboxNumber(entry.ir.load(1));
  const sum = entry.binary(
    "+",
    entry.binary("+", callResult, entry.binary("+", len1, len2)),
    entry.binary("+", n1, n2),
  );
  const emitted = emitX64Module(
    { functions: [entry.finish(sum), leaf.finish(leaf.constant(0))] },
    linuxX86_64Target.hostABI,
  );
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const maps = decodeStackMaps(emitted.value);
  assert.equal(maps?.length, 1);
  const [site] = maps ?? [];
  assert.ok(site);
  assert.equal(site.references.length, 2);
  assert.equal(site.generals.length, 2);
});

test("x86-64 reuses dead temporary homes and shrinks fused compare-branch code", () => {
  const chain = new Fixture(0, ["number"]);
  const leaf = new Fixture(1);
  let acc = chain.ir.load(0);
  for (let i = 0; i < 40; i++) {
    acc = chain.binary("+", acc, chain.constant(i));
  }
  const res = chain.binary("+", acc, chain.call(1, []));
  const emitted = emitX64Module(
    { functions: [chain.finish(res), leaf.finish(leaf.constant(0))] },
    linuxX86_64Target.hostABI,
  );
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const maps = decodeStackMaps(emitted.value);
  assert.equal(maps?.length, 1);
  const [site] = maps ?? [];
  assert.ok(site);
  // Without intra-block home reuse, 80+ temporaries would allocate >1280 bytes.
  assert.ok(
    site.frameBytes < 320,
    "expected bounded frame with temporary home reuse, got " +
      String(site.frameBytes),
  );

  // Compare fused vs unfused compare-branch code size.
  function makeCompareModule(fuse: boolean): ModuleIR {
    const f = new Fixture(0, ["number", "number"]);
    const condSlot = f.ir.slot("boolean");
    const yes = f.ir.block();
    const no = f.ir.block();
    const cmp = f.binary("<", f.ir.load(0), f.ir.load(1));
    if (fuse) {
      f.branch(cmp, yes, no);
    } else {
      f.ir.save(condSlot, cmp);
      f.branch(f.ir.load(condSlot), yes, no);
    }
    f.ir.at(yes);
    f.ir.end({ ...span, kind: "return", value: f.constant(1) });
    f.ir.at(no);
    return { functions: [f.finish(f.constant(0))] };
  }
  const fused = emitX64Module(
    makeCompareModule(true),
    linuxX86_64Target.hostABI,
  );
  const unfused = emitX64Module(
    makeCompareModule(false),
    linuxX86_64Target.hostABI,
  );
  assert.ok(fused.ok && unfused.ok);
  assert.ok(
    fused.value.code.length < unfused.value.code.length,
    `expected fused (${fused.value.code.length}) < unfused (${unfused.value.code.length})`,
  );
});

test("x86-64 allocates rbx context, callee-saved integer slots, and leaf XMM slot homes with DWARF CFI", () => {
  function makeLoopModule(withIntSlots: boolean, withCall: boolean): ModuleIR {
    const f = new Fixture(0, ["number"]);
    const helper = new Fixture(1);
    const iSlot = f.ir.slot("number");
    const limitSlot = f.ir.slot("number");
    const accSlot = f.ir.slot("number");
    const head = f.ir.block();
    const body = f.ir.block();
    const done = f.ir.block();
    f.ir.save(iSlot, f.constant(0));
    f.ir.save(limitSlot, f.ir.load(0));
    f.ir.save(accSlot, f.constant(0));
    f.ir.end({ ...span, kind: "jump", target: head });
    f.ir.at(head);
    f.branch(f.binary("<", f.ir.load(iSlot), f.ir.load(limitSlot)), body, done);
    f.ir.at(body);
    if (withCall) f.call(1, []);
    f.ir.save(accSlot, f.binary("+", f.ir.load(accSlot), f.ir.load(iSlot)));
    f.ir.save(iSlot, f.binary("+", f.ir.load(iSlot), f.constant(1)));
    f.ir.end({ ...span, kind: "jump", target: head });
    f.ir.at(done);
    const fn = f.finish(f.ir.load(accSlot));
    const mainFn = withIntSlots
      ? { ...fn, integerSlots: [iSlot, limitSlot, accSlot] }
      : fn;
    return {
      functions: withCall
        ? [mainFn, helper.finish(helper.constant(0))]
        : [mainFn],
    };
  }
  // Across a call, caller-saved XMM slot homes are ineligible, so callee-saved
  // integer slot registers (r12..r14) must shrink the loop vs stack-homed floats.
  const withIntAcrossCall = emitX64Module(
    makeLoopModule(true, true),
    linuxX86_64Target.hostABI,
  );
  const withoutIntAcrossCall = emitX64Module(
    makeLoopModule(false, true),
    linuxX86_64Target.hostABI,
  );
  assert.ok(withIntAcrossCall.ok && withoutIntAcrossCall.ok);
  assert.ok(
    withIntAcrossCall.value.code.length <
      withoutIntAcrossCall.value.code.length,
    `expected int-reg loop (${withIntAcrossCall.value.code.length}) < stack-homed loop (${withoutIntAcrossCall.value.code.length})`,
  );
  const fnOffset = withIntAcrossCall.value.functions[0]!.offset;
  const fnUnwind = withIntAcrossCall.value.unwind.find(
    (u) => u.offset === fnOffset,
  );
  assert.ok(fnUnwind && fnUnwind.rule.kind === "rows");
  const bodyRow = fnUnwind.rule.rows.find((r) => r.saves.length > 2);
  assert.ok(bodyRow);
  const savedRegs = new Set(bodyRow.saves.map((s) => s.register));
  // rbx (3) for pinned context + r12 (12), r13 (13), r14 (14) for the 3 hot integer slots.
  assert.ok(savedRegs.has(3), "expected DWARF CFI save for rbx (3)");
  assert.ok(savedRegs.has(12), "expected DWARF CFI save for r12 (12)");
  assert.ok(savedRegs.has(13), "expected DWARF CFI save for r13 (13)");
  assert.ok(savedRegs.has(14), "expected DWARF CFI save for r14 (14)");

  // In a leaf loop without integerSlots, caller-saved XMM slot homes (xmm8..xmm15)
  // eliminate stack traffic without requiring callee-saved GPR saves in DWARF CFI.
  const leafXmmLoop = emitX64Module(
    makeLoopModule(false, false),
    linuxX86_64Target.hostABI,
  );
  assert.ok(leafXmmLoop.ok);
  assert.ok(
    leafXmmLoop.value.code.length <= 256,
    `expected compact leaf XMM loop (<= 256 bytes), got ${leafXmmLoop.value.code.length}`,
  );
  const leafUnwind = leafXmmLoop.value.unwind.find(
    (u) => u.offset === leafXmmLoop.value.functions[0]!.offset,
  );
  assert.ok(leafUnwind && leafUnwind.rule.kind === "rows");
  const leafSaves = new Set(
    leafUnwind.rule.rows.flatMap((r) => r.saves.map((s) => s.register)),
  );
  assert.ok(leafSaves.has(3), "expected rbx save in leaf XMM loop");
  assert.ok(!leafSaves.has(12), "leaf XMM loop should not spill r12");
});

test("x86-64 promotes induction words without integerSlots and shares r12..r15 across disjoint loops", () => {
  const f = new Fixture();
  const arrSlot = f.ir.slot("Float64Array");
  const i1 = f.ir.slot("number");
  const lim1 = f.ir.slot("number");
  const i2 = f.ir.slot("number");
  const lim2 = f.ir.slot("number");
  const acc = f.ir.slot("number");
  const arr = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-new",
    id: arr,
    type: "Float64Array",
    length: f.constant(16),
  });
  f.ir.save(arrSlot, arr);
  const len1 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-length",
    id: len1,
    array: f.ir.load(arrSlot),
  });
  f.ir.save(lim1, len1);
  f.ir.save(i1, f.constant(0));
  const h1 = f.ir.block();
  const b1 = f.ir.block();
  const init2 = f.ir.block();
  const h2 = f.ir.block();
  const b2 = f.ir.block();
  const done = f.ir.block();
  f.ir.end({ ...span, kind: "jump", target: h1 });
  f.ir.at(h1);
  f.branch(f.binary("<", f.ir.load(i1), f.ir.load(lim1)), b1, init2);
  f.ir.at(b1);
  f.ir.emit({
    ...span,
    kind: "array-store",
    array: f.ir.load(arrSlot),
    index: f.ir.load(i1),
    value: f.constant(1.25),
  });
  f.ir.save(i1, f.binary("+", f.ir.load(i1), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: h1 });
  f.ir.at(init2);
  const len2 = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-length",
    id: len2,
    array: f.ir.load(arrSlot),
  });
  f.ir.save(lim2, len2);
  f.ir.save(i2, f.constant(0));
  f.ir.save(acc, f.constant(0));
  f.ir.end({ ...span, kind: "jump", target: h2 });
  f.ir.at(h2);
  f.branch(f.binary("<", f.ir.load(i2), f.ir.load(lim2)), b2, done);
  f.ir.at(b2);
  const elem = f.ir.next();
  f.ir.emit({
    ...span,
    kind: "array-element",
    id: elem,
    array: f.ir.load(arrSlot),
    index: f.ir.load(i2),
  });
  f.ir.save(acc, f.binary("+", f.ir.load(acc), elem));
  f.ir.save(i2, f.binary("+", f.ir.load(i2), f.constant(1)));
  f.ir.end({ ...span, kind: "jump", target: h2 });
  f.ir.at(done);
  // No fn.integerSlots: induction-word + word-fact analysis promotes i1, lim1, i2, lim2,
  // and interference coloring shares 3 GPRs (r12, r13, r14) across (arrSlot, i1/i2, lim1/lim2).
  const emitted = emitX64Module(
    { functions: [f.finish(f.ir.load(acc))] },
    linuxX86_64Target.hostABI,
  );
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const fnUnwind = emitted.value.unwind.find(
    (u) => u.offset === emitted.value.functions[0]!.offset,
  );
  assert.ok(fnUnwind && fnUnwind.rule.kind === "rows");
  const savedRegs = new Set(
    fnUnwind.rule.rows.flatMap((r) => r.saves.map((s) => s.register)),
  );
  assert.ok(savedRegs.has(12), "expected automatic induction-word GPR r12");
  assert.ok(savedRegs.has(13), "expected automatic induction-word GPR r13");
  assert.ok(
    savedRegs.has(14),
    "expected automatic non-safepoint ref/int GPR r14",
  );
  assert.ok(
    !savedRegs.has(15),
    "expected disjoint loops to share r12..r14 without needing r15",
  );
});

test("x86-64 block-local temporary registers shrink arithmetic chains and preserve safepoint roots", () => {
  function makeChainModule(withMidCall: boolean): ModuleIR {
    const f = new Fixture(0, ["Float64Array", "number", "number"]);
    const leaf = new Fixture(1);
    const a = f.ir.load(1);
    const b = f.ir.load(2);
    const p1 = f.binary("*", a, b);
    const p2 = f.binary("+", a, b);
    const p3 = f.binary("-", a, b);
    const p4 = f.binary("*", p1, p2);
    const p5 = f.binary("+", p4, p3);
    const p6 = f.binary("*", p5, p2);
    const p7 = f.binary("-", p6, p1);
    const mid = withMidCall ? f.call(1, []) : f.constant(0);
    const arrLen = f.ir.next();
    f.ir.emit({
      ...span,
      kind: "array-length",
      id: arrLen,
      array: f.ir.load(0),
    });
    const res = f.binary("+", f.binary("+", p7, mid), arrLen);
    return {
      functions: withMidCall
        ? [f.finish(res), leaf.finish(leaf.constant(0))]
        : [f.finish(res)],
    };
  }
  const leafChain = emitX64Module(
    makeChainModule(false),
    linuxX86_64Target.hostABI,
  );
  const callChain = emitX64Module(
    makeChainModule(true),
    linuxX86_64Target.hostABI,
  );
  assert.ok(leafChain.ok && callChain.ok);
  assert.ok(
    leafChain.value.code.length < callChain.value.code.length,
    `expected leaf temp-reg chain (${leafChain.value.code.length}) < call chain (${callChain.value.code.length})`,
  );
  // Across the call, parameter 0 (Float64Array) MUST stay a tracked stack root.
  const maps = decodeStackMaps(callChain.value);
  assert.equal(maps?.length, 1);
  assert.equal(maps?.[0]?.references.length, 1);
});

test("x86-64 elides redundant write barriers for fresh objects and non-young values", () => {
  const records = [
    {
      byteLength: 24,
      fields: [
        {
          offset: 8,
          type: "optional-reference" as const,
          mutable: true,
          presenceOffset: 16,
        },
      ],
    },
  ];
  function buildBarrierModule(
    callAfterAlloc: boolean,
    nullValue: boolean,
  ): ModuleIR {
    const f = new Fixture(0, ["optional-reference"]);
    const allocHelper = new Fixture(1);
    const tmpRec = allocHelper.ir.next();
    allocHelper.ir.emit({
      ...span,
      kind: "record-new",
      id: tmpRec,
      record: 0,
      arguments: [undefined],
    });
    const objSlot = f.ir.slot("reference");
    const valSlot = f.ir.slot("optional-reference");
    if (!callAfterAlloc) f.call(1, []);
    const obj = f.ir.next();
    f.ir.emit({
      ...span,
      kind: "record-new",
      id: obj,
      record: 0,
      arguments: [undefined],
    });
    f.ir.save(objSlot, obj);
    if (callAfterAlloc) f.call(1, []);
    if (nullValue) {
      const none = f.ir.next();
      f.ir.emit({ ...span, kind: "reference-none", id: none });
      f.ir.save(valSlot, none);
    } else {
      f.ir.save(valSlot, f.ir.load(0));
    }
    const ok = f.ir.block();
    const bad = f.ir.block();
    f.ir.end({
      ...span,
      kind: "record",
      operation: "write",
      object: f.ir.load(objSlot),
      record: 0,
      field: 0,
      slot: valSlot,
      consequent: ok,
      alternate: bad,
    });
    f.ir.at(bad);
    f.ir.end({ ...span, kind: "return", value: f.constant(0) });
    f.ir.at(ok);
    return {
      records,
      functions: [
        f.finish(f.constant(42)),
        allocHelper.finish(allocHelper.constant(1)),
      ],
    };
  }
  const fresh = emitX64Module(
    buildBarrierModule(false, false),
    linuxX86_64Target.hostABI,
    true,
    true,
  );
  const nonYoung = emitX64Module(
    buildBarrierModule(true, true),
    linuxX86_64Target.hostABI,
    true,
    true,
  );
  const kept = emitX64Module(
    buildBarrierModule(true, false),
    linuxX86_64Target.hostABI,
    true,
    true,
  );
  assert.ok(fresh.ok && nonYoung.ok && kept.ok);
  const fn0 = (m: {
    readonly functions: readonly { readonly byteLength: number }[];
  }) => m.functions[0]!.byteLength;
  assert.ok(
    fn0(fresh.value) < fn0(kept.value),
    `fresh-allocation write (${fn0(fresh.value)}) should elide remember barrier vs post-safepoint write (${fn0(kept.value)})`,
  );
  assert.ok(
    fn0(nonYoung.value) < fn0(kept.value),
    `non-young value write (${fn0(nonYoung.value)}) should elide remember barrier vs kept write (${fn0(kept.value)})`,
  );
});

test("x86-64 inline literal string equality fuses branches and needs no memcmp import", () => {
  const f = new Fixture(0, ["string"]);
  const lit = f.ir.next();
  f.ir.emit({ ...span, kind: "string-literal", id: lit, value: "call" });
  const eq = f.binary("===", f.ir.load(0), lit);
  const yes = f.ir.block();
  const no = f.ir.block();
  f.branch(eq, yes, no);
  f.ir.at(yes);
  f.ir.end({ ...span, kind: "return", value: f.constant(42) });
  f.ir.at(no);
  const emitted = emitX64Module(
    { functions: [f.finish(f.constant(0))] },
    linuxX86_64Target.hostABI,
  );
  assert.ok(emitted.ok, JSON.stringify(emitted));
  assert.ok(
    !emitted.value.imports.includes("memcmp"),
    `inline literal equality should not import memcmp: ${JSON.stringify(emitted.value.imports)}`,
  );
  const fnBytes = emitted.value.functions[0]!.byteLength;
  assert.ok(
    fnBytes <= 220,
    `expected compact fused literal string comparison function (<= 220 bytes), got ${fnBytes}`,
  );
});

test("x86-64 fuses union record-dispatch chains into smaller code than unfused guards", () => {
  const records = [
    {
      byteLength: 16,
      fields: [{ offset: 8, type: "number" as const, mutable: true }],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "number" as const, mutable: true },
        { offset: 16, type: "number" as const, mutable: true },
      ],
    },
    {
      byteLength: 24,
      fields: [
        { offset: 8, type: "number" as const, mutable: true },
        { offset: 16, type: "number" as const, mutable: true },
      ],
    },
  ];
  function buildDispatch(preventFusion: boolean): ModuleIR {
    const f = new Fixture(0, ["reference"]);
    const out = f.ir.slot("number");
    const extra = f.ir.slot("number");
    const b1 = f.ir.block();
    const b2 = f.ir.block();
    const hit = f.ir.block();
    const fail = f.ir.block();
    f.ir.end({
      ...span,
      kind: "record",
      operation: "read",
      object: f.ir.load(0),
      record: 0,
      field: 0,
      slot: out,
      consequent: hit,
      alternate: b1,
    });
    f.ir.at(b1);
    if (preventFusion) f.ir.save(extra, f.constant(1));
    f.ir.end({
      ...span,
      kind: "record",
      operation: "read",
      object: f.ir.load(0),
      record: 1,
      field: 0,
      slot: out,
      consequent: hit,
      alternate: b2,
    });
    f.ir.at(b2);
    if (preventFusion) f.ir.save(extra, f.constant(2));
    f.ir.end({
      ...span,
      kind: "record",
      operation: "read",
      object: f.ir.load(0),
      record: 2,
      field: 1,
      slot: out,
      consequent: hit,
      alternate: fail,
    });
    f.ir.at(hit);
    f.ir.end({ ...span, kind: "return", value: f.ir.load(out) });
    f.ir.at(fail);
    return { records, functions: [f.finish(f.constant(0))] };
  }
  const fused = emitX64Module(buildDispatch(false), linuxX86_64Target.hostABI);
  const unfused = emitX64Module(buildDispatch(true), linuxX86_64Target.hostABI);
  assert.ok(fused.ok && unfused.ok);
  assert.ok(
    fused.value.functions[0]!.byteLength <
      unfused.value.functions[0]!.byteLength,
    `expected fused dispatch (${fused.value.functions[0]!.byteLength}) < unfused (${unfused.value.functions[0]!.byteLength})`,
  );
});

const runner = process.env.TINT_X64_SCALAR_RUNNER;
test("x86-64 emits string-hash and precomputes literal pool offset-12 fields", () => {
  const f = new Fixture(0, ["string"]);
  const lit = f.ir.next();
  f.ir.emit({ ...span, kind: "string-literal", id: lit, value: "key0" });
  const h1 = f.ir.next();
  f.ir.emit({ ...span, kind: "string-hash", id: h1, string: f.ir.load(0) });
  const h2 = f.ir.next();
  f.ir.emit({ ...span, kind: "string-hash", id: h2, string: lit });
  const emitted = emitX64Module(
    { functions: [f.finish(f.binary("+", h1, h2))] },
    linuxX86_64Target.hostABI,
  );
  assert.ok(emitted.ok, JSON.stringify(emitted));
  assert.ok(emitted.value.code.length > 0);
});

test(
  "x86-64 runner executes freestanding scalar fixtures",
  {
    skip:
      runner !== "x64-local" &&
      runner !== "x64-qemu-dev" &&
      runner !== "x64-ssh",
  },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "tint-x64-scalar-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const artifacts = runnerFixtures.map(({ bytes }, i) => {
      const path = join(directory, String(i));
      writeFileSync(path, bytes(), { mode: 0o755 });
      return nativeArtifact("linux-x86_64", path);
    });
    const results = runNativeBatch(
      artifacts.map((artifact) => ({ artifact, timeoutMs: 5000 })),
      { ...process.env, TINT_NATIVE_RUNNER: runner },
    );
    for (const [i, result] of results.entries()) {
      const fixture = runnerFixtures[i]!;
      assert.equal(result.executor?.runner, runner, JSON.stringify(result));
      assert.equal(
        result.kind,
        "exited",
        fixture.name + " " + JSON.stringify(result),
      );
      if (result.kind === "exited")
        assert.equal(result.status, fixture.status, fixture.name);
      assert.equal(result.stdout, "", fixture.name);
    }
    assert.equal(results.length, runnerFixtures.length);
    console.log(JSON.stringify(results));
  },
);
