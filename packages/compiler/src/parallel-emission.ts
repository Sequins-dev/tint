import {
  openFragmentActor,
  type Emission,
  type EmissionRange,
  type FragmentForms,
  type FragmentReply,
  type PreparedEmissionAttempt,
} from "@tint/codegen/aarch64/scalar";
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
  reuseUnionReads,
  runArraySelectionLocalBatch,
  runFinalLocalBatch,
  runFunctionLocalCleanup,
  unboundedWork,
  type FunctionCohortExecutor,
  type FunctionCohortRequest,
  type FunctionCohortResult,
  type FunctionCohortStageResult,
} from "@tint/ir/optimization";
import {
  functionHeader,
  summarizeEffects,
  type FunctionIR,
  type ModuleIR,
} from "@tint/ir/scalar";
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
  type CohortBatchKernelResult,
  type CohortKernelResult,
  type CohortRange,
  type OpenedFunctionCohort,
  type PackedCohortGeneration,
  type PackedFunctionCohort,
} from "@tint/ir/storage";
import {
  decodePreparedLoweringRangeReply,
  encodePreparedLoweringRangeReply,
  openPreparedLoweringCohort,
  type OpenedPreparedLoweringCohort,
  type PreparedLoweringRequest,
  type PreparedLoweringResult,
} from "@tint/ts-native/scalar";
import { createReactorEventLoop } from "@tint/native-runtime/event-loop";
import { monotonicMilliseconds } from "@tint/native-runtime/intrinsics/clock";
import {
  collectGarbage,
  memoryPageBytes,
} from "@tint/native-runtime/intrinsics/memory";
import {
  nativeSharedMemoryHost,
  nativeWaiterParkingHost,
} from "@tint/native-runtime/shared-blocks";
import {
  createNativeMessagePorts,
  nativeAgentPacketHeader,
  nativePacketMemory,
  runNativeWorker,
  startNativeWorker,
  type NativeAgentPacketEntry,
  type NativeMessagePort,
  type NativeMessagePortGrant,
  type NativePacketMemory,
  type NativeWorkerLifecycle,
  type NativeWorkerTurnControl,
} from "@tint/native-runtime/workers";
import type { FileHost } from "@tint/platform/files/service";
import { createParallelPlatformHost } from "@tint/platform/parallel-host";
import {
  buildMacOSProgram,
  openPreparedMacOSBuild,
  type BuildRequest,
  type BuildResult,
} from "./build.ts";
import { createFileSpillBackend } from "./spill-files.ts";
import {
  admitEmissionWorkers,
  cohortPassArraySelectionLocalBatch,
  cohortPassFinalLocalBatch,
  cohortPassReuseUnionReads,
  cohortPassSelectedLocalCleanup,
  cohortPassSSAConstants,
  cohortSerialOversizedBodyBytesForPass,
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
  defaultCohortSingleJobBodyBytes,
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
  messageCohortInitTag,
  messageCohortJobTag,
  messageCohortReplyTag,
  messageErrorTag,
  messageInitTag,
  messageJobTag,
  messageLowerInitTag,
  messageLowerJobTag,
  messageLowerReplyTag,
  messageReadyTag,
  messageReplyTag,
  messageShutdownTag,
  minCohortTotalWeight,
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
  type CohortBatchBudgetReplay,
} from "./parallel-policy.ts";

import type { ParallelBuildOptions } from "./cli.ts";
export type { ParallelBuildOptions };

const fragmentWorkerModuleId = 1;
const MiB = 1048576;

function formatMiB(bytes: number): string {
  return String(Math.round((bytes / MiB) * 10) / 10) + " MiB";
}

function sendRaw(
  port: NativeMessagePort,
  packetMem: NativePacketMemory,
  payload: Uint8Array,
): boolean {
  const packet = port.allocate(payload.length);
  const view = packetMem.view(
    packet.base + nativeAgentPacketHeader,
    payload.length,
  );
  view.set(payload, 0);
  const sent = port.send(packet, payload.length);
  if (!sent) port.release(packet);
  return sent;
}

function sendTwoPart(
  port: NativeMessagePort,
  packetMem: NativePacketMemory,
  header: Uint8Array,
  body: Uint8Array,
): boolean {
  const total = header.length + body.length;
  const packet = port.allocate(total);
  const view = packetMem.view(packet.base + nativeAgentPacketHeader, total);
  view.set(header, 0);
  view.set(body, header.length);
  const sent = port.send(packet, total);
  if (!sent) port.release(packet);
  return sent;
}

function sendSingleByte(
  port: NativeMessagePort,
  packetMem: NativePacketMemory,
  tag: number,
): boolean {
  const bytes = new Uint8Array(1);
  bytes[0] = tag;
  return sendRaw(port, packetMem, bytes);
}

/** Worker isolate entrypoint dispatched from `mainThreaded` when the native
 * startup argument is a tagged worker startup record. */
export function runFragmentWorker(argument: number): number {
  const platform = createParallelPlatformHost();
  if (platform === undefined) return 70;
  const loop = createReactorEventLoop({
    createReactor: () => platform.createReactor(),
    drainMicrotasks: (): void => {},
    now: (): number => monotonicMilliseconds(),
    onWake: (): void => {},
  });
  const memory = nativeSharedMemoryHost(),
    parking = nativeWaiterParkingHost(),
    threads = platform.createWorkerThreadHost(),
    packetMem = nativePacketMemory();
  const ports = createNativeMessagePorts(
    memory,
    parking,
    threads,
    loop,
    (_entry: NativeAgentPacketEntry): void => {},
  );
  try {
    return runNativeWorker(
      memory,
      parking,
      argument,
      (
        moduleId: number,
        _threadId: number,
        control: NativeWorkerTurnControl,
      ): number => {
        if (moduleId !== fragmentWorkerModuleId) return 70;
        const claimed = control.claimParentPort(ports);
        if (claimed === undefined) return 70;
        const endpoint: NativeMessagePort = claimed;
        let actor:
          | ((
              forms: FragmentForms,
              range: EmissionRange,
            ) => FragmentReply | undefined)
          | undefined;
        let ranges: readonly EmissionRange[] = [];
        let cohort: OpenedFunctionCohort | undefined;
        let cohortPass = 0;
        let cohortRanges: readonly CohortRange[] = [];
        let cohortSeedFlags: Uint8Array | undefined;
        let cohortEffects: Uint32Array | undefined;
        let lowerCohort: OpenedPreparedLoweringCohort | undefined;
        let lowerRanges: readonly CohortRange[] = [];
        let shuttingDown = false;
        function shutdown(): void {
          if (shuttingDown) return;
          shuttingDown = true;
          actor = undefined;
          ranges = [];
          cohort = undefined;
          cohortPass = 0;
          cohortRanges = [];
          cohortSeedFlags = undefined;
          cohortEffects = undefined;
          lowerCohort = undefined;
          lowerRanges = [];
          endpoint.close();
        }
        endpoint.watch(
          (entry: NativeAgentPacketEntry): void => {
            let released = false;
            function releaseEntry(): void {
              if (released) return;
              released = true;
              endpoint.release(entry.packet);
            }
            try {
              const payload = packetMem.view(
                entry.packet.base + nativeAgentPacketHeader,
                entry.used,
              );
              const tag = payload[0] ?? 0;
              if (tag === messageShutdownTag) {
                releaseEntry();
                shutdown();
                return;
              }
              if (tag === messageInitTag) {
                const init = decodeInitMessage(payload);
                releaseEntry();
                const preparation = packetMem.view(
                  init.wireBase,
                  init.preparationBytes,
                );
                const bodies = packetMem.view(
                  init.wireBase + init.preparationBytes,
                  init.bodyBytes,
                );
                ranges = init.ranges;
                actor = openFragmentActor(
                  { preparation, bodies },
                  init.options,
                );
                if (!sendSingleByte(endpoint, packetMem, messageReadyTag))
                  shutdown();
                return;
              }
              if (tag === messageCohortInitTag) {
                const init = decodeCohortInitMessage(payload);
                releaseEntry();
                const header = packetMem.view(init.wireBase, init.headerBytes);
                const bodies = packetMem.view(
                  init.wireBase + init.headerBytes,
                  init.bodyBytes,
                );
                const openedCohort = openFunctionCohort(header, bodies);
                cohort = openedCohort;
                cohortPass = init.passCode;
                cohortRanges = init.ranges;
                if (init.passCode === cohortPassFinalLocalBatch) {
                  const flags = new Uint8Array(openedCohort.selectedIds.length);
                  const seeds = init.seedIndices;
                  if (seeds !== undefined) {
                    for (const idx of seeds)
                      if (idx !== undefined && idx >= 0 && idx < flags.length)
                        flags[idx] = 1;
                  }
                  cohortSeedFlags = flags;
                  cohortEffects = undefined;
                } else if (init.passCode === cohortPassSelectedLocalCleanup) {
                  cohortSeedFlags = undefined;
                  const effectsBytes = init.effectsBytes ?? 0;
                  if (effectsBytes > 0) {
                    const effectsView = packetMem.view(
                      init.wireBase + init.headerBytes + init.bodyBytes,
                      effectsBytes,
                    );
                    cohortEffects = readEffectTableBytes(effectsView);
                  } else cohortEffects = undefined;
                } else {
                  cohortSeedFlags = undefined;
                  cohortEffects = undefined;
                }
                if (!sendSingleByte(endpoint, packetMem, messageReadyTag))
                  shutdown();
                return;
              }
              if (tag === messageCohortJobTag) {
                const job = decodeCohortJobMessage(payload);
                releaseEntry();
                const opened = cohort;
                const range = cohortRanges[job.rangeIndex];
                if (
                  opened === undefined ||
                  range === undefined ||
                  (cohortPass !== cohortPassSSAConstants &&
                    cohortPass !== cohortPassReuseUnionReads &&
                    cohortPass !== cohortPassFinalLocalBatch &&
                    cohortPass !== cohortPassArraySelectionLocalBatch &&
                    cohortPass !== cohortPassSelectedLocalCleanup)
                ) {
                  sendRaw(
                    endpoint,
                    packetMem,
                    encodeErrorMessage(
                      job.rangeIndex,
                      "worker received cohort job before init",
                    ),
                  );
                  shutdown();
                  return;
                }
                const passCode = cohortPass;
                const seedFlags = cohortSeedFlags;
                const effects = cohortEffects;
                let replyBytes: Uint8Array;
                try {
                  if (passCode === cohortPassFinalLocalBatch) {
                    replyBytes = encodeCohortBatchRangeReply(
                      range,
                      opened,
                      finalLocalBatchStageCount,
                      (
                        fn: FunctionIR,
                        selectedIndex: number,
                      ): CohortBatchKernelResult | undefined =>
                        runFinalLocalBatch(
                          fn,
                          seedFlags !== undefined &&
                            seedFlags[selectedIndex] === 1,
                          unboundedWork,
                        ),
                    );
                  } else if (passCode === cohortPassArraySelectionLocalBatch) {
                    replyBytes = encodeCohortBatchRangeReply(
                      range,
                      opened,
                      arraySelectionLocalBatchStageCount,
                      (
                        fn: FunctionIR,
                        _selectedIndex: number,
                      ): CohortBatchKernelResult | undefined =>
                        runArraySelectionLocalBatch(fn, unboundedWork),
                    );
                  } else {
                    replyBytes = encodeCohortRangeReply(
                      range,
                      opened,
                      (fn: FunctionIR): CohortKernelResult | undefined =>
                        passCode === cohortPassSelectedLocalCleanup
                          ? runFunctionLocalCleanup(fn, unboundedWork, effects)
                          : passCode === cohortPassReuseUnionReads
                            ? reuseUnionReads(fn, unboundedWork)
                            : foldSSAConstants(fn, unboundedWork),
                    );
                  }
                } catch (error) {
                  const message =
                    typeof error === "string"
                      ? error
                      : "worker cohort kernel threw an exception";
                  sendRaw(
                    endpoint,
                    packetMem,
                    encodeErrorMessage(job.rangeIndex, message),
                  );
                  shutdown();
                  return;
                }
                const header = encodeCohortReplyHeader(
                  job.rangeIndex,
                  replyBytes.length,
                );
                if (!sendTwoPart(endpoint, packetMem, header, replyBytes))
                  shutdown();
                return;
              }
              if (tag === messageLowerInitTag) {
                const init = decodeLowerInitMessage(payload);
                releaseEntry();
                const sharedView = packetMem.view(
                  init.wireBase,
                  init.sharedBytes,
                );
                const bodyView = packetMem.view(
                  init.wireBase + init.sharedBytes,
                  init.bodyBytes,
                );
                const offsetsView = packetMem.view(
                  init.wireBase + init.sharedBytes + init.bodyBytes,
                  init.offsetsBytes,
                );
                const offsets = readEffectTableBytes(offsetsView);
                lowerCohort = openPreparedLoweringCohort(
                  sharedView,
                  bodyView,
                  offsets,
                );
                lowerRanges = init.ranges;
                if (!sendSingleByte(endpoint, packetMem, messageReadyTag))
                  shutdown();
                return;
              }
              if (tag === messageLowerJobTag) {
                const job = decodeLowerJobMessage(payload);
                releaseEntry();
                const openedLower = lowerCohort;
                const range = lowerRanges[job.rangeIndex];
                if (openedLower === undefined || range === undefined) {
                  sendRaw(
                    endpoint,
                    packetMem,
                    encodeErrorMessage(
                      job.rangeIndex,
                      "worker received lowering job before init",
                    ),
                  );
                  shutdown();
                  return;
                }
                let replyBytes: Uint8Array;
                try {
                  replyBytes = encodePreparedLoweringRangeReply(
                    range.first,
                    range.end,
                    openedLower,
                  );
                } catch (error) {
                  const message =
                    typeof error === "string"
                      ? error
                      : "worker lowering kernel threw an exception";
                  sendRaw(
                    endpoint,
                    packetMem,
                    encodeErrorMessage(job.rangeIndex, message),
                  );
                  shutdown();
                  return;
                }
                const header = encodeLowerReplyHeader(
                  job.rangeIndex,
                  replyBytes.length,
                );
                if (!sendTwoPart(endpoint, packetMem, header, replyBytes))
                  shutdown();
                return;
              }
              if (tag === messageJobTag) {
                const job = decodeJobMessage(payload);
                releaseEntry();
                const run = actor;
                const range = ranges[job.rangeIndex];
                if (run === undefined || range === undefined) {
                  sendRaw(
                    endpoint,
                    packetMem,
                    encodeErrorMessage(
                      job.rangeIndex,
                      "worker received job before init",
                    ),
                  );
                  shutdown();
                  return;
                }
                let reply: FragmentReply | undefined;
                try {
                  reply = run(job.forms, range);
                } catch (error) {
                  const message =
                    typeof error === "string"
                      ? error
                      : typeof error === "function"
                        ? "worker actor out of memory"
                        : error instanceof Error
                          ? error.message
                          : "worker actor threw an exception";
                  sendRaw(
                    endpoint,
                    packetMem,
                    encodeErrorMessage(job.rangeIndex, message),
                  );
                  shutdown();
                  return;
                }
                if (reply === undefined) {
                  sendRaw(
                    endpoint,
                    packetMem,
                    encodeErrorMessage(
                      job.rangeIndex,
                      "fragment actor returned undefined",
                    ),
                  );
                  shutdown();
                  return;
                }
                const header = encodeReplyHeader(
                  job.rangeIndex,
                  reply.forms,
                  reply.bytes.length,
                );
                if (!sendTwoPart(endpoint, packetMem, header, reply.bytes))
                  shutdown();
                return;
              }
              releaseEntry();
              sendRaw(
                endpoint,
                packetMem,
                encodeErrorMessage(-1, "unknown worker message tag"),
              );
              shutdown();
            } catch (error) {
              releaseEntry();
              const message =
                typeof error === "string"
                  ? error
                  : typeof error === "function"
                    ? "worker message dispatch out of memory"
                    : error instanceof Error
                      ? error.message
                      : "worker message dispatch failed";
              try {
                sendRaw(endpoint, packetMem, encodeErrorMessage(-1, message));
              } catch (_sendErr) {
                // Best-effort error report before shutting down the lane.
              }
              shutdown();
            }
          },
          (): void => {
            shutdown();
          },
        );
        try {
          loop.loop.run("callback");
        } finally {
          shutdown();
        }
        return 0;
      },
    );
  } finally {
    loop.close();
  }
}

interface WorkerLane {
  readonly id: number;
  readonly port: NativeMessagePort;
  readonly lifecycle: NativeWorkerLifecycle;
  ready: boolean;
  assigned: number;
  credit: number;
  startedAt: number;
  closed: boolean;
  exited: boolean;
}

/** Execute one prepared fragment emission using native worker isolates, a
 * single immutable OS-mapped wire generation, credit-bounded result spilling,
 * and strict worker join + wire release before placement, retry, or fallback. */
export function buildParallelMacOSProgram(
  request: BuildRequest,
  options: ParallelBuildOptions,
): BuildResult {
  const platform = createParallelPlatformHost();
  if (platform === undefined)
    return {
      ok: false,
      error: {
        stage: "parallel",
        message: "parallel worker emission is unavailable on this host target",
      },
    };
  const target = request.target;
  if (target !== undefined && target.arch !== "aarch64")
    return {
      ok: false,
      error: {
        stage: "parallel",
        message: "parallel worker emission supports only AArch64 targets",
      },
    };
  const targetOs: "darwin" | "linux" =
    target !== undefined && target.os === "linux" ? "linux" : "darwin";
  const report = options.report;
  const reportStats = options.reportStats;
  const memoryBudgetBytes = options.memoryBudgetBytes;
  if (
    memoryBudgetBytes !== undefined &&
    memoryBudgetBytes <
      minimumWorkerAdmissionBudgetBytes(options.workerHeapBytes)
  ) {
    const rss = platform.residentSetBytes();
    const admission = admitEmissionWorkers({
      requestedWorkers: options.workers,
      rangeCount: 2,
      coordinatorRssBytes: rss,
      wireBytes: 0,
      workerHeapBytes: options.workerHeapBytes,
      workerStackBytes: defaultWorkerStackBytes,
      resultCreditBytes: defaultResultCreditBytes,
      memoryBudgetBytes,
    });
    if (reportStats)
      report(
        "parallel-emission: wire=0 MiB ranges=0 after-seal=0 MiB after-gc=" +
          formatMiB(rss) +
          " admitted=0/" +
          String(options.workers) +
          " (" +
          admission.reason +
          ") worker-heap=" +
          formatMiB(options.workerHeapBytes),
      );
    return buildMacOSProgram(request);
  }
  const host: FileHost<number> = options.host;
  const packetSpill = createFileSpillBackend(
    host,
    options.spillDirectory + "/tint-packets",
  );
  const memory = nativeSharedMemoryHost(),
    parking = nativeWaiterParkingHost(),
    threads = platform.createWorkerThreadHost(),
    packetMem = nativePacketMemory();
  const page = Math.max(4096, memoryPageBytes());
  let afterSealRss = 0;
  let wireBase = 0,
    wireReservation = 0,
    wireSegment: number | undefined;
  function unmapWire(): void {
    if (wireBase === 0) return;
    const base = wireBase,
      length = wireReservation;
    wireBase = 0;
    wireReservation = 0;
    memory.unmapMemory(base, length);
  }
  function releaseWireSpill(): void {
    const segment = wireSegment;
    if (segment === undefined) return;
    wireSegment = undefined;
    packetSpill.release(segment);
  }
  const hostPlatform = platform;
  let ssaCohortOccurrence = 0;
  let unionReadsCohortOccurrence = 0;
  let arrayBatchCohortOccurrence = 0;
  let cleanupCohortOccurrence = 0;
  let finalBatchCohortOccurrence = 0;
  let cohortThreadBase = 1;
  function unionReadsWeight(fn: FunctionIR): number {
    let blocks = 0,
      recordOps = 0;
    for (const block of fn.blocks) {
      if (block === undefined) continue;
      blocks++;
      const term = block.terminator;
      if (
        (term.kind === "record" || term.kind === "record-cell") &&
        (term.operation === "read" || term.operation === "write")
      )
        recordOps++;
    }
    const raw = 1 + blocks + recordOps * (16 + Math.min(recordOps, 1024));
    return raw > 2147483647 ? 2147483647 : raw;
  }
  let lastCohortWorkerCommitted = false;
  let lastCohortPassLabel = "";
  function runFunctionCohortBody(
    cohortRequest: FunctionCohortRequest,
  ): FunctionCohortResult | undefined {
    const isUnionReads = cohortRequest.pass === "reuse-union-reads";
    const isArrayBatch = cohortRequest.pass === "array-selection-local-batch";
    const isSelectedCleanup = cohortRequest.pass === "selected-local-cleanup";
    const isFinalBatch = cohortRequest.pass === "final-local-batch";
    const isBatch = isFinalBatch || isArrayBatch;
    if (
      !isUnionReads &&
      !isSelectedCleanup &&
      !isBatch &&
      cohortRequest.pass !== "ssa-constants"
    )
      return undefined;
    const passCode = isFinalBatch
      ? cohortPassFinalLocalBatch
      : isArrayBatch
        ? cohortPassArraySelectionLocalBatch
        : isSelectedCleanup
          ? cohortPassSelectedLocalCleanup
          : isUnionReads
            ? cohortPassReuseUnionReads
            : cohortPassSSAConstants;
    let initialFunctions: readonly FunctionIR[] | undefined =
      cohortRequest.version.module.functions;
    const moduleFunctionCount = initialFunctions.length;
    const selected = cohortRequest.selected;
    const effectiveSelected: Uint8Array | undefined = isSelectedCleanup
      ? new Uint8Array(moduleFunctionCount)
      : selected;
    let selectedCount = 0,
      preWeight = 0;
    for (let id = 0; id < moduleFunctionCount; id++) {
      if (selected !== undefined && selected[id] !== 1) continue;
      const fn = initialFunctions[id];
      if (fn === undefined) continue;
      if (isSelectedCleanup && fn.import === true) continue;
      if (isSelectedCleanup && effectiveSelected !== undefined)
        effectiveSelected[id] = 1;
      selectedCount++;
      preWeight += 1;
      for (const block of fn.blocks)
        if (block !== undefined) preWeight += 1 + block.instructions.length;
    }
    if (selectedCount <= 1 || preWeight < minCohortTotalWeight)
      return undefined;

    const occurrenceId = isFinalBatch
      ? ++finalBatchCohortOccurrence
      : isArrayBatch
        ? ++arrayBatchCohortOccurrence
        : isSelectedCleanup
          ? ++cleanupCohortOccurrence
          : isUnionReads
            ? ++unionReadsCohortOccurrence
            : ++ssaCohortOccurrence;
    const passLabel = cohortRequest.pass + "#" + String(occurrenceId);
    lastCohortPassLabel = passLabel;
    const entryRss = hostPlatform.residentSetBytes();
    let prePackGcMs = 0;
    let afterPrePackGcRss = entryRss;
    const prePackGc = shouldCollectBeforeCohortPack({
      passCode,
      requestedWorkers: options.workers,
      selectedCount,
      moduleFunctionCount,
      entryRssBytes: entryRss,
      workerHeapBytes: options.workerHeapBytes,
      memoryBudgetBytes,
    });
    if (prePackGc) {
      const tPrePackGcStart = monotonicMilliseconds();
      collectGarbage();
      prePackGcMs = monotonicMilliseconds() - tPrePackGcStart;
      afterPrePackGcRss = hostPlatform.residentSetBytes();
    }
    const tStart = monotonicMilliseconds();
    const retained: (FunctionIR | undefined)[] = [];
    let headers: FunctionIR[] | undefined = isSelectedCleanup ? [] : undefined;
    for (let id = 0; id < moduleFunctionCount; id++) {
      const fn = initialFunctions[id];
      retained.push(fn);
      if (headers !== undefined && fn !== undefined)
        headers.push(functionHeader(fn));
    }
    initialFunctions = undefined;
    // Detach the coordinator's decoded body array before progressive packing.
    cohortRequest.version.module = {
      ...cohortRequest.version.module,
      functions: [],
    };
    let packed: PackedFunctionCohort | undefined;
    let unselectedIds: Uint32Array | undefined;
    let unselectedOffsets: Uint32Array | undefined;
    let unselectedBodiesMem: Uint8Array | undefined;
    let unselectedBytesLen = 0;
    let unselectedSpillSegment: number | undefined;
    let cleanupEffects: Uint32Array | undefined;
    let tEffectsStart = tStart;
    let tEffectsDone = tStart;
    let afterPackRss = 0;
    let afterEffectsRss = 0;
    if (isSelectedCleanup) {
      if (effectiveSelected === undefined)
        throw "cleanup selection mask invariant";
      const generation: PackedCohortGeneration = packCohortGeneration(
        retained,
        effectiveSelected,
        true,
      );
      packed = generation.cohort;
      unselectedIds = generation.unselectedIds;
      unselectedOffsets = generation.unselectedOffsets;
      unselectedBodiesMem = generation.unselectedBodies;
      unselectedBytesLen = generation.unselectedBodies.length;
      tEffectsStart = monotonicMilliseconds();
      afterPackRss = hostPlatform.residentSetBytes();
      const bodySource = createCohortGenerationBodySource(
        moduleFunctionCount,
        generation,
      );
      const headerList = headers ?? [];
      headers = undefined;
      cleanupEffects = summarizeEffects(
        { ...cohortRequest.version.module, functions: headerList },
        cohortRequest.maxInstructions - cohortRequest.spent,
        bodySource,
      );
      tEffectsDone = monotonicMilliseconds();
      afterEffectsRss = hostPlatform.residentSetBytes();
    } else {
      packed = packFunctionCohort(
        retained,
        effectiveSelected,
        true,
        isUnionReads ? unionReadsWeight : undefined,
      );
      afterPackRss = hostPlatform.residentSetBytes();
    }
    const tPackDone = isSelectedCleanup
      ? tEffectsStart
      : monotonicMilliseconds();
    const headerLen = packed.header.length;
    const bodyLen = packed.bodies.length;
    const effectsBytes =
      isSelectedCleanup && cleanupEffects !== undefined
        ? cleanupEffects.length * 4
        : 0;
    const cohortWireLen = headerLen + bodyLen + effectsBytes;
    const cohortWireRes = Math.ceil(Math.max(1, cohortWireLen) / page) * page;
    const selectedIds = packed.selectedIds;
    const offsets = packed.offsets;
    const weights = packed.weights;
    const vocabulary = packed.vocabulary;

    const selectedIndexById = new Int32Array(moduleFunctionCount).fill(-1);
    for (let idx = 0; idx < selectedIds.length; idx++) {
      const id = selectedIds[idx];
      if (id !== undefined) selectedIndexById[id] = idx;
    }

    let cohortWireBase = 0;
    const spilledReplies: (number | undefined)[] = [];
    function unmapCohortWire(): void {
      if (cohortWireBase === 0) return;
      const base = cohortWireBase;
      cohortWireBase = 0;
      memory.unmapMemory(base, cohortWireRes);
    }
    function releaseUnselectedSpill(): void {
      const seg = unselectedSpillSegment;
      if (seg === undefined) return;
      unselectedSpillSegment = undefined;
      packetSpill.release(seg);
    }
    function releaseSpilledReplies(): void {
      for (let i = 0; i < spilledReplies.length; i++) {
        const seg = spilledReplies[i];
        if (seg !== undefined) {
          spilledReplies[i] = undefined;
          packetSpill.release(seg);
        }
      }
    }
    function restoreUnselectedInto(target: (FunctionIR | undefined)[]): void {
      const ids = unselectedIds;
      const unselOff = unselectedOffsets;
      if (ids === undefined || unselOff === undefined || ids.length === 0)
        return;
      let bytes = unselectedBodiesMem;
      unselectedBodiesMem = undefined;
      if (bytes === undefined) {
        const seg = unselectedSpillSegment;
        if (seg === undefined) throw "cohort unselected spill invariant";
        unselectedSpillSegment = undefined;
        bytes = packetSpill.read(seg);
        packetSpill.release(seg);
      }
      for (let idx = 0; idx < ids.length; idx++) {
        const id = ids[idx] ?? 0;
        const first = unselOff[idx * 2] ?? 0;
        const end = unselOff[idx * 2 + 1] ?? 0;
        target[id] = decodeFunction(bytes, first, end, vocabulary);
      }
    }
    function restoreModuleFromBytes(bodyBytes: Uint8Array): void {
      if (isSelectedCleanup) restoreUnselectedInto(retained);
      const restored: FunctionIR[] = [];
      for (let id = 0; id < moduleFunctionCount; id++) {
        const selIdx = selectedIndexById[id] ?? -1;
        if (selIdx < 0) {
          const kept = retained[id];
          if (kept === undefined) throw "cohort retained function invariant";
          restored.push(kept);
          retained[id] = undefined;
          continue;
        }
        const first = offsets[selIdx * 2] ?? 0;
        const end = offsets[selIdx * 2 + 1] ?? 0;
        restored.push(decodeFunction(bodyBytes, first, end, vocabulary));
      }
      cohortRequest.version.module = {
        ...cohortRequest.version.module,
        functions: restored,
      };
    }
    function runSerialFromBytes(bodyBytes: Uint8Array): FunctionCohortResult {
      const outFunctions: FunctionIR[] = [];
      const changedIds: number[] = [];
      let totalVisited = 0,
        totalRewritten = 0,
        totalSkipped = 0;
      for (let id = 0; id < moduleFunctionCount; id++) {
        const selIdx = selectedIndexById[id] ?? -1;
        if (selIdx < 0) {
          const kept = retained[id];
          if (kept === undefined) throw "cohort retained function invariant";
          outFunctions.push(kept);
          retained[id] = undefined;
          continue;
        }
        const first = offsets[selIdx * 2] ?? 0;
        const end = offsets[selIdx * 2 + 1] ?? 0;
        const fn = decodeFunction(bodyBytes, first, end, vocabulary);
        if (totalSkipped > 0) {
          outFunctions.push(fn);
          continue;
        }
        const remaining =
          cohortRequest.maxInstructions - cohortRequest.spent - totalVisited;
        const result: CohortKernelResult | undefined = isUnionReads
          ? reuseUnionReads(fn, remaining)
          : foldSSAConstants(fn, remaining);
        if (result === undefined) {
          totalSkipped++;
          outFunctions.push(fn);
          continue;
        }
        outFunctions.push(result.fn);
        totalVisited += result.visited;
        totalRewritten += result.rewritten;
        if (result.rewritten > 0 && result.fn !== fn) changedIds.push(id);
      }
      const exhausted = totalSkipped > 0;
      const replaced = !exhausted && totalRewritten > 0;
      if (exhausted) {
        // Restore every selected function from the intact input generation on exhaustion.
        for (let idx = 0; idx < selectedIds.length; idx++) {
          const id = selectedIds[idx] ?? 0;
          const first = offsets[idx * 2] ?? 0;
          const end = offsets[idx * 2 + 1] ?? 0;
          outFunctions[id] = decodeFunction(bodyBytes, first, end, vocabulary);
        }
      }
      cohortRequest.version.module = {
        ...cohortRequest.version.module,
        functions: outFunctions,
      };
      return {
        visited: totalVisited,
        rewritten: exhausted ? 0 : totalRewritten,
        skipped: isUnionReads ? 0 : totalSkipped,
        exhausted: isUnionReads ? exhausted : false,
        replaced,
        changedIds: replaced ? changedIds : undefined,
      };
    }

    try {
      let currentPacked: PackedFunctionCohort | undefined = packed;
      if (currentPacked === undefined) throw "cohort packed invariant";
      const collectionPlan = planCohortCollection({
        isSelectedCleanup,
        selectedCount,
        moduleFunctionCount,
        cohortWireLen,
        cohortWireRes,
        afterPackRssBytes: afterPackRss,
        memoryBudgetBytes,
      });
      // Reclaim retired decoded IR before mapping and faulting in the
      // Worker-visible wire generation when post-pack residency + wire would
      // exceed the pre-map ceiling, keeping `currentPacked`, `retained`, and
      // recovery metadata rooted.
      let gcMs = 0;
      if (collectionPlan.preMapGc) {
        const tPreGcStart = monotonicMilliseconds();
        collectGarbage();
        gcMs += monotonicMilliseconds() - tPreGcStart;
      }
      const beforeMapRss = hostPlatform.residentSetBytes();
      const mapped = memory.mapMemory(cohortWireRes);
      if (mapped <= 0) {
        const fallbackBodies = currentPacked.bodies;
        currentPacked = undefined;
        packed = undefined;
        cleanupEffects = undefined;
        if (isBatch || isSelectedCleanup) {
          restoreModuleFromBytes(fallbackBodies);
          return undefined;
        }
        return runSerialFromBytes(fallbackBodies);
      }
      cohortWireBase = mapped;
      const wireView = packetMem.view(cohortWireBase, cohortWireLen);
      wireView.set(currentPacked.header, 0);
      wireView.set(currentPacked.bodies, headerLen);
      if (isSelectedCleanup && cleanupEffects !== undefined)
        writeEffectTableBytes(wireView, headerLen + bodyLen, cleanupEffects);
      // Drop managed wire copies before admitting lanes (and before any
      // post-copy collection).
      currentPacked = undefined;
      packed = undefined;
      cleanupEffects = undefined;
      if (
        isSelectedCleanup &&
        unselectedBodiesMem !== undefined &&
        unselectedBodiesMem.length > 0
      ) {
        try {
          unselectedSpillSegment = packetSpill.write(unselectedBodiesMem);
          unselectedBodiesMem = undefined;
        } catch (_spillErr) {
          const bodyView = packetMem.view(cohortWireBase + headerLen, bodyLen);
          restoreModuleFromBytes(bodyView);
          return undefined;
        }
      }
      const afterCopyRss = hostPlatform.residentSetBytes();
      if (collectionPlan.postCopyGc) {
        const tPostGcStart = monotonicMilliseconds();
        collectGarbage();
        gcMs += monotonicMilliseconds() - tPostGcStart;
      }
      const afterGcRss = hostPlatform.residentSetBytes();
      const tGc = monotonicMilliseconds();

      const cohortTargetJobs = Math.min(32, Math.max(8, options.workers * 8));
      const serialBodyLimit = cohortSerialOversizedBodyBytesForPass(
        passCode,
        options.workerHeapBytes,
      );
      const rangePlan = planCohortRanges(
        weights,
        offsets,
        cohortTargetJobs,
        serialBodyLimit,
        defaultCohortSingleJobBodyBytes,
      );
      const cohortRanges = rangePlan.ranges;
      const dispatchOrder = rangePlan.dispatchOrder;
      const serialIndices = rangePlan.serialIndices;
      const rangeCount = cohortRanges.length;
      const admission = admitEmissionWorkers({
        requestedWorkers: options.workers,
        rangeCount,
        coordinatorRssBytes: afterGcRss,
        wireBytes: cohortWireRes,
        workerHeapBytes: options.workerHeapBytes,
        workerStackBytes: defaultWorkerStackBytes,
        resultCreditBytes: defaultResultCreditBytes,
        memoryBudgetBytes,
      });
      if (reportStats)
        report(
          "parallel-cohort(" +
            passLabel +
            "): selected=" +
            String(selectedCount) +
            (isSelectedCleanup
              ? " unselected=" +
                String(unselectedIds !== undefined ? unselectedIds.length : 0) +
                " unselected-wire=" +
                formatMiB(unselectedBytesLen)
              : "") +
            " wire=" +
            formatMiB(cohortWireLen) +
            " ranges=" +
            String(rangeCount) +
            " single-job=" +
            String(rangePlan.oversizedRanges.length) +
            " serial-oversized=" +
            String(serialIndices.length) +
            " entry=" +
            formatMiB(entryRss) +
            (prePackGc
              ? " after-pre-pack-gc=" + formatMiB(afterPrePackGcRss)
              : "") +
            " after-pack=" +
            formatMiB(afterPackRss) +
            (isSelectedCleanup
              ? " after-effects=" + formatMiB(afterEffectsRss)
              : "") +
            " before-map=" +
            formatMiB(beforeMapRss) +
            " after-copy=" +
            formatMiB(afterCopyRss) +
            " after-gc=" +
            formatMiB(afterGcRss) +
            " admitted=" +
            String(admission.workers) +
            "/" +
            String(options.workers) +
            " (" +
            admission.reason +
            ")" +
            (prePackGc
              ? " pre-pack-gc-ms=" + String(Math.round(prePackGcMs))
              : "") +
            " pack-ms=" +
            String(Math.round(tPackDone - tStart)) +
            (isSelectedCleanup
              ? " effects-ms=" +
                String(Math.round(tEffectsDone - tEffectsStart))
              : "") +
            " gc-ms=" +
            String(Math.round(gcMs)),
        );

      if (admission.workers <= 0 || rangeCount === 0) {
        const bodyView = packetMem.view(cohortWireBase + headerLen, bodyLen);
        if (isBatch || isSelectedCleanup) {
          restoreModuleFromBytes(bodyView);
          return undefined;
        }
        return runSerialFromBytes(bodyView);
      }

      let seedIndices: number[] | undefined;
      if (isFinalBatch) {
        seedIndices = [];
        const reqSeed = cohortRequest.seedFlags;
        if (reqSeed !== undefined) {
          for (let idx = 0; idx < selectedIds.length; idx++) {
            const id = selectedIds[idx];
            if (id !== undefined && reqSeed[id] === 1) seedIndices.push(idx);
          }
        }
      }
      const initPayload = encodeCohortInitMessage(
        seedIndices !== undefined
          ? {
              wireBase: cohortWireBase,
              headerBytes: headerLen,
              bodyBytes: bodyLen,
              passCode,
              ranges: cohortRanges,
              seedIndices,
            }
          : isSelectedCleanup
            ? {
                wireBase: cohortWireBase,
                headerBytes: headerLen,
                bodyBytes: bodyLen,
                passCode,
                ranges: cohortRanges,
                effectsBytes,
              }
            : {
                wireBase: cohortWireBase,
                headerBytes: headerLen,
                bodyBytes: bodyLen,
                passCode,
                ranges: cohortRanges,
              },
      );
      const workerCount = Math.min(admission.workers, rangeCount);
      const totalCredits = admission.resultCreditBytes;
      for (let i = 0; i < rangeCount; i++) spilledReplies.push(undefined);

      const loop = createReactorEventLoop({
        createReactor: () => hostPlatform.createReactor(),
        drainMicrotasks: (): void => {},
        now: (): number => monotonicMilliseconds(),
        onWake: (): void => {},
      });
      const ports = createNativeMessagePorts(
        memory,
        parking,
        threads,
        loop,
        (_entry: NativeAgentPacketEntry): void => {},
      );
      const lanes: WorkerLane[] = [];
      let nextDispatch = 0,
        completed = 0,
        inFlight = 0,
        usedCredits = 0,
        alive = 0,
        dispatchPeakRss = afterGcRss,
        totalReplyBytes = 0,
        totalJobMs = 0,
        maxJobMs = 0,
        maxJobRange = -1;
      let failureReason: string | undefined;

      function closeLane(lane: WorkerLane, stop: boolean): void {
        if (!lane.closed) {
          lane.closed = true;
          sendSingleByte(lane.port, packetMem, messageShutdownTag);
          lane.port.close();
        }
        if (stop && !lane.exited) lane.lifecycle.requestStop();
      }
      function failAll(reason: string): void {
        if (failureReason === undefined) failureReason = reason;
        for (const lane of lanes) if (lane !== undefined) closeLane(lane, true);
      }
      function dispatchIdle(): void {
        if (failureReason !== undefined) return;
        for (const lane of lanes) {
          if (
            lane === undefined ||
            lane.closed ||
            lane.exited ||
            !lane.ready ||
            lane.assigned >= 0
          )
            continue;
          if (nextDispatch >= rangeCount) {
            closeLane(lane, false);
            continue;
          }
          const jobIndex = dispatchOrder[nextDispatch] ?? 0;
          const jobRange = cohortRanges[jobIndex];
          const credit =
            jobRange !== undefined
              ? estimateCohortRangeCreditBytes(jobRange, offsets, totalCredits)
              : 65536;
          if (inFlight > 0 && usedCredits + credit > totalCredits) break;
          nextDispatch++;
          lane.assigned = jobIndex;
          lane.credit = credit;
          lane.startedAt = monotonicMilliseconds();
          inFlight++;
          usedCredits += credit;
          const sent = sendRaw(
            lane.port,
            packetMem,
            encodeCohortJobMessage({ rangeIndex: jobIndex }),
          );
          if (!sent) {
            failAll("failed to send cohort job to worker");
            return;
          }
        }
      }

      try {
        for (let slot = 0; slot < workerCount; slot++) {
          const pair = ports.create();
          const workerGrant = pair.second.transfer();
          const threadId = cohortThreadBase++;
          const hostPort = pair.first;
          const laneIndex = lanes.length;
          let lifecycle: NativeWorkerLifecycle;
          try {
            lifecycle = startNativeWorker(memory, parking, threads, loop, {
              threadId,
              moduleId: fragmentWorkerModuleId,
              heapBytes: options.workerHeapBytes,
              stackBytes: defaultWorkerStackBytes,
              parentPort: workerGrant,
              onUnclaimedParentPort: (grant: NativeMessagePortGrant): void =>
                ports.discard(grant),
              onError: (message: string, _code?: string): void => {
                failAll(
                  "cohort worker " + String(threadId) + " error: " + message,
                );
              },
              onExit: (status: number): void => {
                alive--;
                const current = lanes[laneIndex];
                if (current !== undefined) {
                  current.exited = true;
                  if (current.assigned >= 0) {
                    inFlight--;
                    usedCredits = Math.max(0, usedCredits - current.credit);
                    current.assigned = -1;
                    current.credit = 0;
                    failAll(
                      "cohort worker " +
                        String(threadId) +
                        " exited while range was in flight (status " +
                        String(status) +
                        ")",
                    );
                  } else if (status !== 0) {
                    failAll(
                      "cohort worker " +
                        String(threadId) +
                        " exited with status " +
                        String(status),
                    );
                  }
                  if (!current.closed) {
                    current.closed = true;
                    current.port.close();
                  }
                }
              },
            });
          } catch (error) {
            ports.discard(workerGrant);
            hostPort.close();
            failAll(
              typeof error === "string"
                ? error
                : "failed to start cohort worker",
            );
            break;
          }
          alive++;
          const lane: WorkerLane = {
            id: threadId,
            port: hostPort,
            lifecycle,
            ready: false,
            assigned: -1,
            credit: 0,
            startedAt: 0,
            closed: false,
            exited: false,
          };
          lanes.push(lane);
          hostPort.watch(
            (entry: NativeAgentPacketEntry): void => {
              const payload = packetMem.view(
                entry.packet.base + nativeAgentPacketHeader,
                entry.used,
              );
              const tag = payload[0] ?? 0;
              if (tag === messageReadyTag) {
                hostPort.release(entry.packet);
                lane.ready = true;
                dispatchIdle();
                return;
              }
              if (tag === messageCohortReplyTag) {
                const header = decodeCohortReplyHeader(payload);
                const range = cohortRanges[header.rangeIndex];
                if (
                  range === undefined ||
                  header.rangeIndex !== lane.assigned ||
                  header.replyOffset + header.replyByteLength > entry.used
                ) {
                  hostPort.release(entry.packet);
                  failAll("invalid cohort reply from worker");
                  return;
                }
                const replyBytes = payload.subarray(
                  header.replyOffset,
                  header.replyOffset + header.replyByteLength,
                );
                totalReplyBytes += replyBytes.length;
                try {
                  spilledReplies[header.rangeIndex] =
                    packetSpill.write(replyBytes);
                } catch (error) {
                  hostPort.release(entry.packet);
                  failAll(
                    typeof error === "string"
                      ? error
                      : "failed to spill cohort reply",
                  );
                  return;
                }
                hostPort.release(entry.packet);
                const jobMs = monotonicMilliseconds() - lane.startedAt;
                totalJobMs += jobMs;
                if (jobMs > maxJobMs) {
                  maxJobMs = jobMs;
                  maxJobRange = header.rangeIndex;
                }
                completed++;
                inFlight--;
                usedCredits = Math.max(0, usedCredits - lane.credit);
                lane.assigned = -1;
                lane.credit = 0;
                const sample = hostPlatform.residentSetBytes();
                if (sample > dispatchPeakRss) dispatchPeakRss = sample;
                dispatchIdle();
                return;
              }
              if (tag === messageErrorTag) {
                const err = decodeErrorMessage(payload);
                hostPort.release(entry.packet);
                failAll("cohort worker error: " + err.message);
                return;
              }
              hostPort.release(entry.packet);
              failAll("unexpected cohort coordinator message tag");
            },
            (): void => {
              if (!lane.closed) {
                lane.closed = true;
                lane.port.close();
              }
              if (lane.assigned >= 0)
                failAll("cohort worker closed port with range in flight");
            },
          );
          if (!sendRaw(hostPort, packetMem, initPayload)) {
            failAll("failed to send cohort init to worker");
            break;
          }
        }
        loop.loop.run("callback");
      } finally {
        for (const lane of lanes)
          if (lane !== undefined && !lane.closed) {
            lane.closed = true;
            lane.port.close();
          }
        loop.close();
      }

      const tJoined = monotonicMilliseconds();
      const afterJoinRss = hostPlatform.residentSetBytes();
      const bodyView = packetMem.view(cohortWireBase + headerLen, bodyLen);

      if (
        failureReason !== undefined ||
        completed !== rangeCount ||
        alive !== 0
      ) {
        if (reportStats)
          report(
            "parallel-cohort(" +
              passLabel +
              "): fallback to serial (" +
              (failureReason ?? "incomplete ranges") +
              ")",
          );
        releaseSpilledReplies();
        if (isBatch || isSelectedCleanup) {
          restoreModuleFromBytes(bodyView);
          return undefined;
        }
        return runSerialFromBytes(bodyView);
      }

      if (isBatch) {
        const tSerialStart = monotonicMilliseconds();
        const batchStageCount = isFinalBatch
          ? finalLocalBatchStageCount
          : arraySelectionLocalBatchStageCount;
        const batchStages = isFinalBatch
          ? finalLocalBatchStages
          : arraySelectionLocalBatchStages;
        const serialOutputs: (FunctionIR | undefined)[] = [];
        const entrySeen = new Uint8Array(selectedIds.length);
        const entryFlags = new Uint8Array(selectedIds.length);
        const entryStageVisited: number[][] = [];
        const entryStageRewritten: number[][] = [];
        for (let stage = 0; stage < batchStageCount; stage++) {
          const vs: number[] = [];
          const rs: number[] = [];
          for (let i = 0; i < selectedIds.length; i++) {
            vs.push(0);
            rs.push(0);
          }
          entryStageVisited.push(vs);
          entryStageRewritten.push(rs);
        }
        let valid = true;
        let anyReselected = false;
        let anyArrayFactOnly = false;
        let anyBodyChanged = false;
        let changedCount = 0;
        const reqSeed = cohortRequest.seedFlags;
        for (let s = 0; s < serialIndices.length && valid; s++) {
          const selIdx = serialIndices[s];
          if (selIdx === undefined) {
            valid = false;
            break;
          }
          const fnId = selectedIds[selIdx] ?? 0;
          const first = offsets[selIdx * 2] ?? 0;
          const end = offsets[selIdx * 2 + 1] ?? 0;
          const fn = decodeFunction(bodyView, first, end, vocabulary);
          const result = isFinalBatch
            ? runFinalLocalBatch(
                fn,
                reqSeed !== undefined && reqSeed[fnId] === 1,
                unboundedWork,
              )
            : runArraySelectionLocalBatch(fn, unboundedWork);
          if (result === undefined) {
            valid = false;
            break;
          }
          entrySeen[selIdx] = 1;
          const flags = result.flags & 0xff;
          entryFlags[selIdx] = flags;
          if (isFinalBatch && (flags & finalLocalBatchReselectedFlag) !== 0)
            anyReselected = true;
          if (
            isArrayBatch &&
            (flags & arraySelectionLocalBatchFactOnlyFlag) !== 0
          )
            anyArrayFactOnly = true;
          if (result.changed) {
            anyBodyChanged = true;
            changedCount++;
            serialOutputs.push(result.fn);
          } else {
            serialOutputs.push(undefined);
          }
          for (let stage = 0; stage < batchStageCount; stage++) {
            const vs = entryStageVisited[stage];
            const rs = entryStageRewritten[stage];
            if (vs !== undefined && rs !== undefined) {
              vs[selIdx] = result.stageVisited[stage] ?? 0;
              rs[selIdx] = result.stageRewritten[stage] ?? 0;
            }
          }
        }
        const tSerialDone = monotonicMilliseconds();
        for (let r = 0; r < rangeCount && valid; r++) {
          const range = cohortRanges[r];
          const seg = spilledReplies[r];
          if (range === undefined || seg === undefined) {
            valid = false;
            break;
          }
          const replyBytes = packetSpill.read(seg);
          let cursor = range.first;
          try {
            decodeCohortBatchRangeEntries(
              replyBytes,
              batchStageCount,
              (
                fnId: number,
                status: number,
                flags: number,
                stageVisited: readonly number[],
                stageRewritten: readonly number[],
                _bodyStart: number,
                _bodyEnd: number,
              ): void => {
                if (!valid) return;
                if (
                  cursor >= range.end ||
                  fnId !== (selectedIds[cursor] ?? -1) ||
                  status === cohortStatusFailed
                ) {
                  valid = false;
                  return;
                }
                entrySeen[cursor] = 1;
                entryFlags[cursor] = flags;
                if (
                  isFinalBatch &&
                  (flags & finalLocalBatchReselectedFlag) !== 0
                )
                  anyReselected = true;
                if (
                  isArrayBatch &&
                  (flags & arraySelectionLocalBatchFactOnlyFlag) !== 0
                )
                  anyArrayFactOnly = true;
                if (status === cohortStatusChanged) {
                  anyBodyChanged = true;
                  changedCount++;
                }
                for (let stage = 0; stage < batchStageCount; stage++) {
                  const vs = entryStageVisited[stage];
                  const rs = entryStageRewritten[stage];
                  if (vs !== undefined && rs !== undefined) {
                    vs[cursor] = stageVisited[stage] ?? 0;
                    rs[cursor] = stageRewritten[stage] ?? 0;
                  }
                }
                cursor++;
              },
            );
          } catch (_error) {
            valid = false;
          }
          if (cursor !== range.end) valid = false;
        }
        for (let i = 0; i < selectedIds.length && valid; i++)
          if (entrySeen[i] !== 1) valid = false;
        const activeStages: boolean[] = isFinalBatch
          ? [true, true, true, anyReselected, true, true]
          : [true, true, true, true, true];
        const replay: CohortBatchBudgetReplay = valid
          ? replayCohortBatchBudget(
              cohortRequest.maxInstructions,
              cohortRequest.spent,
              batchStageCount,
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
        const arraySelectionDiscard =
          isArrayBatch &&
          replay.ok &&
          (replay.stageRewritten[1] ?? 0) === 0 &&
          anyArrayFactOnly;
        if (!replay.ok || arraySelectionDiscard) {
          if (reportStats)
            report(
              "parallel-cohort(" +
                passLabel +
                "): fallback to serial (" +
                (arraySelectionDiscard
                  ? "array-selection fact-only discard"
                  : "batch counter replay mismatch") +
                ")",
            );
          releaseSpilledReplies();
          restoreModuleFromBytes(bodyView);
          return undefined;
        }

        // Pass 2: commit complete generation in ascending function-ID order.
        if (!anyBodyChanged) {
          releaseSpilledReplies();
          for (let idx = 0; idx < selectedIds.length; idx++) {
            const id = selectedIds[idx] ?? 0;
            const first = offsets[idx * 2] ?? 0;
            const end = offsets[idx * 2 + 1] ?? 0;
            retained[id] = decodeFunction(bodyView, first, end, vocabulary);
          }
        } else {
          for (let s = 0; s < serialIndices.length; s++) {
            const selIdx = serialIndices[s] ?? 0;
            const fnId = selectedIds[selIdx] ?? 0;
            const updated = serialOutputs[s];
            if (updated !== undefined) {
              retained[fnId] = updated;
            } else {
              const first = offsets[selIdx * 2] ?? 0;
              const end = offsets[selIdx * 2 + 1] ?? 0;
              retained[fnId] = decodeFunction(bodyView, first, end, vocabulary);
            }
          }
          for (let r = 0; r < rangeCount; r++) {
            const range = cohortRanges[r];
            const seg = spilledReplies[r];
            if (range === undefined || seg === undefined)
              throw "cohort batch commit segment invariant";
            const replyBytes = packetSpill.read(seg);
            spilledReplies[r] = undefined;
            packetSpill.release(seg);
            let cursor = range.first;
            decodeCohortBatchRangeEntries(
              replyBytes,
              batchStageCount,
              (
                fnId: number,
                status: number,
                _flags: number,
                _stageVisited: readonly number[],
                _stageRewritten: readonly number[],
                bStart: number,
                bEnd: number,
              ): void => {
                const selIdx = cursor++;
                if (status === cohortStatusChanged) {
                  retained[fnId] = decodeFunction(
                    replyBytes,
                    bStart,
                    bEnd,
                    vocabulary,
                  );
                } else {
                  const first = offsets[selIdx * 2] ?? 0;
                  const end = offsets[selIdx * 2 + 1] ?? 0;
                  retained[fnId] = decodeFunction(
                    bodyView,
                    first,
                    end,
                    vocabulary,
                  );
                }
              },
            );
          }
        }

        const committed: FunctionIR[] = [];
        for (let id = 0; id < moduleFunctionCount; id++) {
          const fn = retained[id];
          if (fn === undefined) throw "cohort batch commit function invariant";
          committed.push(fn);
          retained[id] = undefined;
        }
        cohortRequest.version.module = {
          ...cohortRequest.version.module,
          functions: committed,
        };
        let batchChangedIds: number[] | undefined;
        if (isArrayBatch) {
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
          if (adoptedMask !== 0) {
            const ids: number[] = [];
            for (let idx = 0; idx < selectedIds.length; idx++) {
              if (((entryFlags[idx] ?? 0) & adoptedMask) !== 0) {
                const fnId = selectedIds[idx];
                if (fnId !== undefined) ids.push(fnId);
              }
            }
            if (ids.length > 0) batchChangedIds = ids;
          }
        }
        const stages: FunctionCohortStageResult[] = [];
        for (let stage = 0; stage < batchStageCount; stage++) {
          if (activeStages[stage] !== true) continue;
          const passName = batchStages[stage];
          if (passName === undefined) throw "cohort batch pass invariant";
          const sv = replay.stageVisited[stage] ?? 0;
          const sr = replay.stageRewritten[stage] ?? 0;
          stages.push({
            pass: passName,
            visited: sv,
            rewritten: sr,
            replaced: sr > 0,
          });
        }
        const tCommitted = monotonicMilliseconds();
        const afterCommitRss = hostPlatform.residentSetBytes();
        const maxRange =
          maxJobRange >= 0 ? cohortRanges[maxJobRange] : undefined;
        const maxRangeCount =
          maxRange !== undefined ? maxRange.end - maxRange.first : 0;
        if (reportStats)
          report(
            "parallel-cohort(" +
              passLabel +
              "): done stages=" +
              String(stages.length) +
              " visited=" +
              String(replay.totalVisited) +
              " rewritten=" +
              String(replay.totalRewritten) +
              " changed=" +
              String(changedCount) +
              " reply=" +
              formatMiB(totalReplyBytes) +
              " worker-job-ms=" +
              String(Math.round(totalJobMs)) +
              " max-job-ms=" +
              String(Math.round(maxJobMs)) +
              "(r=" +
              String(maxJobRange) +
              ",n=" +
              String(maxRangeCount) +
              ") dispatch-peak=" +
              formatMiB(dispatchPeakRss) +
              " after-join=" +
              formatMiB(afterJoinRss) +
              " after-commit=" +
              formatMiB(afterCommitRss) +
              " dispatch-ms=" +
              String(Math.round(tJoined - tGc)) +
              " serial-ms=" +
              String(Math.round(tSerialDone - tSerialStart)) +
              " commit-ms=" +
              String(Math.round(tCommitted - tSerialDone)),
          );
        lastCohortWorkerCommitted = true;
        return {
          visited: replay.totalVisited,
          rewritten: replay.totalRewritten,
          skipped: 0,
          replaced: anyBodyChanged,
          changedIds: batchChangedIds,
          stages,
        };
      }

      // Pass 1: run any coordinator-routed oversized functions after workers
      // have exited (so their memory never overlaps worker lanes), then
      // validate every entry ID/status and replay serial budget counters in
      // exact ascending function-ID order before committing any output.
      const tSerialStart = monotonicMilliseconds();
      const serialOutputs: (FunctionIR | undefined)[] = [];
      const entryVisited: number[] = [];
      const entryRewritten: number[] = [];
      for (let i = 0; i < selectedIds.length; i++) {
        entryVisited.push(-1);
        entryRewritten.push(0);
      }
      let valid = true;
      const serialEffects: Uint32Array | undefined =
        isSelectedCleanup && serialIndices.length > 0 && effectsBytes > 0
          ? readEffectTableBytes(
              packetMem.view(
                cohortWireBase + headerLen + bodyLen,
                effectsBytes,
              ),
            )
          : undefined;
      for (let s = 0; s < serialIndices.length && valid; s++) {
        const selIdx = serialIndices[s];
        if (selIdx === undefined) {
          valid = false;
          break;
        }
        const first = offsets[selIdx * 2] ?? 0;
        const end = offsets[selIdx * 2 + 1] ?? 0;
        const fn = decodeFunction(bodyView, first, end, vocabulary);
        const result: CohortKernelResult | undefined = isSelectedCleanup
          ? runFunctionLocalCleanup(fn, unboundedWork, serialEffects)
          : isUnionReads
            ? reuseUnionReads(fn, unboundedWork)
            : foldSSAConstants(fn, unboundedWork);
        if (result === undefined) {
          valid = false;
          break;
        }
        entryVisited[selIdx] = result.visited;
        entryRewritten[selIdx] = result.rewritten;
        serialOutputs.push(
          result.rewritten > 0 && result.fn !== fn ? result.fn : undefined,
        );
      }
      const tSerialDone = monotonicMilliseconds();
      for (let r = 0; r < rangeCount && valid; r++) {
        const range = cohortRanges[r];
        const seg = spilledReplies[r];
        if (range === undefined || seg === undefined) {
          valid = false;
          break;
        }
        const replyBytes = packetSpill.read(seg);
        let cursor = range.first;
        try {
          decodeCohortRangeEntries(
            replyBytes,
            (
              fnId: number,
              status: number,
              fnVisited: number,
              fnRewritten: number,
              _bodyStart: number,
              _bodyEnd: number,
            ): void => {
              if (!valid) return;
              if (
                cursor >= range.end ||
                fnId !== (selectedIds[cursor] ?? -1) ||
                status === cohortStatusFailed
              ) {
                valid = false;
                return;
              }
              entryVisited[cursor] = fnVisited;
              entryRewritten[cursor] = fnRewritten;
              cursor++;
            },
          );
        } catch (_error) {
          valid = false;
        }
        if (cursor !== range.end) valid = false;
      }
      for (let i = 0; i < selectedIds.length && valid; i++)
        if ((entryVisited[i] ?? -1) < 0) valid = false;
      const replay = valid
        ? replayCohortSSABudget(
            cohortRequest.maxInstructions,
            cohortRequest.spent,
            entryVisited,
            entryRewritten,
          )
        : { ok: false, visited: 0, rewritten: 0, skipped: 0 };
      if (!replay.ok) {
        if (reportStats)
          report(
            "parallel-cohort(" +
              passLabel +
              "): fallback to serial (counter replay mismatch)",
          );
        releaseSpilledReplies();
        if (isSelectedCleanup) {
          restoreModuleFromBytes(bodyView);
          return undefined;
        }
        return runSerialFromBytes(bodyView);
      }

      // Collect changed function IDs in ascending function-ID order strictly
      // from explicit kernel change counts (never decoded pointer inequality).
      const changedIds: number[] = [];
      if (replay.rewritten > 0) {
        for (let idx = 0; idx < selectedIds.length; idx++) {
          if ((entryRewritten[idx] ?? 0) > 0) {
            const id = selectedIds[idx];
            if (id !== undefined) changedIds.push(id);
          }
        }
      }

      // Pass 2: commit complete generation in function-ID order.
      if (replay.rewritten === 0) {
        releaseSpilledReplies();
        for (let idx = 0; idx < selectedIds.length; idx++) {
          const id = selectedIds[idx] ?? 0;
          const first = offsets[idx * 2] ?? 0;
          const end = offsets[idx * 2 + 1] ?? 0;
          retained[id] = decodeFunction(bodyView, first, end, vocabulary);
        }
      } else {
        for (let s = 0; s < serialIndices.length; s++) {
          const selIdx = serialIndices[s] ?? 0;
          const fnId = selectedIds[selIdx] ?? 0;
          const updated = serialOutputs[s];
          if (updated !== undefined) {
            retained[fnId] = updated;
          } else {
            const first = offsets[selIdx * 2] ?? 0;
            const end = offsets[selIdx * 2 + 1] ?? 0;
            retained[fnId] = decodeFunction(bodyView, first, end, vocabulary);
          }
        }
        for (let r = 0; r < rangeCount; r++) {
          const range = cohortRanges[r];
          const seg = spilledReplies[r];
          if (range === undefined || seg === undefined)
            throw "cohort commit segment invariant";
          const replyBytes = packetSpill.read(seg);
          spilledReplies[r] = undefined;
          packetSpill.release(seg);
          let cursor = range.first;
          decodeCohortRangeEntries(
            replyBytes,
            (
              fnId: number,
              status: number,
              _fnVisited: number,
              _fnRewritten: number,
              bStart: number,
              bEnd: number,
            ): void => {
              const selIdx = cursor++;
              if (status === cohortStatusChanged) {
                retained[fnId] = decodeFunction(
                  replyBytes,
                  bStart,
                  bEnd,
                  vocabulary,
                );
              } else {
                const first = offsets[selIdx * 2] ?? 0;
                const end = offsets[selIdx * 2 + 1] ?? 0;
                retained[fnId] = decodeFunction(
                  bodyView,
                  first,
                  end,
                  vocabulary,
                );
              }
            },
          );
        }
      }

      if (isSelectedCleanup) restoreUnselectedInto(retained);
      const committed: FunctionIR[] = [];
      for (let id = 0; id < moduleFunctionCount; id++) {
        const fn = retained[id];
        if (fn === undefined) throw "cohort commit function invariant";
        committed.push(fn);
        retained[id] = undefined;
      }
      cohortRequest.version.module = {
        ...cohortRequest.version.module,
        functions: committed,
      };
      const tCommitted = monotonicMilliseconds();
      const afterCommitRss = hostPlatform.residentSetBytes();
      const maxRange = maxJobRange >= 0 ? cohortRanges[maxJobRange] : undefined;
      const maxRangeCount =
        maxRange !== undefined ? maxRange.end - maxRange.first : 0;
      if (reportStats) {
        let maxRangeDetail = "";
        if (maxRange !== undefined && maxRangeCount > 0) {
          if (maxRangeCount === 1) {
            const fnId = selectedIds[maxRange.first] ?? -1;
            const fn = fnId >= 0 ? committed[fnId] : undefined;
            if (fn !== undefined) {
              let liveBlocks = 0;
              for (const b of fn.blocks) if (b !== undefined) liveBlocks++;
              maxRangeDetail =
                ",fn=" +
                String(fnId) +
                ":" +
                fn.name +
                ",b=" +
                String(liveBlocks) +
                ",s=" +
                String(fn.slots.length);
            }
          } else {
            const firstFnId = selectedIds[maxRange.first] ?? -1;
            const lastFnId = selectedIds[maxRange.end - 1] ?? -1;
            maxRangeDetail =
              ",fns=" + String(firstFnId) + ".." + String(lastFnId);
          }
        }
        report(
          "parallel-cohort(" +
            passLabel +
            "): done visited=" +
            String(replay.visited) +
            " rewritten=" +
            String(replay.rewritten) +
            " changed=" +
            String(changedIds.length) +
            " reply=" +
            formatMiB(totalReplyBytes) +
            " max-job-ms=" +
            String(Math.round(maxJobMs)) +
            "(r=" +
            String(maxJobRange) +
            ",n=" +
            String(maxRangeCount) +
            maxRangeDetail +
            ") dispatch-peak=" +
            formatMiB(dispatchPeakRss) +
            " after-join=" +
            formatMiB(afterJoinRss) +
            " after-commit=" +
            formatMiB(afterCommitRss) +
            " dispatch-ms=" +
            String(Math.round(tJoined - tGc)) +
            " serial-ms=" +
            String(Math.round(tSerialDone - tSerialStart)) +
            " commit-ms=" +
            String(Math.round(tCommitted - tSerialDone)),
        );
      }
      lastCohortWorkerCommitted = true;
      return {
        visited: replay.visited,
        rewritten: replay.rewritten,
        skipped: replay.skipped,
        replaced: replay.rewritten > 0,
        changedIds: replay.rewritten > 0 ? changedIds : undefined,
      };
    } finally {
      releaseUnselectedSpill();
      releaseSpilledReplies();
      unmapCohortWire();
    }
  }
  function functionCohort(
    cohortRequest: FunctionCohortRequest,
  ): FunctionCohortResult | undefined {
    lastCohortWorkerCommitted = false;
    lastCohortPassLabel = cohortRequest.pass;
    const result = runFunctionCohortBody(cohortRequest);
    if (
      result !== undefined &&
      lastCohortWorkerCommitted &&
      cohortRequest.reclaimAfterCommit === true &&
      result.exhausted !== true
    ) {
      const beforeGcRss = hostPlatform.residentSetBytes();
      const collect = shouldCollectAfterCohortCommit(
        true,
        true,
        beforeGcRss,
        memoryBudgetBytes,
      );
      let afterGcRss = beforeGcRss;
      let gcMs = 0;
      if (collect) {
        const tGcStart = monotonicMilliseconds();
        collectGarbage();
        gcMs = monotonicMilliseconds() - tGcStart;
        afterGcRss = hostPlatform.residentSetBytes();
      }
      if (reportStats)
        report(
          "parallel-cohort(" +
            lastCohortPassLabel +
            "): post-commit-gc before-gc=" +
            formatMiB(beforeGcRss) +
            " after-gc=" +
            formatMiB(afterGcRss) +
            " gc-ms=" +
            String(Math.round(gcMs)) +
            " (" +
            (collect ? "collected" : "skipped") +
            ")",
        );
    }
    return result;
  }

  let lowerCohortOccurrence = 0;
  function preparedLowering(
    lowerReq: PreparedLoweringRequest,
  ): PreparedLoweringResult | undefined {
    const count = lowerReq.fnIds.length;
    if (count < 2 || options.workers <= 0) return undefined;
    lowerCohortOccurrence++;
    const occurrenceLabel = "#" + String(lowerCohortOccurrence);
    const tStart = monotonicMilliseconds();
    const entryRss = hostPlatform.residentSetBytes();
    const sharedLen = lowerReq.sharedBytes.length;
    const bodyLen = lowerReq.bodyBytes.length;
    const offsetsBytes = lowerReq.offsets.length * 4;
    const lowerWireLen = sharedLen + bodyLen + offsetsBytes;
    const lowerWireRes = Math.ceil(Math.max(1, lowerWireLen) / page) * page;
    let lowerWireBase = 0;
    const spilledReplies: (number | undefined)[] = [];
    function unmapLowerWire(): void {
      if (lowerWireBase === 0) return;
      const base = lowerWireBase;
      lowerWireBase = 0;
      memory.unmapMemory(base, lowerWireRes);
    }
    function releaseSpilledReplies(): void {
      for (let i = 0; i < spilledReplies.length; i++) {
        const seg = spilledReplies[i];
        if (seg !== undefined) {
          spilledReplies[i] = undefined;
          packetSpill.release(seg);
        }
      }
    }
    try {
      const mapped = memory.mapMemory(lowerWireRes);
      if (mapped <= 0) return undefined;
      lowerWireBase = mapped;
      const wireView = packetMem.view(lowerWireBase, lowerWireLen);
      wireView.set(lowerReq.sharedBytes, 0);
      wireView.set(lowerReq.bodyBytes, sharedLen);
      writeEffectTableBytes(wireView, sharedLen + bodyLen, lowerReq.offsets);
      const tMapped = monotonicMilliseconds();
      const afterPackRss = hostPlatform.residentSetBytes();
      const lowerTargetJobs = Math.min(32, Math.max(8, options.workers * 4));
      const rangePlan = planCohortRanges(
        lowerReq.weights,
        lowerReq.offsets,
        lowerTargetJobs,
        524288,
        65536,
      );
      const lowerRanges = rangePlan.ranges;
      const dispatchOrder = rangePlan.dispatchOrder;
      const rangeCount = lowerRanges.length;
      const admission = admitEmissionWorkers({
        requestedWorkers: options.workers,
        rangeCount,
        coordinatorRssBytes: afterPackRss,
        wireBytes: lowerWireRes,
        workerHeapBytes: options.workerHeapBytes,
        workerStackBytes: defaultWorkerStackBytes,
        resultCreditBytes: defaultResultCreditBytes,
        memoryBudgetBytes,
      });
      if (admission.workers <= 0 || rangeCount === 0) {
        if (reportStats)
          report(
            "parallel-lower(" +
              occurrenceLabel +
              "): entries=" +
              String(count) +
              " serial-skipped=" +
              String(lowerReq.serialCount) +
              " wire=" +
              formatMiB(lowerWireLen) +
              " admitted=0/" +
              String(options.workers) +
              " (" +
              admission.reason +
              ")",
          );
        return undefined;
      }
      const initPayload = encodeLowerInitMessage({
        wireBase: lowerWireBase,
        sharedBytes: sharedLen,
        bodyBytes: bodyLen,
        offsetsBytes,
        ranges: lowerRanges,
      });
      const workerCount = Math.min(admission.workers, rangeCount);
      const totalCredits = admission.resultCreditBytes;
      for (let i = 0; i < rangeCount; i++) spilledReplies.push(undefined);

      const loop = createReactorEventLoop({
        createReactor: () => hostPlatform.createReactor(),
        drainMicrotasks: (): void => {},
        now: (): number => monotonicMilliseconds(),
        onWake: (): void => {},
      });
      const ports = createNativeMessagePorts(
        memory,
        parking,
        threads,
        loop,
        (_entry: NativeAgentPacketEntry): void => {},
      );
      const lanes: WorkerLane[] = [];
      let nextDispatch = 0,
        completed = 0,
        inFlight = 0,
        usedCredits = 0,
        alive = 0,
        dispatchPeakRss = afterPackRss,
        totalReplyBytes = 0,
        maxJobMs = 0,
        maxJobRange = -1;
      let failureReason: string | undefined;

      function closeLane(lane: WorkerLane, stop: boolean): void {
        if (!lane.closed) {
          lane.closed = true;
          sendSingleByte(lane.port, packetMem, messageShutdownTag);
          lane.port.close();
        }
        if (stop && !lane.exited) lane.lifecycle.requestStop();
      }
      function failAll(reason: string): void {
        if (failureReason === undefined) failureReason = reason;
        for (const lane of lanes) if (lane !== undefined) closeLane(lane, true);
      }
      function dispatchIdle(): void {
        if (failureReason !== undefined) return;
        for (const lane of lanes) {
          if (
            lane === undefined ||
            lane.closed ||
            lane.exited ||
            !lane.ready ||
            lane.assigned >= 0
          )
            continue;
          if (nextDispatch >= rangeCount) {
            closeLane(lane, false);
            continue;
          }
          const jobIndex = dispatchOrder[nextDispatch] ?? 0;
          const jobRange = lowerRanges[jobIndex];
          const credit =
            jobRange !== undefined
              ? estimateCohortRangeCreditBytes(
                  jobRange,
                  lowerReq.offsets,
                  totalCredits,
                )
              : 65536;
          if (inFlight > 0 && usedCredits + credit > totalCredits) break;
          nextDispatch++;
          lane.assigned = jobIndex;
          lane.credit = credit;
          lane.startedAt = monotonicMilliseconds();
          inFlight++;
          usedCredits += credit;
          const sent = sendRaw(
            lane.port,
            packetMem,
            encodeLowerJobMessage({ rangeIndex: jobIndex }),
          );
          if (!sent) {
            failAll("failed to send lowering job to worker");
            return;
          }
        }
      }

      try {
        for (let slot = 0; slot < workerCount; slot++) {
          const pair = ports.create();
          const workerGrant = pair.second.transfer();
          const threadId = cohortThreadBase++;
          const hostPort = pair.first;
          const laneIndex = lanes.length;
          let lifecycle: NativeWorkerLifecycle;
          try {
            lifecycle = startNativeWorker(memory, parking, threads, loop, {
              threadId,
              moduleId: fragmentWorkerModuleId,
              heapBytes: options.workerHeapBytes,
              stackBytes: defaultWorkerStackBytes,
              parentPort: workerGrant,
              onUnclaimedParentPort: (grant: NativeMessagePortGrant): void =>
                ports.discard(grant),
              onError: (message: string, _code?: string): void => {
                failAll(
                  "lowering worker " + String(threadId) + " error: " + message,
                );
              },
              onExit: (status: number): void => {
                alive--;
                const current = lanes[laneIndex];
                if (current !== undefined) {
                  current.exited = true;
                  if (current.assigned >= 0) {
                    inFlight--;
                    usedCredits = Math.max(0, usedCredits - current.credit);
                    current.assigned = -1;
                    current.credit = 0;
                    failAll(
                      "lowering worker " +
                        String(threadId) +
                        " exited while range was in flight (status " +
                        String(status) +
                        ")",
                    );
                  } else if (status !== 0) {
                    failAll(
                      "lowering worker " +
                        String(threadId) +
                        " exited with status " +
                        String(status),
                    );
                  }
                  if (!current.closed) {
                    current.closed = true;
                    current.port.close();
                  }
                }
              },
            });
          } catch (error) {
            ports.discard(workerGrant);
            hostPort.close();
            failAll(
              typeof error === "string"
                ? error
                : "failed to start lowering worker",
            );
            break;
          }
          alive++;
          const lane: WorkerLane = {
            id: threadId,
            port: hostPort,
            lifecycle,
            ready: false,
            assigned: -1,
            credit: 0,
            startedAt: 0,
            closed: false,
            exited: false,
          };
          lanes.push(lane);
          hostPort.watch(
            (entry: NativeAgentPacketEntry): void => {
              const payload = packetMem.view(
                entry.packet.base + nativeAgentPacketHeader,
                entry.used,
              );
              const tag = payload[0] ?? 0;
              if (tag === messageReadyTag) {
                hostPort.release(entry.packet);
                lane.ready = true;
                dispatchIdle();
                return;
              }
              if (tag === messageLowerReplyTag) {
                const header = decodeLowerReplyHeader(payload);
                const range = lowerRanges[header.rangeIndex];
                if (
                  range === undefined ||
                  header.rangeIndex !== lane.assigned ||
                  header.replyOffset + header.replyByteLength > entry.used
                ) {
                  hostPort.release(entry.packet);
                  failAll("invalid lowering reply from worker");
                  return;
                }
                const replyBytes = payload.subarray(
                  header.replyOffset,
                  header.replyOffset + header.replyByteLength,
                );
                totalReplyBytes += replyBytes.length;
                try {
                  spilledReplies[header.rangeIndex] =
                    packetSpill.write(replyBytes);
                } catch (error) {
                  hostPort.release(entry.packet);
                  failAll(
                    typeof error === "string"
                      ? error
                      : "failed to spill lowering reply",
                  );
                  return;
                }
                hostPort.release(entry.packet);
                const jobMs = monotonicMilliseconds() - lane.startedAt;
                if (jobMs > maxJobMs) {
                  maxJobMs = jobMs;
                  maxJobRange = header.rangeIndex;
                }
                completed++;
                inFlight--;
                usedCredits = Math.max(0, usedCredits - lane.credit);
                lane.assigned = -1;
                lane.credit = 0;
                const sample = hostPlatform.residentSetBytes();
                if (sample > dispatchPeakRss) dispatchPeakRss = sample;
                dispatchIdle();
                return;
              }
              if (tag === messageErrorTag) {
                const err = decodeErrorMessage(payload);
                hostPort.release(entry.packet);
                failAll("lowering worker error: " + err.message);
                return;
              }
              hostPort.release(entry.packet);
              failAll("unexpected lowering coordinator message tag");
            },
            (): void => {
              if (!lane.closed) {
                lane.closed = true;
                lane.port.close();
              }
              if (lane.assigned >= 0)
                failAll("lowering worker closed port with range in flight");
            },
          );
          if (!sendRaw(hostPort, packetMem, initPayload)) {
            failAll("failed to send lowering init to worker");
            break;
          }
        }
        loop.loop.run("callback");
      } finally {
        for (const lane of lanes)
          if (lane !== undefined && !lane.closed) {
            lane.closed = true;
            lane.port.close();
          }
        loop.close();
      }

      const tJoined = monotonicMilliseconds();
      if (
        failureReason !== undefined ||
        completed !== rangeCount ||
        alive !== 0
      ) {
        if (reportStats)
          report(
            "parallel-lower(" +
              occurrenceLabel +
              "): fallback to serial (" +
              (failureReason ?? "incomplete ranges") +
              ")",
          );
        return undefined;
      }

      const outFunctions: (FunctionIR | undefined)[] = [];
      for (let i = 0; i < count; i++) outFunctions.push(undefined);
      let workerExecuted = 0,
        fallbackCount = 0;
      for (let rangeIndex = 0; rangeIndex < rangeCount; rangeIndex++) {
        const range = lowerRanges[rangeIndex];
        const seg = spilledReplies[rangeIndex];
        if (range === undefined || seg === undefined) return undefined;
        const replyBytes = packetSpill.read(seg);
        spilledReplies[rangeIndex] = undefined;
        packetSpill.release(seg);
        const decoded = decodePreparedLoweringRangeReply(
          replyBytes,
          range.end - range.first,
        );
        if (decoded === undefined) return undefined;
        for (let offset = 0; offset < decoded.length; offset++) {
          const fn = decoded[offset];
          outFunctions[range.first + offset] = fn;
          if (fn !== undefined) workerExecuted++;
          else fallbackCount++;
        }
      }
      for (const serialIdx of rangePlan.serialIndices) {
        if (serialIdx !== undefined) fallbackCount++;
      }
      const tDecoded = monotonicMilliseconds();
      const afterCommitRss = hostPlatform.residentSetBytes();
      if (reportStats)
        report(
          "parallel-lower(" +
            occurrenceLabel +
            "): entries=" +
            String(count) +
            " ok=" +
            String(workerExecuted) +
            " fallback=" +
            String(fallbackCount) +
            " serial-skipped=" +
            String(lowerReq.serialCount) +
            " wire=" +
            formatMiB(lowerWireLen) +
            " reply=" +
            formatMiB(totalReplyBytes) +
            " ranges=" +
            String(rangeCount) +
            " admitted=" +
            String(admission.workers) +
            "/" +
            String(options.workers) +
            " (" +
            admission.reason +
            ") map-ms=" +
            String(Math.round(tMapped - tStart)) +
            " dispatch-ms=" +
            String(Math.round(tJoined - tMapped)) +
            " decode-ms=" +
            String(Math.round(tDecoded - tJoined)) +
            " max-job-ms=" +
            String(Math.round(maxJobMs)) +
            "(r=" +
            String(maxJobRange) +
            ") entry=" +
            formatMiB(entryRss) +
            " after-map=" +
            formatMiB(afterPackRss) +
            " dispatch-peak=" +
            formatMiB(dispatchPeakRss) +
            " after-decode=" +
            formatMiB(afterCommitRss),
        );
      return {
        functions: outFunctions,
        workerExecuted,
        fallbackCount,
      };
    } finally {
      releaseSpilledReplies();
      unmapLowerWire();
    }
  }

  const targetJobs = Math.min(32, Math.max(8, options.workers * 8));
  const opened = openPreparedMacOSBuild(request, {
    planRanges: (module: ModuleIR): readonly EmissionRange[] =>
      planEmissionRanges(module, targetJobs),
    packets: packetSpill,
    afterLowering: (): void => {
      const beforeGcRss = platform.residentSetBytes();
      const collect = shouldCollectAfterLowering(
        beforeGcRss,
        memoryBudgetBytes,
      );
      let afterGcRss = beforeGcRss;
      let gcMs = 0;
      if (collect) {
        const tGcStart = monotonicMilliseconds();
        collectGarbage();
        gcMs = monotonicMilliseconds() - tGcStart;
        afterGcRss = platform.residentSetBytes();
      }
      if (reportStats)
        report(
          "parallel-lowering-handoff: before-gc=" +
            formatMiB(beforeGcRss) +
            " after-gc=" +
            formatMiB(afterGcRss) +
            " gc-ms=" +
            String(Math.round(gcMs)) +
            " (" +
            (collect ? "collected" : "skipped") +
            ")",
        );
    },
    afterPreparation: (): void => {
      afterSealRss = platform.residentSetBytes();
    },
    functionCohort,
    ...(options.parallelLowering === true ? { preparedLowering } : {}),
  });
  if (!opened.ok) {
    packetSpill.close();
    return opened;
  }
  const build = opened.value;
  try {
    const start = build.start;
    if (start.kind === "done") return build.finish(start.emission);
    if (start.kind === "serial") return build.finish(build.emitSerial());
    const session = start.session;
    const prepLen = session.input.preparation.length;
    const bodyLen = session.input.bodies.length;
    const wireLen = prepLen + bodyLen;
    wireReservation = Math.ceil(Math.max(1, wireLen) / page) * page;
    const mapped = memory.mapMemory(wireReservation);
    if (mapped <= 0) {
      session.attempt.abort();
      const fallback = session.emitSerialFallback(session.input.bodies);
      session.releaseInput();
      return build.finish(fallback);
    }
    wireBase = mapped;
    const wireView = packetMem.view(wireBase, wireLen);
    wireView.set(session.input.preparation, 0);
    wireView.set(session.input.bodies, prepLen);
    // Drop the managed copies of the wire before releasing decoded IR pages.
    session.releaseInput();
    const beforeGcRss =
      afterSealRss > 0 ? afterSealRss : platform.residentSetBytes();
    collectGarbage();
    const afterGcRss = platform.residentSetBytes();
    const admission = admitEmissionWorkers({
      requestedWorkers: options.workers,
      rangeCount: build.ranges.length,
      coordinatorRssBytes: afterGcRss,
      wireBytes: wireReservation,
      workerHeapBytes: options.workerHeapBytes,
      workerStackBytes: defaultWorkerStackBytes,
      resultCreditBytes: defaultResultCreditBytes,
      memoryBudgetBytes,
    });
    if (reportStats)
      report(
        "parallel-emission: wire=" +
          formatMiB(wireLen) +
          " ranges=" +
          String(build.ranges.length) +
          " after-seal=" +
          formatMiB(beforeGcRss) +
          " after-gc=" +
          formatMiB(afterGcRss) +
          " admitted=" +
          String(admission.workers) +
          "/" +
          String(options.workers) +
          " (" +
          admission.reason +
          ") worker-heap=" +
          formatMiB(options.workerHeapBytes),
      );
    if (admission.workers <= 0) {
      session.attempt.abort();
      const fallback = session.emitSerialFallback(
        wireView.subarray(prepLen, wireLen),
      );
      unmapWire();
      return build.finish(fallback);
    }

    let currentAttempt: PreparedEmissionAttempt = session.attempt;
    let dispatchPeakRss = afterGcRss;
    let attemptIndex = 0;
    let nextThreadId = 1;
    let finalEmission: Emission | undefined;

    for (;;) {
      attemptIndex++;
      // Ensure the single immutable wire generation is mapped for this attempt.
      if (wireBase === 0) {
        const segment = wireSegment;
        if (segment === undefined) {
          currentAttempt.abort();
          finalEmission = session.emitSerialFallback();
          break;
        }
        const restored = packetSpill.read(segment);
        const remapped = memory.mapMemory(wireReservation);
        if (remapped <= 0 || restored.length !== wireLen) {
          if (remapped > 0) memory.unmapMemory(remapped, wireReservation);
          currentAttempt.abort();
          finalEmission = session.emitSerialFallback(
            restored.length === wireLen
              ? restored.subarray(prepLen, wireLen)
              : undefined,
          );
          break;
        }
        wireBase = remapped;
        packetMem.view(wireBase, wireLen).set(restored, 0);
      }

      const initPayload = encodeInitMessage({
        wireBase,
        preparationBytes: prepLen,
        bodyBytes: bodyLen,
        targetOs,
        options: build.options,
        ranges: currentAttempt.ranges,
      });
      const attemptForms = currentAttempt.forms;
      const attemptRanges = currentAttempt.ranges;
      const rangeCount = attemptRanges.length;
      const workerCount = Math.min(admission.workers, rangeCount);
      const totalCredits = admission.resultCreditBytes;

      const loop = createReactorEventLoop({
        createReactor: () => hostPlatform.createReactor(),
        drainMicrotasks: (): void => {},
        now: (): number => monotonicMilliseconds(),
        onWake: (): void => {},
      });
      const ports = createNativeMessagePorts(
        memory,
        parking,
        threads,
        loop,
        (_entry: NativeAgentPacketEntry): void => {},
      );
      const lanes: WorkerLane[] = [];
      let nextRange = 0,
        completed = 0,
        inFlight = 0,
        usedCredits = 0,
        alive = 0;
      let failureReason: string | undefined;

      function closeLane(lane: WorkerLane, stop: boolean): void {
        if (!lane.closed) {
          lane.closed = true;
          sendSingleByte(lane.port, packetMem, messageShutdownTag);
          lane.port.close();
        }
        if (stop && !lane.exited) lane.lifecycle.requestStop();
      }

      function failAll(reason: string): void {
        if (failureReason === undefined) failureReason = reason;
        for (const lane of lanes) if (lane !== undefined) closeLane(lane, true);
      }

      function dispatchIdle(): void {
        if (failureReason !== undefined) return;
        for (const lane of lanes) {
          if (
            lane === undefined ||
            lane.closed ||
            lane.exited ||
            !lane.ready ||
            lane.assigned >= 0
          )
            continue;
          if (nextRange >= rangeCount) {
            closeLane(lane, false);
            continue;
          }
          const weight = build.rangeWeights[nextRange] ?? 1024;
          const credit = estimateRangeCreditBytes(weight, totalCredits);
          if (inFlight > 0 && usedCredits + credit > totalCredits) break;
          const jobIndex = nextRange++;
          lane.assigned = jobIndex;
          lane.credit = credit;
          inFlight++;
          usedCredits += credit;
          const sent = sendRaw(
            lane.port,
            packetMem,
            encodeJobMessage({ rangeIndex: jobIndex, forms: attemptForms }),
          );
          if (!sent) {
            failAll("failed to send fragment job to worker");
            return;
          }
        }
      }

      try {
        for (let slot = 0; slot < workerCount; slot++) {
          const pair = ports.create();
          const workerGrant = pair.second.transfer();
          const threadId = nextThreadId++;
          const hostPort = pair.first;
          const laneIndex = lanes.length;
          let lifecycle: NativeWorkerLifecycle;
          try {
            lifecycle = startNativeWorker(memory, parking, threads, loop, {
              threadId,
              moduleId: fragmentWorkerModuleId,
              heapBytes: options.workerHeapBytes,
              stackBytes: defaultWorkerStackBytes,
              parentPort: workerGrant,
              onUnclaimedParentPort: (grant: NativeMessagePortGrant): void =>
                ports.discard(grant),
              onError: (message: string, _code?: string): void => {
                failAll("worker " + String(threadId) + " error: " + message);
              },
              onExit: (status: number): void => {
                alive--;
                const current = lanes[laneIndex];
                if (current !== undefined) {
                  current.exited = true;
                  if (current.assigned >= 0) {
                    inFlight--;
                    usedCredits = Math.max(0, usedCredits - current.credit);
                    current.assigned = -1;
                    current.credit = 0;
                    failAll(
                      "worker " +
                        String(threadId) +
                        " exited while range was in flight (status " +
                        String(status) +
                        ")",
                    );
                  } else if (status !== 0) {
                    failAll(
                      "worker " +
                        String(threadId) +
                        " exited with status " +
                        String(status),
                    );
                  }
                  if (!current.closed) {
                    current.closed = true;
                    current.port.close();
                  }
                }
              },
            });
          } catch (error) {
            ports.discard(workerGrant);
            hostPort.close();
            failAll(
              typeof error === "string"
                ? error
                : "failed to start native emission worker",
            );
            break;
          }
          alive++;
          const lane: WorkerLane = {
            id: threadId,
            port: hostPort,
            lifecycle,
            ready: false,
            assigned: -1,
            credit: 0,
            startedAt: 0,
            closed: false,
            exited: false,
          };
          lanes.push(lane);
          hostPort.watch(
            (entry: NativeAgentPacketEntry): void => {
              const payload = packetMem.view(
                entry.packet.base + nativeAgentPacketHeader,
                entry.used,
              );
              const tag = payload[0] ?? 0;
              if (tag === messageReadyTag) {
                hostPort.release(entry.packet);
                lane.ready = true;
                dispatchIdle();
                return;
              }
              if (tag === messageReplyTag) {
                const header = decodeReplyHeader(payload);
                const range = attemptRanges[header.rangeIndex];
                if (
                  range === undefined ||
                  header.rangeIndex !== lane.assigned ||
                  header.packetOffset + header.packetByteLength > entry.used
                ) {
                  hostPort.release(entry.packet);
                  failAll("invalid fragment reply from worker");
                  return;
                }
                const packetBytes = payload.subarray(
                  header.packetOffset,
                  header.packetOffset + header.packetByteLength,
                );
                // Spill the sealed packet immediately, then release the
                // transfer mapping before returning result credits.
                try {
                  currentAttempt.submit({
                    range,
                    bytes: packetBytes,
                    forms: header.forms,
                  });
                } catch (error) {
                  hostPort.release(entry.packet);
                  failAll(
                    typeof error === "string"
                      ? error
                      : "failed to spill fragment packet",
                  );
                  return;
                }
                hostPort.release(entry.packet);
                completed++;
                inFlight--;
                usedCredits = Math.max(0, usedCredits - lane.credit);
                lane.assigned = -1;
                lane.credit = 0;
                const sample = hostPlatform.residentSetBytes();
                if (sample > dispatchPeakRss) dispatchPeakRss = sample;
                dispatchIdle();
                return;
              }
              if (tag === messageErrorTag) {
                const err = decodeErrorMessage(payload);
                hostPort.release(entry.packet);
                failAll("worker error: " + err.message);
                return;
              }
              hostPort.release(entry.packet);
              failAll("unexpected coordinator message tag");
            },
            (): void => {
              if (!lane.closed) {
                lane.closed = true;
                lane.port.close();
              }
              if (lane.assigned >= 0)
                failAll("worker closed port with range in flight");
            },
          );
          if (!sendRaw(hostPort, packetMem, initPayload)) {
            failAll("failed to send prepared wire init to worker");
            break;
          }
        }
        // Drive the real event loop until every worker has exited (joined).
        loop.loop.run("callback");
      } finally {
        for (const lane of lanes)
          if (lane !== undefined && !lane.closed) {
            lane.closed = true;
            lane.port.close();
          }
        loop.close();
      }

      if (
        failureReason !== undefined ||
        completed !== rangeCount ||
        alive !== 0
      ) {
        if (reportStats)
          report(
            "parallel-emission: fallback to serial after attempt " +
              String(attemptIndex) +
              " (" +
              (failureReason ?? "incomplete ranges") +
              ")",
          );
        currentAttempt.abort();
        const fallbackBodies =
          wireBase !== 0
            ? packetMem.view(wireBase, wireLen).subarray(prepLen, wireLen)
            : wireSegment !== undefined
              ? packetSpill.read(wireSegment).subarray(prepLen, wireLen)
              : undefined;
        finalEmission = session.emitSerialFallback(fallbackBodies);
        unmapWire();
        releaseWireSpill();
        break;
      }

      // Spill the immutable wire once if not yet spilled, then unmap the wire
      // generation BEFORE final placement so neither workers nor wire overlap
      // with placement buffers.
      if (wireSegment === undefined && wireBase !== 0)
        wireSegment = packetSpill.write(packetMem.view(wireBase, wireLen));
      unmapWire();
      const afterJoinRss = platform.residentSetBytes();
      const outcome = currentAttempt.finish();
      const afterPlacementRss = platform.residentSetBytes();
      if (reportStats)
        report(
          "parallel-emission: attempt=" +
            String(attemptIndex) +
            " outcome=" +
            outcome.kind +
            " dispatch-peak=" +
            formatMiB(dispatchPeakRss) +
            " after-join=" +
            formatMiB(afterJoinRss) +
            " after-placement=" +
            formatMiB(afterPlacementRss),
        );
      if (outcome.kind === "done") {
        releaseWireSpill();
        finalEmission = outcome.emission;
        break;
      }
      if (outcome.kind === "serial") {
        const fallbackBodies =
          wireSegment !== undefined
            ? packetSpill.read(wireSegment).subarray(prepLen, wireLen)
            : undefined;
        finalEmission = session.emitSerialFallback(fallbackBodies);
        releaseWireSpill();
        break;
      }
      currentAttempt = outcome.attempt;
    }

    if (finalEmission === undefined)
      return {
        ok: false,
        error: {
          stage: "emit",
          message: "parallel emission produced no result",
        },
      };
    return build.finish(finalEmission);
  } catch (error) {
    build.abort();
    throw error;
  } finally {
    unmapWire();
    releaseWireSpill();
    packetSpill.close();
    build.abort();
  }
}
