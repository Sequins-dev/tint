// Native LLDB verification of %TypedArray%.from fast path and edge cases on a
// 128 MiB managed heap (matching the Node API harness budget): multi-megabyte
// TypedArray copies, cross-kind numeric and BigInt conversions, mappers,
// custom subclass constructors that detach/mutate the source, patched
// iterators, detached sources, and array-like fallback. Node computes the
// expected trace from the exact same source.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { prepareHostedFixture, sharedFixtureImage } from "./hosted-fixture.ts";
import {
  cleanupNativeBinary,
  generalRunDispatcher,
  nodeProcessModule,
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const largeFastPathSource = `function checkU8() {
  const mb = 1024 * 1024;
  const big = new Uint8Array(16 * mb);
  big[0] = 11;
  big[8 * mb] = 77;
  big[big.length - 1] = 222;
  const copied = Uint8Array.from(big);
  return [
    copied !== big,
    copied.length,
    copied[0],
    copied[8 * mb],
    copied[copied.length - 1],
  ].join(",");
}
function checkF64() {
  const mb = 1024 * 1024;
  const f64Src = new Uint8Array(4 * mb);
  f64Src[0] = 3;
  f64Src[2 * mb] = 129;
  f64Src[f64Src.length - 1] = 255;
  const f64 = Float64Array.from(f64Src);
  return [f64.length, f64[0], f64[2 * mb], f64[f64.length - 1]].join(",");
}
function checkBigInt() {
  const biSrc = new BigInt64Array(256 * 1024);
  biSrc[0] = -1n;
  biSrc[biSrc.length - 1] = 42n;
  const bu = BigUint64Array.from(biSrc);
  const backBi = BigInt64Array.from(bu);
  return [
    bu.length,
    String(bu[0]),
    String(backBi[0]),
    String(backBi[backBi.length - 1]),
  ].join(",");
}
function checkMapped() {
  const mb = 1024 * 1024;
  const mapSrc = new Uint8Array(2 * mb);
  mapSrc[0] = 5;
  mapSrc[mapSrc.length - 1] = 250;
  const mapped = Uint8Array.from(mapSrc, (v, i) => (v + i) & 255);
  return [mapped.length, mapped[0], mapped[mapped.length - 1]].join(",");
}
export function trace() {
  return [checkU8(), checkF64(), checkBigInt(), checkMapped()].join("|");
}`;

const semanticsEdgeCasesSource = `export function trace() {
  const out = [];

  // 1. Custom subclass constructor mutating and detaching source still receives
  // the pre-constructor snapshotted elements per ECMA-262 23.2.2.1 Step 6a-c
  // (IteratorToList runs before TypedArrayCreateFromConstructor). Only checked
  // natively because V8's fast path has a known bug returning 0/0/0 here.
  const src1 = new Uint8Array([10, 20, 30]);
  class MutatingSub extends Uint8Array {
    constructor(len) {
      src1[0] = 99;
      src1.buffer.transfer();
      super(len);
    }
  }
  const sub1 = MutatingSub.from(src1);
  out.push("sub:" + Array.from(sub1).join("/") + ":srcLen=" + src1.length);

  // 2. Mapper detaching source still receives snapshotted elements.
  const src2 = new Uint8Array([4, 5, 6]);
  const mapped2 = Uint8Array.from(src2, (v, i) => {
    if (i === 0) src2.buffer.transfer();
    return v * 2;
  });
  out.push("mapDetach:" + Array.from(mapped2).join("/") + ":srcLen=" + src2.length);

  // 3. Detached source throws TypeError before constructor is invoked.
  const detached = new Uint8Array([1, 2]);
  detached.buffer.transfer();
  let ctorCalled = false;
  class ProbeCtor extends Uint8Array {
    constructor(len) {
      ctorCalled = true;
      super(len);
    }
  }
  try {
    ProbeCtor.from(detached);
    out.push("detached:no-throw");
  } catch (e) {
    out.push("detached:" + (e instanceof TypeError) + ":ctor=" + ctorCalled);
  }

  // 4. BigInt <-> Number mismatch: empty succeeds, non-empty throws TypeError.
  out.push("emptyBi:" + BigInt64Array.from(new Uint8Array(0)).length);
  try {
    BigInt64Array.from(new Uint8Array([1]));
    out.push("mismatch:no-throw");
  } catch (e) {
    out.push("mismatch:" + (e instanceof TypeError));
  }

  // 5. Patched [Symbol.iterator] on source uses observable slow path.
  const customIter = new Uint8Array([1, 2]);
  customIter[Symbol.iterator] = function* () {
    yield 40;
    yield 2;
  };
  out.push("customIter:" + Array.from(Uint8Array.from(customIter)).join("/"));

  // 6. Patched %ArrayIteratorPrototype%.next uses observable slow path.
  const iterProto = Object.getPrototypeOf(new Uint8Array(0)[Symbol.iterator]());
  const origNext = iterProto.next;
  let nextCount = 0;
  iterProto.next = function () {
    nextCount++;
    return origNext.call(this);
  };
  try {
    const res = Uint8Array.from(new Uint8Array([7, 8, 9]));
    out.push("patchedNext:" + Array.from(res).join("/") + ":calls=" + nextCount);
  } finally {
    iterProto.next = origNext;
  }

  // 7. Array-like path when [Symbol.iterator] is null.
  const noIter = new Uint8Array([3, 6, 9]);
  noIter[Symbol.iterator] = null;
  out.push("noIter:" + Array.from(Uint8Array.from(noIter)).join("/"));

  return out.join("|");
}`;

const cases = [
  {
    name: "large-fast-path",
    title:
      "TypedArray.from handles 16 MiB Uint8Array, 4 MiB Float64Array, BigInt, and 2 MiB mapper on a 128 MiB heap",
    source: largeFastPathSource,
  },
  {
    name: "semantics-edge-cases",
    title:
      "TypedArray.from preserves snapshot, detachment, mismatch, and patched-iterator semantics",
    source: semanticsEdgeCasesSource,
  },
] as const;

function nodeExpectations(): Record<string, string> {
  const directory = mkdtempSync(join(tmpdir(), "tint-typed-array-from-"));
  try {
    for (const entry of cases)
      writeFileSync(join(directory, `${entry.name}.mjs`), entry.source);
    writeFileSync(
      join(directory, "runner.mjs"),
      `const out = {};
for (const name of ${JSON.stringify(cases.map((entry) => entry.name))}) {
  const mod = await import("./" + name + ".mjs");
  out[name] = mod.trace();
}
console.log(JSON.stringify(out));
`,
    );
    const run = spawnSync(process.execPath, ["runner.mjs"], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, TZ: "UTC" },
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as Record<string, string>;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let suiteBinary: string | undefined;
function typedArrayFromSuiteBinary(): string {
  if (suiteBinary !== undefined) return suiteBinary;
  const expected = nodeExpectations();
  // Override check 1's V8 fast-path divergence with the ECMA-262 23.2.2.1 spec
  // value (IteratorToList runs before TypedArrayCreateFromConstructor).
  expected["semantics-edge-cases"] = expected["semantics-edge-cases"]!.replace(
    /^sub:0\/0\/0:srcLen=0\|/,
    "sub:10/20/30:srcLen=0|",
  );
  const built = cases.map((entry) => ({
    name: entry.name,
    specifier: `./${entry.name}.ts`,
    id: `fixture:typed-array-from-${entry.name}`,
    text:
      entry.source +
      `\nexport function run() {\n  const got = trace();\n  const exp = ${JSON.stringify(expected[entry.name])};\n  if (got !== exp) {\n    console.error("MISMATCH", got, "vs", exp);\n    return 1;\n  }\n  return 42;\n}\n`,
  }));
  const dispatcher = generalRunDispatcher(built);
  suiteBinary = sharedFixtureImage(
    "typed-array-from-suite",
    [dispatcher, ...built.map((entry) => entry.text)],
    () =>
      prepareHostedFixture(
        dispatcher,
        "typed-array-from-suite",
        [
          ["node:process", nodeProcessModule],
          ...built.map(({ specifier, id }): [string, string] => [
            specifier,
            id,
          ]),
        ],
        built.map(({ id, text }) => parseFixtureModule(id, text)),
        [],
        [],
        {
          managedBytes: 128 * 1024 * 1024,
          allocationCapacity: 1048576,
        },
      ),
  );
  return suiteBinary;
}

after(() => {
  cleanupNativeBinary(suiteBinary);
});

for (const entry of cases)
  test(entry.title, () => {
    runNativeSuiteCase(typedArrayFromSuiteBinary(), [entry.name]);
  });
