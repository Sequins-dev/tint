import type {
  EmissionOptions,
  EmissionRange,
  FragmentForms,
} from "@tint/codegen/aarch64/scalar";
import type { ModuleIR } from "@tint/ir/scalar";
import {
  createByteReader,
  createByteWriter,
  readByte,
  readString,
  readUnsigned,
  writeByte,
  writeString,
  writeUnsigned,
  writtenBytes,
  type ByteReader,
  type ByteWriter,
  type CohortRange,
} from "@tint/ir/storage";
import { darwinAArch64Target, linuxAArch64Target } from "@tint/platform/target";

const MiB = 1048576;

export const defaultWorkerHeapMiB: number = 704;
export const minWorkerHeapMiB: number = 64;
export const maxWorkerHeapMiB: number = 2048;
export const defaultWorkerStackBytes: number = 16 * MiB;
export const defaultResultCreditBytes: number = 64 * MiB;
/** Per-worker non-heap overhead reserve (GC metadata, stack guard, ports). */
export const workerOverheadReserveBytes: number = 32 * MiB;
/** Default soft old-space major-collection ceiling for the native compiler
 * coordinator (1.25 GiB). Bounds old-space fill below the 32 GiB virtual hard
 * ceiling so both serial (w0) and parallel (w4) self-compiles stay under
 * 2,000 MiB peak RSS/footprint while backing off proportionally above the
 * ceiling so large builds never thrash or OOM. */
export const defaultCompilerSoftOldLimitBytes: number = 1280 * MiB;
/** Minimum soft old-space ceiling derived from an explicit `--memory-budget-mb`. */
export const minCompilerSoftOldLimitBytes: number = 256 * MiB;
/** Coordinator nursery + metadata overhead reserved when deriving a soft
 * old-space ceiling from an explicit `--memory-budget-mb`. */
export const compilerCoordinatorOverheadBytes: number = 256 * MiB;

/** Compute the coordinator's soft old-space ceiling from an optional
 * `--memory-budget-mb` and worker configuration. Without an explicit budget,
 * uses `defaultCompilerSoftOldLimitBytes` (1.25 GiB). With an explicit budget,
 * subtracts coordinator overhead and worker reserves (falling back to half the
 * budget when the full requested worker count cannot fit alongside the
 * coordinator, matching the handoff GC ceilings and leaving worker admission to
 * `admitEmissionWorkers`). */
export function computeCompilerSoftOldLimitBytes(
  memoryBudgetBytes: number | undefined,
  requestedWorkers: number,
  workerHeapBytes: number = defaultWorkerHeapMiB * MiB,
  workerStackBytes: number = defaultWorkerStackBytes,
  resultCreditBytes: number = defaultResultCreditBytes,
): number {
  if (memoryBudgetBytes === undefined) return defaultCompilerSoftOldLimitBytes;
  if (requestedWorkers <= 0) {
    return Math.max(
      minCompilerSoftOldLimitBytes,
      memoryBudgetBytes - compilerCoordinatorOverheadBytes,
    );
  }
  const perWorkerReserve =
    workerHeapBytes + workerStackBytes + workerOverheadReserveBytes;
  const totalWorkerReserve =
    requestedWorkers * perWorkerReserve + resultCreditBytes;
  const remaining =
    memoryBudgetBytes - totalWorkerReserve - compilerCoordinatorOverheadBytes;
  if (remaining >= minCompilerSoftOldLimitBytes) return remaining;
  return Math.max(
    minCompilerSoftOldLimitBytes,
    Math.floor(memoryBudgetBytes / 2),
  );
}
/** Post-pack coordinator RSS + mapped wire ceiling above which a cohort
 * collects retired IR before mapping and faulting in the wire generation. */
export const defaultCohortPreMapGcRssBytes: number = 1792 * MiB;
/** Post-lowering coordinator RSS ceiling above which the parallel host
 * collects dead front-end and lowering scratch before optimization begins. */
export const defaultLoweringHandoffGcRssBytes: number = 1536 * MiB;
/** Post-commit coordinator RSS ceiling above which a cohort marked with
 * `reclaimAfterCommit` collects retired prior-generation and decoding scratch
 * after releasing its mapped wire and spilled reply buffers. */
export const defaultCohortPostCommitGcRssBytes: number = 1536 * MiB;

/** Decide whether the parallel coordinator should reclaim dead front-end and
 * lowering scratch immediately after typed lowering returns, before the first
 * optimizer pass or observer runs. */
export function shouldCollectAfterLowering(
  rssBytes: number,
  memoryBudgetBytes: number | undefined,
  thresholdBytes: number = defaultLoweringHandoffGcRssBytes,
): boolean {
  if (rssBytes <= 0) return false;
  const effectiveThreshold =
    memoryBudgetBytes !== undefined
      ? Math.min(
          thresholdBytes,
          Math.max(256 * MiB, Math.floor(memoryBudgetBytes / 2)),
        )
      : thresholdBytes;
  return rssBytes >= effectiveThreshold;
}

/** Decide whether the parallel coordinator should reclaim retired-IR and
 * decoding allocations immediately after a successful worker commit (once the
 * mapped wire and spilled reply buffers have been released) when the optimizer
 * marked the cohort with `reclaimAfterCommit`. */
export function shouldCollectAfterCohortCommit(
  reclaimAfterCommit: boolean,
  workerCommitted: boolean,
  rssBytes: number,
  memoryBudgetBytes: number | undefined,
  thresholdBytes: number = defaultCohortPostCommitGcRssBytes,
): boolean {
  if (!reclaimAfterCommit || !workerCommitted || rssBytes <= 0) return false;
  const effectiveThreshold =
    memoryBudgetBytes !== undefined
      ? Math.min(
          thresholdBytes,
          Math.max(256 * MiB, Math.floor(memoryBudgetBytes / 2)),
        )
      : thresholdBytes;
  return rssBytes >= effectiveThreshold;
}

export interface CohortPrePackCollectionInput {
  readonly passCode: number;
  readonly requestedWorkers: number;
  readonly selectedCount: number;
  readonly moduleFunctionCount: number;
  readonly entryRssBytes: number;
  readonly workerHeapBytes: number;
  readonly workerStackBytes?: number;
  readonly resultCreditBytes?: number;
  readonly memoryBudgetBytes: number | undefined;
  readonly thresholdBytes?: number;
}

/** Decide whether the parallel coordinator should reclaim retired prior-pass IR
 * at cohort entry, after eligibility checks and before detaching the module or
 * allocating the managed wire. Scoped to broad `array-selection-local-batch`
 * cohorts whose entry RSS already crosses the pre-map residency ceiling (or a
 * tighter explicit memory budget), preventing wire packing scratch from
 * stacking on top of high retired-IR residency. */
export function shouldCollectBeforeCohortPack(
  input: CohortPrePackCollectionInput,
): boolean {
  if (input.passCode !== cohortPassArraySelectionLocalBatch) return false;
  if (input.requestedWorkers <= 0) return false;
  if (
    input.selectedCount <= 1 ||
    input.selectedCount * 2 < input.moduleFunctionCount
  )
    return false;
  if (input.entryRssBytes <= 0) return false;
  if (
    input.memoryBudgetBytes !== undefined &&
    input.memoryBudgetBytes <
      minimumWorkerAdmissionBudgetBytes(
        input.workerHeapBytes,
        input.workerStackBytes ?? defaultWorkerStackBytes,
        input.resultCreditBytes ?? defaultResultCreditBytes,
      )
  )
    return false;
  const baseThreshold = input.thresholdBytes ?? defaultCohortPreMapGcRssBytes;
  const effectiveThreshold =
    input.memoryBudgetBytes !== undefined
      ? Math.min(
          baseThreshold,
          Math.max(256 * MiB, Math.floor(input.memoryBudgetBytes / 2)),
        )
      : baseThreshold;
  return input.entryRssBytes >= effectiveThreshold;
}

export interface CohortCollectionPlanInput {
  readonly isSelectedCleanup: boolean;
  readonly selectedCount: number;
  readonly moduleFunctionCount: number;
  readonly cohortWireLen: number;
  readonly cohortWireRes: number;
  readonly afterPackRssBytes: number;
  readonly memoryBudgetBytes: number | undefined;
  readonly preMapGcThresholdBytes?: number;
}

export interface CohortCollectionPlan {
  readonly preMapGc: boolean;
  readonly postCopyGc: boolean;
}

/** Decide whether a packed cohort should collect garbage before mapping the
 * Worker-visible wire generation (preventing wire pages from stacking on top
 * of high retired-IR residency) and/or after copying and dropping the managed
 * backing before lane admission. */
export function planCohortCollection(
  input: CohortCollectionPlanInput,
): CohortCollectionPlan {
  const shouldGc =
    input.isSelectedCleanup ||
    input.selectedCount * 2 >= input.moduleFunctionCount ||
    input.cohortWireLen >= 16 * MiB ||
    input.memoryBudgetBytes !== undefined;
  const threshold =
    input.preMapGcThresholdBytes ?? defaultCohortPreMapGcRssBytes;
  const preMapGc =
    !input.isSelectedCleanup &&
    shouldGc &&
    input.afterPackRssBytes + input.cohortWireRes >= threshold;
  return { preMapGc, postCopyGc: shouldGc };
}

export interface WorkerAdmissionInput {
  readonly requestedWorkers: number;
  readonly rangeCount: number;
  readonly coordinatorRssBytes: number;
  readonly wireBytes: number;
  readonly workerHeapBytes: number;
  readonly workerStackBytes: number;
  readonly resultCreditBytes: number;
  readonly memoryBudgetBytes: number | undefined;
}

export interface WorkerAdmissionDecision {
  readonly workers: number;
  readonly resultCreditBytes: number;
  readonly perWorkerReserveBytes: number;
  readonly estimatedPeakBytes: number;
  readonly reason: string;
}

/** Minimum total RSS budget that could possibly admit one worker lane (with
 * zero coordinator residency and zero wire bytes). Budgets below this bound
 * always fall back to serial without needing wire packing or residency checks. */
export function minimumWorkerAdmissionBudgetBytes(
  workerHeapBytes: number,
  workerStackBytes: number = defaultWorkerStackBytes,
  resultCreditBytes: number = defaultResultCreditBytes,
): number {
  return (
    workerHeapBytes +
    workerStackBytes +
    workerOverheadReserveBytes +
    resultCreditBytes
  );
}

/** Decide how many worker lanes to launch given coordinator residency, wire
 * size, per-worker scratch/heap reserve, result credit pool, and an optional
 * total RSS budget. Returns 0 workers when the budget cannot admit one lane. */
export function admitEmissionWorkers(
  input: WorkerAdmissionInput,
): WorkerAdmissionDecision {
  const perWorkerReserveBytes =
    input.workerHeapBytes + input.workerStackBytes + workerOverheadReserveBytes;
  if (input.requestedWorkers <= 0 || input.rangeCount <= 1)
    return {
      workers: 0,
      resultCreditBytes: 0,
      perWorkerReserveBytes,
      estimatedPeakBytes: input.coordinatorRssBytes,
      reason: "serial",
    };
  const maxByRanges = Math.min(input.requestedWorkers, input.rangeCount);
  const budget = input.memoryBudgetBytes;
  if (budget === undefined)
    return {
      workers: maxByRanges,
      resultCreditBytes: input.resultCreditBytes,
      perWorkerReserveBytes,
      estimatedPeakBytes:
        input.coordinatorRssBytes +
        input.wireBytes +
        input.resultCreditBytes +
        maxByRanges * perWorkerReserveBytes,
      reason: "explicit",
    };
  const available =
    budget -
    input.coordinatorRssBytes -
    input.wireBytes -
    input.resultCreditBytes;
  if (available < perWorkerReserveBytes)
    return {
      workers: 0,
      resultCreditBytes: 0,
      perWorkerReserveBytes,
      estimatedPeakBytes: input.coordinatorRssBytes,
      reason: "budget-exceeded",
    };
  const fit = Math.floor(available / perWorkerReserveBytes);
  const workers = Math.min(maxByRanges, fit);
  return {
    workers,
    resultCreditBytes: input.resultCreditBytes,
    perWorkerReserveBytes,
    estimatedPeakBytes:
      input.coordinatorRssBytes +
      input.wireBytes +
      input.resultCreditBytes +
      workers * perWorkerReserveBytes,
    reason: workers < maxByRanges ? "budget-capped" : "admitted",
  };
}

/** Partition `module`'s functions into contiguous, IR-weight-balanced ranges
 * covering `[0, functions.length)`. Never splits a function or leaves a gap. */
export function planEmissionRanges(
  module: ModuleIR,
  targetJobs: number,
): EmissionRange[] {
  const count = module.functions.length;
  if (count === 0) return [];
  const jobs = Math.min(count, Math.max(1, targetJobs));
  if (jobs === 1) return [{ first: 0, end: count }];
  const weights: number[] = [];
  let total = 0;
  for (let id = 0; id < count; id++) {
    const fn = module.functions[id];
    let weight = 1;
    if (fn !== undefined)
      for (const block of fn.blocks)
        if (block !== undefined) weight += 1 + block.instructions.length;
    weights.push(weight);
    total += weight;
  }
  const ranges: EmissionRange[] = [];
  let first = 0,
    remainingWeight = total;
  for (let slot = 0; slot < jobs && first < count; slot++) {
    const remainingJobs = jobs - slot;
    if (remainingJobs === 1) {
      ranges.push({ first, end: count });
      break;
    }
    const maxEnd = count - (remainingJobs - 1);
    const target = remainingWeight / remainingJobs;
    let acc = 0,
      end = first;
    while (end < maxEnd) {
      const w = weights[end] ?? 1;
      if (end > first && acc + w > target && acc >= target * 0.5) break;
      acc += w;
      end++;
      if (acc >= target) break;
    }
    if (end === first) {
      acc = weights[end] ?? 1;
      end++;
    }
    ranges.push({ first, end });
    first = end;
    remainingWeight = Math.max(1, remainingWeight - acc);
  }
  return ranges;
}

/** Estimate the pending packet byte credit reserved while a range is in flight. */
export function estimateRangeCreditBytes(
  irWeight: number,
  totalCreditBytes: number,
): number {
  const cap = Math.max(65536, Math.floor(totalCreditBytes / 2));
  const raw = Math.max(65536, irWeight * 48);
  return raw > cap ? cap : raw;
}

/** Estimate byte credits for one cohort range from its actual packed input
 * bytes (with a 2× margin for reply headers/rewrites), keeping all admitted
 * lanes busy on large single-function jobs without exceeding `totalCreditBytes`. */
export function estimateCohortRangeCreditBytes(
  range: CohortRange,
  offsets: Uint32Array,
  totalCreditBytes: number,
): number {
  const cap = Math.max(65536, Math.floor(totalCreditBytes / 2));
  if (range.end <= range.first) return 65536;
  const start = offsets[range.first * 2] ?? 0;
  const end = offsets[(range.end - 1) * 2 + 1] ?? start;
  const inputBytes = end > start ? end - start : 0;
  const raw = Math.max(65536, inputBytes * 2);
  return raw > cap ? cap : raw;
}

/** Binary message tags exchanged over NativeMessagePort between coordinator and
 * fragment worker isolates. */
export const messageInitTag: number = 1;
export const messageJobTag: number = 2;
export const messageShutdownTag: number = 3;
export const messageCohortInitTag: number = 4;
export const messageCohortJobTag: number = 5;
export const messageLowerInitTag: number = 6;
export const messageLowerJobTag: number = 7;
export const messageReadyTag: number = 1;
export const messageReplyTag: number = 2;
export const messageErrorTag: number = 3;
export const messageCohortReplyTag: number = 4;
export const messageLowerReplyTag: number = 5;

export const cohortPassSSAConstants: number = 1;
export const cohortPassReuseUnionReads: number = 2;
export const cohortPassFinalLocalBatch: number = 3;
export const cohortPassArraySelectionLocalBatch: number = 4;
export const cohortPassSelectedLocalCleanup: number = 5;
/** Minimum selected IR weight to justify spawning cohort workers. */
export const minCohortTotalWeight: number = 8192;
/** Packed single-function size threshold isolated into its own 1-function job. */
export const defaultCohortSingleJobBodyBytes: number = 262144;
/** Packed single-function size threshold above which a function always routes
 * to the coordinator's serial oversized path regardless of worker heap size. */
export const defaultCohortOversizedBodyBytes: number = 4 * MiB;
/** Packed single-function size threshold routed directly to serial fallback. */
export const maxCohortSingleBodyBytes: number = 32 * MiB;

/** Conservative packed-body byte ceiling for executing SSA inside a worker
 * isolate with `workerHeapBytes` (whose copying semispace is half that).
 * Functions at or above this ceiling route to the coordinator's serial
 * oversized path after workers join, keeping default 704 MiB lanes OOM-free. */
export function cohortSerialOversizedBodyBytes(
  workerHeapBytes: number,
): number {
  const scaled = Math.floor(workerHeapBytes / 1280);
  if (scaled < 65536) return 65536;
  return scaled > defaultCohortOversizedBodyBytes
    ? defaultCohortOversizedBodyBytes
    : scaled;
}

/** Pass-aware packed-body byte ceiling for routing oversized functions to the
 * coordinator's serial path. `reuse-union-reads` retains only compact per-block
 * fact sets rather than SSA's dense blocks×slots lattice, so much larger bodies
 * fit cleanly in default 704 MiB worker semispaces as isolated 1-function jobs. */
export function cohortSerialOversizedBodyBytesForPass(
  passCode: number,
  workerHeapBytes: number,
): number {
  if (passCode === cohortPassReuseUnionReads) {
    const scaled = Math.floor(workerHeapBytes / 256);
    if (scaled < defaultCohortSingleJobBodyBytes)
      return defaultCohortSingleJobBodyBytes;
    return scaled > defaultCohortOversizedBodyBytes
      ? defaultCohortOversizedBodyBytes
      : scaled;
  }
  if (
    passCode === cohortPassFinalLocalBatch ||
    passCode === cohortPassArraySelectionLocalBatch ||
    passCode === cohortPassSelectedLocalCleanup
  ) {
    const scaled = Math.floor(workerHeapBytes / 512);
    if (scaled < defaultCohortSingleJobBodyBytes)
      return defaultCohortSingleJobBodyBytes;
    return scaled > defaultCohortOversizedBodyBytes
      ? defaultCohortOversizedBodyBytes
      : scaled;
  }
  return cohortSerialOversizedBodyBytes(workerHeapBytes);
}

export interface CohortRangePlan {
  readonly ranges: readonly CohortRange[];
  readonly rangeWeights: readonly number[];
  /** Range indices sorted heaviest-first (LPT) for dispatch while commit stays
   * strictly in ascending range / function-ID order. */
  readonly dispatchOrder: readonly number[];
  /** Range indices holding an isolated 1-function large job. */
  readonly oversizedRanges: readonly number[];
  /** Selected indices routed to the coordinator's serial oversized path. */
  readonly serialIndices: readonly number[];
}

/** Partition `[0, weights.length)` into contiguous, IR-weight-balanced ranges
 * for worker lanes, routing functions at or above `serialOversizedBodyBytes`
 * to the coordinator's serial path and isolating functions at or above
 * `singleJobBodyBytes` into dedicated 1-function jobs dispatched heaviest-first. */
export function planCohortRanges(
  weights: Uint32Array,
  offsets: Uint32Array,
  targetJobs: number,
  serialOversizedBodyBytes: number = defaultCohortOversizedBodyBytes,
  singleJobBodyBytes: number = defaultCohortSingleJobBodyBytes,
): CohortRangePlan {
  const count = weights.length;
  if (count === 0)
    return {
      ranges: [],
      rangeWeights: [],
      dispatchOrder: [],
      oversizedRanges: [],
      serialIndices: [],
    };
  const kind = new Uint8Array(count); // 0 = normal, 1 = single-job, 2 = serial
  const serialIndices: number[] = [];
  let normalWeight = 0,
    singleJobCount = 0;
  for (let i = 0; i < count; i++) {
    const size = (offsets[i * 2 + 1] ?? 0) - (offsets[i * 2] ?? 0);
    if (size >= serialOversizedBodyBytes) {
      kind[i] = 2;
      serialIndices.push(i);
    } else if (size >= singleJobBodyBytes) {
      kind[i] = 1;
      singleJobCount++;
    } else {
      normalWeight += weights[i] ?? 1;
    }
  }
  const workerItemCount = count - serialIndices.length;
  if (workerItemCount === 0)
    return {
      ranges: [],
      rangeWeights: [],
      dispatchOrder: [],
      oversizedRanges: [],
      serialIndices,
    };
  const jobs = Math.min(workerItemCount, Math.max(1, targetJobs));
  const ranges: CohortRange[] = [];
  const rangeWeights: number[] = [];
  const oversizedRanges: number[] = [];
  const normalJobs = Math.max(1, jobs - singleJobCount);
  const targetPerJob = Math.max(1, normalWeight / normalJobs);
  let cursor = 0;
  while (cursor < count) {
    if (kind[cursor] === 2) {
      cursor++;
      continue;
    }
    if (kind[cursor] === 1) {
      oversizedRanges.push(ranges.length);
      ranges.push({ first: cursor, end: cursor + 1 });
      rangeWeights.push(weights[cursor] ?? 1);
      cursor++;
      continue;
    }
    const start = cursor;
    let acc = 0;
    while (cursor < count && kind[cursor] === 0) {
      const w = weights[cursor] ?? 1;
      if (
        cursor > start &&
        (w >= targetPerJob ||
          (acc + w > targetPerJob && acc >= targetPerJob * 0.5))
      )
        break;
      acc += w;
      cursor++;
      if (acc >= targetPerJob) break;
    }
    if (cursor === start) {
      acc = weights[cursor] ?? 1;
      cursor++;
    }
    ranges.push({ first: start, end: cursor });
    rangeWeights.push(acc);
  }
  const dispatchOrder: number[] = [];
  for (let i = 0; i < ranges.length; i++) dispatchOrder.push(i);
  dispatchOrder.sort((a: number, b: number): number => {
    const diff = (rangeWeights[b] ?? 0) - (rangeWeights[a] ?? 0);
    return diff !== 0 ? diff : a - b;
  });
  return {
    ranges,
    rangeWeights,
    dispatchOrder,
    oversizedRanges,
    serialIndices,
  };
}

export interface CohortBudgetReplay {
  readonly ok: boolean;
  readonly visited: number;
  readonly rewritten: number;
  readonly skipped: number;
}

/** Replay serial `foldModuleSSAConstants` budget invariants in exact
 * function-ID order before committing worker outputs. */
export function replayCohortSSABudget(
  maxInstructions: number,
  spent: number,
  entryVisited: readonly number[],
  entryRewritten: readonly number[],
): CohortBudgetReplay {
  if (
    !Number.isSafeInteger(maxInstructions) ||
    maxInstructions < Number.MAX_SAFE_INTEGER / 2 ||
    entryVisited.length !== entryRewritten.length
  )
    return { ok: false, visited: 0, rewritten: 0, skipped: 0 };
  let totalVisited = 0,
    totalRewritten = 0;
  for (let i = 0; i < entryVisited.length; i++) {
    const v = entryVisited[i],
      r = entryRewritten[i];
    if (
      v === undefined ||
      r === undefined ||
      !Number.isSafeInteger(v) ||
      !Number.isSafeInteger(r) ||
      v < 0 ||
      r < 0
    )
      return { ok: false, visited: 0, rewritten: 0, skipped: 0 };
    const remaining = maxInstructions - spent - totalVisited;
    if (remaining < 1 || v > remaining)
      return { ok: false, visited: 0, rewritten: 0, skipped: 0 };
    totalVisited += v;
    totalRewritten += r;
  }
  return {
    ok: true,
    visited: totalVisited,
    rewritten: totalRewritten,
    skipped: 0,
  };
}

export interface CohortBatchBudgetReplay {
  readonly ok: boolean;
  readonly stageVisited: readonly number[];
  readonly stageRewritten: readonly number[];
  readonly totalVisited: number;
  readonly totalRewritten: number;
}

/** Replay serial stage-by-stage work accounting for a multi-pass function
 * cohort in exact pass order and ascending function-ID order before committing
 * any worker outputs. */
export function replayCohortBatchBudget(
  maxInstructions: number,
  spent: number,
  stageCount: number,
  activeStages: readonly boolean[],
  entryStageVisited: readonly (readonly number[])[],
  entryStageRewritten: readonly (readonly number[])[],
): CohortBatchBudgetReplay {
  const empty: CohortBatchBudgetReplay = {
    ok: false,
    stageVisited: [],
    stageRewritten: [],
    totalVisited: 0,
    totalRewritten: 0,
  };
  if (
    !Number.isSafeInteger(maxInstructions) ||
    maxInstructions < Number.MAX_SAFE_INTEGER / 2 ||
    stageCount <= 0 ||
    activeStages.length !== stageCount ||
    entryStageVisited.length !== stageCount ||
    entryStageRewritten.length !== stageCount
  )
    return empty;
  const firstVisited = entryStageVisited[0];
  if (firstVisited === undefined) return empty;
  const count = firstVisited.length;
  const stageVisited: number[] = [];
  const stageRewritten: number[] = [];
  let totalVisited = 0,
    totalRewritten = 0;
  for (let stage = 0; stage < stageCount; stage++) {
    const visitedList = entryStageVisited[stage];
    const rewrittenList = entryStageRewritten[stage];
    if (
      visitedList === undefined ||
      rewrittenList === undefined ||
      visitedList.length !== count ||
      rewrittenList.length !== count
    )
      return empty;
    if (activeStages[stage] !== true) {
      stageVisited.push(0);
      stageRewritten.push(0);
      continue;
    }
    let sv = 0,
      sr = 0;
    for (let i = 0; i < count; i++) {
      const v = visitedList[i],
        r = rewrittenList[i];
      if (
        v === undefined ||
        r === undefined ||
        !Number.isSafeInteger(v) ||
        !Number.isSafeInteger(r) ||
        v < 0 ||
        r < 0
      )
        return empty;
      const remaining = maxInstructions - spent - totalVisited - sv;
      if (remaining < 0 || v > remaining) return empty;
      sv += v;
      sr += r;
    }
    stageVisited.push(sv);
    stageRewritten.push(sr);
    totalVisited += sv;
    totalRewritten += sr;
  }
  return {
    ok: true,
    stageVisited,
    stageRewritten,
    totalVisited,
    totalRewritten,
  };
}

export interface WorkerCohortInitPayload {
  readonly wireBase: number;
  readonly headerBytes: number;
  readonly bodyBytes: number;
  readonly passCode: number;
  readonly ranges: readonly CohortRange[];
  /** Selected-array indices seeded with initial change flags for multi-pass batches. */
  readonly seedIndices?: readonly number[];
  /** Byte length of the immutable transitive effect table appended to the
   * cohort wire after `headerBytes + bodyBytes` (`selected-local-cleanup`). */
  readonly effectsBytes?: number;
}

export interface WorkerCohortJobPayload {
  readonly rangeIndex: number;
}

export interface WorkerCohortReplyHeader {
  readonly rangeIndex: number;
  readonly replyOffset: number;
  readonly replyByteLength: number;
}

export interface WorkerInitPayload {
  readonly wireBase: number;
  readonly preparationBytes: number;
  readonly bodyBytes: number;
  readonly targetOs: "darwin" | "linux";
  readonly options: EmissionOptions;
  readonly ranges: readonly EmissionRange[];
}

export interface WorkerJobPayload {
  readonly rangeIndex: number;
  readonly forms: FragmentForms;
}

export interface WorkerReplyHeader {
  readonly rangeIndex: number;
  readonly forms: FragmentForms;
  readonly packetOffset: number;
  readonly packetByteLength: number;
}

function writeNumberList(writer: ByteWriter, values: readonly number[]): void {
  writeUnsigned(writer, values.length);
  for (const value of values) {
    if (value === undefined) throw "worker wire list invariant";
    writeUnsigned(writer, value);
  }
}

function readNumberList(reader: ByteReader): number[] {
  const length = readUnsigned(reader);
  const result: number[] = [];
  for (let index = 0; index < length; index++)
    result.push(readUnsigned(reader));
  return result;
}

function writeForms(writer: ByteWriter, forms: FragmentForms): void {
  writeByte(
    writer,
    (forms.calls ? 1 : 0) | (forms.addresses ? 2 : 0) | (forms.far ? 4 : 0),
  );
  writeNumberList(writer, forms.longBranches);
  writeNumberList(writer, forms.longAddresses);
  writeNumberList(writer, forms.islands);
  writeNumberList(writer, forms.farBranches);
}

function readForms(reader: ByteReader): FragmentForms {
  const flags = readByte(reader);
  return {
    calls: (flags & 1) !== 0,
    addresses: (flags & 2) !== 0,
    far: (flags & 4) !== 0,
    longBranches: readNumberList(reader),
    longAddresses: readNumberList(reader),
    islands: readNumberList(reader),
    farBranches: readNumberList(reader),
  };
}

function writeUint64Number(writer: ByteWriter, value: number): void {
  const low = value % 4294967296;
  const high = Math.floor(value / 4294967296);
  writeUnsigned(writer, low);
  writeUnsigned(writer, high);
}

function readUint64Number(reader: ByteReader): number {
  const low = readUnsigned(reader);
  const high = readUnsigned(reader);
  return low + high * 4294967296;
}

export function encodeInitMessage(payload: WorkerInitPayload): Uint8Array {
  const writer = createByteWriter(256);
  writeByte(writer, messageInitTag);
  writeUint64Number(writer, payload.wireBase);
  writeUnsigned(writer, payload.preparationBytes);
  writeUnsigned(writer, payload.bodyBytes);
  writeByte(writer, payload.targetOs === "linux" ? 1 : 0);
  const options = payload.options;
  const optionFlags =
    (options.unboundedAnalysis === true ? 1 : 0) |
    (options.jsConvert === true ? 2 : 0) |
    (options.debugSpans === true ? 4 : 0) |
    (options.throwTraces === true ? 8 : 0) |
    (options.operationRanges === true ? 16 : 0) |
    (options.linearAllocation === true ? 32 : 0) |
    (options.generationalBarriers === true ? 64 : 0) |
    (options.trustedExecutableCode === true ? 128 : 0);
  const optionFlags2 =
    (options.pageAlignedCode === true ? 1 : 0) |
    (options.forceFarReach === true ? 2 : 0) |
    (options.farAddresses === false ? 4 : 0) |
    (options.closedRoots !== undefined ? 8 : 0) |
    (options.workerFunctions !== undefined ? 16 : 0) |
    (options.fastEmission === true ? 32 : 0);
  writeByte(writer, optionFlags);
  writeByte(writer, optionFlags2);
  if (options.closedRoots !== undefined)
    writeNumberList(writer, options.closedRoots);
  if (options.workerFunctions !== undefined) {
    const names: string[] = [];
    for (const name of options.workerFunctions) names.push(name);
    writeUnsigned(writer, names.length);
    for (const name of names) {
      if (name === undefined) throw "worker function name invariant";
      writeString(writer, name);
    }
  }
  writeUnsigned(writer, payload.ranges.length);
  for (const range of payload.ranges) {
    if (range === undefined) throw "worker range invariant";
    writeUnsigned(writer, range.first);
    writeUnsigned(writer, range.end);
  }
  return writtenBytes(writer);
}

export function decodeInitMessage(bytes: Uint8Array): WorkerInitPayload {
  const reader = createByteReader(bytes);
  const tag = readByte(reader);
  if (tag !== messageInitTag) throw "unexpected worker init message";
  const wireBase = readUint64Number(reader);
  const preparationBytes = readUnsigned(reader);
  const bodyBytes = readUnsigned(reader);
  const targetOs: "darwin" | "linux" =
    readByte(reader) === 1 ? "linux" : "darwin";
  const optionFlags = readByte(reader);
  const optionFlags2 = readByte(reader);
  const closedRoots =
    (optionFlags2 & 8) !== 0 ? readNumberList(reader) : undefined;
  let workerFunctions: ReadonlySet<string> | undefined;
  if ((optionFlags2 & 16) !== 0) {
    const set = new Set<string>();
    const count = readUnsigned(reader);
    for (let index = 0; index < count; index++) set.add(readString(reader));
    workerFunctions = set;
  }
  const rangeCount = readUnsigned(reader);
  const ranges: EmissionRange[] = [];
  for (let index = 0; index < rangeCount; index++)
    ranges.push({ first: readUnsigned(reader), end: readUnsigned(reader) });
  const options: EmissionOptions = {
    maxByteLength: Number.MAX_SAFE_INTEGER,
    hostABI:
      targetOs === "linux"
        ? linuxAArch64Target.hostABI
        : darwinAArch64Target.hostABI,
    unboundedAnalysis: (optionFlags & 1) !== 0,
    jsConvert: (optionFlags & 2) !== 0,
    debugSpans: (optionFlags & 4) !== 0,
    throwTraces: (optionFlags & 8) !== 0,
    operationRanges: (optionFlags & 16) !== 0,
    linearAllocation: (optionFlags & 32) !== 0,
    generationalBarriers: (optionFlags & 64) !== 0,
    trustedExecutableCode: (optionFlags & 128) !== 0,
    pageAlignedCode: (optionFlags2 & 1) !== 0,
    forceFarReach: (optionFlags2 & 2) !== 0 ? true : undefined,
    farAddresses: (optionFlags2 & 4) !== 0 ? false : undefined,
    ...(closedRoots === undefined ? {} : { closedRoots }),
    ...(workerFunctions === undefined ? {} : { workerFunctions }),
    ...((optionFlags2 & 32) !== 0 ? { fastEmission: true } : {}),
  };
  return {
    wireBase,
    preparationBytes,
    bodyBytes,
    targetOs,
    options,
    ranges,
  };
}

export function encodeJobMessage(payload: WorkerJobPayload): Uint8Array {
  const writer = createByteWriter(64);
  writeByte(writer, messageJobTag);
  writeUnsigned(writer, payload.rangeIndex);
  writeForms(writer, payload.forms);
  return writtenBytes(writer);
}

export function decodeJobMessage(bytes: Uint8Array): WorkerJobPayload {
  const reader = createByteReader(bytes);
  const tag = readByte(reader);
  if (tag !== messageJobTag) throw "unexpected worker job message";
  const rangeIndex = readUnsigned(reader);
  const forms = readForms(reader);
  return { rangeIndex, forms };
}

export function encodeReplyHeader(
  rangeIndex: number,
  forms: FragmentForms,
  packetByteLength: number,
): Uint8Array {
  const writer = createByteWriter(64);
  writeByte(writer, messageReplyTag);
  writeUnsigned(writer, rangeIndex);
  writeForms(writer, forms);
  writeUnsigned(writer, packetByteLength);
  return writtenBytes(writer);
}

export function decodeReplyHeader(bytes: Uint8Array): WorkerReplyHeader {
  const reader = createByteReader(bytes);
  const tag = readByte(reader);
  if (tag !== messageReplyTag) throw "unexpected worker reply message";
  const rangeIndex = readUnsigned(reader);
  const forms = readForms(reader);
  const packetByteLength = readUnsigned(reader);
  return {
    rangeIndex,
    forms,
    packetOffset: reader.offset,
    packetByteLength,
  };
}

export function encodeErrorMessage(
  rangeIndex: number,
  message: string,
): Uint8Array {
  const text = new TextEncoder().encode(message);
  const writer = createByteWriter(16 + text.length);
  writeByte(writer, messageErrorTag);
  writeUnsigned(writer, rangeIndex < 0 ? 0 : rangeIndex + 1);
  writeUnsigned(writer, text.length);
  const header = writtenBytes(writer);
  const full = new Uint8Array(header.length + text.length);
  full.set(header, 0);
  full.set(text, header.length);
  return full;
}

export function decodeErrorMessage(bytes: Uint8Array): {
  readonly rangeIndex: number;
  readonly message: string;
} {
  const reader = createByteReader(bytes);
  const tag = readByte(reader);
  if (tag !== messageErrorTag) throw "unexpected worker error message";
  const encodedIndex = readUnsigned(reader);
  const length = readUnsigned(reader);
  const slice = bytes.subarray(reader.offset, reader.offset + length);
  return {
    rangeIndex: encodedIndex === 0 ? -1 : encodedIndex - 1,
    message: new TextDecoder("utf-8").decode(slice),
  };
}

export function encodeCohortInitMessage(
  payload: WorkerCohortInitPayload,
): Uint8Array {
  const seedIndices = payload.seedIndices;
  const writer = createByteWriter(
    128 +
      payload.ranges.length * 8 +
      (seedIndices === undefined ? 0 : seedIndices.length * 4),
  );
  writeByte(writer, messageCohortInitTag);
  writeUint64Number(writer, payload.wireBase);
  writeUnsigned(writer, payload.headerBytes);
  writeUnsigned(writer, payload.bodyBytes);
  writeUnsigned(writer, payload.passCode);
  writeUnsigned(writer, payload.ranges.length);
  for (const range of payload.ranges) {
    if (range === undefined) throw "cohort range invariant";
    writeUnsigned(writer, range.first);
    writeUnsigned(writer, range.end);
  }
  if (payload.passCode === cohortPassFinalLocalBatch)
    writeNumberList(writer, seedIndices ?? []);
  else if (payload.passCode === cohortPassSelectedLocalCleanup)
    writeUnsigned(writer, payload.effectsBytes ?? 0);
  return writtenBytes(writer);
}

export function decodeCohortInitMessage(
  bytes: Uint8Array,
): WorkerCohortInitPayload {
  const reader = createByteReader(bytes);
  if (readByte(reader) !== messageCohortInitTag)
    throw "unexpected worker cohort init message";
  const wireBase = readUint64Number(reader);
  const headerBytes = readUnsigned(reader);
  const bodyBytes = readUnsigned(reader);
  const passCode = readUnsigned(reader);
  const rangeCount = readUnsigned(reader);
  const ranges: CohortRange[] = [];
  for (let i = 0; i < rangeCount; i++)
    ranges.push({ first: readUnsigned(reader), end: readUnsigned(reader) });
  if (passCode === cohortPassFinalLocalBatch) {
    const seedIndices = readNumberList(reader);
    return { wireBase, headerBytes, bodyBytes, passCode, ranges, seedIndices };
  }
  if (passCode === cohortPassSelectedLocalCleanup) {
    const effectsBytes = readUnsigned(reader);
    return {
      wireBase,
      headerBytes,
      bodyBytes,
      passCode,
      ranges,
      effectsBytes,
    };
  }
  return { wireBase, headerBytes, bodyBytes, passCode, ranges };
}

/** Write a readonly transitive effect table as little-endian uint32 bytes
 * into `target` starting at `offset` (4 * effects.length bytes). */
export function writeEffectTableBytes(
  target: Uint8Array,
  offset: number,
  effects: Uint32Array,
): void {
  let cursor = offset;
  for (let i = 0; i < effects.length; i++) {
    const value = effects[i] ?? 0;
    target[cursor++] = value & 0xff;
    target[cursor++] = (value >>> 8) & 0xff;
    target[cursor++] = (value >>> 16) & 0xff;
    target[cursor++] = (value >>> 24) & 0xff;
  }
}

/** Read a little-endian uint32 effect table from immutable shared wire bytes. */
export function readEffectTableBytes(bytes: Uint8Array): Uint32Array {
  if ((bytes.length & 3) !== 0) throw "invalid effect table byte length";
  const count = bytes.length >>> 2;
  const table = new Uint32Array(count);
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const b0 = bytes[cursor++] ?? 0;
    const b1 = bytes[cursor++] ?? 0;
    const b2 = bytes[cursor++] ?? 0;
    const b3 = bytes[cursor++] ?? 0;
    table[i] = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }
  return table;
}

export function encodeCohortJobMessage(
  payload: WorkerCohortJobPayload,
): Uint8Array {
  const writer = createByteWriter(16);
  writeByte(writer, messageCohortJobTag);
  writeUnsigned(writer, payload.rangeIndex);
  return writtenBytes(writer);
}

export function decodeCohortJobMessage(
  bytes: Uint8Array,
): WorkerCohortJobPayload {
  const reader = createByteReader(bytes);
  if (readByte(reader) !== messageCohortJobTag)
    throw "unexpected worker cohort job message";
  return { rangeIndex: readUnsigned(reader) };
}

export function encodeCohortReplyHeader(
  rangeIndex: number,
  replyByteLength: number,
): Uint8Array {
  const writer = createByteWriter(24);
  writeByte(writer, messageCohortReplyTag);
  writeUnsigned(writer, rangeIndex);
  writeUnsigned(writer, replyByteLength);
  return writtenBytes(writer);
}

export function decodeCohortReplyHeader(
  bytes: Uint8Array,
): WorkerCohortReplyHeader {
  const reader = createByteReader(bytes);
  if (readByte(reader) !== messageCohortReplyTag)
    throw "unexpected worker cohort reply message";
  const rangeIndex = readUnsigned(reader);
  const replyByteLength = readUnsigned(reader);
  return {
    rangeIndex,
    replyOffset: reader.offset,
    replyByteLength,
  };
}

export interface WorkerLowerInitPayload {
  readonly wireBase: number;
  readonly sharedBytes: number;
  readonly bodyBytes: number;
  readonly offsetsBytes: number;
  readonly ranges: readonly CohortRange[];
}

export interface WorkerLowerJobPayload {
  readonly rangeIndex: number;
}

export interface WorkerLowerReplyHeader {
  readonly rangeIndex: number;
  readonly replyOffset: number;
  readonly replyByteLength: number;
}

export function encodeLowerInitMessage(
  payload: WorkerLowerInitPayload,
): Uint8Array {
  const writer = createByteWriter(64 + payload.ranges.length * 8);
  writeByte(writer, messageLowerInitTag);
  writeUint64Number(writer, payload.wireBase);
  writeUnsigned(writer, payload.sharedBytes);
  writeUnsigned(writer, payload.bodyBytes);
  writeUnsigned(writer, payload.offsetsBytes);
  writeUnsigned(writer, payload.ranges.length);
  for (const range of payload.ranges) {
    if (range === undefined) throw "lower range invariant";
    writeUnsigned(writer, range.first);
    writeUnsigned(writer, range.end);
  }
  return writtenBytes(writer);
}

export function decodeLowerInitMessage(
  bytes: Uint8Array,
): WorkerLowerInitPayload {
  const reader = createByteReader(bytes);
  if (readByte(reader) !== messageLowerInitTag)
    throw "unexpected worker lower init message";
  const wireBase = readUint64Number(reader);
  const sharedBytes = readUnsigned(reader);
  const bodyBytes = readUnsigned(reader);
  const offsetsBytes = readUnsigned(reader);
  const rangeCount = readUnsigned(reader);
  const ranges: CohortRange[] = [];
  for (let i = 0; i < rangeCount; i++)
    ranges.push({ first: readUnsigned(reader), end: readUnsigned(reader) });
  return { wireBase, sharedBytes, bodyBytes, offsetsBytes, ranges };
}

export function encodeLowerJobMessage(
  payload: WorkerLowerJobPayload,
): Uint8Array {
  const writer = createByteWriter(16);
  writeByte(writer, messageLowerJobTag);
  writeUnsigned(writer, payload.rangeIndex);
  return writtenBytes(writer);
}

export function decodeLowerJobMessage(
  bytes: Uint8Array,
): WorkerLowerJobPayload {
  const reader = createByteReader(bytes);
  if (readByte(reader) !== messageLowerJobTag)
    throw "unexpected worker lower job message";
  return { rangeIndex: readUnsigned(reader) };
}

export function encodeLowerReplyHeader(
  rangeIndex: number,
  replyByteLength: number,
): Uint8Array {
  const writer = createByteWriter(24);
  writeByte(writer, messageLowerReplyTag);
  writeUnsigned(writer, rangeIndex);
  writeUnsigned(writer, replyByteLength);
  return writtenBytes(writer);
}

export function decodeLowerReplyHeader(
  bytes: Uint8Array,
): WorkerLowerReplyHeader {
  const reader = createByteReader(bytes);
  if (readByte(reader) !== messageLowerReplyTag)
    throw "unexpected worker lower reply message";
  const rangeIndex = readUnsigned(reader);
  const replyByteLength = readUnsigned(reader);
  return {
    rangeIndex,
    replyOffset: reader.offset,
    replyByteLength,
  };
}
