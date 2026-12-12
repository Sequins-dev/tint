import { test } from "node:test";
import assert from "node:assert/strict";
import {
  functionHeader,
  summarizeEffects,
  type Block,
  type FunctionIR,
  type Instruction,
  type ModuleIR,
} from "@tint/ir/scalar";
import {
  arraySelectionLocalBatchFactOnlyFlag,
  arraySelectionLocalBatchStage0Flag,
  arraySelectionLocalBatchStage1Flag,
  arraySelectionLocalBatchStage2Flag,
  arraySelectionLocalBatchStage3Flag,
  arraySelectionLocalBatchStage4Flag,
  arraySelectionLocalBatchStageCount,
  arraySelectionLocalBatchStages,
  finalLocalBatchReselectedFlag,
  finalLocalBatchStageCount,
  finalLocalBatchStages,
  foldSSAConstants,
  optimizeModule,
  reuseUnionReads,
  runArraySelectionLocalBatch,
  runFinalLocalBatch,
  runFunctionLocalCleanup,
  unboundedWork,
  type FunctionCohortExecutor,
  type FunctionCohortStageResult,
} from "@tint/ir/optimization";
import {
  cohortStatusChanged,
  cohortStatusFailed,
  createCohortGenerationBodySource,
  decodeCohortBatchRangeEntries,
  decodeCohortRangeEntries,
  decodeFunction,
  encodeCohortBatchRangeReply,
  encodeCohortRangeReply,
  openFunctionCohort,
  packCohortGeneration,
  packFunctionCohort,
} from "@tint/ir/storage";
import {
  darwinAArch64Target,
  linuxAArch64Target,
  linuxX86_64Target,
} from "@tint/platform/target";
import { parseModule } from "@tint/typescript/syntax";
import { createSourceTextView } from "@tint/source/text";
import { readFileSync } from "node:fs";
import { projectFiles, projectMappings } from "../src/catalog.ts";
import {
  compilerBuildRequest,
  compilerMappingsForTarget,
  loadCompilerSourceGraph,
} from "../src/project.ts";
import { expandForeignInputs } from "../src/native/foreign/index.ts";
import { parseCompilerArguments } from "../src/cli-arguments.ts";
import {
  openNativeProgramEmission,
  type ForeignLibrary,
} from "../src/native/index.ts";
import {
  admitEmissionWorkers,
  cohortPassArraySelectionLocalBatch,
  cohortPassFinalLocalBatch,
  cohortPassReuseUnionReads,
  cohortPassSelectedLocalCleanup,
  cohortPassSSAConstants,
  cohortSerialOversizedBodyBytesForPass,
  computeCompilerSoftOldLimitBytes,
  decodeCohortInitMessage,
  decodeCohortJobMessage,
  decodeCohortReplyHeader,
  decodeErrorMessage,
  decodeInitMessage,
  decodeJobMessage,
  decodeLowerInitMessage,
  decodeLowerJobMessage,
  decodeLowerReplyHeader,
  decodeReplyHeader,
  defaultCohortPostCommitGcRssBytes,
  defaultCohortPreMapGcRssBytes,
  defaultCompilerSoftOldLimitBytes,
  defaultLoweringHandoffGcRssBytes,
  defaultResultCreditBytes,
  defaultWorkerStackBytes,
  encodeCohortInitMessage,
  encodeCohortJobMessage,
  encodeCohortReplyHeader,
  encodeErrorMessage,
  encodeInitMessage,
  encodeJobMessage,
  encodeLowerInitMessage,
  encodeLowerJobMessage,
  encodeLowerReplyHeader,
  encodeReplyHeader,
  estimateCohortRangeCreditBytes,
  estimateRangeCreditBytes,
  minimumWorkerAdmissionBudgetBytes,
  planCohortCollection,
  planCohortRanges,
  planEmissionRanges,
  readEffectTableBytes,
  replayCohortBatchBudget,
  replayCohortSSABudget,
  shouldCollectAfterCohortCommit,
  shouldCollectAfterLowering,
  shouldCollectBeforeCohortPack,
  writeEffectTableBytes,
} from "../src/parallel-policy.ts";

const MiB = 1048576;

function syntheticModule(instructionCounts: readonly number[]): ModuleIR {
  const functions: FunctionIR[] = instructionCounts.map((count, id) => ({
    id,
    name: "fn_" + String(id),
    exported: false,
    parameters: [],
    slots: [],
    returnType: "void",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: Array.from({ length: count }, (_v, idx) => ({
          id: idx,
          kind: "constant" as const,
          value: idx,
          start: 0,
          end: 0,
        })),
        terminator: {
          kind: "return" as const,
          value: undefined,
          start: 0,
          end: 0,
        },
      },
    ],
  }));
  return {
    functions,
    records: [],
  };
}

test("planEmissionRanges covers every function contiguously and balances IR weight", () => {
  const mod = syntheticModule([100, 10, 10, 10, 10, 80, 5, 5, 90, 20]);
  const ranges = planEmissionRanges(mod, 4);
  assert.equal(ranges.length, 4);
  assert.equal(ranges[0]?.first, 0);
  for (let i = 1; i < ranges.length; i++) {
    assert.equal(ranges[i]?.first, ranges[i - 1]?.end);
    assert.ok((ranges[i]?.end ?? 0) > (ranges[i]?.first ?? 0));
  }
  assert.equal(ranges[ranges.length - 1]?.end, mod.functions.length);
  assert.deepEqual(planEmissionRanges(syntheticModule([]), 4), []);
  assert.deepEqual(planEmissionRanges(syntheticModule([10, 20]), 8), [
    { first: 0, end: 1 },
    { first: 1, end: 2 },
  ]);
});

test("admitEmissionWorkers caps or falls back to serial based on coordinator RSS and worker reserves", () => {
  const base = {
    requestedWorkers: 4,
    rangeCount: 16,
    coordinatorRssBytes: 1200 * MiB,
    wireBytes: 48 * MiB,
    workerHeapBytes: 704 * MiB,
    workerStackBytes: defaultWorkerStackBytes,
    resultCreditBytes: defaultResultCreditBytes,
  };
  // Explicit (no budget): admits all 4 requested lanes.
  const explicit = admitEmissionWorkers({
    ...base,
    memoryBudgetBytes: undefined,
  });
  assert.equal(explicit.workers, 4);
  assert.equal(explicit.reason, "explicit");

  // Budget of 2200 MiB: coordinator (1200) + wire (48) + credits (64) = 1312,
  // leaving 888 MiB, which fits exactly 1 lane (704 + 16 + 32 = 752 MiB).
  const oneLane = admitEmissionWorkers({
    ...base,
    memoryBudgetBytes: 2200 * MiB,
  });
  assert.equal(oneLane.workers, 1);
  assert.equal(oneLane.reason, "budget-capped");

  // Budget of 2900 MiB: leaves 1588 MiB -> fits 2 lanes (1504 MiB).
  const twoLanes = admitEmissionWorkers({
    ...base,
    memoryBudgetBytes: 2900 * MiB,
  });
  assert.equal(twoLanes.workers, 2);
  assert.equal(twoLanes.reason, "budget-capped");

  // Budget of 1900 MiB: leaves 588 MiB < 752 MiB -> falls back to serial.
  const serial = admitEmissionWorkers({
    ...base,
    memoryBudgetBytes: 1900 * MiB,
  });
  assert.equal(serial.workers, 0);
  assert.equal(serial.reason, "budget-exceeded");

  // Result credit estimates stay bounded below half the total credit pool.
  assert.ok(
    estimateRangeCreditBytes(10_000_000, defaultResultCreditBytes) <=
      defaultResultCreditBytes / 2,
  );
  assert.ok(estimateRangeCreditBytes(1, defaultResultCreditBytes) >= 65536);

  // Static minimum admission budget matches the zero-RSS, zero-wire boundary.
  const minimum = minimumWorkerAdmissionBudgetBytes(base.workerHeapBytes);
  const belowMin = admitEmissionWorkers({
    ...base,
    coordinatorRssBytes: 0,
    wireBytes: 0,
    memoryBudgetBytes: minimum - 1,
  });
  assert.equal(belowMin.workers, 0);
  assert.equal(belowMin.reason, "budget-exceeded");
  const atMin = admitEmissionWorkers({
    ...base,
    coordinatorRssBytes: 0,
    wireBytes: 0,
    memoryBudgetBytes: minimum,
  });
  assert.equal(atMin.workers, 1);
  assert.equal(atMin.reason, "budget-capped");
});

test("computeCompilerSoftOldLimitBytes derives coordinator soft ceiling from budget and workers", () => {
  // Default (no --memory-budget-mb): 1.25 GiB soft old-space ceiling.
  assert.equal(
    computeCompilerSoftOldLimitBytes(undefined, 0),
    defaultCompilerSoftOldLimitBytes,
  );
  assert.equal(
    computeCompilerSoftOldLimitBytes(undefined, 4),
    defaultCompilerSoftOldLimitBytes,
  );
  // Serial with explicit budget: reserves 256 MiB coordinator overhead, floor 256 MiB.
  assert.equal(computeCompilerSoftOldLimitBytes(1800 * MiB, 0), 1544 * MiB);
  assert.equal(computeCompilerSoftOldLimitBytes(400 * MiB, 0), 256 * MiB);
  // Parallel with room for all requested workers: subtracts worker reserves + credit + overhead.
  // 4 * (704 + 16 + 32) + 64 + 256 = 3328 MiB reserved; 4096 - 3328 = 768 MiB.
  assert.equal(
    computeCompilerSoftOldLimitBytes(4096 * MiB, 4, 704 * MiB),
    768 * MiB,
  );
  // Parallel with tighter budget: falls back to half budget (matching handoff GC ceilings).
  assert.equal(
    computeCompilerSoftOldLimitBytes(2400 * MiB, 4, 704 * MiB),
    1200 * MiB,
  );
  assert.equal(
    computeCompilerSoftOldLimitBytes(400 * MiB, 4, 704 * MiB),
    256 * MiB,
  );
});

test("parallel emission wire messages round-trip init, job, reply, and error payloads", () => {
  const initBytes = encodeInitMessage({
    wireBase: 0x0000_1234_5678_9000,
    preparationBytes: 123456,
    bodyBytes: 7890123,
    targetOs: "darwin",
    options: {
      maxByteLength: Number.MAX_SAFE_INTEGER,
      hostABI: darwinAArch64Target.hostABI,
      unboundedAnalysis: true,
      jsConvert: true,
      linearAllocation: true,
      generationalBarriers: true,
      pageAlignedCode: true,
      closedRoots: [42],
      workerFunctions: new Set(["worker_a", "worker_b"]),
      fastEmission: true,
    },
    ranges: [
      { first: 0, end: 10 },
      { first: 10, end: 25 },
    ],
  });
  const decodedInit = decodeInitMessage(initBytes);
  assert.equal(decodedInit.wireBase, 0x0000_1234_5678_9000);
  assert.equal(decodedInit.preparationBytes, 123456);
  assert.equal(decodedInit.bodyBytes, 7890123);
  assert.equal(decodedInit.targetOs, "darwin");
  assert.equal(decodedInit.options.unboundedAnalysis, true);
  assert.equal(decodedInit.options.jsConvert, true);
  assert.equal(decodedInit.options.linearAllocation, true);
  assert.equal(decodedInit.options.generationalBarriers, true);
  assert.equal(decodedInit.options.pageAlignedCode, true);
  assert.equal(decodedInit.options.fastEmission, true);
  assert.deepEqual(decodedInit.options.closedRoots, [42]);
  assert.deepEqual(
    [...(decodedInit.options.workerFunctions ?? [])],
    ["worker_a", "worker_b"],
  );
  assert.deepEqual(decodedInit.ranges, [
    { first: 0, end: 10 },
    { first: 10, end: 25 },
  ]);

  const forms = {
    calls: true,
    addresses: false,
    far: true,
    longBranches: [1, 5],
    longAddresses: [9],
    islands: [2],
    farBranches: [11, 14],
  };
  const job = decodeJobMessage(encodeJobMessage({ rangeIndex: 7, forms }));
  assert.deepEqual(job, { rangeIndex: 7, forms });

  const reply = decodeReplyHeader(encodeReplyHeader(7, forms, 4096));
  assert.equal(reply.rangeIndex, 7);
  assert.deepEqual(reply.forms, forms);
  assert.equal(reply.packetByteLength, 4096);
  assert.ok(reply.packetOffset > 0);

  const err = decodeErrorMessage(encodeErrorMessage(3, "boom"));
  assert.deepEqual(err, { rangeIndex: 3, message: "boom" });
  const globalErr = decodeErrorMessage(encodeErrorMessage(-1, "fatal"));
  assert.deepEqual(globalErr, { rangeIndex: -1, message: "fatal" });
});

test("compilerMappingsForTarget binds target-specific parallel hosts for AArch64 and keeps stub for x86-64", () => {
  const fakeLibrary = (module: string, fnName: string): ForeignLibrary =>
    ({
      id: module,
      declaration: {
        module,
        functions: [{ name: fnName }],
      },
      stubs: [],
      views: [],
    }) as unknown as ForeignLibrary;
  const darwinLibs = [
    fakeLibrary("tint:c/worker-thread-host", "pipe"),
    fakeLibrary("tint:c/darwin-reactor", "kqueue"),
  ];
  const linuxLibs = [
    fakeLibrary("tint:c/worker-thread-host", "pipe"),
    fakeLibrary("tint:c/linux-reactor", "epoll_create1"),
  ];
  const findParallelHost = (
    mapped: ReturnType<typeof compilerMappingsForTarget>,
  ): string | undefined =>
    mapped.find((m) => m.specifier === "@tint/platform/parallel-host")?.target;

  assert.equal(
    findParallelHost(
      compilerMappingsForTarget(
        projectMappings(),
        darwinAArch64Target,
        darwinLibs,
      ),
    ),
    "packages/platform/src/darwin/parallel-host.ts",
  );
  assert.equal(
    findParallelHost(
      compilerMappingsForTarget(
        projectMappings(),
        linuxAArch64Target,
        linuxLibs,
      ),
    ),
    "packages/platform/src/linux/parallel-host.ts",
  );
  assert.equal(
    findParallelHost(
      compilerMappingsForTarget(projectMappings(), linuxX86_64Target, []),
    ),
    "packages/platform/src/parallel-host.ts",
  );
});

test("loadCompilerSourceGraph and compilerBuildRequest isolate threaded worker modules to AArch64 worker builds", () => {
  const inputs = projectFiles().map((file) => ({
    id: file.id,
    packageId: file.packageId,
    bytes: new Uint8Array(readFileSync(file.id)),
  }));
  const armForeign = expandForeignInputs(inputs, darwinAArch64Target.c);
  assert.ok(armForeign.ok);
  const armMappings = [
    ...compilerMappingsForTarget(
      projectMappings(),
      darwinAArch64Target,
      armForeign.value.libraries,
    ),
    ...armForeign.value.mappings,
  ];
  const armGraph = loadCompilerSourceGraph(
    armForeign.value.inputs,
    armMappings,
  );
  assert.ok(armGraph.ok);
  assert.ok(
    armGraph.value.ids.includes("packages/compiler/src/cli-threaded.ts"),
  );
  const armRequest = compilerBuildRequest(
    [],
    () => {},
    armForeign.value.libraries,
    armGraph.value,
  );
  assert.equal(armRequest.entry, "packages/compiler/src/cli-threaded.ts");
  assert.equal(armRequest.start, "mainThreaded");
  assert.equal(armRequest.threaded, true);
  assert.equal(armRequest.threadExitPipe, true);
  assert.ok(
    armGraph.value.ids.includes("packages/native-runtime/src/process-spawn.ts"),
  );
  assert.equal(
    armRequest.hostBindings.some(
      (binding) =>
        binding.operation === "memory-read-word" ||
        binding.operation === "root-head",
    ),
    false,
    "compiler self-build must not bind raw memory inspection that declines dense-reference-lists",
  );

  const x64Foreign = expandForeignInputs(inputs, linuxX86_64Target.c);
  assert.ok(x64Foreign.ok);
  const x64Mappings = [
    ...compilerMappingsForTarget(
      projectMappings(),
      linuxX86_64Target,
      x64Foreign.value.libraries,
    ),
    ...x64Foreign.value.mappings,
  ];
  const x64Graph = loadCompilerSourceGraph(
    x64Foreign.value.inputs,
    x64Mappings,
  );
  assert.ok(x64Graph.ok);
  assert.ok(
    !x64Graph.value.ids.includes("packages/compiler/src/cli-threaded.ts"),
  );
  assert.ok(
    !x64Graph.value.ids.includes(
      "packages/native-runtime/src/intrinsics/shared-atomics.ts",
    ),
  );
  assert.ok(
    !x64Graph.value.ids.includes(
      "packages/native-runtime/src/intrinsics/packet-memory.ts",
    ),
  );
  const x64Request = compilerBuildRequest(
    [],
    () => {},
    x64Foreign.value.libraries,
    x64Graph.value,
  );
  assert.equal(x64Request.entry, "packages/compiler/src/cli.ts");
  assert.equal(x64Request.start, "main");
  assert.equal(x64Request.threaded, undefined);
  assert.equal(
    x64Request.hostBindings.some(
      (binding) =>
        binding.operation === "memory-read-word" ||
        binding.operation === "root-head",
    ),
    false,
    "x64 compiler self-build must not bind raw memory inspection that declines dense-reference-lists",
  );
});

test("cohort wire messages, range planning with oversized isolation, and SSA budget replay", () => {
  const initBytes = encodeCohortInitMessage({
    wireBase: 0x0000_2345_6789_0000,
    headerBytes: 4096,
    bodyBytes: 524288,
    passCode: cohortPassSSAConstants,
    ranges: [
      { first: 0, end: 4 },
      { first: 4, end: 5 },
      { first: 5, end: 9 },
    ],
  });
  const init = decodeCohortInitMessage(initBytes);
  assert.equal(init.wireBase, 0x0000_2345_6789_0000);
  assert.equal(init.headerBytes, 4096);
  assert.equal(init.bodyBytes, 524288);
  assert.equal(init.passCode, cohortPassSSAConstants);
  assert.deepEqual(init.ranges, [
    { first: 0, end: 4 },
    { first: 4, end: 5 },
    { first: 5, end: 9 },
  ]);
  assert.deepEqual(
    decodeCohortJobMessage(encodeCohortJobMessage({ rangeIndex: 2 })),
    { rangeIndex: 2 },
  );
  const reply = decodeCohortReplyHeader(encodeCohortReplyHeader(2, 1024));
  assert.equal(reply.rangeIndex, 2);
  assert.equal(reply.replyByteLength, 1024);
  assert.ok(reply.replyOffset > 0);

  // Oversized single function at index 3 routes to serialIndices, while
  // single-job large function at index 1 isolates into its own range and
  // dispatches first (LPT).
  const weights = new Uint32Array([10, 200, 10, 500, 10, 10]);
  const offsets = new Uint32Array([
    0, 100, 100, 1600, 1600, 1700, 1700, 6700, 6700, 6800, 6800, 6900,
  ]);
  const plan = planCohortRanges(weights, offsets, 4, 4000, 1000);
  assert.deepEqual(plan.serialIndices, [3]);
  assert.equal(plan.oversizedRanges.length, 1);
  const ovIdx = plan.oversizedRanges[0] ?? -1;
  assert.deepEqual(plan.ranges[ovIdx], { first: 1, end: 2 });
  assert.equal(plan.dispatchOrder[0], ovIdx);
  assert.equal(plan.ranges[0]?.first, 0);
  assert.equal(plan.ranges[plan.ranges.length - 1]?.end, 6);

  // Budget replay checks exact unbounded invariants.
  const okReplay = replayCohortSSABudget(
    unboundedWork,
    100,
    [50, 75, 25],
    [1, 0, 2],
  );
  assert.deepEqual(okReplay, {
    ok: true,
    visited: 150,
    rewritten: 3,
    skipped: 0,
  });
  const finiteRejected = replayCohortSSABudget(100000, 0, [10], [1]);
  assert.equal(finiteRejected.ok, false);
  const mismatchedRejected = replayCohortSSABudget(
    unboundedWork,
    0,
    [10, 20],
    [1],
  );
  assert.equal(mismatchedRejected.ok, false);
});

test("optimizeModule SSA cohort matches serial output, honors selection/passLimit/finite caps, and recovers on worker failure", () => {
  const s = { start: 0, end: 0 };
  // Build a multi-function module where fn 0 and fn 2 have SSA-foldable
  // cross-block slot constants while fn 1 stays unchanged.
  function ssaFoldableFn(id: number, value: number): FunctionIR {
    return {
      id,
      name: "ssa_" + String(id),
      exported: true,
      parameters: [],
      slots: ["number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "constant", id: 0, value, ...s },
            { kind: "store", slot: 0, value: 0, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 1,
          instructions: [
            { kind: "load", id: 1, slot: 0, ...s },
            { kind: "constant", id: 2, value: 1, ...s },
            { kind: "binary", id: 3, operator: "+", left: 1, right: 2, ...s },
          ],
          terminator: { kind: "return", value: 3, ...s },
        },
      ],
    };
  }
  const unchangedFn: FunctionIR = {
    id: 1,
    name: "unchanged",
    exported: true,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
        terminator: { kind: "return", value: 0, ...s },
      },
    ],
  };
  const mod: ModuleIR = {
    functions: [ssaFoldableFn(0, 10), unchangedFn, ssaFoldableFn(2, 20)],
    records: [],
  };

  const serial = optimizeModule(mod, unboundedWork);
  let calls = 0;
  let injectedFailure = false;
  const makeSimulatedCohort = (failFirst: boolean): FunctionCohortExecutor => {
    return (req) => {
      if (req.pass !== "ssa-constants") return undefined;
      calls++;
      const retained: (FunctionIR | undefined)[] =
        req.version.module.functions.slice();
      req.version.module = { ...req.version.module, functions: [] };
      const packed = packFunctionCohort(retained, req.selected, true);
      const opened = openFunctionCohort(packed.header, packed.bodies);
      const rangePlan = planCohortRanges(packed.weights, packed.offsets, 2);
      const replies = rangePlan.ranges.map((range, rangeIdx) =>
        encodeCohortRangeReply(range, opened, (fn) => {
          if (failFirst && !injectedFailure && rangeIdx === 0) {
            injectedFailure = true;
            return undefined;
          }
          return foldSSAConstants(fn, unboundedWork);
        }),
      );
      const entryVisited: number[] = [];
      const entryRewritten: number[] = [];
      let valid = true;
      for (let r = 0; r < rangePlan.ranges.length && valid; r++) {
        const range = rangePlan.ranges[r]!;
        let cursor = range.first;
        decodeCohortRangeEntries(
          replies[r]!,
          (fnId, status, visited, rewritten) => {
            if (
              cursor >= range.end ||
              fnId !== packed.selectedIds[cursor] ||
              status === cohortStatusFailed
            ) {
              valid = false;
              return;
            }
            entryVisited.push(visited);
            entryRewritten.push(rewritten);
            cursor++;
          },
        );
      }
      const replay = valid
        ? replayCohortSSABudget(
            req.maxInstructions,
            req.spent,
            entryVisited,
            entryRewritten,
          )
        : { ok: false, visited: 0, rewritten: 0, skipped: 0 };
      if (!replay.ok) {
        // Fallback: replay serial from intact packed input generation.
        const out: FunctionIR[] = [];
        let v = 0,
          rw = 0;
        const selMap = new Int32Array(retained.length).fill(-1);
        for (let i = 0; i < packed.selectedIds.length; i++)
          selMap[packed.selectedIds[i]!] = i;
        for (let id = 0; id < retained.length; id++) {
          const idx = selMap[id] ?? -1;
          if (idx < 0) {
            out.push(retained[id]!);
            continue;
          }
          const fn = decodeFunction(
            packed.bodies,
            packed.offsets[idx * 2]!,
            packed.offsets[idx * 2 + 1]!,
            packed.vocabulary,
          );
          const res = foldSSAConstants(
            fn,
            req.maxInstructions - req.spent - v,
          )!;
          out.push(res.fn);
          v += res.visited;
          rw += res.rewritten;
        }
        req.version.module = { ...req.version.module, functions: out };
        return { visited: v, rewritten: rw, skipped: 0, replaced: rw > 0 };
      }
      for (let r = 0; r < rangePlan.ranges.length; r++) {
        const range = rangePlan.ranges[r]!;
        let cursor = range.first;
        decodeCohortRangeEntries(
          replies[r]!,
          (fnId, status, _v, _rw, bStart, bEnd) => {
            const idx = cursor++;
            retained[fnId] =
              status === cohortStatusChanged
                ? decodeFunction(replies[r]!, bStart, bEnd, packed.vocabulary)
                : decodeFunction(
                    packed.bodies,
                    packed.offsets[idx * 2]!,
                    packed.offsets[idx * 2 + 1]!,
                    packed.vocabulary,
                  );
          },
        );
      }
      req.version.module = {
        ...req.version.module,
        functions: retained.map((f) => f!),
      };
      return {
        visited: replay.visited,
        rewritten: replay.rewritten,
        skipped: replay.skipped,
        replaced: replay.rewritten > 0,
      };
    };
  };

  const parallel = optimizeModule(mod, unboundedWork, {
    functionCohort: makeSimulatedCohort(false),
  });
  assert.ok(calls >= 1);
  assert.deepStrictEqual(parallel.module, serial.module);
  assert.deepStrictEqual(parallel.passes, serial.passes);

  // Partial worker failure must recover cleanly from intact packed input.
  const recovered = optimizeModule(mod, unboundedWork, {
    functionCohort: makeSimulatedCohort(true),
  });
  assert.equal(injectedFailure, true);
  assert.deepStrictEqual(recovered.module, serial.module);
  assert.deepStrictEqual(recovered.passes, serial.passes);

  // Finite budget and passLimit must stay on the serial path.
  let skippedCalls = 0;
  const spy: FunctionCohortExecutor = () => {
    skippedCalls++;
    return undefined;
  };
  optimizeModule(mod, 20000000, { functionCohort: spy });
  optimizeModule(mod, unboundedWork, { passLimit: 3, functionCohort: spy });
  assert.equal(skippedCalls, 0);
});

test("reuse-union-reads cohort wire, pass-aware oversized threshold, explicit changedIds, and rollback", () => {
  // Wire round-trip and pass-aware oversized ceiling.
  const initBytes = encodeCohortInitMessage({
    wireBase: 8192,
    headerBytes: 512,
    bodyBytes: 16384,
    passCode: cohortPassReuseUnionReads,
    ranges: [{ first: 0, end: 3 }],
  });
  const init = decodeCohortInitMessage(initBytes);
  assert.equal(init.passCode, cohortPassReuseUnionReads);
  const ssaLimit = cohortSerialOversizedBodyBytesForPass(
    cohortPassSSAConstants,
    704 * 1048576,
  );
  const unionLimit = cohortSerialOversizedBodyBytesForPass(
    cohortPassReuseUnionReads,
    704 * 1048576,
  );
  assert.ok(unionLimit > ssaLimit);
  assert.equal(unionLimit, Math.floor((704 * 1048576) / 256));
  const sampleOffsets = new Uint32Array([
    0,
    1024 * 1024,
    1024 * 1024,
    1536 * 1024,
  ]);
  assert.equal(
    estimateCohortRangeCreditBytes(
      { first: 0, end: 1 },
      sampleOffsets,
      defaultResultCreditBytes,
    ),
    2 * 1024 * 1024,
  );

  const s = { start: 0, end: 0 };
  const records = [0, 1].map(() => ({
    byteLength: 32,
    fields: [{ offset: 16, type: "number" as const, mutable: false }],
  }));
  function repeatedUnionReadFn(fnId: number): FunctionIR {
    const blocks: Block[] = [];
    let vid = 100;
    function addChain(
      layouts: readonly number[],
      copySlot: number,
      transfer: number,
      consequent: number,
      firstBlock: number,
    ): void {
      layouts.forEach((record, index) => {
        const obj = vid++;
        const instructions: Instruction[] =
          index === 0
            ? [
                { kind: "load", id: obj, slot: 0, ...s },
                { kind: "store", slot: copySlot, value: obj, ...s },
              ]
            : [{ kind: "load", id: obj, slot: copySlot, ...s }];
        blocks.push({
          id: firstBlock + index,
          instructions,
          terminator: {
            kind: "record",
            object: obj,
            record,
            field: 0,
            operation: "read",
            slot: transfer,
            consequent,
            alternate: index + 1 < layouts.length ? firstBlock + index + 1 : 1,
            ...s,
          },
        });
      });
    }
    blocks.push({
      id: 0,
      instructions: [],
      terminator: { kind: "jump", target: 4, ...s },
    });
    blocks.push({
      id: 1,
      instructions: [],
      terminator: { kind: "trap", ...s },
    });
    blocks.push({
      id: 2,
      instructions: [],
      terminator: { kind: "jump", target: 6, ...s },
    });
    blocks.push({
      id: 3,
      instructions: [{ kind: "load", id: vid++, slot: 4, ...s }],
      terminator: { kind: "return", value: vid - 1, ...s },
    });
    addChain([0, 1], 1, 2, 2, 4);
    addChain([0, 1], 3, 4, 3, 6);
    const ordered: Block[] = [];
    for (const block of blocks) ordered[block.id] = block;
    return {
      id: fnId,
      name: "union_" + String(fnId),
      exported: true,
      parameters: [0],
      slots: ["reference", "reference", "number", "reference", "number"],
      returnType: "number",
      entry: 0,
      blocks: ordered,
    };
  }
  const unchangedFn: FunctionIR = {
    id: 1,
    name: "unchanged",
    exported: true,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
        terminator: { kind: "return", value: 0, ...s },
      },
    ],
  };
  const mod: ModuleIR = {
    functions: [repeatedUnionReadFn(0), unchangedFn, repeatedUnionReadFn(2)],
    records,
  };

  const serial = optimizeModule(mod, unboundedWork);
  let unionCalls = 0;
  let injectedFailure = false;
  let observedChangedIds: readonly number[] | undefined;
  const makeExecutor = (failUnion: boolean): FunctionCohortExecutor => {
    return (req) => {
      if (req.pass !== "reuse-union-reads") return undefined;
      unionCalls++;
      const retained: (FunctionIR | undefined)[] =
        req.version.module.functions.slice();
      req.version.module = { ...req.version.module, functions: [] };
      const packed = packFunctionCohort(retained, req.selected, true);
      const opened = openFunctionCohort(packed.header, packed.bodies);
      const rangePlan = planCohortRanges(packed.weights, packed.offsets, 2);
      const replies = rangePlan.ranges.map((range, rangeIdx) =>
        encodeCohortRangeReply(range, opened, (fn) => {
          if (failUnion && !injectedFailure && rangeIdx === 0) {
            injectedFailure = true;
            return undefined;
          }
          return reuseUnionReads(fn, unboundedWork);
        }),
      );
      const entryVisited: number[] = [];
      const entryRewritten: number[] = [];
      let valid = true;
      for (let r = 0; r < rangePlan.ranges.length && valid; r++) {
        const range = rangePlan.ranges[r]!;
        let cursor = range.first;
        decodeCohortRangeEntries(
          replies[r]!,
          (fnId, status, visited, rewritten) => {
            if (
              cursor >= range.end ||
              fnId !== packed.selectedIds[cursor] ||
              status === cohortStatusFailed
            ) {
              valid = false;
              return;
            }
            entryVisited.push(visited);
            entryRewritten.push(rewritten);
            cursor++;
          },
        );
      }
      const replay = valid
        ? replayCohortSSABudget(
            req.maxInstructions,
            req.spent,
            entryVisited,
            entryRewritten,
          )
        : { ok: false, visited: 0, rewritten: 0, skipped: 0 };
      if (!replay.ok) {
        const out: FunctionIR[] = [];
        const changedIds: number[] = [];
        let v = 0,
          rw = 0;
        for (let idx = 0; idx < packed.selectedIds.length; idx++) {
          const fnId = packed.selectedIds[idx]!;
          const fn = decodeFunction(
            packed.bodies,
            packed.offsets[idx * 2]!,
            packed.offsets[idx * 2 + 1]!,
            packed.vocabulary,
          );
          const res = reuseUnionReads(fn, req.maxInstructions - req.spent - v)!;
          out[fnId] = res.fn;
          v += res.visited;
          rw += res.rewritten;
          if (res.rewritten > 0 && res.fn !== fn) changedIds.push(fnId);
        }
        req.version.module = { ...req.version.module, functions: out };
        return {
          visited: v,
          rewritten: rw,
          skipped: 0,
          replaced: rw > 0,
          changedIds: rw > 0 ? changedIds : undefined,
        };
      }
      const changedIds: number[] = [];
      for (let idx = 0; idx < packed.selectedIds.length; idx++)
        if ((entryRewritten[idx] ?? 0) > 0)
          changedIds.push(packed.selectedIds[idx]!);
      for (let r = 0; r < rangePlan.ranges.length; r++) {
        const range = rangePlan.ranges[r]!;
        let cursor = range.first;
        decodeCohortRangeEntries(
          replies[r]!,
          (fnId, status, _v, _rw, bStart, bEnd) => {
            const idx = cursor++;
            retained[fnId] =
              status === cohortStatusChanged
                ? decodeFunction(replies[r]!, bStart, bEnd, packed.vocabulary)
                : decodeFunction(
                    packed.bodies,
                    packed.offsets[idx * 2]!,
                    packed.offsets[idx * 2 + 1]!,
                    packed.vocabulary,
                  );
          },
        );
      }
      req.version.module = {
        ...req.version.module,
        functions: retained.map((f) => f!),
      };
      observedChangedIds = replay.rewritten > 0 ? changedIds : undefined;
      return {
        visited: replay.visited,
        rewritten: replay.rewritten,
        skipped: replay.skipped,
        replaced: replay.rewritten > 0,
        changedIds: observedChangedIds,
      };
    };
  };

  const parallel = optimizeModule(mod, unboundedWork, {
    functionCohort: makeExecutor(false),
  });
  assert.equal(unionCalls, 1);
  // Explicit kernel change flags exclude unchanged fn 1 despite decoding.
  assert.deepStrictEqual(observedChangedIds, [0, 2]);
  assert.deepStrictEqual(parallel.module, serial.module);
  assert.deepStrictEqual(parallel.passes, serial.passes);

  // Worker failure rolls back cleanly from intact packed input.
  const recovered = optimizeModule(mod, unboundedWork, {
    functionCohort: makeExecutor(true),
  });
  assert.equal(injectedFailure, true);
  assert.deepStrictEqual(recovered.module, serial.module);
  assert.deepStrictEqual(recovered.passes, serial.passes);
});

test("final-local-batch cohort wire codec, budget replay, observer gates, and exact 6-stage parity", () => {
  // Init codec round-trips seedIndices for cohortPassFinalLocalBatch.
  const initBytes = encodeCohortInitMessage({
    wireBase: 4096,
    headerBytes: 256,
    bodyBytes: 8192,
    passCode: cohortPassFinalLocalBatch,
    ranges: [
      { first: 0, end: 2 },
      { first: 2, end: 5 },
    ],
    seedIndices: [1, 4],
  });
  const decodedInit = decodeCohortInitMessage(initBytes);
  assert.equal(decodedInit.passCode, cohortPassFinalLocalBatch);
  assert.deepStrictEqual(decodedInit.seedIndices, [1, 4]);
  const batchLimit = cohortSerialOversizedBodyBytesForPass(
    cohortPassFinalLocalBatch,
    704 * MiB,
  );
  assert.equal(batchLimit, Math.floor((704 * MiB) / 512));

  // Batch budget replay validates stage order, inactive stage omission, and invalid inputs.
  const okReplay = replayCohortBatchBudget(
    unboundedWork,
    0,
    finalLocalBatchStageCount,
    [true, true, true, false, true, true],
    [
      [10, 20],
      [30, 40],
      [5, 5],
      [999, 999],
      [1, 2],
      [3, 4],
    ],
    [
      [0, 1],
      [2, 0],
      [0, 0],
      [9, 9],
      [0, 0],
      [1, 1],
    ],
  );
  assert.equal(okReplay.ok, true);
  assert.deepStrictEqual(okReplay.stageVisited, [30, 70, 10, 0, 3, 7]);
  assert.deepStrictEqual(okReplay.stageRewritten, [1, 2, 0, 0, 0, 2]);
  assert.equal(okReplay.totalVisited, 120);
  assert.equal(okReplay.totalRewritten, 5);
  assert.equal(
    replayCohortBatchBudget(
      1000,
      0,
      finalLocalBatchStageCount,
      [true, true, true, false, true, true],
      [[1], [1], [1], [0], [1], [1]],
      [[0], [0], [0], [0], [0], [0]],
    ).ok,
    false,
  );
  assert.equal(
    replayCohortBatchBudget(
      unboundedWork,
      0,
      finalLocalBatchStageCount,
      [true, true, true, false, true, true],
      [[-1], [0], [0], [0], [0], [0]],
      [[0], [0], [0], [0], [0], [0]],
    ).ok,
    false,
  );

  const s = { start: 0, end: 0 };
  // Function with a counted loop whose unknown bound triggers bound-counted-loops
  // (stage 1) -> selected second select-array-access (stage 3) -> layout-blocks (stage 5).
  function countedLoopFn(id: number): FunctionIR {
    return {
      id,
      name: "counted_" + String(id),
      exported: true,
      parameters: [0],
      slots: ["number", "number", "number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "constant", id: 0, value: 0, ...s },
            { kind: "store", slot: 1, value: 0, ...s },
            { kind: "store", slot: 2, value: 0, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 1,
          instructions: [
            { kind: "load", id: 1, slot: 1, ...s },
            { kind: "load", id: 2, slot: 0, ...s },
            {
              kind: "binary",
              id: 3,
              operator: "<",
              left: 1,
              right: 2,
              ...s,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 3,
            consequent: 2,
            alternate: 3,
            ...s,
          },
        },
        {
          id: 2,
          instructions: [
            { kind: "load", id: 4, slot: 2, ...s },
            { kind: "load", id: 5, slot: 1, ...s },
            {
              kind: "binary",
              id: 6,
              operator: "+",
              left: 4,
              right: 5,
              ...s,
            },
            { kind: "store", slot: 2, value: 6, ...s },
            { kind: "constant", id: 7, value: 1, ...s },
            {
              kind: "binary",
              id: 8,
              operator: "+",
              left: 5,
              right: 7,
              ...s,
            },
            { kind: "store", slot: 1, value: 8, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 3,
          instructions: [{ kind: "load", id: 9, slot: 2, ...s }],
          terminator: { kind: "return", value: 9, ...s },
        },
      ],
    };
  }
  // Function whose blocks are out of preferred layout order (triggers layout-blocks only).
  function layoutOnlyFn(id: number): FunctionIR {
    return {
      id,
      name: "layout_" + String(id),
      exported: true,
      parameters: [0],
      slots: ["number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "load", id: 0, slot: 0, ...s },
            { kind: "constant", id: 1, value: 0, ...s },
            {
              kind: "binary",
              id: 2,
              operator: ">",
              left: 0,
              right: 1,
              ...s,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 2,
            consequent: 2,
            alternate: 1,
            ...s,
          },
        },
        {
          id: 1,
          instructions: [],
          terminator: { kind: "trap", ...s },
        },
        {
          id: 2,
          instructions: [{ kind: "load", id: 3, slot: 0, ...s }],
          terminator: { kind: "return", value: 3, ...s },
        },
      ],
    };
  }

  function makeBatchExecutor(
    failRange: boolean,
    onCall: () => void,
  ): FunctionCohortExecutor {
    let failedOnce = false;
    return (req) => {
      if (req.pass !== "final-local-batch") return undefined;
      onCall();
      const retained: (FunctionIR | undefined)[] =
        req.version.module.functions.slice();
      req.version.module = { ...req.version.module, functions: [] };
      const packed = packFunctionCohort(retained, req.selected, true);
      const opened = openFunctionCohort(packed.header, packed.bodies);
      const plan = planCohortRanges(packed.weights, packed.offsets, 2);
      const replies = plan.ranges.map((range, rangeIdx) =>
        encodeCohortBatchRangeReply(
          range,
          opened,
          finalLocalBatchStageCount,
          (fn, selIdx) => {
            if (failRange && !failedOnce && rangeIdx === 0) {
              failedOnce = true;
              return undefined;
            }
            const fnId = opened.selectedIds[selIdx]!;
            return runFinalLocalBatch(
              fn,
              req.seedFlags !== undefined && req.seedFlags[fnId] === 1,
              unboundedWork,
            );
          },
        ),
      );
      const entryStageVisited: number[][] = Array.from(
        { length: finalLocalBatchStageCount },
        () => new Array<number>(packed.selectedIds.length).fill(0),
      );
      const entryStageRewritten: number[][] = Array.from(
        { length: finalLocalBatchStageCount },
        () => new Array<number>(packed.selectedIds.length).fill(0),
      );
      let valid = true;
      let anyReselected = false;
      let anyChanged = false;
      for (let r = 0; r < plan.ranges.length && valid; r++) {
        const range = plan.ranges[r]!;
        let cursor = range.first;
        decodeCohortBatchRangeEntries(
          replies[r]!,
          finalLocalBatchStageCount,
          (fnId, status, flags, sv, sr) => {
            if (
              cursor >= range.end ||
              fnId !== packed.selectedIds[cursor] ||
              status === cohortStatusFailed
            ) {
              valid = false;
              return;
            }
            if ((flags & finalLocalBatchReselectedFlag) !== 0)
              anyReselected = true;
            if (status === cohortStatusChanged) anyChanged = true;
            for (let stage = 0; stage < finalLocalBatchStageCount; stage++) {
              entryStageVisited[stage]![cursor] = sv[stage]!;
              entryStageRewritten[stage]![cursor] = sr[stage]!;
            }
            cursor++;
          },
        );
        if (cursor !== range.end) valid = false;
      }
      const activeStages = [true, true, true, anyReselected, true, true];
      const replay = valid
        ? replayCohortBatchBudget(
            req.maxInstructions,
            req.spent,
            finalLocalBatchStageCount,
            activeStages,
            entryStageVisited,
            entryStageRewritten,
          )
        : {
            ok: false,
            stageVisited: [],
            stageRewritten: [],
            totalVisited: 0,
            totalRewritten: 0,
          };
      if (!replay.ok) {
        // Restore intact input module and return undefined so serial 6-pass group runs.
        const restored: FunctionIR[] = [];
        for (let idx = 0; idx < packed.selectedIds.length; idx++) {
          const fnId = packed.selectedIds[idx]!;
          restored[fnId] = decodeFunction(
            packed.bodies,
            packed.offsets[idx * 2]!,
            packed.offsets[idx * 2 + 1]!,
            packed.vocabulary,
          );
        }
        req.version.module = { ...req.version.module, functions: restored };
        return undefined;
      }
      for (let r = 0; r < plan.ranges.length; r++) {
        const range = plan.ranges[r]!;
        let cursor = range.first;
        decodeCohortBatchRangeEntries(
          replies[r]!,
          finalLocalBatchStageCount,
          (fnId, status, _flags, _sv, _sr, bStart, bEnd) => {
            const idx = cursor++;
            retained[fnId] =
              status === cohortStatusChanged
                ? decodeFunction(replies[r]!, bStart, bEnd, packed.vocabulary)
                : decodeFunction(
                    packed.bodies,
                    packed.offsets[idx * 2]!,
                    packed.offsets[idx * 2 + 1]!,
                    packed.vocabulary,
                  );
          },
        );
      }
      req.version.module = {
        ...req.version.module,
        functions: retained.map((f) => f!),
      };
      const stages: FunctionCohortStageResult[] = [];
      for (let stage = 0; stage < finalLocalBatchStageCount; stage++) {
        if (!activeStages[stage]) continue;
        stages.push({
          pass: finalLocalBatchStages[stage]!,
          visited: replay.stageVisited[stage]!,
          rewritten: replay.stageRewritten[stage]!,
          replaced: replay.stageRewritten[stage]! > 0,
        });
      }
      return {
        visited: replay.totalVisited,
        rewritten: replay.totalRewritten,
        skipped: 0,
        replaced: anyChanged,
        stages,
      };
    };
  }

  // Case A: module with bound-counted-loops triggers second select-array-access (6 stages).
  const modWithBounds: ModuleIR = {
    functions: [countedLoopFn(0), layoutOnlyFn(1)],
    records: [],
  };
  const serialBounds = optimizeModule(modWithBounds, unboundedWork);
  let batchCalls = 0;
  const parallelBounds = optimizeModule(modWithBounds, unboundedWork, {
    functionCohort: makeBatchExecutor(false, () => {
      batchCalls++;
    }),
  });
  assert.equal(batchCalls, 1);
  assert.deepStrictEqual(parallelBounds.module, serialBounds.module);
  assert.deepStrictEqual(parallelBounds.passes, serialBounds.passes);
  // Confirm second select-array-access appeared.
  assert.equal(
    parallelBounds.passes.filter((p) => p.pass === "select-array-access")
      .length,
    2,
  );

  // Case B: failure in batch worker restores intact module and replays all 6 stages serially.
  let failCalls = 0;
  const recoveredBounds = optimizeModule(modWithBounds, unboundedWork, {
    functionCohort: makeBatchExecutor(true, () => {
      failCalls++;
    }),
  });
  assert.equal(failCalls, 1);
  assert.deepStrictEqual(recoveredBounds.module, serialBounds.module);
  assert.deepStrictEqual(recoveredBounds.passes, serialBounds.passes);

  // Case C: module with no bound changes omits the second select-array-access (5 stages).
  const modNoBounds: ModuleIR = {
    functions: [layoutOnlyFn(0), layoutOnlyFn(1)],
    records: [],
  };
  const serialNoBounds = optimizeModule(modNoBounds, unboundedWork);
  let noBoundsCalls = 0;
  const parallelNoBounds = optimizeModule(modNoBounds, unboundedWork, {
    functionCohort: makeBatchExecutor(false, () => {
      noBoundsCalls++;
    }),
  });
  assert.equal(noBoundsCalls, 1);
  assert.deepStrictEqual(parallelNoBounds.module, serialNoBounds.module);
  assert.deepStrictEqual(parallelNoBounds.passes, serialNoBounds.passes);
  assert.equal(
    parallelNoBounds.passes.filter((p) => p.pass === "select-array-access")
      .length,
    1,
  );

  // Case D: statisticsOnly observer uses the batch; full observer, remarks, finite budget,
  // and passLimit stay on the serial path.
  let statsObserverCalls = 0;
  const observedPasses: string[] = [];
  const statsParallel = optimizeModule(modWithBounds, unboundedWork, {
    observer: {
      statisticsOnly: true,
      pass: (e) => observedPasses.push(e.statistics.pass),
    },
    functionCohort: makeBatchExecutor(false, () => {
      statsObserverCalls++;
    }),
  });
  assert.equal(statsObserverCalls, 1);
  assert.deepStrictEqual(
    observedPasses,
    serialBounds.passes.map((p) => p.pass),
  );
  assert.deepStrictEqual(statsParallel.module, serialBounds.module);

  let fullObserverCalls = 0;
  optimizeModule(modWithBounds, unboundedWork, {
    observer: { pass: () => {} },
    functionCohort: makeBatchExecutor(false, () => {
      fullObserverCalls++;
    }),
  });
  assert.equal(fullObserverCalls, 0);

  let remarkCalls = 0;
  optimizeModule(modWithBounds, unboundedWork, {
    observer: { statisticsOnly: true, remark: () => {} },
    functionCohort: makeBatchExecutor(false, () => {
      remarkCalls++;
    }),
  });
  assert.equal(remarkCalls, 0);

  let finiteBudgetCalls = 0;
  optimizeModule(modWithBounds, 1_000_000, {
    functionCohort: makeBatchExecutor(false, () => {
      finiteBudgetCalls++;
    }),
  });
  assert.equal(finiteBudgetCalls, 0);

  let passLimitCalls = 0;
  optimizeModule(modWithBounds, unboundedWork, {
    passLimit: 200,
    functionCohort: makeBatchExecutor(false, () => {
      passLimitCalls++;
    }),
  });
  assert.equal(passLimitCalls, 0);
});

test("array-selection-local-batch cohort policy, mixed rewrite/fact-only adoption, all-facts-only discard, recovery, and observer gates", () => {
  // Init codec round-trips cohortPassArraySelectionLocalBatch without seedIndices.
  const initBytes = encodeCohortInitMessage({
    wireBase: 8192,
    headerBytes: 128,
    bodyBytes: 4096,
    passCode: cohortPassArraySelectionLocalBatch,
    ranges: [
      { first: 0, end: 1 },
      { first: 1, end: 3 },
    ],
  });
  const decodedInit = decodeCohortInitMessage(initBytes);
  assert.equal(decodedInit.passCode, cohortPassArraySelectionLocalBatch);
  assert.equal(decodedInit.seedIndices, undefined);
  assert.equal(
    cohortSerialOversizedBodyBytesForPass(
      cohortPassArraySelectionLocalBatch,
      704 * MiB,
    ),
    Math.floor((704 * MiB) / 512),
  );

  const s = { start: 0, end: 0 };
  // Function with an in-bounds Float64Array read/write in a loop (triggers select-array-access rewrite).
  function arrayRewriteFn(id: number): FunctionIR {
    return {
      id,
      name: "arr_rw_" + String(id),
      exported: true,
      parameters: [0],
      slots: ["Float64Array", "number", "number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "constant", id: 0, value: 0, ...s },
            { kind: "store", slot: 1, value: 0, ...s },
            { kind: "store", slot: 2, value: 0, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 1,
          instructions: [
            { kind: "load", id: 1, slot: 1, ...s },
            { kind: "load", id: 2, slot: 0, ...s },
            { kind: "array-length", id: 3, array: 2, ...s },
            {
              kind: "binary",
              id: 4,
              operator: "<",
              left: 1,
              right: 3,
              ...s,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 4,
            consequent: 2,
            alternate: 3,
            ...s,
          },
        },
        {
          id: 2,
          instructions: [
            { kind: "load", id: 5, slot: 0, ...s },
            { kind: "load", id: 6, slot: 1, ...s },
            { kind: "array-read", id: 7, array: 5, index: 6, ...s },
            { kind: "constant", id: 8, value: 0, ...s },
            {
              kind: "optional-value-or",
              id: 9,
              value: 7,
              fallback: 8,
              ...s,
            },
            { kind: "load", id: 10, slot: 2, ...s },
            {
              kind: "binary",
              id: 11,
              operator: "+",
              left: 10,
              right: 9,
              ...s,
            },
            { kind: "store", slot: 2, value: 11, ...s },
            { kind: "constant", id: 12, value: 1, ...s },
            {
              kind: "binary",
              id: 13,
              operator: "+",
              left: 6,
              right: 12,
              ...s,
            },
            { kind: "store", slot: 1, value: 13, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 3,
          instructions: [{ kind: "load", id: 14, slot: 2, ...s }],
          terminator: { kind: "return", value: 14, ...s },
        },
      ],
    };
  }

  // Function with a bounded integer counter loop and NO typed-array accesses:
  // select-array-access computes integerSlots metadata with rewritten === 0.
  function factOnlyFn(id: number): FunctionIR {
    return {
      id,
      name: "fact_only_" + String(id),
      exported: true,
      parameters: [0],
      slots: ["number", "number", "number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "constant", id: 0, value: 0, ...s },
            { kind: "store", slot: 1, value: 0, ...s },
            { kind: "constant", id: 1, value: 10, ...s },
            { kind: "store", slot: 2, value: 1, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 1,
          instructions: [
            { kind: "load", id: 2, slot: 1, ...s },
            { kind: "load", id: 3, slot: 0, ...s },
            {
              kind: "binary",
              id: 4,
              operator: "<",
              left: 2,
              right: 3,
              ...s,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 4,
            consequent: 2,
            alternate: 3,
            ...s,
          },
        },
        {
          id: 2,
          instructions: [
            { kind: "load", id: 5, slot: 2, ...s },
            { kind: "load", id: 6, slot: 0, ...s },
            {
              kind: "binary",
              id: 7,
              operator: "+",
              left: 5,
              right: 6,
              ...s,
            },
            { kind: "store", slot: 2, value: 7, ...s },
            { kind: "load", id: 8, slot: 1, ...s },
            { kind: "constant", id: 9, value: 1, ...s },
            {
              kind: "binary",
              id: 10,
              operator: "+",
              left: 8,
              right: 9,
              ...s,
            },
            { kind: "constant", id: 11, value: 15, ...s },
            {
              kind: "binary",
              id: 12,
              operator: "&",
              left: 10,
              right: 11,
              ...s,
            },
            { kind: "store", slot: 1, value: 12, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 3,
          instructions: [{ kind: "load", id: 13, slot: 2, ...s }],
          terminator: { kind: "return", value: 13, ...s },
        },
      ],
    };
  }

  // Pure passthrough function with no tracked number slots: select-array-access
  // preserves fn identity (rewritten === 0, no facts changed).
  function identityFn(id: number): FunctionIR {
    return {
      id,
      name: "ident_" + String(id),
      exported: true,
      parameters: [0],
      slots: ["number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [{ kind: "load", id: 0, slot: 0, ...s }],
          terminator: { kind: "return", value: 0, ...s },
        },
      ],
    };
  }

  // Verify kernel directly on factOnlyFn: zero array rewrites, FactOnlyFlag set,
  // and integerSlots populated on the speculative result.
  const directFactOnly = runArraySelectionLocalBatch(
    factOnlyFn(0),
    unboundedWork,
  );
  assert.ok(directFactOnly !== undefined);
  assert.equal(directFactOnly.stageRewritten[1], 0);
  assert.equal(
    (directFactOnly.flags & arraySelectionLocalBatchFactOnlyFlag) !== 0,
    true,
  );
  assert.equal(
    (directFactOnly.flags & arraySelectionLocalBatchStage1Flag) !== 0,
    true,
  );
  assert.ok(
    directFactOnly.fn.integerSlots !== undefined &&
      directFactOnly.fn.integerSlots.length > 0,
  );

  // Verify kernel directly on identityFn: no change, no flags.
  const directIdent = runArraySelectionLocalBatch(identityFn(0), unboundedWork);
  assert.ok(directIdent !== undefined);
  assert.equal(directIdent.changed, false);
  assert.equal(directIdent.flags, 0);
  assert.equal(directIdent.stageRewritten[1], 0);

  function makeEarlyBatchExecutor(
    failRange: boolean,
    events: { calls: number; committed: number; discarded: number },
  ): FunctionCohortExecutor {
    let failedOnce = false;
    return (req) => {
      if (req.pass !== "array-selection-local-batch") return undefined;
      events.calls++;
      const retained: (FunctionIR | undefined)[] =
        req.version.module.functions.slice();
      req.version.module = { ...req.version.module, functions: [] };
      const packed = packFunctionCohort(retained, req.selected, true);
      const opened = openFunctionCohort(packed.header, packed.bodies);
      const plan = planCohortRanges(packed.weights, packed.offsets, 2);
      const replies = plan.ranges.map((range, rangeIdx) =>
        encodeCohortBatchRangeReply(
          range,
          opened,
          arraySelectionLocalBatchStageCount,
          (fn) => {
            if (failRange && !failedOnce && rangeIdx === 0) {
              failedOnce = true;
              return undefined;
            }
            return runArraySelectionLocalBatch(fn, unboundedWork);
          },
        ),
      );
      const entryFlags = new Uint8Array(packed.selectedIds.length);
      const entryStageVisited: number[][] = Array.from(
        { length: arraySelectionLocalBatchStageCount },
        () => new Array<number>(packed.selectedIds.length).fill(0),
      );
      const entryStageRewritten: number[][] = Array.from(
        { length: arraySelectionLocalBatchStageCount },
        () => new Array<number>(packed.selectedIds.length).fill(0),
      );
      let valid = true;
      let anyArrayFactOnly = false;
      let anyChanged = false;
      for (let r = 0; r < plan.ranges.length && valid; r++) {
        const range = plan.ranges[r]!;
        let cursor = range.first;
        decodeCohortBatchRangeEntries(
          replies[r]!,
          arraySelectionLocalBatchStageCount,
          (fnId, status, flags, sv, sr) => {
            if (
              cursor >= range.end ||
              fnId !== packed.selectedIds[cursor] ||
              status === cohortStatusFailed
            ) {
              valid = false;
              return;
            }
            entryFlags[cursor] = flags;
            if ((flags & arraySelectionLocalBatchFactOnlyFlag) !== 0)
              anyArrayFactOnly = true;
            if (status === cohortStatusChanged) anyChanged = true;
            for (
              let stage = 0;
              stage < arraySelectionLocalBatchStageCount;
              stage++
            ) {
              entryStageVisited[stage]![cursor] = sv[stage]!;
              entryStageRewritten[stage]![cursor] = sr[stage]!;
            }
            cursor++;
          },
        );
        if (cursor !== range.end) valid = false;
      }
      const activeStages = [true, true, true, true, true];
      const replay = valid
        ? replayCohortBatchBudget(
            req.maxInstructions,
            req.spent,
            arraySelectionLocalBatchStageCount,
            activeStages,
            entryStageVisited,
            entryStageRewritten,
          )
        : {
            ok: false,
            stageVisited: [],
            stageRewritten: [],
            totalVisited: 0,
            totalRewritten: 0,
          };
      const discard =
        replay.ok && (replay.stageRewritten[1] ?? 0) === 0 && anyArrayFactOnly;
      if (!replay.ok || discard) {
        if (discard) events.discarded++;
        const restored: FunctionIR[] = [];
        for (let idx = 0; idx < packed.selectedIds.length; idx++) {
          const fnId = packed.selectedIds[idx]!;
          restored[fnId] = decodeFunction(
            packed.bodies,
            packed.offsets[idx * 2]!,
            packed.offsets[idx * 2 + 1]!,
            packed.vocabulary,
          );
        }
        req.version.module = { ...req.version.module, functions: restored };
        return undefined;
      }
      for (let r = 0; r < plan.ranges.length; r++) {
        const range = plan.ranges[r]!;
        let cursor = range.first;
        decodeCohortBatchRangeEntries(
          replies[r]!,
          arraySelectionLocalBatchStageCount,
          (fnId, status, _flags, _sv, _sr, bStart, bEnd) => {
            const idx = cursor++;
            retained[fnId] =
              status === cohortStatusChanged
                ? decodeFunction(replies[r]!, bStart, bEnd, packed.vocabulary)
                : decodeFunction(
                    packed.bodies,
                    packed.offsets[idx * 2]!,
                    packed.offsets[idx * 2 + 1]!,
                    packed.vocabulary,
                  );
          },
        );
      }
      req.version.module = {
        ...req.version.module,
        functions: retained.map((f) => f!),
      };
      let adoptedMask = 0;
      if ((replay.stageRewritten[0] ?? 0) > 0)
        adoptedMask |= arraySelectionLocalBatchStage0Flag;
      if ((replay.stageRewritten[1] ?? 0) > 0)
        adoptedMask |= arraySelectionLocalBatchStage1Flag;
      if ((replay.stageRewritten[2] ?? 0) > 0)
        adoptedMask |= arraySelectionLocalBatchStage2Flag;
      if ((replay.stageRewritten[3] ?? 0) > 0)
        adoptedMask |= arraySelectionLocalBatchStage3Flag;
      if ((replay.stageRewritten[4] ?? 0) > 0)
        adoptedMask |= arraySelectionLocalBatchStage4Flag;
      const changedIds: number[] = [];
      if (adoptedMask !== 0) {
        for (let idx = 0; idx < packed.selectedIds.length; idx++) {
          if (((entryFlags[idx] ?? 0) & adoptedMask) !== 0)
            changedIds.push(packed.selectedIds[idx]!);
        }
      }
      const stages: FunctionCohortStageResult[] = [];
      for (let stage = 0; stage < arraySelectionLocalBatchStageCount; stage++) {
        stages.push({
          pass: arraySelectionLocalBatchStages[stage]!,
          visited: replay.stageVisited[stage]!,
          rewritten: replay.stageRewritten[stage]!,
          replaced: replay.stageRewritten[stage]! > 0,
        });
      }
      events.committed++;
      return {
        visited: replay.totalVisited,
        rewritten: replay.totalRewritten,
        skipped: 0,
        replaced: anyChanged,
        changedIds: changedIds.length > 0 ? changedIds : undefined,
        stages,
      };
    };
  }

  // Case A: Mixed rewrite + fact-only module commits directly; both the rewrite
  // AND the fact-only integerSlots are adopted, without reporting fact-only as rewrites.
  const mixedMod: ModuleIR = {
    functions: [arrayRewriteFn(0), factOnlyFn(1), identityFn(2)],
    records: [],
  };
  const serialMixed = optimizeModule(mixedMod, unboundedWork);
  const mixedEvents = { calls: 0, committed: 0, discarded: 0 };
  const parallelMixed = optimizeModule(mixedMod, unboundedWork, {
    functionCohort: makeEarlyBatchExecutor(false, mixedEvents),
  });
  assert.equal(mixedEvents.calls, 1);
  assert.equal(mixedEvents.committed, 1);
  assert.equal(mixedEvents.discarded, 0);
  assert.deepStrictEqual(parallelMixed.module, serialMixed.module);
  assert.deepStrictEqual(parallelMixed.passes, serialMixed.passes);
  assert.ok(
    parallelMixed.module.functions[1]?.integerSlots !== undefined &&
      parallelMixed.module.functions[1]!.integerSlots!.length > 0,
  );

  // Case B: All-facts-only module (zero array rewrites, fact-only metadata change):
  // speculative batch is discarded and untouched input replays serially with exact parity.
  const factOnlyMod: ModuleIR = {
    functions: [factOnlyFn(0), identityFn(1)],
    records: [],
  };
  const serialFactOnly = optimizeModule(factOnlyMod, unboundedWork);
  const factOnlyEvents = { calls: 0, committed: 0, discarded: 0 };
  const parallelFactOnly = optimizeModule(factOnlyMod, unboundedWork, {
    functionCohort: makeEarlyBatchExecutor(false, factOnlyEvents),
  });
  assert.equal(factOnlyEvents.calls, 1);
  assert.equal(factOnlyEvents.committed, 0);
  assert.equal(factOnlyEvents.discarded, 1);
  assert.deepStrictEqual(parallelFactOnly.module, serialFactOnly.module);
  assert.deepStrictEqual(parallelFactOnly.passes, serialFactOnly.passes);

  // Case C: No-global-rewrite module with body identity preserved commits safely
  // without discarding.
  const identMod: ModuleIR = {
    functions: [identityFn(0), identityFn(1)],
    records: [],
  };
  const serialIdent = optimizeModule(identMod, unboundedWork);
  const identEvents = { calls: 0, committed: 0, discarded: 0 };
  const parallelIdent = optimizeModule(identMod, unboundedWork, {
    functionCohort: makeEarlyBatchExecutor(false, identEvents),
  });
  assert.equal(identEvents.calls, 1);
  assert.equal(identEvents.committed, 1);
  assert.equal(identEvents.discarded, 0);
  assert.deepStrictEqual(parallelIdent.module, serialIdent.module);
  assert.deepStrictEqual(parallelIdent.passes, serialIdent.passes);

  // Case D: Worker failure restores intact input and falls back cleanly to serial.
  const failEvents = { calls: 0, committed: 0, discarded: 0 };
  const recoveredMixed = optimizeModule(mixedMod, unboundedWork, {
    functionCohort: makeEarlyBatchExecutor(true, failEvents),
  });
  assert.equal(failEvents.calls, 1);
  assert.equal(failEvents.committed, 0);
  assert.deepStrictEqual(recoveredMixed.module, serialMixed.module);
  assert.deepStrictEqual(recoveredMixed.passes, serialMixed.passes);

  // Case E: statisticsOnly observer uses the batch; full observer, remarks,
  // finite budget, and passLimit stay on the serial path.
  const statsEvents = { calls: 0, committed: 0, discarded: 0 };
  const observedPasses: string[] = [];
  const statsParallel = optimizeModule(mixedMod, unboundedWork, {
    observer: {
      statisticsOnly: true,
      pass: (e) => observedPasses.push(e.statistics.pass),
    },
    functionCohort: makeEarlyBatchExecutor(false, statsEvents),
  });
  assert.equal(statsEvents.calls, 1);
  assert.equal(statsEvents.committed, 1);
  assert.deepStrictEqual(
    observedPasses,
    serialMixed.passes.map((p) => p.pass),
  );
  assert.deepStrictEqual(statsParallel.module, serialMixed.module);

  const fullObsEvents = { calls: 0, committed: 0, discarded: 0 };
  optimizeModule(mixedMod, unboundedWork, {
    observer: { pass: () => {} },
    functionCohort: makeEarlyBatchExecutor(false, fullObsEvents),
  });
  assert.equal(fullObsEvents.calls, 0);

  const remarkEvents = { calls: 0, committed: 0, discarded: 0 };
  optimizeModule(mixedMod, unboundedWork, {
    observer: { statisticsOnly: true, remark: () => {} },
    functionCohort: makeEarlyBatchExecutor(false, remarkEvents),
  });
  assert.equal(remarkEvents.calls, 0);

  const finiteEvents = { calls: 0, committed: 0, discarded: 0 };
  optimizeModule(mixedMod, 1_000_000, {
    functionCohort: makeEarlyBatchExecutor(false, finiteEvents),
  });
  assert.equal(finiteEvents.calls, 0);

  const limitEvents = { calls: 0, committed: 0, discarded: 0 };
  optimizeModule(mixedMod, unboundedWork, {
    passLimit: 200,
    functionCohort: makeEarlyBatchExecutor(false, limitEvents),
  });
  assert.equal(limitEvents.calls, 0);
});

test("selected-local-cleanup store-backed effects, wire codec, import exclusion, fallback recovery, and exact IR parity", () => {
  // Init codec round-trips effectsBytes for cohortPassSelectedLocalCleanup.
  const initBytes = encodeCohortInitMessage({
    wireBase: 16384,
    headerBytes: 256,
    bodyBytes: 4096,
    passCode: cohortPassSelectedLocalCleanup,
    ranges: [
      { first: 0, end: 2 },
      { first: 2, end: 4 },
    ],
    effectsBytes: 128,
  });
  const decodedInit = decodeCohortInitMessage(initBytes);
  assert.equal(decodedInit.passCode, cohortPassSelectedLocalCleanup);
  assert.equal(decodedInit.effectsBytes, 128);
  assert.equal(
    cohortSerialOversizedBodyBytesForPass(
      cohortPassSelectedLocalCleanup,
      704 * MiB,
    ),
    Math.floor((704 * MiB) / 512),
  );

  // Effect table bytes round-trip exact Uint32Array values.
  const sampleEffects = new Uint32Array([0, 1, 255, 0x12345678, 0xffffffff]);
  const wireBuf = new Uint8Array(sampleEffects.length * 4 + 8);
  writeEffectTableBytes(wireBuf, 4, sampleEffects);
  const decodedEffects = readEffectTableBytes(
    wireBuf.subarray(4, 4 + sampleEffects.length * 4),
  );
  assert.deepStrictEqual(decodedEffects, sampleEffects);

  const s = { start: 0, end: 0 };
  // fn 0: import function (must be excluded from cleanup even if selected).
  const importedFn: FunctionIR = {
    id: 0,
    name: "imported_stub",
    exported: false,
    import: true,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [],
  };
  // fn 1: unselected pure callee (summarizeEffects must read it via FunctionBodySource).
  const pureCallee: FunctionIR = {
    id: 1,
    name: "pure_callee",
    exported: true,
    parameters: [0],
    slots: ["number"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 7, ...s },
          { kind: "binary", id: 2, operator: "+", left: 0, right: 1, ...s },
        ],
        terminator: { kind: "return", value: 2, ...s },
      },
    ],
  };
  // fn 2: unselected effectful callee (writes typed-array element).
  const effectfulCallee: FunctionIR = {
    id: 2,
    name: "effectful_callee",
    exported: true,
    parameters: [0],
    slots: ["Float64Array"],
    returnType: "number",
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { kind: "load", id: 0, slot: 0, ...s },
          { kind: "constant", id: 1, value: 0, ...s },
          { kind: "constant", id: 2, value: 42, ...s },
          {
            kind: "array-write",
            array: 0,
            index: 1,
            value: 2,
            ...s,
          },
        ],
        terminator: { kind: "return", value: 2, ...s },
      },
    ],
  };
  // fn 3 & fn 4: functions with in-bounds array reads (triggering sweepChanges)
  // plus redundant stores/loads/dead scalars cleaned by selected-local-cleanup.
  function sweepTargetFn(id: number, calleeId: number): FunctionIR {
    return {
      id,
      name: "sweep_target_" + String(id),
      exported: true,
      parameters: [0],
      slots: ["Float64Array", "number", "number", "number"],
      returnType: "number",
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { kind: "constant", id: 0, value: 0, ...s },
            { kind: "store", slot: 1, value: 0, ...s },
            { kind: "store", slot: 2, value: 0, ...s },
            { kind: "store", slot: 3, value: 0, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 1,
          instructions: [
            { kind: "load", id: 1, slot: 1, ...s },
            { kind: "load", id: 2, slot: 0, ...s },
            { kind: "array-length", id: 3, array: 2, ...s },
            {
              kind: "binary",
              id: 4,
              operator: "<",
              left: 1,
              right: 3,
              ...s,
            },
          ],
          terminator: {
            kind: "branch",
            condition: 4,
            consequent: 2,
            alternate: 3,
            ...s,
          },
        },
        {
          id: 2,
          instructions: [
            { kind: "load", id: 5, slot: 0, ...s },
            { kind: "load", id: 6, slot: 1, ...s },
            { kind: "array-read", id: 7, array: 5, index: 6, ...s },
            { kind: "constant", id: 8, value: 0, ...s },
            {
              kind: "optional-value-or",
              id: 9,
              value: 7,
              fallback: 8,
              ...s,
            },
            {
              kind: "call",
              id: 10,
              target: calleeId,
              arguments: [calleeId === 1 ? 9 : 5],
              ...s,
            },
            { kind: "load", id: 11, slot: 2, ...s },
            {
              kind: "binary",
              id: 12,
              operator: "+",
              left: 11,
              right: 10,
              ...s,
            },
            { kind: "store", slot: 2, value: 12, ...s },
            { kind: "constant", id: 13, value: 1, ...s },
            {
              kind: "binary",
              id: 14,
              operator: "+",
              left: 6,
              right: 13,
              ...s,
            },
            { kind: "store", slot: 1, value: 14, ...s },
          ],
          terminator: { kind: "jump", target: 1, ...s },
        },
        {
          id: 3,
          instructions: [{ kind: "load", id: 15, slot: 2, ...s }],
          terminator: { kind: "return", value: 15, ...s },
        },
      ],
    };
  }

  const mod: ModuleIR = {
    functions: [
      importedFn,
      pureCallee,
      effectfulCallee,
      sweepTargetFn(3, 1),
      sweepTargetFn(4, 2),
    ],
    records: [],
  };

  // Verify packCohortGeneration + createCohortGenerationBodySource matches
  // direct summarizeEffects while detaching all decoded bodies.
  const directEffects = summarizeEffects(mod, unboundedWork);
  assert.ok(directEffects !== undefined);
  const retainedCheck: (FunctionIR | undefined)[] = mod.functions.slice();
  const headersCheck = mod.functions.map((f) => functionHeader(f));
  const maskCheck = new Uint8Array([0, 0, 0, 1, 1]);
  const genCheck = packCohortGeneration(retainedCheck, maskCheck, true);
  assert.equal(
    retainedCheck.every((f) => f === undefined),
    true,
  );
  const bodySourceCheck = createCohortGenerationBodySource(
    mod.functions.length,
    genCheck,
  );
  const packedEffects = summarizeEffects(
    { ...mod, functions: headersCheck },
    unboundedWork,
    bodySourceCheck,
  );
  assert.deepStrictEqual(packedEffects, directEffects);

  // Verify runFunctionLocalCleanup exhausts cleanly (returning undefined) on tiny budget.
  assert.equal(
    runFunctionLocalCleanup(sweepTargetFn(3, 1), 1, directEffects),
    undefined,
  );
  // Verify import function is a zero-work no-op in runFunctionLocalCleanup.
  const importRes = runFunctionLocalCleanup(
    importedFn,
    unboundedWork,
    directEffects,
  );
  assert.ok(importRes !== undefined);
  assert.equal(importRes.fn, importedFn);
  assert.equal(importRes.visited, 0);
  assert.equal(importRes.rewritten, 0);

  function makeCleanupExecutor(
    failRange: boolean,
    events: { calls: number; committed: number; selectedIds: number[] },
  ): FunctionCohortExecutor {
    let failedOnce = false;
    return (req) => {
      if (req.pass !== "selected-local-cleanup") return undefined;
      events.calls++;
      const fns = req.version.module.functions;
      const effectiveSelected = new Uint8Array(fns.length);
      for (let id = 0; id < fns.length; id++) {
        const fn = fns[id]!;
        if (
          (req.selected === undefined || req.selected[id] === 1) &&
          fn.import !== true
        )
          effectiveSelected[id] = 1;
      }
      const retained: (FunctionIR | undefined)[] = fns.slice();
      const headers = fns.map((f) => functionHeader(f));
      req.version.module = { ...req.version.module, functions: [] };
      const gen = packCohortGeneration(retained, effectiveSelected, true);
      events.selectedIds = Array.from(gen.cohort.selectedIds);
      const source = createCohortGenerationBodySource(fns.length, gen);
      const effects = summarizeEffects(
        { ...req.version.module, functions: headers },
        req.maxInstructions - req.spent,
        source,
      );
      const effectsWire =
        effects !== undefined ? new Uint8Array(effects.length * 4) : undefined;
      if (effects !== undefined && effectsWire !== undefined)
        writeEffectTableBytes(effectsWire, 0, effects);
      const workerEffects =
        effectsWire !== undefined
          ? readEffectTableBytes(effectsWire)
          : undefined;

      const opened = openFunctionCohort(gen.cohort.header, gen.cohort.bodies);
      const plan = planCohortRanges(gen.cohort.weights, gen.cohort.offsets, 2);
      const replies = plan.ranges.map((range, rangeIdx) =>
        encodeCohortRangeReply(range, opened, (fn) => {
          if (failRange && !failedOnce && rangeIdx === 0) {
            failedOnce = true;
            return undefined;
          }
          return runFunctionLocalCleanup(fn, unboundedWork, workerEffects);
        }),
      );
      const entryVisited = new Array<number>(
        gen.cohort.selectedIds.length,
      ).fill(-1);
      const entryRewritten = new Array<number>(
        gen.cohort.selectedIds.length,
      ).fill(0);
      let valid = true;
      for (let r = 0; r < plan.ranges.length && valid; r++) {
        const range = plan.ranges[r]!;
        let cursor = range.first;
        decodeCohortRangeEntries(replies[r]!, (fnId, status, v, w) => {
          if (
            cursor >= range.end ||
            fnId !== gen.cohort.selectedIds[cursor] ||
            status === cohortStatusFailed
          ) {
            valid = false;
            return;
          }
          entryVisited[cursor] = v;
          entryRewritten[cursor] = w;
          cursor++;
        });
        if (cursor !== range.end) valid = false;
      }
      const replay = valid
        ? replayCohortSSABudget(
            req.maxInstructions,
            req.spent,
            entryVisited,
            entryRewritten,
          )
        : { ok: false, visited: 0, rewritten: 0, skipped: 0 };
      if (!replay.ok) {
        for (let idx = 0; idx < gen.cohort.selectedIds.length; idx++) {
          const id = gen.cohort.selectedIds[idx]!;
          retained[id] = decodeFunction(
            gen.cohort.bodies,
            gen.cohort.offsets[idx * 2]!,
            gen.cohort.offsets[idx * 2 + 1]!,
            gen.cohort.vocabulary,
          );
        }
        for (let idx = 0; idx < gen.unselectedIds.length; idx++) {
          const id = gen.unselectedIds[idx]!;
          retained[id] = decodeFunction(
            gen.unselectedBodies,
            gen.unselectedOffsets[idx * 2]!,
            gen.unselectedOffsets[idx * 2 + 1]!,
            gen.cohort.vocabulary,
          );
        }
        req.version.module = {
          ...req.version.module,
          functions: retained.map((f) => f!),
        };
        return undefined;
      }
      for (let r = 0; r < plan.ranges.length; r++) {
        const range = plan.ranges[r]!;
        let cursor = range.first;
        decodeCohortRangeEntries(
          replies[r]!,
          (fnId, status, _v, _w, bStart, bEnd) => {
            const idx = cursor++;
            retained[fnId] =
              status === cohortStatusChanged
                ? decodeFunction(
                    replies[r]!,
                    bStart,
                    bEnd,
                    gen.cohort.vocabulary,
                  )
                : decodeFunction(
                    gen.cohort.bodies,
                    gen.cohort.offsets[idx * 2]!,
                    gen.cohort.offsets[idx * 2 + 1]!,
                    gen.cohort.vocabulary,
                  );
          },
        );
      }
      for (let idx = 0; idx < gen.unselectedIds.length; idx++) {
        const id = gen.unselectedIds[idx]!;
        retained[id] = decodeFunction(
          gen.unselectedBodies,
          gen.unselectedOffsets[idx * 2]!,
          gen.unselectedOffsets[idx * 2 + 1]!,
          gen.cohort.vocabulary,
        );
      }
      req.version.module = {
        ...req.version.module,
        functions: retained.map((f) => f!),
      };
      events.committed++;
      return {
        visited: replay.visited,
        rewritten: replay.rewritten,
        skipped: 0,
        replaced: replay.rewritten > 0,
      };
    };
  }

  // Case A: Parallel store-backed selected cleanup matches serial IR and passes
  // exactly (with inlining disabled so calls to unselected pure/effectful
  // callees survive into selected-local-cleanup and exercise transitive effects).
  const serial = optimizeModule(mod, unboundedWork, { inlining: "none" });
  const okEvents = { calls: 0, committed: 0, selectedIds: [] as number[] };
  const parallel = optimizeModule(mod, unboundedWork, {
    inlining: "none",
    functionCohort: makeCleanupExecutor(false, okEvents),
  });
  assert.equal(okEvents.calls, 1);
  assert.equal(okEvents.committed, 1);
  assert.equal(okEvents.selectedIds.includes(0), false); // import excluded
  assert.deepStrictEqual(parallel.module, serial.module);
  assert.deepStrictEqual(parallel.passes, serial.passes);

  // Also verify exact parity with default inlining enabled.
  const serialInlined = optimizeModule(mod, unboundedWork);
  const inlinedEvents = { calls: 0, committed: 0, selectedIds: [] as number[] };
  const parallelInlined = optimizeModule(mod, unboundedWork, {
    functionCohort: makeCleanupExecutor(false, inlinedEvents),
  });
  assert.equal(inlinedEvents.calls, 1);
  assert.equal(inlinedEvents.committed, 1);
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(parallelInlined.module)),
    JSON.parse(JSON.stringify(serialInlined.module)),
  );
  assert.deepStrictEqual(parallelInlined.passes, serialInlined.passes);

  // Case B: Worker/range failure restores intact input and replays serial cleanup with fresh effects.
  const failEvents = { calls: 0, committed: 0, selectedIds: [] as number[] };
  const recovered = optimizeModule(mod, unboundedWork, {
    inlining: "none",
    functionCohort: makeCleanupExecutor(true, failEvents),
  });
  assert.equal(failEvents.calls, 1);
  assert.equal(failEvents.committed, 0);
  assert.deepStrictEqual(recovered.module, serial.module);
  assert.deepStrictEqual(recovered.passes, serial.passes);

  // Case C: Finite budget, passLimit, and localOnly stay on serial path.
  const finiteEvents = { calls: 0, committed: 0, selectedIds: [] as number[] };
  optimizeModule(mod, 1_000_000, {
    functionCohort: makeCleanupExecutor(false, finiteEvents),
  });
  assert.equal(finiteEvents.calls, 0);

  const limitEvents = { calls: 0, committed: 0, selectedIds: [] as number[] };
  optimizeModule(mod, unboundedWork, {
    passLimit: 200,
    functionCohort: makeCleanupExecutor(false, limitEvents),
  });
  assert.equal(limitEvents.calls, 0);

  const localEvents = { calls: 0, committed: 0, selectedIds: [] as number[] };
  optimizeModule(mod, unboundedWork, {
    localOnly: true,
    functionCohort: makeCleanupExecutor(false, localEvents),
  });
  assert.equal(localEvents.calls, 0);
});

test("prepared-lowering worker wire messages and --parallel-lower-pilot CLI flag round-trip", () => {
  const initPayload = {
    wireBase: 0x1_2345_6780,
    sharedBytes: 4096,
    bodyBytes: 1_048_576,
    offsetsBytes: 2048,
    ranges: [
      { first: 0, end: 128 },
      { first: 128, end: 256 },
    ],
  };
  assert.deepStrictEqual(
    decodeLowerInitMessage(encodeLowerInitMessage(initPayload)),
    initPayload,
  );
  assert.deepStrictEqual(
    decodeLowerJobMessage(encodeLowerJobMessage({ rangeIndex: 7 })),
    { rangeIndex: 7 },
  );
  const replyHeader = encodeLowerReplyHeader(7, 98765);
  assert.deepStrictEqual(decodeLowerReplyHeader(replyHeader), {
    rangeIndex: 7,
    replyOffset: replyHeader.length,
    replyByteLength: 98765,
  });

  const defaultArgs = parseCompilerArguments(
    ["/root", "/out", "--workers", "4"],
    darwinAArch64Target,
  );
  assert.ok(defaultArgs !== undefined);
  assert.equal(defaultArgs.parallelLowering, false);

  const pilotArgs = parseCompilerArguments(
    ["/root", "/out", "--workers", "4", "--parallel-lower-pilot"],
    darwinAArch64Target,
  );
  assert.ok(pilotArgs !== undefined);
  assert.equal(pilotArgs.parallelLowering, true);

  // Duplicate flag is rejected.
  assert.equal(
    parseCompilerArguments(
      ["/root", "/out", "--parallel-lower-pilot", "--parallel-lower-pilot"],
      darwinAArch64Target,
    ),
    undefined,
  );
});

test("planCohortCollection triggers pre-map GC only when post-pack RSS plus wire reaches the threshold", () => {
  // Large first-SSA or array-batch cohort near the 2 GiB ceiling collects before mapping
  // AND retains post-copy GC for admission parity.
  assert.deepStrictEqual(
    planCohortCollection({
      isSelectedCleanup: false,
      selectedCount: 8364,
      moduleFunctionCount: 12400,
      cohortWireLen: 55 * MiB,
      cohortWireRes: 56 * MiB,
      afterPackRssBytes: 2004 * MiB,
      memoryBudgetBytes: undefined,
    }),
    { preMapGc: true, postCopyGc: true },
  );

  // Exact threshold boundary triggers pre-map GC; 1 byte below skips extra pre-map GC.
  assert.deepStrictEqual(
    planCohortCollection({
      isSelectedCleanup: false,
      selectedCount: 8364,
      moduleFunctionCount: 12400,
      cohortWireLen: 55 * MiB,
      cohortWireRes: 56 * MiB,
      afterPackRssBytes: defaultCohortPreMapGcRssBytes - 56 * MiB,
      memoryBudgetBytes: undefined,
    }),
    { preMapGc: true, postCopyGc: true },
  );
  assert.deepStrictEqual(
    planCohortCollection({
      isSelectedCleanup: false,
      selectedCount: 8364,
      moduleFunctionCount: 12400,
      cohortWireLen: 55 * MiB,
      cohortWireRes: 56 * MiB,
      afterPackRssBytes: defaultCohortPreMapGcRssBytes - 56 * MiB - 1,
      memoryBudgetBytes: undefined,
    }),
    { preMapGc: false, postCopyGc: true },
  );

  // Moderate-residency cohort (e.g. ssa-constants#2 or final-local-batch#1) skips pre-map GC.
  assert.deepStrictEqual(
    planCohortCollection({
      isSelectedCleanup: false,
      selectedCount: 9771,
      moduleFunctionCount: 12400,
      cohortWireLen: 58 * MiB,
      cohortWireRes: 59 * MiB,
      afterPackRssBytes: 1480 * MiB,
      memoryBudgetBytes: undefined,
    }),
    { preMapGc: false, postCopyGc: true },
  );

  // Small cohort (e.g. ssa-constants#3) skips both GCs unless a memory budget is set.
  assert.deepStrictEqual(
    planCohortCollection({
      isSelectedCleanup: false,
      selectedCount: 62,
      moduleFunctionCount: 12400,
      cohortWireLen: 3 * MiB,
      cohortWireRes: 3 * MiB,
      afterPackRssBytes: 1900 * MiB,
      memoryBudgetBytes: undefined,
    }),
    { preMapGc: false, postCopyGc: false },
  );
  assert.deepStrictEqual(
    planCohortCollection({
      isSelectedCleanup: false,
      selectedCount: 62,
      moduleFunctionCount: 12400,
      cohortWireLen: 3 * MiB,
      cohortWireRes: 3 * MiB,
      afterPackRssBytes: 1900 * MiB,
      memoryBudgetBytes: 2400 * MiB,
    }),
    { preMapGc: true, postCopyGc: true },
  );

  // Selected-local-cleanup keeps its existing post-effects/post-copy GC schedule.
  assert.deepStrictEqual(
    planCohortCollection({
      isSelectedCleanup: true,
      selectedCount: 8052,
      moduleFunctionCount: 12400,
      cohortWireLen: 54 * MiB,
      cohortWireRes: 54 * MiB,
      afterPackRssBytes: 1950 * MiB,
      memoryBudgetBytes: undefined,
    }),
    { preMapGc: false, postCopyGc: true },
  );
});

test("shouldCollectAfterLowering guards lowering-handoff GC by RSS and budget", () => {
  // Zero or unavailable RSS never triggers a collection.
  assert.equal(shouldCollectAfterLowering(0, undefined), false);
  assert.equal(shouldCollectAfterLowering(0, 1024 * MiB), false);

  // Default threshold (1536 MiB): skips small/medium builds, triggers on large lowering checkpoints.
  assert.equal(
    shouldCollectAfterLowering(defaultLoweringHandoffGcRssBytes - 1, undefined),
    false,
  );
  assert.equal(
    shouldCollectAfterLowering(defaultLoweringHandoffGcRssBytes, undefined),
    true,
  );
  assert.equal(shouldCollectAfterLowering(1871 * MiB, undefined), true);
  assert.equal(shouldCollectAfterLowering(320 * MiB, undefined), false);

  // Explicit memory budget lowers the effective threshold to half the budget (floored at 256 MiB,
  // capped at defaultLoweringHandoffGcRssBytes).
  assert.equal(shouldCollectAfterLowering(1024 * MiB - 1, 2048 * MiB), false);
  assert.equal(shouldCollectAfterLowering(1024 * MiB, 2048 * MiB), true);
  assert.equal(shouldCollectAfterLowering(256 * MiB - 1, 256 * MiB), false);
  assert.equal(shouldCollectAfterLowering(256 * MiB, 256 * MiB), true);
  assert.equal(
    shouldCollectAfterLowering(
      defaultLoweringHandoffGcRssBytes - 1,
      4096 * MiB,
    ),
    false,
  );
  assert.equal(
    shouldCollectAfterLowering(defaultLoweringHandoffGcRssBytes, 4096 * MiB),
    true,
  );
});

test("openNativeProgramEmission invokes afterLowering before optimization observer and preserves identical output", () => {
  const parsed = parseModule(
    createSourceTextView(
      "export function helper(x: number): number { return x + 2; }\n" +
        "export function main(): number { return helper(40); }\n",
    ),
  );
  assert.ok(parsed.ok);
  const events: string[] = [];
  const baseRequest = {
    modules: [
      {
        id: "main.ts",
        module: parsed.value,
        dependencies: new Map<string, string>(),
      },
    ],
    entry: "main.ts",
    exports: ["main", "helper"],
    runtimes: [],
    closedProgram: true,
    optimization: "basic" as const,
  };
  const openedWithHook = openNativeProgramEmission(
    {
      ...baseRequest,
      optimizationObserver: {
        functionNames: () => events.push("functionNames"),
        begin: () => events.push("begin"),
        pass: () => {
          if (!events.includes("pass")) events.push("pass");
        },
      },
    },
    darwinAArch64Target,
    {
      planRanges: (module) => planEmissionRanges(module, 2),
      afterLowering: () => events.push("afterLowering"),
    },
  );
  assert.ok(
    openedWithHook.ok,
    JSON.stringify(!openedWithHook.ok && openedWithHook.error),
  );
  const withHookStart = openedWithHook.value.start;
  const withHookEmission =
    withHookStart.kind === "done"
      ? withHookStart.emission
      : withHookStart.kind === "ready"
        ? (() => {
            withHookStart.session.attempt.abort();
            return withHookStart.session.emitSerialFallback(
              withHookStart.session.input.bodies,
            );
          })()
        : openedWithHook.value.emitSerial();
  assert.ok(withHookEmission.ok);
  const withHookFinished = openedWithHook.value.finish(withHookEmission);
  assert.ok(withHookFinished.ok);

  const openedBaseline = openNativeProgramEmission(
    baseRequest,
    darwinAArch64Target,
    { planRanges: (module) => planEmissionRanges(module, 2) },
  );
  assert.ok(
    openedBaseline.ok,
    JSON.stringify(!openedBaseline.ok && openedBaseline.error),
  );
  const baselineStart = openedBaseline.value.start;
  const baselineEmission =
    baselineStart.kind === "done"
      ? baselineStart.emission
      : baselineStart.kind === "ready"
        ? (() => {
            baselineStart.session.attempt.abort();
            return baselineStart.session.emitSerialFallback(
              baselineStart.session.input.bodies,
            );
          })()
        : openedBaseline.value.emitSerial();
  assert.ok(baselineEmission.ok);
  const baselineFinished = openedBaseline.value.finish(baselineEmission);
  assert.ok(baselineFinished.ok);

  assert.equal(events[0], "afterLowering");
  assert.ok(events.indexOf("afterLowering") < events.indexOf("functionNames"));
  assert.ok(events.indexOf("afterLowering") < events.indexOf("begin"));
  assert.deepStrictEqual(
    withHookEmission.value.code,
    baselineEmission.value.code,
  );
});

test("shouldCollectAfterCohortCommit guards post-commit GC by intent, worker commit, RSS, and budget", () => {
  // Unmarked cohorts, non-worker commits (serial/fallback), and unavailable RSS never trigger.
  assert.equal(
    shouldCollectAfterCohortCommit(false, true, 1900 * MiB, undefined),
    false,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(true, false, 1900 * MiB, undefined),
    false,
  );
  assert.equal(shouldCollectAfterCohortCommit(true, true, 0, undefined), false);
  assert.equal(
    shouldCollectAfterCohortCommit(true, true, 0, 1024 * MiB),
    false,
  );

  // Default threshold (1536 MiB): skips small/medium builds, triggers on high post-commit RSS.
  assert.equal(
    shouldCollectAfterCohortCommit(
      true,
      true,
      defaultCohortPostCommitGcRssBytes - 1,
      undefined,
    ),
    false,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(
      true,
      true,
      defaultCohortPostCommitGcRssBytes,
      undefined,
    ),
    true,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(true, true, 1806 * MiB, undefined),
    true,
  );

  // Explicit memory budget lowers the effective threshold to half the budget
  // (floored at 256 MiB, capped at defaultCohortPostCommitGcRssBytes).
  assert.equal(
    shouldCollectAfterCohortCommit(true, true, 1024 * MiB - 1, 2048 * MiB),
    false,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(true, true, 1024 * MiB, 2048 * MiB),
    true,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(true, true, 256 * MiB - 1, 256 * MiB),
    false,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(true, true, 256 * MiB, 256 * MiB),
    true,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(
      true,
      true,
      defaultCohortPostCommitGcRssBytes - 1,
      4096 * MiB,
    ),
    false,
  );
  assert.equal(
    shouldCollectAfterCohortCommit(
      true,
      true,
      defaultCohortPostCommitGcRssBytes,
      4096 * MiB,
    ),
    true,
  );
});

test("optimizeModule marks only the broad post-IPO ssa-constants cohort with reclaimAfterCommit", () => {
  const s = { start: 0, end: 0 };
  const mod: ModuleIR = {
    records: [
      {
        byteLength: 16,
        fields: [{ offset: 8, type: "number", mutable: true }],
      },
    ],
    functions: [
      {
        id: 0,
        name: "callee",
        exported: false,
        parameters: [0],
        slots: ["number"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "load", id: 0, slot: 0, ...s },
              { kind: "constant", id: 1, value: 1, ...s },
              { kind: "binary", id: 2, operator: "+", left: 0, right: 1, ...s },
            ],
            terminator: { kind: "return", value: 2, ...s },
          },
        ],
      },
      {
        id: 1,
        name: "caller",
        exported: true,
        parameters: [0],
        slots: ["boolean", "number", "reference"],
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [
              { kind: "constant", id: 0, value: 5, ...s },
              { kind: "call", id: 1, target: 0, arguments: [0], ...s },
              { kind: "record-new", id: 2, record: 0, arguments: [1], ...s },
              { kind: "store", slot: 2, value: 2, ...s },
              { kind: "load", id: 3, slot: 0, ...s },
            ],
            terminator: {
              kind: "branch",
              condition: 3,
              consequent: 1,
              alternate: 2,
              ...s,
            },
          },
          {
            id: 1,
            instructions: [{ kind: "load", id: 4, slot: 2, ...s }],
            terminator: {
              kind: "record",
              operation: "read",
              object: 4,
              record: 0,
              field: 0,
              slot: 1,
              consequent: 3,
              alternate: 4,
              ...s,
            },
          },
          {
            id: 2,
            instructions: [
              { kind: "constant", id: 5, value: 6, ...s },
              { kind: "store", slot: 1, value: 5, ...s },
            ],
            terminator: { kind: "jump", target: 3, ...s },
          },
          {
            id: 3,
            instructions: [{ kind: "load", id: 6, slot: 1, ...s }],
            terminator: { kind: "return", value: 6, ...s },
          },
          {
            id: 4,
            instructions: [],
            terminator: { kind: "trap", ...s },
          },
        ],
      },
    ],
  };

  const seen: { pass: string; reclaimAfterCommit: boolean | undefined }[] = [];
  const serial = optimizeModule(mod, unboundedWork);
  const observed = optimizeModule(mod, unboundedWork, {
    functionCohort: (req) => {
      seen.push({
        pass: req.pass,
        reclaimAfterCommit: req.reclaimAfterCommit,
      });
      return undefined;
    },
  });
  assert.deepStrictEqual(observed.module, serial.module);
  assert.deepStrictEqual(observed.passes, serial.passes);
  const ssaCalls = seen.filter((entry) => entry.pass === "ssa-constants");
  assert.ok(ssaCalls.length >= 2, JSON.stringify(seen));
  // Early SSA (first call) is unmarked; broad post-IPO SSA (second call) is marked.
  assert.equal(ssaCalls[0]!.reclaimAfterCommit, undefined);
  assert.equal(ssaCalls[1]!.reclaimAfterCommit, true);
  // Any subsequent narrow SSA pass or non-SSA cohort remains unmarked.
  for (let i = 2; i < ssaCalls.length; i++)
    assert.equal(ssaCalls[i]!.reclaimAfterCommit, undefined);
  for (const entry of seen)
    if (entry.pass !== "ssa-constants")
      assert.equal(entry.reclaimAfterCommit, undefined);
});

test("shouldCollectBeforeCohortPack guards broad array-selection entry and interacts with pre-map policy", () => {
  const workerHeapBytes = 704 * MiB;
  const minBudget = minimumWorkerAdmissionBudgetBytes(workerHeapBytes);
  const base = {
    passCode: cohortPassArraySelectionLocalBatch,
    requestedWorkers: 4,
    selectedCount: 1000,
    moduleFunctionCount: 1500,
    entryRssBytes: defaultCohortPreMapGcRssBytes,
    workerHeapBytes,
    memoryBudgetBytes: undefined as number | undefined,
  };

  // Exact default threshold boundary.
  assert.equal(shouldCollectBeforeCohortPack(base), true);
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      entryRssBytes: defaultCohortPreMapGcRssBytes - 1,
    }),
    false,
  );
  assert.equal(
    shouldCollectBeforeCohortPack({ ...base, entryRssBytes: 0 }),
    false,
  );

  // Skip when workers are disabled or cohort is narrow/ineligible.
  assert.equal(
    shouldCollectBeforeCohortPack({ ...base, requestedWorkers: 0 }),
    false,
  );
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      selectedCount: 1,
      moduleFunctionCount: 2,
    }),
    false,
  );
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      selectedCount: 749,
      moduleFunctionCount: 1500,
    }),
    false,
  );
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      selectedCount: 750,
      moduleFunctionCount: 1500,
    }),
    true,
  );

  // Do not collect before packing for other cohort passes (including union-reads).
  for (const otherPass of [
    cohortPassSSAConstants,
    cohortPassReuseUnionReads,
    cohortPassFinalLocalBatch,
    cohortPassSelectedLocalCleanup,
  ]) {
    assert.equal(
      shouldCollectBeforeCohortPack({
        ...base,
        passCode: otherPass,
        entryRssBytes: 2400 * MiB,
      }),
      false,
    );
  }

  // Tight explicit budget below minimum worker admission precludes admission -> skip GC.
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      entryRssBytes: 2400 * MiB,
      memoryBudgetBytes: minBudget - 1,
    }),
    false,
  );

  // Tighter explicit budget above minimum lowers the guard to floor(budget / 2).
  const tightBudget = 2400 * MiB;
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      entryRssBytes: 1200 * MiB - 1,
      memoryBudgetBytes: tightBudget,
    }),
    false,
  );
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      entryRssBytes: 1200 * MiB,
      memoryBudgetBytes: tightBudget,
    }),
    true,
  );

  // Large explicit budget still honors the default pre-map threshold.
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      entryRssBytes: defaultCohortPreMapGcRssBytes - 1,
      memoryBudgetBytes: 8192 * MiB,
    }),
    false,
  );
  assert.equal(
    shouldCollectBeforeCohortPack({
      ...base,
      entryRssBytes: defaultCohortPreMapGcRssBytes,
      memoryBudgetBytes: 8192 * MiB,
    }),
    true,
  );

  // Early-versus-pre-map interaction: post-collection after-pack RSS below
  // ceiling skips redundant preMapGc while retaining postCopyGc, whereas
  // genuinely high packing residency still triggers preMapGc.
  const reclaimedPlan = planCohortCollection({
    isSelectedCleanup: false,
    selectedCount: base.selectedCount,
    moduleFunctionCount: base.moduleFunctionCount,
    cohortWireLen: 56 * MiB,
    cohortWireRes: 56 * MiB,
    afterPackRssBytes: 1025 * MiB,
    memoryBudgetBytes: undefined,
  });
  assert.equal(reclaimedPlan.preMapGc, false);
  assert.equal(reclaimedPlan.postCopyGc, true);

  const highPackPlan = planCohortCollection({
    isSelectedCleanup: false,
    selectedCount: base.selectedCount,
    moduleFunctionCount: base.moduleFunctionCount,
    cohortWireLen: 56 * MiB,
    cohortWireRes: 56 * MiB,
    afterPackRssBytes: 1750 * MiB,
    memoryBudgetBytes: undefined,
  });
  assert.equal(highPackPlan.preMapGc, true);
  assert.equal(highPackPlan.postCopyGc, true);
});
