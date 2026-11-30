import { test } from "node:test";
import assert from "node:assert/strict";
import { createSourceText } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import { checkClosureModule, checkModule } from "@tint/typescript/checker";
import { lowerModuleEntries } from "@tint/ts-native/closure/lowering";
import {
  decodePreparedLoweringRangeReply,
  encodePreparedLoweringEntry,
  encodePreparedLoweringRangeReply,
  openPreparedLoweringCohort,
  type PreparedLoweringExecutor,
} from "@tint/ts-native/scalar";
import {
  createByteWriter,
  createPackedVocabulary,
  encodeFunction,
  writtenBytes,
} from "@tint/ir/storage";
import type { FunctionIR, ModuleIR } from "@tint/ir/scalar";

const targetLayout = {
  pointerSize: 8 as const,
  wordSize: 8 as const,
  allocationAlignment: 16 as const,
  frameAlignment: 16 as const,
  maxAlignment: 16 as const,
};

function parseAndCheck(source: string) {
  const bytes = new TextEncoder().encode(source);
  const text = createSourceText(bytes, bytes.length);
  assert.ok(text.ok);
  const parsed = parseModule(text.value);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const checked = checkClosureModule(parsed.value);
  assert.ok(checked.ok, JSON.stringify(checked));
  return checked.value;
}

function encodeCanonicalFunction(fn: FunctionIR): Uint8Array {
  const writer = createByteWriter(1024);
  const vocab = createPackedVocabulary();
  encodeFunction(writer, vocab, fn);
  return writtenBytes(writer);
}

function assertModulesIdenticalIR(actual: ModuleIR, expected: ModuleIR): void {
  assert.equal(actual.functions.length, expected.functions.length);
  for (let i = 0; i < expected.functions.length; i++) {
    const a = actual.functions[i];
    const b = expected.functions[i];
    assert.ok(
      a !== undefined && b !== undefined,
      "missing function " + String(i),
    );
    assert.deepEqual(
      encodeCanonicalFunction(a),
      encodeCanonicalFunction(b),
      "function " + String(i) + " (" + b.name + ") IR mismatch",
    );
  }
}

function roundTripExecutor(
  stats: {
    batches: number;
    entries: number;
    workerOk: number;
    workerFailed: number;
    serialCount: number;
  },
  options?: {
    readonly failAll?: boolean;
    readonly failEveryOther?: boolean;
  },
): PreparedLoweringExecutor {
  return (req) => {
    stats.batches++;
    const count = req.fnIds.length;
    stats.entries += count;
    stats.serialCount = req.serialCount;
    if (options?.failAll === true) return undefined;
    const cohort = openPreparedLoweringCohort(
      req.sharedBytes,
      req.bodyBytes,
      req.offsets,
    );
    const out: (FunctionIR | undefined)[] = [];
    const chunk = 2;
    for (let first = 0; first < count; first += chunk) {
      const end = Math.min(count, first + chunk);
      const reply = encodePreparedLoweringRangeReply(first, end, cohort);
      const decoded = decodePreparedLoweringRangeReply(reply, end - first);
      assert.ok(decoded !== undefined);
      for (let i = 0; i < decoded.length; i++) {
        const idx = first + i;
        if (options?.failEveryOther === true && idx % 2 === 1) {
          out.push(undefined);
          stats.workerFailed++;
          continue;
        }
        const fn = decoded[i];
        out.push(fn);
        if (fn !== undefined) stats.workerOk++;
        else stats.workerFailed++;
      }
    }
    return {
      functions: out,
      workerExecuted: stats.workerOk,
      fallbackCount: stats.workerFailed,
    };
  };
}

test("prepared lowering preserves structural IR parity across cold, captured, hoisted, stub, and unsupported entries", () => {
  const source = `
    export function hostImport(x: number): number { return x; }

    export function coldAdd(a: number, b: number): number {
      const sum = a + b;
      return sum > 10 ? sum - 1 : sum + 1;
    }

    export function hoistedCapture(n: number): number {
      let acc = 0;
      function visit(k: number): number {
        if (k <= 0) return acc;
        acc = acc + k;
        return visit(k - 1);
      }
      return visit(n);
    }

    export function multiClosurePlanner(seed: number): number {
      let shared = seed;
      const first = (d: number): number => {
        shared = shared + d;
        return shared;
      };
      const second = (d: number): number => {
        shared = shared * d;
        return shared;
      };
      const pair = { a: first(2), b: second(3) };
      return pair.a + pair.b;
    }

    export function destructuredUnsupported(pair: { x: number; y: number }): number {
      const { x, y } = pair;
      return x + y;
    }

    export function main(): number {
      return (
        hostImport(1) +
        coldAdd(4, 5) +
        hoistedCapture(3) +
        multiClosurePlanner(2) +
        destructuredUnsupported({ x: 7, y: 8 })
      );
    }
  `;
  const checked = parseAndCheck(source);
  const allEntries = checked.bindings.functions
    .filter((f) => f !== undefined)
    .map((f) => f.id);
  const importedBinding = checked.bindings.bindings.find(
    (b) => b !== undefined && b.kind === "function" && b.name === "hostImport",
  );
  assert.ok(importedBinding !== undefined);
  const importedId = checked.bindings.functions.find(
    (f) => f !== undefined && f.node === importedBinding.node,
  )?.id;
  assert.ok(importedId !== undefined);

  const serial = lowerModuleEntries(checked, allEntries, targetLayout, 4096, {
    importedFunctions: [importedId],
    debug: true,
  });
  assert.ok(serial.ok, JSON.stringify(serial));

  const okStats = {
    batches: 0,
    entries: 0,
    workerOk: 0,
    workerFailed: 0,
    serialCount: 0,
  };
  const parallel = lowerModuleEntries(checked, allEntries, targetLayout, 4096, {
    importedFunctions: [importedId],
    debug: true,
    preparedLowering: roundTripExecutor(okStats),
  });
  assert.ok(parallel.ok, JSON.stringify(parallel));
  assert.ok(okStats.batches >= 1);
  assert.ok(
    okStats.workerOk >= 4,
    "expected ordinary & captured functions on worker path",
  );
  assert.equal(okStats.workerFailed, 0);
  assert.ok(
    okStats.serialCount >= 1,
    "expected destructured function to fall back to serial in its reserved slot",
  );
  assertModulesIdenticalIR(parallel.value.module, serial.value.module);

  // Worker returning partial undefined entries replays only missing slots serially.
  const partialStats = {
    batches: 0,
    entries: 0,
    workerOk: 0,
    workerFailed: 0,
    serialCount: 0,
  };
  const partial = lowerModuleEntries(checked, allEntries, targetLayout, 4096, {
    importedFunctions: [importedId],
    debug: true,
    preparedLowering: roundTripExecutor(partialStats, { failEveryOther: true }),
  });
  assert.ok(partial.ok);
  assert.ok(partialStats.workerFailed > 0);
  assertModulesIdenticalIR(partial.value.module, serial.value.module);

  // Worker returning undefined falls back cleanly for the whole cohort.
  const failStats = {
    batches: 0,
    entries: 0,
    workerOk: 0,
    workerFailed: 0,
    serialCount: 0,
  };
  const recovered = lowerModuleEntries(
    checked,
    allEntries,
    targetLayout,
    4096,
    {
      importedFunctions: [importedId],
      debug: true,
      preparedLowering: roundTripExecutor(failStats, { failAll: true }),
    },
  );
  assert.ok(recovered.ok);
  assert.ok(failStats.batches >= 1);
  assertModulesIdenticalIR(recovered.value.module, serial.value.module);
});

test("prepared lowering enforces per-entry byte cap without corrupting writer state", () => {
  const bytes = new TextEncoder().encode(
    "export function f(a: number, b: number): number { return a + b + 1 + 2 + 3; }",
  );
  const text = createSourceText(bytes, bytes.length);
  assert.ok(text.ok);
  const parsed = parseModule(text.value);
  assert.ok(parsed.ok);
  const checked = checkModule(parsed.value);
  assert.ok(checked.ok);
  const fn = checked.value.functions[0];
  assert.ok(fn !== undefined);
  const writer = createByteWriter(64);
  writer.bytes[0] = 42;
  writer.length = 1;
  const ok = encodePreparedLoweringEntry(
    writer,
    { fn, signatureCount: 1, records: undefined, owned: undefined },
    16,
  );
  assert.equal(ok, false);
  assert.equal(writer.length, 1);
  assert.equal(writer.bytes[0], 42);
});
