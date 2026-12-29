import {
  nativeFunctionByteLength,
  nativeFunctionEntryOffset,
  nativeFunctionEnvironmentOffset,
  nativeFunctionReservedOffset,
  nativeFunctionSignatureOffset,
  nativeSignatureHeaderByteLength,
  nativeSignatureParameterByteLength,
  nativeSignatureVersion,
} from "@tint/abi/function";
import {
  classifySysVCCall as classifyCCall,
  linuxX86_64CTarget,
  type SysVCallLayout as CCallLayout,
} from "@tint/abi/c/sysv";
import {
  nativeActivationCalleeOffset,
  nativeActivationCountOffset,
  nativeActivationFrameOffset,
  nativeActivationTopOffset,
  nativeAllocatorIdleRequest,
  nativeArrayDataOffset,
  nativeArrayInlineOffset,
  nativeArrayLengthOffset,
  nativeArrayOwnerOffset,
  nativeArrayBorrowedByteLength,
  nativeArrayViewByteLength,
  nativeBuiltinMarkerLimit,
  nativeHeaderFlagsShift,
  nativeHeaderFlagUnit,
  nativeStringDataOffset,
  nativeStringLengthOffset,
  nativeStringHashMask,
  nativeStringLiteralField,
  nativeStringIndexFieldOffset,
  nativeStringMinimumDataBytes,
  nativeStringParentOffset,
  nativeStringSlicedStartOffset,
  nativeStringTwoByteHeader,
  nativeCStackReserveBytes,
  nativeGcEpochWord,
  nativeGenerationalLargeObjectOffset,
  nativeGenerationalNurseryAddressOffset,
  nativeGenerationalOldTopOffset,
  nativeStackMapFooterMagic,
  nativeStackMapRegistryOffset,
  nativeStackLimitOffset,
  nativeStackOverflowPayload,
  nativeWorkerStopObserved,
  nativeWorkerStopPayload,
  nativeWorkerStopPointerOffset,
  nativeWorkerStopRequested,
  type PosixHostFacts,
} from "@tint/abi/host";
import {
  nativeWeakSlotByteLength,
  nativeWeakSlotKeyOffset,
  nativeWeakSlotMarker,
  nativeWeakSlotValueOffset,
} from "@tint/abi/weak-slot";
import type { CodePlan, ImageAddressTarget } from "@tint/abi/relocation";
import type { UnwindSave } from "@tint/abi/unwind";
import {
  encodeFloat64,
  writeUnsigned,
  writeWord64,
} from "@tint/foundation/binary/bytes";
import { createNumberIndex } from "@tint/foundation/collections/key-index";
import { fromParts, type Word64 } from "@tint/foundation/binary/word64";
import {
  planBarrierElision,
  type BarrierElisionPlan,
} from "../../scalar/barrier-elision.ts";
import {
  fusedPropertyAccesses,
  knownGeneralEqualTags,
  knownObjectFacts,
  provenScriptEntryFields,
  scriptEntryCalleeValues,
  type FusedPropertyAccess,
} from "../../scalar/property-fusion.ts";
import {
  recordDispatchChains,
  type RecordDispatchGroup,
  type RecordSwitchCase,
  type RecordSwitchDispatch,
} from "../../scalar/record-dispatch.ts";
import { aliasedSlotLoads } from "../../scalar/slot-aliases.ts";
import {
  cachedListReadPrefix,
  dataflowRecordGuards,
  instructionResult,
  listVectorPrefix,
  naturalLoops,
  optionalNumberAbsentHigh,
  isNativeTypedArray,
  nativeTypedArray,
  provenNoSafepoints,
  provenRecordFlows,
  provenRecordGuards,
  provenWordReturns,
  stableDescriptors,
  typedArrayIntegerElements,
  typedArrayLayout,
  typedArrayMarker,
  typedArrayScale,
  optionalNumberAbsentLow,
  recordDescriptorWords,
  recordVariantByteLength,
  recordVariantDescriptorOffset,
  recordVariantDescriptorSpan,
  recordVariantFieldCount,
  scalarByteLength,
  trackedManagedWrites,
  uncheckedListReadPrefix,
  uncheckedListWritePrefix,
  verify,
  visitInstructionOperands,
  visitTerminatorOperands,
  type Block,
  type FunctionIR,
  type GeneralTest,
  type Instruction,
  type ArrayAtomicOperation,
  type ModuleIR,
  type RecordField,
  type RecordLayout,
  type ScalarType,
  type NativeTypedArray,
  type Span,
  type Terminator,
  executableHostOperation,
} from "@tint/ir/scalar";
import {
  createAssembler,
  patchRelative,
  type RelativeFixup,
  type Address,
  type Condition,
  type Gpr,
  type Memory,
  type Xmm,
} from "../isa.ts";
import type { UnwindRange } from "@tint/abi/unwind";
import {
  collectionAfter,
  collectionBefore,
  collectionMetricBytes,
  collectionProbeArguments,
  createProbeEmission,
  type X64Probe,
  type X64SignpostSite,
} from "../probes.ts";
import {
  dwarfFramePointer,
  dwarfRbx,
  dwarfStackPointer,
  frameRows,
  frameSave,
  returnSave,
  resolveUnwind,
  type LabeledUnwind,
} from "../unwind.ts";
import {
  allocationStateOffset,
  allocatorEntryOffset,
  allocatorEnvironmentOffset,
  bits,
  byte,
  contextBytes,
  gpr,
  heapCursorOffset,
  heapEndOffset,
  hostedThreadEntryLabel,
  rip,
  imm,
  imageRelocations,
  label,
  managedBaseOffset,
  managedLengthOffset,
  mem,
  normal,
  resultBytes,
  resultPayload,
  thrown,
  setBoolean,
  word,
  xmm,
  type Emit,
  type ImageRelocations,
} from "./machine.ts";
import {
  emitSysVCall,
  emitSysVDynamicCall,
  emitSysVFixedScalarCall,
  emitSysVScalarDynamicCall,
  emitSysVMemory,
  sysVDynamicStackBytes,
  type CallSite,
  type ForeignTransition,
  sysVOutgoingBytes,
  sysVStagingBytes,
} from "./foreign.ts";
import { branch, emitHostCall, exactInteger } from "./host.ts";
import {
  beginTransition,
  endTransition,
  callbackKeyLabel,
  callbackThunksLabel,
  callbackThunkKey,
  emitCallbackThunk,
  planTransition,
  type CallbackThunk,
  type TransitionPlan,
} from "./callbacks.ts";
import {
  bitsFloat,
  createNumberEmission,
  float32Bits,
  floatBits,
  type FloatOperand,
} from "./numbers.ts";
import {
  inferValueTypes,
  isSingleWordRefType,
  maxSafeIntRegBound,
  x64PlanSlotHomes,
  x64PlanTemporaryRegisters,
  x64ProvenIntegerSlots,
} from "./registers.ts";
import { nativeSignatureTypeCode } from "../../scalar/signature.ts";
import { shareFrameSlots } from "../../scalar/slot-sharing.ts";
import { isOneByteText, stringTextBytes } from "../../scalar/string-text.ts";
import { emitExecutableMemory, serializeCode } from "./executable-memory.ts";
import {
  bindManagedABI,
  type ManagedABIRequest,
  type NativeManagedPointerImport,
} from "../../scalar/managed-abi.ts";
import {
  createCompactByteStackMapBuilder,
  rootHeadBinding,
  type SafepointEntry,
  type WideStackMapPlan,
} from "../../scalar/stack-maps.ts";
import { emitFrameStackMaps, isRootType } from "./stack-maps.ts";

export {
  imageRelocations,
  x64AddressPatcher,
  x64ModulePatcher,
} from "./machine.ts";
export { appendExitEntry } from "./exit-entry.ts";
export type { X64SignpostSite } from "../probes.ts";

export interface X64Function {
  readonly import?: true;
  readonly id: number;
  readonly name: string;
  readonly offset: number;
  readonly byteLength: number;
  readonly frame?: X64DebugFrame;
}
interface X64DebugFrame {
  readonly offset: number;
  readonly byteLength: number;
  readonly parameters: readonly X64DebugParameter[];
}
interface X64DebugParameter extends Span {
  readonly name: string;
  readonly type: "number" | "boolean";
  readonly frameOffset: number;
}
interface X64SourceRange extends Span {
  readonly offset: number;
  readonly byteLength: number;
}
export interface X64Module extends ImageRelocations {
  readonly code: Uint8Array;
  /** Optional chunked code writer (when present, `code` is empty and callers
   * stream instructions, pool data and stack maps directly into the image). */
  readonly codePlan?: CodePlan;
  readonly data: Uint8Array;
  readonly functions: readonly X64Function[];
  readonly imports: readonly string[];
  readonly hostedThreadFixups: readonly RelativeFixup[];
  readonly far: boolean;
  readonly linearAllocation: boolean;
  readonly generationalBarriers: boolean;
  readonly managedImports: readonly NativeManagedPointerImport[];
  readonly managedFixups: readonly X64ManagedReference[];
  readonly liveSlotOffset?: number;
  readonly jitDebug?: {
    readonly descriptorOffset: number;
    readonly registerOffset: number;
  };
  readonly signatures: readonly X64Signature[];
  readonly records: readonly X64Record[];
  readonly functionDescriptor?: X64Record;
  /** Data offsets of native typed error descriptors [TypeError, RangeError,
   * Error, ReferenceError] (-1 when absent), for allocation-free startup reporting. */
  readonly errorDescriptors?: readonly number[];
  readonly unwind: readonly UnwindRange[];
  readonly sourceRanges: readonly X64SourceRange[];
  readonly probes: readonly X64Probe[];
  readonly callbackKeyOffset?: number;
  readonly stackMaps: readonly {
    readonly codeOffset: number;
    readonly codeLength: number;
    readonly tableOffset: number;
  }[];
}
interface X64Signature {
  readonly functions: readonly number[];
  readonly offset: number;
  readonly parameters: readonly ScalarType[];
  readonly returnType: ScalarType | "void";
}
interface X64Record {
  readonly record: number;
  readonly offset: number;
}
export interface X64ManagedReference {
  readonly fixup: RelativeFixup;
  readonly import: number;
}
export interface X64ManagedOptions {
  readonly mode: "service" | "live";
  readonly bindings?: ManagedABIRequest;
  readonly functions: readonly number[];
  readonly records: readonly number[];
  /** Standalone managed units linked without an ELF GOT inline byte helpers. */
  readonly inlineBytes?: boolean;
}
export interface X64Diagnostic {
  readonly code: "INVALID_IR" | "UNSUPPORTED" | "FRAME_LIMIT" | "ENCODING";
  readonly message: string;
  readonly function: number | undefined;
  readonly block: number | undefined;
  readonly span: Span | undefined;
}
export type X64Emission =
  | { readonly ok: true; readonly value: X64Module }
  | { readonly ok: false; readonly error: X64Diagnostic };

interface Argument {
  readonly slot: number;
  readonly type: ScalarType;
  readonly kind: "integer" | "float" | "stack";
  readonly index: number;
}

const rax = gpr(0);
const eax = word(0);
const edx = word(2);
const r8d = word(8);
const r9d = word(9);
const r10d = word(10);
const r11d = word(11);
/** The 32-bit length of the string at `base`: the low half of its length
 * word, whose high half is its index field (nativeStringIndexFieldOffset). */
function length32(base: number): Memory<32> {
  return { ...mem(base, nativeStringLengthOffset), width: 32 };
}
/** The index field of the string at `base`. */
function indexField32(base: number): Memory<32> {
  return { ...mem(base, nativeStringIndexFieldOffset), width: 32 };
}
const rsp = gpr(4);
const rbp = gpr(5);
const context = gpr(7);
const environment = gpr(6);
const receiver = gpr(2);
const result = gpr(1);
const scratch = gpr(11);
const contextReg = gpr(3); // RBX: callee-saved pinned context pointer
const trapLabel = "trap";
const clearAllocationLabel = "clear-allocation";
const rememberLabel = "remember-old-object";
const allocateCallLabel = "allocate-call";
const allocateFinishLabel = "allocate-finish";
const stringEqualLabel = "tint:string-equal";

type ElementBytes = 1 | 2 | 4 | 8;
function arrayWidth(type: ScalarType): ElementBytes {
  const array = nativeTypedArray(type);
  if (array === undefined) throw "typed array width invariant";
  return typedArrayLayout(array).elementBytes;
}
function generalTag(type: string): number {
  return type === "number"
    ? 1
    : type === "boolean"
      ? 2
      : type === "string"
        ? 3
        : 5;
}
function align16(bytes: number): number {
  return Math.ceil(bytes / 16) * 16;
}
function frame(offset: number): Memory<64> {
  return mem(5, offset);
}
function functionLabel(id: number): string {
  return "function:" + String(id);
}
function blockLabel(id: number, block: number): string {
  return functionLabel(id) + ":block:" + String(block);
}
function argumentLayout(fn: FunctionIR): Argument[] {
  const args: Argument[] = [];
  let general = 8,
    float = 0,
    stack = 0;
  for (const slot of fn.parameters) {
    if (slot === undefined) throw "parameter slot invariant";
    const type = fn.slots[slot];
    if (type === undefined) throw "parameter type invariant";
    if (type === "number" && float < 8)
      args.push({ slot, type, kind: "float", index: float++ });
    else if (type !== "number" && general < 10)
      args.push({ slot, type, kind: "integer", index: general++ });
    else {
      args.push({ slot, type, kind: "stack", index: stack });
      stack += 8;
    }
  }
  return args;
}
function copy(emit: Emit, from: Memory<64>, to: Memory<64>): void {
  emit({ op: "mov", dst: rax, src: from });
  emit({ op: "mov", dst: to, src: rax });
}

export function emitModule(
  module: ModuleIR,
  host?: PosixHostFacts,
  generational: boolean = false,
  inlineAllocation: boolean = true,
  debugSpans: boolean = false,
  signposts: readonly X64SignpostSite[] = [],
  allocationProbes: boolean = false,
  far: boolean = false,
  managed?: X64ManagedOptions,
  jitDebug: boolean = false,
  workerFunctions?: ReadonlySet<string>,
  /** See trustedExecutableCode in the arm64 emitter's options. */
  trustedExecutableCode: boolean = false,
  /** Optional hook called once a function's body has been emitted so callers
   * with a bounded managed heap can drop its IR blocks before assembler
   * finalization allocates the contiguous output buffer. */
  releaseFunction?: (id: number) => void,
  /** Stream encoded byte chunks, pool data and stack maps via `codePlan`
   * instead of materializing an intermediate contiguous `code` buffer. */
  streamCodePlan: boolean = false,
): X64Emission {
  const verified = verify(module);
  if (!verified.ok)
    return {
      ok: false,
      error: {
        code: "INVALID_IR",
        message: verified.error.message,
        function: verified.error.function,
        block: verified.error.block,
        span: undefined,
      },
    };
  const scriptEntry = module.functions.find((fn) => fn?.scriptEntry === true);
  if (scriptEntry !== undefined)
    return {
      ok: false,
      error: {
        code: "UNSUPPORTED",
        message: "x86-64 scalar: native JavaScript entry ABI",
        function: scriptEntry.id,
        block: undefined,
        span: undefined,
      },
    };

  let functionId: number | undefined;
  let blockId: number | undefined;
  let span: Span | undefined;
  let failure: X64Diagnostic | undefined;
  function fail(code: X64Diagnostic["code"], message: string): never {
    failure = {
      code,
      message: "x86-64 scalar: " + message,
      function: functionId,
      block: blockId,
      span,
    };
    throw message;
  }

  const assembler = createAssembler(far);
  let instructionCount = 0;
  const unwind: LabeledUnwind[] = [];
  const resolvedUnwind: UnwindRange[] = [];
  const sourceLabels: { readonly name: string; readonly span: Span }[] = [];
  const debugFrames = new Map<number, readonly X64DebugParameter[]>();
  const stackMapBuilder =
    host === undefined ? undefined : createCompactByteStackMapBuilder();
  const emit: Emit = (insn) => {
    switch (insn.op) {
      case "add":
      case "sub":
      case "cmp":
      case "and":
      case "or":
      case "xor": {
        const src = insn.src;
        if (
          insn.dst.width !== 8 &&
          src.kind === "imm32" &&
          src.value >= -128 &&
          src.value <= 127
        ) {
          const shortSrc: { readonly kind: "imm8"; readonly value: number } = {
            kind: "imm8",
            value: src.value,
          };
          if (insn.op === "add")
            assembler.instruction({ op: "add", dst: insn.dst, src: shortSrc });
          else if (insn.op === "sub")
            assembler.instruction({ op: "sub", dst: insn.dst, src: shortSrc });
          else if (insn.op === "cmp")
            assembler.instruction({ op: "cmp", dst: insn.dst, src: shortSrc });
          else if (insn.op === "and")
            assembler.instruction({ op: "and", dst: insn.dst, src: shortSrc });
          else if (insn.op === "or")
            assembler.instruction({ op: "or", dst: insn.dst, src: shortSrc });
          else
            assembler.instruction({ op: "xor", dst: insn.dst, src: shortSrc });
          instructionCount++;
          return;
        }
        break;
      }
      default:
        break;
    }
    assembler.instruction(insn);
    instructionCount++;
  };
  const policy = host?.signposts;
  const probes = createProbeEmission(
    emit,
    policy?.kind === "elf-usdt" ? policy.provider : "tint",
  );
  function markSource(span: Span): void {
    if (!debugSpans) return;
    const name = "source:" + String(sourceLabels.length);
    emit({ op: "label", name });
    sourceLabels.push({ name, span });
  }
  const numbers = createNumberEmission(emit);
  const constants: Word64[] = [];
  const constantOffsets = new Map<string, number>();
  const strings = new Map<
    string,
    { readonly value: string; readonly offset: number }
  >();
  const descriptors = new Map<
    string,
    { readonly offset: number; readonly words: readonly number[] }
  >();
  let poolBytes = 0;
  const live = managed?.mode === "live";
  const debugDescriptor = "tint:jit-debug-descriptor";
  const debugRegister = "tint:jit-debug-register";
  function poolWords(name: string, words: readonly number[]): void {
    descriptors.set(name, { offset: poolBytes, words });
    poolBytes += words.length * 8;
  }
  const abiRequests: NativeManagedPointerImport[] = [];
  const entryImports = new Map<number, number>();
  const signatureImports = new Map<number, number>();
  const recordImports = new Map<number, number>();
  const managedNames = new Map<string, number>();
  const recordNames = new Map<number, string>();
  const signatureMembers = new Map<string, number[]>();
  let brand: number | undefined;
  function importedAddress(index: number): Memory<64> {
    const name = "managed:" + String(index);
    if (!managedNames.has(name)) {
      managedNames.set(name, index);
      poolWords(name, [0]);
    }
    return rip(name);
  }
  function address(dst: Gpr<64>, source: Memory<64>): void {
    const from = source.address;
    if (live && from.kind === "rip") {
      const ref = from.disp;
      if (typeof ref !== "number" && managedNames.has(ref.label)) {
        emit({ op: "mov", dst, src: source });
        return;
      }
    }
    emit({ op: "lea", dst, src: source });
  }
  function functionAddress(id: number): Memory<64> {
    const imported = entryImports.get(id);
    return imported === undefined
      ? rip(functionLabel(id))
      : importedAddress(imported);
  }
  const functionRecord = module.records?.length ?? 0;
  const functionLayout: RecordLayout = {
    byteLength: nativeFunctionByteLength,
    fields: [
      {
        offset: nativeFunctionEnvironmentOffset,
        type: "optional-reference",
        mutable: false,
      },
    ],
  };
  const errorRecord = functionRecord + 1;
  const errorLayout: RecordLayout = {
    byteLength: 16,
    fields: [{ offset: 8, type: "string", mutable: false }],
  };
  let firstLocalRecordName: string | undefined;
  let lastLocalRecordName: string | undefined;
  function descriptor(record: number): Memory<64> {
    const imported =
      record === functionRecord ? brand : recordImports.get(record);
    if (imported !== undefined) return importedAddress(imported);
    const name = "record:" + String(record);
    if (!descriptors.has(name)) {
      const layout =
        record === functionRecord
          ? functionLayout
          : record >= errorRecord
            ? errorLayout
            : module.records?.[record];
      if (layout === undefined) throw "x86-64 record layout invariant";
      const references: number[] = [];
      const generals: number[] = [];
      for (const field of layout.fields) {
        if (field === undefined) throw "x86-64 record field invariant";
        if (field.type === "general") generals.push(field.offset);
        else if (isRootType(field.type)) references.push(field.offset);
      }
      const words = [layout.byteLength, references.length];
      for (const offset of references)
        if (offset !== undefined) words.push(offset);
      words.push(generals.length);
      for (const offset of generals)
        if (offset !== undefined) words.push(offset);
      if (record < functionRecord)
        poolWords("record-prefix:" + String(record), [record]);
      poolWords(name, words);
      const variants = layout.variants;
      if (variants !== undefined) {
        for (let v = 0; v < variants.length; v++)
          poolWords(name + ":v" + String(v), recordDescriptorWords(layout, v));
      }
      if (
        managed !== undefined ||
        record === functionRecord ||
        record >= errorRecord
      )
        recordNames.set(record, name);
    }
    return rip(name);
  }
  function literal(value: string): Memory<64> {
    const name = "literal:" + value;
    if (!strings.has(name)) {
      strings.set(name, { value, offset: poolBytes });
      // The canonical kind, with at least eight data bytes like heap strings.
      poolBytes +=
        Math.ceil(
          (nativeStringDataOffset + Math.max(stringTextBytes(value), 8)) / 8,
        ) * 8;
    }
    return rip(name);
  }
  const external = new Map<string, ImageAddressTarget>();
  const imports = new Set<string>();
  const callbackThunks = new Map<string, CallbackThunk>();
  let needsCallbackKey = false;
  function thunkAddress(thunk: CallbackThunk): Memory<64> {
    const name = callbackThunksLabel + ":" + callbackThunkKey(thunk);
    callbackThunks.set(name, thunk);
    needsCallbackKey = true;
    return rip(name);
  }
  const collectorWorker = "tint:collector-worker-entry";
  let needsCollectorWorker = false;
  function importSlot(symbol: string): Memory<64> {
    imports.add(symbol);
    const key = "import:" + symbol;
    external.set(key, { kind: "import", name: symbol });
    return rip(key);
  }
  function foreign(symbol: string): void {
    emit({ op: "call", target: importSlot(symbol) });
  }
  /** Live code and standalone service units have no ELF GOT. Use the same
   * caller-clobbered operands as the libc leaves for overlapping moves and
   * byte equality. */
  function bytesOperation(symbol: string): void {
    if (!live && managed?.inlineBytes !== true) {
      foreign(symbol);
      return;
    }
    const dst = gpr(7),
      src = gpr(6),
      left = gpr(2);
    const site = "live-bytes:" + String(instructionCount);
    const done = site + ":done",
      loop = site + ":loop";
    const destination: Memory<8> = { ...mem(7, 0), width: 8 };
    const source: Memory<8> = { ...mem(6, 0), width: 8 };
    emit({ op: "xor", dst: eax, src: eax });
    emit({ op: "test", dst: left, src: left });
    branch(emit, "e", done);
    if (symbol === (host?.symbolPrefix ?? "") + "memcmp") {
      emit({ op: "label", name: loop });
      emit({ op: "mov", dst: byte(0), src: destination });
      emit({ op: "sub", dst: byte(0), src: source });
      branch(emit, "ne", done);
      emit({ op: "add", dst, src: imm(1) });
      emit({ op: "add", dst: src, src: imm(1) });
      emit({ op: "sub", dst: left, src: imm(1) });
      branch(emit, "ne", loop);
    } else {
      const reverse = site + ":reverse";
      emit({ op: "cmp", dst, src });
      branch(emit, "a", reverse);
      emit({ op: "label", name: loop });
      emit({ op: "mov", dst: byte(0), src: source });
      emit({ op: "mov", dst: destination, src: byte(0) });
      emit({ op: "add", dst, src: imm(1) });
      emit({ op: "add", dst: src, src: imm(1) });
      emit({ op: "sub", dst: left, src: imm(1) });
      branch(emit, "ne", loop);
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: reverse });
      emit({ op: "sub", dst: left, src: imm(1) });
      const from: Memory<8> = {
        kind: "mem",
        width: 8,
        address: { kind: "base", base: 6, index: 2, disp: 0 },
      };
      const to: Memory<8> = {
        kind: "mem",
        width: 8,
        address: { kind: "base", base: 7, index: 2, disp: 0 },
      };
      emit({ op: "mov", dst: byte(0), src: from });
      emit({ op: "mov", dst: to, src: byte(0) });
      branch(emit, "ne", reverse);
    }
    emit({ op: "label", name: done });
  }

  const argumentsByFunction: Argument[][] = [];

  const signatures: { parameters: string; name: string }[] = [];
  const discardSignatures = new Map<string, Set<string>>();
  const addressTakenSignatures = new Set<string>();
  // Pre-classify cacheListVectors helpers so x86-64 inlines them directly
  // instead of emitting nested full-frame calls inside loops.
  // listReadModes: 1 = unchecked readu, 2 = cached readv.
  const listReadModes = new Uint8Array(module.functions.length);
  const listWriteUnchecked = new Uint8Array(module.functions.length);
  // Header record ID + 1 (0 means not that helper).
  const listVectorHeaders = new Uint32Array(module.functions.length);
  const listLengthHeaders = new Uint32Array(module.functions.length);
  function inlineListNoCall(target: number): boolean {
    return (
      listReadModes[target] === 1 ||
      listWriteUnchecked[target] === 1 ||
      (listVectorHeaders[target] ?? 0) > 0 ||
      (listLengthHeaders[target] ?? 0) > 0
    );
  }
  let wordReturns: Uint8Array | undefined;
  let noSafepoints: Uint8Array | undefined;
  let stableGuards = false;
  let recordFlows: readonly Uint8Array[] | undefined;
  let scriptEntryFields: ReadonlySet<number> | undefined;
  function signature(target: number): Memory<64> {
    const imported = signatureImports.get(target);
    if (imported !== undefined) return importedAddress(imported);
    const fn = module.functions[target];
    const args = argumentsByFunction[target];
    const shape = signatures[target];
    if (fn === undefined || args === undefined || shape === undefined)
      throw "x86-64 signature invariant";
    if (!descriptors.has(shape.name)) {
      const words = [
        nativeSignatureVersion,
        nativeSignatureHeaderByteLength +
          args.length * nativeSignatureParameterByteLength,
        args.length,
        nativeSignatureTypeCode(fn.returnType),
      ];
      for (const arg of args)
        if (arg !== undefined) words.push(nativeSignatureTypeCode(arg.type));
      poolWords(shape.name, words);
    }
    if (managed !== undefined) {
      let members = signatureMembers.get(shape.name);
      if (members === undefined) {
        members = [];
        signatureMembers.set(shape.name, members);
      }
      if (!members.includes(target)) members.push(target);
    }
    return rip(shape.name);
  }

  function constant(value: number): Memory<64> {
    const bits = encodeFloat64(value);
    const key = "constant:" + String(bits.hi) + ":" + String(bits.lo);
    if (!constantOffsets.has(key)) {
      constantOffsets.set(key, constants.length * 8);
      constants.push(bits);
    }
    return {
      kind: "mem",
      width: 64,
      address: { kind: "rip", disp: label(key) },
    };
  }

  function body(fn: FunctionIR): void {
    assembler.beginScope();
    const scriptEntryCallees = scriptEntryCalleeValues(
      fn,
      scriptEntryFields,
      module,
    );
    const fnLabel = functionLabel(fn.id);
    const interruptible =
      workerFunctions?.has(
        fn.name.endsWith("$direct$ref")
          ? fn.name.slice(0, -11)
          : fn.name.endsWith("$direct")
            ? fn.name.slice(0, -7)
            : fn.name,
      ) === true;
    // Worker functions poll for stop requests at loop headers and, when they
    // call, on entry (as on AArch64); a function whose loops exceed the
    // analysis budget keeps the per-call and per-allocation polls.
    const stopLoops = interruptible ? naturalLoops(fn, 1000000) : undefined;
    const callSitePolls = interruptible && stopLoops === undefined;
    const pollHeaders = new Set<number>();
    let pollEntry = false;
    if (stopLoops !== undefined) {
      for (const loop of stopLoops.loops) {
        if (loop === undefined) throw "stop poll loop invariant";
        pollHeaders.add(loop.header);
      }
      for (const block of fn.blocks) {
        if (block === undefined) throw "stop poll block invariant";
        for (const op of block.instructions)
          if (
            op !== undefined &&
            (op.kind === "call" || op.kind === "call-indirect")
          )
            pollEntry = true;
      }
    }
    const fnEnd = fnLabel + ":end";
    const done = fnLabel + ":return";
    const slots: number[] = [];
    const homes = new Map<number, number>();
    const types = new Map<number, ScalarType>();
    const constantNumbers = new Map<number, number>();
    const savedRbx = -8,
      savedResult = -16;
    const callResult = savedResult - resultBytes;
    const savedEnvironment =
      fn.environment !== undefined || fn.closureEnvironment !== undefined
        ? callResult - 8
        : undefined;
    const savedAllocationSize = (savedEnvironment ?? callResult) - 8;
    const signpost = signposts.find(
      (site) => site !== undefined && site.name === fn.name,
    );
    let depth = -(generational
      ? savedAllocationSize
      : (savedEnvironment ?? callResult));
    // Infer value types up front so slot homing, temporary register allocation,
    // barrier elision, and XMM/GPR preservation predicates have exact types.
    inferValueTypes(fn, module, types);
    const barrierElision: BarrierElisionPlan | undefined = generational
      ? planBarrierElision(
          fn,
          noSafepoints,
          (id) => {
            const type = types.get(id);
            if (type === undefined) throw "value type invariant";
            return type;
          },
          2000000,
        )
      : undefined;
    const flowGuards =
      recordFlows === undefined ? undefined : recordFlows[fn.id];
    const chainGuards = provenRecordGuards(
      fn,
      Math.min(100000, types.size * 8 + fn.blocks.length * 8 + 256),
      stableGuards,
    );
    const layoutPairs = new Map<number, readonly number[]>();
    const joinGuards = dataflowRecordGuards(
      fn,
      2000000,
      stableGuards,
      undefined,
      undefined,
      layoutPairs,
    );
    if (joinGuards === undefined) layoutPairs.clear();
    let recordGuards = chainGuards ?? joinGuards;
    if (chainGuards !== undefined && joinGuards !== undefined) {
      const merged = new Uint8Array(fn.blocks.length);
      for (let b = 0; b < merged.length; b++) {
        merged[b] = chainGuards[b] === 1 || joinGuards[b] === 1 ? 1 : 0;
      }
      recordGuards = merged;
    }
    const dispatch = recordDispatchChains(fn, module.records, (block) => {
      if (recordGuards !== undefined && recordGuards[block] === 1) return false;
      return flowGuards === undefined || ((flowGuards[block] ?? 0) & 1) === 0;
    });
    const fusedAccesses = fusedPropertyAccesses(fn);
    const knownObjects = knownObjectFacts(fn, fusedAccesses);
    const knownObjectTag = knownObjects?.tagKnown;
    const knownObjectRecord = knownObjects?.recordKnown;
    const knownBoolTrue = knownObjects?.boolKnownTrue;
    const knownBoolFalse = knownObjects?.boolKnownFalse;
    const knownEqTags = knownGeneralEqualTags(fn, (id) => {
      const type = types.get(id);
      if (type === undefined) throw "value type invariant";
      return type;
    });
    let currentFusion: FusedPropertyAccess | undefined = undefined;
    const forceIndex =
      signpost !== undefined && signpost.metrics === true
        ? signpost.force
        : undefined;
    const forceSlot =
      forceIndex === undefined ? undefined : fn.parameters[forceIndex];
    const eligibleIntSlot = x64ProvenIntegerSlots(
      fn,
      wordReturns,
      debugSpans,
      forceSlot,
    );
    const slotHomePlan = x64PlanSlotHomes(
      fn,
      eligibleIntSlot,
      inlineListNoCall,
      types,
      debugSpans,
      forceSlot,
      signpost === undefined,
    );
    const slotIntReg = new Int8Array(fn.slots.length);
    const slotGprReg = new Int8Array(fn.slots.length);
    const slotXmmReg = new Int8Array(fn.slots.length);
    slotIntReg.fill(-1);
    slotGprReg.fill(-1);
    slotXmmReg.fill(-1);
    const usedCalleeRegs: number[] = [];
    const savedCalleeOff: number[] = [];
    const floatSlotCount =
      slotHomePlan === undefined ? 0 : slotHomePlan.floatCount;
    const entryLiveSlots =
      slotHomePlan === undefined ? undefined : slotHomePlan.entryLive;
    if (slotHomePlan !== undefined) {
      const planRegs = slotHomePlan.registers;
      for (let s = 0; s < fn.slots.length; s++) {
        const encoded = planRegs[s] ?? 0;
        if (encoded === 0) continue;
        if (encoded >= 32) {
          const gprIndex = encoded - 32;
          if (eligibleIntSlot[s] === 1) slotIntReg[s] = gprIndex;
          else slotGprReg[s] = gprIndex;
        } else {
          slotXmmReg[s] = encoded;
        }
      }
      for (const reg of slotHomePlan.saved) {
        if (reg === undefined) continue;
        usedCalleeRegs.push(reg);
        depth += 8;
        savedCalleeOff.push(-depth);
      }
    }
    let outgoing = 0;
    let needsForeign = false;
    let needsHostContext = false;
    let needsExecutableMemory = false;
    let transitionCapacity = 0;
    const transitions = new Map<Instruction, TransitionPlan>();
    const plans = new Map<Instruction, CCallLayout>();
    // Slots of one type whose live ranges never meet share an offset
    // (shareFrameSlots), as on AArch64: frames of large functions such as
    // the compiler's recursive checker stay small. Parameters, the receiver
    // and exception slots keep their own words. Stack maps list only live
    // slots, so a shared word always holds the occupying slot's value.
    let slotBytes = 0;
    for (const type of fn.slots) {
      if (type === undefined) throw "slot layout invariant";
      slotBytes += scalarByteLength(type);
    }
    const privateSlots = new Uint8Array(fn.slots.length);
    for (let s = 0; s < fn.slots.length; s++) {
      if (
        (slotIntReg[s] ?? -1) >= 0 ||
        (slotGprReg[s] ?? -1) >= 0 ||
        (slotXmmReg[s] ?? -1) >= 0
      )
        privateSlots[s] = 1;
    }
    if (fn.receiverSlot !== undefined) privateSlots[fn.receiverSlot] = 1;
    for (const parameter of fn.parameters) {
      if (parameter === undefined) throw "parameter slot invariant";
      privateSlots[parameter] = 1;
    }
    for (const block of fn.blocks) {
      if (block === undefined) throw "block invariant";
      const handler = block.exception;
      if (handler !== undefined) privateSlots[handler.slot] = 1;
    }
    const sharing =
      slotBytes > 64
        ? shareFrameSlots(
            fn,
            (slot) => privateSlots[slot] !== 1,
            Number.MAX_SAFE_INTEGER,
            undefined,
            false,
          )
        : undefined;
    const groupOffsets: number[] = [];
    for (let slot = 0; slot < fn.slots.length; slot++) {
      const type = fn.slots[slot];
      if (type === undefined) throw "slot layout invariant";
      if (
        (slotIntReg[slot] ?? -1) >= 0 ||
        (slotGprReg[slot] ?? -1) >= 0 ||
        (slotXmmReg[slot] ?? -1) >= 0
      ) {
        slots.push(0);
        continue;
      }
      const group = sharing === undefined ? -1 : (sharing.color[slot] ?? 0) - 1;
      const shared = group < 0 ? undefined : groupOffsets[group];
      if (shared !== undefined) {
        slots.push(shared);
        continue;
      }
      depth += scalarByteLength(type);
      slots.push(-depth);
      if (group >= 0) groupOffsets[group] = -depth;
    }
    // Loads whose slot storage (frame word or physical register) is not
    // overwritten before their last use in the block alias directly to it.
    // Key register-homed slots by physical register so slots sharing one
    // register via interference coloring never alias across each other's stores.
    const slotStorage = new Uint32Array(fn.slots.length);
    for (let slot = 0; slot < fn.slots.length; slot++) {
      const ir = slotIntReg[slot] ?? -1;
      if (ir >= 0) {
        slotStorage[slot] = (0x40000000 | (32 + ir)) >>> 0;
        continue;
      }
      const gr = slotGprReg[slot] ?? -1;
      if (gr >= 0) {
        slotStorage[slot] = (0x40000000 | (32 + gr)) >>> 0;
        continue;
      }
      const xr = slotXmmReg[slot] ?? -1;
      if (xr >= 0) {
        slotStorage[slot] = (0x40000000 | xr) >>> 0;
        continue;
      }
      const offset = slots[slot];
      if (offset === undefined) throw "slot layout invariant";
      slotStorage[slot] = -offset >>> 3;
    }
    const valueIds = createNumberIndex();
    const slotAliases = aliasedSlotLoads(
      fn,
      Number.MAX_SAFE_INTEGER,
      valueIds,
      slotStorage,
    );
    function isAliasedLoad(id: number): boolean {
      if (slotAliases === undefined) return false;
      const key = valueIds.lookup(id);
      return key >= 0 && slotAliases[key] === 1;
    }
    // Pure non-safepoint instructions that write `home(id)` once at `define()`
    // (never using `home(id) + 8` as scratch) can write directly into a target
    // slot when followed by a single-use `store(slot, id)`.
    function isPureDirectStoreOp(op: Instruction): boolean {
      const kind: string = op.kind;
      switch (kind) {
        case "constant":
        case "unary":
        case "binary":
        case "reference-none":
        case "string-none":
        case "undefined":
        case "general-none":
        case "general-null":
        case "general-wrap":
        case "general-value":
        case "general-is":
        case "general-equal":
        case "general-record-is":
        case "optional-wrap":
        case "optional-value":
        case "optional-value-or":
        case "optional-present":
        case "reference-wrap":
        case "reference-value":
        case "string-reference":
        case "reference-string":
        case "string-wrap":
        case "string-value":
        case "string-present":
        case "array-length":
        case "array-element":
        case "array-read":
        case "array-valid":
        case "string-length":
        case "string-code-unit":
        case "record-read":
        case "record-has":
        case "reference-vector-read":
        case "reference-vector-length":
        case "word64-constant":
        case "word64-from-number":
        case "word64-to-number":
        case "word64-binary":
        case "word64-unary":
        case "word64-part":
        case "word64-from-parts":
          return true;
        default:
          return false;
      }
    }
    // Instructions allowed strictly between a direct-store producer `i` and
    // its single-use `store` at `j > i + 1`: pure, non-trapping, non-calling,
    // non-allocating operations that cannot observe the early write.
    function isSafeBetweenFusedStore(op: Instruction): boolean {
      const kind: string = op.kind;
      switch (kind) {
        case "constant":
        case "load":
        case "store":
        case "unary":
        case "binary":
        case "undefined":
        case "optional-wrap":
        case "optional-present":
        case "optional-value":
        case "optional-value-or":
        case "reference-none":
        case "string-none":
        case "general-none":
        case "general-null":
        case "general-wrap":
        case "general-is":
        case "word64-constant":
        case "word64-from-number":
        case "word64-to-number":
        case "word64-binary":
        case "word64-unary":
        case "word64-part":
        case "word64-from-parts":
        case "array-element":
        case "array-store":
        case "array-length":
        case "string-length":
          return true;
        default:
          return false;
      }
    }
    function isIntCompareOp(operator: string): boolean {
      return (
        operator === "<" ||
        operator === "<=" ||
        operator === ">" ||
        operator === ">=" ||
        operator === "===" ||
        operator === "!==" ||
        operator === "==" ||
        operator === "!="
      );
    }
    function isIntBitwiseOp(operator: string): boolean {
      return (
        operator === "&" ||
        operator === "|" ||
        operator === "^" ||
        operator === "<<" ||
        operator === ">>" ||
        operator === ">>>" ||
        operator === "imul"
      );
    }
    function isFusableIntBinaryOp(operator: string): boolean {
      return operator === "+" || operator === "-" || isIntBitwiseOp(operator);
    }
    function isIntArrayElementOp(op: Instruction): boolean {
      if (op.kind !== "array-element" || host === undefined) return false;
      const arr = nativeTypedArray(types.get(op.array));
      return arr !== undefined && typedArrayIntegerElements(arr);
    }
    function isXmmProducerOp(
      op: Instruction,
      type: ScalarType | undefined,
    ): boolean {
      if (type !== "number" && type !== "optional-number") return false;
      const kind: string = op.kind;
      switch (kind) {
        case "constant":
        case "unary":
        case "binary":
        case "undefined":
        case "optional-wrap":
        case "optional-value":
        case "optional-value-or":
        case "word64-to-number":
        case "word64-part":
        case "record-read":
        case "element-count":
          return true;
        case "array-element":
        case "array-read":
        case "array-length":
        case "array-byte-length":
        case "array-byte-offset":
        case "array-buffer-byte-length":
        case "string-length":
        case "string-code-unit":
        case "reference-vector-length":
          return host !== undefined;
        default:
          return false;
      }
    }
    function isGprProducerOp(
      op: Instruction,
      type: ScalarType | undefined,
    ): boolean {
      if (type !== "boolean" && type !== "word64" && !isSingleWordRefType(type))
        return false;
      if (op.kind === "binary") {
        const leftType = types.get(op.left);
        if (leftType === "string" || leftType === "optional-string")
          return false;
        return true;
      }
      if (op.kind === "call") {
        return (
          op.environment === undefined &&
          (listReadModes[op.target] === 1 ||
            (listVectorHeaders[op.target] ?? 0) > 0)
        );
      }
      const kind: string = op.kind;
      switch (kind) {
        case "constant":
        case "unary":
        case "reference-none":
        case "reference-wrap":
        case "reference-value":
        case "string-reference":
        case "reference-string":
        case "string-none":
        case "string-wrap":
        case "string-value":
        case "string-present":
        case "string-two-byte":
        case "record-read":
        case "record-has":
        case "reference-vector-is":
        case "reference-vector-read":
        case "array-valid":
        case "optional-present":
        case "boolean-present":
        case "boolean-value":
        case "word64-constant":
        case "word64-from-number":
        case "word64-binary":
        case "word64-unary":
        case "word64-from-parts":
        case "array-word64-element":
        case "general-value":
        case "general-is":
        case "general-record-is":
        case "error-is":
        case "error-message":
        case "closure-environment":
        case "function-environment":
        case "array-buffer":
        case "element-storage":
          return true;
        default:
          return false;
      }
    }
    function isIndexOperandOp(op: Instruction, operand: number): boolean {
      switch (op.kind) {
        case "array-element":
        case "array-read":
        case "array-valid":
        case "array-word64-element":
        case "string-code-unit":
        case "reference-vector-read":
        case "record-slot-read":
        case "element-load":
        case "general-element-load":
        case "general-slot-load":
          return operand === op.index;
        case "array-write":
        case "array-store":
        case "array-word64-store":
        case "reference-vector-write":
        case "record-slot-write":
        case "element-store":
        case "general-element-store":
        case "general-slot-store":
          // A store like `arr[i] = i` uses `i` as both index and value;
          // only treat `operand` as an index-only use when it is not also
          // consumed as the stored value.
          return operand === op.index && operand !== op.value;
        case "bytes-load":
        case "bytes-word64-load":
        case "bytes-word64-store":
          return operand === op.offset;
        case "bytes-store":
          return operand === op.offset && operand !== op.value;
        case "call": {
          if (
            op.environment !== undefined ||
            (listReadModes[op.target] !== 1 &&
              listReadModes[op.target] !== 2 &&
              listWriteUnchecked[op.target] !== 1) ||
            operand !== op.arguments[2] ||
            op.receiver === operand
          )
            return false;
          for (let i = 0; i < op.arguments.length; i++) {
            if (i !== 2 && op.arguments[i] === operand) return false;
          }
          return true;
        }
        default:
          return false;
      }
    }
    // Per-function register/value location tables.
    const intRegOf = new Map<number, number>();
    const intConstOf = new Map<number, number>();
    const gprRegOf = new Map<number, number>();
    const xmmRegOf = new Map<number, number>();
    const elidedIntLoad = new Set<number>();
    const elidedIntConst = new Set<number>();
    const elidedGprLoad = new Set<number>();
    const elidedXmmLoad = new Set<number>();
    const fusedIntStoreTarget = new Map<number, number>();
    const fusedXmmStoreTarget = new Map<number, number>();
    const fusedGprStoreTarget = new Map<number, number>();
    const directStackSlotTarget = new Map<number, number>();
    const skipStoreIds = new Set<number>();
    const intTempProducers = new Set<number>();
    const regTempIds = new Set<number>();
    const registerHomedValues = new Set<number>();

    const allLastUse = new Map<number, number>();
    const allUseCount = new Map<number, number>();
    const candIntLoadAll = new Map<number, number>();
    const candGprLoadAll = new Map<number, number>();
    const candXmmLoadAll = new Map<number, number>();
    const candIntConstAll = new Map<number, number>();
    const candIntTempAll = new Set<number>();
    // Track per-value integer-add depth (0 for 32-bit/safe-int seeds, <= 2 for
    // chained +/- so intermediate sums stay well within +/-2^50 < 2^53).
    const intAddDepth = new Map<number, number>();
    // Track per-block aliased load storage keys and max lastUse for store fusion.
    const blockAliasedLoads = new Map<
      number,
      { readonly id: number; readonly key: number }[]
    >();
    let compactCount = 0;
    for (const block of fn.blocks) {
      if (block === undefined) throw "block invariant";
      const aliasedList: { readonly id: number; readonly key: number }[] = [];
      blockAliasedLoads.set(block.id, aliasedList);
      for (let i = 0; i < block.instructions.length; i++) {
        const op = block.instructions[i];
        if (op === undefined) throw "instruction invariant";
        const id = instructionResult(op);
        if (id !== undefined) {
          const dense = valueIds.intern(id);
          if (dense >= compactCount) compactCount = dense + 1;
        }
        visitInstructionOperands(op, (operand) => {
          allLastUse.set(operand, i);
          allUseCount.set(operand, (allUseCount.get(operand) ?? 0) + 1);
        });
      }
      visitTerminatorOperands(block.terminator, (operand) => {
        allLastUse.set(operand, block.instructions.length);
        allUseCount.set(operand, (allUseCount.get(operand) ?? 0) + 1);
      });
      for (let i = 0; i < block.instructions.length; i++) {
        const op = block.instructions[i];
        if (op === undefined) throw "instruction invariant";
        if (op.kind === "load" && isAliasedLoad(op.id)) {
          aliasedList.push({ id: op.id, key: slotStorage[op.slot] ?? 0 });
          const ir = slotIntReg[op.slot] ?? -1;
          const gr = slotGprReg[op.slot] ?? -1;
          const xr = slotXmmReg[op.slot] ?? -1;
          if (ir >= 0) {
            candIntLoadAll.set(op.id, ir);
            intRegOf.set(op.id, ir);
            intAddDepth.set(op.id, 0);
          } else if (gr >= 0) {
            candGprLoadAll.set(op.id, gr);
            gprRegOf.set(op.id, gr);
          } else if (xr >= 0) {
            candXmmLoadAll.set(op.id, xr);
            xmmRegOf.set(op.id, xr);
          }
        } else if (op.kind === "constant") {
          const val = op.value;
          if (
            typeof val === "number" &&
            Number.isSafeInteger(val) &&
            (val !== 0 || 1 / val > 0) &&
            Math.abs(val) <= maxSafeIntRegBound
          ) {
            candIntConstAll.set(op.id, val);
            intConstOf.set(op.id, val);
            intAddDepth.set(op.id, 0);
          }
        }
      }
    }
    // Helper: can instruction `i` write directly into `targetSlot` and skip its
    // single-use `store` at `j > i`?
    function canFuseStoreAt(
      block: Block,
      i: number,
      j: number,
      targetSlot: number,
    ): boolean {
      if (j <= i || j >= block.instructions.length) return false;
      const storeOp = block.instructions[j];
      if (storeOp === undefined || storeOp.kind !== "store") return false;
      if (storeOp.slot !== targetSlot) return false;
      if (j === i + 1) return true;
      if (block.exception !== undefined) return false;
      const targetKey = slotStorage[targetSlot] ?? 0;
      const aliasedList = blockAliasedLoads.get(block.id);
      if (aliasedList !== undefined) {
        for (const entry of aliasedList) {
          if (
            entry !== undefined &&
            entry.key === targetKey &&
            (allLastUse.get(entry.id) ?? -1) > i
          )
            return false;
        }
      }
      for (let k = i + 1; k < j; k++) {
        const mid = block.instructions[k];
        if (mid === undefined || !isSafeBetweenFusedStore(mid)) return false;
        if (
          (mid.kind === "load" || mid.kind === "store") &&
          (slotStorage[mid.slot] ?? 0) === targetKey
        )
          return false;
      }
      return true;
    }
    // Pass 1: identify block-local unboxed integer temporary candidates (e.g.
    // `i - 1`, `i + 1`, bitwise chains, lengths, in-bounds code-unit loads)
    // and non-adjacent direct-to-slot fusions.
    for (const block of fn.blocks) {
      if (block === undefined) throw "block invariant";
      const localIntTemps: number[] = [];
      for (let i = 0; i < block.instructions.length; i++) {
        const op = block.instructions[i];
        if (op === undefined) throw "instruction invariant";
        const id = instructionResult(op);
        if (id === undefined) continue;
        // Check single-use direct store fusion first.
        const singleUse = allUseCount.get(id) === 1;
        const j = singleUse ? (allLastUse.get(id) ?? -1) : -1;
        const storeOp =
          j > i && j < block.instructions.length
            ? block.instructions[j]
            : undefined;
        if (
          storeOp !== undefined &&
          storeOp.kind === "store" &&
          storeOp.value === id &&
          canFuseStoreAt(block, i, j, storeOp.slot)
        ) {
          const dstInt = slotIntReg[storeOp.slot] ?? -1;
          const dstXmm = slotXmmReg[storeOp.slot] ?? -1;
          const dstGpr = slotGprReg[storeOp.slot] ?? -1;
          if (dstInt >= 0) {
            const intProducer =
              (op.kind === "binary" &&
                isFusableIntBinaryOp(op.operator) &&
                (candIntLoadAll.has(op.left) ||
                  candIntConstAll.has(op.left) ||
                  candIntTempAll.has(op.left)) &&
                (candIntLoadAll.has(op.right) ||
                  candIntConstAll.has(op.right) ||
                  candIntTempAll.has(op.right))) ||
              (op.kind === "unary" &&
                (op.operator === "~" || op.operator === "uint32") &&
                (candIntLoadAll.has(op.operand) ||
                  candIntConstAll.has(op.operand) ||
                  candIntTempAll.has(op.operand))) ||
              (op.kind === "unary" && op.operator === "boolean-number") ||
              (host !== undefined &&
                (op.kind === "array-length" ||
                  op.kind === "string-length" ||
                  op.kind === "reference-vector-length" ||
                  (op.kind === "string-code-unit" && op.inBounds === true) ||
                  isIntArrayElementOp(op)));
            if (intProducer) {
              fusedIntStoreTarget.set(id, storeOp.slot);
              skipStoreIds.add(id);
              continue;
            }
          } else if (dstXmm >= 0) {
            if (isXmmProducerOp(op, types.get(id))) {
              fusedXmmStoreTarget.set(id, storeOp.slot);
              skipStoreIds.add(id);
              continue;
            }
          } else if (dstGpr >= 0) {
            if (isGprProducerOp(op, types.get(id))) {
              fusedGprStoreTarget.set(id, storeOp.slot);
              skipStoreIds.add(id);
              continue;
            }
          } else if (isPureDirectStoreOp(op)) {
            directStackSlotTarget.set(id, storeOp.slot);
            continue;
          }
        }
        // Check if `op` can be a block-local unboxed int64 temporary in rsi/rdi.
        if ((allUseCount.get(id) ?? 0) === 0) continue;
        if (op.kind === "binary" && isIntBitwiseOp(op.operator)) {
          if (
            (candIntLoadAll.has(op.left) ||
              candIntConstAll.has(op.left) ||
              candIntTempAll.has(op.left)) &&
            (candIntLoadAll.has(op.right) ||
              candIntConstAll.has(op.right) ||
              candIntTempAll.has(op.right))
          ) {
            candIntTempAll.add(id);
            intAddDepth.set(id, 0);
            localIntTemps.push(id);
          }
        } else if (
          op.kind === "binary" &&
          (op.operator === "+" || op.operator === "-")
        ) {
          const ld = intAddDepth.get(op.left);
          const rd = intAddDepth.get(op.right);
          if (ld !== undefined && rd !== undefined && ld <= 1 && rd <= 1) {
            candIntTempAll.add(id);
            intAddDepth.set(id, Math.max(ld, rd) + 1);
            localIntTemps.push(id);
          }
        } else if (
          op.kind === "unary" &&
          (op.operator === "~" || op.operator === "uint32") &&
          (candIntLoadAll.has(op.operand) ||
            candIntConstAll.has(op.operand) ||
            candIntTempAll.has(op.operand))
        ) {
          candIntTempAll.add(id);
          intAddDepth.set(id, 0);
          localIntTemps.push(id);
        } else if (op.kind === "unary" && op.operator === "boolean-number") {
          candIntTempAll.add(id);
          intAddDepth.set(id, 0);
          localIntTemps.push(id);
        } else if (
          host !== undefined &&
          (op.kind === "array-length" ||
            op.kind === "string-length" ||
            op.kind === "reference-vector-length" ||
            (op.kind === "string-code-unit" && op.inBounds === true) ||
            isIntArrayElementOp(op))
        ) {
          candIntTempAll.add(id);
          intAddDepth.set(id, 0);
          localIntTemps.push(id);
        }
      }
      // Prune any `candIntTempAll` value consumed by a non-int operation
      // (repeat until stable in this block).
      if (localIntTemps.length > 0) {
        let changed = true;
        while (changed) {
          changed = false;
          const reject = (operand: number): void => {
            if (candIntTempAll.delete(operand)) {
              intAddDepth.delete(operand);
              changed = true;
            }
          };
          for (let i = 0; i < block.instructions.length; i++) {
            const op = block.instructions[i];
            if (op === undefined) continue;
            if (op.kind === "store") {
              if (
                (slotIntReg[op.slot] ?? -1) < 0 &&
                (slotXmmReg[op.slot] ?? -1) < 0
              )
                reject(op.value);
              continue;
            }
            if (op.kind === "binary") {
              const leftInt =
                candIntLoadAll.has(op.left) ||
                candIntConstAll.has(op.left) ||
                candIntTempAll.has(op.left);
              const rightInt =
                candIntLoadAll.has(op.right) ||
                candIntConstAll.has(op.right) ||
                candIntTempAll.has(op.right);
              const keepAsInt =
                fusedIntStoreTarget.has(op.id) ||
                candIntTempAll.has(op.id) ||
                (leftInt &&
                  rightInt &&
                  (isIntCompareOp(op.operator) || isIntBitwiseOp(op.operator)));
              if (!keepAsInt) {
                reject(op.left);
                reject(op.right);
              }
              continue;
            }
            if (op.kind === "unary") {
              if (!(
                (op.operator === "~" || op.operator === "uint32") &&
                (fusedIntStoreTarget.has(op.id) || candIntTempAll.has(op.id))
              ))
                reject(op.operand);
              continue;
            }
            if (op.kind === "word64-from-number") continue;
            visitInstructionOperands(op, (operand) => {
              if (!isIndexOperandOp(op, operand)) reject(operand);
            });
          }
          visitTerminatorOperands(block.terminator, reject);
          // Also cancel any fusedIntStoreTarget whose operand was pruned.
          for (let i = 0; i < block.instructions.length; i++) {
            const op = block.instructions[i];
            if (op === undefined) continue;
            const id = instructionResult(op);
            if (id === undefined) continue;
            if (fusedIntStoreTarget.has(id)) {
              let ok = true;
              if (op.kind === "binary") {
                ok =
                  (candIntLoadAll.has(op.left) ||
                    candIntConstAll.has(op.left) ||
                    candIntTempAll.has(op.left)) &&
                  (candIntLoadAll.has(op.right) ||
                    candIntConstAll.has(op.right) ||
                    candIntTempAll.has(op.right));
              } else if (
                op.kind === "unary" &&
                (op.operator === "~" || op.operator === "uint32")
              ) {
                ok =
                  candIntLoadAll.has(op.operand) ||
                  candIntConstAll.has(op.operand) ||
                  candIntTempAll.has(op.operand);
              }
              if (!ok) {
                fusedIntStoreTarget.delete(id);
                skipStoreIds.delete(id);
                changed = true;
              }
            }
            if (candIntTempAll.has(id)) {
              let ok = true;
              if (op.kind === "binary") {
                ok =
                  (candIntLoadAll.has(op.left) ||
                    candIntConstAll.has(op.left) ||
                    candIntTempAll.has(op.left)) &&
                  (candIntLoadAll.has(op.right) ||
                    candIntConstAll.has(op.right) ||
                    candIntTempAll.has(op.right));
              } else if (
                op.kind === "unary" &&
                (op.operator === "~" || op.operator === "uint32")
              ) {
                ok =
                  candIntLoadAll.has(op.operand) ||
                  candIntConstAll.has(op.operand) ||
                  candIntTempAll.has(op.operand);
              }
              if (!ok) reject(id);
            }
          }
        }
      }
    }
    // Pass 2: check which values have any consumer that cannot accept an XMM or
    // GPR operand, then run shared `x64PlanTemporaryRegisters`.
    const xmmUnsupportedConsumer = new Set<number>();
    const gprUnsupportedConsumer = new Set<number>();
    for (const block of fn.blocks) {
      if (block === undefined) throw "block invariant";
      for (const op of block.instructions) {
        if (op === undefined) continue;
        // XMM consumer check
        switch (op.kind) {
          case "store":
          case "unary":
          case "binary":
          case "optional-wrap":
          case "optional-present":
          case "optional-value":
          case "optional-value-or":
          case "word64-from-number":
            break;
          case "array-write":
          case "array-store":
            xmmUnsupportedConsumer.add(op.array);
            break;
          case "bytes-store":
            xmmUnsupportedConsumer.add(op.array);
            xmmUnsupportedConsumer.add(op.littleEndian);
            break;
          case "general-wrap":
            if (types.get(op.value) !== "number")
              xmmUnsupportedConsumer.add(op.value);
            break;
          case "element-load":
            xmmUnsupportedConsumer.add(op.object);
            if (op.cachedStorage !== undefined)
              xmmUnsupportedConsumer.add(op.cachedStorage);
            break;
          case "element-store":
            xmmUnsupportedConsumer.add(op.object);
            xmmUnsupportedConsumer.add(op.value);
            if (op.cachedStorage !== undefined)
              xmmUnsupportedConsumer.add(op.cachedStorage);
            break;
          case "call": {
            const inlinedList =
              op.environment === undefined &&
              (listReadModes[op.target] === 1 ||
                listReadModes[op.target] === 2 ||
                listWriteUnchecked[op.target] === 1);
            const args = argumentsByFunction[op.target];
            for (let a = 0; a < op.arguments.length; a++) {
              const argId = op.arguments[a];
              if (argId === undefined) continue;
              if (inlinedList && a === 2) continue;
              const arg = args?.[a];
              const isSlotXmm = candXmmLoadAll.has(argId);
              if (!(
                isSlotXmm &&
                arg !== undefined &&
                (arg.kind === "float" ||
                  (arg.kind === "stack" && scalarByteLength(arg.type) === 8))
              ))
                xmmUnsupportedConsumer.add(argId);
            }
            if (op.receiver !== undefined)
              xmmUnsupportedConsumer.add(op.receiver);
            break;
          }
          case "call-indirect": {
            xmmUnsupportedConsumer.add(op.callee);
            const args = argumentsByFunction[op.target];
            for (let a = 0; a < op.arguments.length; a++) {
              const argId = op.arguments[a];
              if (argId === undefined) continue;
              const arg = args?.[a];
              const isSlotXmm = candXmmLoadAll.has(argId);
              if (!(
                isSlotXmm &&
                arg !== undefined &&
                (arg.kind === "float" ||
                  (arg.kind === "stack" && scalarByteLength(arg.type) === 8))
              ))
                xmmUnsupportedConsumer.add(argId);
            }
            if (op.receiver !== undefined)
              xmmUnsupportedConsumer.add(op.receiver);
            break;
          }
          default:
            visitInstructionOperands(op, (operand) => {
              if (!isIndexOperandOp(op, operand))
                xmmUnsupportedConsumer.add(operand);
            });
            break;
        }
        // GPR consumer check
        switch (op.kind) {
          case "store":
          case "reference-wrap":
          case "reference-value":
          case "string-reference":
          case "reference-string":
          case "primitive-wrap":
          case "primitive-reference":
          case "string-wrap":
          case "string-value":
          case "string-present":
          case "string-two-byte":
          case "string-flat":
          case "string-length":
          case "string-index-cached":
          case "string-hash":
          case "array-length":
          case "array-byte-length":
          case "reference-vector-is":
          case "reference-vector-length":
          case "word64-to-number":
          case "word64-binary":
          case "word64-unary":
          case "word64-part":
          case "record-read":
          case "record-has":
            break;
          case "unary": {
            const t = types.get(op.operand);
            if (t === "general" || t === "optional-boolean")
              gprUnsupportedConsumer.add(op.operand);
            break;
          }
          case "binary":
            break;
          case "array-element":
          case "array-read":
          case "array-valid":
          case "array-word64-element":
            gprUnsupportedConsumer.add(op.index);
            break;
          case "array-write":
          case "array-store":
            gprUnsupportedConsumer.add(op.index);
            gprUnsupportedConsumer.add(op.value);
            break;
          case "array-word64-store":
            gprUnsupportedConsumer.add(op.index);
            break;
          case "bytes-load":
            gprUnsupportedConsumer.add(op.offset);
            break;
          case "bytes-store":
            gprUnsupportedConsumer.add(op.offset);
            gprUnsupportedConsumer.add(op.value);
            break;
          case "string-code-unit":
            gprUnsupportedConsumer.add(op.index);
            break;
          case "string-index-cache":
            gprUnsupportedConsumer.add(op.value);
            break;
          case "record-slot-read":
            gprUnsupportedConsumer.add(op.index);
            break;
          case "record-slot-write":
            gprUnsupportedConsumer.add(op.index);
            gprUnsupportedConsumer.add(op.value);
            break;
          case "element-load":
            gprUnsupportedConsumer.add(op.object);
            gprUnsupportedConsumer.add(op.index);
            if (op.cachedCount !== undefined)
              gprUnsupportedConsumer.add(op.cachedCount);
            break;
          case "element-store":
            gprUnsupportedConsumer.add(op.object);
            gprUnsupportedConsumer.add(op.index);
            gprUnsupportedConsumer.add(op.value);
            if (op.cachedCount !== undefined)
              gprUnsupportedConsumer.add(op.cachedCount);
            break;
          case "reference-vector-read":
            gprUnsupportedConsumer.add(op.index);
            break;
          case "reference-vector-write":
            gprUnsupportedConsumer.add(op.index);
            break;
          case "general-wrap": {
            const wt = types.get(op.value);
            if (wt === undefined || scalarByteLength(wt) !== 8)
              gprUnsupportedConsumer.add(op.value);
            break;
          }
          case "call": {
            const args = argumentsByFunction[op.target];
            const mode =
              op.environment === undefined
                ? (listReadModes[op.target] ?? 0)
                : 0;
            const uncheckedWrite =
              op.environment === undefined &&
              (listWriteUnchecked[op.target] ?? 0) === 1;
            const vecHdr =
              op.environment === undefined &&
              ((listVectorHeaders[op.target] ?? 0) > 0 ||
                (listLengthHeaders[op.target] ?? 0) > 0);
            for (let a = 0; a < op.arguments.length; a++) {
              const argId = op.arguments[a];
              if (argId === undefined) continue;
              if (mode === 1 && a === 0) continue;
              if (uncheckedWrite && (a === 0 || a === 3)) continue;
              if (vecHdr && a === 0) continue;
              const arg = args?.[a];
              const isSlotGpr = candGprLoadAll.has(argId);
              if (!(
                isSlotGpr &&
                arg !== undefined &&
                arg.kind !== "float" &&
                scalarByteLength(arg.type) === 8
              ))
                gprUnsupportedConsumer.add(argId);
            }
            if (op.receiver !== undefined)
              gprUnsupportedConsumer.add(op.receiver);
            break;
          }
          case "call-indirect": {
            const args = argumentsByFunction[op.target];
            for (let a = 0; a < op.arguments.length; a++) {
              const argId = op.arguments[a];
              if (argId === undefined) continue;
              const arg = args?.[a];
              const isSlotGpr = candGprLoadAll.has(argId);
              if (!(
                isSlotGpr &&
                arg !== undefined &&
                arg.kind !== "float" &&
                scalarByteLength(arg.type) === 8
              ))
                gprUnsupportedConsumer.add(argId);
            }
            if (op.receiver !== undefined)
              gprUnsupportedConsumer.add(op.receiver);
            break;
          }
          default:
            visitInstructionOperands(op, (operand) => {
              gprUnsupportedConsumer.add(operand);
            });
            break;
        }
      }
      const term = block.terminator;
      if (term.kind !== "return") {
        visitTerminatorOperands(term, (operand) => {
          xmmUnsupportedConsumer.add(operand);
        });
      }
      if (
        term.kind !== "return" &&
        term.kind !== "branch" &&
        term.kind !== "record" &&
        term.kind !== "record-cell"
      ) {
        visitTerminatorOperands(term, (operand) => {
          gprUnsupportedConsumer.add(operand);
        });
      }
    }
    // Build candidate vector for shared `x64PlanTemporaryRegisters`.
    const tempCandidates = new Uint8Array(compactCount);
    const isIntTempCandidate = new Uint8Array(compactCount);
    for (const block of fn.blocks) {
      if (block === undefined) throw "block invariant";
      for (const op of block.instructions) {
        if (op === undefined) continue;
        const id = instructionResult(op);
        if (id === undefined) continue;
        if (
          (allUseCount.get(id) ?? 0) === 0 ||
          candIntLoadAll.has(id) ||
          candGprLoadAll.has(id) ||
          candXmmLoadAll.has(id) ||
          candIntConstAll.has(id) ||
          (op.kind === "load" && isAliasedLoad(id)) ||
          fusedIntStoreTarget.has(id) ||
          fusedXmmStoreTarget.has(id) ||
          fusedGprStoreTarget.has(id) ||
          directStackSlotTarget.has(id)
        )
          continue;
        const compact = valueIds.lookup(id);
        if (compact < 0 || compact >= compactCount) continue;
        const type = types.get(id);
        if (candIntTempAll.has(id)) {
          tempCandidates[compact] = 2;
          isIntTempCandidate[compact] = 1;
        } else if (
          (type === "number" || type === "optional-number") &&
          isXmmProducerOp(op, type) &&
          !xmmUnsupportedConsumer.has(id)
        ) {
          tempCandidates[compact] = 1;
        } else if (
          (type === "boolean" ||
            type === "word64" ||
            isSingleWordRefType(type)) &&
          isGprProducerOp(op, type) &&
          !gprUnsupportedConsumer.has(id)
        ) {
          tempCandidates[compact] = 2;
        }
      }
    }
    const plannedTemps =
      compactCount > 0
        ? x64PlanTemporaryRegisters(
            fn,
            tempCandidates,
            floatSlotCount,
            inlineListNoCall,
            types,
            valueIds,
          )
        : undefined;
    if (plannedTemps !== undefined) {
      for (const block of fn.blocks) {
        if (block === undefined) throw "block invariant";
        for (const op of block.instructions) {
          if (op === undefined) continue;
          const id = instructionResult(op);
          if (id === undefined) continue;
          const compact = valueIds.lookup(id);
          if (compact < 0 || compact >= plannedTemps.length) continue;
          const reg = plannedTemps[compact] ?? 0;
          if (reg === 0) continue;
          if (reg >= 32) {
            const gprIndex = reg - 32;
            if (isIntTempCandidate[compact] === 1) {
              intRegOf.set(id, gprIndex);
              intTempProducers.add(id);
              regTempIds.add(id);
            } else {
              gprRegOf.set(id, gprIndex);
              regTempIds.add(id);
              registerHomedValues.add(id);
            }
          } else {
            xmmRegOf.set(id, reg);
            regTempIds.add(id);
          }
        }
      }
    }
    // Cascade-demote any intTempProducer or fusedIntStoreTarget whose
    // candIntTemp operand did not receive a volatile GPR register, or whose
    // consumers became non-int after a downstream demotion (fixpoint).
    if (candIntTempAll.size > 0) {
      let demoted = true;
      const demoteIntTemp = (operand: number): void => {
        if (intTempProducers.delete(operand)) {
          intRegOf.delete(operand);
          regTempIds.delete(operand);
          demoted = true;
        }
      };
      while (demoted) {
        demoted = false;
        for (const block of fn.blocks) {
          if (block === undefined) continue;
          for (const op of block.instructions) {
            if (op === undefined) continue;
            const id = instructionResult(op);
            if (id !== undefined) {
              if (intTempProducers.has(id)) {
                let ok = true;
                if (op.kind === "binary") {
                  ok =
                    (intRegOf.has(op.left) || intConstOf.has(op.left)) &&
                    (intRegOf.has(op.right) || intConstOf.has(op.right));
                } else if (
                  op.kind === "unary" &&
                  (op.operator === "~" || op.operator === "uint32")
                ) {
                  ok = intRegOf.has(op.operand) || intConstOf.has(op.operand);
                }
                if (!ok) demoteIntTemp(id);
              } else if (fusedIntStoreTarget.has(id)) {
                let ok = true;
                if (op.kind === "binary") {
                  ok =
                    (intRegOf.has(op.left) || intConstOf.has(op.left)) &&
                    (intRegOf.has(op.right) || intConstOf.has(op.right));
                } else if (
                  op.kind === "unary" &&
                  (op.operator === "~" || op.operator === "uint32")
                ) {
                  ok = intRegOf.has(op.operand) || intConstOf.has(op.operand);
                }
                if (!ok) {
                  fusedIntStoreTarget.delete(id);
                  skipStoreIds.delete(id);
                  demoted = true;
                }
              }
            }
            if (op.kind === "store") {
              if (
                (slotIntReg[op.slot] ?? -1) < 0 &&
                (slotXmmReg[op.slot] ?? -1) < 0
              )
                demoteIntTemp(op.value);
              continue;
            }
            if (op.kind === "binary") {
              const leftInt = intRegOf.has(op.left) || intConstOf.has(op.left);
              const rightInt =
                intRegOf.has(op.right) || intConstOf.has(op.right);
              const hasReg = intRegOf.has(op.left) || intRegOf.has(op.right);
              if (!(
                fusedIntStoreTarget.has(op.id) ||
                intTempProducers.has(op.id) ||
                (hasReg &&
                  leftInt &&
                  rightInt &&
                  (isIntCompareOp(op.operator) || isIntBitwiseOp(op.operator)))
              )) {
                demoteIntTemp(op.left);
                demoteIntTemp(op.right);
              }
              continue;
            }
            if (op.kind === "unary") {
              if (!(
                (op.operator === "~" || op.operator === "uint32") &&
                (fusedIntStoreTarget.has(op.id) || intTempProducers.has(op.id))
              ))
                demoteIntTemp(op.operand);
              continue;
            }
            if (op.kind === "word64-from-number") continue;
            visitInstructionOperands(op, (operand) => {
              if (!isIndexOperandOp(op, operand)) demoteIntTemp(operand);
            });
          }
          visitTerminatorOperands(block.terminator, demoteIntTemp);
        }
      }
    }
    for (const [id] of fusedGprStoreTarget) {
      registerHomedValues.add(id);
    }
    // Pass 3: finalize which int loads/consts and xmm/gpr slot loads can elide
    // their stack homes completely.
    const loadNeedsStack = new Set<number>();
    const constNeedsStack = new Set<number>();
    const markIntNeedsStack = (operand: number): void => {
      if (candIntLoadAll.has(operand)) loadNeedsStack.add(operand);
      if (candIntConstAll.has(operand)) constNeedsStack.add(operand);
    };
    for (const block of fn.blocks) {
      if (block === undefined) throw "block invariant";
      for (const op of block.instructions) {
        if (op === undefined) continue;
        if (op.kind === "store") {
          if (
            (slotIntReg[op.slot] ?? -1) < 0 &&
            (slotXmmReg[op.slot] ?? -1) < 0 &&
            candIntConstAll.has(op.value)
          )
            constNeedsStack.add(op.value);
          continue;
        }
        if (op.kind === "binary") {
          const leftInt = intRegOf.has(op.left) || intConstOf.has(op.left);
          const rightInt = intRegOf.has(op.right) || intConstOf.has(op.right);
          const hasReg = intRegOf.has(op.left) || intRegOf.has(op.right);
          if (
            fusedIntStoreTarget.has(op.id) ||
            intTempProducers.has(op.id) ||
            (hasReg &&
              leftInt &&
              rightInt &&
              (isIntCompareOp(op.operator) || isIntBitwiseOp(op.operator)))
          )
            continue;
          markIntNeedsStack(op.left);
          markIntNeedsStack(op.right);
          continue;
        }
        if (op.kind === "unary") {
          if (
            (op.operator === "~" || op.operator === "uint32") &&
            (fusedIntStoreTarget.has(op.id) || intTempProducers.has(op.id))
          )
            continue;
          markIntNeedsStack(op.operand);
          continue;
        }
        if (op.kind === "word64-from-number") {
          if (candIntConstAll.has(op.value)) constNeedsStack.add(op.value);
          continue;
        }
        if (op.kind === "call" || op.kind === "call-indirect") {
          const inlinedList =
            op.kind === "call" &&
            op.environment === undefined &&
            (listReadModes[op.target] === 1 ||
              listReadModes[op.target] === 2 ||
              listWriteUnchecked[op.target] === 1);
          const args = argumentsByFunction[op.target];
          for (let a = 0; a < op.arguments.length; a++) {
            const argId = op.arguments[a];
            if (argId === undefined) continue;
            if (inlinedList && a === 2) {
              if (candIntConstAll.has(argId)) constNeedsStack.add(argId);
              continue;
            }
            const arg = args?.[a];
            if (
              candIntLoadAll.has(argId) &&
              arg !== undefined &&
              arg.kind === "float"
            )
              continue;
            markIntNeedsStack(argId);
          }
          if (op.receiver !== undefined) markIntNeedsStack(op.receiver);
          if (op.kind === "call-indirect") markIntNeedsStack(op.callee);
          continue;
        }
        visitInstructionOperands(op, (operand) => {
          if (isIndexOperandOp(op, operand)) {
            if (candIntConstAll.has(operand)) constNeedsStack.add(operand);
          } else {
            markIntNeedsStack(operand);
          }
        });
      }
      visitTerminatorOperands(block.terminator, markIntNeedsStack);
    }
    for (const [id] of candIntLoadAll) {
      if (!loadNeedsStack.has(id)) elidedIntLoad.add(id);
    }
    for (const [id] of candIntConstAll) {
      if (
        !constNeedsStack.has(id) &&
        !fusedXmmStoreTarget.has(id) &&
        !fusedIntStoreTarget.has(id) &&
        (allUseCount.get(id) ?? 0) > 0
      )
        elidedIntConst.add(id);
    }
    for (const [id] of candXmmLoadAll) {
      if (!xmmUnsupportedConsumer.has(id)) elidedXmmLoad.add(id);
    }
    for (const [id] of candGprLoadAll) {
      if (!gprUnsupportedConsumer.has(id)) {
        elidedGprLoad.add(id);
        registerHomedValues.add(id);
      }
    }
    const stringLiterals = new Map<number, string>();
    const stringLitNeedsMaterialize = new Set<number>();
    if (host !== undefined) {
      for (const block of fn.blocks) {
        if (block === undefined) continue;
        for (const op of block.instructions) {
          if (op === undefined) continue;
          if (op.kind === "string-literal" && op.value.length <= 32) {
            stringLiterals.set(op.id, op.value);
          }
        }
      }
      if (stringLiterals.size > 0) {
        for (const block of fn.blocks) {
          if (block === undefined) continue;
          for (const op of block.instructions) {
            if (op === undefined) continue;
            if (
              op.kind === "binary" &&
              (op.operator === "===" ||
                op.operator === "!==" ||
                op.operator === "==" ||
                op.operator === "!=")
            ) {
              const lt = types.get(op.left);
              if (lt === "string" || lt === "optional-string") continue;
            }
            visitInstructionOperands(op, (operand) => {
              if (stringLiterals.has(operand))
                stringLitNeedsMaterialize.add(operand);
            });
          }
          visitTerminatorOperands(block.terminator, (operand) => {
            if (stringLiterals.has(operand))
              stringLitNeedsMaterialize.add(operand);
          });
        }
      }
    }
    const elidedStringLiterals = new Set<number>();
    for (const [id] of stringLiterals) {
      if (!stringLitNeedsMaterialize.has(id)) {
        elidedStringLiterals.add(id);
      }
    }
    // Pass 4: allocate stack homes ONLY for values that still need one, reusing
    // dead 16-byte homes strictly after their last use (`end < i`).
    const homesBase = depth;
    let homesDepth = depth;
    const freeHomes: number[] = [];
    const activeByEnd = new Map<number, number[]>();
    for (const block of fn.blocks) {
      if (block === undefined) throw "block invariant";
      depth = homesBase;
      freeHomes.length = 0;
      activeByEnd.clear();
      for (let i = 0; i < block.instructions.length; i++) {
        const expired = activeByEnd.get(i - 1);
        if (expired !== undefined) {
          for (const offset of expired) {
            if (offset !== undefined) freeHomes.push(offset);
          }
          activeByEnd.delete(i - 1);
        }
        const op = block.instructions[i];
        if (op === undefined) throw "instruction invariant";
        const id = instructionResult(op);
        if (id !== undefined) {
          let directSlotOffset: number | undefined;
          const directSlot = directStackSlotTarget.get(id);
          if (directSlot !== undefined) {
            const target = slots[directSlot];
            if (target !== undefined) {
              let overlapsOperand = false;
              if (op.kind !== "binary" && op.kind !== "unary") {
                visitInstructionOperands(op, (operand) => {
                  if (homes.get(operand) === target) overlapsOperand = true;
                });
              }
              if (!overlapsOperand) directSlotOffset = target;
            }
          }
          if (
            elidedIntLoad.has(id) ||
            elidedIntConst.has(id) ||
            elidedGprLoad.has(id) ||
            elidedXmmLoad.has(id) ||
            elidedStringLiterals.has(id) ||
            fusedIntStoreTarget.has(id) ||
            fusedXmmStoreTarget.has(id) ||
            fusedGprStoreTarget.has(id) ||
            regTempIds.has(id)
          ) {
            // Lives solely in a register or immediate; needs no stack home.
          } else if (
            op.kind === "load" &&
            (slotIntReg[op.slot] ?? -1) < 0 &&
            (slotGprReg[op.slot] ?? -1) < 0 &&
            (slotXmmReg[op.slot] ?? -1) < 0 &&
            isAliasedLoad(id)
          ) {
            const target = slots[op.slot];
            if (target === undefined) throw "load slot invariant";
            homes.set(id, target);
          } else if (directSlotOffset !== undefined) {
            homes.set(id, directSlotOffset);
          } else {
            let offset: number;
            if (freeHomes.length > 0) {
              let best = 0;
              let bestOffset = freeHomes[0] ?? 0;
              for (let k = 1; k < freeHomes.length; k++) {
                const candidate = freeHomes[k] ?? 0;
                if (candidate > bestOffset) {
                  best = k;
                  bestOffset = candidate;
                }
              }
              offset = bestOffset;
              const last = freeHomes[freeHomes.length - 1] ?? 0;
              freeHomes[best] = last;
              freeHomes.pop();
            } else {
              depth += 16;
              offset = -depth;
              if (depth > homesDepth) homesDepth = depth;
            }
            homes.set(id, offset);
            const end = allLastUse.get(id) ?? i;
            let bucket = activeByEnd.get(end);
            if (bucket === undefined) {
              bucket = [];
              activeByEnd.set(end, bucket);
            }
            bucket.push(offset);
          }
        }
        if (op.kind === "c-call") {
          if (op.call.mayCallback === true) {
            const transition = planTransition(op.call);
            transitions.set(op, transition);
            transitionCapacity = Math.max(transitionCapacity, transition.bytes);
          }
          const layout = classifyCCall(
            op.call.staticScalar ?? op.call.signature,
            linuxX86_64CTarget,
          );
          if (!layout.ok) fail("UNSUPPORTED", layout.error);
          plans.set(op, layout.value);
          outgoing = Math.max(
            outgoing,
            op.call.staticScalar !== undefined
              ? layout.value.stackBytes
              : op.call.dynamic === true
                ? op.call.dynamicScalar === true
                  ? 0
                  : sysVDynamicStackBytes
                : sysVOutgoingBytes(layout.value),
          );
          needsForeign = true;
        }
        if (op.kind === "host-call") {
          needsHostContext = true;
          if (
            executableHostOperation(op.operation) === "executable-map" ||
            executableHostOperation(op.operation) === "executable-write"
          )
            needsExecutableMemory = true;
        }
        if (op.kind === "call" || op.kind === "call-indirect") {
          const args = argumentsByFunction[op.target];
          if (args === undefined) throw "call layout invariant";
          for (const arg of args)
            if (arg?.kind === "stack")
              outgoing = Math.max(outgoing, arg.index + 8);
        }
      }
    }
    depth = homesDepth;
    const needsSavedContext =
      needsForeign ||
      needsHostContext ||
      (signpost !== undefined && signpost.metrics === true);
    let savedContext: number | undefined;
    if (needsSavedContext) {
      depth += 8;
      savedContext = -depth;
    }
    function requireSavedContext(): number {
      if (savedContext === undefined) throw "x86-64 savedContext invariant";
      return savedContext;
    }
    if (transitionCapacity !== 0) depth = align16(depth) + transitionCapacity;
    const transitionOffset = -depth;
    if (signpost !== undefined && signpost.metrics === true)
      depth += collectionMetricBytes;
    const metricOffset = -depth;
    if (needsExecutableMemory) depth += 7 * 8;
    const executableHomes = -depth;
    const staging = -(depth + sysVStagingBytes);
    const frameBytes = align16(
      depth + (needsForeign ? sysVStagingBytes : 0) + outgoing,
    );
    if (
      frameBytes + (host === undefined ? 0 : nativeCStackReserveBytes + 8) >=
      0x80000000
    )
      fail("FRAME_LIMIT", "frame exceeds signed displacement");
    function slot(id: number): number {
      const offset = slots[id];
      if (offset === undefined) throw "slot invariant";
      return offset;
    }
    function metric(offset: number): Memory<64> {
      return frame(metricOffset + offset);
    }
    function interval(site: X64SignpostSite, ending: boolean): void {
      const alternate = site.alternate;
      const parameter = site.parameter;
      if (alternate === undefined || parameter === undefined) {
        probes.interval(site.interval, ending);
        return;
      }
      const arg = fn.parameters[parameter];
      if (arg === undefined) throw "x86-64 probe argument invariant";
      const useAlternate =
        fnLabel + ":probe-alternate:" + String(instructionCount);
      const next = useAlternate + ":next";
      const gr = slotGprReg[arg] ?? -1;
      if (gr >= 0) emit({ op: "test", dst: gpr(gr), src: gpr(gr) });
      else emit({ op: "cmp", dst: frame(slot(arg)), src: imm(0) });
      branch(emit, "e", useAlternate);
      probes.interval(site.interval, ending);
      emit({ op: "jmp", target: label(next) });
      emit({ op: "label", name: useAlternate });
      probes.interval(alternate, ending);
      emit({ op: "label", name: next });
    }
    function home(id: number): number {
      const offset = homes.get(id);
      if (offset === undefined) throw "value home invariant";
      return offset;
    }
    function typeOf(id: number): ScalarType {
      const type = types.get(id);
      if (type === undefined) throw "value type invariant";
      return type;
    }
    function copyFrame(from: number, to: number, bytes: number): void {
      for (let offset = 0; offset < bytes; offset += 8)
        copy(emit, frame(from + offset), frame(to + offset));
    }
    const r10 = gpr(10),
      rdx = gpr(2),
      r8 = gpr(8),
      r9 = gpr(9);
    const x0 = xmm(0);
    const absent = bits(optionalNumberAbsentLow, optionalNumberAbsentHigh);
    function floatOperand(id: number): FloatOperand {
      const xr = xmmRegOf.get(id);
      if (xr !== undefined) return xmm(xr);
      return frame(home(id));
    }
    function gprOperand(id: number): Gpr<64> | Memory<64> {
      const gr = gprRegOf.get(id);
      if (gr !== undefined) return gpr(gr);
      return frame(home(id));
    }
    function loadGpr(dst: Gpr<64>, id: number): void {
      const gr = gprRegOf.get(id);
      if (gr !== undefined) {
        if (gr !== dst.index) emit({ op: "mov", dst, src: gpr(gr) });
        return;
      }
      emit({ op: "mov", dst, src: frame(home(id)) });
    }
    function targetIntReg(id: number): number | undefined {
      const fusedSlot = fusedIntStoreTarget.get(id);
      if (fusedSlot !== undefined) {
        const reg = slotIntReg[fusedSlot] ?? -1;
        if (reg < 0) throw "x86-64 fused int target invariant";
        return reg;
      }
      if (intTempProducers.has(id)) return intRegOf.get(id);
      return undefined;
    }
    function targetXmmReg(id: number): number | undefined {
      const fusedSlot = fusedXmmStoreTarget.get(id);
      if (fusedSlot !== undefined) {
        const reg = slotXmmReg[fusedSlot] ?? -1;
        if (reg < 0) throw "x86-64 fused xmm target invariant";
        return reg;
      }
      return xmmRegOf.get(id);
    }
    function targetGprReg(id: number): number | undefined {
      const fusedSlot = fusedGprStoreTarget.get(id);
      if (fusedSlot !== undefined) {
        const reg = slotGprReg[fusedSlot] ?? -1;
        if (reg < 0) throw "x86-64 fused gpr target invariant";
        return reg;
      }
      return gprRegOf.get(id);
    }
    function floatTarget(id: number): FloatOperand {
      const xr = targetXmmReg(id);
      if (xr !== undefined) return xmm(xr);
      return frame(home(id));
    }
    function define(id: number, type: ScalarType): void {
      types.set(id, type);
      const ir = targetIntReg(id);
      if (ir !== undefined) {
        if (ir !== 0) emit({ op: "mov", dst: gpr(ir), src: rax });
        return;
      }
      const xr = targetXmmReg(id);
      if (xr !== undefined) {
        bitsFloat(emit, xmm(xr), rax);
        return;
      }
      const gr = targetGprReg(id);
      if (gr !== undefined) {
        if (gr !== 0) emit({ op: "mov", dst: gpr(gr), src: rax });
        return;
      }
      emit({ op: "mov", dst: frame(home(id)), src: rax });
    }
    function defineXmm(id: number, type: ScalarType, src: Xmm = x0): void {
      types.set(id, type);
      const xr = targetXmmReg(id);
      if (xr !== undefined) {
        if (xr !== src.index) emit({ op: "movsd", dst: xmm(xr), src });
        return;
      }
      emit({ op: "movsd", dst: frame(home(id)), src });
    }
    function defineIntFromRax(id: number): void {
      types.set(id, "number");
      const ir = targetIntReg(id);
      if (ir !== undefined) {
        if (ir !== 0) emit({ op: "mov", dst: gpr(ir), src: rax });
        return;
      }
      const xr = targetXmmReg(id);
      if (xr !== undefined) {
        emit({ op: "cvtsi2sd", dst: xmm(xr), src: rax });
        return;
      }
      emit({ op: "cvtsi2sd", dst: x0, src: rax });
      emit({ op: "movsd", dst: frame(home(id)), src: x0 });
    }
    function publishValue(state: number, id: number, type: ScalarType): void {
      const xr = xmmRegOf.get(id);
      if (xr !== undefined) {
        emit({ op: "mov", dst: scratch, src: frame(savedResult) });
        emit({ op: "movsd", dst: mem(11, resultPayload), src: xmm(xr) });
        emit({ op: "mov", dst: mem(11, 0), src: imm(state) });
        emit({ op: "mov", dst: eax, src: imm(state) });
        emit({ op: "jmp", target: label(done) });
        return;
      }
      const gr = gprRegOf.get(id);
      if (gr !== undefined) {
        emit({ op: "mov", dst: scratch, src: frame(savedResult) });
        emit({ op: "mov", dst: mem(11, resultPayload), src: gpr(gr) });
        emit({ op: "mov", dst: mem(11, 0), src: imm(state) });
        emit({ op: "mov", dst: eax, src: imm(state) });
        emit({ op: "jmp", target: label(done) });
        return;
      }
      publish(state, home(id), scalarByteLength(type));
    }
    function publish(state: number, from: number, bytes: number): void {
      emit({ op: "mov", dst: scratch, src: frame(savedResult) });
      for (let offset = 0; offset < bytes; offset += 8)
        copy(emit, frame(from + offset), mem(11, resultPayload + offset));
      emit({ op: "mov", dst: mem(11, 0), src: imm(state) });
      emit({ op: "mov", dst: eax, src: imm(state) });
      emit({ op: "jmp", target: label(done) });
    }
    function raiseToHandler(
      target: number,
      handlerSlot: number,
      from: number,
    ): void {
      if (interruptible) {
        const ordinary =
          fnLabel + ":ordinary-throw:" + String(instructionCount);
        emit({ op: "cmp", dst: frame(from), src: imm(0) });
        branch(emit, "ne", ordinary);
        emit({
          op: "cmp",
          dst: frame(from + 8),
          src: imm(nativeWorkerStopPayload),
        });
        branch(emit, "ne", ordinary);
        publish(thrown, from, 16);
        emit({ op: "label", name: ordinary });
      }
      copyFrame(from, slot(handlerSlot), 16);
      emit({ op: "jmp", target: label(blockLabel(fn.id, target)) });
    }
    function raise(block: Block, from: number): void {
      const handler = block.exception;
      if (handler === undefined) publish(thrown, from, 16);
      else raiseToHandler(handler.target, handler.slot, from);
    }
    let needsDirectRethrow = false;
    const directRethrowLabel = fnLabel + ":rethrow-call";
    const handlerRethrowLabels = new Map<
      string,
      {
        readonly label: string;
        readonly target: number;
        readonly slot: number;
      }
    >();
    function rethrowCallLabel(block: Block): string {
      const handler = block.exception;
      if (handler === undefined) {
        needsDirectRethrow = true;
        return directRethrowLabel;
      }
      const key = String(handler.target) + ":" + String(handler.slot);
      const existing = handlerRethrowLabels.get(key);
      if (existing !== undefined) return existing.label;
      const name = fnLabel + ":rethrow:" + key;
      handlerRethrowLabels.set(key, {
        label: name,
        target: handler.target,
        slot: handler.slot,
      });
      return name;
    }
    function checkCallCompletion(block: Block): void {
      emit({ op: "cmp", dst: eax, src: imm(normal) });
      emit({ op: "jcc", cc: "ne", target: label(rethrowCallLabel(block)) });
    }
    const coldAllocations: {
      readonly slow: string;
      readonly resume: string;
      readonly block: Block;
      readonly index: number;
      readonly site: string;
      readonly span: Span | undefined;
    }[] = [];
    const coldDeniedDirect: string[] = [];
    const coldDeniedByHandler = new Map<
      string,
      {
        readonly labels: string[];
        readonly target: number;
        readonly slot: number;
      }
    >();
    function queueDenied(denied: string, block: Block): void {
      const handler = block.exception;
      if (handler === undefined) {
        coldDeniedDirect.push(denied);
        return;
      }
      const key = String(handler.target) + ":" + String(handler.slot);
      let entry = coldDeniedByHandler.get(key);
      if (entry === undefined) {
        entry = { labels: [], target: handler.target, slot: handler.slot };
        coldDeniedByHandler.set(key, entry);
      }
      entry.labels.push(denied);
    }
    function pollWorkerStop(): void {
      if (callSitePolls) workerStopPoll();
    }
    function workerStopPoll(): void {
      const resumed = fnLabel + ":worker-resumed:" + String(instructionCount);
      emit({
        op: "mov",
        dst: scratch,
        src: mem(3, nativeStackMapRegistryOffset),
      });
      emit({
        op: "mov",
        dst: scratch,
        src: mem(11, nativeWorkerStopPointerOffset),
      });
      emit({ op: "test", dst: scratch, src: scratch });
      branch(emit, "e", resumed);
      // Aligned loads and stores on x86 have acquire and release ordering.
      emit({ op: "cmp", dst: mem(11, 0), src: imm(nativeWorkerStopRequested) });
      branch(emit, "ne", resumed);
      emit({ op: "mov", dst: mem(11, 0), src: imm(nativeWorkerStopObserved) });
      emit({ op: "mov", dst: frame(callResult), src: imm(0) });
      emit({
        op: "mov",
        dst: frame(callResult + 8),
        src: imm(nativeWorkerStopPayload),
      });
      publish(thrown, callResult, 16);
      emit({ op: "label", name: resumed });
    }

    const callSites: {
      block: number;
      index: number;
      label: string;
      transitionRoots?: readonly number[];
    }[] = [];
    const ownRootHead = host !== undefined && rootHeadBinding(fn);
    function safepoint(
      block: Block,
      index: number,
      at?: string,
      transitionRoots?: readonly number[],
    ): void {
      if (host === undefined) return;
      const name = at ?? fnLabel + ":safepoint:" + String(callSites.length);
      emit({ op: "label", name });
      callSites.push({
        block: block.id,
        index,
        label: name,
        ...(transitionRoots === undefined ? {} : { transitionRoots }),
      });
    }

    function loadInt64Const(dst: Gpr<64>, value: number): void {
      if (value === 0) {
        emit({ op: "xor", dst: word(dst.index), src: word(dst.index) });
        return;
      }
      if (value >= -2147483648 && value <= 2147483647) {
        emit({ op: "mov", dst, src: imm(value) });
        return;
      }
      const lo = value >>> 0;
      const hi = Math.floor(value / 4294967296) >>> 0;
      emit({ op: "mov", dst, src: bits(lo, hi) });
    }
    function loadExactIntIndex(
      id: number,
      dst: Gpr<64>,
      invalid: string,
    ): void {
      const reg = intRegOf.get(id);
      if (reg !== undefined) {
        if (reg !== dst.index) emit({ op: "mov", dst, src: gpr(reg) });
        return;
      }
      exactInteger(emit, floatOperand(id), dst, invalid);
    }
    function loadUncheckedIntIndex(id: number, dst: Gpr<64>): void {
      const reg = intRegOf.get(id);
      if (reg !== undefined) {
        if (reg !== dst.index) emit({ op: "mov", dst, src: gpr(reg) });
        return;
      }
      emit({ op: "cvttsd2si", dst, src: floatOperand(id) });
    }
    /** Resolves an unchecked integer index to a physical GPR: if already in
     * `intRegOf`, returns it directly (0 instructions) for SIB addressing;
     * otherwise converts into `fallback` (`r9`). */
    function resolveUncheckedIndexReg(id: number, fallback: Gpr<64>): number {
      const reg = intRegOf.get(id);
      if (reg !== undefined) return reg;
      emit({ op: "cvttsd2si", dst: fallback, src: floatOperand(id) });
      return fallback.index;
    }
    /** Resolves a checked integer index to a physical GPR: if already in
     * `intRegOf`, returns it directly (0 instructions); otherwise validates
     * via `exactInteger` into `fallback` (`r9`). */
    function resolveExactIndexReg(
      id: number,
      fallback: Gpr<64>,
      invalid: string,
    ): number {
      const reg = intRegOf.get(id);
      if (reg !== undefined) return reg;
      exactInteger(emit, floatOperand(id), fallback, invalid);
      return fallback.index;
    }
    function signedCompareCc(operator: string): Condition {
      switch (operator) {
        case "<":
          return "l";
        case "<=":
          return "le";
        case ">":
          return "g";
        case ">=":
          return "ge";
        case "===":
        case "==":
          return "e";
        case "!==":
        case "!=":
          return "ne";
        default:
          throw "x86-64 int compare operator invariant";
      }
    }
    function flipCompareOperator(operator: string): string {
      switch (operator) {
        case "<":
          return ">";
        case "<=":
          return ">=";
        case ">":
          return "<";
        case ">=":
          return "<=";
        default:
          return operator;
      }
    }
    function emitIntCompare(
      leftId: number,
      rightId: number,
      operator: string,
    ): Condition {
      const leftReg = intRegOf.get(leftId);
      const rightReg = intRegOf.get(rightId);
      if (leftReg !== undefined && rightReg !== undefined) {
        emit({ op: "cmp", dst: gpr(leftReg), src: gpr(rightReg) });
        return signedCompareCc(operator);
      }
      if (leftReg !== undefined) {
        const rightConst = intConstOf.get(rightId);
        if (rightConst === undefined)
          throw "x86-64 int compare right invariant";
        if (rightConst >= -2147483648 && rightConst <= 2147483647) {
          emit({ op: "cmp", dst: gpr(leftReg), src: imm(rightConst) });
        } else {
          loadInt64Const(rax, rightConst);
          emit({ op: "cmp", dst: gpr(leftReg), src: rax });
        }
        return signedCompareCc(operator);
      }
      if (rightReg !== undefined) {
        const leftConst = intConstOf.get(leftId);
        if (leftConst === undefined) throw "x86-64 int compare left invariant";
        if (leftConst >= -2147483648 && leftConst <= 2147483647) {
          emit({ op: "cmp", dst: gpr(rightReg), src: imm(leftConst) });
        } else {
          loadInt64Const(rax, leftConst);
          emit({ op: "cmp", dst: gpr(rightReg), src: rax });
        }
        return signedCompareCc(flipCompareOperator(operator));
      }
      const leftConst = intConstOf.get(leftId);
      const rightConst = intConstOf.get(rightId);
      if (leftConst === undefined || rightConst === undefined)
        throw "x86-64 int compare const invariant";
      loadInt64Const(rax, leftConst);
      if (rightConst >= -2147483648 && rightConst <= 2147483647) {
        emit({ op: "cmp", dst: rax, src: imm(rightConst) });
      } else {
        loadInt64Const(r10, rightConst);
        emit({ op: "cmp", dst: rax, src: r10 });
      }
      return signedCompareCc(operator);
    }
    /** Computes 32-bit bitwise op on intReg/intConst operands into EAX (zero-extended in RAX). */
    function emitIntBitwise(
      operator: string,
      leftId: number,
      rightId: number,
    ): void {
      const leftReg = intRegOf.get(leftId);
      const rightReg = intRegOf.get(rightId);
      const leftConst = intConstOf.get(leftId);
      const rightConst = intConstOf.get(rightId);
      if (leftReg !== undefined) {
        emit({ op: "mov", dst: eax, src: word(leftReg) });
      } else if (leftConst !== undefined) {
        const imm32 = leftConst | 0;
        if (imm32 === 0) emit({ op: "xor", dst: eax, src: eax });
        else emit({ op: "mov", dst: eax, src: imm(imm32) });
      } else {
        throw "x86-64 int bitwise left invariant";
      }
      if (rightReg !== undefined) {
        if (operator === "<<" || operator === ">>" || operator === ">>>") {
          emit({ op: "mov", dst: word(1), src: word(rightReg) });
          if (operator === "<<") emit({ op: "shl", dst: eax, count: "cl" });
          else if (operator === ">>")
            emit({ op: "sar", dst: eax, count: "cl" });
          else emit({ op: "shr", dst: eax, count: "cl" });
        } else if (operator === "imul") {
          emit({ op: "imul", dst: eax, src: word(rightReg) });
        } else if (operator === "&") {
          emit({ op: "and", dst: eax, src: word(rightReg) });
        } else if (operator === "|") {
          emit({ op: "or", dst: eax, src: word(rightReg) });
        } else {
          emit({ op: "xor", dst: eax, src: word(rightReg) });
        }
      } else if (rightConst !== undefined) {
        const imm32 = rightConst | 0;
        if (operator === "<<" || operator === ">>" || operator === ">>>") {
          const shift = imm32 & 31;
          if (shift !== 0) {
            if (operator === "<<") emit({ op: "shl", dst: eax, count: shift });
            else if (operator === ">>")
              emit({ op: "sar", dst: eax, count: shift });
            else emit({ op: "shr", dst: eax, count: shift });
          }
        } else if (operator === "imul") {
          emit({ op: "imul-imm", dst: eax, src: eax, immediate: imm(imm32) });
        } else if (operator === "&") {
          if (imm32 !== -1) emit({ op: "and", dst: eax, src: imm(imm32) });
        } else if (operator === "|") {
          if (imm32 !== 0) emit({ op: "or", dst: eax, src: imm(imm32) });
        } else if (imm32 !== 0) {
          emit({ op: "xor", dst: eax, src: imm(imm32) });
        }
      } else {
        throw "x86-64 int bitwise right invariant";
      }
    }
    function emitFusedIntStore(
      operator: string,
      leftId: number,
      rightId: number,
      dstReg: number,
    ): void {
      if (operator === "+" || operator === "-") {
        const leftReg = intRegOf.get(leftId);
        const rightReg = intRegOf.get(rightId);
        const leftConst = intConstOf.get(leftId);
        const rightConst = intConstOf.get(rightId);
        if (operator === "+") {
          if (leftReg === dstReg && rightReg !== undefined) {
            emit({ op: "add", dst: gpr(dstReg), src: gpr(rightReg) });
            return;
          }
          if (rightReg === dstReg && leftReg !== undefined) {
            emit({ op: "add", dst: gpr(dstReg), src: gpr(leftReg) });
            return;
          }
          if (leftReg === dstReg && rightConst !== undefined) {
            if (rightConst === 0) return;
            if (rightConst >= -2147483648 && rightConst <= 2147483647) {
              emit({ op: "add", dst: gpr(dstReg), src: imm(rightConst) });
            } else {
              loadInt64Const(rax, rightConst);
              emit({ op: "add", dst: gpr(dstReg), src: rax });
            }
            return;
          }
          if (rightReg === dstReg && leftConst !== undefined) {
            if (leftConst === 0) return;
            if (leftConst >= -2147483648 && leftConst <= 2147483647) {
              emit({ op: "add", dst: gpr(dstReg), src: imm(leftConst) });
            } else {
              loadInt64Const(rax, leftConst);
              emit({ op: "add", dst: gpr(dstReg), src: rax });
            }
            return;
          }
        } else if (leftReg === dstReg) {
          if (rightReg !== undefined) {
            emit({ op: "sub", dst: gpr(dstReg), src: gpr(rightReg) });
            return;
          }
          if (rightConst !== undefined) {
            if (rightConst === 0) return;
            if (rightConst >= -2147483648 && rightConst <= 2147483647) {
              emit({ op: "sub", dst: gpr(dstReg), src: imm(rightConst) });
            } else {
              loadInt64Const(rax, rightConst);
              emit({ op: "sub", dst: gpr(dstReg), src: rax });
            }
            return;
          }
        }
        if (leftReg !== undefined)
          emit({ op: "mov", dst: rax, src: gpr(leftReg) });
        else if (leftConst !== undefined) loadInt64Const(rax, leftConst);
        else throw "x86-64 fused int left invariant";
        if (rightReg !== undefined) {
          if (operator === "+")
            emit({ op: "add", dst: rax, src: gpr(rightReg) });
          else emit({ op: "sub", dst: rax, src: gpr(rightReg) });
        } else if (rightConst !== undefined) {
          if (rightConst !== 0) {
            if (rightConst >= -2147483648 && rightConst <= 2147483647) {
              if (operator === "+")
                emit({ op: "add", dst: rax, src: imm(rightConst) });
              else emit({ op: "sub", dst: rax, src: imm(rightConst) });
            } else {
              loadInt64Const(r10, rightConst);
              if (operator === "+") emit({ op: "add", dst: rax, src: r10 });
              else emit({ op: "sub", dst: rax, src: r10 });
            }
          }
        } else throw "x86-64 fused int right invariant";
        emit({ op: "mov", dst: gpr(dstReg), src: rax });
        return;
      }
      emitIntBitwise(operator, leftId, rightId);
      if (operator === ">>>") emit({ op: "mov", dst: word(dstReg), src: eax });
      else emit({ op: "movsx", dst: gpr(dstReg), src: eax });
    }
    function call(op: Instruction, block: Block, index: number): void {
      if (op.kind !== "call" && op.kind !== "call-indirect")
        throw "call invariant";
      pollWorkerStop();
      const args = argumentsByFunction[op.target];
      const callee = module.functions[op.target];
      if (args === undefined || callee === undefined) throw "callee invariant";
      const imported = entryImports.get(op.target);
      if (callee.import === true && imported === undefined)
        fail("UNSUPPORTED", "unsupported managed import " + callee.name);
      if (op.kind === "call-indirect") {
        const scriptEntryKind =
          op.scriptArguments !== undefined && callee.scriptEntry === true
            ? (scriptEntryCallees?.get(op.callee) ?? 0)
            : 0;
        if (scriptEntryKind === 2) loadGpr(r9, op.callee);
        else if (scriptEntryKind === 1) {
          loadGpr(r9, op.callee);
          emit({ op: "test", dst: r9, src: r9 });
          emit({ op: "jcc", cc: "e", target: label(trapLabel) });
        } else {
          guardRecord(op.callee, functionRecord, trapLabel);
          emit({
            op: "mov",
            dst: rax,
            src: mem(9, nativeFunctionSignatureOffset),
          });
          address(scratch, signature(op.target));
          emit({ op: "cmp", dst: rax, src: scratch });
          if (
            (op.discardResult === true || op.prefixArity === true) &&
            !signatureImports.has(op.target)
          ) {
            const shape = signatures[op.target];
            if (shape === undefined)
              throw "discarded result signature invariant";
            const valid = fnLabel + ":signature:" + String(instructionCount);
            const candidates: string[] = [];
            const seen = new Set<string>([shape.name]);
            if (op.prefixArity === true && callee.scriptEntry !== true) {
              let prefix = "";
              for (let k = 0; k <= args.length; k++) {
                if (op.discardResult === true) {
                  const matches = discardSignatures.get(prefix);
                  if (matches !== undefined)
                    for (const match of matches) {
                      if (match !== undefined && !seen.has(match)) {
                        seen.add(match);
                        candidates.push(match);
                      }
                    }
                } else if (k < args.length) {
                  const candidateName =
                    "signature:" + callee.returnType + prefix;
                  if (
                    addressTakenSignatures.has(candidateName) &&
                    !seen.has(candidateName)
                  ) {
                    seen.add(candidateName);
                    candidates.push(candidateName);
                  }
                }
                const arg = args[k];
                if (arg !== undefined) prefix += ":" + arg.type;
              }
            } else if (op.discardResult === true) {
              const matches = discardSignatures.get(shape.parameters);
              if (matches !== undefined)
                for (const match of matches) {
                  if (match !== undefined && !seen.has(match)) {
                    seen.add(match);
                    candidates.push(match);
                  }
                }
            }
            for (const match of candidates) {
              branch(emit, "e", valid);
              emit({ op: "lea", dst: scratch, src: rip(match) });
              emit({ op: "cmp", dst: rax, src: scratch });
            }
            branch(emit, "ne", trapLabel);
            emit({ op: "label", name: valid });
          } else branch(emit, "ne", trapLabel);
        }
        emit({
          op: "mov",
          dst: environment,
          src: mem(9, nativeFunctionEnvironmentOffset),
        });
        emit({ op: "mov", dst: r10, src: mem(9, nativeFunctionEntryOffset) });
      } else if (op.environment === "inherit") {
        if (savedEnvironment === undefined)
          throw "inherited environment invariant";
        emit({ op: "mov", dst: environment, src: frame(savedEnvironment) });
      } else emit({ op: "xor", dst: environment, src: environment });
      for (let i = 0; i < args.length; i++) {
        const arg = args[i],
          id = op.arguments[i];
        if (arg === undefined || id === undefined) throw "argument invariant";
        if (arg.kind === "float") {
          const ir = intRegOf.get(id);
          if (ir !== undefined) {
            emit({ op: "cvtsi2sd", dst: xmm(arg.index), src: gpr(ir) });
          } else {
            emit({ op: "movsd", dst: xmm(arg.index), src: floatOperand(id) });
          }
        } else {
          const dst = arg.kind === "integer" ? gpr(arg.index) : rax;
          if (scalarByteLength(arg.type) === 16)
            emit({ op: "lea", dst, src: frame(home(id)) });
          else {
            const xr = xmmRegOf.get(id);
            if (xr !== undefined) {
              if (arg.kind === "stack") {
                emit({ op: "movsd", dst: mem(4, arg.index), src: xmm(xr) });
                continue;
              }
              floatBits(emit, dst, xmm(xr));
            } else {
              loadGpr(dst, id);
            }
          }
          if (arg.kind === "stack")
            emit({ op: "mov", dst: mem(4, arg.index), src: rax });
        }
      }
      emit({ op: "mov", dst: context, src: contextReg });
      if (op.receiver === undefined)
        emit({ op: "xor", dst: receiver, src: receiver });
      else emit({ op: "lea", dst: receiver, src: frame(home(op.receiver)) });
      emit({ op: "lea", dst: result, src: frame(callResult) });
      emit({ op: "mov", dst: frame(callResult), src: imm(0) });
      emit({ op: "mov", dst: frame(callResult + 8), src: imm(0) });
      if (op.kind === "call" && imported !== undefined)
        address(r10, importedAddress(imported));
      emit({
        op: "call",
        target:
          op.kind === "call-indirect" || imported !== undefined
            ? r10
            : label(functionLabel(op.target)),
      });
      safepoint(block, index);
      pollWorkerStop();
      checkCallCompletion(block);
      const returnType = callee.returnType;
      const id = op.id;
      if (id !== undefined && returnType !== "void") {
        copyFrame(
          callResult + resultPayload,
          home(id),
          scalarByteLength(returnType),
        );
        types.set(id, returnType);
      }
    }

    function numberBits(): void {
      emit({ op: "cvtsi2sd", dst: x0, src: rax });
      floatBits(emit, rax, x0);
    }
    function callExecutable(
      entry: Memory<64>,
      input: number | undefined,
      operation:
        | "executable-call-number"
        | "executable-call-value"
        | "executable-call-managed",
      id: number,
      block: Block,
      index: number,
    ): void {
      if (operation === "executable-call-managed") pollWorkerStop();
      serializeCode(emit);
      exactInteger(emit, entry, r10, trapLabel);
      emit({ op: "test", dst: r10, src: r10 });
      branch(emit, "le", trapLabel);
      emit({ op: "mov", dst: context, src: contextReg });
      emit({ op: "xor", dst: environment, src: environment });
      emit({ op: "xor", dst: receiver, src: receiver });
      emit({ op: "lea", dst: result, src: frame(callResult) });
      emit({ op: "mov", dst: frame(callResult), src: imm(0) });
      if (operation !== "executable-call-number") {
        if (input === undefined) throw "executable input invariant";
        const value = frame(home(input));
        if (operation === "executable-call-managed")
          emit({ op: "mov", dst: gpr(8), src: value });
        else emit({ op: "lea", dst: gpr(8), src: value });
      }
      emit({ op: "call", target: r10 });
      if (operation === "executable-call-managed") {
        safepoint(block, index);
        checkCallCompletion(block);
      } else {
        emit({ op: "cmp", dst: eax, src: imm(normal) });
        branch(emit, "ne", trapLabel);
      }
      if (operation !== "executable-call-number")
        copy(emit, frame(callResult + resultPayload + 8), frame(home(id) + 8));
      emit({ op: "mov", dst: rax, src: frame(callResult + resultPayload) });
      define(id, operation === "executable-call-number" ? "number" : "general");
    }
    function emitAllocationFailure(
      handler: { readonly target: number; readonly slot: number } | undefined,
    ): void {
      emit({ op: "mov", dst: frame(callResult), src: imm(0) });
      emit({
        op: "mov",
        dst: rax,
        src: bits(
          nativeStackOverflowPayload % 4294967296,
          Math.floor(nativeStackOverflowPayload / 4294967296),
        ),
      });
      emit({ op: "mov", dst: frame(callResult + 8), src: rax });
      if (handler === undefined) publish(thrown, callResult, 16);
      else raiseToHandler(handler.target, handler.slot, callResult);
    }

    function callAllocator(block: Block, index: number, _site: string): void {
      emit({ op: "lea", dst: result, src: frame(callResult) });
      emit({ op: "call", target: label(allocateCallLabel) });
      if (allocationProbes) probes.interval("alloc.slow", false);
      emit({ op: "call", target: mem(3, allocatorEntryOffset) });
      safepoint(block, index);
      if (allocationProbes) probes.interval("alloc.slow", true);
      checkCallCompletion(block);
    }

    /** R10 is the aligned allocation size. Only RAX survives, with the
     * allocated address (cleared unless `skipClear` is true). Constructors
     * must reload movable arguments from homes. */
    function allocate(
      block: Block,
      index: number,
      site: string,
      denied?: string,
      skipClear: boolean = false,
    ): void {
      pollWorkerStop();
      const fits = site + ":fits";
      if (!generational) {
        const deniedLabel = denied ?? site + ":denied";
        emit({ op: "mov", dst: rax, src: mem(3, heapCursorOffset) });
        emit({
          op: "lea",
          dst: scratch,
          src: {
            kind: "mem",
            width: 64,
            address: { kind: "base", base: 0, index: 10, disp: 0 },
          },
        });
        emit({ op: "cmp", dst: scratch, src: mem(3, heapEndOffset) });
        branch(emit, "a", deniedLabel);
        emit({ op: "mov", dst: mem(3, heapCursorOffset), src: scratch });
        queueDenied(deniedLabel, block);
        return;
      }
      const slow = site + ":slow";
      const clear = site + ":clear";
      if (inlineAllocation) {
        // The allocator routes requests of at least the published threshold
        // directly to old space; match it before bumping.
        emit({ op: "mov", dst: scratch, src: mem(3, allocationStateOffset) });
        emit({
          op: "cmp",
          dst: word(10),
          src: { ...mem(11, nativeGenerationalLargeObjectOffset), width: 32 },
        });
        branch(emit, "ae", slow);
        // top + size against the limit: zero-extended uint32 offsets in
        // 64-bit registers, so a limit lowered below an in-flight top (a
        // debugger arming sampling) sends the next allocation to the slow
        // path instead of wrapping (docs/allocation-throughput.md).
        emit({ op: "mov", dst: eax, src: { ...mem(11, 4), width: 32 } });
        emit({ op: "mov", dst: word(9), src: { ...mem(11, 0), width: 32 } });
        emit({
          op: "lea",
          dst: gpr(8),
          src: {
            kind: "mem",
            width: 64,
            address: { kind: "base", base: 9, index: 10, disp: 0 },
          },
        });
        emit({ op: "cmp", dst: rax, src: gpr(8) });
        branch(emit, "b", slow);
        emit({ op: "mov", dst: { ...mem(11, 0), width: 32 }, src: word(8) });
        // A generational nursery keeps no start bits: it is bump-allocated
        // without gaps, so the compactor's rare fallback and heap tools walk
        // it by extents. The object's address is the nursery's absolute
        // address plus the young top before this allocation.
        emit({
          op: "mov",
          dst: rax,
          src: mem(11, nativeGenerationalNurseryAddressOffset),
        });
        emit({ op: "add", dst: rax, src: r9 });
        if (!skipClear) {
          emit({ op: "label", name: clear });
          emit({ op: "call", target: label(clearAllocationLabel) });
        }
        emit({ op: "label", name: fits });
        coldAllocations.push({
          slow,
          resume: skipClear ? fits : clear,
          block,
          index,
          site,
          span,
        });
        if (denied !== undefined) queueDenied(denied, block);
        return;
      }
      emit({ op: "mov", dst: frame(savedAllocationSize), src: r10 });
      callAllocator(block, index, site);
      emit({ op: "movsd", dst: x0, src: frame(callResult + resultPayload) });
      emit({ op: "mov", dst: r10, src: frame(savedAllocationSize) });
      emit({ op: "call", target: label(allocateFinishLabel) });
      if (!skipClear) {
        emit({ op: "call", target: label(clearAllocationLabel) });
      }
      if (denied !== undefined) queueDenied(denied, block);
    }

    function remember(): void {
      // The store leaves the object start in R9; context is pinned in RBX.
      if (!generational) return;
      emit({ op: "call", target: label(rememberLabel) });
    }

    function vectorGuard(
      value: number,
      register: Gpr<64>,
      invalid: string,
    ): void {
      loadGpr(register, value);
      emit({ op: "test", dst: register, src: register });
      branch(emit, "e", invalid);
      emit({ op: "cmp", dst: mem(register.index, 0), src: imm(6) });
      branch(emit, "ne", invalid);
    }

    function ownedIndexed(
      id: number,
      length: number,
      type: ScalarType,
      width: ElementBytes,
      marker: number,
      block: Block,
      index: number,
    ): void {
      const site = fnLabel + ":array:" + String(id);
      const denied = site + ":invalid";
      exactInteger(emit, frame(home(length)), r9, denied);
      emit({
        op: "mov",
        dst: word(11),
        src: imm(
          Math.floor((0xffffffff - nativeArrayInlineOffset - 7) / width),
        ),
      });
      emit({ op: "cmp", dst: r9, src: scratch });
      branch(emit, "a", denied);
      if (generational && marker !== 6) {
        const inline = site + ":inline";
        const offHeap = site + ":offheap";
        const done = site + ":done";
        emit({
          op: "lea",
          dst: r10,
          src: {
            kind: "mem",
            width: 64,
            address: {
              kind: "base",
              index: 9,
              scale: width,
              disp: 0,
            },
          },
        });
        emit({ op: "cmp", dst: r10, src: imm(1048576) });
        branch(emit, "b", inline);
        emit({ op: "mov", dst: scratch, src: mem(3, allocationStateOffset) });
        emit({ op: "test", dst: scratch, src: scratch });
        branch(emit, "e", inline);
        emit({
          op: "cmp",
          dst: word(10),
          src: { ...mem(11, nativeGenerationalLargeObjectOffset), width: 32 },
        });
        branch(emit, "ae", offHeap);
        emit({ op: "label", name: inline });
        emit({
          op: "lea",
          dst: r10,
          src: {
            kind: "mem",
            width: 64,
            address: {
              kind: "base",
              base: 10,
              disp: nativeArrayInlineOffset + 7,
            },
          },
        });
        emit({ op: "and", dst: r10, src: imm(-8) });
        allocate(block, index, site, denied);
        exactInteger(emit, frame(home(length)), r9, trapLabel);
        emit({ op: "mov", dst: mem(0, 0), src: imm(marker) });
        emit({ op: "mov", dst: mem(0, nativeArrayLengthOffset), src: r9 });
        emit({ op: "lea", dst: r10, src: mem(0, nativeArrayInlineOffset) });
        emit({ op: "mov", dst: mem(0, nativeArrayDataOffset), src: r10 });
        emit({ op: "jmp", target: label(done) });
        emit({ op: "label", name: offHeap });
        emit({ op: "mov", dst: frame(savedAllocationSize), src: r10 });
        pollWorkerStop();
        emit({ op: "mov", dst: r10, src: frame(savedAllocationSize) });
        emit({ op: "neg", dst: r10 });
        callAllocator(block, index, offHeap);
        emit({ op: "movsd", dst: x0, src: frame(callResult + resultPayload) });
        emit({ op: "mov", dst: r10, src: imm(nativeArrayBorrowedByteLength) });
        emit({ op: "call", target: label(allocateFinishLabel) });
        exactInteger(emit, frame(home(length)), r9, trapLabel);
        emit({
          op: "mov",
          dst: scratch,
          src: bits(marker, nativeHeaderFlagUnit / 4294967296),
        });
        emit({ op: "mov", dst: mem(0, 0), src: scratch });
        emit({ op: "mov", dst: mem(0, nativeArrayLengthOffset), src: r9 });
        emit({ op: "label", name: done });
        define(id, type);
        return;
      }
      emit({
        op: "lea",
        dst: r10,
        src: {
          kind: "mem",
          width: 64,
          address: {
            kind: "base",
            index: 9,
            scale: width,
            disp: nativeArrayInlineOffset + 7,
          },
        },
      });
      emit({ op: "and", dst: r10, src: imm(-8) });
      allocate(block, index, site, denied);
      if (generational) exactInteger(emit, frame(home(length)), r9, trapLabel);
      emit({ op: "mov", dst: mem(0, 0), src: imm(marker) });
      emit({ op: "mov", dst: mem(0, nativeArrayLengthOffset), src: r9 });
      if (marker !== 6) {
        emit({ op: "lea", dst: r10, src: mem(0, nativeArrayInlineOffset) });
        emit({ op: "mov", dst: mem(0, nativeArrayDataOffset), src: r10 });
      }
      define(id, type);
    }

    function arrayView(
      op: {
        readonly id: number;
        readonly array: number;
        readonly begin: number;
        readonly length: number;
      },
      block: Block,
      index: number,
    ): void {
      const site = fnLabel + ":view:" + String(op.id);
      const denied = site + ":invalid";
      const type = typeOf(op.array);
      const width = arrayWidth(type);
      const length = gpr(8);
      exactInteger(emit, frame(home(op.begin)), r9, trapLabel);
      exactInteger(emit, frame(home(op.length)), length, trapLabel);
      emit({ op: "mov", dst: rdx, src: frame(home(op.array)) });
      emit({ op: "mov", dst: scratch, src: mem(2, nativeArrayLengthOffset) });
      emit({ op: "sub", dst: scratch, src: r9 });
      branch(emit, "b", trapLabel);
      emit({ op: "cmp", dst: length, src: scratch });
      branch(emit, "a", trapLabel);
      emit({ op: "mov", dst: r10, src: imm(nativeArrayViewByteLength) });
      allocate(block, index, site, denied);
      if (generational) {
        exactInteger(emit, frame(home(op.begin)), r9, trapLabel);
        exactInteger(emit, frame(home(op.length)), length, trapLabel);
      }
      emit({ op: "mov", dst: rdx, src: frame(home(op.array)) });
      emit({
        op: "mov",
        dst: scratch,
        src: bits(
          typedArrayMarker(type),
          2 * (nativeHeaderFlagUnit / 4294967296),
        ),
      });
      emit({ op: "mov", dst: mem(0, 0), src: scratch });
      emit({ op: "mov", dst: mem(0, nativeArrayLengthOffset), src: length });
      emit({ op: "mov", dst: scratch, src: mem(2, nativeArrayDataOffset) });
      emit({
        op: "lea",
        dst: r10,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 11, index: 9, scale: width, disp: 0 },
        },
      });
      emit({ op: "mov", dst: mem(0, nativeArrayDataOffset), src: r10 });
      emit({ op: "mov", dst: mem(0, nativeArrayOwnerOffset), src: rdx });
      emit({
        op: "mov",
        dst: mem(0, nativeArrayViewByteLength - 8),
        src: imm(0),
      });
      define(op.id, type);
    }

    /** The byte length of typed ArrayBuffer `buffer` (an owning or borrowed
     * array: marker < nativeBuiltinMarkerLimit with low three bits 2-5 for
     * 1-, 2-, 4- and 8-byte elements) into `output`; rcx keeps the element
     * width's shift. */
    function bufferByteLength(buffer: Gpr<64>, output: Gpr<64>): void {
      const shift = gpr(1);
      marker(buffer, shift);
      emit({ op: "cmp", dst: shift, src: imm(nativeBuiltinMarkerLimit) });
      branch(emit, "ae", trapLabel);
      emit({ op: "and", dst: shift, src: imm(7) });
      emit({ op: "sub", dst: shift, src: imm(2) });
      emit({ op: "cmp", dst: shift, src: imm(3) });
      branch(emit, "a", trapLabel);
      emit({
        op: "mov",
        dst: output,
        src: mem(buffer.index, nativeArrayLengthOffset),
      });
      emit({ op: "shl", dst: output, count: "cl" });
    }
    /** A typed-array view over a typed ArrayBuffer (`array-view`): the
     * subarray layout with the target type's marker, its data at the
     * buffer's data plus `byteOffset`, and the buffer as owner. */
    function bufferView(
      op: {
        readonly id: number;
        readonly type: NativeTypedArray;
        readonly buffer: number;
        readonly byteOffset: number;
        readonly length: number;
      },
      block: Block,
      index: number,
    ): void {
      const site = fnLabel + ":buffer-view:" + String(op.id);
      const denied = site + ":invalid";
      const width = arrayWidth(op.type);
      const length = gpr(8);
      function operands(): void {
        exactInteger(emit, frame(home(op.byteOffset)), r9, trapLabel);
        exactInteger(emit, frame(home(op.length)), length, trapLabel);
      }
      operands();
      emit({ op: "cmp", dst: r9, src: imm(0) });
      branch(emit, "l", trapLabel);
      emit({ op: "cmp", dst: length, src: imm(0) });
      branch(emit, "l", trapLabel);
      if (width > 1) {
        // The offset is a multiple of the element width.
        emit({ op: "test", dst: r9, src: imm(width - 1) });
        branch(emit, "ne", trapLabel);
      }
      // The view's end lies within the buffer's bytes.
      emit({
        op: "lea",
        dst: r10,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 9, index: 8, scale: width, disp: 0 },
        },
      });
      emit({ op: "mov", dst: rdx, src: frame(home(op.buffer)) });
      bufferByteLength(rdx, scratch);
      emit({ op: "cmp", dst: r10, src: scratch });
      branch(emit, "a", trapLabel);
      emit({ op: "mov", dst: r10, src: imm(nativeArrayViewByteLength) });
      allocate(block, index, site, denied);
      if (generational) operands();
      // A slow allocation can move the buffer: reload it.
      emit({ op: "mov", dst: rdx, src: frame(home(op.buffer)) });
      emit({
        op: "mov",
        dst: scratch,
        src: bits(
          typedArrayMarker(op.type),
          2 * (nativeHeaderFlagUnit / 4294967296),
        ),
      });
      emit({ op: "mov", dst: mem(0, 0), src: scratch });
      emit({ op: "mov", dst: mem(0, nativeArrayLengthOffset), src: length });
      emit({ op: "mov", dst: scratch, src: mem(2, nativeArrayDataOffset) });
      emit({ op: "add", dst: scratch, src: r9 });
      emit({ op: "mov", dst: mem(0, nativeArrayDataOffset), src: scratch });
      emit({ op: "mov", dst: mem(0, nativeArrayOwnerOffset), src: rdx });
      emit({
        op: "mov",
        dst: mem(0, nativeArrayViewByteLength - 8),
        src: imm(0),
      });
      define(op.id, op.type);
    }

    function marker(object: Gpr<64>, output: Gpr<64>): void {
      emit({ op: "mov", dst: output, src: mem(object.index, 0) });
      emit({ op: "shl", dst: output, count: 64 - nativeHeaderFlagsShift });
      emit({ op: "shr", dst: output, count: 64 - nativeHeaderFlagsShift });
    }

    function generalTruth(value: number, invert: boolean, site: string): void {
      const numeric = site + ":number";
      const string = site + ":string";
      const boolean = site + ":boolean";
      const done = site + ":done";
      emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "mov", dst: r9, src: frame(home(value)) });
      emit({ op: "test", dst: r9, src: r9 });
      branch(emit, "e", done);
      emit({ op: "cmp", dst: r9, src: imm(4) });
      branch(emit, "e", done);
      emit({ op: "cmp", dst: r9, src: imm(6) });
      branch(emit, "a", trapLabel);
      emit({ op: "cmp", dst: r9, src: imm(1) });
      branch(emit, "e", numeric);
      emit({ op: "cmp", dst: r9, src: imm(2) });
      branch(emit, "e", boolean);
      emit({ op: "cmp", dst: r9, src: imm(3) });
      branch(emit, "e", string);
      emit({ op: "mov", dst: eax, src: imm(1) });
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: numeric });
      emit({ op: "movsd", dst: x0, src: frame(home(value) + 8) });
      emit({ op: "xorpd", dst: xmm(1), src: xmm(1) });
      emit({ op: "ucomisd", dst: x0, src: xmm(1) });
      // Both zero and NaN set ZF.
      setBoolean(emit, "ne", 0);
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: boolean });
      emit({ op: "mov", dst: rax, src: frame(home(value) + 8) });
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: string });
      emit({ op: "mov", dst: r9, src: frame(home(value) + 8) });
      emit({ op: "cmp", dst: length32(9), src: imm(0) });
      setBoolean(emit, "ne", 0);
      emit({ op: "label", name: done });
      if (invert) emit({ op: "xor", dst: eax, src: imm(1) });
    }

    function weakGuard(value: number): void {
      emit({ op: "cmp", dst: frame(home(value)), src: imm(5) });
      branch(emit, "ne", trapLabel);
      emit({ op: "mov", dst: r9, src: frame(home(value) + 8) });
      emit({ op: "test", dst: r9, src: r9 });
      branch(emit, "e", trapLabel);
      marker(r9, scratch);
      emit({ op: "cmp", dst: scratch, src: imm(nativeWeakSlotMarker) });
      branch(emit, "ne", trapLabel);
    }

    function arrayOwner(array: number, site: string): void {
      // Walk the view chain until the owned or borrowed backing array.
      emit({ op: "mov", dst: rax, src: frame(home(array)) });
      const loop = site + ":owner";
      const done = loop + ":done";
      emit({ op: "label", name: loop });
      emit({ op: "mov", dst: r10, src: mem(0, 0) });
      emit({ op: "shr", dst: r10, count: nativeHeaderFlagsShift });
      emit({ op: "and", dst: r10, src: imm(7) });
      emit({ op: "cmp", dst: r10, src: imm(2) });
      branch(emit, "ne", done);
      emit({ op: "mov", dst: rax, src: mem(0, nativeArrayOwnerOffset) });
      emit({ op: "jmp", target: label(loop) });
      emit({ op: "label", name: done });
    }

    function typedArrayElements(type: ScalarType): NativeTypedArray {
      const array = nativeTypedArray(type);
      if (array === undefined) throw "typed array element invariant";
      return array;
    }
    /** ToUint8Clamp of a number into EAX: NaN and anything below 0.5 give
     * 0, anything from 254.5 gives 255, and the rest round to nearest, ties
     * to even (CVTSD2SI under the default MXCSR). Preserves R9. */
    function clampedByte(value: number, site: string): void {
      const done = site + ":clamped";
      const x1 = xmm(1);
      emit({ op: "movsd", dst: x0, src: floatOperand(value) });
      emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "xorpd", dst: x1, src: x1 });
      emit({ op: "comisd", dst: x0, src: x1 });
      // Unordered (NaN) or not above zero.
      branch(emit, "be", done);
      emit({ op: "mov", dst: eax, src: imm(255) });
      emit({ op: "mov", dst: r10, src: bits(0, 0x406fe000) });
      bitsFloat(emit, x1, r10);
      emit({ op: "comisd", dst: x0, src: x1 });
      branch(emit, "ae", done);
      emit({ op: "cvtsd2si", dst: eax, src: x0 });
      emit({ op: "label", name: done });
    }
    /** An Atomics operation on a native integer array (the IR's
     * `array-atomic`). Locked instructions (and xchg, which is locked with
     * a memory operand) order every access sequentially consistently under
     * x86-TSO, so a load is a plain load. The element's previous value
     * ends in eax, zero-extended. */
    function arrayAtomic(op: {
      readonly operation: ArrayAtomicOperation;
      readonly id: number | undefined;
      readonly array: number;
      readonly index: number;
      readonly operands: readonly number[];
    }): void {
      const width = arrayWidth(typeOf(op.array)),
        rcx = gpr(1);
      if (width === 8) throw "atomic array type invariant";
      const bits: 8 | 16 | 32 = width === 1 ? 8 : width === 2 ? 16 : 32;
      const sized = (index: number): Gpr<8 | 16 | 32> => ({
        kind: "gpr",
        width: bits,
        index,
      });
      // The lowering validated the index.
      exactInteger(emit, frame(home(op.index)), r9, trapLabel);
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "cmp", dst: r9, src: mem(11, nativeArrayLengthOffset) });
      branch(emit, "ae", trapLabel);
      // ToUint32 (eax) preserves r9 and r10. A compare-exchange's
      // replacement goes to r10 and its expected value to eax, the
      // comparand of cmpxchg; other operations' value ends in eax.
      const [first, second] = op.operands;
      if (second !== undefined) {
        numbers.toWord(frame(home(second)));
        emit({ op: "mov", dst: r10, src: rax });
      }
      if (first !== undefined) numbers.toWord(frame(home(first)));
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      const element: Memory<8 | 16 | 32> = {
        kind: "mem",
        width: bits,
        address: { kind: "base", base: 11, index: 9, scale: width, disp: 0 },
      };
      // eax = the element, zero-extended.
      function loadElement(): void {
        if (bits === 32) emit({ op: "mov", dst: eax, src: element });
        else emit({ op: "movzx", dst: eax, src: element });
      }
      switch (op.operation) {
        case "load":
          loadElement();
          break;
        case "store":
        case "exchange":
          emit({ op: "xchg", dst: element, src: sized(0) });
          break;
        case "add":
        case "sub":
          if (op.operation === "sub") emit({ op: "neg", dst: eax });
          emit({ op: "lock-xadd", dst: element, src: sized(0) });
          break;
        case "compare-exchange":
          emit({ op: "lock-cmpxchg", dst: element, src: sized(10) });
          break;
        default: {
          // and, or, xor: retry a compare-exchange of the combined value
          // (ecx) until the element is unchanged since it was read (eax).
          const retry =
            fnLabel + ":atomic:" + String(instructionCount) + ":retry";
          emit({ op: "mov", dst: r10, src: rax });
          loadElement();
          emit({ op: "label", name: retry });
          emit({ op: "mov", dst: rcx, src: rax });
          if (op.operation === "and") emit({ op: "and", dst: rcx, src: r10 });
          else if (op.operation === "or")
            emit({ op: "or", dst: rcx, src: r10 });
          else emit({ op: "xor", dst: rcx, src: r10 });
          emit({ op: "lock-cmpxchg", dst: element, src: sized(1) });
          branch(emit, "ne", retry);
        }
      }
      const id = op.id;
      if (id === undefined) return;
      // A compare-exchange that stored leaves its comparand in eax, whose
      // ToUint32 conversion may have left bits above it in rax.
      const elementKind = typedArrayLayout(
        typedArrayElements(typeOf(op.array)),
      ).element;
      if (elementKind === "signed")
        emit({ op: "movsx", dst: rax, src: sized(0) });
      else if (bits === 32) emit({ op: "mov", dst: eax, src: eax });
      else emit({ op: "movzx", dst: eax, src: sized(0) });
      numberBits();
      define(id, "number");
    }
    /** Tear-free 64-bit element read into a Uint32Array scratch buffer's low
     * two words; returns whether the index was valid. */
    function arrayWord64Read(op: {
      readonly id: number;
      readonly array: number;
      readonly index: number;
      readonly scratch: number;
    }): void {
      const invalid = fnLabel + ":word64-read:" + String(instructionCount);
      const done = invalid + ":done";
      exactInteger(emit, frame(home(op.index)), r9, invalid);
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "cmp", dst: r9, src: mem(11, nativeArrayLengthOffset) });
      branch(emit, "ae", invalid);
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({
        op: "mov",
        dst: rax,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 11, index: 9, scale: 8, disp: 0 },
        },
      });
      emit({ op: "mov", dst: scratch, src: frame(home(op.scratch)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({ op: "mov", dst: mem(11, 0), src: rax });
      emit({ op: "mov", dst: eax, src: imm(1) });
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: invalid });
      emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "label", name: done });
      define(op.id, "boolean");
    }
    /** Tear-free 64-bit element write from a Uint32Array scratch buffer's low
     * two words. */
    function arrayWord64Write(op: {
      readonly array: number;
      readonly index: number;
      readonly scratch: number;
    }): void {
      const done = fnLabel + ":word64-write:" + String(instructionCount);
      exactInteger(emit, frame(home(op.index)), r9, done);
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "cmp", dst: r9, src: mem(11, nativeArrayLengthOffset) });
      branch(emit, "ae", done);
      emit({ op: "mov", dst: r10, src: frame(home(op.scratch)) });
      emit({ op: "mov", dst: r10, src: mem(10, nativeArrayDataOffset) });
      emit({ op: "mov", dst: rax, src: mem(10, 0) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({
        op: "mov",
        dst: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 11, index: 9, scale: 8, disp: 0 },
        },
        src: rax,
      });
      emit({ op: "label", name: done });
    }
    function bytesLoad(op: {
      readonly id: number;
      readonly array: number;
      readonly offset: number;
      readonly element:
        "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "f16" | "f32" | "f64";
      readonly littleEndian: number;
    }): void {
      const site = fnLabel + ":bytes-load:" + String(instructionCount);
      const skip = site + ":le";
      const idxReg = resolveUncheckedIndexReg(op.offset, r9);
      const arrReg = gprRegOf.get(op.array);
      if (arrReg !== undefined) {
        emit({
          op: "mov",
          dst: scratch,
          src: mem(arrReg, nativeArrayDataOffset),
        });
      } else {
        emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
        emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      }
      const address: Address = {
        kind: "base",
        base: 11,
        index: idxReg,
        scale: 1,
        disp: 0,
      };
      const el = op.element;
      if (el === "i8") {
        emit({
          op: "movsx",
          dst: rax,
          src: { kind: "mem", width: 8, address },
        });
        defineIntFromRax(op.id);
        return;
      } else if (el === "u8") {
        emit({
          op: "movzx",
          dst: eax,
          src: { kind: "mem", width: 8, address },
        });
        defineIntFromRax(op.id);
        return;
      } else if (el === "i16" || el === "u16" || el === "f16") {
        emit({
          op: "movzx",
          dst: eax,
          src: { kind: "mem", width: 16, address },
        });
        emit({ op: "cmp", dst: gprOperand(op.littleEndian), src: imm(0) });
        branch(emit, "ne", skip);
        emit({ op: "bswap", dst: eax });
        emit({ op: "shr", dst: eax, count: 16 });
        emit({ op: "label", name: skip });
        if (el === "f16") {
          numbers.fromFloat16();
        } else {
          if (el === "i16")
            emit({
              op: "movsx",
              dst: rax,
              src: { kind: "gpr", width: 16, index: 0 },
            });
          defineIntFromRax(op.id);
          return;
        }
      } else if (el === "i32" || el === "u32" || el === "f32") {
        emit({ op: "mov", dst: eax, src: { kind: "mem", width: 32, address } });
        emit({ op: "cmp", dst: gprOperand(op.littleEndian), src: imm(0) });
        branch(emit, "ne", skip);
        emit({ op: "bswap", dst: eax });
        emit({ op: "label", name: skip });
        if (el === "f32") {
          const toXmm: {
            readonly op: "movd";
            readonly dst: Xmm;
            readonly src: Gpr<32>;
          } = { op: "movd", dst: x0, src: eax };
          emit(toXmm);
          emit({ op: "cvtss2sd", dst: x0, src: x0 });
          defineXmm(op.id, "number", x0);
          return;
        } else {
          if (el === "i32") emit({ op: "movsx", dst: rax, src: eax });
          defineIntFromRax(op.id);
          return;
        }
      } else {
        emit({ op: "mov", dst: rax, src: { kind: "mem", width: 64, address } });
        emit({ op: "cmp", dst: gprOperand(op.littleEndian), src: imm(0) });
        branch(emit, "ne", skip);
        emit({ op: "bswap", dst: rax });
        emit({ op: "label", name: skip });
      }
      define(op.id, "number");
    }
    function bytesStore(op: {
      readonly array: number;
      readonly offset: number;
      readonly value: number;
      readonly element:
        "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "f16" | "f32" | "f64";
      readonly littleEndian: number;
    }): void {
      const site = fnLabel + ":bytes-store:" + String(instructionCount);
      const skip = site + ":le";
      const el = op.element;
      const valOp = floatOperand(op.value);
      if (el === "f64") {
        if (valOp.kind === "xmm") floatBits(emit, rax, valOp);
        else emit({ op: "mov", dst: rax, src: valOp });
      } else if (el === "f32") {
        emit({ op: "cvtsd2ss", dst: x0, src: valOp });
        float32Bits(emit, eax, x0);
      } else if (el === "f16") {
        numbers.toFloat16(valOp);
      } else {
        numbers.toWord(valOp);
      }
      if (el !== "i8" && el !== "u8") {
        emit({ op: "cmp", dst: gprOperand(op.littleEndian), src: imm(0) });
        branch(emit, "ne", skip);
        if (el === "f64") emit({ op: "bswap", dst: rax });
        else if (el === "i32" || el === "u32" || el === "f32")
          emit({ op: "bswap", dst: eax });
        else {
          emit({ op: "bswap", dst: eax });
          emit({ op: "shr", dst: eax, count: 16 });
        }
        emit({ op: "label", name: skip });
      }
      const idxReg = resolveUncheckedIndexReg(op.offset, r9);
      const arrReg = gprRegOf.get(op.array);
      if (arrReg !== undefined) {
        emit({
          op: "mov",
          dst: scratch,
          src: mem(arrReg, nativeArrayDataOffset),
        });
      } else {
        emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
        emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      }
      const address: Address = {
        kind: "base",
        base: 11,
        index: idxReg,
        scale: 1,
        disp: 0,
      };
      if (el === "i8" || el === "u8")
        emit({
          op: "mov",
          dst: { kind: "mem", width: 8, address },
          src: byte(0),
        });
      else if (el === "i16" || el === "u16" || el === "f16")
        emit({
          op: "mov",
          dst: { kind: "mem", width: 16, address },
          src: { kind: "gpr", width: 16, index: 0 },
        });
      else if (el === "i32" || el === "u32" || el === "f32")
        emit({ op: "mov", dst: { kind: "mem", width: 32, address }, src: eax });
      else
        emit({ op: "mov", dst: { kind: "mem", width: 64, address }, src: rax });
    }
    function bytesWord64Load(op: {
      readonly array: number;
      readonly offset: number;
      readonly scratch: number;
      readonly littleEndian: number;
    }): void {
      const skip =
        fnLabel + ":bytes-word64-load:" + String(instructionCount) + ":le";
      const idxReg = resolveUncheckedIndexReg(op.offset, r9);
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({
        op: "mov",
        dst: rax,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 11, index: idxReg, scale: 1, disp: 0 },
        },
      });
      emit({ op: "cmp", dst: frame(home(op.littleEndian)), src: imm(0) });
      branch(emit, "ne", skip);
      emit({ op: "bswap", dst: rax });
      emit({ op: "label", name: skip });
      emit({ op: "mov", dst: scratch, src: frame(home(op.scratch)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({ op: "mov", dst: mem(11, 0), src: rax });
    }
    function bytesWord64Store(op: {
      readonly array: number;
      readonly offset: number;
      readonly scratch: number;
      readonly littleEndian: number;
    }): void {
      const skip =
        fnLabel + ":bytes-word64-store:" + String(instructionCount) + ":le";
      emit({ op: "mov", dst: r10, src: frame(home(op.scratch)) });
      emit({ op: "mov", dst: r10, src: mem(10, nativeArrayDataOffset) });
      emit({ op: "mov", dst: rax, src: mem(10, 0) });
      emit({ op: "cmp", dst: frame(home(op.littleEndian)), src: imm(0) });
      branch(emit, "ne", skip);
      emit({ op: "bswap", dst: rax });
      emit({ op: "label", name: skip });
      const idxReg = resolveUncheckedIndexReg(op.offset, r9);
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({
        op: "mov",
        dst: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 11, index: idxReg, scale: 1, disp: 0 },
        },
        src: rax,
      });
    }
    /** Fill [from, to) of an 8-byte typed array with the 64-bit word staged in
     * `op.scratch`. */
    function arrayWord64Fill(op: {
      readonly array: number;
      readonly scratch: number;
      readonly from: number;
      readonly to: number;
    }): void {
      const site = fnLabel + ":word64-fill:" + String(instructionCount);
      const done = site + ":done";
      const loop = site + ":loop";
      emit({ op: "cvttsd2si", dst: r9, src: frame(home(op.from)) });
      emit({ op: "cvttsd2si", dst: r10, src: frame(home(op.to)) });
      emit({ op: "sub", dst: r10, src: r9 });
      branch(emit, "le", done);
      emit({ op: "mov", dst: scratch, src: frame(home(op.scratch)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({ op: "mov", dst: rax, src: mem(11, 0) });
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({
        op: "lea",
        dst: scratch,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 11, index: 9, scale: 8, disp: 0 },
        },
      });
      emit({ op: "label", name: loop });
      emit({ op: "mov", dst: mem(11, 0), src: rax });
      emit({ op: "add", dst: scratch, src: imm(8) });
      emit({ op: "dec", dst: r10 });
      branch(emit, "ne", loop);
      emit({ op: "label", name: done });
    }
    /** Sequentially consistent 64-bit Atomics operation on BigInt64Array /
     * BigUint64Array using `op.scratch` words [0..1] (and [2..3] for
     * compare-exchange replacement) for operand/result exchange. */
    function arrayAtomicWord64(op: {
      readonly operation: ArrayAtomicOperation;
      readonly array: number;
      readonly index: number;
      readonly scratch: number;
    }): void {
      const rcx = gpr(1);
      exactInteger(emit, frame(home(op.index)), r9, trapLabel);
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "cmp", dst: r9, src: mem(11, nativeArrayLengthOffset) });
      branch(emit, "ae", trapLabel);
      if (op.operation !== "load") {
        emit({ op: "mov", dst: r10, src: frame(home(op.scratch)) });
        emit({ op: "mov", dst: r10, src: mem(10, nativeArrayDataOffset) });
        emit({ op: "mov", dst: rax, src: mem(10, 0) });
        if (op.operation === "compare-exchange")
          emit({ op: "mov", dst: r10, src: mem(10, 8) });
      }
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      const element: Memory<64> = {
        kind: "mem",
        width: 64,
        address: { kind: "base", base: 11, index: 9, scale: 8, disp: 0 },
      };
      switch (op.operation) {
        case "load":
          emit({ op: "mov", dst: rax, src: element });
          break;
        case "store":
        case "exchange":
          emit({ op: "xchg", dst: element, src: rax });
          break;
        case "add":
        case "sub":
          if (op.operation === "sub") emit({ op: "neg", dst: rax });
          emit({ op: "lock-xadd", dst: element, src: rax });
          break;
        case "compare-exchange":
          emit({ op: "lock-cmpxchg", dst: element, src: r10 });
          break;
        default: {
          const retry =
            fnLabel + ":atomic64:" + String(instructionCount) + ":retry";
          emit({ op: "mov", dst: r10, src: rax });
          emit({ op: "mov", dst: rax, src: element });
          emit({ op: "label", name: retry });
          emit({ op: "mov", dst: rcx, src: rax });
          if (op.operation === "and") emit({ op: "and", dst: rcx, src: r10 });
          else if (op.operation === "or")
            emit({ op: "or", dst: rcx, src: r10 });
          else emit({ op: "xor", dst: rcx, src: r10 });
          emit({ op: "lock-cmpxchg", dst: element, src: rcx });
          branch(emit, "ne", retry);
        }
      }
      if (op.operation !== "store") {
        emit({ op: "mov", dst: scratch, src: frame(home(op.scratch)) });
        emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
        emit({ op: "mov", dst: mem(11, 0), src: rax });
      }
    }
    function arrayElement(
      op:
        | {
            readonly kind: "array-valid" | "array-read" | "array-element";
            readonly array: number;
            readonly index: number;
            readonly id: number;
          }
        | {
            readonly kind: "array-write" | "array-store";
            readonly array: number;
            readonly index: number;
            readonly value: number;
          },
    ): void {
      const invalid = fnLabel + ":index:" + String(instructionCount);
      const done = invalid + ":done";
      const checked = op.kind !== "array-element" && op.kind !== "array-store";
      const idxReg = checked
        ? resolveExactIndexReg(op.index, r9, invalid)
        : resolveUncheckedIndexReg(op.index, r9);
      const arrReg = gprRegOf.get(op.array);
      const arrBase = arrReg ?? 11;
      if (arrReg === undefined)
        emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      if (checked) {
        emit({
          op: "cmp",
          dst: gpr(idxReg),
          src: mem(arrBase, nativeArrayLengthOffset),
        });
        branch(emit, "ae", invalid);
      }
      const type = typeOf(op.array),
        width = arrayWidth(type),
        element = typedArrayLayout(typedArrayElements(type)).element;
      const store = op.kind === "array-write" || op.kind === "array-store";
      let storeXmm: Xmm | undefined;
      if (op.kind === "array-write" || op.kind === "array-store") {
        const valOp = floatOperand(op.value);
        if (width === 8) {
          if (valOp.kind === "xmm") storeXmm = valOp;
          else emit({ op: "mov", dst: rax, src: valOp });
        } else if (element === "float" && width === 2) {
          numbers.toFloat16(valOp);
          if (arrReg === undefined)
            emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
        } else if (element === "float") {
          // Float32 conversion rounds to nearest, ties to even (MXCSR).
          emit({ op: "cvtsd2ss", dst: x0, src: valOp });
          float32Bits(emit, eax, x0);
        } else if (element === "clamped") clampedByte(op.value, invalid);
        else {
          // ToUint32 preserves R9, RSI, RDI, R12..R15 but clobbers R11.
          numbers.toWord(valOp);
          if (arrReg === undefined)
            emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
        }
      }
      const address: Address = {
        kind: "base",
        base: 11,
        index: idxReg,
        scale: width,
        disp: 0,
      };
      if (op.kind === "array-valid") emit({ op: "mov", dst: eax, src: imm(1) });
      else {
        emit({
          op: "mov",
          dst: scratch,
          src: mem(arrBase, nativeArrayDataOffset),
        });
        if (store) {
          if (width === 1)
            emit({
              op: "mov",
              dst: { kind: "mem", width: 8, address },
              src: byte(0),
            });
          else if (width === 2)
            emit({
              op: "mov",
              dst: { kind: "mem", width: 16, address },
              src: { kind: "gpr", width: 16, index: 0 },
            });
          else if (width === 4)
            emit({
              op: "mov",
              dst: { kind: "mem", width: 32, address },
              src: eax,
            });
          else if (storeXmm !== undefined)
            emit({
              op: "movsd",
              dst: { kind: "mem", width: 64, address },
              src: storeXmm,
            });
          else
            emit({
              op: "mov",
              dst: { kind: "mem", width: 64, address },
              src: rax,
            });
        } else if (width === 8) {
          if (op.kind === "array-element") {
            const dstX = targetXmmReg(op.id);
            const target = dstX !== undefined ? xmm(dstX) : x0;
            emit({
              op: "movsd",
              dst: target,
              src: { kind: "mem", width: 64, address },
            });
            defineXmm(op.id, "number", target);
            return;
          }
          emit({
            op: "movsd",
            dst: x0,
            src: { kind: "mem", width: 64, address },
          });
          floatBits(emit, rax, x0);
          // A stored NaN may have the same payload as optional-number absence.
          if (op.kind === "array-read") {
            emit({ op: "ucomisd", dst: x0, src: x0 });
            branch(emit, "np", done);
            emit({ op: "mov", dst: rax, src: bits(0, 0x7ff80000) });
          }
        } else if (element === "float" && width === 2) {
          // Widening gives a quiet NaN, never optional-number absence.
          emit({
            op: "movzx",
            dst: eax,
            src: { kind: "mem", width: 16, address },
          });
          numbers.fromFloat16();
        } else if (element === "float") {
          // Widening gives a quiet NaN, never optional-number absence.
          if (op.kind === "array-element") {
            const dstX = targetXmmReg(op.id);
            const target = dstX !== undefined ? xmm(dstX) : x0;
            emit({
              op: "cvtss2sd",
              dst: target,
              src: { kind: "mem", width: 32, address },
            });
            defineXmm(op.id, "number", target);
            return;
          }
          emit({
            op: "cvtss2sd",
            dst: x0,
            src: { kind: "mem", width: 32, address },
          });
          floatBits(emit, rax, x0);
        } else {
          // Sign extension fills RAX; zero extension clears its top half.
          if (element === "signed")
            emit({
              op: "movsx",
              dst: rax,
              src: {
                kind: "mem",
                width: width === 1 ? 8 : width === 2 ? 16 : 32,
                address,
              },
            });
          else if (width === 1)
            emit({
              op: "movzx",
              dst: eax,
              src: { kind: "mem", width: 8, address },
            });
          else if (width === 2)
            emit({
              op: "movzx",
              dst: eax,
              src: { kind: "mem", width: 16, address },
            });
          else
            emit({
              op: "mov",
              dst: eax,
              src: { kind: "mem", width: 32, address },
            });
          if (op.kind === "array-element") {
            defineIntFromRax(op.id);
            return;
          }
          numberBits();
        }
      }
      if (checked) {
        emit({ op: "jmp", target: label(done) });
        emit({ op: "label", name: invalid });
        if (op.kind === "array-read")
          emit({ op: "mov", dst: rax, src: absent });
        if (op.kind === "array-valid") emit({ op: "xor", dst: eax, src: eax });
        emit({ op: "label", name: done });
      }
      if (
        op.kind === "array-read" ||
        op.kind === "array-element" ||
        op.kind === "array-valid"
      )
        define(
          op.id,
          op.kind === "array-read"
            ? "optional-number"
            : op.kind === "array-element"
              ? "number"
              : "boolean",
        );
    }

    /** Stores the element pattern (converted once, replicated to 64
     * bits) over elements [from, to), 8 bytes per step, then 4/2/1-byte
     * tails; chunks stay in phase because each starts at a multiple of the
     * element size. */
    function arrayFill(op: {
      readonly array: number;
      readonly value: number;
      readonly from: number;
      readonly to: number;
    }): void {
      const site = fnLabel + ":fill:" + String(instructionCount);
      const type = typeOf(op.array),
        width = arrayWidth(type),
        element = typedArrayLayout(typedArrayElements(type)).element;
      if (width === 8)
        emit({ op: "mov", dst: rax, src: frame(home(op.value)) });
      else if (element === "float" && width === 2)
        numbers.toFloat16(frame(home(op.value)));
      else if (element === "float") {
        emit({ op: "cvtsd2ss", dst: x0, src: frame(home(op.value)) });
        float32Bits(emit, eax, x0);
      } else if (element === "clamped") clampedByte(op.value, site);
      else numbers.toWord(frame(home(op.value)));
      if (width !== 8) {
        if (width === 1) emit({ op: "movzx", dst: eax, src: byte(0) });
        else if (width === 2)
          emit({
            op: "movzx",
            dst: eax,
            src: { kind: "gpr", width: 16, index: 0 },
          });
        else emit({ op: "mov", dst: eax, src: eax });
        const repeat = width === 1 ? 0x01010101 : width === 2 ? 0x00010001 : 1;
        emit({ op: "mov", dst: r10, src: bits(repeat, repeat) });
        emit({ op: "imul", dst: rax, src: r10 });
      }
      const done = site + ":done";
      emit({ op: "cvttsd2si", dst: r9, src: frame(home(op.from)) });
      emit({ op: "cvttsd2si", dst: r10, src: frame(home(op.to)) });
      emit({ op: "sub", dst: r10, src: r9 });
      branch(emit, "le", done);
      emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
      emit({ op: "mov", dst: scratch, src: mem(11, nativeArrayDataOffset) });
      emit({
        op: "lea",
        dst: scratch,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 11, index: 9, scale: width, disp: 0 },
        },
      });
      if (width > 1)
        emit({
          op: "shl",
          dst: r10,
          count: width === 2 ? 1 : width === 4 ? 2 : 3,
        });
      const words = site + ":words",
        half = site + ":half",
        short = site + ":short",
        single = site + ":byte";
      emit({ op: "label", name: words });
      emit({ op: "cmp", dst: r10, src: imm(8) });
      branch(emit, "b", half);
      emit({ op: "mov", dst: mem(11, 0), src: rax });
      emit({ op: "add", dst: scratch, src: imm(8) });
      emit({ op: "sub", dst: r10, src: imm(8) });
      emit({ op: "jmp", target: label(words) });
      emit({ op: "label", name: half });
      emit({ op: "cmp", dst: r10, src: imm(4) });
      branch(emit, "b", short);
      emit({ op: "mov", dst: { ...mem(11, 0), width: 32 }, src: eax });
      emit({ op: "add", dst: scratch, src: imm(4) });
      emit({ op: "sub", dst: r10, src: imm(4) });
      emit({ op: "label", name: short });
      emit({ op: "cmp", dst: r10, src: imm(2) });
      branch(emit, "b", single);
      emit({
        op: "mov",
        dst: { ...mem(11, 0), width: 16 },
        src: { kind: "gpr", width: 16, index: 0 },
      });
      emit({ op: "add", dst: scratch, src: imm(2) });
      emit({ op: "sub", dst: r10, src: imm(2) });
      emit({ op: "label", name: single });
      emit({ op: "cmp", dst: r10, src: imm(1) });
      branch(emit, "b", done);
      emit({ op: "mov", dst: { ...mem(11, 0), width: 8 }, src: byte(0) });
      emit({ op: "label", name: done });
    }
    function arrayCopy(
      op: {
        readonly id: number;
        readonly array: number;
        readonly source: number;
        readonly offset: number;
      },
      symbol: string,
    ): void {
      const width = arrayWidth(typeOf(op.array));
      const invalid = fnLabel + ":copy:" + String(op.id);
      const done = invalid + ":done";
      exactInteger(emit, frame(home(op.offset)), r9, invalid);
      const destination = gpr(7),
        source = gpr(6);
      emit({ op: "mov", dst: destination, src: frame(home(op.array)) });
      emit({ op: "mov", dst: source, src: frame(home(op.source)) });
      emit({ op: "mov", dst: rax, src: mem(7, nativeArrayLengthOffset) });
      emit({ op: "sub", dst: rax, src: r9 });
      branch(emit, "b", invalid);
      emit({ op: "mov", dst: rdx, src: mem(6, nativeArrayLengthOffset) });
      emit({ op: "cmp", dst: rdx, src: rax });
      branch(emit, "a", invalid);
      emit({ op: "mov", dst: destination, src: mem(7, nativeArrayDataOffset) });
      emit({ op: "mov", dst: source, src: mem(6, nativeArrayDataOffset) });
      emit({
        op: "lea",
        dst: destination,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 7, index: 9, scale: width, disp: 0 },
        },
      });
      emit({
        op: "lea",
        dst: rdx,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", index: 2, scale: width, disp: 0 },
        },
      });
      bytesOperation(symbol);
      emit({ op: "mov", dst: eax, src: imm(1) });
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: invalid });
      emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "label", name: done });
      define(op.id, "boolean");
    }

    /** Allocate a flat string from its unit count in R9 and its kind in R8
     * (1 one-byte, 0 two-byte), and write its header and length. The spare
     * word of this result home holds the count (and the kind above bit 32)
     * across the allocation, then the count. */
    function allocateString(id: number, block: Block, index: number): void {
      const site = fnLabel + ":allocate-string:" + String(id);
      const denied = site + ":invalid";
      const maxUnits = Math.floor((0xfffffff0 - nativeStringDataOffset) / 2);
      emit({ op: "cmp", dst: r9, src: imm(maxUnits) });
      branch(emit, "a", denied);
      emit({ op: "mov", dst: scratch, src: r8 });
      emit({ op: "shl", dst: scratch, count: 32 });
      emit({ op: "or", dst: scratch, src: r9 });
      emit({ op: "mov", dst: frame(home(id) + 8), src: scratch });
      // Data bytes: units, doubled for two-byte; at least eight.
      emit({
        op: "lea",
        dst: r10,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 9, index: 9, scale: 1, disp: 0 },
        },
      });
      emit({ op: "test", dst: r8, src: r8 });
      emit({ op: "cmovcc", cc: "ne", dst: r10, src: r9 });
      emit({ op: "mov", dst: scratch, src: imm(nativeStringMinimumDataBytes) });
      emit({ op: "cmp", dst: r10, src: scratch });
      emit({ op: "cmovcc", cc: "b", dst: r10, src: scratch });
      emit({
        op: "lea",
        dst: r10,
        src: mem(10, nativeStringDataOffset + 7),
      });
      emit({ op: "and", dst: r10, src: imm(-8) });
      allocate(block, index, site, denied);
      emit({ op: "mov", dst: scratch, src: frame(home(id) + 8) });
      emit({ op: "mov", dst: r10, src: scratch });
      emit({ op: "shr", dst: r10, count: 32 });
      emit({ op: "shl", dst: r10, count: 48 });
      emit({ op: "or", dst: r10, src: imm(nativeStringTwoByteHeader) });
      emit({ op: "mov", dst: mem(0, 0), src: r10 });
      emit({ op: "mov", dst: word(11), src: word(11) });
      emit({ op: "mov", dst: frame(home(id) + 8), src: scratch });
      emit({ op: "mov", dst: mem(0, nativeStringLengthOffset), src: scratch });
    }

    /** Flags: e when the string at `base` is two-byte. */
    function testTwoByte(base: number): void {
      emit({
        op: "cmp",
        dst: mem(base, 0),
        src: imm(nativeStringTwoByteHeader),
      });
    }
    function stringCopy(symbol: string, width: 1 | 2 = 2): void {
      // RDI/RSI: string bases, possibly adjusted by a byte offset.
      // RDX: copy length in units of `width` bytes.
      emit({ op: "lea", dst: gpr(7), src: mem(7, nativeStringDataOffset) });
      emit({ op: "lea", dst: gpr(6), src: mem(6, nativeStringDataOffset) });
      if (width === 2) emit({ op: "shl", dst: rdx, count: 1 });
      bytesOperation(symbol);
    }
    /** RDI: a two-byte destination's data address; RSI: a one-byte
     * string's base; RDX: units. Widens each unit. Clobbers RAX. */
    function widenUnits(site: string): void {
      const loop = site + ":widen",
        done = site + ":widened";
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", done);
      emit({ op: "label", name: loop });
      emit({
        op: "movzx",
        dst: eax,
        src: { ...mem(6, nativeStringDataOffset), width: 8 },
      });
      emit({
        op: "mov",
        dst: { ...mem(7, 0), width: 16 },
        src: { kind: "gpr", width: 16, index: 0 },
      });
      emit({ op: "add", dst: gpr(6), src: imm(1) });
      emit({ op: "add", dst: gpr(7), src: imm(2) });
      emit({ op: "sub", dst: rdx, src: imm(1) });
      branch(emit, "ne", loop);
      emit({ op: "label", name: done });
    }
    /** RDI: a one-byte destination's data address; RSI: two-byte source
     * data, each unit at most 0xFF; RDX: units. Clobbers RAX. */
    function narrowUnits(site: string): void {
      const loop = site + ":narrow",
        done = site + ":narrowed";
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", done);
      emit({ op: "label", name: loop });
      emit({ op: "movzx", dst: eax, src: { ...mem(6, 0), width: 16 } });
      emit({ op: "mov", dst: { ...mem(7, 0), width: 8 }, src: byte(0) });
      emit({ op: "add", dst: gpr(6), src: imm(2) });
      emit({ op: "add", dst: gpr(7), src: imm(1) });
      emit({ op: "sub", dst: rdx, src: imm(1) });
      branch(emit, "ne", loop);
      emit({ op: "label", name: done });
    }

    /** The range [begin, limit) of the string or byte array `base`: r8 =
     * begin, r9 = limit - begin and r11 = the base, trapping unless both
     * are exact integers with begin <= limit <= the 32-bit length at
     * `lengthOffset` (an unsigned comparison also rejects negatives).
     * Clobbers R10, XMM0 and XMM1. */
    function latin1Range(
      base: number,
      begin: number,
      limit: number,
      lengthOffset: number,
    ): void {
      exactInteger(emit, frame(home(begin)), r8, trapLabel);
      exactInteger(emit, frame(home(limit)), r9, trapLabel);
      emit({ op: "mov", dst: scratch, src: frame(home(base)) });
      emit({
        op: "mov",
        dst: word(10),
        src: { ...mem(11, lengthOffset), width: 32 },
      });
      emit({ op: "cmp", dst: r9, src: r10 });
      branch(emit, "a", trapLabel);
      emit({ op: "cmp", dst: r8, src: r9 });
      branch(emit, "a", trapLabel);
      emit({ op: "sub", dst: r9, src: r8 });
    }
    /** RSI: units of `width` bytes; RDX: their count. RAX = the number
     * before the first unit at 0x80 or above (RDX when there is none). A
     * word at a time against the high-bit mask, then unit by unit from
     * the first flagged word. Clobbers RSI, RDX, R9 and R10. */
    function asciiPrefix(site: string, width: 1 | 2): void {
      const words = site + ":words",
        units = site + ":units",
        done = site + ":done",
        perWord = 8 / width;
      emit({
        op: "mov",
        dst: r10,
        src:
          width === 1
            ? bits(0x80808080, 0x80808080)
            : bits(0xff80ff80, 0xff80ff80),
      });
      emit({ op: "xor", dst: word(9), src: word(9) });
      emit({ op: "label", name: words });
      emit({ op: "cmp", dst: rdx, src: imm(perWord) });
      branch(emit, "b", units);
      emit({ op: "test", dst: r10, src: mem(6, 0) });
      branch(emit, "ne", units);
      emit({ op: "add", dst: gpr(6), src: imm(8) });
      emit({ op: "add", dst: r9, src: imm(perWord) });
      emit({ op: "sub", dst: rdx, src: imm(perWord) });
      emit({ op: "jmp", target: label(words) });
      emit({ op: "label", name: units });
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", done);
      emit({
        op: "movzx",
        dst: eax,
        src: { ...mem(6, 0), width: width === 1 ? 8 : 16 },
      });
      emit({ op: "cmp", dst: eax, src: imm(0x80) });
      branch(emit, "ae", done);
      emit({ op: "add", dst: gpr(6), src: imm(width) });
      emit({ op: "add", dst: r9, src: imm(1) });
      emit({ op: "sub", dst: rdx, src: imm(1) });
      emit({ op: "jmp", target: label(units) });
      emit({ op: "label", name: done });
      emit({ op: "mov", dst: rax, src: r9 });
    }

    // UTF-8 primitives (foundation's text/utf8.ts), unit by unit. RSI is
    // the source and RDI the destination; RAX and R10 are temporaries.
    /** The address of unit R8 of the string at R11 (`width`-byte units). */
    function unitAddress(width: 1 | 2): Memory<64> {
      return {
        kind: "mem",
        width: 64,
        address: {
          kind: "base",
          base: 11,
          index: 8,
          scale: width,
          disp: nativeStringDataOffset,
        },
      };
    }
    function jump(target: string): void {
      emit({ op: "jmp", target: label(target) });
    }
    function add(dst: Gpr<64>, value: number): void {
      emit({ op: "add", dst, src: imm(value) });
    }
    function subtract(dst: Gpr<64>, value: number): void {
      emit({ op: "sub", dst, src: imm(value) });
    }
    /** Branches to `target` unless `count` >= `minimum`. */
    function below(count: Gpr<64>, minimum: number, target: string): void {
      emit({ op: "cmp", dst: count, src: imm(minimum) });
      branch(emit, "b", target);
    }
    /** [RDI + at] = `prefix` | (R10 >> `shift`) & `mask`. Clobbers RAX. */
    function utf8Byte(
      at: number,
      prefix: number,
      shift: number,
      mask: number,
    ): void {
      emit({ op: "mov", dst: rax, src: r10 });
      if (shift > 0) emit({ op: "shr", dst: rax, count: shift });
      emit({ op: "and", dst: rax, src: imm(mask) });
      emit({ op: "or", dst: rax, src: imm(prefix) });
      emit({ op: "mov", dst: { ...mem(7, at), width: 8 }, src: byte(0) });
    }
    /** RSI: units of `width` bytes; RDX: their count. RAX = their UTF-8
     * byte length. Clobbers RSI, RDX, R9 and R10. */
    function utf8Length(site: string, width: 1 | 2): void {
      const loop = site + ":loop",
        one = site + ":one",
        two = site + ":two",
        three = site + ":three",
        done = site + ":done";
      emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "label", name: loop });
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", done);
      emit({
        op: "movzx",
        dst: r10d,
        src: { ...mem(6, 0), width: width === 1 ? 8 : 16 },
      });
      emit({ op: "cmp", dst: r10, src: imm(0x80) });
      branch(emit, "b", one);
      if (width === 1) jump(two);
      else {
        emit({ op: "cmp", dst: r10, src: imm(0x800) });
        branch(emit, "b", two);
        // R10 - 0xD800 below 0x400: a high surrogate, a pair when a low
        // one follows inside the range.
        subtract(r10, 0xd800);
        emit({ op: "cmp", dst: r10, src: imm(0x400) });
        branch(emit, "ae", three);
        below(rdx, 2, three);
        emit({ op: "movzx", dst: r10d, src: { ...mem(6, 2), width: 16 } });
        subtract(r10, 0xdc00);
        emit({ op: "cmp", dst: r10, src: imm(0x400) });
        branch(emit, "ae", three);
        add(rax, 4);
        add(gpr(6), 4);
        subtract(rdx, 2);
        jump(loop);
        emit({ op: "label", name: three });
        add(rax, 1);
      }
      emit({ op: "label", name: two });
      add(rax, 1);
      emit({ op: "label", name: one });
      add(rax, 1);
      add(gpr(6), width);
      subtract(rdx, 1);
      jump(loop);
      emit({ op: "label", name: done });
    }
    /** RSI: units of `width` bytes; RDX: their count; RDI: the
     * destination; R9: its capacity in bytes; R8: the first unit's index.
     * Encodes scalar by scalar while the next one fits; R8 = the index
     * after the last unit encoded. Clobbers RAX, RSI, RDI, RDX, R9 and
     * R10. */
    function utf8Write(site: string, width: 1 | 2): void {
      const loop = site + ":loop",
        multi = site + ":multi",
        wide = site + ":wide",
        lone = site + ":lone",
        bmp = site + ":bmp",
        done = site + ":done";
      function next(source: number, units: number, bytes: number): void {
        add(gpr(6), source);
        add(r8, units);
        subtract(rdx, units);
        add(gpr(7), bytes);
        subtract(r9, bytes);
        jump(loop);
      }
      emit({ op: "label", name: loop });
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", done);
      emit({
        op: "movzx",
        dst: r10d,
        src: { ...mem(6, 0), width: width === 1 ? 8 : 16 },
      });
      emit({ op: "cmp", dst: r10, src: imm(0x80) });
      branch(emit, "ae", multi);
      below(r9, 1, done);
      emit({ op: "mov", dst: rax, src: r10 });
      emit({ op: "mov", dst: { ...mem(7, 0), width: 8 }, src: byte(0) });
      next(width, 1, 1);
      emit({ op: "label", name: multi });
      if (width === 2) {
        emit({ op: "cmp", dst: r10, src: imm(0x800) });
        branch(emit, "ae", wide);
      }
      below(r9, 2, done);
      utf8Byte(0, 0xc0, 6, 0x1f);
      utf8Byte(1, 0x80, 0, 0x3f);
      next(width, 1, 2);
      if (width === 2) {
        emit({ op: "label", name: wide });
        // RAX = unit - 0xD800: not a surrogate at 0x800 or more, a lone
        // low one at 0x400 or more.
        emit({ op: "mov", dst: rax, src: r10 });
        subtract(rax, 0xd800);
        emit({ op: "cmp", dst: rax, src: imm(0x800) });
        branch(emit, "ae", bmp);
        emit({ op: "cmp", dst: rax, src: imm(0x400) });
        branch(emit, "ae", lone);
        below(rdx, 2, lone);
        emit({ op: "movzx", dst: r10d, src: { ...mem(6, 2), width: 16 } });
        subtract(r10, 0xdc00);
        emit({ op: "cmp", dst: r10, src: imm(0x400) });
        branch(emit, "ae", lone);
        below(r9, 4, done);
        // R10 = 0x10000 + ((high - 0xD800) << 10) + (low - 0xDC00).
        emit({ op: "shl", dst: rax, count: 10 });
        emit({ op: "add", dst: r10, src: rax });
        add(r10, 0x10000);
        utf8Byte(0, 0xf0, 18, 0x07);
        utf8Byte(1, 0x80, 12, 0x3f);
        utf8Byte(2, 0x80, 6, 0x3f);
        utf8Byte(3, 0x80, 0, 0x3f);
        next(4, 2, 4);
        emit({ op: "label", name: lone });
        emit({ op: "mov", dst: r10, src: imm(0xfffd) });
        emit({ op: "label", name: bmp });
        below(r9, 3, done);
        utf8Byte(0, 0xe0, 12, 0x0f);
        utf8Byte(1, 0x80, 6, 0x3f);
        utf8Byte(2, 0x80, 0, 0x3f);
        next(2, 1, 3);
      }
      emit({ op: "label", name: done });
    }
    /** RSI: bytes; RDX: their count. R9 = the UTF-16 units of the longest
     * prefix of complete valid UTF-8 sequences, R10 = its bytes, RDX = the
     * bytes after it and R8 = 1 when every scalar is at most 0xFF, else 0.
     * Clobbers RAX, RSI and RDI. */
    function utf8Measure(site: string): void {
      const loop = site + ":loop",
        two = site + ":two",
        three = site + ":three",
        four = site + ":four",
        end = site + ":end";
      emit({ op: "mov", dst: gpr(7), src: gpr(6) });
      emit({ op: "xor", dst: word(9), src: word(9) });
      emit({ op: "mov", dst: r8, src: imm(1) });
      /** Branches to `end` unless the byte at [RSI + at] is in [lower,
       * upper]. Clobbers R10. */
      function continuation(at: number, lower: number, upper: number): void {
        emit({ op: "movzx", dst: r10d, src: { ...mem(6, at), width: 8 } });
        subtract(r10, lower);
        emit({ op: "cmp", dst: r10, src: imm(upper - lower) });
        branch(emit, "a", end);
      }
      /** Branches to `checked` once the first continuation of the lead
       * in RAX is in [lower, upper] when the lead is `lead`; falls through
       * for other leads. */
      function special(
        name: string,
        lead: number,
        lower: number,
        upper: number,
      ): void {
        const other = site + ":" + name + ":" + String(lead);
        emit({ op: "cmp", dst: rax, src: imm(lead) });
        branch(emit, "ne", other);
        continuation(1, lower, upper);
        jump(site + ":" + name + ":checked");
        emit({ op: "label", name: other });
      }
      /** Any other lead's first continuation: 0x80-0xBF. */
      function ordinary(name: string): void {
        continuation(1, 0x80, 0xbf);
        emit({ op: "label", name: site + ":" + name + ":checked" });
      }
      /** Branches to `target` when the lead in RAX is in [low, high]. */
      function leads(low: number, high: number, target: string): void {
        emit({ op: "mov", dst: r10, src: rax });
        subtract(r10, low);
        emit({ op: "cmp", dst: r10, src: imm(high - low) });
        branch(emit, "be", target);
      }
      function next(bytes: number, units: number): void {
        add(gpr(6), bytes);
        add(r9, units);
        subtract(rdx, bytes);
        jump(loop);
      }
      emit({ op: "label", name: loop });
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", end);
      emit({ op: "movzx", dst: eax, src: { ...mem(6, 0), width: 8 } });
      emit({ op: "cmp", dst: rax, src: imm(0x80) });
      branch(emit, "ae", site + ":lead");
      next(1, 1);
      emit({ op: "label", name: site + ":lead" });
      leads(0xc2, 0xdf, two);
      leads(0xe0, 0xef, three);
      leads(0xf0, 0xf4, four);
      jump(end);
      emit({ op: "label", name: two });
      below(rdx, 2, end);
      continuation(1, 0x80, 0xbf);
      emit({ op: "cmp", dst: rax, src: imm(0xc3) });
      branch(emit, "be", site + ":narrow");
      emit({ op: "xor", dst: word(8), src: word(8) });
      emit({ op: "label", name: site + ":narrow" });
      next(2, 1);
      emit({ op: "label", name: three });
      below(rdx, 3, end);
      special("three", 0xe0, 0xa0, 0xbf);
      special("three", 0xed, 0x80, 0x9f);
      ordinary("three");
      continuation(2, 0x80, 0xbf);
      emit({ op: "xor", dst: word(8), src: word(8) });
      next(3, 1);
      emit({ op: "label", name: four });
      below(rdx, 4, end);
      special("four", 0xf0, 0x90, 0xbf);
      special("four", 0xf4, 0x80, 0x8f);
      ordinary("four");
      continuation(2, 0x80, 0xbf);
      continuation(3, 0x80, 0xbf);
      emit({ op: "xor", dst: word(8), src: word(8) });
      next(4, 2);
      emit({ op: "label", name: end });
      emit({ op: "mov", dst: r10, src: gpr(6) });
      emit({ op: "sub", dst: r10, src: gpr(7) });
    }
    /** RSI: bytes (a measured valid prefix); RDX: their count; RDI: a
     * fresh string's data; R9: its length in `width`-byte units. Decodes
     * into it; writes stay within R9 units and reads within RDX bytes
     * whatever the bytes hold (a shared buffer may change after
     * measuring), and units left unwritten are zero. Clobbers RAX, RSI,
     * RDI, RDX, R9 and R10. */
    function utf8Decode(site: string, width: 1 | 2): void {
      const loop = site + ":loop",
        pad = site + ":pad",
        done = site + ":done";
      function store(at: number): void {
        if (width === 1)
          emit({ op: "mov", dst: { ...mem(7, at), width: 8 }, src: byte(0) });
        else
          emit({
            op: "mov",
            dst: { ...mem(7, at), width: 16 },
            src: { kind: "gpr", width: 16, index: 0 },
          });
      }
      function next(bytes: number, units: number): void {
        add(gpr(6), bytes);
        subtract(rdx, bytes);
        add(gpr(7), units * width);
        subtract(r9, units);
        jump(loop);
      }
      /** RAX = (RAX << 6) | (the byte at [RSI + at] & 63). */
      function payload(at: number): void {
        emit({ op: "movzx", dst: r10d, src: { ...mem(6, at), width: 8 } });
        emit({ op: "and", dst: r10, src: imm(0x3f) });
        emit({ op: "shl", dst: rax, count: 6 });
        emit({ op: "or", dst: rax, src: r10 });
      }
      emit({ op: "label", name: loop });
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", pad);
      emit({ op: "test", dst: r9, src: r9 });
      branch(emit, "e", done);
      emit({ op: "movzx", dst: eax, src: { ...mem(6, 0), width: 8 } });
      emit({ op: "cmp", dst: rax, src: imm(0x80) });
      branch(emit, "ae", site + ":two");
      store(0);
      next(1, 1);
      emit({ op: "label", name: site + ":two" });
      if (width === 2) {
        emit({ op: "cmp", dst: rax, src: imm(0xe0) });
        branch(emit, "ae", site + ":three");
      }
      below(rdx, 2, pad);
      emit({ op: "and", dst: rax, src: imm(0x1f) });
      payload(1);
      store(0);
      next(2, 1);
      if (width === 2) {
        emit({ op: "label", name: site + ":three" });
        emit({ op: "cmp", dst: rax, src: imm(0xf0) });
        branch(emit, "ae", site + ":four");
        below(rdx, 3, pad);
        emit({ op: "and", dst: rax, src: imm(0x0f) });
        payload(1);
        payload(2);
        store(0);
        next(3, 1);
        emit({ op: "label", name: site + ":four" });
        below(rdx, 4, pad);
        below(r9, 2, pad);
        emit({ op: "and", dst: rax, src: imm(0x07) });
        payload(1);
        payload(2);
        payload(3);
        // A surrogate pair: 0xD800 + (p >> 10), 0xDC00 + (p & 0x3FF) for
        // p = point - 0x10000.
        subtract(rax, 0x10000);
        emit({ op: "mov", dst: r10, src: rax });
        emit({ op: "shr", dst: rax, count: 10 });
        emit({ op: "and", dst: rax, src: imm(0x3ff) });
        add(rax, 0xd800);
        store(0);
        emit({ op: "mov", dst: rax, src: r10 });
        emit({ op: "and", dst: rax, src: imm(0x3ff) });
        add(rax, 0xdc00);
        store(2);
        next(4, 2);
      }
      emit({ op: "label", name: pad });
      emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "label", name: pad + ":unit" });
      emit({ op: "test", dst: r9, src: r9 });
      branch(emit, "e", done);
      store(0);
      add(gpr(7), width);
      subtract(r9, 1);
      jump(pad + ":unit");
      emit({ op: "label", name: done });
    }

    function sliceIndex(value: number, dst: Gpr<64>, site: string): void {
      // RDX holds the string length. Clamp in binary64 before truncating,
      // then make strictly negative truncated bounds relative to length.
      const done = site + ":done";
      const x1 = xmm(1),
        x2 = xmm(2);
      emit({ op: "xor", dst, src: dst });
      emit({ op: "movsd", dst: x0, src: frame(home(value)) });
      emit({ op: "ucomisd", dst: x0, src: x0 });
      branch(emit, "p", done);
      emit({ op: "cvtsi2sd", dst: x1, src: rdx });
      emit({ op: "xorpd", dst: x2, src: x2 });
      emit({ op: "subsd", dst: x2, src: x1 });
      emit({ op: "minsd", dst: x0, src: x1 });
      emit({ op: "maxsd", dst: x0, src: x2 });
      emit({ op: "cvttsd2si", dst, src: x0 });
      emit({ op: "test", dst, src: dst });
      branch(emit, "ns", done);
      emit({ op: "add", dst, src: rdx });
      emit({ op: "label", name: done });
    }

    // RDI/RSI hold the two string bases (RDI may already be advanced by a
    // byte offset), RDX the equal-length comparison extent in bytes.
    function compareBytes(symbol: string, equal: boolean): void {
      emit({ op: "lea", dst: gpr(7), src: mem(7, nativeStringDataOffset) });
      emit({ op: "lea", dst: gpr(6), src: mem(6, nativeStringDataOffset) });
      bytesOperation(symbol);
      emit({ op: "test", dst: eax, src: eax });
      setBoolean(emit, equal ? "e" : "ne", 0);
    }

    function literalChunk(
      text: string,
      oneByte: boolean,
      byteOffset: number,
      width: 1 | 2 | 4,
    ): number {
      let value = 0;
      let scale = 1;
      for (let k = 0; k < width; k++) {
        const b = byteOffset + k;
        const unit = oneByte ? b : b >>> 1;
        const code = text.charCodeAt(unit);
        const byteVal = oneByte
          ? code & 0xff
          : (b & 1) === 0
            ? code & 0xff
            : (code >>> 8) & 0xff;
        value += byteVal * scale;
        scale *= 256;
      }
      return value;
    }

    /** Inline equality against a compile-time string literal of at most 32
     * code units (works for both `string` and `optional-string`, and fuses
     * directly with conditional branches). Preserves rdi/rsi and XMMs. */
    function emitStringLiteralEqual(
      otherId: number,
      text: string,
      equal: boolean,
      site: string,
      branchTargets?: {
        readonly consequent: number;
        readonly alternate: number;
        readonly nextBlockId: number | undefined;
      },
    ): void {
      const existingReg = gprRegOf.get(otherId);
      const baseReg = existingReg ?? 10;
      if (existingReg === undefined) {
        emit({ op: "mov", dst: gpr(10), src: frame(home(otherId)) });
      }
      const otherOptional = typeOf(otherId) !== "string";
      const oneByte = isOneByteText(text);
      const bytes = oneByte ? text.length : text.length * 2;
      const done = site + ":done";
      const matchTarget =
        branchTargets === undefined
          ? 0
          : equal
            ? branchTargets.consequent
            : branchTargets.alternate;
      const missTarget =
        branchTargets === undefined
          ? 0
          : equal
            ? branchTargets.alternate
            : branchTargets.consequent;
      const missLabel =
        branchTargets === undefined ? done : blockLabel(fn.id, missTarget);
      const hasMultipleChecks = otherOptional || bytes > 0;
      const usesPool = bytes > 16;
      if (branchTargets === undefined && hasMultipleChecks && !usesPool) {
        if (equal) emit({ op: "xor", dst: eax, src: eax });
        else emit({ op: "mov", dst: eax, src: imm(1) });
      }
      const diffLabel =
        branchTargets === undefined && usesPool ? site + ":diff" : missLabel;
      function emitMissJump(cc: Condition): void {
        emit({ op: "jcc", cc, target: label(diffLabel) });
      }
      function finishOnEqualFlags(): void {
        if (branchTargets !== undefined) {
          emitBranchOnCc(
            "e",
            matchTarget,
            missTarget,
            branchTargets.nextBlockId,
          );
          return;
        }
        setBoolean(emit, equal ? "e" : "ne", 0);
        if (usesPool) {
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: diffLabel });
          if (equal) emit({ op: "xor", dst: eax, src: eax });
          else emit({ op: "mov", dst: eax, src: imm(1) });
          emit({ op: "label", name: done });
        } else if (hasMultipleChecks) {
          emit({ op: "label", name: done });
        }
      }
      if (otherOptional) {
        emit({ op: "test", dst: gpr(baseReg), src: gpr(baseReg) });
        emitMissJump("e");
      }
      emit({ op: "cmp", dst: length32(baseReg), src: imm(text.length) });
      if (bytes === 0) {
        finishOnEqualFlags();
        return;
      }
      emitMissJump("ne");
      emit({
        op: "cmp",
        dst: { ...mem(baseReg, 6), width: 8 },
        src: { kind: "imm8", value: oneByte ? 1 : 0 },
      });
      emitMissJump("ne");
      function emitChunkCmp(
        byteOff: number,
        width: 1 | 2 | 4,
        isLast: boolean,
      ): void {
        const chunkVal = literalChunk(text, oneByte, byteOff, width);
        const addr = mem(baseReg, nativeStringDataOffset + byteOff);
        if (width === 1) {
          emit({
            op: "cmp",
            dst: { ...addr, width: 8 },
            src: { kind: "imm8", value: chunkVal },
          });
        } else if (width === 2) {
          emit({
            op: "cmp",
            dst: { ...addr, width: 16 },
            src: { kind: "imm16", value: chunkVal },
          });
        } else {
          emit({
            op: "cmp",
            dst: { ...addr, width: 32 },
            src: imm(chunkVal),
          });
        }
        if (isLast) finishOnEqualFlags();
        else emitMissJump("ne");
      }
      if (bytes === 1) {
        emitChunkCmp(0, 1, true);
      } else if (bytes === 2) {
        emitChunkCmp(0, 2, true);
      } else if (bytes === 3) {
        emitChunkCmp(0, 2, false);
        emitChunkCmp(2, 1, true);
      } else if (bytes <= 16) {
        const offsets: number[] = [];
        for (let at = 0; at + 4 <= bytes; at += 4) offsets.push(at);
        if ((bytes & 3) !== 0) offsets.push(bytes - 4);
        for (let i = 0; i < offsets.length; i++) {
          const off = offsets[i];
          if (off === undefined) continue;
          emitChunkCmp(off, 4, i === offsets.length - 1);
        }
      } else {
        emit({ op: "lea", dst: r9, src: literal(text) });
        const offsets: number[] = [];
        for (let at = 0; at + 8 <= bytes; at += 8) offsets.push(at);
        if ((bytes & 7) !== 0) offsets.push(bytes - 8);
        for (let i = 0; i < offsets.length; i++) {
          const off = offsets[i];
          if (off === undefined) continue;
          emit({
            op: "mov",
            dst: rax,
            src: mem(baseReg, nativeStringDataOffset + off),
          });
          emit({
            op: "cmp",
            dst: rax,
            src: mem(9, nativeStringDataOffset + off),
          });
          if (i === offsets.length - 1) finishOnEqualFlags();
          else emitMissJump("ne");
        }
      }
    }

    /** Fast-path general string equality: pointer identity, optional null
     * checks, 32-bit length check, then shared word-at-a-time leaf helper
     * (never clobbers rdi/rsi or XMM registers). */
    function stringEqualRegs(
      leftPresent: boolean,
      rightPresent: boolean,
      equal: boolean,
      site: string,
      branchTargets?: {
        readonly consequent: number;
        readonly alternate: number;
        readonly nextBlockId: number | undefined;
      },
    ): void {
      if (branchTargets !== undefined) {
        const matchTarget = equal
          ? branchTargets.consequent
          : branchTargets.alternate;
        const missTarget = equal
          ? branchTargets.alternate
          : branchTargets.consequent;
        const matchLabel = blockLabel(fn.id, matchTarget);
        const missLabel = blockLabel(fn.id, missTarget);
        emit({ op: "cmp", dst: r9, src: r10 });
        emit({ op: "jcc", cc: "e", target: label(matchLabel) });
        if (!leftPresent) {
          emit({ op: "test", dst: r9, src: r9 });
          emit({ op: "jcc", cc: "e", target: label(missLabel) });
        }
        if (!rightPresent) {
          emit({ op: "test", dst: r10, src: r10 });
          emit({ op: "jcc", cc: "e", target: label(missLabel) });
        }
        emit({ op: "mov", dst: eax, src: length32(9) });
        emit({ op: "cmp", dst: eax, src: length32(10) });
        emit({ op: "jcc", cc: "ne", target: label(missLabel) });
        emit({ op: "call", target: label(stringEqualLabel) });
        emit({ op: "test", dst: eax, src: eax });
        emitBranchOnCc(
          "ne",
          matchTarget,
          missTarget,
          branchTargets.nextBlockId,
        );
        return;
      }
      const same = site + ":same";
      const different = site + ":different";
      const done = site + ":done";
      emit({ op: "cmp", dst: r9, src: r10 });
      branch(emit, "e", same);
      if (!leftPresent) {
        emit({ op: "test", dst: r9, src: r9 });
        branch(emit, "e", different);
      }
      if (!rightPresent) {
        emit({ op: "test", dst: r10, src: r10 });
        branch(emit, "e", different);
      }
      emit({ op: "mov", dst: eax, src: length32(9) });
      emit({ op: "cmp", dst: eax, src: length32(10) });
      branch(emit, "ne", different);
      emit({ op: "call", target: label(stringEqualLabel) });
      if (!equal) emit({ op: "xor", dst: eax, src: imm(1) });
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: same });
      if (equal) emit({ op: "mov", dst: eax, src: imm(1) });
      else emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: different });
      if (equal) emit({ op: "xor", dst: eax, src: eax });
      else emit({ op: "mov", dst: eax, src: imm(1) });
      emit({ op: "label", name: done });
    }

    function stringEqualValues(
      leftId: number,
      rightId: number,
      equal: boolean,
      site: string,
      branchTargets?: {
        readonly consequent: number;
        readonly alternate: number;
        readonly nextBlockId: number | undefined;
      },
    ): void {
      const leftLiteral = stringLiterals.get(leftId);
      const rightLiteral = stringLiterals.get(rightId);
      if (leftLiteral !== undefined && rightLiteral !== undefined) {
        const res = equal
          ? leftLiteral === rightLiteral
          : leftLiteral !== rightLiteral;
        if (branchTargets !== undefined) {
          const target = res
            ? branchTargets.consequent
            : branchTargets.alternate;
          if (target !== branchTargets.nextBlockId)
            emit({ op: "jmp", target: label(blockLabel(fn.id, target)) });
        } else if (res) {
          emit({ op: "mov", dst: eax, src: imm(1) });
        } else {
          emit({ op: "xor", dst: eax, src: eax });
        }
        return;
      }
      if (rightLiteral !== undefined) {
        emitStringLiteralEqual(
          leftId,
          rightLiteral,
          equal,
          site,
          branchTargets,
        );
        return;
      }
      if (leftLiteral !== undefined) {
        emitStringLiteralEqual(
          rightId,
          leftLiteral,
          equal,
          site,
          branchTargets,
        );
        return;
      }
      loadGpr(r9, leftId);
      loadGpr(r10, rightId);
      stringEqualRegs(
        typeOf(leftId) === "string",
        typeOf(rightId) === "string",
        equal,
        site,
        branchTargets,
      );
    }

    function stringEqualMem(
      left: Memory<64>,
      right: Memory<64>,
      equal: boolean,
      site: string,
    ): void {
      emit({ op: "mov", dst: r9, src: left });
      emit({ op: "mov", dst: r10, src: right });
      stringEqualRegs(true, true, equal, site);
    }

    /** startsWith at a clamped position. A two-byte search never occurs in
     * a one-byte source (canonical kinds); a one-byte search in a two-byte
     * source compares each unit widened. */
    function stringPrefix(
      op: {
        readonly id: number;
        readonly string: number;
        readonly search: number;
        readonly position: number;
      },
      symbol: string,
    ): void {
      const site = fnLabel + ":prefix:" + String(op.id);
      const clamped = site + ":clamped";
      const absent = site + ":absent";
      const done = site + ":done";
      const searchOneByte = site + ":search-one-byte";
      const widened = site + ":widened";
      const widenedLoop = site + ":widened-loop";
      const present = site + ":present";
      const a = gpr(7),
        b = gpr(6),
        x1 = xmm(1);
      emit({ op: "mov", dst: a, src: frame(home(op.string)) });
      emit({ op: "mov", dst: b, src: frame(home(op.search)) });
      emit({ op: "mov", dst: r10d, src: length32(7) });
      emit({ op: "movsd", dst: x0, src: frame(home(op.position)) });
      emit({ op: "xor", dst: word(9), src: word(9) });
      emit({ op: "xorpd", dst: x1, src: x1 });
      emit({ op: "ucomisd", dst: x0, src: x1 });
      // NaN and negative inputs clamp to zero. Positive overflow clamps to
      // the length before the integer conversion.
      branch(emit, "be", clamped);
      emit({ op: "mov", dst: r9, src: r10 });
      emit({ op: "cvtsi2sd", dst: x1, src: r10 });
      emit({ op: "ucomisd", dst: x0, src: x1 });
      branch(emit, "ae", clamped);
      emit({ op: "cvttsd2si", dst: r9, src: x0 });
      emit({ op: "label", name: clamped });
      emit({ op: "sub", dst: r10, src: r9 });
      emit({ op: "mov", dst: edx, src: length32(6) });
      emit({ op: "cmp", dst: rdx, src: r10 });
      branch(emit, "a", absent);
      testTwoByte(6);
      branch(emit, "ne", searchOneByte);
      // A two-byte search: only a two-byte source can hold it.
      testTwoByte(7);
      branch(emit, "ne", absent);
      emit({
        op: "lea",
        dst: a,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 7, index: 9, scale: 2, disp: 0 },
        },
      });
      emit({ op: "shl", dst: rdx, count: 1 });
      compareBytes(symbol, true);
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: searchOneByte });
      testTwoByte(7);
      branch(emit, "e", widened);
      emit({
        op: "lea",
        dst: a,
        src: {
          kind: "mem",
          width: 64,
          address: { kind: "base", base: 7, index: 9, scale: 1, disp: 0 },
        },
      });
      compareBytes(symbol, true);
      emit({ op: "jmp", target: label(done) });
      // Two-byte source units against one-byte search units.
      emit({ op: "label", name: widened });
      emit({
        op: "lea",
        dst: a,
        src: {
          kind: "mem",
          width: 64,
          address: {
            kind: "base",
            base: 7,
            index: 9,
            scale: 2,
            disp: nativeStringDataOffset,
          },
        },
      });
      emit({ op: "lea", dst: b, src: mem(6, nativeStringDataOffset) });
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", present);
      emit({ op: "label", name: widenedLoop });
      emit({ op: "movzx", dst: eax, src: { ...mem(7, 0), width: 16 } });
      emit({
        op: "movzx",
        dst: word(10),
        src: { ...mem(6, 0), width: 8 },
      });
      emit({ op: "cmp", dst: eax, src: word(10) });
      branch(emit, "ne", absent);
      emit({ op: "add", dst: a, src: imm(2) });
      emit({ op: "add", dst: b, src: imm(1) });
      emit({ op: "sub", dst: rdx, src: imm(1) });
      branch(emit, "ne", widenedLoop);
      emit({ op: "label", name: present });
      emit({ op: "mov", dst: eax, src: imm(1) });
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: absent });
      emit({ op: "xor", dst: eax, src: eax });
      emit({ op: "label", name: done });
      define(op.id, "boolean");
    }

    /** indexOf/lastIndexOf from a clamped integer position: each
     * candidate start compares every unit (a two-byte search never occurs
     * in a one-byte source). RDI/RSI string bases, R9 the start, R10 the
     * last start, RDX the search length, R8 the unit index. */
    function stringIndexOf(op: {
      readonly id: number;
      readonly string: number;
      readonly search: number;
      readonly position: number;
      readonly reverse: boolean;
    }): void {
      const site = fnLabel + ":index-of:" + String(op.id);
      const found = site + ":found",
        missing = site + ":missing",
        done = site + ":done",
        searchOneByte = site + ":search-one-byte",
        widened = site + ":widened",
        bounded = site + ":bounded";
      emit({ op: "mov", dst: gpr(7), src: frame(home(op.string)) });
      emit({ op: "mov", dst: gpr(6), src: frame(home(op.search)) });
      emit({ op: "movsd", dst: x0, src: frame(home(op.position)) });
      emit({ op: "cvttsd2si", dst: r9, src: x0 });
      emit({ op: "mov", dst: edx, src: length32(6) });
      emit({ op: "test", dst: rdx, src: rdx });
      branch(emit, "e", found);
      emit({ op: "mov", dst: r10d, src: length32(7) });
      emit({ op: "sub", dst: r10, src: rdx });
      branch(emit, "l", missing);
      emit({ op: "cmp", dst: r9, src: r10 });
      if (op.reverse) {
        branch(emit, "le", bounded);
        emit({ op: "mov", dst: r9, src: r10 });
        emit({ op: "label", name: bounded });
      } else branch(emit, "g", missing);
      function scan(name: string, source: 1 | 2, pattern: 1 | 2): void {
        const start = site + ":" + name,
          compare = start + ":compare",
          next = start + ":next";
        emit({ op: "label", name: start });
        emit({ op: "xor", dst: word(8), src: word(8) });
        emit({ op: "label", name: compare });
        emit({ op: "cmp", dst: r8, src: rdx });
        branch(emit, "e", found);
        emit({
          op: "lea",
          dst: scratch,
          src: {
            kind: "mem",
            width: 64,
            address: { kind: "base", base: 9, index: 8, scale: 1, disp: 0 },
          },
        });
        emit({
          op: "movzx",
          dst: eax,
          src: {
            kind: "mem",
            width: source === 1 ? 8 : 16,
            address: {
              kind: "base",
              base: 7,
              index: 11,
              scale: source,
              disp: nativeStringDataOffset,
            },
          },
        });
        emit({
          op: "movzx",
          dst: word(11),
          src: {
            kind: "mem",
            width: pattern === 1 ? 8 : 16,
            address: {
              kind: "base",
              base: 6,
              index: 8,
              scale: pattern,
              disp: nativeStringDataOffset,
            },
          },
        });
        emit({ op: "cmp", dst: eax, src: word(11) });
        branch(emit, "ne", next);
        emit({ op: "add", dst: r8, src: imm(1) });
        emit({ op: "jmp", target: label(compare) });
        emit({ op: "label", name: next });
        if (op.reverse) {
          emit({ op: "sub", dst: r9, src: imm(1) });
          branch(emit, "ge", start);
        } else {
          emit({ op: "add", dst: r9, src: imm(1) });
          emit({ op: "cmp", dst: r9, src: r10 });
          branch(emit, "le", start);
        }
        emit({ op: "jmp", target: label(missing) });
      }
      testTwoByte(6);
      branch(emit, "ne", searchOneByte);
      testTwoByte(7);
      branch(emit, "ne", missing);
      scan("two", 2, 2);
      emit({ op: "label", name: searchOneByte });
      testTwoByte(7);
      branch(emit, "e", widened);
      scan("one", 1, 1);
      emit({ op: "label", name: widened });
      scan("mixed", 2, 1);
      emit({ op: "label", name: missing });
      emit({ op: "mov", dst: r9, src: imm(-1) });
      emit({ op: "label", name: found });
      emit({ op: "mov", dst: rax, src: r9 });
      numberBits();
      emit({ op: "label", name: done });
      define(op.id, "number");
    }

    function recordField(record: number, index: number): RecordField {
      const field = module.records?.[record]?.fields[index];
      if (field === undefined) throw "x86-64 record field invariant";
      if (
        field.offset + scalarByteLength(field.type) > 0x80000000 ||
        (field.presenceOffset ?? 0) >= 0x80000000
      )
        fail("FRAME_LIMIT", "record field exceeds signed displacement");
      return field;
    }

    function constructRecord(
      op: {
        readonly id: number;
        readonly record: number;
        readonly variant?: number;
        readonly arguments: readonly (number | undefined)[];
        readonly presence?: readonly (number | undefined)[];
      },
      block: Block,
      siteIndex: number,
    ): void {
      const layout = module.records?.[op.record];
      if (layout === undefined) throw "x86-64 record constructor invariant";
      const fieldCount = recordVariantFieldCount(layout, op.variant);
      const byteLength = recordVariantByteLength(layout, op.variant);
      const site = fnLabel + ":record:" + String(op.id);
      // Determine which 8-byte words after the header are fully overwritten
      // by field stores; if at most 2 words remain (e.g. byte state/presence
      // flags or tail padding), zero only those inline and skip clear-allocation.
      const wordCount = byteLength >>> 3;
      const covered = new Uint8Array(wordCount);
      covered[0] = 1;
      for (let index = 0; index < fieldCount; index++) {
        const field = recordField(op.record, index);
        const bytes = scalarByteLength(field.type);
        if ((field.offset & 7) !== 0 || (bytes & 7) !== 0) continue;
        for (let offset = 0; offset < bytes; offset += 8) {
          const wordIndex = (field.offset + offset) >>> 3;
          if (wordIndex < wordCount) covered[wordIndex] = 1;
        }
      }
      const uncovered: number[] = [];
      for (let w = 1; w < wordCount; w++) {
        if (covered[w] !== 1) uncovered.push(w * 8);
      }
      const inlineClear = (byteLength & 7) === 0 && uncovered.length <= 2;
      emit({ op: "mov", dst: word(10), src: imm(byteLength) });
      allocate(block, siteIndex, site, undefined, inlineClear);
      emit({ op: "mov", dst: r9, src: rax });
      address(scratch, descriptor(op.record));
      if (op.variant !== undefined)
        emit({
          op: "add",
          dst: scratch,
          src: imm(recordVariantDescriptorOffset(layout, op.variant)),
        });
      emit({ op: "mov", dst: mem(9, 0), src: scratch });
      if (inlineClear) {
        for (const offset of uncovered) {
          if (offset !== undefined)
            emit({ op: "mov", dst: mem(9, offset), src: imm(0) });
        }
      }
      for (let index = 0; index < fieldCount; index++) {
        const field = recordField(op.record, index);
        const value = op.arguments[index];
        for (
          let offset = 0;
          offset < scalarByteLength(field.type);
          offset += 8
        ) {
          const destination = mem(9, field.offset + offset);
          if (value !== undefined)
            copy(emit, frame(home(value) + offset), destination);
          else if (field.type === "optional-number") {
            emit({ op: "mov", dst: rax, src: absent });
            emit({ op: "mov", dst: destination, src: rax });
          } else emit({ op: "mov", dst: destination, src: imm(0) });
        }
        const state = field.stateOffset ?? field.presenceOffset;
        if (state !== undefined) {
          const presence = op.presence?.[index];
          if (presence === undefined) {
            if (value !== undefined) {
              emit({
                op: "mov",
                dst: { ...mem(9, state), width: 8 },
                src: { kind: "imm8", value: 1 },
              });
            }
          } else {
            emit({ op: "mov", dst: rax, src: frame(home(presence)) });
            emit({
              op: "mov",
              dst: { ...mem(9, state), width: 8 },
              src: byte(0),
            });
          }
        }
      }
      emit({ op: "mov", dst: rax, src: r9 });
      define(op.id, "reference");
    }

    function checkRecordDescriptor(
      objReg: number,
      record: number,
      missLabel: string,
    ): void {
      const layout = module.records?.[record];
      const span =
        layout === undefined ? 0 : recordVariantDescriptorSpan(layout);
      address(scratch, descriptor(record));
      if (span > 0) {
        emit({ op: "mov", dst: rdx, src: mem(objReg, 0) });
        emit({ op: "sub", dst: rdx, src: scratch });
        emit({ op: "cmp", dst: rdx, src: imm(span) });
        branch(emit, "a", missLabel);
      } else {
        emit({ op: "cmp", dst: mem(objReg, 0), src: scratch });
        branch(emit, "ne", missLabel);
      }
    }

    function guardRecord(
      object: number,
      record: number,
      alternate: string,
    ): void {
      loadGpr(r9, object);
      emit({ op: "test", dst: r9, src: r9 });
      branch(emit, "e", alternate);
      checkRecordDescriptor(9, record, alternate);
    }

    function transferField(
      field: RecordField,
      destination: number,
      read: boolean,
    ): void {
      for (let offset = 0; offset < scalarByteLength(field.type); offset += 8) {
        const member = mem(9, field.offset + offset);
        const wordHome = frame(destination + offset);
        if (read) copy(emit, member, wordHome);
        else copy(emit, wordHome, member);
      }
    }

    function optionalEqual(
      type: ScalarType,
      leftId: number,
      rightId: number,
      equal: boolean,
      site: string,
    ): void {
      const scalar = site + ":scalar";
      const done = site + ":done";
      if (type === "optional-boolean") {
        const leftHome = home(leftId),
          rightHome = home(rightId);
        emit({ op: "mov", dst: rax, src: frame(leftHome + 8) });
        emit({ op: "cmp", dst: rax, src: frame(rightHome + 8) });
        branch(emit, "ne", done);
        emit({ op: "test", dst: rax, src: rax });
        branch(emit, "e", done);
        emit({ op: "mov", dst: rax, src: frame(leftHome) });
        emit({ op: "cmp", dst: rax, src: frame(rightHome) });
        emit({ op: "label", name: done });
        setBoolean(emit, equal ? "e" : "ne", 0);
        return;
      }

      const left = floatOperand(leftId),
        right = floatOperand(rightId);
      emit({ op: "mov", dst: scratch, src: absent });
      if (left.kind === "xmm") {
        floatBits(emit, rax, left);
        emit({ op: "cmp", dst: rax, src: scratch });
      } else {
        emit({ op: "cmp", dst: left, src: scratch });
      }
      branch(emit, "ne", scalar);
      if (right.kind === "xmm") {
        floatBits(emit, rax, right);
        emit({ op: "cmp", dst: rax, src: scratch });
      } else {
        emit({ op: "cmp", dst: right, src: scratch });
      }
      setBoolean(emit, equal ? "e" : "ne", 0);
      emit({ op: "jmp", target: label(done) });
      emit({ op: "label", name: scalar });
      if (!numbers.binary(equal ? "===" : "!==", left, right))
        throw "x86-64 number equality invariant";
      emit({ op: "label", name: done });
    }

    function instruction(op: Instruction, block: Block, index: number): void {
      switch (op.kind) {
        case "c-memory": {
          const abi = host,
            access = op.access;
          if (abi === undefined)
            return fail(
              "UNSUPPORTED",
              "C memory requires the hosted x86-64 target",
            );
          if (
            access.operation === "callback-key" ||
            access.operation === "callback-address" ||
            access.operation === "runtime-callback-address"
          ) {
            const id = op.id;
            if (id === undefined) throw "callback address result invariant";
            let address = rip(callbackKeyLabel);
            needsCallbackKey = true;
            if (access.operation === "runtime-callback-address")
              address = thunkAddress({
                signature: access.callback,
                ordinal: -1,
                runtimePrototype: access.callback !== undefined,
                views: undefined,
              });
            else if (access.operation === "callback-address") {
              if (access.slot === undefined || access.callback === undefined)
                throw "registered callback invariant";
              address = thunkAddress({
                signature: access.callback,
                ordinal: -1 - access.slot,
                views: undefined,
              });
            }
            emit({ op: "lea", dst: rax, src: address });
            emit({ op: "cvtsi2sd", dst: x0, src: rax });
            floatBits(emit, rax, x0);
            define(id, "number");
            return;
          }
          const prefix = abi.symbolPrefix,
            args = op.arguments;
          const type = emitSysVMemory({
            emit,
            access,
            argument: (index) => {
              const arg = args[index];
              if (arg === undefined) throw "SysV C memory argument invariant";
              return frame(home(arg));
            },
            importSlot: (symbol) => importSlot(prefix + symbol),
            constant,
            site: fnLabel + ":c-memory:" + String(instructionCount),
            trap: trapLabel,
          });
          if (op.id !== undefined && type !== "void") define(op.id, type);
          return;
        }
        case "c-call": {
          const abi = host;
          const layout = plans.get(op);
          if (abi === undefined || layout === undefined)
            return fail("UNSUPPORTED", "unsupported SysV C call");
          const args = op.arguments;
          function argument(index: number): Memory<64> {
            const arg = args[index];
            if (arg === undefined) throw "SysV C argument invariant";
            return frame(home(arg));
          }
          const name = fnLabel + ":c:" + String(instructionCount);
          const plan = transitions.get(op);
          let transition: ForeignTransition | undefined;
          if (plan !== undefined) {
            const returnPC = name + ":return-pc";
            const state = {
              emit,
              trap: trapLabel,
              argument,
              call: foreign,
              context: frame(requireSavedContext()),
              returnPC,
              plan,
              record: (offset: number): Memory<64> =>
                frame(transitionOffset + offset),
            };
            const roots: number[] = [];
            for (const root of plan.roots) {
              if (root === undefined) throw "callback root invariant";
              roots.push(transitionOffset + root.offset);
            }
            transition = {
              begin(): void {
                beginTransition(state);
              },
              end(): void {
                safepoint(block, index, returnPC, roots);
                endTransition(state);
              },
              thunk(parameter: number): Memory<64> {
                for (const thunk of plan.thunks)
                  if (thunk !== undefined && thunk.parameter === parameter)
                    return thunkAddress(thunk);
                throw "callback parameter invariant";
              },
            };
          }
          const site: CallSite = {
            emit,
            abi,
            prototype: op.call,
            argument,
            call: foreign,
            staging: (offset) => frame(staging + offset),
            stack: frame(-frameBytes),
            constant,
            site: name,
            trap: trapLabel,
            ...(transition === undefined ? {} : { transition }),
          };
          if (op.call.staticScalar !== undefined)
            emitSysVFixedScalarCall(site, layout);
          else if (op.call.dynamicScalar === true)
            emitSysVScalarDynamicCall(site, frame(requireSavedContext()));
          else if (op.call.dynamic === true) emitSysVDynamicCall(site);
          else emitSysVCall(site, layout);
          const id = op.id;
          if (id !== undefined)
            define(id, op.call.result === "boolean" ? "boolean" : "number");
          return;
        }
        case "host-call": {
          if (op.operation === "idle-collect" && !generational) return;
          if (op.operation === "set-managed-soft-limit" && host === undefined)
            return;
          if (
            generational &&
            (op.operation === "collect-garbage" ||
              op.operation === "idle-collect")
          ) {
            pollWorkerStop();
            const site = fnLabel + ":collect:" + String(instructionCount);
            if (op.operation === "idle-collect")
              emit({
                op: "mov",
                dst: gpr(10),
                src: imm(nativeAllocatorIdleRequest),
              });
            else emit({ op: "xor", dst: word(10), src: word(10) });
            callAllocator(block, index, site);
            return;
          }
          if (op.operation === "engine-range-error" && host !== undefined) {
            const id = op.id;
            if (id === undefined) throw "range error result invariant";
            emit({
              op: "mov",
              dst: rax,
              src: bits(
                nativeStackOverflowPayload % 4294967296,
                Math.floor(nativeStackOverflowPayload / 4294967296),
              ),
            });
            emit({ op: "mov", dst: frame(home(id) + 8), src: rax });
            emit({ op: "xor", dst: eax, src: eax });
            define(id, "general");
            return;
          }
          const args = op.arguments;
          const id = op.id;
          function argument(index: number): Memory<64> {
            const arg = args[index];
            if (arg === undefined) throw "host argument invariant";
            return frame(home(arg));
          }
          const operation = executableHostOperation(op.operation);
          if (operation === "memory-read-string" && host !== undefined) {
            // Check the window, allocate the string, then copy its units
            // out of the caller-owned raw memory. Invalid input traps.
            if (id === undefined) throw "string read result invariant";
            const memmove = host.symbolPrefix + "memmove";
            const limit = scratch,
              address = gpr(8),
              length = gpr(1);
            emit({ op: "mov", dst: limit, src: bits(0, 0x10000) });
            // Each argument is an exact integer below 2^48.
            function boundedArgument(index: number, target: Gpr<64>): void {
              exactInteger(emit, argument(index), target, trapLabel);
              emit({ op: "cmp", dst: target, src: limit });
              branch(emit, "ae", trapLabel);
            }
            boundedArgument(0, address);
            boundedArgument(1, length);
            boundedArgument(2, receiver);
            boundedArgument(3, r9);
            emit({ op: "test", dst: address, src: address });
            branch(emit, "e", trapLabel);
            emit({ op: "sub", dst: limit, src: address });
            emit({ op: "cmp", dst: length, src: limit });
            branch(emit, "a", trapLabel);
            emit({ op: "sub", dst: length, src: receiver });
            branch(emit, "b", trapLabel);
            emit({ op: "mov", dst: rax, src: r9 });
            emit({ op: "shl", dst: rax, count: 1 });
            emit({ op: "cmp", dst: rax, src: length });
            branch(emit, "a", trapLabel);
            // Scan the UTF-16 units for any high byte != 0 so the allocated
            // string keeps the canonical one-byte/two-byte representation.
            const readSite =
              fnLabel + ":read-string:" + String(instructionCount);
            const scanLoop = readSite + ":scan",
              scanWide = readSite + ":wide",
              scanDone = readSite + ":scan-done",
              packLoop = readSite + ":pack",
              copyWide = readSite + ":copy-wide",
              copyDone = readSite + ":copy-done";
            emit({ op: "mov", dst: environment, src: address });
            emit({ op: "add", dst: environment, src: receiver });
            emit({ op: "mov", dst: r8, src: imm(1) });
            emit({ op: "mov", dst: r10, src: r9 });
            emit({ op: "label", name: scanLoop });
            emit({ op: "test", dst: r10, src: r10 });
            branch(emit, "e", scanDone);
            emit({
              op: "movzx",
              dst: eax,
              src: { ...mem(6, 1), width: 8 },
            });
            emit({ op: "test", dst: eax, src: eax });
            branch(emit, "ne", scanWide);
            emit({ op: "add", dst: environment, src: imm(2) });
            emit({ op: "sub", dst: r10, src: imm(1) });
            emit({ op: "jmp", target: label(scanLoop) });
            emit({ op: "label", name: scanWide });
            emit({ op: "xor", dst: word(8), src: word(8) });
            emit({ op: "label", name: scanDone });
            allocateString(id, block, index);
            define(id, "string");
            emit({
              op: "lea",
              dst: context,
              src: mem(0, nativeStringDataOffset),
            });
            exactInteger(emit, argument(0), environment, trapLabel);
            exactInteger(emit, argument(2), r10, trapLabel);
            emit({ op: "add", dst: environment, src: r10 });
            exactInteger(emit, argument(3), receiver, trapLabel);
            testTwoByte(0);
            branch(emit, "e", copyWide);
            emit({ op: "label", name: packLoop });
            emit({ op: "test", dst: receiver, src: receiver });
            branch(emit, "e", copyDone);
            emit({
              op: "movzx",
              dst: eax,
              src: { ...mem(6, 0), width: 8 },
            });
            emit({
              op: "mov",
              dst: { ...mem(7, 0), width: 8 },
              src: { kind: "gpr", width: 8, index: 0 },
            });
            emit({ op: "add", dst: environment, src: imm(2) });
            emit({ op: "add", dst: context, src: imm(1) });
            emit({ op: "sub", dst: receiver, src: imm(1) });
            emit({ op: "jmp", target: label(packLoop) });
            emit({ op: "label", name: copyWide });
            emit({ op: "shl", dst: receiver, count: 1 });
            bytesOperation(memmove);
            emit({ op: "label", name: copyDone });
            return;
          }
          if (operation === "string-at") {
            // The caller proves a string object lives at the address; any
            // other input than an exact, nonzero, eight-byte-aligned integer
            // below 2^53 traps.
            if (id === undefined) throw "string address result invariant";
            exactInteger(emit, argument(0), rax, trapLabel);
            emit({ op: "test", dst: rax, src: rax });
            branch(emit, "le", trapLabel);
            emit({ op: "test", dst: rax, src: imm(7) });
            branch(emit, "ne", trapLabel);
            emit({ op: "mov", dst: scratch, src: bits(0xffffffff, 0x1fffff) });
            emit({ op: "cmp", dst: rax, src: scratch });
            branch(emit, "a", trapLabel);
            define(id, "string");
            return;
          }
          if (operation === "native-array-detach") {
            // Only a reference (tag 5) to a typed-array view (marker 2-5,
            // flags 2) detaches: length 0, data one word before its owner's.
            const input = args[0];
            if (input === undefined) throw "array detach invariant";
            const done = fnLabel + ":array-detach:" + String(instructionCount);
            const value = home(input);
            emit({
              op: "cmp",
              dst: frame(value),
              src: imm(generalTag("reference")),
            });
            branch(emit, "ne", done);
            emit({ op: "mov", dst: r9, src: frame(value + 8) });
            emit({ op: "test", dst: r9, src: r9 });
            branch(emit, "e", done);
            emit({ op: "mov", dst: rax, src: mem(9, 0) });
            emit({ op: "mov", dst: rdx, src: rax });
            emit({ op: "shl", dst: rdx, count: 16 });
            emit({ op: "shr", dst: rdx, count: 16 });
            emit({ op: "cmp", dst: rdx, src: imm(nativeBuiltinMarkerLimit) });
            branch(emit, "ae", done);
            emit({ op: "and", dst: rdx, src: imm(7) });
            emit({ op: "sub", dst: rdx, src: imm(2) });
            emit({ op: "cmp", dst: rdx, src: imm(3) });
            branch(emit, "a", done);
            emit({ op: "shr", dst: rax, count: nativeHeaderFlagsShift });
            emit({ op: "and", dst: rax, src: imm(7) });
            emit({ op: "cmp", dst: rax, src: imm(2) });
            branch(emit, "ne", done);
            emit({
              op: "mov",
              dst: { ...mem(9, nativeArrayLengthOffset), width: 32 },
              src: imm(0),
            });
            emit({ op: "mov", dst: rax, src: mem(9, nativeArrayOwnerOffset) });
            emit({ op: "mov", dst: rax, src: mem(0, nativeArrayDataOffset) });
            emit({ op: "sub", dst: rax, src: imm(8) });
            emit({ op: "mov", dst: mem(9, nativeArrayDataOffset), src: rax });
            emit({ op: "label", name: done });
            return;
          }
          if (operation === "stack-overflow-is" && host !== undefined) {
            const input = args[0];
            if (id === undefined || input === undefined)
              throw "stack overflow identity invariant";
            const value = home(input);
            emit({ op: "cmp", dst: frame(value), src: imm(0) });
            setBoolean(emit, "e", 10);
            emit({
              op: "mov",
              dst: rax,
              src: bits(
                nativeStackOverflowPayload % 4294967296,
                Math.floor(nativeStackOverflowPayload / 4294967296),
              ),
            });
            emit({ op: "cmp", dst: frame(value + 8), src: rax });
            setBoolean(emit, "e", 0);
            emit({ op: "and", dst: eax, src: word(10) });
            emit({ op: "cvtsi2sd", dst: x0, src: eax });
            floatBits(emit, rax, x0);
            define(id, "number");
            return;
          }
          if (operation === "native-function-length") {
            const input = args[0];
            if (id === undefined || input === undefined)
              throw "function length invariant";
            guardRecord(input, functionRecord, trapLabel);
            emit({
              op: "mov",
              dst: rax,
              src: mem(9, nativeFunctionReservedOffset),
            });
            numberBits();
            define(id, "number");
            return;
          }
          if (
            operation === "native-function-descriptor" ||
            operation === "native-function-signature" ||
            operation === "native-value-function-descriptor" ||
            operation === "native-value-function-signature"
          ) {
            const input = args[0];
            if (id === undefined || input === undefined)
              throw "function reflection invariant";
            const failed = fnLabel + ":reflection-invalid:" + String(id);
            const end = fnLabel + ":reflection-done:" + String(id);
            const generic =
              operation === "native-value-function-descriptor" ||
              operation === "native-value-function-signature";
            const from = home(input);
            if (generic) {
              emit({
                op: "cmp",
                dst: frame(from),
                src: imm(generalTag("reference")),
              });
              branch(emit, "ne", failed);
            }
            emit({ op: "mov", dst: r9, src: frame(from + (generic ? 8 : 0)) });
            emit({ op: "test", dst: r9, src: r9 });
            branch(emit, "e", failed);
            address(scratch, descriptor(functionRecord));
            emit({ op: "cmp", dst: mem(9, 0), src: scratch });
            branch(emit, "ne", failed);
            const offset =
              operation === "native-function-signature" ||
              operation === "native-value-function-signature"
                ? nativeFunctionSignatureOffset
                : 0;
            emit({ op: "mov", dst: rax, src: mem(9, offset) });
            emit({ op: "test", dst: rax, src: rax });
            branch(emit, "e", failed);
            emit({ op: "mov", dst: scratch, src: bits(0xffffffff, 0x1fffff) });
            emit({ op: "cmp", dst: rax, src: scratch });
            branch(emit, "a", failed);
            emit({ op: "jmp", target: label(end) });
            emit({ op: "label", name: failed });
            emit({ op: "mov", dst: rax, src: imm(-1) });
            emit({ op: "label", name: end });
            numberBits();
            define(id, "number");
            return;
          }
          if (jitDebug && operation === "jit-debug-descriptor") {
            if (id === undefined) throw "JIT descriptor result invariant";
            emit({ op: "lea", dst: rax, src: rip(debugDescriptor) });
            numberBits();
            define(id, "number");
            return;
          }
          if (jitDebug && operation === "jit-debug-register") {
            emit({ op: "call", target: label(debugRegister) });
            return;
          }
          if (
            host !== undefined &&
            (operation === "executable-call-managed" ||
              operation === "executable-call-value" ||
              operation === "executable-call-number")
          ) {
            if (id === undefined) throw "executable result invariant";
            callExecutable(argument(0), args[1], operation, id, block, index);
            return;
          }
          const hostPolicy = host;
          if (hostPolicy !== undefined && operation.startsWith("executable-")) {
            if (
              emitExecutableMemory(
                {
                  emit,
                  call: foreign,
                  argument,
                  privateWord: (index) => frame(executableHomes + index * 8),
                  name: fnLabel + ":executable:" + String(instructionCount),
                },
                hostPolicy,
                operation,
              )
            ) {
              if (id !== undefined) define(id, "number");
              return;
            }
          }
          if (
            host === undefined ||
            !emitHostCall({
              operation: op.operation,
              emit,
              policy: host,
              argument,
              call: foreign,
              threadEntry: (operation) => {
                if (operation === "hosted-thread-entry")
                  return rip(hostedThreadEntryLabel);
                needsCollectorWorker = true;
                return rip(collectorWorker);
              },
              scratch: frame(callResult),
              scratchNext: frame(callResult + 8),
              scratchResult: frame(callResult + resultPayload),
              context: frame(requireSavedContext()),
              ownRootHead,
              constant,
              site: fnLabel + ":host:" + String(instructionCount),
              trap: trapLabel,
            })
          ) {
            fail(
              "UNSUPPORTED",
              "unsupported host operation " +
                op.operation +
                " (requires slice 7)",
            );
          }
          if (id !== undefined) define(id, "number");
          return;
        }
        case "array-new": {
          if (host === undefined) break;
          const width = arrayWidth(op.type);
          ownedIndexed(
            op.id,
            op.length,
            op.type,
            width,
            typedArrayMarker(op.type),
            block,
            index,
          );
          return;
        }
        case "reference-vector-new":
          if (host === undefined) break;
          ownedIndexed(op.id, op.length, "reference", 8, 6, block, index);
          return;
        case "reference-vector-is": {
          const done = fnLabel + ":vector-test:" + String(op.id);
          emit({ op: "xor", dst: eax, src: eax });
          vectorGuard(op.vector, scratch, done);
          emit({ op: "mov", dst: eax, src: imm(1) });
          emit({ op: "label", name: done });
          define(op.id, "boolean");
          return;
        }
        case "reference-vector-length":
          vectorGuard(op.vector, scratch, trapLabel);
          emit({ op: "mov", dst: rax, src: mem(11, nativeArrayLengthOffset) });
          defineIntFromRax(op.id);
          return;
        case "reference-vector-read":
        case "reference-vector-write": {
          const read = op.kind === "reference-vector-read";
          const done = fnLabel + ":vector-element:" + String(instructionCount);
          const invalid = read ? done : trapLabel;
          vectorGuard(op.vector, scratch, trapLabel);
          emit({ op: "xor", dst: eax, src: eax });
          const idxReg = resolveExactIndexReg(op.index, r9, invalid);
          emit({
            op: "cmp",
            dst: gpr(idxReg),
            src: mem(11, nativeArrayLengthOffset),
          });
          branch(emit, "ae", invalid);
          const element: Memory<64> = {
            kind: "mem",
            width: 64,
            address: {
              kind: "base",
              base: 11,
              index: idxReg,
              scale: 8,
              disp: nativeArrayInlineOffset,
            },
          };
          if (op.kind === "reference-vector-read") {
            emit({ op: "mov", dst: rax, src: element });
            emit({ op: "label", name: done });
            define(op.id, "optional-reference");
          } else {
            loadGpr(rax, op.value);
            emit({ op: "mov", dst: element, src: rax });
            if (
              barrierElision === undefined ||
              !barrierElision.skipInstruction.has(op)
            ) {
              emit({ op: "mov", dst: r9, src: scratch });
              remember();
            }
          }
          return;
        }
        case "reference-vector-copy": {
          const loop = fnLabel + ":copy-vector:" + String(instructionCount);
          const done = loop + ":done";
          const at = gpr(8);
          vectorGuard(op.source, r10, trapLabel);
          vectorGuard(op.target, scratch, trapLabel);
          exactInteger(emit, frame(home(op.count)), rdx, trapLabel);
          emit({ op: "cmp", dst: rdx, src: mem(10, nativeArrayLengthOffset) });
          branch(emit, "a", trapLabel);
          emit({ op: "cmp", dst: rdx, src: mem(11, nativeArrayLengthOffset) });
          branch(emit, "a", trapLabel);
          emit({ op: "test", dst: rdx, src: rdx });
          branch(emit, "e", done);
          emit({ op: "xor", dst: at, src: at });
          emit({ op: "label", name: loop });
          const source: Memory<64> = {
            kind: "mem",
            width: 64,
            address: {
              kind: "base",
              base: 10,
              index: 8,
              scale: 8,
              disp: nativeArrayInlineOffset,
            },
          };
          emit({ op: "mov", dst: rax, src: source });
          if (op.rebase) {
            emit({ op: "cmp", dst: rax, src: r10 });
            emit({ op: "cmovcc", cc: "e", dst: rax, src: scratch });
          }
          emit({
            op: "mov",
            dst: {
              ...source,
              address: {
                kind: "base",
                base: 11,
                index: 8,
                scale: 8,
                disp: nativeArrayInlineOffset,
              },
            },
            src: rax,
          });
          emit({ op: "inc", dst: at });
          emit({ op: "cmp", dst: at, src: rdx });
          branch(emit, "b", loop);
          emit({ op: "mov", dst: r9, src: scratch });
          remember();
          emit({ op: "label", name: done });
          return;
        }
        case "array-subarray":
          if (host === undefined) break;
          arrayView(op, block, index);
          return;
        case "array-view":
          if (host === undefined) break;
          bufferView(op, block, index);
          return;
        case "array-atomic":
          if (host === undefined) break;
          arrayAtomic(op);
          return;
        case "array-atomic-word64":
          if (host === undefined) break;
          arrayAtomicWord64(op);
          return;
        case "array-buffer-byte-length":
          if (host === undefined) break;
          emit({ op: "mov", dst: rdx, src: frame(home(op.buffer)) });
          bufferByteLength(rdx, rax);
          numberBits();
          define(op.id, "number");
          return;
        case "array-length":
        case "array-byte-length": {
          if (host === undefined) break;
          const arrReg = gprRegOf.get(op.array);
          if (arrReg !== undefined) {
            emit({
              op: "mov",
              dst: rax,
              src: mem(arrReg, nativeArrayLengthOffset),
            });
          } else {
            emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
            emit({
              op: "mov",
              dst: rax,
              src: mem(11, nativeArrayLengthOffset),
            });
          }
          if (op.kind === "array-byte-length") {
            const width = arrayWidth(typeOf(op.array));
            if (width > 1)
              emit({
                op: "shl",
                dst: rax,
                count: width === 2 ? 1 : width === 4 ? 2 : 3,
              });
            numberBits();
            define(op.id, "number");
            return;
          }
          defineIntFromRax(op.id);
          return;
        }
        case "array-buffer":
        case "array-byte-offset":
          if (host === undefined) break;
          arrayOwner(op.array, fnLabel + ":array-owner:" + String(op.id));
          if (op.kind === "array-buffer") define(op.id, "reference");
          else {
            emit({ op: "mov", dst: r10, src: mem(0, nativeArrayDataOffset) });
            emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
            emit({ op: "mov", dst: rax, src: mem(11, nativeArrayDataOffset) });
            emit({ op: "sub", dst: rax, src: r10 });
            numberBits();
            define(op.id, "number");
          }
          return;
        case "array-valid":
        case "array-read":
        case "array-element":
        case "array-write":
        case "array-store":
          if (host === undefined) break;
          arrayElement(op);
          return;
        case "array-copy":
          if (host === undefined) break;
          arrayCopy(op, host.symbolPrefix + "memmove");
          return;
        case "array-fill":
          if (host === undefined) break;
          arrayFill(op);
          return;
        case "array-word64-read":
          if (host === undefined) break;
          arrayWord64Read(op);
          return;
        case "array-word64-write":
          if (host === undefined) break;
          arrayWord64Write(op);
          return;
        case "array-word64-fill":
          if (host === undefined) break;
          arrayWord64Fill(op);
          return;
        case "bytes-load":
          if (host === undefined) break;
          bytesLoad(op);
          return;
        case "bytes-store":
          if (host === undefined) break;
          bytesStore(op);
          return;
        case "bytes-word64-load":
          if (host === undefined) break;
          bytesWord64Load(op);
          return;
        case "bytes-word64-store":
          if (host === undefined) break;
          bytesWord64Store(op);
          return;
        case "word64-constant": {
          const word = fromParts(op.low, op.high);
          if (!word.ok) throw "word64 constant invariant";
          emit({
            op: "mov",
            dst: rax,
            src: { kind: "imm64", value: word.value },
          });
          define(op.id, "word64");
          return;
        }
        case "word64-from-number": {
          const ir = intRegOf.get(op.value);
          if (ir !== undefined) {
            emit({ op: "mov", dst: rax, src: gpr(ir) });
          } else {
            emit({ op: "cvttsd2si", dst: rax, src: floatOperand(op.value) });
          }
          define(op.id, "word64");
          return;
        }
        case "word64-to-number": {
          loadGpr(rax, op.value);
          const dstX = targetXmmReg(op.id);
          const target = dstX !== undefined ? xmm(dstX) : x0;
          if (op.signed) {
            emit({ op: "cvtsi2sd", dst: target, src: rax });
          } else {
            const hi = fnLabel + ":w64-u2f:" + String(instructionCount),
              doneCvt = hi + ":done";
            emit({ op: "test", dst: rax, src: rax });
            branch(emit, "s", hi);
            emit({ op: "cvtsi2sd", dst: target, src: rax });
            emit({ op: "jmp", target: label(doneCvt) });
            emit({ op: "label", name: hi });
            emit({ op: "mov", dst: r10, src: rax });
            emit({ op: "shr", dst: rax, count: 1 });
            emit({ op: "and", dst: r10, src: imm(1) });
            emit({ op: "or", dst: rax, src: r10 });
            emit({ op: "cvtsi2sd", dst: target, src: rax });
            emit({ op: "addsd", dst: target, src: target });
            emit({ op: "label", name: doneCvt });
          }
          defineXmm(op.id, "number", target);
          return;
        }
        case "word64-binary": {
          loadGpr(rax, op.left);
          const right = gprOperand(op.right);
          if (op.operator === "add") emit({ op: "add", dst: rax, src: right });
          else if (op.operator === "sub")
            emit({ op: "sub", dst: rax, src: right });
          else if (op.operator === "mul")
            emit({ op: "imul", dst: rax, src: right });
          else if (op.operator === "and")
            emit({ op: "and", dst: rax, src: right });
          else if (op.operator === "or")
            emit({ op: "or", dst: rax, src: right });
          else if (op.operator === "xor")
            emit({ op: "xor", dst: rax, src: right });
          else {
            const rcx = gpr(1);
            loadGpr(rcx, op.right);
            if (op.operator === "shl")
              emit({ op: "shl", dst: rax, count: "cl" });
            else if (op.operator === "sar")
              emit({ op: "sar", dst: rax, count: "cl" });
            else emit({ op: "shr", dst: rax, count: "cl" });
          }
          define(op.id, "word64");
          return;
        }
        case "word64-unary":
          loadGpr(rax, op.operand);
          if (op.operator === "neg") emit({ op: "neg", dst: rax });
          else emit({ op: "not", dst: rax });
          define(op.id, "word64");
          return;
        case "word64-part": {
          loadGpr(rax, op.value);
          if (op.half === "high") emit({ op: "shr", dst: rax, count: 32 });
          else emit({ op: "mov", dst: eax, src: eax });
          const dstX = targetXmmReg(op.id);
          const target = dstX !== undefined ? xmm(dstX) : x0;
          emit({ op: "cvtsi2sd", dst: target, src: rax });
          defineXmm(op.id, "number", target);
          return;
        }
        case "word64-from-parts":
          loadUncheckedIntIndex(op.low, rax);
          emit({ op: "mov", dst: eax, src: eax });
          loadUncheckedIntIndex(op.high, r10);
          emit({ op: "shl", dst: r10, count: 32 });
          emit({ op: "or", dst: rax, src: r10 });
          define(op.id, "word64");
          return;
        case "array-word64-element": {
          if (host === undefined) break;
          const idxReg = resolveUncheckedIndexReg(op.index, r9);
          const arrReg = gprRegOf.get(op.array);
          if (arrReg !== undefined) {
            emit({
              op: "mov",
              dst: scratch,
              src: mem(arrReg, nativeArrayDataOffset),
            });
          } else {
            emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
            emit({
              op: "mov",
              dst: scratch,
              src: mem(11, nativeArrayDataOffset),
            });
          }
          emit({
            op: "mov",
            dst: rax,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: idxReg,
                scale: 8,
                disp: 0,
              },
            },
          });
          define(op.id, "word64");
          return;
        }
        case "array-word64-store": {
          if (host === undefined) break;
          const doneStore =
            fnLabel + ":word64-store:" + String(instructionCount);
          const arrReg = gprRegOf.get(op.array);
          const arrBase = arrReg ?? 11;
          let idxReg: number;
          if (op.unchecked === true) {
            idxReg = resolveUncheckedIndexReg(op.index, r9);
            if (arrReg === undefined)
              emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
          } else {
            idxReg = resolveExactIndexReg(op.index, r9, doneStore);
            if (arrReg === undefined)
              emit({ op: "mov", dst: scratch, src: frame(home(op.array)) });
            emit({
              op: "cmp",
              dst: gpr(idxReg),
              src: mem(arrBase, nativeArrayLengthOffset),
            });
            branch(emit, "ae", doneStore);
          }
          loadGpr(rax, op.value);
          emit({
            op: "mov",
            dst: scratch,
            src: mem(arrBase, nativeArrayDataOffset),
          });
          emit({
            op: "mov",
            dst: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: idxReg,
                scale: 8,
                disp: 0,
              },
            },
            src: rax,
          });
          if (op.unchecked !== true) emit({ op: "label", name: doneStore });
          return;
        }
        case "string-none":
          emit({ op: "xor", dst: eax, src: eax });
          define(op.id, "optional-string");
          return;
        case "string-wrap":
        case "string-value":
        case "string-present":
          loadGpr(rax, op.value);
          if (op.kind === "string-present") {
            emit({ op: "test", dst: rax, src: rax });
            setBoolean(emit, "ne", 0);
          }
          define(
            op.id,
            op.kind === "string-present"
              ? "boolean"
              : op.kind === "string-wrap"
                ? "optional-string"
                : "string",
          );
          return;
        case "string-starts-with":
          if (host === undefined) break;
          stringPrefix(op, host.symbolPrefix + "memcmp");
          return;
        case "string-index-of": {
          if (host === undefined) break;
          stringIndexOf(op);
          return;
        }
        case "string-from-code-units": {
          if (host === undefined) break;
          const site = fnLabel + ":code-units:" + String(op.id);
          // ToUint16 keeps the low 16 bits of each ToUint32 word. The string
          // is one-byte when no unit has a bit in 0xFF00; the result home
          // accumulates the units' bits until the allocation defines it.
          emit({ op: "mov", dst: frame(home(op.id)), src: imm(0) });
          for (const value of op.values) {
            if (value === undefined) throw "string code unit invariant";
            numbers.toWord(frame(home(value)));
            emit({ op: "or", dst: rax, src: frame(home(op.id)) });
            emit({ op: "mov", dst: frame(home(op.id)), src: rax });
          }
          emit({ op: "mov", dst: r8, src: frame(home(op.id)) });
          emit({ op: "and", dst: r8, src: imm(0xff00) });
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "test", dst: r8, src: r8 });
          emit({ op: "setcc", cc: "e", dst: byte(0) });
          emit({ op: "mov", dst: r8, src: rax });
          emit({ op: "mov", dst: r9, src: imm(op.values.length) });
          allocateString(op.id, block, index);
          define(op.id, "string");
          const oneByte = site + ":one-byte",
            stored = site + ":stored";
          emit({ op: "mov", dst: r9, src: frame(home(op.id)) });
          testTwoByte(9);
          branch(emit, "ne", oneByte);
          const values = op.values,
            result = op.id;
          function storeUnits(half: boolean): void {
            for (let unit = 0; unit < values.length; unit++) {
              const value = values[unit];
              if (value === undefined) throw "string code unit invariant";
              numbers.toWord(frame(home(value)));
              emit({ op: "mov", dst: r9, src: frame(home(result)) });
              if (half)
                emit({
                  op: "mov",
                  dst: {
                    ...mem(9, nativeStringDataOffset + unit * 2),
                    width: 16,
                  },
                  src: { kind: "gpr", width: 16, index: 0 },
                });
              else
                emit({
                  op: "mov",
                  dst: { ...mem(9, nativeStringDataOffset + unit), width: 8 },
                  src: byte(0),
                });
            }
          }
          storeUnits(true);
          emit({ op: "jmp", target: label(stored) });
          emit({ op: "label", name: oneByte });
          storeUnits(false);
          emit({ op: "label", name: stored });
          return;
        }
        case "string-allocate": {
          if (host === undefined) break;
          const invalid =
            fnLabel + ":allocate-string:" + String(op.id) + ":invalid";
          exactInteger(emit, frame(home(op.length)), r9, invalid);
          emit({ op: "mov", dst: r8, src: frame(home(op.twoByte)) });
          emit({ op: "xor", dst: r8, src: imm(1) });
          allocateString(op.id, block, index);
          define(op.id, "string");
          return;
        }
        case "string-concat": {
          if (host === undefined) break;
          const move = host.symbolPrefix + "memmove";
          const site = fnLabel + ":concat:" + String(op.id);
          emit({ op: "mov", dst: receiver, src: frame(home(op.left)) });
          emit({ op: "mov", dst: environment, src: frame(home(op.right)) });
          emit({ op: "mov", dst: r9d, src: length32(2) });
          emit({ op: "mov", dst: r8d, src: length32(6) });
          emit({ op: "add", dst: r9, src: r8 });
          // One-byte exactly when both inputs are: bit 48 of the headers'
          // conjunction.
          emit({ op: "mov", dst: r8, src: mem(2, 0) });
          emit({ op: "and", dst: r8, src: mem(6, 0) });
          emit({ op: "shr", dst: r8, count: 48 });
          allocateString(op.id, block, index);
          define(op.id, "string");
          const oneByte = site + ":one-byte",
            done = site + ":done";
          emit({ op: "mov", dst: r9, src: frame(home(op.id)) });
          testTwoByte(9);
          branch(emit, "ne", oneByte);
          // Two-byte result: each part copied, or widened when one-byte.
          // R8 holds the next unit offset.
          emit({ op: "xor", dst: word(8), src: word(8) });
          const result = op.id;
          function widePart(part: number, name: string): void {
            const widen = site + ":widen:" + name,
              next = site + ":next:" + name;
            emit({ op: "mov", dst: environment, src: frame(home(part)) });
            emit({
              op: "mov",
              dst: edx,
              src: length32(6),
            });
            emit({ op: "mov", dst: context, src: frame(home(result)) });
            emit({
              op: "lea",
              dst: context,
              src: {
                kind: "mem",
                width: 64,
                address: { kind: "base", base: 7, index: 8, scale: 2, disp: 0 },
              },
            });
            emit({ op: "add", dst: r8, src: rdx });
            emit({ op: "mov", dst: frame(home(result) + 8), src: r8 });
            testTwoByte(6);
            branch(emit, "ne", widen);
            stringCopy(move, 2);
            emit({ op: "jmp", target: label(next) });
            emit({ op: "label", name: widen });
            emit({
              op: "lea",
              dst: context,
              src: mem(7, nativeStringDataOffset),
            });
            widenUnits(widen);
            emit({ op: "label", name: next });
            emit({ op: "mov", dst: r8, src: frame(home(result) + 8) });
          }
          widePart(op.left, "left");
          widePart(op.right, "right");
          emit({ op: "jmp", target: label(done) });
          // One-byte result: both parts are one-byte.
          emit({ op: "label", name: oneByte });
          emit({ op: "mov", dst: context, src: rax });
          emit({ op: "mov", dst: environment, src: frame(home(op.left)) });
          emit({ op: "mov", dst: edx, src: length32(6) });
          stringCopy(move, 1);
          emit({ op: "mov", dst: context, src: frame(home(op.id)) });
          emit({ op: "mov", dst: environment, src: frame(home(op.left)) });
          emit({ op: "mov", dst: edx, src: length32(6) });
          emit({
            op: "lea",
            dst: context,
            src: {
              kind: "mem",
              width: 64,
              address: { kind: "base", base: 7, index: 2, scale: 1, disp: 0 },
            },
          });
          emit({ op: "mov", dst: environment, src: frame(home(op.right)) });
          emit({ op: "mov", dst: edx, src: length32(6) });
          stringCopy(move, 1);
          emit({ op: "label", name: done });
          // The spare word holds the length again.
          emit({ op: "mov", dst: r9, src: frame(home(op.id)) });
          emit({ op: "mov", dst: r9d, src: length32(9) });
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: r9 });
          return;
        }
        case "string-slice": {
          if (host === undefined) break;
          const move = host.symbolPrefix + "memmove";
          const site = fnLabel + ":slice:" + String(op.id);
          const bounded = site + ":limit-bounded";
          const scanned = site + ":scanned",
            scan = site + ":scan",
            wide = site + ":wide";
          const begin = gpr(8);
          emit({ op: "mov", dst: scratch, src: frame(home(op.string)) });
          emit({ op: "mov", dst: edx, src: length32(11) });
          sliceIndex(op.begin, begin, site + ":begin");
          emit({ op: "mov", dst: scratch, src: absent });
          emit({ op: "cmp", dst: frame(home(op.limit)), src: scratch });
          emit({ op: "mov", dst: r9, src: rdx });
          branch(emit, "e", bounded);
          sliceIndex(op.limit, r9, site + ":limit");
          emit({ op: "label", name: bounded });
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "sub", dst: r9, src: begin });
          emit({ op: "cmovcc", cc: "b", dst: r9, src: rax });
          emit({ op: "mov", dst: frame(home(op.id)), src: begin });
          // The canonical kind: a one-byte source's slice is one-byte; a
          // two-byte source's when its units [begin, begin + count) all fit.
          emit({ op: "mov", dst: scratch, src: frame(home(op.string)) });
          emit({
            op: "lea",
            dst: r10,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: 8,
                scale: 2,
                disp: nativeStringDataOffset,
              },
            },
          });
          emit({ op: "mov", dst: rdx, src: r9 });
          emit({ op: "mov", dst: word(8), src: imm(1) });
          testTwoByte(11);
          branch(emit, "ne", scanned);
          emit({ op: "label", name: scan });
          emit({ op: "test", dst: rdx, src: rdx });
          branch(emit, "e", scanned);
          emit({ op: "movzx", dst: eax, src: { ...mem(10, 0), width: 16 } });
          emit({ op: "cmp", dst: eax, src: imm(0xff) });
          branch(emit, "a", wide);
          emit({ op: "add", dst: r10, src: imm(2) });
          emit({ op: "sub", dst: rdx, src: imm(1) });
          emit({ op: "jmp", target: label(scan) });
          emit({ op: "label", name: wide });
          emit({ op: "xor", dst: word(8), src: word(8) });
          emit({ op: "label", name: scanned });
          allocateString(op.id, block, index);
          const oneByte = site + ":one-byte",
            narrow = site + ":narrow",
            done = site + ":done";
          emit({ op: "mov", dst: context, src: rax });
          emit({ op: "mov", dst: environment, src: frame(home(op.string)) });
          emit({ op: "mov", dst: begin, src: frame(home(op.id)) });
          define(op.id, "string");
          emit({ op: "mov", dst: rdx, src: frame(home(op.id) + 8) });
          testTwoByte(7);
          branch(emit, "ne", oneByte);
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: { kind: "base", base: 6, index: 8, scale: 2, disp: 0 },
            },
          });
          stringCopy(move, 2);
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: oneByte });
          testTwoByte(6);
          branch(emit, "e", narrow);
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: { kind: "base", base: 6, index: 8, scale: 1, disp: 0 },
            },
          });
          stringCopy(move, 1);
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: narrow });
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 6,
                index: 8,
                scale: 2,
                disp: nativeStringDataOffset,
              },
            },
          });
          emit({
            op: "lea",
            dst: context,
            src: mem(7, nativeStringDataOffset),
          });
          narrowUnits(narrow);
          emit({ op: "label", name: done });
          return;
        }
        case "string-write": {
          if (host === undefined) break;
          const move = host.symbolPrefix + "memmove";
          const site = fnLabel + ":write:" + String(instructionCount);
          const oneByte = site + ":one-byte",
            widen = site + ":widen",
            done = site + ":done";
          exactInteger(emit, frame(home(op.offset)), r9, trapLabel);
          emit({ op: "mov", dst: context, src: frame(home(op.target)) });
          emit({ op: "mov", dst: environment, src: frame(home(op.source)) });
          emit({ op: "mov", dst: edx, src: length32(6) });
          emit({
            op: "mov",
            dst: r11d,
            src: length32(7),
          });
          emit({ op: "sub", dst: scratch, src: r9 });
          branch(emit, "b", trapLabel);
          emit({ op: "cmp", dst: rdx, src: scratch });
          branch(emit, "a", trapLabel);
          testTwoByte(7);
          branch(emit, "ne", oneByte);
          emit({
            op: "lea",
            dst: context,
            src: {
              kind: "mem",
              width: 64,
              address: { kind: "base", base: 7, index: 9, scale: 2, disp: 0 },
            },
          });
          testTwoByte(6);
          branch(emit, "ne", widen);
          stringCopy(move, 2);
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: widen });
          emit({
            op: "lea",
            dst: context,
            src: mem(7, nativeStringDataOffset),
          });
          widenUnits(widen);
          emit({ op: "jmp", target: label(done) });
          // A one-byte target takes only one-byte sources: the builder chose
          // its kind from every part, so anything else is an invariant
          // failure.
          emit({ op: "label", name: oneByte });
          testTwoByte(6);
          branch(emit, "e", trapLabel);
          emit({
            op: "lea",
            dst: context,
            src: {
              kind: "mem",
              width: 64,
              address: { kind: "base", base: 7, index: 9, scale: 1, disp: 0 },
            },
          });
          stringCopy(move, 1);
          emit({ op: "label", name: done });
          return;
        }
        case "string-two-byte": {
          if (host === undefined) break;
          const strReg = gprRegOf.get(op.string);
          const strBase = strReg ?? 11;
          if (strReg === undefined)
            emit({ op: "mov", dst: scratch, src: frame(home(op.string)) });
          emit({ op: "xor", dst: eax, src: eax });
          testTwoByte(strBase);
          emit({ op: "setcc", cc: "e", dst: byte(0) });
          define(op.id, "boolean");
          return;
        }
        case "string-from-latin1": {
          if (host === undefined) break;
          const move = host.symbolPrefix + "memmove";
          latin1Range(op.bytes, op.begin, op.limit, nativeArrayLengthOffset);
          // The result home holds begin across the allocation, as in
          // string-slice.
          emit({ op: "mov", dst: frame(home(op.id)), src: r8 });
          emit({ op: "mov", dst: r8, src: imm(1) });
          allocateString(op.id, block, index);
          emit({ op: "mov", dst: context, src: rax });
          // The bytes may have moved at the allocation safepoint.
          emit({ op: "mov", dst: environment, src: frame(home(op.bytes)) });
          emit({ op: "mov", dst: r8, src: frame(home(op.id)) });
          define(op.id, "string");
          emit({ op: "mov", dst: rdx, src: frame(home(op.id) + 8) });
          emit({
            op: "mov",
            dst: environment,
            src: mem(6, nativeArrayDataOffset),
          });
          emit({ op: "add", dst: environment, src: r8 });
          emit({
            op: "lea",
            dst: context,
            src: mem(7, nativeStringDataOffset),
          });
          bytesOperation(move);
          return;
        }
        case "string-from-utf16": {
          if (host === undefined) break;
          const move = host.symbolPrefix + "memmove";
          latin1Range(op.bytes, op.begin, op.limit, nativeArrayLengthOffset);
          emit({ op: "mov", dst: frame(home(op.id)), src: r8 });
          emit({ op: "mov", dst: r8, src: imm(0) });
          allocateString(op.id, block, index);
          emit({ op: "mov", dst: context, src: rax });
          emit({ op: "mov", dst: environment, src: frame(home(op.bytes)) });
          emit({ op: "mov", dst: r8, src: frame(home(op.id)) });
          define(op.id, "string");
          emit({ op: "mov", dst: rdx, src: frame(home(op.id) + 8) });
          emit({
            op: "mov",
            dst: environment,
            src: mem(6, nativeArrayDataOffset),
          });
          emit({ op: "add", dst: r8, src: r8 });
          emit({ op: "add", dst: environment, src: r8 });
          emit({ op: "add", dst: rdx, src: rdx });
          emit({
            op: "lea",
            dst: context,
            src: mem(7, nativeStringDataOffset),
          });
          bytesOperation(move);
          return;
        }
        case "string-ascii-case": {
          if (host === undefined) break;
          const site = fnLabel + ":ascii-case:" + String(op.id);
          const first = op.upper ? 0x61 : 0x41;
          emit({ op: "mov", dst: scratch, src: frame(home(op.string)) });
          emit({ op: "mov", dst: r9d, src: length32(11) });
          emit({ op: "mov", dst: r8, src: mem(11, 0) });
          emit({ op: "shr", dst: r8, count: 48 });
          allocateString(op.id, block, index);
          emit({ op: "mov", dst: context, src: rax });
          // The source may have moved at the allocation safepoint.
          emit({ op: "mov", dst: environment, src: frame(home(op.string)) });
          define(op.id, "string");
          emit({ op: "mov", dst: rdx, src: frame(home(op.id) + 8) });
          // Each unit in [first, first + 26) moves to the other case.
          function units(name: string, width: 8 | 16): void {
            const loop = site + ":" + name,
              keep = loop + ":keep";
            emit({ op: "label", name: loop });
            emit({ op: "test", dst: rdx, src: rdx });
            branch(emit, "e", site + ":done");
            emit({
              op: "movzx",
              dst: eax,
              src: { ...mem(6, nativeStringDataOffset), width },
            });
            emit({ op: "mov", dst: r10, src: rax });
            emit({ op: "sub", dst: r10, src: imm(first) });
            emit({ op: "cmp", dst: r10, src: imm(25) });
            branch(emit, "a", keep);
            emit({ op: "xor", dst: eax, src: imm(0x20) });
            emit({ op: "label", name: keep });
            if (width === 8)
              emit({
                op: "mov",
                dst: { ...mem(7, nativeStringDataOffset), width: 8 },
                src: byte(0),
              });
            else
              emit({
                op: "mov",
                dst: { ...mem(7, nativeStringDataOffset), width: 16 },
                src: { kind: "gpr", width: 16, index: 0 },
              });
            emit({ op: "add", dst: environment, src: imm(width / 8) });
            emit({ op: "add", dst: context, src: imm(width / 8) });
            emit({ op: "sub", dst: rdx, src: imm(1) });
            emit({ op: "jmp", target: label(loop) });
          }
          testTwoByte(6);
          branch(emit, "e", site + ":halfwords");
          units("bytes", 8);
          units("halfwords", 16);
          emit({ op: "label", name: site + ":done" });
          return;
        }
        case "string-copy-latin1": {
          if (host === undefined) break;
          const move = host.symbolPrefix + "memmove";
          const site = fnLabel + ":copy-latin1:" + String(op.id);
          const twoByte = site + ":two-byte",
            narrow = site + ":narrow",
            wide = site + ":wide",
            done = site + ":done";
          latin1Range(op.string, op.begin, op.limit, nativeStringLengthOffset);
          // offset <= bytes.length and count <= bytes.length - offset.
          exactInteger(emit, frame(home(op.offset)), r10, trapLabel);
          emit({ op: "mov", dst: context, src: frame(home(op.bytes)) });
          emit({
            op: "mov",
            dst: eax,
            src: { ...mem(7, nativeArrayLengthOffset), width: 32 },
          });
          emit({ op: "cmp", dst: r10, src: rax });
          branch(emit, "a", trapLabel);
          emit({ op: "sub", dst: rax, src: r10 });
          emit({ op: "cmp", dst: r9, src: rax });
          branch(emit, "a", trapLabel);
          emit({ op: "mov", dst: context, src: mem(7, nativeArrayDataOffset) });
          emit({ op: "add", dst: context, src: r10 });
          // The count is the result; its home holds it across the copy.
          emit({ op: "mov", dst: frame(home(op.id)), src: r9 });
          emit({ op: "mov", dst: rdx, src: r9 });
          testTwoByte(11);
          branch(emit, "e", twoByte);
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: 8,
                scale: 1,
                disp: nativeStringDataOffset,
              },
            },
          });
          bytesOperation(move);
          emit({ op: "mov", dst: rax, src: frame(home(op.id)) });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: twoByte });
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: 8,
                scale: 2,
                disp: nativeStringDataOffset,
              },
            },
          });
          emit({ op: "label", name: narrow });
          emit({ op: "test", dst: rdx, src: rdx });
          branch(emit, "e", site + ":narrowed");
          emit({ op: "movzx", dst: eax, src: { ...mem(6, 0), width: 16 } });
          emit({ op: "cmp", dst: eax, src: imm(0xff) });
          branch(emit, "a", wide);
          emit({ op: "mov", dst: { ...mem(7, 0), width: 8 }, src: byte(0) });
          emit({ op: "add", dst: environment, src: imm(2) });
          emit({ op: "add", dst: context, src: imm(1) });
          emit({ op: "sub", dst: rdx, src: imm(1) });
          emit({ op: "jmp", target: label(narrow) });
          emit({ op: "label", name: site + ":narrowed" });
          emit({ op: "mov", dst: rax, src: frame(home(op.id)) });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: wide });
          emit({ op: "mov", dst: rax, src: imm(-1) });
          emit({ op: "label", name: done });
          numberBits();
          define(op.id, "number");
          return;
        }
        case "string-ascii-prefix": {
          if (host === undefined) break;
          const site = fnLabel + ":ascii-prefix:" + String(op.id);
          const twoByte = site + ":two-byte",
            done = site + ":done";
          latin1Range(op.string, op.begin, op.limit, nativeStringLengthOffset);
          emit({ op: "mov", dst: rdx, src: r9 });
          emit({ op: "mov", dst: frame(home(op.id)), src: r8 });
          testTwoByte(11);
          branch(emit, "e", twoByte);
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: 8,
                scale: 1,
                disp: nativeStringDataOffset,
              },
            },
          });
          asciiPrefix(site + ":one", 1);
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: twoByte });
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: 8,
                scale: 2,
                disp: nativeStringDataOffset,
              },
            },
          });
          asciiPrefix(site + ":two", 2);
          emit({ op: "label", name: done });
          emit({ op: "add", dst: rax, src: frame(home(op.id)) });
          numberBits();
          define(op.id, "number");
          return;
        }
        case "string-utf8-length": {
          if (host === undefined) break;
          const site = fnLabel + ":utf8-length:" + String(op.id);
          latin1Range(op.string, op.begin, op.limit, nativeStringLengthOffset);
          emit({ op: "mov", dst: rdx, src: r9 });
          testTwoByte(11);
          branch(emit, "e", site + ":two-byte");
          emit({ op: "lea", dst: environment, src: unitAddress(1) });
          utf8Length(site + ":one", 1);
          jump(site + ":done");
          emit({ op: "label", name: site + ":two-byte" });
          emit({ op: "lea", dst: environment, src: unitAddress(2) });
          utf8Length(site + ":two", 2);
          emit({ op: "label", name: site + ":done" });
          numberBits();
          define(op.id, "number");
          return;
        }
        case "string-write-utf8": {
          if (host === undefined) break;
          const site = fnLabel + ":write-utf8:" + String(op.id);
          latin1Range(op.string, op.begin, op.limit, nativeStringLengthOffset);
          // offset <= bytes.length; the capacity is the rest.
          exactInteger(emit, frame(home(op.offset)), r10, trapLabel);
          emit({ op: "mov", dst: rdx, src: r9 });
          emit({ op: "mov", dst: context, src: frame(home(op.bytes)) });
          emit({
            op: "mov",
            dst: eax,
            src: { ...mem(7, nativeArrayLengthOffset), width: 32 },
          });
          emit({ op: "cmp", dst: r10, src: rax });
          branch(emit, "a", trapLabel);
          emit({ op: "sub", dst: rax, src: r10 });
          emit({ op: "mov", dst: r9, src: rax });
          emit({ op: "mov", dst: context, src: mem(7, nativeArrayDataOffset) });
          emit({ op: "add", dst: context, src: r10 });
          testTwoByte(11);
          branch(emit, "e", site + ":two-byte");
          emit({ op: "lea", dst: environment, src: unitAddress(1) });
          utf8Write(site + ":one", 1);
          jump(site + ":done");
          emit({ op: "label", name: site + ":two-byte" });
          emit({ op: "lea", dst: environment, src: unitAddress(2) });
          utf8Write(site + ":two", 2);
          emit({ op: "label", name: site + ":done" });
          if (op.written === true) {
            exactInteger(emit, frame(home(op.offset)), r10, trapLabel);
            emit({ op: "mov", dst: context, src: frame(home(op.bytes)) });
            emit({
              op: "mov",
              dst: eax,
              src: { ...mem(7, nativeArrayLengthOffset), width: 32 },
            });
            emit({ op: "sub", dst: rax, src: r10 });
            emit({ op: "sub", dst: rax, src: r9 });
          } else {
            emit({ op: "mov", dst: rax, src: r8 });
          }
          numberBits();
          define(op.id, "number");
          return;
        }
        case "string-from-utf8": {
          if (host === undefined) break;
          const site = fnLabel + ":from-utf8:" + String(op.id);
          latin1Range(op.bytes, op.begin, op.limit, nativeArrayLengthOffset);
          // The result home holds begin (low half) and the valid prefix's
          // bytes (high half) across the allocation, as in string-slice.
          emit({ op: "mov", dst: frame(home(op.id)), src: r8 });
          emit({ op: "mov", dst: rdx, src: r9 });
          emit({
            op: "mov",
            dst: environment,
            src: mem(11, nativeArrayDataOffset),
          });
          emit({ op: "add", dst: environment, src: r8 });
          utf8Measure(site + ":measure");
          if (op.whole === true) {
            // Bytes left after the prefix: the empty string.
            emit({ op: "test", dst: rdx, src: rdx });
            branch(emit, "e", site + ":whole");
            emit({ op: "xor", dst: word(9), src: word(9) });
            emit({ op: "xor", dst: r10d, src: r10d });
            emit({ op: "mov", dst: r8, src: imm(1) });
            emit({ op: "label", name: site + ":whole" });
          }
          emit({ op: "shl", dst: r10, count: 32 });
          emit({ op: "mov", dst: rax, src: frame(home(op.id)) });
          emit({ op: "or", dst: rax, src: r10 });
          emit({ op: "mov", dst: frame(home(op.id)), src: rax });
          allocateString(op.id, block, index);
          emit({ op: "mov", dst: context, src: rax });
          emit({ op: "mov", dst: r10, src: frame(home(op.id)) });
          define(op.id, "string");
          emit({ op: "mov", dst: rdx, src: r10 });
          emit({ op: "shr", dst: rdx, count: 32 });
          emit({ op: "mov", dst: r10d, src: r10d });
          // The bytes may have moved at the allocation safepoint.
          emit({ op: "mov", dst: environment, src: frame(home(op.bytes)) });
          emit({
            op: "mov",
            dst: environment,
            src: mem(6, nativeArrayDataOffset),
          });
          emit({ op: "add", dst: environment, src: r10 });
          emit({ op: "mov", dst: r9, src: frame(home(op.id) + 8) });
          testTwoByte(7);
          emit({
            op: "lea",
            dst: context,
            src: mem(7, nativeStringDataOffset),
          });
          branch(emit, "e", site + ":two-byte");
          utf8Decode(site + ":one", 1);
          jump(site + ":done");
          emit({ op: "label", name: site + ":two-byte" });
          utf8Decode(site + ":two", 2);
          emit({ op: "label", name: site + ":done" });
          return;
        }
        case "string-flat":
          if (host === undefined) break;
          // 1 unless the sliced kind flag is set (never on x86-64, which
          // copies every slice; the test keeps one contract).
          loadGpr(scratch, op.string);
          emit({ op: "mov", dst: rax, src: mem(11, 0) });
          emit({ op: "shr", dst: rax, count: nativeHeaderFlagsShift + 1 });
          emit({ op: "and", dst: rax, src: imm(1) });
          emit({ op: "xor", dst: rax, src: imm(1) });
          numberBits();
          define(op.id, "number");
          return;
        case "string-flatten-into": {
          if (host === undefined) break;
          const move = host.symbolPrefix + "memmove";
          const site = fnLabel + ":flatten:" + String(op.id);
          const invalid = site + ":invalid",
            flat = site + ":flat",
            sized = site + ":sized",
            done = site + ":done";
          // R8 address and R9 byteLength: exact integers, a nonzero
          // 8-byte-aligned address and an end below 2^53 (else -1).
          exactInteger(emit, frame(home(op.address)), r8, invalid);
          exactInteger(emit, frame(home(op.byteLength)), r9, invalid);
          emit({ op: "test", dst: r8, src: r8 });
          branch(emit, "le", invalid);
          emit({ op: "test", dst: r8, src: imm(7) });
          branch(emit, "ne", invalid);
          emit({ op: "test", dst: r9, src: r9 });
          branch(emit, "l", invalid);
          emit({ op: "mov", dst: r10, src: r8 });
          emit({ op: "add", dst: r10, src: r9 });
          emit({ op: "shr", dst: r10, count: 53 });
          branch(emit, "ne", invalid);
          // RAX the flat header, RDX the length, RSI the units (a slice's
          // parent's, from its start).
          emit({ op: "mov", dst: scratch, src: frame(home(op.string)) });
          emit({ op: "mov", dst: rax, src: mem(11, 0) });
          emit({
            op: "mov",
            dst: edx,
            src: length32(11),
          });
          emit({
            op: "lea",
            dst: environment,
            src: mem(11, nativeStringDataOffset),
          });
          emit({ op: "mov", dst: r10, src: rax });
          emit({ op: "shr", dst: r10, count: nativeHeaderFlagsShift + 1 });
          emit({ op: "and", dst: r10, src: imm(1) });
          branch(emit, "e", flat);
          emit({
            op: "mov",
            dst: r10,
            src: mem(11, nativeStringSlicedStartOffset),
          });
          emit({
            op: "mov",
            dst: environment,
            src: mem(11, nativeStringParentOffset),
          });
          emit({
            op: "lea",
            dst: environment,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 6,
                index: 10,
                scale: 1,
                disp: nativeStringDataOffset,
              },
            },
          });
          emit({ op: "mov", dst: r10, src: imm(1) });
          emit({ op: "shl", dst: r10, count: nativeHeaderFlagsShift + 1 });
          emit({ op: "sub", dst: rax, src: r10 });
          emit({ op: "label", name: flat });
          // R11 the data bytes, R10 the extent align8(16 + max(bytes, 8))
          // (nativeFlatStringExtent).
          emit({ op: "mov", dst: scratch, src: rdx });
          emit({ op: "mov", dst: r10, src: rax });
          emit({ op: "shr", dst: r10, count: nativeHeaderFlagsShift });
          emit({ op: "and", dst: r10, src: imm(1) });
          branch(emit, "ne", sized);
          emit({ op: "add", dst: scratch, src: scratch });
          emit({ op: "label", name: sized });
          emit({ op: "mov", dst: r10, src: scratch });
          emit({ op: "cmp", dst: r10, src: imm(nativeStringMinimumDataBytes) });
          branch(emit, "ae", site + ":minimum");
          emit({ op: "mov", dst: r10, src: imm(nativeStringMinimumDataBytes) });
          emit({ op: "label", name: site + ":minimum" });
          emit({ op: "add", dst: r10, src: imm(nativeStringDataOffset + 7) });
          emit({ op: "and", dst: r10, src: imm(-8) });
          emit({ op: "cmp", dst: r10, src: r9 });
          branch(emit, "a", invalid);
          // The last two words first (padding, at most 15 bytes, stays
          // zero), then the header and length, then the units.
          const padding = (disp: number): Memory<64> => ({
            kind: "mem",
            width: 64,
            address: { kind: "base", base: 8, index: 10, scale: 1, disp },
          });
          emit({ op: "mov", dst: padding(-8), src: imm(0) });
          emit({ op: "mov", dst: padding(-16), src: imm(0) });
          emit({ op: "mov", dst: mem(8, 0), src: rax });
          emit({ op: "mov", dst: mem(8, nativeStringLengthOffset), src: rdx });
          // The extent is the result; its home holds it across the copy.
          emit({ op: "mov", dst: frame(home(op.id)), src: r10 });
          emit({
            op: "lea",
            dst: context,
            src: mem(8, nativeStringDataOffset),
          });
          emit({ op: "mov", dst: rdx, src: scratch });
          bytesOperation(move);
          emit({ op: "mov", dst: rax, src: frame(home(op.id)) });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: invalid });
          emit({ op: "mov", dst: rax, src: imm(-1) });
          emit({ op: "label", name: done });
          numberBits();
          define(op.id, "number");
          return;
        }
        case "bytes-ascii-prefix": {
          if (host === undefined) break;
          const site = fnLabel + ":bytes-ascii-prefix:" + String(op.id);
          latin1Range(op.bytes, op.begin, op.limit, nativeArrayLengthOffset);
          emit({ op: "mov", dst: rdx, src: r9 });
          emit({ op: "mov", dst: frame(home(op.id)), src: r8 });
          emit({
            op: "mov",
            dst: environment,
            src: mem(11, nativeArrayDataOffset),
          });
          emit({ op: "add", dst: environment, src: r8 });
          asciiPrefix(site, 1);
          emit({ op: "add", dst: rax, src: frame(home(op.id)) });
          numberBits();
          define(op.id, "number");
          return;
        }
        case "string-literal":
          if (host === undefined) break;
          if (elidedStringLiterals.has(op.id)) {
            types.set(op.id, "string");
            return;
          }
          emit({ op: "lea", dst: rax, src: literal(op.value) });
          define(op.id, "string");
          return;
        // The number-string cache holds nothing on x86-64: every lookup
        // misses ("") and stores are dropped, as in the portable bodies.
        case "number-string-cached":
          if (host === undefined) break;
          emit({ op: "lea", dst: rax, src: literal("") });
          define(op.id, "string");
          return;
        case "number-string-cache":
          if (host === undefined) break;
          return;
        // The string-split cache holds nothing on x86-64: every lookup misses
        // (none) and stores are dropped.
        case "string-split-cached":
          if (host === undefined) break;
          emit({ op: "mov", dst: rax, src: imm(0) });
          define(op.id, "optional-reference");
          return;
        case "string-split-cache":
          if (host === undefined) break;
          return;
        case "gc-epoch": {
          emit({ op: "xor", dst: eax, src: eax });
          if (host !== undefined) {
            const done = fnLabel + ":gc-epoch:" + String(op.id);
            emit({
              op: "mov",
              dst: scratch,
              src: mem(3, allocationStateOffset),
            });
            emit({ op: "test", dst: scratch, src: scratch });
            branch(emit, "e", done);
            emit({
              op: "mov",
              dst: eax,
              src: { ...mem(11, nativeGcEpochWord * 4), width: 32 },
            });
            emit({ op: "label", name: done });
          }
          numberBits();
          define(op.id, "number");
          return;
        }
        case "reference-hash": {
          const valueType = types.get(op.value);
          if (valueType === "general") {
            const done = fnLabel + ":ref-hash:" + String(op.id);
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "cmp", dst: frame(home(op.value)), src: imm(5) });
            branch(emit, "ne", done);
            emit({ op: "mov", dst: rax, src: frame(home(op.value) + 8) });
            emit({ op: "mov", dst: scratch, src: rax });
            emit({ op: "shr", dst: rax, count: 3 });
            emit({ op: "shr", dst: scratch, count: 21 });
            emit({ op: "xor", dst: eax, src: r11d });
            emit({ op: "label", name: done });
          } else {
            emit({ op: "mov", dst: rax, src: frame(home(op.value)) });
            emit({ op: "mov", dst: scratch, src: rax });
            emit({ op: "shr", dst: rax, count: 3 });
            emit({ op: "shr", dst: scratch, count: 21 });
            emit({ op: "xor", dst: eax, src: r11d });
          }
          numberBits();
          define(op.id, "number");
          return;
        }
        // A string's index field (nativeStringIndexFieldOffset): bit 0 set
        // when an array index is cached in the bits above.
        case "string-index-cached": {
          if (host === undefined) break;
          const site = fnLabel + ":index-cached:" + String(op.id),
            none = site + ":none",
            done = site + ":done";
          loadGpr(scratch, op.string);
          emit({ op: "mov", dst: eax, src: indexField32(11) });
          emit({ op: "test", dst: rax, src: imm(1) });
          branch(emit, "e", none);
          emit({ op: "shr", dst: eax, count: 1 });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: none });
          emit({ op: "mov", dst: rax, src: imm(-1) });
          emit({ op: "label", name: done });
          numberBits();
          define(op.id, "number");
          return;
        }
        // Only an unset field is written (pool literals are read-only and
        // carry theirs), by one 32-bit store of (value << 1) | 1.
        case "string-index-cache": {
          if (host === undefined) break;
          const set = fnLabel + ":index-cache:" + String(instructionCount);
          loadGpr(scratch, op.string);
          emit({ op: "mov", dst: eax, src: indexField32(11) });
          emit({ op: "test", dst: rax, src: rax });
          branch(emit, "ne", set);
          exactInteger(emit, frame(home(op.value)), r10, trapLabel);
          emit({ op: "add", dst: r10, src: r10 });
          emit({ op: "add", dst: r10, src: imm(1) });
          emit({ op: "mov", dst: indexField32(11), src: r10d });
          emit({ op: "label", name: set });
          return;
        }
        // Cached 20-bit UTF-16 code-unit string hash at offset 12:
        // even nonzero `(hash << 1)` hits immediately; otherwise compute
        // across one-byte / two-byte / sliced representations and lazily
        // cache when the offset-12 field was 0 (preserving cached array
        // indices and read-only pool literals). Uses rax/rcx/rdx/r8..r11 only.
        case "string-hash": {
          if (host === undefined) break;
          const site = fnLabel + ":string-hash:" + String(op.id),
            slow = site + ":slow",
            flat = site + ":flat",
            oneLoop = site + ":one",
            twoByte = site + ":two",
            twoLoop = site + ":two-loop",
            fold = site + ":fold",
            nonzero = site + ":nonzero",
            done = site + ":done",
            rcx = gpr(1),
            ecx = word(1);
          loadGpr(scratch, op.string);
          emit({ op: "mov", dst: eax, src: indexField32(11) });
          emit({ op: "test", dst: eax, src: eax });
          branch(emit, "e", slow);
          emit({ op: "test", dst: eax, src: imm(1) });
          branch(emit, "ne", slow);
          emit({ op: "shr", dst: eax, count: 1 });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: slow });
          emit({ op: "mov", dst: r9d, src: eax });
          emit({ op: "mov", dst: edx, src: length32(11) });
          emit({ op: "mov", dst: r8, src: mem(11, 0) });
          emit({
            op: "lea",
            dst: r10,
            src: mem(11, nativeStringDataOffset),
          });
          // Resolve sliced strings to parent + start + dataOffset.
          emit({ op: "mov", dst: rcx, src: r8 });
          emit({ op: "shr", dst: rcx, count: nativeHeaderFlagsShift + 1 });
          emit({ op: "and", dst: rcx, src: imm(1) });
          branch(emit, "e", flat);
          emit({
            op: "mov",
            dst: rcx,
            src: mem(11, nativeStringSlicedStartOffset),
          });
          emit({
            op: "mov",
            dst: r10,
            src: mem(11, nativeStringParentOffset),
          });
          emit({
            op: "lea",
            dst: r10,
            src: {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 10,
                index: 1,
                scale: 1,
                disp: nativeStringDataOffset,
              },
            },
          });
          emit({ op: "label", name: flat });
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "test", dst: rdx, src: rdx });
          branch(emit, "e", fold);
          emit({ op: "mov", dst: rcx, src: r8 });
          emit({ op: "shr", dst: rcx, count: nativeHeaderFlagsShift });
          emit({ op: "and", dst: rcx, src: imm(1) });
          branch(emit, "e", twoByte);
          emit({ op: "label", name: oneLoop });
          emit({
            op: "movzx",
            dst: ecx,
            src: { ...mem(10, 0), width: 8 },
          });
          emit({ op: "mov", dst: r8d, src: eax });
          emit({ op: "shl", dst: eax, count: 5 });
          emit({ op: "sub", dst: eax, src: r8d });
          emit({ op: "add", dst: eax, src: ecx });
          emit({ op: "add", dst: r10, src: imm(1) });
          emit({ op: "sub", dst: rdx, src: imm(1) });
          branch(emit, "ne", oneLoop);
          emit({ op: "jmp", target: label(fold) });
          emit({ op: "label", name: twoByte });
          emit({ op: "label", name: twoLoop });
          emit({
            op: "movzx",
            dst: ecx,
            src: { ...mem(10, 0), width: 16 },
          });
          emit({ op: "mov", dst: r8d, src: eax });
          emit({ op: "shl", dst: eax, count: 5 });
          emit({ op: "sub", dst: eax, src: r8d });
          emit({ op: "add", dst: eax, src: ecx });
          emit({ op: "add", dst: r10, src: imm(2) });
          emit({ op: "sub", dst: rdx, src: imm(1) });
          branch(emit, "ne", twoLoop);
          emit({ op: "label", name: fold });
          emit({ op: "mov", dst: ecx, src: eax });
          emit({ op: "shr", dst: ecx, count: 20 });
          emit({ op: "xor", dst: eax, src: ecx });
          emit({ op: "and", dst: eax, src: imm(nativeStringHashMask) });
          emit({ op: "test", dst: eax, src: eax });
          branch(emit, "ne", nonzero);
          emit({ op: "mov", dst: eax, src: imm(1) });
          emit({ op: "label", name: nonzero });
          emit({ op: "test", dst: r9d, src: r9d });
          branch(emit, "ne", done);
          emit({ op: "mov", dst: ecx, src: eax });
          emit({ op: "add", dst: ecx, src: ecx });
          emit({ op: "mov", dst: indexField32(11), src: ecx });
          emit({ op: "label", name: done });
          defineIntFromRax(op.id);
          return;
        }
        case "string-length": {
          if (host === undefined) break;
          const strReg = gprRegOf.get(op.string);
          if (strReg !== undefined) {
            emit({ op: "mov", dst: eax, src: length32(strReg) });
          } else {
            emit({ op: "mov", dst: scratch, src: frame(home(op.string)) });
            emit({ op: "mov", dst: eax, src: length32(11) });
          }
          defineIntFromRax(op.id);
          return;
        }
        case "string-code-unit": {
          if (host === undefined) break;
          const site = fnLabel + ":code-unit:" + String(op.id);
          const ordered = site + ":ordered";
          const ready = site + ":ready";
          const invalid = site + ":invalid";
          const done = site + ":done";
          let idxReg = intRegOf.get(op.index);
          if (idxReg === undefined) {
            const idxOp = floatOperand(op.index);
            if (op.inBounds !== true) {
              if (idxOp.kind === "xmm") {
                emit({ op: "ucomisd", dst: idxOp, src: idxOp });
              } else {
                emit({ op: "movsd", dst: x0, src: idxOp });
                emit({ op: "ucomisd", dst: x0, src: x0 });
              }
              branch(emit, "np", ordered);
              emit({ op: "xor", dst: word(9), src: word(9) });
              emit({ op: "jmp", target: label(ready) });
              emit({ op: "label", name: ordered });
              emit({
                op: "cvttsd2si",
                dst: r9,
                src: idxOp.kind === "xmm" ? idxOp : x0,
              });
              emit({ op: "label", name: ready });
            } else {
              emit({ op: "cvttsd2si", dst: r9, src: idxOp });
            }
            idxReg = 9;
          }
          const strReg = gprRegOf.get(op.string);
          const strBase = strReg ?? 11;
          if (strReg === undefined)
            emit({ op: "mov", dst: scratch, src: frame(home(op.string)) });
          if (op.inBounds !== true) {
            // The indefinite integer for overflow and Infinity is unsigned out of range.
            emit({ op: "mov", dst: eax, src: length32(strBase) });
            emit({ op: "cmp", dst: gpr(idxReg), src: rax });
            branch(emit, "ae", invalid);
          }
          // A halfword, or a byte from a one-byte string (only the one
          // the kind allows when versionStringLoops knows it).
          const oneByte = site + ":one-byte",
            loaded = site + ":loaded",
            unitKind = op.unitKind;
          if (unitKind === undefined) {
            testTwoByte(strBase);
            branch(emit, "ne", oneByte);
          }
          if (unitKind !== "one-byte") {
            emit({
              op: "movzx",
              dst: eax,
              src: {
                kind: "mem",
                width: 16,
                address: {
                  kind: "base",
                  base: strBase,
                  index: idxReg,
                  scale: 2,
                  disp: nativeStringDataOffset,
                },
              },
            });
            if (unitKind === undefined)
              emit({ op: "jmp", target: label(loaded) });
          }
          emit({ op: "label", name: oneByte });
          if (unitKind !== "two-byte")
            emit({
              op: "movzx",
              dst: eax,
              src: {
                kind: "mem",
                width: 8,
                address: {
                  kind: "base",
                  base: strBase,
                  index: idxReg,
                  scale: 1,
                  disp: nativeStringDataOffset,
                },
              },
            });
          emit({ op: "label", name: loaded });
          if (op.inBounds === true) {
            defineIntFromRax(op.id);
            return;
          }
          numberBits();
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: invalid });
          emit({ op: "mov", dst: rax, src: bits(0, 0x7ff80000) });
          emit({ op: "label", name: done });
          define(op.id, "number");
          return;
        }
        case "record-new":
          if (host === undefined) break;
          constructRecord(op, block, index);
          return;
        case "record-read": {
          const field = recordField(op.record, op.field);
          const objReg = gprRegOf.get(op.object);
          const objBase = objReg ?? 9;
          if (objReg === undefined)
            emit({ op: "mov", dst: r9, src: frame(home(op.object)) });
          const dstX = targetXmmReg(op.id);
          if (dstX !== undefined) {
            emit({
              op: "movsd",
              dst: xmm(dstX),
              src: mem(objBase, field.offset),
            });
            types.set(op.id, field.type);
            return;
          }
          const dstG = targetGprReg(op.id);
          if (dstG !== undefined) {
            emit({
              op: "mov",
              dst: gpr(dstG),
              src: mem(objBase, field.offset),
            });
            types.set(op.id, field.type);
            return;
          }
          if (objReg !== undefined)
            emit({ op: "mov", dst: r9, src: gpr(objReg) });
          transferField(field, home(op.id), true);
          types.set(op.id, field.type);
          return;
        }
        case "record-slot-read": {
          const field = recordField(op.record, op.field);
          // The index must be an integer in [0, count).
          loadExactIntIndex(op.index, r9, trapLabel);
          emit({ op: "cmp", dst: r9, src: imm(op.count) });
          branch(emit, "ae", trapLabel);
          emit({
            op: "shl",
            dst: r9,
            count: scalarByteLength(field.type) === 16 ? 4 : 3,
          });
          emit({ op: "add", dst: r9, src: gprOperand(op.object) });
          transferField(field, home(op.id), true);
          types.set(op.id, field.type);
          return;
        }
        case "record-slot-write": {
          const field = recordField(op.record, op.field);
          loadExactIntIndex(op.index, r9, trapLabel);
          emit({ op: "cmp", dst: r9, src: imm(op.count) });
          branch(emit, "ae", trapLabel);
          emit({
            op: "shl",
            dst: r9,
            count: scalarByteLength(field.type) === 16 ? 4 : 3,
          });
          emit({ op: "add", dst: r9, src: gprOperand(op.object) });
          transferField(field, home(op.value), false);
          if (
            field.type !== "number" &&
            field.type !== "boolean" &&
            (barrierElision === undefined ||
              !barrierElision.skipInstruction.has(op))
          ) {
            loadGpr(r9, op.object);
            remember();
          }
          return;
        }
        case "property-load":
        case "property-store": {
          // See the AArch64 emission: the receiver's first word against the
          // site's shape, then the value at the site's raw word index.
          const shape = recordField(op.record, 0);
          const site = fnLabel + ":" + op.kind + ":" + String(op.id);
          const fusedMiss =
            currentFusion !== undefined && currentFusion.access === op.id
              ? currentFusion.miss
              : undefined;
          const missed =
            fusedMiss !== undefined
              ? blockLabel(fn.id, fusedMiss)
              : site + ":miss";
          const done = site + ":done",
            hit = site + ":hit";
          const tagKnown = knownObjectTag?.has(op.id) === true;
          if (op.kind === "property-load") {
            const inherited = op.inherited,
              stride = inherited ? 3 : 2,
              loadValue = site + ":load";
            emit({ op: "mov", dst: gpr(10), src: frame(home(op.site)) });
            if (tagKnown) {
              emit({ op: "mov", dst: r9, src: frame(home(op.object) + 8) });
              emit({ op: "mov", dst: rax, src: mem(9, shape.offset) });
              if (inherited) {
                const epoch = recordField(
                    op.siteRecord,
                    op.siteField + op.entries * 3,
                  ),
                  epochRecord = recordField(
                    op.siteRecord,
                    op.siteField + op.entries * 3 + 1,
                  ),
                  current = recordField(op.epochRecord, op.epochField);
                emit({
                  op: "mov",
                  dst: scratch,
                  src: mem(10, epochRecord.offset),
                });
                emit({
                  op: "mov",
                  dst: scratch,
                  src: mem(11, current.offset),
                });
                emit({ op: "cmp", dst: scratch, src: mem(10, epoch.offset) });
                branch(emit, "ne", missed);
              }
            } else {
              emit({ op: "cmp", dst: frame(home(op.object)), src: imm(5) });
              if (inherited) {
                const isObject = site + ":obj",
                  shapeReady = site + ":shape";
                const epoch = recordField(
                    op.siteRecord,
                    op.siteField + op.entries * 3,
                  ),
                  epochRecord = recordField(
                    op.siteRecord,
                    op.siteField + op.entries * 3 + 1,
                  ),
                  stringShape = recordField(
                    op.siteRecord,
                    op.siteField + op.entries * 3 + 2,
                  ),
                  current = recordField(op.epochRecord, op.epochField);
                branch(emit, "e", isObject);
                emit({ op: "cmp", dst: frame(home(op.object)), src: imm(3) });
                branch(emit, "ne", missed);
                emit({ op: "mov", dst: rax, src: mem(10, stringShape.offset) });
                emit({ op: "jmp", target: label(shapeReady) });
                emit({ op: "label", name: isObject });
                emit({ op: "mov", dst: r9, src: frame(home(op.object) + 8) });
                emit({ op: "mov", dst: rax, src: mem(9, shape.offset) });
                emit({ op: "label", name: shapeReady });
                // Direct inherited values are current while the epoch they were
                // found under is the epoch record's value.
                emit({
                  op: "mov",
                  dst: scratch,
                  src: mem(10, epochRecord.offset),
                });
                emit({
                  op: "mov",
                  dst: scratch,
                  src: mem(11, current.offset),
                });
                emit({ op: "cmp", dst: scratch, src: mem(10, epoch.offset) });
                branch(emit, "ne", missed);
              } else {
                branch(emit, "ne", missed);
                emit({ op: "mov", dst: r9, src: frame(home(op.object) + 8) });
                emit({ op: "mov", dst: rax, src: mem(9, shape.offset) });
              }
            }
            // Every entry but the last branches to its own hit tail, which
            // loads the word index into rax (and the direct inherited value
            // address into r11).
            for (let entry = 0; entry < op.entries; entry++) {
              const first = op.siteField + entry * stride,
                entryShape = recordField(op.siteRecord, first);
              emit({ op: "cmp", dst: rax, src: mem(10, entryShape.offset) });
              const last = entry === op.entries - 1;
              const matched = site + ":entry" + String(entry);
              branch(emit, last ? "ne" : "e", last ? missed : matched);
            }
            const lastEntry = op.siteField + (op.entries - 1) * stride;
            if (inherited)
              emit({
                op: "lea",
                dst: scratch,
                src: mem(10, recordField(op.siteRecord, lastEntry + 2).offset),
              });
            emit({
              op: "mov",
              dst: rax,
              src: mem(10, recordField(op.siteRecord, lastEntry + 1).offset),
            });
            if (op.entries > 1) emit({ op: "jmp", target: label(hit) });
            for (let entry = 0; entry < op.entries - 1; entry++) {
              const first = op.siteField + entry * stride;
              emit({ op: "label", name: site + ":entry" + String(entry) });
              if (inherited)
                emit({
                  op: "lea",
                  dst: scratch,
                  src: mem(10, recordField(op.siteRecord, first + 2).offset),
                });
              emit({
                op: "mov",
                dst: rax,
                src: mem(10, recordField(op.siteRecord, first + 1).offset),
              });
              if (entry < op.entries - 2)
                emit({ op: "jmp", target: label(hit) });
            }
            if (op.entries > 1) emit({ op: "label", name: hit });
            const spillFieldIndex = op.spillField,
              spillRecordIndex = op.spillRecord;
            const hasSpill =
              spillFieldIndex !== undefined && spillRecordIndex !== undefined;
            const spillLabel = site + ":spill";
            if (hasSpill || inherited) emit({ op: "test", dst: rax, src: rax });
            if (hasSpill) branch(emit, "s", spillLabel);
            if (inherited) branch(emit, "e", loadValue);
            emit({
              op: "lea",
              dst: scratch,
              src: {
                kind: "mem",
                width: 64,
                address: { kind: "base", base: 9, index: 0, scale: 8, disp: 0 },
              },
            });
            if (
              spillFieldIndex !== undefined &&
              spillRecordIndex !== undefined
            ) {
              const spillOwnerFieldIndex = op.spillOwnerField,
                spillOwnerRecordIndex = op.spillOwnerRecord;
              const spillOwnerField =
                spillOwnerFieldIndex === undefined
                  ? undefined
                  : recordField(op.record, spillOwnerFieldIndex);
              const spillField = recordField(
                  spillOwnerRecordIndex ?? op.record,
                  spillFieldIndex,
                ),
                spillNext = recordField(spillRecordIndex, 0),
                spillLoop = site + ":spillLoop",
                spillDone = site + ":spillDone";
              emit({ op: "jmp", target: label(loadValue) });
              emit({ op: "label", name: spillLabel });
              if (spillOwnerField !== undefined)
                emit({
                  op: "mov",
                  dst: r9,
                  src: mem(9, spillOwnerField.offset),
                });
              emit({ op: "mov", dst: r9, src: mem(9, spillField.offset) });
              emit({ op: "mov", dst: scratch, src: rax });
              emit({ op: "shr", dst: scratch, count: 16 });
              emit({ op: "and", dst: scratch, src: imm(0xffff) });
              emit({ op: "test", dst: scratch, src: scratch });
              branch(emit, "e", spillDone);
              emit({ op: "label", name: spillLoop });
              emit({ op: "mov", dst: r9, src: mem(9, spillNext.offset) });
              emit({ op: "dec", dst: scratch });
              branch(emit, "ne", spillLoop);
              emit({ op: "label", name: spillDone });
              emit({ op: "and", dst: rax, src: imm(0xffff) });
              emit({
                op: "lea",
                dst: scratch,
                src: {
                  kind: "mem",
                  width: 64,
                  address: {
                    kind: "base",
                    base: 9,
                    index: 0,
                    scale: 8,
                    disp: 0,
                  },
                },
              });
            }
            emit({ op: "label", name: loadValue });
            emit({ op: "mov", dst: gpr(10), src: mem(11, 8) });
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: gpr(10) });
            emit({ op: "mov", dst: rax, src: mem(11, 0) });
            if (fusedMiss === undefined) {
              emit({ op: "jmp", target: label(done) });
              emit({ op: "label", name: missed });
              // The absent value: undefined's tag with payload 1.
              emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(1) });
              emit({ op: "xor", dst: eax, src: eax });
              emit({ op: "label", name: done });
            }
            define(op.id, "general");
            return;
          }
          if (!tagKnown) {
            emit({ op: "cmp", dst: frame(home(op.object)), src: imm(5) });
            branch(emit, "ne", missed);
          }
          emit({ op: "mov", dst: r9, src: frame(home(op.object) + 8) });
          emit({ op: "mov", dst: gpr(10), src: frame(home(op.site)) });
          const storeEntries = op.entries ?? 1;
          const epochRecord = recordField(
              op.siteRecord,
              op.siteField + storeEntries * 4,
            ),
            current = recordField(op.epochRecord, op.epochField);
          emit({ op: "mov", dst: rax, src: mem(9, shape.offset) });
          for (let entry = 0; entry < storeEntries; entry++) {
            const entryShape = recordField(
              op.siteRecord,
              op.siteField + entry * 4,
            );
            emit({ op: "cmp", dst: rax, src: mem(10, entryShape.offset) });
            if (entry === storeEntries - 1) {
              branch(emit, "ne", missed);
            } else {
              branch(emit, "e", site + ":se" + String(entry));
            }
          }
          const lastStore = op.siteField + (storeEntries - 1) * 4;
          emit({
            op: "mov",
            dst: scratch,
            src: mem(10, recordField(op.siteRecord, lastStore + 2).offset),
          });
          emit({
            op: "mov",
            dst: rdx,
            src: mem(10, recordField(op.siteRecord, lastStore + 3).offset),
          });
          emit({
            op: "mov",
            dst: rax,
            src: mem(10, recordField(op.siteRecord, lastStore + 1).offset),
          });
          if (storeEntries > 1) emit({ op: "jmp", target: label(hit) });
          for (let entry = 0; entry < storeEntries - 1; entry++) {
            const first = op.siteField + entry * 4;
            emit({ op: "label", name: site + ":se" + String(entry) });
            emit({
              op: "mov",
              dst: scratch,
              src: mem(10, recordField(op.siteRecord, first + 2).offset),
            });
            emit({
              op: "mov",
              dst: rdx,
              src: mem(10, recordField(op.siteRecord, first + 3).offset),
            });
            emit({
              op: "mov",
              dst: rax,
              src: mem(10, recordField(op.siteRecord, first + 1).offset),
            });
            if (entry < storeEntries - 2)
              emit({ op: "jmp", target: label(hit) });
          }
          if (storeEntries > 1) emit({ op: "label", name: hit });
          const existing = site + ":existing";
          const skipValueBarrier =
            barrierElision?.skipInstruction.has(op) === true;
          if (skipValueBarrier) emit({ op: "xor", dst: gpr(8), src: gpr(8) });
          emit({ op: "test", dst: scratch, src: scratch });
          branch(emit, "e", existing);
          emit({ op: "mov", dst: r8, src: mem(10, epochRecord.offset) });
          emit({ op: "cmp", dst: rdx, src: mem(8, current.offset) });
          branch(emit, "ne", missed);
          emit({ op: "mov", dst: mem(9, shape.offset), src: scratch });
          if (skipValueBarrier) emit({ op: "mov", dst: r8, src: scratch });
          emit({ op: "label", name: existing });
          const word = (disp: number): Memory<64> => ({
            kind: "mem",
            width: 64,
            address: { kind: "base", base: 9, index: 0, scale: 8, disp },
          });
          emit({ op: "mov", dst: scratch, src: frame(home(op.value)) });
          emit({ op: "mov", dst: word(0), src: scratch });
          emit({ op: "mov", dst: scratch, src: frame(home(op.value) + 8) });
          emit({ op: "mov", dst: word(8), src: scratch });
          // An old object may now refer to a young value or shape. When the
          // stored value is provably non-young, only a shape transition needs
          // the generational write barrier.
          if (skipValueBarrier) {
            const skipRemember = site + ":skip-remember";
            emit({ op: "test", dst: r8, src: r8 });
            branch(emit, "e", skipRemember);
            remember();
            emit({ op: "label", name: skipRemember });
          } else {
            remember();
          }
          if (fusedMiss !== undefined) {
            types.set(op.id, "boolean");
            return;
          }
          emit({ op: "mov", dst: eax, src: imm(1) });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: missed });
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "label", name: done });
          define(op.id, "boolean");
          return;
        }
        case "script-entry": {
          const agent = recordField(op.realmRecord, op.agentField),
            activeField = recordField(op.agentRecord, op.activeField),
            rareField =
              op.rareField === undefined
                ? undefined
                : recordField(op.objectRecord, op.rareField),
            registerCall = recordField(
              op.rareRecord ?? op.objectRecord,
              op.registerCallField,
            ),
            invoke = recordField(op.entryRecord, op.invokeField),
            context = recordField(op.entryRecord, op.contextField),
            constructible = recordField(op.entryRecord, op.constructibleField),
            realm = recordField(op.contextRecord, op.realmField),
            scriptOrModule = recordField(
              op.contextRecord,
              op.scriptOrModuleField,
            );
          const site = fnLabel + ":script-entry:" + String(op.id);
          const fusedMiss =
            currentFusion !== undefined && currentFusion.access === op.id
              ? currentFusion.miss
              : undefined;
          const hit = site + ":hit",
            miss =
              fusedMiss !== undefined
                ? blockLabel(fn.id, fusedMiss)
                : site + ":miss",
            done = site + ":done";
          const earlyMiss = fusedMiss !== undefined ? miss : done;
          if (fusedMiss === undefined) emit({ op: "xor", dst: eax, src: eax });
          const recordKnown = knownObjectRecord?.has(op.id) === true;
          const tagKnown = recordKnown || knownObjectTag?.has(op.id) === true;
          if (!tagKnown) {
            emit({ op: "cmp", dst: frame(home(op.callee)), src: imm(5) });
            branch(emit, "ne", earlyMiss);
          }
          emit({ op: "mov", dst: r9, src: frame(home(op.callee) + 8) });
          if (!recordKnown) {
            emit({ op: "test", dst: r9, src: r9 });
            branch(emit, "e", earlyMiss);
            checkRecordDescriptor(9, op.objectRecord, earlyMiss);
          }
          if (rareField !== undefined) {
            emit({ op: "mov", dst: r9, src: mem(9, rareField.offset) });
            emit({ op: "test", dst: r9, src: r9 });
            branch(emit, "e", earlyMiss);
          }
          emit({ op: "mov", dst: r9, src: mem(9, registerCall.offset) });
          emit({ op: "test", dst: r9, src: r9 });
          branch(emit, "e", earlyMiss);
          if (op.construct) {
            emit({ op: "cmp", dst: mem(9, constructible.offset), src: imm(0) });
            branch(emit, "e", earlyMiss);
          }
          emit({ op: "mov", dst: gpr(10), src: mem(9, invoke.offset) });
          emit({ op: "test", dst: gpr(10), src: gpr(10) });
          branch(emit, "e", earlyMiss);
          emit({ op: "mov", dst: r9, src: mem(9, context.offset) });
          emit({ op: "mov", dst: scratch, src: frame(home(op.realm)) });
          emit({ op: "mov", dst: scratch, src: mem(11, agent.offset) });
          emit({ op: "mov", dst: scratch, src: mem(11, activeField.offset) });
          emit({ op: "cmp", dst: r9, src: scratch });
          branch(emit, "e", hit);
          emit({ op: "test", dst: scratch, src: scratch });
          branch(emit, "e", earlyMiss);
          emit({ op: "mov", dst: rax, src: mem(9, realm.offset) });
          emit({ op: "cmp", dst: rax, src: mem(11, realm.offset) });
          branch(emit, "ne", miss);
          emit({ op: "mov", dst: rax, src: mem(9, scriptOrModule.offset) });
          emit({ op: "cmp", dst: rax, src: mem(11, scriptOrModule.offset) });
          branch(emit, "ne", miss);
          emit({
            op: "mov",
            dst: rax,
            src: mem(9, scriptOrModule.offset + 8),
          });
          emit({
            op: "cmp",
            dst: rax,
            src: mem(11, scriptOrModule.offset + 8),
          });
          branch(emit, "ne", miss);
          emit({ op: "label", name: hit });
          emit({ op: "mov", dst: rax, src: gpr(10) });
          if (fusedMiss === undefined) {
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: miss });
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "label", name: done });
          }
          define(op.id, "optional-reference");
          return;
        }
        case "global-cell": {
          const cacheCell = recordField(op.cacheRecord, op.cacheCellField);
          const fusedMiss =
            currentFusion !== undefined && currentFusion.access === op.id
              ? currentFusion.miss
              : undefined;
          const done =
            fusedMiss !== undefined
              ? blockLabel(fn.id, fusedMiss)
              : fnLabel + ":global-cell:" + String(op.id) + ":done";
          if (fusedMiss === undefined) emit({ op: "xor", dst: eax, src: eax });
          const epochBoxRecord = op.epochBoxRecord;
          if (epochBoxRecord !== undefined) {
            const epochRef = recordField(op.cacheRecord, op.epochRefField ?? 0),
              epochValue = recordField(epochBoxRecord, op.epochValueField ?? 0),
              epoch = recordField(op.cacheRecord, op.epochField ?? 0);
            emit({ op: "mov", dst: gpr(10), src: frame(home(op.cache)) });
            emit({ op: "mov", dst: r9, src: mem(10, epochRef.offset) });
            emit({ op: "mov", dst: scratch, src: mem(9, epochValue.offset) });
            emit({ op: "cmp", dst: scratch, src: mem(10, epoch.offset) });
            branch(emit, "ne", done);
            emit({ op: "mov", dst: rax, src: mem(10, cacheCell.offset) });
            if (fusedMiss !== undefined) {
              emit({ op: "test", dst: rax, src: rax });
              branch(emit, "e", done);
            } else {
              emit({ op: "label", name: done });
            }
            define(op.id, "optional-reference");
            return;
          }
          const declarative = recordField(op.scopeRecord, op.declarativeField),
            object = recordField(op.scopeRecord, op.objectField),
            global = recordField(op.scopeRecord, op.globalField),
            lexicalEpoch = recordField(op.globalRecord, op.lexicalEpochField),
            globalObject = recordField(op.globalRecord, op.globalObjectField),
            propertyEpoch = recordField(
              op.globalObjectRecord,
              op.propertyEpochField,
            ),
            cacheGlobal = recordField(op.cacheRecord, op.cacheGlobalField),
            cacheLexicalEpoch = recordField(
              op.cacheRecord,
              op.cacheLexicalEpochField,
            ),
            cacheObjectEpoch = recordField(
              op.cacheRecord,
              op.cacheObjectEpochField,
            );
          emit({ op: "mov", dst: r9, src: frame(home(op.scope)) });
          emit({ op: "cmp", dst: mem(9, declarative.offset), src: imm(0) });
          branch(emit, "ne", done);
          emit({ op: "cmp", dst: mem(9, object.offset), src: imm(0) });
          branch(emit, "ne", done);
          emit({ op: "mov", dst: r9, src: mem(9, global.offset) });
          emit({ op: "mov", dst: gpr(10), src: frame(home(op.cache)) });
          emit({ op: "cmp", dst: r9, src: mem(10, cacheGlobal.offset) });
          branch(emit, "ne", done);
          emit({ op: "mov", dst: scratch, src: mem(9, lexicalEpoch.offset) });
          emit({
            op: "cmp",
            dst: scratch,
            src: mem(10, cacheLexicalEpoch.offset),
          });
          branch(emit, "ne", done);
          emit({ op: "mov", dst: r9, src: mem(9, globalObject.offset) });
          emit({ op: "mov", dst: scratch, src: mem(9, propertyEpoch.offset) });
          emit({
            op: "cmp",
            dst: scratch,
            src: mem(10, cacheObjectEpoch.offset),
          });
          branch(emit, "ne", done);
          emit({ op: "mov", dst: rax, src: mem(10, cacheCell.offset) });
          if (fusedMiss !== undefined) {
            emit({ op: "test", dst: rax, src: rax });
            branch(emit, "e", done);
          } else {
            emit({ op: "label", name: done });
          }
          define(op.id, "optional-reference");
          return;
        }
        case "global-chain": {
          const epochRef = recordField(op.siteRecord, op.epochRefField),
            epochValue = recordField(op.epochBoxRecord, op.epochValueField),
            epoch = recordField(op.siteRecord, op.epochField),
            valueField = recordField(op.siteRecord, op.valueField);
          const site = fnLabel + ":global-chain:" + String(op.id);
          const fusedMiss =
            currentFusion !== undefined && currentFusion.access === op.id
              ? currentFusion.miss
              : undefined;
          const missed =
              fusedMiss !== undefined
                ? blockLabel(fn.id, fusedMiss)
                : site + ":miss",
            done = site + ":done";
          emit({ op: "mov", dst: gpr(10), src: frame(home(op.site)) });
          emit({ op: "mov", dst: r9, src: mem(10, epochRef.offset) });
          emit({ op: "mov", dst: scratch, src: mem(9, epochValue.offset) });
          emit({ op: "cmp", dst: scratch, src: mem(10, epoch.offset) });
          branch(emit, "ne", missed);
          emit({
            op: "mov",
            dst: scratch,
            src: mem(10, valueField.offset + 8),
          });
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: scratch });
          emit({ op: "mov", dst: rax, src: mem(10, valueField.offset) });
          if (fusedMiss === undefined) {
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: missed });
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(1) });
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "label", name: done });
          }
          define(op.id, "general");
          return;
        }
        case "shape-match": {
          const site = fnLabel + ":shape-match:" + String(op.id);
          const missed = site + ":miss",
            done = site + ":done";
          emit({ op: "mov", dst: scratch, src: frame(home(op.shape)) });
          emit({ op: "test", dst: scratch, src: scratch });
          branch(emit, "e", missed);
          emit({ op: "cmp", dst: frame(home(op.value)), src: imm(5) });
          branch(emit, "ne", missed);
          emit({ op: "mov", dst: r9, src: frame(home(op.value) + 8) });
          emit({ op: "cmp", dst: scratch, src: mem(9, 8) });
          branch(emit, "ne", missed);
          emit({ op: "mov", dst: rax, src: r9 });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: missed });
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "label", name: done });
          define(op.id, "optional-reference");
          return;
        }
        case "shape-dispatch": {
          const epochRef = recordField(op.siteRecord, op.epochRefField),
            epochValue = recordField(op.epochBoxRecord, op.epochValueField),
            epoch = recordField(op.siteRecord, op.epochField);
          const site = fnLabel + ":shape-dispatch:" + String(op.id);
          const missed = site + ":miss",
            done = site + ":done";
          emit({ op: "mov", dst: gpr(10), src: frame(home(op.site)) });
          emit({ op: "mov", dst: r9, src: mem(10, epochRef.offset) });
          emit({ op: "mov", dst: scratch, src: mem(9, epochValue.offset) });
          emit({ op: "cmp", dst: scratch, src: mem(10, epoch.offset) });
          branch(emit, "ne", missed);
          emit({ op: "cmp", dst: frame(home(op.receiver)), src: imm(5) });
          branch(emit, "ne", missed);
          emit({ op: "mov", dst: r9, src: frame(home(op.receiver) + 8) });
          emit({ op: "mov", dst: scratch, src: mem(9, 8) });
          emit({ op: "test", dst: scratch, src: scratch });
          branch(emit, "e", missed);
          for (let k = 0; k < 4; k++) {
            const sf = recordField(op.siteRecord, op.shape0Field + k);
            emit({ op: "cmp", dst: scratch, src: mem(10, sf.offset) });
            branch(emit, "e", site + ":hit" + String(k));
          }
          emit({ op: "label", name: missed });
          emit({ op: "mov", dst: rax, src: constant(-1) });
          emit({ op: "jmp", target: label(done) });
          const target0Field = op.target0Field;
          for (let k = 0; k < 4; k++) {
            emit({ op: "label", name: site + ":hit" + String(k) });
            if (target0Field !== undefined) {
              const tf = recordField(op.siteRecord, target0Field + k);
              emit({ op: "mov", dst: rax, src: mem(10, tf.offset) });
              numberBits();
            } else {
              emit({ op: "mov", dst: rax, src: constant(k) });
            }
            if (k < 3) emit({ op: "jmp", target: label(done) });
          }
          emit({ op: "label", name: done });
          define(op.id, "number");
          return;
        }
        case "element-load":
        case "element-store": {
          // See the AArch64 emission: the object's record descriptor, its
          // elements, the index as an integer below the number count, then
          // the binary64 element.
          const elements = recordField(op.record, op.field),
            count = recordField(op.elementsRecord, op.countField),
            storage = recordField(op.elementsRecord, op.storageField);
          const site = fnLabel + ":" + op.kind + ":" + String(op.id);
          const fusedMiss =
            currentFusion !== undefined && currentFusion.access === op.id
              ? currentFusion.miss
              : undefined;
          const missed =
              fusedMiss !== undefined
                ? blockLabel(fn.id, fusedMiss)
                : site + ":miss",
            done = site + ":done";
          if (op.kind === "element-store") {
            // Only a Number (tag 1) overwrites a binary64 element.
            emit({ op: "cmp", dst: frame(home(op.value)), src: imm(1) });
            branch(emit, "ne", missed);
          }
          const cachedStorage = op.cachedStorage,
            cachedCount = op.cachedCount;
          if (cachedStorage !== undefined && cachedCount !== undefined) {
            loadExactIntIndex(op.index, r9, missed);
            loadUncheckedIntIndex(cachedCount, rax);
            emit({ op: "cmp", dst: r9, src: rax });
            branch(emit, "ae", missed);
            loadGpr(gpr(10), cachedStorage);
          } else {
            const recordKnown = knownObjectRecord?.has(op.id) === true;
            const tagKnown = recordKnown || knownObjectTag?.has(op.id) === true;
            if (!tagKnown) {
              emit({ op: "cmp", dst: frame(home(op.object)), src: imm(5) });
              branch(emit, "ne", missed);
            }
            emit({ op: "mov", dst: gpr(10), src: frame(home(op.object) + 8) });
            if (!recordKnown) {
              checkRecordDescriptor(10, op.record, missed);
            }
            emit({ op: "mov", dst: gpr(10), src: mem(10, elements.offset) });
            emit({ op: "test", dst: gpr(10), src: gpr(10) });
            branch(emit, "e", missed);
            // An exact integer (R9) compares unsigned: negative ones are huge.
            loadExactIntIndex(op.index, r9, missed);
            emit({ op: "movsd", dst: xmm(1), src: mem(10, count.offset) });
            emit({ op: "cvttsd2si", dst: rax, src: xmm(1) });
            emit({ op: "cmp", dst: r9, src: rax });
            branch(emit, "ae", missed);
            emit({ op: "mov", dst: gpr(10), src: mem(10, storage.offset) });
          }
          emit({
            op: "mov",
            dst: gpr(10),
            src: mem(10, nativeArrayDataOffset),
          });
          const element: Memory<64> = {
            kind: "mem",
            width: 64,
            address: { kind: "base", base: 10, index: 9, scale: 8, disp: 0 },
          };
          if (op.kind === "element-store") {
            emit({ op: "mov", dst: rax, src: frame(home(op.value) + 8) });
            emit({ op: "mov", dst: element, src: rax });
            if (fusedMiss !== undefined) {
              types.set(op.id, "boolean");
              return;
            }
            emit({ op: "mov", dst: eax, src: imm(1) });
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: missed });
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "label", name: done });
            define(op.id, "boolean");
            return;
          }
          emit({ op: "mov", dst: rax, src: element });
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: rax });
          // A Number: tag 1 and the element's bits.
          emit({ op: "mov", dst: eax, src: imm(1) });
          if (fusedMiss === undefined) {
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: missed });
            // The absent value: undefined's tag with payload 1.
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(1) });
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "label", name: done });
          }
          define(op.id, "general");
          return;
        }
        case "general-element-load":
        case "general-element-store":
        case "general-slot-load":
        case "general-slot-store": {
          const isElement =
            op.kind === "general-element-load" ||
            op.kind === "general-element-store";
          const site = fnLabel + ":" + op.kind + ":" + String(op.id);
          const fusedMiss =
            isElement &&
            currentFusion !== undefined &&
            currentFusion.access === op.id
              ? currentFusion.miss
              : undefined;
          const missed =
              fusedMiss !== undefined
                ? blockLabel(fn.id, fusedMiss)
                : site + ":miss",
            done = site + ":done";
          let tagsOffset = 0,
            refsOffset = 0,
            numbersOffset = 0,
            slotTags = 0,
            slotRefs = 0,
            slotNumbers = 0;
          if (
            op.kind === "general-element-load" ||
            op.kind === "general-element-store"
          ) {
            const elements = recordField(op.record, op.field),
              count = recordField(op.elementsRecord, op.countField);
            tagsOffset = recordField(op.elementsRecord, op.tagsField).offset;
            refsOffset = recordField(op.elementsRecord, op.refsField).offset;
            numbersOffset = recordField(
              op.elementsRecord,
              op.numbersField,
            ).offset;
            const recordKnown = knownObjectRecord?.has(op.id) === true;
            const tagKnown = recordKnown || knownObjectTag?.has(op.id) === true;
            if (!tagKnown) {
              emit({ op: "cmp", dst: frame(home(op.object)), src: imm(5) });
              branch(emit, "ne", missed);
            }
            emit({ op: "mov", dst: gpr(10), src: frame(home(op.object) + 8) });
            if (!recordKnown) {
              checkRecordDescriptor(10, op.record, missed);
            }
            emit({ op: "mov", dst: gpr(10), src: mem(10, elements.offset) });
            emit({ op: "test", dst: gpr(10), src: gpr(10) });
            branch(emit, "e", missed);
            loadExactIntIndex(op.index, r9, missed);
            if (
              op.kind === "general-element-load" &&
              op.numberCountField !== undefined
            ) {
              const numCount = recordField(
                op.elementsRecord,
                op.numberCountField,
              );
              const tryGeneral = site + ":trygen";
              emit({
                op: "movsd",
                dst: xmm(1),
                src: mem(10, numCount.offset),
              });
              emit({ op: "cvttsd2si", dst: rax, src: xmm(1) });
              emit({ op: "cmp", dst: r9, src: rax });
              branch(emit, "ae", tryGeneral);
              emit({ op: "mov", dst: eax, src: imm(1) });
              emit({ op: "jmp", target: label(site + ":num") });
              emit({ op: "label", name: tryGeneral });
            }
            emit({ op: "movsd", dst: xmm(1), src: mem(10, count.offset) });
            emit({ op: "cvttsd2si", dst: rax, src: xmm(1) });
            emit({ op: "cmp", dst: r9, src: rax });
            branch(emit, "ae", missed);
          } else {
            slotTags = op.tags;
            slotRefs = op.refs;
            slotNumbers = op.numbers;
            loadUncheckedIntIndex(op.index, r9);
          }
          function loadSrc(fieldOffset: number, valId: number): Memory<64> {
            return isElement ? mem(10, fieldOffset) : frame(home(valId));
          }
          if (
            op.kind === "general-element-load" ||
            op.kind === "general-slot-load"
          ) {
            const refLoad = site + ":ref",
              numLoad = site + ":num",
              zeroPayload = site + ":zero",
              notRef5 = site + ":not5";
            emit({
              op: "mov",
              dst: scratch,
              src: loadSrc(tagsOffset, slotTags),
            });
            emit({
              op: "mov",
              dst: scratch,
              src: mem(11, nativeArrayDataOffset),
            });
            const tagByte: Memory<8> = {
              kind: "mem",
              width: 8,
              address: { kind: "base", base: 11, index: 9, scale: 1, disp: 0 },
            };
            emit({ op: "movzx", dst: eax, src: tagByte });
            emit({ op: "cmp", dst: rax, src: imm(5) });
            branch(emit, "ne", notRef5);
            emit({ op: "label", name: refLoad });
            emit({
              op: "mov",
              dst: scratch,
              src: loadSrc(refsOffset, slotRefs),
            });
            const refSlot: Memory<64> = {
              kind: "mem",
              width: 64,
              address: {
                kind: "base",
                base: 11,
                index: 9,
                scale: 8,
                disp: nativeArrayInlineOffset,
              },
            };
            emit({ op: "mov", dst: rdx, src: refSlot });
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: rdx });
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: notRef5 });
            emit({ op: "cmp", dst: rax, src: imm(3) });
            branch(emit, "e", refLoad);
            emit({ op: "cmp", dst: rax, src: imm(1) });
            branch(emit, "e", numLoad);
            emit({ op: "cmp", dst: rax, src: imm(6) });
            branch(emit, "ne", zeroPayload);
            emit({ op: "mov", dst: eax, src: imm(2) });
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(1) });
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: zeroPayload });
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(0) });
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: numLoad });
            emit({
              op: "mov",
              dst: scratch,
              src: loadSrc(numbersOffset, slotNumbers),
            });
            emit({
              op: "mov",
              dst: scratch,
              src: mem(11, nativeArrayDataOffset),
            });
            const numSlot: Memory<64> = {
              kind: "mem",
              width: 64,
              address: { kind: "base", base: 11, index: 9, scale: 8, disp: 0 },
            };
            emit({ op: "mov", dst: rdx, src: numSlot });
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: rdx });
            if (isElement && fusedMiss === undefined) {
              emit({ op: "jmp", target: label(done) });
              emit({ op: "label", name: missed });
              emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(1) });
              emit({ op: "xor", dst: eax, src: eax });
            }
            emit({ op: "label", name: done });
            define(op.id, "general");
            return;
          }
          const storeNum = site + ":snum",
            storeRef = site + ":sref",
            writePrim = site + ":sprim",
            hit = site + ":hit";
          emit({ op: "mov", dst: rax, src: frame(home(op.value)) });
          emit({ op: "mov", dst: rdx, src: frame(home(op.value) + 8) });
          emit({ op: "cmp", dst: rax, src: imm(1) });
          branch(emit, "e", storeNum);
          emit({ op: "mov", dst: r8, src: loadSrc(tagsOffset, slotTags) });
          emit({ op: "mov", dst: r8, src: mem(8, nativeArrayDataOffset) });
          emit({ op: "mov", dst: scratch, src: loadSrc(refsOffset, slotRefs) });
          const tagByteW: Memory<8> = {
            kind: "mem",
            width: 8,
            address: { kind: "base", base: 8, index: 9, scale: 1, disp: 0 },
          };
          const refSlotW: Memory<64> = {
            kind: "mem",
            width: 64,
            address: {
              kind: "base",
              base: 11,
              index: 9,
              scale: 8,
              disp: nativeArrayInlineOffset,
            },
          };
          emit({ op: "cmp", dst: rax, src: imm(5) });
          branch(emit, "e", storeRef);
          emit({ op: "cmp", dst: rax, src: imm(3) });
          branch(emit, "e", storeRef);
          emit({ op: "cmp", dst: rax, src: imm(2) });
          branch(emit, "ne", writePrim);
          emit({ op: "test", dst: rdx, src: rdx });
          branch(emit, "e", writePrim);
          emit({ op: "mov", dst: eax, src: imm(6) });
          emit({ op: "label", name: writePrim });
          emit({ op: "mov", dst: tagByteW, src: byte(0) });
          emit({ op: "mov", dst: refSlotW, src: imm(0) });
          emit({ op: "jmp", target: label(hit) });
          emit({ op: "label", name: storeRef });
          emit({ op: "mov", dst: tagByteW, src: byte(0) });
          emit({ op: "mov", dst: refSlotW, src: rdx });
          emit({ op: "mov", dst: r9, src: scratch });
          remember();
          emit({ op: "jmp", target: label(hit) });
          emit({ op: "label", name: storeNum });
          emit({
            op: "mov",
            dst: r8,
            src: loadSrc(numbersOffset, slotNumbers),
          });
          emit({
            op: "cmp",
            dst: r9,
            src: mem(8, nativeArrayLengthOffset),
          });
          branch(emit, "ae", missed);
          emit({ op: "mov", dst: r8, src: mem(8, nativeArrayDataOffset) });
          const numSlotW: Memory<64> = {
            kind: "mem",
            width: 64,
            address: { kind: "base", base: 8, index: 9, scale: 8, disp: 0 },
          };
          emit({ op: "mov", dst: numSlotW, src: rdx });
          emit({ op: "mov", dst: r8, src: loadSrc(tagsOffset, slotTags) });
          emit({ op: "mov", dst: r8, src: mem(8, nativeArrayDataOffset) });
          emit({ op: "mov", dst: tagByteW, src: byte(0) });
          emit({ op: "mov", dst: scratch, src: loadSrc(refsOffset, slotRefs) });
          emit({ op: "mov", dst: refSlotW, src: imm(0) });
          emit({ op: "label", name: hit });
          if (fusedMiss !== undefined) {
            types.set(op.id, "boolean");
            return;
          }
          emit({ op: "mov", dst: eax, src: imm(1) });
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: missed });
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "label", name: done });
          define(op.id, "boolean");
          return;
        }
        case "element-length": {
          const elements = recordField(op.record, op.field),
            length = recordField(op.elementsRecord, op.lengthField);
          const site = fnLabel + ":element-length:" + String(op.id);
          const fusedMiss =
            currentFusion !== undefined && currentFusion.access === op.id
              ? currentFusion.miss
              : undefined;
          const missed =
              fusedMiss !== undefined
                ? blockLabel(fn.id, fusedMiss)
                : site + ":miss",
            done = site + ":done";
          const recordKnown = knownObjectRecord?.has(op.id) === true;
          const tagKnown = recordKnown || knownObjectTag?.has(op.id) === true;
          if (!tagKnown) {
            emit({ op: "cmp", dst: frame(home(op.object)), src: imm(5) });
            branch(emit, "ne", missed);
          }
          emit({ op: "mov", dst: gpr(10), src: frame(home(op.object) + 8) });
          if (!recordKnown) {
            checkRecordDescriptor(10, op.record, missed);
          }
          emit({ op: "mov", dst: gpr(10), src: mem(10, elements.offset) });
          emit({ op: "test", dst: gpr(10), src: gpr(10) });
          branch(emit, "e", missed);
          emit({ op: "mov", dst: rax, src: mem(10, length.offset) });
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: rax });
          emit({ op: "mov", dst: eax, src: imm(1) });
          if (fusedMiss === undefined) {
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: missed });
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(1) });
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "label", name: done });
          }
          define(op.id, "general");
          return;
        }
        case "element-storage":
        case "element-count": {
          const elements = recordField(op.record, op.field),
            count = recordField(op.elementsRecord, op.countField),
            storage = recordField(op.elementsRecord, op.storageField);
          const site = fnLabel + ":" + op.kind + ":" + String(op.id);
          const missed = site + ":miss",
            done = site + ":done";
          emit({ op: "cmp", dst: frame(home(op.object)), src: imm(5) });
          branch(emit, "ne", missed);
          emit({ op: "mov", dst: gpr(10), src: frame(home(op.object) + 8) });
          checkRecordDescriptor(10, op.record, missed);
          emit({ op: "mov", dst: gpr(10), src: mem(10, elements.offset) });
          emit({ op: "test", dst: gpr(10), src: gpr(10) });
          branch(emit, "e", missed);
          if (op.kind === "element-storage") {
            emit({ op: "mov", dst: rax, src: mem(10, storage.offset) });
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: missed });
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "label", name: done });
            define(op.id, "optional-reference");
          } else {
            emit({ op: "movsd", dst: x0, src: mem(10, count.offset) });
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: missed });
            emit({ op: "xorpd", dst: x0, src: x0 });
            emit({ op: "label", name: done });
            defineXmm(op.id, "number", x0);
          }
          return;
        }
        case "record-has": {
          const field = recordField(op.record, op.field);
          const site = fnLabel + ":record-has:" + String(op.id);
          const done = site + ":done";
          emit({ op: "xor", dst: eax, src: eax });
          guardRecord(op.object, op.record, done);
          const presence = field.presenceOffset;
          if (presence === undefined)
            emit({ op: "mov", dst: eax, src: imm(1) });
          else
            emit({
              op: "movzx",
              dst: eax,
              src: { ...mem(9, presence), width: 8 },
            });
          emit({ op: "label", name: done });
          define(op.id, "boolean");
          return;
        }
        case "reference-none":
          emit({ op: "xor", dst: eax, src: eax });
          define(op.id, "optional-reference");
          return;
        case "reference-wrap":
        case "reference-value":
          loadGpr(rax, op.value);
          emit({ op: "test", dst: rax, src: rax });
          branch(emit, "e", trapLabel);
          define(
            op.id,
            op.kind === "reference-wrap"
              ? "optional-reference"
              : (op.type ?? "reference"),
          );
          return;
        case "boolean-none":
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: rax });
          define(op.id, "optional-boolean");
          return;
        case "boolean-wrap":
          emit({ op: "mov", dst: rax, src: frame(home(op.value)) });
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(1) });
          define(op.id, "optional-boolean");
          return;
        case "boolean-present":
          emit({ op: "mov", dst: rax, src: frame(home(op.value) + 8) });
          define(op.id, "boolean");
          return;
        case "boolean-value":
          emit({ op: "cmp", dst: frame(home(op.value) + 8), src: imm(0) });
          branch(emit, "e", trapLabel);
          emit({ op: "mov", dst: rax, src: frame(home(op.value)) });
          define(op.id, "boolean");
          return;
        case "undefined":
          emit({ op: "mov", dst: rax, src: absent });
          define(op.id, "optional-number");
          return;
        case "optional-wrap":
        case "optional-present":
        case "optional-value":
        case "optional-value-or": {
          const valOp = floatOperand(op.value);
          if (valOp.kind === "xmm") floatBits(emit, rax, valOp);
          else emit({ op: "mov", dst: rax, src: valOp });
          emit({ op: "mov", dst: scratch, src: absent });
          emit({ op: "cmp", dst: rax, src: scratch });
          if (op.kind === "optional-present") setBoolean(emit, "ne", 0);
          else if (op.kind === "optional-value-or") {
            const fbOp = floatOperand(op.fallback);
            if (fbOp.kind === "xmm") {
              floatBits(emit, r10, fbOp);
              emit({ op: "cmovcc", cc: "e", dst: rax, src: r10 });
            } else {
              emit({ op: "cmovcc", cc: "e", dst: rax, src: fbOp });
            }
          } else {
            // Only the reserved signalling NaN can alias undefined.
            emit({
              op: "mov",
              dst: scratch,
              src: bits(optionalNumberAbsentLow, 0xffffffff),
            });
            emit({ op: "cmovcc", cc: "e", dst: rax, src: scratch });
          }
          define(
            op.id,
            op.kind === "optional-present"
              ? "boolean"
              : op.kind === "optional-wrap"
                ? "optional-number"
                : "number",
          );
          return;
        }
        case "constant": {
          const value = op.value;
          if (typeof value === "boolean") {
            const dstG = targetGprReg(op.id);
            if (dstG !== undefined) {
              if (value) emit({ op: "mov", dst: word(dstG), src: imm(1) });
              else emit({ op: "xor", dst: word(dstG), src: word(dstG) });
            } else {
              emit({
                op: "mov",
                dst: frame(home(op.id)),
                src: imm(value ? 1 : 0),
              });
            }
            types.set(op.id, "boolean");
          } else {
            constantNumbers.set(op.id, value);
            if (elidedIntConst.has(op.id)) {
              types.set(op.id, "number");
              return;
            }
            const dstX = targetXmmReg(op.id);
            if (dstX !== undefined) {
              if (value === 0 && 1 / value > 0) {
                emit({ op: "xorpd", dst: xmm(dstX), src: xmm(dstX) });
              } else {
                emit({ op: "mov", dst: rax, src: constant(value) });
                bitsFloat(emit, xmm(dstX), rax);
              }
              types.set(op.id, "number");
            } else if (value === 0 && 1 / value > 0) {
              emit({ op: "mov", dst: frame(home(op.id)), src: imm(0) });
              types.set(op.id, "number");
            } else {
              emit({ op: "mov", dst: rax, src: constant(value) });
              define(op.id, "number");
            }
          }
          return;
        }
        case "load": {
          const type = fn.slots[op.slot];
          if (type === undefined) throw "load slot invariant";
          const ir = slotIntReg[op.slot] ?? -1;
          const gr = slotGprReg[op.slot] ?? -1;
          const xr = slotXmmReg[op.slot] ?? -1;
          if (ir >= 0) {
            if (!elidedIntLoad.has(op.id)) {
              emit({ op: "cvtsi2sd", dst: x0, src: gpr(ir) });
              emit({ op: "movsd", dst: frame(home(op.id)), src: x0 });
            }
          } else if (gr >= 0) {
            if (!elidedGprLoad.has(op.id))
              emit({ op: "mov", dst: frame(home(op.id)), src: gpr(gr) });
          } else if (xr >= 0) {
            if (!elidedXmmLoad.has(op.id))
              emit({ op: "movsd", dst: frame(home(op.id)), src: xmm(xr) });
          } else if (!isAliasedLoad(op.id)) {
            copyFrame(slot(op.slot), home(op.id), scalarByteLength(type));
          }
          types.set(op.id, type);
          return;
        }
        case "store": {
          if (skipStoreIds.has(op.value)) return;
          const dstInt = slotIntReg[op.slot] ?? -1;
          if (dstInt >= 0) {
            const srcInt = intRegOf.get(op.value);
            if (srcInt !== undefined) {
              if (srcInt !== dstInt)
                emit({ op: "mov", dst: gpr(dstInt), src: gpr(srcInt) });
              return;
            }
            const srcConst = intConstOf.get(op.value);
            if (srcConst !== undefined) {
              loadInt64Const(gpr(dstInt), srcConst);
              return;
            }
            emit({
              op: "cvttsd2si",
              dst: gpr(dstInt),
              src: floatOperand(op.value),
            });
            return;
          }
          const dstXmm = slotXmmReg[op.slot] ?? -1;
          if (dstXmm >= 0) {
            const srcXmm = xmmRegOf.get(op.value);
            if (srcXmm !== undefined) {
              if (srcXmm !== dstXmm)
                emit({ op: "movsd", dst: xmm(dstXmm), src: xmm(srcXmm) });
              return;
            }
            const srcInt = intRegOf.get(op.value);
            if (srcInt !== undefined) {
              emit({ op: "cvtsi2sd", dst: xmm(dstXmm), src: gpr(srcInt) });
              return;
            }
            const srcConst = intConstOf.get(op.value);
            if (srcConst !== undefined) {
              if (srcConst === 0) {
                emit({ op: "xorpd", dst: xmm(dstXmm), src: xmm(dstXmm) });
              } else {
                emit({ op: "mov", dst: rax, src: constant(srcConst) });
                bitsFloat(emit, xmm(dstXmm), rax);
              }
              return;
            }
            emit({
              op: "movsd",
              dst: xmm(dstXmm),
              src: frame(home(op.value)),
            });
            return;
          }
          const dstGpr = slotGprReg[op.slot] ?? -1;
          if (dstGpr >= 0) {
            loadGpr(gpr(dstGpr), op.value);
            return;
          }
          const srcInt = intRegOf.get(op.value);
          if (srcInt !== undefined) {
            emit({ op: "cvtsi2sd", dst: x0, src: gpr(srcInt) });
            emit({ op: "movsd", dst: frame(slot(op.slot)), src: x0 });
            return;
          }
          const srcXmm = xmmRegOf.get(op.value);
          if (srcXmm !== undefined) {
            emit({ op: "movsd", dst: frame(slot(op.slot)), src: xmm(srcXmm) });
            return;
          }
          const srcGpr = gprRegOf.get(op.value);
          if (srcGpr !== undefined) {
            emit({ op: "mov", dst: frame(slot(op.slot)), src: gpr(srcGpr) });
            return;
          }
          const source = home(op.value),
            destination = slot(op.slot);
          if (source !== destination)
            copyFrame(source, destination, scalarByteLength(typeOf(op.value)));
          return;
        }
        case "activation-read": {
          // Records: @tint/abi/host nativeActivationRecordBytes. This target
          // has no script entries yet, so the chain stays empty; the reads
          // follow the shared layout with no register actuals.
          const record = op.record;
          if (record === undefined) {
            emit({
              op: "mov",
              dst: rax,
              src: mem(3, nativeActivationTopOffset),
            });
          } else emit({ op: "cvttsd2si", dst: r9, src: frame(home(record)) });
          if (op.field === "callee" || op.field === "argument") {
            const index = op.index;
            const done = fnLabel + ":activation:" + String(op.id);
            if (index === undefined) {
              emit({
                op: "mov",
                dst: scratch,
                src: mem(9, nativeActivationCalleeOffset + 8),
              });
              emit({
                op: "mov",
                dst: rax,
                src: mem(9, nativeActivationCalleeOffset),
              });
            } else {
              // Missing actuals read undefined; the rest follow the frame
              // record (frame pointer + 16).
              const missing = done + ":missing";
              emit({ op: "cvttsd2si", dst: r10, src: frame(home(index)) });
              emit({
                op: "cmp",
                dst: r10,
                src: mem(9, nativeActivationCountOffset),
              });
              branch(emit, "ae", missing);
              emit({
                op: "mov",
                dst: r9,
                src: mem(9, nativeActivationFrameOffset),
              });
              emit({ op: "shr", dst: r9, count: 4 });
              emit({ op: "shl", dst: r9, count: 4 });
              emit({ op: "shl", dst: r10, count: 4 });
              emit({ op: "add", dst: r9, src: r10 });
              emit({ op: "mov", dst: scratch, src: mem(9, 24) });
              emit({ op: "mov", dst: rax, src: mem(9, 16) });
              emit({ op: "jmp", target: label(done) });
              emit({ op: "label", name: missing });
              emit({ op: "xor", dst: rax, src: rax });
              emit({ op: "xor", dst: scratch, src: scratch });
              emit({ op: "label", name: done });
            }
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: scratch });
            define(op.id, "general");
            return;
          }
          if (op.field === "previous")
            emit({ op: "mov", dst: rax, src: mem(9, 0) });
          else if (op.field === "kind") {
            emit({
              op: "mov",
              dst: rax,
              src: mem(9, nativeActivationFrameOffset),
            });
            emit({ op: "and", dst: rax, src: imm(15) });
          } else if (op.field === "count")
            emit({
              op: "mov",
              dst: rax,
              src: mem(9, nativeActivationCountOffset),
            });
          numberBits();
          define(op.id, "number");
          return;
        }
        case "closure-environment":
          if (savedEnvironment === undefined)
            throw "closure environment invariant";
          emit({ op: "mov", dst: rax, src: frame(savedEnvironment) });
          define(op.id, "reference");
          return;
        case "function-environment":
          guardRecord(op.callee, functionRecord, trapLabel);
          emit({
            op: "mov",
            dst: rax,
            src: mem(9, nativeFunctionEnvironmentOffset),
          });
          define(op.id, "optional-reference");
          return;
        case "function-new": {
          if (host === undefined) break;
          const site = fnLabel + ":function:" + String(op.id);
          const closure = op.environment;
          if (closure !== undefined) {
            const layout = module.functions[op.target]?.closureEnvironment;
            if (layout === undefined)
              throw "function environment layout invariant";
            guardRecord(closure, layout, trapLabel);
          }
          emit({ op: "mov", dst: r10, src: imm(nativeFunctionByteLength) });
          allocate(
            block,
            index,
            site,
            undefined,
            nativeFunctionReservedOffset + 8 === nativeFunctionByteLength,
          );
          emit({ op: "mov", dst: r9, src: rax });
          address(rax, descriptor(functionRecord));
          emit({ op: "mov", dst: mem(9, 0), src: rax });
          address(rax, functionAddress(op.target));
          emit({ op: "mov", dst: mem(9, nativeFunctionEntryOffset), src: rax });
          if (closure === undefined) emit({ op: "xor", dst: eax, src: eax });
          else emit({ op: "mov", dst: rax, src: frame(home(closure)) });
          emit({
            op: "mov",
            dst: mem(9, nativeFunctionEnvironmentOffset),
            src: rax,
          });
          address(rax, signature(op.target));
          emit({
            op: "mov",
            dst: mem(9, nativeFunctionSignatureOffset),
            src: rax,
          });
          const targetFn = module.functions[op.target];
          const fnLength =
            targetFn === undefined
              ? 0
              : (targetFn.declaredLength ?? targetFn.parameters.length);
          emit({
            op: "mov",
            dst: mem(9, nativeFunctionReservedOffset),
            src: imm(fnLength),
          });
          emit({ op: "mov", dst: rax, src: r9 });
          define(op.id, "reference");
          return;
        }
        case "call-indirect":
          call(op, block, index);
          return;
        case "call": {
          if (op.environment === undefined) {
            const callee = module.functions[op.target];
            const resultId = op.id;
            const readMode = listReadModes[op.target] ?? 0;
            if (readMode === 1 && resultId === undefined) return;
            if (
              readMode !== 0 &&
              resultId !== undefined &&
              callee !== undefined &&
              callee.returnType !== "void"
            ) {
              const resultType: ScalarType =
                callee.returnType === "optional-string"
                  ? "optional-string"
                  : "optional-reference";
              const vector = op.arguments[0],
                indexArg = op.arguments[2];
              if (vector === undefined || indexArg === undefined)
                throw "x86-64 list read argument invariant";
              if (readMode === 1) {
                // Preheader-guarded unchecked list vector read.
                const vecReg = gprRegOf.get(vector);
                const vecBase = vecReg ?? 11;
                if (vecReg === undefined)
                  emit({ op: "mov", dst: scratch, src: frame(home(vector)) });
                const idxReg = resolveUncheckedIndexReg(indexArg, r9);
                emit({
                  op: "mov",
                  dst: rax,
                  src: {
                    kind: "mem",
                    width: 64,
                    address: {
                      kind: "base",
                      base: vecBase,
                      index: idxReg,
                      scale: 8,
                      disp: nativeArrayInlineOffset,
                    },
                  },
                });
                emit({ op: "xor", dst: edx, src: edx });
                emit({ op: "cmp", dst: rax, src: gpr(vecBase) });
                emit({ op: "cmovcc", cc: "e", dst: rax, src: rdx });
                define(resultId, resultType);
                return;
              }
              // Cached list vector read with fallback to the full accessor.
              const slow =
                fnLabel + ":list-read:" + String(instructionCount) + ":slow";
              const done =
                fnLabel + ":list-read:" + String(instructionCount) + ":done";
              loadGpr(scratch, vector);
              emit({ op: "test", dst: scratch, src: scratch });
              branch(emit, "e", slow);
              const idxReg = resolveExactIndexReg(indexArg, r9, slow);
              emit({
                op: "cmp",
                dst: gpr(idxReg),
                src: mem(11, nativeArrayLengthOffset),
              });
              branch(emit, "ae", slow);
              emit({
                op: "mov",
                dst: rax,
                src: {
                  kind: "mem",
                  width: 64,
                  address: {
                    kind: "base",
                    base: 11,
                    index: idxReg,
                    scale: 8,
                    disp: nativeArrayInlineOffset,
                  },
                },
              });
              emit({ op: "xor", dst: edx, src: edx });
              emit({ op: "cmp", dst: rax, src: scratch });
              emit({ op: "cmovcc", cc: "e", dst: rax, src: rdx });
              define(resultId, resultType);
              emit({ op: "jmp", target: label(done) });
              emit({ op: "label", name: slow });
              call(op, block, index);
              emit({ op: "label", name: done });
              return;
            }
            if ((listWriteUnchecked[op.target] ?? 0) === 1) {
              const vector = op.arguments[0],
                indexArg = op.arguments[2],
                value = op.arguments[3];
              if (
                vector === undefined ||
                indexArg === undefined ||
                value === undefined
              )
                throw "x86-64 list write argument invariant";
              loadGpr(scratch, vector);
              const idxReg = resolveUncheckedIndexReg(indexArg, r9);
              loadGpr(rax, value);
              emit({ op: "test", dst: rax, src: rax });
              emit({ op: "cmovcc", cc: "e", dst: rax, src: scratch });
              emit({
                op: "mov",
                dst: {
                  kind: "mem",
                  width: 64,
                  address: {
                    kind: "base",
                    base: 11,
                    index: idxReg,
                    scale: 8,
                    disp: nativeArrayInlineOffset,
                  },
                },
                src: rax,
              });
              emit({ op: "mov", dst: r9, src: scratch });
              remember();
              return;
            }
            const vecHeader = (listVectorHeaders[op.target] ?? 0) - 1;
            if (vecHeader >= 0) {
              if (resultId === undefined) return;
              const listArg = op.arguments[0];
              const rootField = module.records?.[vecHeader]?.fields[1];
              if (listArg === undefined || rootField === undefined)
                throw "x86-64 list vector invariant";
              const miss =
                fnLabel + ":list-vec:" + String(instructionCount) + ":miss";
              const done =
                fnLabel + ":list-vec:" + String(instructionCount) + ":done";
              guardRecord(listArg, vecHeader, miss);
              emit({ op: "mov", dst: rax, src: mem(9, rootField.offset) });
              emit({ op: "test", dst: rax, src: rax });
              branch(emit, "e", miss);
              emit({ op: "cmp", dst: mem(0, 0), src: imm(6) });
              branch(emit, "e", done);
              emit({ op: "label", name: miss });
              emit({ op: "xor", dst: eax, src: eax });
              emit({ op: "label", name: done });
              define(resultId, "optional-reference");
              return;
            }
            const lenHeader = (listLengthHeaders[op.target] ?? 0) - 1;
            if (lenHeader >= 0) {
              if (resultId === undefined) return;
              const listArg = op.arguments[0];
              const lengthField = module.records?.[lenHeader]?.fields[0];
              if (listArg === undefined || lengthField === undefined)
                throw "x86-64 list length invariant";
              const miss =
                fnLabel + ":list-len:" + String(instructionCount) + ":miss";
              const done =
                fnLabel + ":list-len:" + String(instructionCount) + ":done";
              guardRecord(listArg, lenHeader, miss);
              emit({ op: "mov", dst: rax, src: mem(9, lengthField.offset) });
              emit({ op: "mov", dst: scratch, src: absent });
              emit({ op: "cmp", dst: rax, src: scratch });
              emit({
                op: "mov",
                dst: scratch,
                src: bits(optionalNumberAbsentLow, 0xffffffff),
              });
              emit({ op: "cmovcc", cc: "e", dst: rax, src: scratch });
              emit({ op: "jmp", target: label(done) });
              emit({ op: "label", name: miss });
              emit({ op: "mov", dst: rax, src: absent });
              emit({ op: "label", name: done });
              define(resultId, "optional-number");
              return;
            }
          }
          call(op, block, index);
          return;
        }
        case "weak-slot-new": {
          if (host === undefined) break;
          const site = fnLabel + ":weak-slot:" + String(op.id);
          const publishValue = site + ":publish";
          emit({ op: "mov", dst: r10, src: imm(nativeWeakSlotByteLength) });
          allocate(block, index, site);
          emit({ op: "mov", dst: r9, src: rax });
          emit({ op: "mov", dst: scratch, src: frame(home(op.ephemeron)) });
          emit({ op: "shl", dst: scratch, count: nativeHeaderFlagsShift });
          emit({ op: "or", dst: scratch, src: imm(nativeWeakSlotMarker) });
          emit({ op: "mov", dst: mem(9, 0), src: scratch });
          copy(emit, frame(home(op.key)), mem(9, nativeWeakSlotKeyOffset));
          copy(
            emit,
            frame(home(op.key) + 8),
            mem(9, nativeWeakSlotKeyOffset + 8),
          );
          emit({ op: "cmp", dst: frame(home(op.ephemeron)), src: imm(0) });
          branch(emit, "e", publishValue);
          copy(emit, frame(home(op.value)), mem(9, nativeWeakSlotValueOffset));
          copy(
            emit,
            frame(home(op.value) + 8),
            mem(9, nativeWeakSlotValueOffset + 8),
          );
          emit({ op: "label", name: publishValue });
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: r9 });
          emit({ op: "mov", dst: eax, src: imm(5) });
          define(op.id, "general");
          return;
        }
        case "weak-slot-key":
        case "weak-slot-value": {
          weakGuard(op.cell);
          const offset =
            op.kind === "weak-slot-key"
              ? nativeWeakSlotKeyOffset
              : nativeWeakSlotValueOffset;
          copy(emit, mem(9, offset + 8), frame(home(op.id) + 8));
          emit({ op: "mov", dst: rax, src: mem(9, offset) });
          define(op.id, "general");
          return;
        }
        case "weak-slot-set-value":
          weakGuard(op.cell);
          emit({ op: "mov", dst: scratch, src: mem(9, 0) });
          emit({ op: "shr", dst: scratch, count: nativeHeaderFlagsShift });
          emit({ op: "test", dst: scratch, src: imm(1) });
          branch(emit, "e", trapLabel);
          copy(emit, frame(home(op.value)), mem(9, nativeWeakSlotValueOffset));
          copy(
            emit,
            frame(home(op.value) + 8),
            mem(9, nativeWeakSlotValueOffset + 8),
          );
          remember();
          return;
        case "weak-slot-clear":
          weakGuard(op.cell);
          for (
            let offset: number = nativeWeakSlotKeyOffset;
            offset < nativeWeakSlotByteLength;
            offset += 8
          )
            emit({ op: "mov", dst: mem(9, offset), src: imm(0) });
          return;
        case "error-new": {
          if (host === undefined) break;
          const site = fnLabel + ":error:" + String(op.id);
          const record =
            errorRecord +
            (op.error === "TypeError"
              ? 0
              : op.error === "RangeError"
                ? 1
                : op.error === "ReferenceError"
                  ? 3
                  : 2);
          emit({ op: "mov", dst: r10, src: imm(errorLayout.byteLength) });
          allocate(
            block,
            index,
            site,
            undefined,
            errorLayout.byteLength === 16,
          );
          address(scratch, descriptor(record));
          emit({ op: "mov", dst: mem(0, 0), src: scratch });
          emit({ op: "mov", dst: scratch, src: frame(home(op.message)) });
          emit({ op: "mov", dst: mem(0, 8), src: scratch });
          define(op.id, "reference");
          return;
        }
        case "general-none":
        case "general-null":
          emit({ op: "mov", dst: frame(home(op.id) + 8), src: imm(0) });
          emit({
            op: "mov",
            dst: eax,
            src: imm(op.kind === "general-null" ? 4 : 0),
          });
          define(op.id, "general");
          return;
        case "general-wrap": {
          const wt = typeOf(op.value);
          const xr = xmmRegOf.get(op.value);
          const gr = gprRegOf.get(op.value);
          if (wt === "number" && xr !== undefined) {
            emit({ op: "movsd", dst: frame(home(op.id) + 8), src: xmm(xr) });
          } else if (gr !== undefined) {
            emit({ op: "mov", dst: frame(home(op.id) + 8), src: gpr(gr) });
          } else {
            copy(emit, frame(home(op.value)), frame(home(op.id) + 8));
          }
          emit({ op: "mov", dst: eax, src: imm(generalTag(wt)) });
          define(op.id, "general");
          return;
        }
        case "general-record-is":
        case "general-record-descriptor": {
          const reflection = op.kind === "general-record-descriptor";
          if (!reflection) {
            if (knownBoolTrue?.has(op.id) === true) {
              emit({ op: "mov", dst: eax, src: imm(1) });
              define(op.id, "boolean");
              return;
            }
            if (knownBoolFalse?.has(op.id) === true) {
              emit({ op: "xor", dst: eax, src: eax });
              define(op.id, "boolean");
              return;
            }
          }
          const done = fnLabel + ":record-test:" + String(op.id);
          emit({ op: "mov", dst: rax, src: imm(reflection ? -1 : 0) });
          if (reflection || knownObjectTag?.has(op.id) !== true) {
            emit({ op: "cmp", dst: frame(home(op.value)), src: imm(5) });
            branch(emit, "ne", done);
          }
          emit({ op: "mov", dst: r9, src: frame(home(op.value) + 8) });
          emit({ op: "test", dst: r9, src: r9 });
          branch(emit, "e", done);
          address(scratch, descriptor(op.record));
          const testLayout = module.records?.[op.record];
          const testSpan =
            testLayout === undefined
              ? 0
              : recordVariantDescriptorSpan(testLayout);
          if (testSpan > 0) {
            emit({ op: "mov", dst: rdx, src: mem(9, 0) });
            if (reflection) {
              emit({ op: "mov", dst: gpr(10), src: rdx });
              emit({ op: "sub", dst: gpr(10), src: scratch });
              emit({ op: "cmp", dst: gpr(10), src: imm(testSpan) });
              emit({ op: "cmovcc", cc: "be", dst: rax, src: rdx });
            } else {
              emit({ op: "sub", dst: rdx, src: scratch });
              emit({ op: "cmp", dst: rdx, src: imm(testSpan) });
              setBoolean(emit, "be", 0);
            }
          } else {
            emit({ op: "cmp", dst: mem(9, 0), src: scratch });
            if (reflection)
              emit({ op: "cmovcc", cc: "e", dst: rax, src: scratch });
            else setBoolean(emit, "e", 0);
          }
          emit({ op: "label", name: done });
          if (reflection) numberBits();
          define(op.id, reflection ? "number" : "boolean");
          return;
        }
        case "record-descriptor-address":
          address(rax, descriptor(op.record));
          numberBits();
          define(op.id, "number");
          return;
        case "function-address":
          address(
            rax,
            op.part === "entry"
              ? functionAddress(op.target)
              : signature(op.target),
          );
          numberBits();
          define(op.id, "number");
          return;
        case "general-is": {
          if (knownBoolTrue?.has(op.id) === true) {
            emit({ op: "mov", dst: eax, src: imm(1) });
            define(op.id, "boolean");
            return;
          }
          if (knownBoolFalse?.has(op.id) === true) {
            emit({ op: "xor", dst: eax, src: eax });
            define(op.id, "boolean");
            return;
          }
          const type = op.type;
          if (type === "absent") {
            // property-load's miss: undefined's tag with payload 1.
            const done = fnLabel + ":absent:" + String(op.id);
            emit({ op: "xor", dst: eax, src: eax });
            emit({ op: "cmp", dst: frame(home(op.value)), src: imm(0) });
            branch(emit, "ne", done);
            emit({ op: "cmp", dst: frame(home(op.value) + 8), src: imm(1) });
            setBoolean(emit, "e", 0);
            emit({ op: "label", name: done });
            define(op.id, "boolean");
            return;
          }
          if (type === "nullish") {
            // Clear the only bit that differs between the two nullish tags.
            emit({ op: "mov", dst: r9, src: frame(home(op.value)) });
            emit({ op: "test", dst: r9, src: imm(-5) });
            setBoolean(emit, "e", 0);
            define(op.id, "boolean");
            return;
          }
          const targetTag =
            type === "undefined" ? 0 : type === "null" ? 4 : generalTag(type);
          const array = typedArrayMarker(type);
          emit({ op: "cmp", dst: frame(home(op.value)), src: imm(targetTag) });
          if (array === 0) setBoolean(emit, "e", 0);
          else {
            const done = fnLabel + ":array-kind:" + String(op.id);
            // MOV leaves the category comparison live.
            emit({ op: "mov", dst: eax, src: imm(0) });
            branch(emit, "ne", done);
            emit({ op: "mov", dst: r9, src: frame(home(op.value) + 8) });
            emit({ op: "test", dst: r9, src: r9 });
            branch(emit, "e", done);
            marker(r9, scratch);
            emit({ op: "cmp", dst: scratch, src: imm(array) });
            setBoolean(emit, "e", 0);
            emit({ op: "label", name: done });
          }
          define(op.id, "boolean");
          return;
        }
        case "general-value": {
          if (op.unchecked !== true) {
            emit({
              op: "cmp",
              dst: frame(home(op.value)),
              src: imm(generalTag(op.type)),
            });
            branch(emit, "ne", trapLabel);
          }
          emit({ op: "mov", dst: rax, src: frame(home(op.value) + 8) });
          const array = typedArrayMarker(op.type);
          if (array !== 0) {
            emit({ op: "test", dst: rax, src: rax });
            branch(emit, "e", trapLabel);
            marker(rax, scratch);
            emit({ op: "cmp", dst: scratch, src: imm(array) });
            branch(emit, "ne", trapLabel);
          }
          define(op.id, op.type);
          return;
        }
        case "general-kind": {
          const site = fnLabel + ":typeof:" + String(op.id);
          const done = site + ":done";
          const names = [
            "undefined",
            "number",
            "boolean",
            "string",
            "object",
            "object",
            "symbol",
            "bigint",
          ];
          emit({ op: "mov", dst: r9, src: frame(home(op.value)) });
          for (let tag = 0; tag < names.length; tag++) {
            const name = names[tag];
            if (name === undefined) throw "tagged kind invariant";
            const next = site + ":tag:" + String(tag);
            emit({ op: "cmp", dst: r9, src: imm(tag) });
            branch(emit, "ne", next);
            if (tag === 5) {
              const object = site + ":object";
              emit({ op: "mov", dst: rax, src: frame(home(op.value) + 8) });
              emit({ op: "test", dst: rax, src: rax });
              branch(emit, "e", object);
              address(scratch, descriptor(functionRecord));
              emit({ op: "cmp", dst: mem(0, 0), src: scratch });
              branch(emit, "ne", object);
              emit({ op: "lea", dst: rax, src: literal("function") });
              emit({ op: "jmp", target: label(done) });
              emit({ op: "label", name: object });
            }
            emit({ op: "lea", dst: rax, src: literal(name) });
            emit({ op: "jmp", target: label(done) });
            emit({ op: "label", name: next });
          }
          emit({ op: "jmp", target: label(trapLabel) });
          emit({ op: "label", name: done });
          define(op.id, "string");
          return;
        }
        case "general-equal": {
          if (host === undefined) break;
          const site = fnLabel + ":general-equal:" + String(op.id);
          const done = site + ":done";
          const left = home(op.left),
            right = home(op.right);
          const leftTag = knownEqTags?.get(op.left);
          const rightTag = knownEqTags?.get(op.right);
          if (leftTag !== undefined || rightTag !== undefined) {
            if (
              leftTag !== undefined &&
              rightTag !== undefined &&
              leftTag !== rightTag
            ) {
              emit({ op: "xor", dst: eax, src: eax });
              define(op.id, "boolean");
              return;
            }
            const knownTag = leftTag ?? rightTag;
            if (knownTag === undefined)
              throw "x86-64 general equal tag invariant";
            const checkOther =
              leftTag === undefined
                ? left
                : rightTag === undefined
                  ? right
                  : undefined;
            if (knownTag === 0 || knownTag === 4) {
              if (checkOther === undefined) {
                emit({ op: "mov", dst: eax, src: imm(1) });
              } else {
                emit({ op: "cmp", dst: frame(checkOther), src: imm(knownTag) });
                setBoolean(emit, "e", 0);
              }
              define(op.id, "boolean");
              return;
            }
            if (checkOther !== undefined) {
              emit({ op: "xor", dst: eax, src: eax });
              emit({ op: "cmp", dst: frame(checkOther), src: imm(knownTag) });
              branch(emit, "ne", done);
            }
            if (knownTag === 1) {
              numbers.binary("===", frame(left + 8), frame(right + 8));
            } else if (knownTag === 3) {
              stringEqualMem(
                frame(left + 8),
                frame(right + 8),
                true,
                site + ":units",
              );
            } else {
              emit({ op: "mov", dst: scratch, src: frame(left + 8) });
              emit({ op: "cmp", dst: scratch, src: frame(right + 8) });
              setBoolean(emit, "e", 0);
            }
            if (checkOther !== undefined) emit({ op: "label", name: done });
            define(op.id, "boolean");
            return;
          }
          const equal = site + ":equal",
            numeric = site + ":number",
            text = site + ":text";
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "mov", dst: r9, src: frame(left) });
          emit({ op: "cmp", dst: r9, src: frame(right) });
          branch(emit, "ne", done);
          emit({ op: "cmp", dst: r9, src: imm(6) });
          branch(emit, "a", trapLabel);
          emit({ op: "test", dst: r9, src: r9 });
          branch(emit, "e", equal);
          emit({ op: "cmp", dst: r9, src: imm(4) });
          branch(emit, "e", equal);
          emit({ op: "cmp", dst: r9, src: imm(1) });
          branch(emit, "e", numeric);
          emit({ op: "cmp", dst: r9, src: imm(3) });
          branch(emit, "e", text);
          emit({ op: "mov", dst: scratch, src: frame(left + 8) });
          emit({ op: "cmp", dst: scratch, src: frame(right + 8) });
          setBoolean(emit, "e", 0);
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: numeric });
          numbers.binary("===", frame(left + 8), frame(right + 8));
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: text });
          stringEqualMem(
            frame(left + 8),
            frame(right + 8),
            true,
            site + ":units",
          );
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: equal });
          emit({ op: "mov", dst: eax, src: imm(1) });
          emit({ op: "label", name: done });
          define(op.id, "boolean");
          return;
        }
        case "error-message":
          emit({ op: "mov", dst: scratch, src: frame(home(op.value)) });
          emit({ op: "mov", dst: rax, src: mem(11, 8) });
          define(op.id, "string");
          return;
        case "error-is": {
          const site = fnLabel + ":error-test:" + String(op.id);
          const done = site + ":done",
            yes = site + ":yes";
          emit({ op: "xor", dst: eax, src: eax });
          emit({ op: "cmp", dst: frame(home(op.value)), src: imm(5) });
          branch(emit, "ne", done);
          emit({ op: "mov", dst: r9, src: frame(home(op.value) + 8) });
          emit({ op: "test", dst: r9, src: r9 });
          branch(emit, "e", done);
          const first =
            op.error === "RangeError"
              ? 1
              : op.error === "ReferenceError"
                ? 3
                : 0;
          // Error covers every native brand (ReferenceError is kind 3).
          const last = op.error === "Error" ? 3 : first;
          for (let kind: number = first; kind <= last; kind++) {
            address(scratch, descriptor(errorRecord + kind));
            emit({ op: "cmp", dst: mem(9, 0), src: scratch });
            branch(emit, "e", yes);
          }
          emit({ op: "jmp", target: label(done) });
          emit({ op: "label", name: yes });
          emit({ op: "mov", dst: eax, src: imm(1) });
          emit({ op: "label", name: done });
          define(op.id, "boolean");
          return;
        }
        case "primitive-wrap":
        case "primitive-reference":
        case "string-reference":
        case "reference-string":
          loadGpr(rax, op.value);
          if (
            op.kind === "primitive-wrap" ||
            op.kind === "primitive-reference"
          ) {
            emit({ op: "test", dst: rax, src: rax });
            branch(emit, "e", trapLabel);
          }
          define(
            op.id,
            op.kind === "primitive-wrap"
              ? "primitive"
              : op.kind === "reference-string"
                ? "string"
                : "reference",
          );
          return;
        case "unary": {
          const dstInt = targetIntReg(op.id);
          if (dstInt !== undefined) {
            if (op.operator === "boolean-number") {
              loadGpr(gpr(dstInt), op.operand);
              types.set(op.id, "number");
              return;
            }
            const ir = intRegOf.get(op.operand);
            if (ir !== undefined) {
              emit({ op: "mov", dst: eax, src: word(ir) });
            } else {
              const ic = intConstOf.get(op.operand);
              if (ic === undefined) throw "x86-64 int unary invariant";
              const imm32 = ic | 0;
              if (imm32 === 0) emit({ op: "xor", dst: eax, src: eax });
              else emit({ op: "mov", dst: eax, src: imm(imm32) });
            }
            if (op.operator === "~") {
              emit({ op: "not", dst: eax });
              emit({ op: "movsx", dst: gpr(dstInt), src: eax });
            } else {
              emit({ op: "mov", dst: word(dstInt), src: eax });
            }
            types.set(op.id, "number");
            return;
          }
          if (op.operator === "boolean-number") {
            const dstX = targetXmmReg(op.id);
            const target = dstX !== undefined ? xmm(dstX) : x0;
            emit({ op: "cvtsi2sd", dst: target, src: gprOperand(op.operand) });
            defineXmm(op.id, "number", target);
            return;
          }
          const type = typeOf(op.operand);
          const truth = op.operator === "!" || op.operator === "truthy";
          const predicate = truth || op.operator === "is-integer";
          if (type === "general" && truth) {
            generalTruth(
              op.operand,
              op.operator === "!",
              fnLabel + ":truth:" + String(op.id),
            );
            define(op.id, "boolean");
            return;
          }
          if (type === "optional-boolean" && predicate) {
            emit({ op: "xor", dst: eax, src: eax });
            if (truth) {
              emit({ op: "mov", dst: rax, src: frame(home(op.operand)) });
              emit({ op: "and", dst: rax, src: frame(home(op.operand) + 8) });
              if (op.operator === "!")
                emit({ op: "xor", dst: rax, src: imm(1) });
            }
            define(op.id, "boolean");
            return;
          }
          if ((type === "string" || type === "optional-string") && predicate) {
            emit({ op: "xor", dst: eax, src: eax });
            if (truth) {
              const absent = fnLabel + ":string-truth:" + String(op.id);
              const strReg = gprRegOf.get(op.operand);
              const strBase = strReg ?? 11;
              if (strReg === undefined)
                emit({
                  op: "mov",
                  dst: scratch,
                  src: frame(home(op.operand)),
                });
              emit({ op: "test", dst: gpr(strBase), src: gpr(strBase) });
              branch(emit, "e", absent);
              emit({ op: "cmp", dst: length32(strBase), src: imm(0) });
              emit({ op: "label", name: absent });
              setBoolean(emit, op.operator === "!" ? "e" : "ne", 0);
            }
            define(op.id, "boolean");
            return;
          }
          if (
            (type === "boolean" ||
              type === "reference" ||
              type === "optional-reference") &&
            predicate
          ) {
            if (op.operator === "is-integer")
              emit({ op: "xor", dst: eax, src: eax });
            else {
              const gr = gprRegOf.get(op.operand);
              if (gr !== undefined)
                emit({ op: "test", dst: gpr(gr), src: gpr(gr) });
              else
                emit({
                  op: "cmp",
                  dst: frame(home(op.operand)),
                  src: imm(0),
                });
              setBoolean(emit, op.operator === "!" ? "e" : "ne", 0);
            }
            define(op.id, "boolean");
            return;
          }
          if (
            (type === "number" || (type === "optional-number" && predicate)) &&
            numbers.unary(
              op.operator,
              floatOperand(op.operand),
              predicate ? undefined : floatTarget(op.id),
            )
          ) {
            if (predicate) define(op.id, "boolean");
            else types.set(op.id, "number");
            return;
          }
          fail(
            "UNSUPPORTED",
            "unsupported instruction unary " + op.operator + " (" + type + ")",
          );
          return;
        }
        case "binary": {
          const dstInt = targetIntReg(op.id);
          if (dstInt !== undefined) {
            emitFusedIntStore(op.operator, op.left, op.right, dstInt);
            types.set(op.id, "number");
            return;
          }
          const type = typeOf(op.left);
          if (
            type === "number" &&
            (intRegOf.has(op.left) || intRegOf.has(op.right)) &&
            (intRegOf.has(op.left) || intConstOf.has(op.left)) &&
            (intRegOf.has(op.right) || intConstOf.has(op.right))
          ) {
            if (isIntCompareOp(op.operator)) {
              const cc = emitIntCompare(op.left, op.right, op.operator);
              setBoolean(emit, cc, 0);
              define(op.id, "boolean");
              return;
            }
            if (isIntBitwiseOp(op.operator)) {
              emitIntBitwise(op.operator, op.left, op.right);
              const dstX = targetXmmReg(op.id);
              const target = dstX !== undefined ? xmm(dstX) : x0;
              emit({
                op: "cvtsi2sd",
                dst: target,
                src: op.operator === ">>>" ? rax : eax,
              });
              defineXmm(op.id, "number", target);
              return;
            }
          }
          const equal = op.operator === "===" || op.operator === "==";
          const unequal = op.operator === "!==" || op.operator === "!=";
          const abi = host;
          if (
            abi !== undefined &&
            (type === "string" || type === "optional-string") &&
            (equal || unequal)
          ) {
            stringEqualValues(
              op.left,
              op.right,
              equal,
              fnLabel + ":string-equal:" + String(op.id),
            );
            define(op.id, "boolean");
            return;
          }
          if (
            (type === "boolean" ||
              isNativeTypedArray(type) ||
              type === "reference" ||
              type === "optional-reference") &&
            (equal || unequal)
          ) {
            const lr = gprRegOf.get(op.left);
            const rr = gprRegOf.get(op.right);
            if (lr !== undefined) {
              emit({ op: "cmp", dst: gpr(lr), src: gprOperand(op.right) });
            } else if (rr !== undefined) {
              emit({ op: "cmp", dst: gpr(rr), src: frame(home(op.left)) });
            } else {
              emit({ op: "mov", dst: rax, src: frame(home(op.left)) });
              emit({ op: "cmp", dst: rax, src: frame(home(op.right)) });
            }
            setBoolean(emit, equal ? "e" : "ne", 0);
            define(op.id, "boolean");
            return;
          }
          if (
            (type === "optional-number" || type === "optional-boolean") &&
            (equal || unequal)
          ) {
            optionalEqual(
              type,
              op.left,
              op.right,
              equal,
              fnLabel + ":optional:" + String(op.id),
            );
            define(op.id, "boolean");
            return;
          }
          const predicate =
            equal ||
            unequal ||
            op.operator === "<" ||
            op.operator === "<=" ||
            op.operator === ">" ||
            op.operator === ">=";
          if (
            type !== "number" ||
            !numbers.binary(
              op.operator,
              floatOperand(op.left),
              floatOperand(op.right),
              constantNumbers.get(op.left),
              constantNumbers.get(op.right),
              predicate ? undefined : floatTarget(op.id),
            )
          ) {
            fail(
              "UNSUPPORTED",
              "unsupported instruction binary " +
                op.operator +
                " (" +
                type +
                ")",
            );
          }
          if (predicate) define(op.id, "boolean");
          else types.set(op.id, "number");
          return;
        }
      }
      fail("UNSUPPORTED", "unsupported instruction " + op.kind);
    }

    function invertCondition(cc: Condition): Condition {
      switch (cc) {
        case "e":
          return "ne";
        case "ne":
          return "e";
        case "b":
          return "ae";
        case "ae":
          return "b";
        case "be":
          return "a";
        case "a":
          return "be";
        case "l":
          return "ge";
        case "ge":
          return "l";
        case "le":
          return "g";
        case "g":
          return "le";
        case "p":
          return "np";
        case "np":
          return "p";
        case "o":
          return "no";
        case "no":
          return "o";
        case "s":
          return "ns";
        case "ns":
          return "s";
      }
    }

    function emitBranchOnCc(
      cc: Condition,
      consequent: number,
      alternate: number,
      nextBlockId: number | undefined,
    ): void {
      if (alternate === nextBlockId) {
        emit({ op: "jcc", cc, target: label(blockLabel(fn.id, consequent)) });
      } else if (consequent === nextBlockId) {
        emit({
          op: "jcc",
          cc: invertCondition(cc),
          target: label(blockLabel(fn.id, alternate)),
        });
      } else {
        emit({ op: "jcc", cc, target: label(blockLabel(fn.id, consequent)) });
        emit({ op: "jmp", target: label(blockLabel(fn.id, alternate)) });
      }
    }

    function canFuseBranchCondition(
      op: Instruction,
      condition: number,
    ): boolean {
      if (instructionResult(op) !== condition) return false;
      if (op.kind === "binary") {
        const type = typeOf(op.left);
        const equal = op.operator === "===" || op.operator === "==";
        const unequal = op.operator === "!==" || op.operator === "!=";
        if (
          (type === "boolean" ||
            isNativeTypedArray(type) ||
            type === "reference" ||
            type === "optional-reference") &&
          (equal || unequal)
        )
          return true;
        if (
          host !== undefined &&
          (type === "string" || type === "optional-string") &&
          (equal || unequal)
        )
          return true;
        if (
          type === "number" &&
          (equal ||
            unequal ||
            op.operator === "<" ||
            op.operator === "<=" ||
            op.operator === ">" ||
            op.operator === ">=")
        )
          return true;
        return false;
      }
      if (op.kind === "unary") {
        const type = typeOf(op.operand);
        return (
          (op.operator === "!" || op.operator === "truthy") &&
          (type === "boolean" ||
            type === "reference" ||
            type === "optional-reference")
        );
      }
      return false;
    }

    function emitFusedBranch(
      op: Instruction,
      consequent: number,
      alternate: number,
      nextBlockId: number | undefined,
    ): void {
      if (op.kind === "unary") {
        const gr = gprRegOf.get(op.operand);
        if (gr !== undefined) emit({ op: "test", dst: gpr(gr), src: gpr(gr) });
        else emit({ op: "cmp", dst: frame(home(op.operand)), src: imm(0) });
        emitBranchOnCc(
          op.operator === "!" ? "e" : "ne",
          consequent,
          alternate,
          nextBlockId,
        );
        return;
      }
      if (op.kind !== "binary") throw "x86-64 fused branch invariant";
      const type = typeOf(op.left);
      if (
        type === "number" &&
        (intRegOf.has(op.left) || intRegOf.has(op.right)) &&
        (intRegOf.has(op.left) || intConstOf.has(op.left)) &&
        (intRegOf.has(op.right) || intConstOf.has(op.right))
      ) {
        const cc = emitIntCompare(op.left, op.right, op.operator);
        emitBranchOnCc(cc, consequent, alternate, nextBlockId);
        return;
      }
      const equal = op.operator === "===" || op.operator === "==";
      const unequal = op.operator === "!==" || op.operator === "!=";
      if (
        host !== undefined &&
        (type === "string" || type === "optional-string") &&
        (equal || unequal)
      ) {
        stringEqualValues(
          op.left,
          op.right,
          equal,
          fnLabel + ":string-equal:" + String(op.id),
          { consequent, alternate, nextBlockId },
        );
        return;
      }
      if (type !== "number") {
        const lr = gprRegOf.get(op.left);
        const rr = gprRegOf.get(op.right);
        if (lr !== undefined) {
          emit({ op: "cmp", dst: gpr(lr), src: gprOperand(op.right) });
        } else if (rr !== undefined) {
          emit({ op: "cmp", dst: gpr(rr), src: frame(home(op.left)) });
        } else {
          emit({ op: "mov", dst: rax, src: frame(home(op.left)) });
          emit({ op: "cmp", dst: rax, src: frame(home(op.right)) });
        }
        emitBranchOnCc(equal ? "e" : "ne", consequent, alternate, nextBlockId);
        return;
      }
      const left = floatOperand(op.left);
      const right = floatOperand(op.right);
      if (op.operator === "<" || op.operator === "<=") {
        if (right.kind === "xmm") {
          emit({ op: "ucomisd", dst: right, src: left });
        } else {
          emit({ op: "movsd", dst: x0, src: right });
          emit({ op: "ucomisd", dst: x0, src: left });
        }
        emitBranchOnCc(
          op.operator === "<" ? "a" : "ae",
          consequent,
          alternate,
          nextBlockId,
        );
        return;
      }
      if (op.operator === ">" || op.operator === ">=") {
        if (left.kind === "xmm") {
          emit({ op: "ucomisd", dst: left, src: right });
        } else {
          emit({ op: "movsd", dst: x0, src: left });
          emit({ op: "ucomisd", dst: x0, src: right });
        }
        emitBranchOnCc(
          op.operator === ">" ? "a" : "ae",
          consequent,
          alternate,
          nextBlockId,
        );
        return;
      }
      if (left.kind === "xmm") {
        emit({ op: "ucomisd", dst: left, src: right });
      } else {
        emit({ op: "movsd", dst: x0, src: left });
        emit({ op: "ucomisd", dst: x0, src: right });
      }
      if (equal) {
        emit({
          op: "jcc",
          cc: "p",
          target: label(blockLabel(fn.id, alternate)),
        });
        emitBranchOnCc("e", consequent, alternate, nextBlockId);
      } else if (unequal) {
        emit({
          op: "jcc",
          cc: "p",
          target: label(blockLabel(fn.id, consequent)),
        });
        emitBranchOnCc("ne", consequent, alternate, nextBlockId);
      } else {
        throw "x86-64 fused numeric branch invariant";
      }
    }

    function terminate(
      op: Terminator,
      block: Block,
      nextBlockId: number | undefined,
      fusedCondition: Instruction | undefined,
    ): void {
      switch (op.kind) {
        case "return": {
          const id = op.value;
          if (id === undefined) publish(normal, 0, 0);
          else publishValue(normal, id, typeOf(id));
          return;
        }
        case "record":
        case "record-cell":
        case "cell": {
          const alternate = blockLabel(fn.id, op.alternate);
          if (op.kind === "record") {
            const chain = dispatch?.chains.get(block.id);
            const flowBits =
              flowGuards === undefined ? 0 : (flowGuards[block.id] ?? 0);
            const nonNull = (flowBits & 2) !== 0;
            const guardProven =
              (recordGuards !== undefined && recordGuards[block.id] === 1) ||
              (flowBits & 1) !== 0;
            if (chain !== undefined) {
              const pair = layoutPairs.get(block.id);
              let covering: RecordDispatchGroup | undefined;
              if (pair !== undefined && pair.length > 0) {
                for (const group of chain.groups) {
                  if (group === undefined) throw "dispatch group invariant";
                  let all = true;
                  for (const rec of pair) {
                    if (rec === undefined || !group.records.includes(rec)) {
                      all = false;
                      break;
                    }
                  }
                  if (all) {
                    covering = group;
                    break;
                  }
                }
              }
              loadGpr(r9, op.object);
              if (covering !== undefined) {
                const coveredField = recordField(
                  covering.record,
                  covering.field,
                );
                transferField(coveredField, slot(op.slot), true);
                if (op.consequent !== nextBlockId)
                  emit({
                    op: "jmp",
                    target: label(blockLabel(fn.id, op.consequent)),
                  });
                return;
              }
              const failLabel = blockLabel(fn.id, chain.failure);
              if (!nonNull) {
                emit({ op: "test", dst: r9, src: r9 });
                branch(emit, "e", failLabel);
              }
              emit({ op: "mov", dst: r10, src: mem(9, 0) });
              for (let g = 0; g < chain.groups.length; g++) {
                const group = chain.groups[g];
                if (group === undefined) throw "dispatch group invariant";
                const lastGroup = g === chain.groups.length - 1;
                const groupField = recordField(group.record, group.field);
                const groupHit =
                  fnLabel + ":rd:" + String(block.id) + ":" + String(g);
                const groupMiss = lastGroup
                  ? failLabel
                  : fnLabel + ":rd:" + String(block.id) + ":m" + String(g);
                if (group.records.length === 1) {
                  const rec = group.records[0];
                  if (rec === undefined) throw "dispatch record invariant";
                  address(scratch, descriptor(rec));
                  const recLayout = module.records?.[rec];
                  const span =
                    recLayout === undefined
                      ? 0
                      : recordVariantDescriptorSpan(recLayout);
                  if (span > 0) {
                    emit({ op: "mov", dst: rdx, src: r10 });
                    emit({ op: "sub", dst: rdx, src: scratch });
                    emit({ op: "cmp", dst: rdx, src: imm(span) });
                    branch(emit, "a", groupMiss);
                  } else {
                    emit({ op: "cmp", dst: r10, src: scratch });
                    branch(emit, "ne", groupMiss);
                  }
                } else {
                  for (let r = 0; r < group.records.length; r++) {
                    const rec = group.records[r];
                    if (rec === undefined) throw "dispatch record invariant";
                    address(scratch, descriptor(rec));
                    const recLayout = module.records?.[rec];
                    const span =
                      recLayout === undefined
                        ? 0
                        : recordVariantDescriptorSpan(recLayout);
                    if (span > 0) {
                      emit({ op: "mov", dst: rdx, src: r10 });
                      emit({ op: "sub", dst: rdx, src: scratch });
                      emit({ op: "cmp", dst: rdx, src: imm(span) });
                      if (r === group.records.length - 1)
                        branch(emit, "a", groupMiss);
                      else branch(emit, "be", groupHit);
                    } else {
                      emit({ op: "cmp", dst: r10, src: scratch });
                      if (r === group.records.length - 1)
                        branch(emit, "ne", groupMiss);
                      else branch(emit, "e", groupHit);
                    }
                  }
                  emit({ op: "label", name: groupHit });
                }
                transferField(groupField, slot(op.slot), true);
                if (!lastGroup) {
                  emit({
                    op: "jmp",
                    target: label(blockLabel(fn.id, op.consequent)),
                  });
                  emit({ op: "label", name: groupMiss });
                }
              }
              if (op.consequent !== nextBlockId)
                emit({
                  op: "jmp",
                  target: label(blockLabel(fn.id, op.consequent)),
                });
              return;
            }
            const field = recordField(op.record, op.field);
            loadGpr(r9, op.object);
            if (!guardProven) {
              if (!nonNull) {
                emit({ op: "test", dst: r9, src: r9 });
                branch(emit, "e", alternate);
              }
              checkRecordDescriptor(9, op.record, alternate);
            } else if (
              (recordGuards === undefined || recordGuards[block.id] !== 1) &&
              !nonNull
            ) {
              emit({ op: "test", dst: r9, src: r9 });
              branch(emit, "e", alternate);
            }
            transferField(field, slot(op.slot), op.operation === "read");
            const publishState = field.presenceOffset;
            if (op.operation !== "read" && publishState !== undefined)
              emit({
                op: "mov",
                dst: { ...mem(9, publishState), width: 8 },
                src: {
                  kind: "imm8",
                  value: op.operation === "delete" ? 0 : 1,
                },
              });
            if (
              op.operation !== "read" &&
              isRootType(field.type) &&
              barrierElision?.skipTerminator[block.id] !== 1
            )
              remember();
            if (op.consequent !== nextBlockId)
              emit({
                op: "jmp",
                target: label(blockLabel(fn.id, op.consequent)),
              });
            return;
          }
          let field: RecordField;
          if (op.kind === "cell") {
            const cell = fn.environment?.cells[op.cell];
            if (cell === undefined || savedEnvironment === undefined)
              throw "borrowed environment cell invariant";
            field = {
              offset: cell.valueOffset,
              type: cell.type,
              mutable: cell.mutable,
              stateOffset: cell.stateOffset,
            };
            emit({ op: "mov", dst: r9, src: frame(savedEnvironment) });
          } else {
            field = recordField(op.record, op.field);
            const flowBits =
              flowGuards === undefined ? 0 : (flowGuards[block.id] ?? 0);
            const nonNull = (flowBits & 2) !== 0;
            const guardProven =
              (recordGuards !== undefined && recordGuards[block.id] === 1) ||
              (flowBits & 1) !== 0;
            loadGpr(r9, op.object);
            if (!guardProven) {
              if (!nonNull) {
                emit({ op: "test", dst: r9, src: r9 });
                branch(emit, "e", alternate);
              }
              checkRecordDescriptor(9, op.record, alternate);
            } else if (
              (recordGuards === undefined || recordGuards[block.id] !== 1) &&
              !nonNull
            ) {
              emit({ op: "test", dst: r9, src: r9 });
              branch(emit, "e", alternate);
            }
          }
          const state = field.stateOffset;
          if (op.operation === "write" && !field.mutable) {
            if (op.alternate !== nextBlockId)
              emit({ op: "jmp", target: label(alternate) });
            return;
          }
          if (state === undefined) throw "x86-64 record cell state invariant";
          if (op.kind === "cell" || op.initialized !== true) {
            emit({
              op: "cmp",
              dst: { ...mem(9, state), width: 8 },
              src: {
                kind: "imm8",
                value: op.operation === "initialize" ? 0 : 1,
              },
            });
            branch(emit, "ne", alternate);
          }
          transferField(field, slot(op.slot), op.operation === "read");
          const publishState =
            op.operation === "initialize" ? state : field.presenceOffset;
          if (op.operation !== "read" && publishState !== undefined)
            emit({
              op: "mov",
              dst: { ...mem(9, publishState), width: 8 },
              src: {
                kind: "imm8",
                value: 1,
              },
            });
          if (
            op.kind !== "cell" &&
            op.operation !== "read" &&
            isRootType(field.type) &&
            barrierElision?.skipTerminator[block.id] !== 1
          )
            remember();
          if (op.consequent !== nextBlockId)
            emit({
              op: "jmp",
              target: label(blockLabel(fn.id, op.consequent)),
            });
          return;
        }
        case "throw-literal":
          if (host === undefined) break;
          emit({ op: "lea", dst: rax, src: literal(op.value) });
          emit({ op: "mov", dst: frame(callResult), src: imm(3) });
          emit({ op: "mov", dst: frame(callResult + 8), src: rax });
          raise(block, callResult);
          return;
        case "throw":
          raise(block, home(op.value));
          return;
        case "trap":
          emit({ op: "jmp", target: label(trapLabel) });
          return;
        case "jump":
          if (op.target !== nextBlockId)
            emit({ op: "jmp", target: label(blockLabel(fn.id, op.target)) });
          return;
        case "branch": {
          const blockSwitch = dispatch?.switches.get(block.id);
          if (blockSwitch !== undefined) {
            const failLabel = blockLabel(fn.id, blockSwitch.failure);
            loadGpr(r9, blockSwitch.object);
            emit({ op: "test", dst: r9, src: r9 });
            branch(emit, "e", failLabel);
            emit({ op: "mov", dst: r10, src: mem(9, 0) });
            if (blockSwitch.cases.length === 1) {
              const single = blockSwitch.cases[0];
              if (single === undefined) throw "x86-64 record switch invariant";
              address(scratch, descriptor(single.record));
              const singleLayout = module.records?.[single.record];
              const singleSpan =
                singleLayout === undefined
                  ? 0
                  : recordVariantDescriptorSpan(singleLayout);
              if (singleSpan > 0) {
                emit({ op: "mov", dst: rdx, src: r10 });
                emit({ op: "sub", dst: rdx, src: scratch });
                emit({ op: "cmp", dst: rdx, src: imm(singleSpan) });
              } else {
                emit({ op: "cmp", dst: r10, src: scratch });
              }
              emitBranchOnCc(
                singleSpan > 0 ? "be" : "e",
                single.target,
                blockSwitch.failure,
                nextBlockId,
              );
              return;
            }
            const firstLocal = firstLocalRecordName,
              lastLocal = lastLocalRecordName;
            const allLocal =
              blockSwitch.cases.length >= 5 &&
              firstLocal !== undefined &&
              lastLocal !== undefined &&
              blockSwitch.cases.every(
                (entry) =>
                  entry !== undefined &&
                  entry.record < functionRecord &&
                  !recordImports.has(entry.record) &&
                  module.records?.[entry.record]?.variants === undefined,
              );
            if (
              !allLocal ||
              firstLocal === undefined ||
              lastLocal === undefined
            ) {
              for (const entry of blockSwitch.cases) {
                if (entry === undefined) throw "x86-64 record switch invariant";
                address(scratch, descriptor(entry.record));
                const entryLayout = module.records?.[entry.record];
                const entrySpan =
                  entryLayout === undefined
                    ? 0
                    : recordVariantDescriptorSpan(entryLayout);
                if (entrySpan > 0) {
                  emit({ op: "mov", dst: rdx, src: r10 });
                  emit({ op: "sub", dst: rdx, src: scratch });
                  emit({ op: "cmp", dst: rdx, src: imm(entrySpan) });
                  branch(emit, "be", blockLabel(fn.id, entry.target));
                } else {
                  emit({ op: "cmp", dst: r10, src: scratch });
                  branch(emit, "e", blockLabel(fn.id, entry.target));
                }
              }
              if (blockSwitch.failure !== nextBlockId)
                emit({ op: "jmp", target: label(failLabel) });
              return;
            }
            address(scratch, rip(firstLocal));
            emit({ op: "cmp", dst: r10, src: scratch });
            branch(emit, "b", failLabel);
            address(scratch, rip(lastLocal));
            emit({ op: "cmp", dst: r10, src: scratch });
            branch(emit, "a", failLabel);
            emit({ op: "mov", dst: rax, src: mem(10, -8) });
            const span = blockSwitch.maxRecord - blockSwitch.minRecord + 1;
            if (span <= Math.max(256, blockSwitch.cases.length * 4)) {
              if (blockSwitch.minRecord > 0)
                emit({ op: "sub", dst: rax, src: imm(blockSwitch.minRecord) });
              emit({ op: "cmp", dst: rax, src: imm(span - 1) });
              branch(emit, "a", failLabel);
              const targets = new Int32Array(span);
              for (let i = 0; i < span; i++) targets[i] = blockSwitch.failure;
              for (const entry of blockSwitch.cases) {
                if (entry === undefined) throw "x86-64 record switch invariant";
                targets[entry.record - blockSwitch.minRecord] = entry.target;
              }
              const tableLabel = fnLabel + ":rsw:" + String(block.id);
              emit({ op: "lea", dst: scratch, src: rip(tableLabel) });
              emit({ op: "shl", dst: rax, count: 3 });
              emit({ op: "add", dst: scratch, src: rax });
              emit({ op: "jmp", target: scratch });
              emit({ op: "label", name: tableLabel });
              for (let i = 0; i < span; i++) {
                emit({
                  op: "jmp",
                  target: {
                    kind: "label",
                    label: blockLabel(fn.id, targets[i] ?? blockSwitch.failure),
                    near: true,
                  },
                });
                emit({ op: "nop" });
                emit({ op: "nop" });
                emit({ op: "nop" });
              }
              return;
            }
            const ordered = blockSwitch.cases
              .slice()
              .sort((a, b) => a.record - b.record);
            let searchId = 0;
            function searchX64(
              items: readonly RecordSwitchCase[],
              lo: number,
              hi: number,
            ): void {
              if (hi - lo <= 3) {
                for (let i = lo; i < hi; i++) {
                  const entry = items[i];
                  if (entry === undefined)
                    throw "x86-64 record switch search invariant";
                  emit({ op: "cmp", dst: rax, src: imm(entry.record) });
                  branch(emit, "e", blockLabel(fn.id, entry.target));
                }
                emit({ op: "jmp", target: label(failLabel) });
                return;
              }
              const mid = (lo + hi) >>> 1;
              const pivot = items[mid];
              if (pivot === undefined)
                throw "x86-64 record switch pivot invariant";
              const rightLabel =
                fnLabel +
                ":rsw:" +
                String(block.id) +
                ":r" +
                String(searchId++);
              emit({ op: "cmp", dst: rax, src: imm(pivot.record) });
              branch(emit, "e", blockLabel(fn.id, pivot.target));
              branch(emit, "a", rightLabel);
              searchX64(items, lo, mid);
              emit({ op: "label", name: rightLabel });
              searchX64(items, mid + 1, hi);
            }
            searchX64(ordered, 0, ordered.length);
            return;
          }
          if (currentFusion !== undefined && currentFusion.test !== undefined) {
            if (currentFusion.hit !== nextBlockId)
              emit({
                op: "jmp",
                target: label(blockLabel(fn.id, currentFusion.hit)),
              });
            return;
          }
          if (knownBoolTrue?.has(op.condition) === true) {
            if (op.consequent !== nextBlockId)
              emit({
                op: "jmp",
                target: label(blockLabel(fn.id, op.consequent)),
              });
            return;
          }
          if (knownBoolFalse?.has(op.condition) === true) {
            if (op.alternate !== nextBlockId)
              emit({
                op: "jmp",
                target: label(blockLabel(fn.id, op.alternate)),
              });
            return;
          }
          if (fusedCondition !== undefined) {
            emitFusedBranch(
              fusedCondition,
              op.consequent,
              op.alternate,
              nextBlockId,
            );
            return;
          }
          {
            const gr = gprRegOf.get(op.condition);
            if (gr !== undefined)
              emit({ op: "test", dst: gpr(gr), src: gpr(gr) });
            else
              emit({ op: "cmp", dst: frame(home(op.condition)), src: imm(0) });
          }
          emitBranchOnCc("ne", op.consequent, op.alternate, nextBlockId);
          return;
        }
      }
      fail("UNSUPPORTED", "unsupported terminator " + op.kind);
    }

    if (managed !== undefined) emit({ op: "align-entry" });
    emit({ op: "label", name: fnLabel });
    const cfi = frameRows(emit, fnLabel);
    const saved = [returnSave, frameSave];
    if (host !== undefined) {
      const enter = fnLabel + ":enter";
      // Test the subtraction before touching the frame, with libc headroom.
      const overflow = fnLabel + ":overflow";
      emit({ op: "mov", dst: scratch, src: rsp });
      emit({ op: "sub", dst: scratch, src: mem(7, nativeStackLimitOffset) });
      branch(emit, "b", overflow);
      emit({
        op: "cmp",
        dst: scratch,
        src: imm(frameBytes + 8 + nativeCStackReserveBytes),
      });
      branch(emit, "ae", enter);
      emit({ op: "label", name: overflow });
      emit({ op: "mov", dst: mem(1, resultPayload), src: imm(0) });
      emit({
        op: "mov",
        dst: rax,
        src: bits(
          nativeStackOverflowPayload % 4294967296,
          Math.floor(nativeStackOverflowPayload / 4294967296),
        ),
      });
      emit({ op: "mov", dst: mem(1, resultPayload + 8), src: rax });
      emit({ op: "mov", dst: mem(1, 0), src: imm(thrown) });
      emit({ op: "mov", dst: eax, src: imm(thrown) });
      emit({ op: "ret" });
      emit({ op: "label", name: enter });
    }
    emit({ op: "push", src: rbp });
    if (host !== undefined) cfi.record(dwarfStackPointer, 16, saved);
    emit({ op: "mov", dst: rbp, src: rsp });
    if (host !== undefined) cfi.record(dwarfFramePointer, 16, saved);
    emit({ op: "sub", dst: rsp, src: imm(frameBytes) });
    emit({ op: "mov", dst: frame(savedRbx), src: contextReg });
    const allSaves: UnwindSave[] = [
      returnSave,
      frameSave,
      { register: dwarfRbx, offset: -16 + savedRbx },
    ];
    for (let k = 0; k < usedCalleeRegs.length; k++) {
      const reg = usedCalleeRegs[k];
      const off = savedCalleeOff[k];
      if (reg === undefined || off === undefined)
        throw "x86-64 callee save invariant";
      emit({ op: "mov", dst: frame(off), src: gpr(reg) });
      allSaves.push({ register: reg, offset: -16 + off });
    }
    if (host !== undefined) cfi.record(dwarfFramePointer, 16, allSaves);
    emit({ op: "mov", dst: contextReg, src: context });
    emit({ op: "mov", dst: frame(savedResult), src: result });
    if (savedContext !== undefined)
      emit({ op: "mov", dst: frame(savedContext), src: contextReg });
    if (savedEnvironment !== undefined)
      emit({ op: "mov", dst: frame(savedEnvironment), src: environment });
    const receiverSlot = fn.receiverSlot;
    if (receiverSlot !== undefined) {
      const offset = slot(receiverSlot),
        absent = fnLabel + ":receiver-absent";
      emit({ op: "mov", dst: frame(offset), src: imm(0) });
      emit({ op: "mov", dst: frame(offset + 8), src: imm(0) });
      emit({ op: "test", dst: receiver, src: receiver });
      emit({ op: "jcc", cc: "e", target: label(absent) });
      copy(emit, mem(2, 0), frame(offset));
      copy(emit, mem(2, 8), frame(offset + 8));
      emit({ op: "label", name: absent });
    }
    const args = argumentsByFunction[fn.id];
    if (args === undefined) throw "parameter layout invariant";
    for (const arg of args) {
      if (arg === undefined) throw "parameter invariant";
      const ir = slotIntReg[arg.slot] ?? -1;
      if (ir >= 0) {
        if (arg.kind === "float")
          emit({ op: "cvttsd2si", dst: gpr(ir), src: xmm(arg.index) });
        else if (arg.kind === "stack")
          emit({ op: "cvttsd2si", dst: gpr(ir), src: frame(16 + arg.index) });
        else throw "x86-64 int parameter kind invariant";
        continue;
      }
      const gr = slotGprReg[arg.slot] ?? -1;
      if (gr >= 0) {
        if (arg.kind === "integer")
          emit({ op: "mov", dst: gpr(gr), src: gpr(arg.index) });
        else if (arg.kind === "stack")
          emit({ op: "mov", dst: gpr(gr), src: frame(16 + arg.index) });
        else throw "x86-64 gpr parameter kind invariant";
        continue;
      }
      const xr = slotXmmReg[arg.slot] ?? -1;
      if (xr >= 0) {
        if (arg.kind === "float")
          emit({ op: "movsd", dst: xmm(xr), src: xmm(arg.index) });
        else if (arg.kind === "integer")
          bitsFloat(emit, xmm(xr), gpr(arg.index));
        else emit({ op: "movsd", dst: xmm(xr), src: frame(16 + arg.index) });
        continue;
      }
      const offset = slot(arg.slot);
      if (arg.kind === "float")
        emit({ op: "movsd", dst: frame(offset), src: xmm(arg.index) });
      else {
        const source =
          arg.kind === "integer" ? gpr(arg.index) : frame(16 + arg.index);
        if (scalarByteLength(arg.type) === 16) {
          emit({ op: "mov", dst: scratch, src: source });
          copy(emit, mem(11, 0), frame(offset));
          copy(emit, mem(11, 8), frame(offset + 8));
        } else if (arg.kind === "integer") {
          emit({ op: "mov", dst: frame(offset), src: gpr(arg.index) });
        } else {
          emit({ op: "mov", dst: rax, src: source });
          emit({ op: "mov", dst: frame(offset), src: rax });
        }
      }
    }
    if (entryLiveSlots !== undefined) {
      const paramSlots = new Uint8Array(fn.slots.length);
      for (const p of fn.parameters) {
        if (p !== undefined) paramSlots[p] = 1;
      }
      const zeroedGprs = new Uint8Array(16);
      const zeroedXmms = new Uint8Array(16);
      for (let s = 0; s < fn.slots.length; s++) {
        if (entryLiveSlots[s] !== 1 || paramSlots[s] === 1) continue;
        const ir = slotIntReg[s] ?? -1;
        if (ir >= 0 && zeroedGprs[ir] === 0) {
          zeroedGprs[ir] = 1;
          emit({ op: "xor", dst: word(ir), src: word(ir) });
          continue;
        }
        const gr = slotGprReg[s] ?? -1;
        if (gr >= 0 && zeroedGprs[gr] === 0) {
          zeroedGprs[gr] = 1;
          emit({ op: "xor", dst: word(gr), src: word(gr) });
          continue;
        }
        const xr = slotXmmReg[s] ?? -1;
        if (xr >= 0 && zeroedXmms[xr] === 0) {
          zeroedXmms[xr] = 1;
          if (fn.slots[s] === "optional-number") {
            emit({ op: "mov", dst: rax, src: absent });
            bitsFloat(emit, xmm(xr), rax);
          } else {
            emit({ op: "xorpd", dst: xmm(xr), src: xmm(xr) });
          }
        }
      }
    }
    if (signpost !== undefined) {
      if (signpost.metrics === true) {
        const arg =
          signpost.force === undefined
            ? undefined
            : fn.parameters[signpost.force];
        collectionBefore(
          emit,
          fnLabel,
          frame(requireSavedContext()),
          metric,
          arg === undefined ? undefined : frame(slot(arg)),
        );
      }
      interval(signpost, false);
    }
    if (fn.entry !== 0)
      emit({ op: "jmp", target: label(blockLabel(fn.id, fn.entry)) });
    if (debugSpans) {
      const debug = fn.debug;
      const parameters: X64DebugParameter[] = [];
      if (debug !== undefined) {
        const overwritten = new Set<number>();
        for (const block of fn.blocks) {
          if (block === undefined) throw "debug block invariant";
          if (block.exception !== undefined)
            overwritten.add(block.exception.slot);
          for (const op of block.instructions)
            if (op?.kind === "store") overwritten.add(op.slot);
        }
        for (const binding of debug.slots) {
          if (binding === undefined) throw "debug slot invariant";
          const variable = debug.variables[binding.variable];
          const type = fn.slots[binding.slot];
          if (
            variable !== undefined &&
            variable.parameter === true &&
            variable.inline === undefined &&
            fn.parameters.includes(binding.slot) &&
            !overwritten.has(binding.slot) &&
            (type === "number" || type === "boolean")
          )
            parameters.push({
              name: variable.name,
              start: variable.start,
              end: variable.end,
              type,
              frameOffset: slot(binding.slot),
            });
        }
      }
      debugFrames.set(fn.id, parameters);
      emit({ op: "label", name: fnLabel + ":debug-body" });
    }
    for (let blockIndex = 0; blockIndex < fn.blocks.length; blockIndex++) {
      const block = fn.blocks[blockIndex];
      if (block === undefined) throw "block invariant";
      if (dispatch?.fused[block.id] === 1) continue;
      let nextIdx = blockIndex + 1;
      while (
        nextIdx < fn.blocks.length &&
        dispatch?.fused[fn.blocks[nextIdx]?.id ?? -1] === 1
      )
        nextIdx++;
      const nextBlockId = fn.blocks[nextIdx]?.id;
      blockId = block.id;
      currentFusion = fusedAccesses.get(block.id);
      emit({ op: "label", name: blockLabel(fn.id, block.id) });
      if (pollHeaders.has(block.id) || (pollEntry && block.id === fn.entry))
        workerStopPoll();
      const term = block.terminator;
      const lastIndex = block.instructions.length - 1;
      let fusedCondition: Instruction | undefined = undefined;
      for (let index = 0; index < block.instructions.length; index++) {
        const op = block.instructions[index];
        if (op === undefined) throw "instruction invariant";
        if (
          currentFusion !== undefined &&
          currentFusion.skipped.indexOf(index) >= 0
        )
          continue;
        const opId = instructionResult(op);
        if (
          currentFusion !== undefined &&
          opId !== undefined &&
          currentFusion.test === opId &&
          currentFusion.access !== opId
        )
          continue;
        const blockSwitch = dispatch?.switches.get(block.id);
        if (
          index === lastIndex &&
          blockSwitch !== undefined &&
          op.kind === "record-has" &&
          op.id === blockSwitch.condition
        )
          break;
        if (
          index === lastIndex &&
          term.kind === "branch" &&
          (currentFusion === undefined || currentFusion.test === undefined) &&
          knownBoolTrue?.has(term.condition) !== true &&
          knownBoolFalse?.has(term.condition) !== true &&
          canFuseBranchCondition(op, term.condition)
        ) {
          fusedCondition = op;
          break;
        }
        span = { start: op.start, end: op.end };
        markSource(span);
        instruction(op, block, index);
      }
      span = { start: term.start, end: term.end };
      markSource(span);
      terminate(term, block, nextBlockId, fusedCondition);
      currentFusion = undefined;
    }
    if (
      coldAllocations.length > 0 ||
      coldDeniedDirect.length > 0 ||
      coldDeniedByHandler.size > 0 ||
      needsDirectRethrow ||
      handlerRethrowLabels.size > 0
    ) {
      if (debugSpans) markSource({ start: 0, end: 0 });
      for (const cold of coldAllocations) {
        if (cold === undefined) continue;
        blockId = cold.block.id;
        span = cold.span;
        if (debugSpans && span !== undefined) markSource(span);
        emit({ op: "label", name: cold.slow });
        emit({ op: "mov", dst: frame(savedAllocationSize), src: r10 });
        callAllocator(cold.block, cold.index, cold.site);
        emit({ op: "movsd", dst: x0, src: frame(callResult + resultPayload) });
        emit({ op: "mov", dst: r10, src: frame(savedAllocationSize) });
        emit({ op: "call", target: label(allocateFinishLabel) });
        emit({ op: "jmp", target: label(cold.resume) });
      }
      if (debugSpans) markSource({ start: 0, end: 0 });
      if (coldDeniedDirect.length > 0) {
        for (const deniedName of coldDeniedDirect) {
          if (deniedName !== undefined) emit({ op: "label", name: deniedName });
        }
        emitAllocationFailure(undefined);
      }
      for (const [, entry] of coldDeniedByHandler) {
        if (entry === undefined) continue;
        for (const deniedName of entry.labels) {
          if (deniedName !== undefined) emit({ op: "label", name: deniedName });
        }
        emitAllocationFailure(entry);
      }
      if (needsDirectRethrow) {
        emit({ op: "label", name: directRethrowLabel });
        emit({ op: "cmp", dst: eax, src: imm(thrown) });
        emit({ op: "jcc", cc: "ne", target: label(trapLabel) });
        publish(thrown, callResult + resultPayload, 16);
      }
      for (const [, handler] of handlerRethrowLabels) {
        if (handler === undefined) continue;
        emit({ op: "label", name: handler.label });
        emit({ op: "cmp", dst: eax, src: imm(thrown) });
        emit({ op: "jcc", cc: "ne", target: label(trapLabel) });
        raiseToHandler(
          handler.target,
          handler.slot,
          callResult + resultPayload,
        );
      }
    }
    emit({ op: "label", name: done });
    if (debugSpans) markSource({ start: 0, end: 0 });
    if (signpost !== undefined) {
      if (signpost.metrics === true) {
        collectionAfter(emit, frame(requireSavedContext()), metric);
        probes.probe("gc__end", collectionProbeArguments);
      }
      interval(signpost, true);
    }
    for (let k = usedCalleeRegs.length - 1; k >= 0; k--) {
      const reg = usedCalleeRegs[k];
      const off = savedCalleeOff[k];
      if (reg === undefined || off === undefined)
        throw "x86-64 callee restore invariant";
      emit({ op: "mov", dst: gpr(reg), src: frame(off) });
    }
    emit({ op: "mov", dst: contextReg, src: frame(savedRbx) });
    emit({ op: "mov", dst: rsp, src: rbp });
    emit({ op: "pop", dst: rbp });
    if (host !== undefined) cfi.record(dwarfStackPointer, 8, [returnSave]);
    emit({ op: "ret" });
    emit({ op: "label", name: fnEnd });
    if (host !== undefined) {
      for (const range of resolveUnwind(
        [{ start: fnLabel, end: fnEnd, rule: "rows", rows: cfi.rows }],
        assembler.labels,
      ))
        if (range !== undefined) resolvedUnwind.push(range);
    }
    if (callSites.length > 0 && stackMapBuilder !== undefined) {
      const builder = stackMapBuilder;
      const fnStart = assembler.labels.get(fnLabel);
      if (fnStart === undefined)
        throw "x86-64 safepoint function label invariant";
      const fnEntries: SafepointEntry[] = [];
      emitFrameStackMaps(
        fn,
        frameBytes,
        slots,
        homes,
        types,
        callSites,
        fn.closureEnvironment === undefined ? undefined : savedEnvironment,
        (siteLabel, map) => {
          const offset = assembler.labels.get(siteLabel);
          if (offset === undefined) throw "x86-64 safepoint label invariant";
          fnEntries.push({ start: fnStart, offset, map: map.slice() });
        },
        registerHomedValues,
        elidedStringLiterals,
      );
      builder.addFunction(fnStart, fnEntries);
    }
    const debugBody = fnLabel + ":debug-body";
    assembler.endScope(
      (name) =>
        name === fnLabel ||
        name === fnEnd ||
        name === debugBody ||
        name === done ||
        (debugSpans && name.startsWith("source:")),
    );
  }

  function stringEqualLeaf(): void {
    // Inputs: R9 left string, R10 right string (both non-null, distinct),
    // EAX equal 32-bit length. Returns EAX = 1 if equal, 0 otherwise.
    // Preserves RDI, RSI, R9, R10, R11, RBX, R12..R15, and all XMMs.
    const oneByte = stringEqualLabel + ":one-byte";
    const long = stringEqualLabel + ":long";
    const loop = stringEqualLabel + ":loop";
    const equal = stringEqualLabel + ":equal";
    const diff = stringEqualLabel + ":diff";
    const tmp = gpr(8);
    emit({ op: "label", name: stringEqualLabel });
    emit({ op: "mov", dst: tmp, src: mem(9, 0) });
    emit({ op: "cmp", dst: tmp, src: mem(10, 0) });
    branch(emit, "ne", diff);
    emit({ op: "test", dst: eax, src: eax });
    branch(emit, "e", equal);
    emit({ op: "mov", dst: word(1), src: eax });
    emit({
      op: "test",
      dst: { ...mem(9, 6), width: 8 },
      src: { kind: "imm8", value: 1 },
    });
    branch(emit, "ne", oneByte);
    emit({ op: "shl", dst: result, count: 1 });
    emit({ op: "label", name: oneByte });
    emit({ op: "cmp", dst: result, src: imm(8) });
    branch(emit, "a", long);
    emit({ op: "mov", dst: tmp, src: mem(9, nativeStringDataOffset) });
    emit({ op: "xor", dst: tmp, src: mem(10, nativeStringDataOffset) });
    emit({ op: "neg", dst: word(1) });
    emit({ op: "shl", dst: word(1), count: 3 });
    emit({ op: "shl", dst: tmp, count: "cl" });
    emit({ op: "xor", dst: eax, src: eax });
    emit({ op: "test", dst: tmp, src: tmp });
    emit({ op: "setcc", cc: "e", dst: byte(0) });
    emit({ op: "ret" });
    emit({ op: "label", name: long });
    emit({ op: "sub", dst: result, src: imm(8) });
    emit({ op: "xor", dst: edx, src: edx });
    emit({ op: "label", name: loop });
    emit({
      op: "mov",
      dst: tmp,
      src: {
        kind: "mem",
        width: 64,
        address: {
          kind: "base",
          base: 9,
          index: 2,
          scale: 1,
          disp: nativeStringDataOffset,
        },
      },
    });
    emit({
      op: "cmp",
      dst: tmp,
      src: {
        kind: "mem",
        width: 64,
        address: {
          kind: "base",
          base: 10,
          index: 2,
          scale: 1,
          disp: nativeStringDataOffset,
        },
      },
    });
    branch(emit, "ne", diff);
    emit({ op: "add", dst: receiver, src: imm(8) });
    emit({ op: "cmp", dst: receiver, src: result });
    branch(emit, "b", loop);
    emit({
      op: "mov",
      dst: tmp,
      src: {
        kind: "mem",
        width: 64,
        address: {
          kind: "base",
          base: 9,
          index: 1,
          scale: 1,
          disp: nativeStringDataOffset,
        },
      },
    });
    emit({
      op: "cmp",
      dst: tmp,
      src: {
        kind: "mem",
        width: 64,
        address: {
          kind: "base",
          base: 10,
          index: 1,
          scale: 1,
          disp: nativeStringDataOffset,
        },
      },
    });
    branch(emit, "ne", diff);
    emit({ op: "label", name: equal });
    emit({ op: "mov", dst: eax, src: imm(1) });
    emit({ op: "ret" });
    emit({ op: "label", name: diff });
    emit({ op: "xor", dst: eax, src: eax });
    emit({ op: "ret" });
  }

  function collectorLeaves(): void {
    // Allocation from a reused nursery (or an old range released by a
    // major) must still produce cleared storage, including record padding.
    emit({ op: "label", name: clearAllocationLabel });
    emit({ op: "mov", dst: context, src: rax });
    emit({ op: "mov", dst: result, src: gpr(10) });
    const clear = clearAllocationLabel + ":word";
    emit({ op: "label", name: clear });
    emit({ op: "mov", dst: mem(7, 0), src: imm(0) });
    emit({ op: "add", dst: context, src: imm(8) });
    emit({ op: "sub", dst: result, src: imm(8) });
    branch(emit, "ne", clear);
    emit({ op: "ret" });

    // Prepare allocator arguments: RBX = context, RCX = result area, R10 = size.
    emit({ op: "label", name: allocateCallLabel });
    emit({ op: "mov", dst: context, src: contextReg });
    emit({
      op: "mov",
      dst: environment,
      src: mem(3, allocatorEnvironmentOffset),
    });
    emit({ op: "xor", dst: receiver, src: receiver });
    emit({ op: "cvtsi2sd", dst: xmm(0), src: gpr(10) });
    emit({ op: "ret" });

    // Validate allocator return in XMM0, size in R10, context in RBX; return address in RAX.
    emit({ op: "label", name: allocateFinishLabel });
    emit({ op: "cvttsd2si", dst: rax, src: xmm(0) });
    emit({ op: "cvtsi2sd", dst: xmm(1), src: rax });
    emit({ op: "ucomisd", dst: xmm(0), src: xmm(1) });
    branch(emit, "p", trapLabel);
    branch(emit, "ne", trapLabel);
    emit({ op: "test", dst: rax, src: imm(7) });
    branch(emit, "ne", trapLabel);
    emit({ op: "mov", dst: scratch, src: mem(3, managedLengthOffset) });
    emit({ op: "sub", dst: scratch, src: gpr(10) });
    branch(emit, "b", trapLabel);
    emit({ op: "cmp", dst: rax, src: scratch });
    branch(emit, "a", trapLabel);
    emit({ op: "add", dst: rax, src: mem(3, managedBaseOffset) });
    emit({ op: "ret" });

    // Context in RBX, written object in R9. Only old objects may have an
    // edge to the next nursery. The serial dirty bit deduplicates the queue.
    emit({ op: "label", name: rememberLabel });
    const done = rememberLabel + ":done";
    const overflow = rememberLabel + ":overflow";
    emit({ op: "mov", dst: scratch, src: mem(3, allocationStateOffset) });
    emit({ op: "cmp", dst: { ...mem(11, 24), width: 32 }, src: imm(0) });
    branch(emit, "e", done);
    emit({ op: "mov", dst: rax, src: gpr(9) });
    emit({ op: "sub", dst: rax, src: mem(3, managedBaseOffset) });
    emit({
      op: "mov",
      dst: gpr(10),
      src: mem(11, nativeGenerationalOldTopOffset),
    });
    emit({ op: "cmp", dst: rax, src: gpr(10) });
    branch(emit, "ae", done);
    emit({ op: "mov", dst: gpr(10), src: rax });
    emit({ op: "shr", dst: gpr(10), count: 6 });
    emit({ op: "add", dst: gpr(10), src: mem(11, 32) });
    emit({ op: "mov", dst: result, src: rax });
    emit({ op: "shr", dst: result, count: 3 });
    emit({ op: "and", dst: result, src: imm(7) });
    emit({ op: "mov", dst: word(8), src: imm(1) });
    emit({ op: "shl", dst: word(8), count: "cl" });
    const card: Memory<8> = { ...mem(10, 0), width: 8 };
    emit({ op: "test", dst: card, src: byte(8) });
    branch(emit, "ne", done);
    emit({ op: "or", dst: card, src: byte(8) });
    emit({ op: "mov", dst: word(8), src: { ...mem(11, 48), width: 32 } });
    emit({ op: "cmp", dst: word(8), src: { ...mem(11, 52), width: 32 } });
    branch(emit, "ae", overflow);
    emit({ op: "cvtsi2sd", dst: xmm(0), src: rax });
    emit({ op: "mov", dst: gpr(10), src: mem(11, 40) });
    emit({
      op: "movsd",
      dst: {
        kind: "mem",
        width: 64,
        address: { kind: "base", base: 10, index: 8, scale: 8, disp: 0 },
      },
      src: xmm(0),
    });
    emit({ op: "add", dst: { ...mem(11, 48), width: 32 }, src: imm(1) });
    emit({ op: "ret" });
    emit({ op: "label", name: overflow });
    emit({ op: "mov", dst: { ...mem(11, 56), width: 32 }, src: imm(1) });
    emit({ op: "label", name: done });
    emit({ op: "ret" });
  }

  try {
    if (
      generational &&
      !trackedManagedWrites(module, undefined, trustedExecutableCode)
    )
      fail(
        "INVALID_IR",
        "generational mutator requires tracked managed writes",
      );
    for (const fn of module.functions) {
      if (fn === undefined) throw "function invariant";
      const args = argumentLayout(fn);
      argumentsByFunction.push(args);
      let parameters = "";
      for (const arg of args)
        if (arg !== undefined) parameters += ":" + arg.type;
      signatures.push({
        parameters,
        name: "signature:" + fn.returnType + parameters,
      });
    }
    const abi = managed?.bindings;
    if (abi !== undefined) {
      const witnesses = new Uint8Array(module.functions.length);
      for (const fn of module.functions) {
        if (fn === undefined) throw "managed function invariant";
        for (const block of fn.blocks) {
          if (block === undefined) throw "managed block invariant";
          for (const op of block.instructions)
            if (op?.kind === "function-new" || op?.kind === "call-indirect")
              witnesses[op.target] =
                (witnesses[op.target] ?? 0) |
                (op.kind === "function-new" ? 1 : 2);
        }
      }
      brand = bindManagedABI(
        module,
        abi,
        witnesses,
        {
          requests: abiRequests,
          entries: entryImports,
          signatures: signatureImports,
          records: recordImports,
        },
        (code, message) => fail(code, message),
      );
      for (let index = 0; index < abiRequests.length; index++)
        importedAddress(index);
    }
    const published = managed;
    const moduleRecords = module.records;
    if (moduleRecords !== undefined) {
      for (let record = 0; record < moduleRecords.length; record++) {
        if (recordImports.has(record)) continue;
        descriptor(record);
        const name = "record:" + String(record);
        if (firstLocalRecordName === undefined) firstLocalRecordName = name;
        lastLocalRecordName = name;
      }
    }
    if (published !== undefined) {
      descriptor(functionRecord);
      for (const record of published.records)
        if (record !== undefined) descriptor(record);
      for (const fn of published.functions) if (fn !== undefined) signature(fn);
    }
    let needsStringEqualLeaf = false;
    for (const fn of module.functions) {
      if (fn === undefined) throw "function invariant";
      if (fn.import !== true) {
        if (
          fn.name.startsWith(uncheckedListReadPrefix) &&
          (fn.returnType === "optional-reference" ||
            fn.returnType === "optional-string") &&
          fn.parameters.length === 3 &&
          fn.slots[0] === "optional-reference" &&
          fn.slots[1] === "reference" &&
          fn.slots[2] === "number"
        )
          listReadModes[fn.id] = 1;
        else if (
          fn.name.startsWith(cachedListReadPrefix) &&
          (fn.returnType === "optional-reference" ||
            fn.returnType === "optional-string") &&
          fn.parameters.length === 3 &&
          fn.slots[0] === "optional-reference" &&
          fn.slots[1] === "reference" &&
          fn.slots[2] === "number"
        )
          listReadModes[fn.id] = 2;
        else if (
          fn.name.startsWith(uncheckedListWritePrefix) &&
          fn.returnType === "void" &&
          fn.parameters.length === 4 &&
          fn.slots[0] === "reference" &&
          fn.slots[1] === "reference" &&
          fn.slots[2] === "number" &&
          (fn.slots[3] === "optional-reference" ||
            fn.slots[3] === "optional-string")
        )
          listWriteUnchecked[fn.id] = 1;
        else if (
          fn.name.startsWith(listVectorPrefix) &&
          fn.returnType === "optional-reference" &&
          fn.parameters.length === 1 &&
          fn.parameters[0] === 0 &&
          fn.slots[0] === "optional-reference"
        ) {
          for (const block of fn.blocks) {
            const t = block?.terminator;
            if (t !== undefined && t.kind === "record") {
              if (
                t.operation === "read" &&
                t.field === 1 &&
                module.records?.[t.record]?.fields[1] !== undefined
              )
                listVectorHeaders[fn.id] = t.record + 1;
              break;
            }
          }
        } else if (
          fn.name.startsWith("__tint_list_length$") &&
          fn.returnType === "optional-number" &&
          fn.parameters.length === 1 &&
          fn.parameters[0] === 0 &&
          fn.slots[0] === "optional-reference"
        ) {
          for (const block of fn.blocks) {
            const t = block?.terminator;
            if (t !== undefined && t.kind === "record") {
              if (
                t.operation === "read" &&
                t.field === 0 &&
                module.records?.[t.record]?.fields[0]?.type === "number"
              )
                listLengthHeaders[fn.id] = t.record + 1;
              break;
            }
          }
        }
      }
      for (const block of fn.blocks) {
        if (block === undefined) throw "block invariant";
        for (const op of block.instructions) {
          if (op === undefined) continue;
          if (
            host !== undefined &&
            !needsStringEqualLeaf &&
            (op.kind === "general-equal" ||
              op.kind === "general-kind" ||
              op.kind === "general-value" ||
              op.kind === "error-message" ||
              op.kind === "string-literal" ||
              op.kind === "string-allocate" ||
              op.kind === "string-concat" ||
              op.kind === "string-slice" ||
              op.kind === "string-from-code-units" ||
              op.kind === "string-from-latin1" ||
              op.kind === "string-from-utf16" ||
              op.kind === "string-from-utf8" ||
              op.kind === "string-ascii-case" ||
              op.kind === "string-value" ||
              op.kind === "string-wrap" ||
              op.kind === "reference-string")
          )
            needsStringEqualLeaf = true;
          if (op.kind !== "function-new") continue;
          const shape = signatures[op.target];
          if (shape === undefined) throw "function signature invariant";
          signature(op.target);
          addressTakenSignatures.add(shape.name);
          let matches = discardSignatures.get(shape.parameters);
          if (matches === undefined) {
            matches = new Set<string>();
            discardSignatures.set(shape.parameters, matches);
          }
          matches.add(shape.name);
        }
      }
      if (host !== undefined && !needsStringEqualLeaf) {
        if (fn.returnType === "string" || fn.returnType === "optional-string") {
          needsStringEqualLeaf = true;
        } else {
          for (const slotType of fn.slots) {
            if (slotType === "string" || slotType === "optional-string") {
              needsStringEqualLeaf = true;
              break;
            }
          }
        }
      }
    }
    wordReturns =
      managed === undefined
        ? provenWordReturns(module, 2000000, 200000)
        : undefined;
    noSafepoints = generational
      ? provenNoSafepoints(module, 10000000)
      : undefined;
    stableGuards = stableDescriptors(module);
    recordFlows =
      managed === undefined
        ? provenRecordFlows(module, 10000000, false)
        : undefined;
    scriptEntryFields =
      managed === undefined
        ? provenScriptEntryFields(module, 10000000)
        : undefined;
    // Emit the trap target and collector leaves before function bodies so each
    // function's endScope resolves and drops those high-frequency fixups
    // immediately instead of retaining millions of fixup records until finish.
    const leafPrologueStart = "tint:leaf-prologue";
    const leafPrologueEnd = leafPrologueStart + ":end";
    assembler.beginScope();
    emit({ op: "label", name: leafPrologueStart });
    emit({ op: "label", name: trapLabel });
    emit({ op: "ud2" });
    if (generational) collectorLeaves();
    if (needsStringEqualLeaf) stringEqualLeaf();
    emit({ op: "label", name: leafPrologueEnd });
    if (host !== undefined) {
      for (const range of resolveUnwind(
        [
          {
            start: leafPrologueStart,
            end: leafPrologueEnd,
            rule: "leaf",
            rows: [],
          },
        ],
        assembler.labels,
      ))
        if (range !== undefined) resolvedUnwind.push(range);
    }
    assembler.endScope(
      (name) =>
        name === trapLabel ||
        name === clearAllocationLabel ||
        name === allocateCallLabel ||
        name === allocateFinishLabel ||
        name === rememberLabel ||
        name === stringEqualLabel,
    );
    for (let index = 0; index < module.functions.length; index++) {
      const fn = module.functions[index];
      if (fn === undefined) throw "function invariant";
      functionId = fn.id;
      blockId = undefined;
      span = undefined;
      if (generational && fn.environment !== undefined)
        for (const cell of fn.environment.cells) {
          if (cell === undefined) throw "environment cell invariant";
          if (isRootType(cell.type))
            fail(
              "INVALID_IR",
              "generational mutator cannot track a borrowed reference environment",
            );
        }
      if (fn.import !== true) body(fn);
      releaseFunction?.(fn.id);
    }
    // A declaration by itself also needs a linker binding.
    for (const fn of module.functions) {
      if (fn?.import !== true) continue;
      if (entryImports.has(fn.id)) continue;
      functionId = fn.id;
      blockId = undefined;
      span = undefined;
      fail("UNSUPPORTED", "unsupported managed import " + fn.name);
    }
    functionId = undefined;
    blockId = undefined;
    span = undefined;
    const leafStart = "tint:leaf-helpers";
    const leafEnd = leafStart + ":end";
    emit({ op: "label", name: leafStart });
    numbers.helpers();
    probes.emitStubs();
    if (jitDebug) {
      emit({ op: "label", name: debugRegister });
      emit({ op: "nop" });
      emit({ op: "ret" });
    }
    emit({ op: "label", name: leafEnd });
    if (host !== undefined)
      unwind.push({ start: leafStart, end: leafEnd, rule: "leaf", rows: [] });
    if (needsCollectorWorker) {
      // SysV void*(void*) entry. The permanent work closure gets its own
      // bounded, nonallocating context, with no mutator stack or root chain.
      const rsp = gpr(4);
      const rbp = gpr(5);
      const rdi = gpr(7);
      const rsi = gpr(6);
      const rdx = gpr(2);
      const rcx = gpr(1);
      const entry = gpr(11);
      const done = collectorWorker + ":done";
      const end = collectorWorker + ":end";
      const saveOffset = contextBytes + resultBytes;
      const bytes = saveOffset + (far ? 16 : 0);
      const cfi = frameRows(emit, collectorWorker);
      const saved = [returnSave, frameSave];
      emit({ op: "label", name: collectorWorker });
      emit({ op: "push", src: rbp });
      cfi.record(dwarfStackPointer, 16, saved);
      emit({ op: "sub", dst: rsp, src: imm(bytes) });
      cfi.record(dwarfStackPointer, bytes + 16, saved);
      if (far) {
        emit({ op: "mov", dst: mem(4, saveOffset), src: gpr(14) });
        emit({ op: "mov", dst: mem(4, saveOffset + 8), src: gpr(15) });
        const farSaved = saved.slice();
        farSaved.push(
          { register: 14, offset: -32 },
          { register: 15, offset: -24 },
        );
        cfi.record(dwarfStackPointer, bytes + 16, farSaved);
      }
      for (let offset = 0; offset < contextBytes; offset += 8)
        emit({ op: "mov", dst: mem(4, offset), src: imm(0) });
      emit({ op: "lea", dst: rax, src: mem(4, -262144) });
      emit({ op: "mov", dst: mem(4, nativeStackLimitOffset), src: rax });
      emit({ op: "cvtsi2sd", dst: xmm(0), src: rdi });
      emit({ op: "mov", dst: rax, src: mem(7, 0) });
      emit({
        op: "mov",
        dst: rsi,
        src: mem(0, nativeFunctionEnvironmentOffset),
      });
      emit({ op: "mov", dst: entry, src: mem(0, nativeFunctionEntryOffset) });
      emit({ op: "mov", dst: rdi, src: rsp });
      emit({ op: "xor", dst: word(2), src: word(2) });
      emit({ op: "lea", dst: rcx, src: mem(4, contextBytes) });
      emit({ op: "xor", dst: word(5), src: word(5) });
      emit({ op: "call", target: entry });
      emit({ op: "cmp", dst: eax, src: imm(normal) });
      emit({ op: "mov", dst: eax, src: imm(70) });
      branch(emit, "ne", done);
      emit({
        op: "cvttsd2si",
        dst: rax,
        src: mem(4, contextBytes + resultPayload),
      });
      emit({ op: "label", name: done });
      if (far) {
        emit({ op: "mov", dst: gpr(14), src: mem(4, saveOffset) });
        emit({ op: "mov", dst: gpr(15), src: mem(4, saveOffset + 8) });
      }
      emit({ op: "add", dst: rsp, src: imm(bytes) });
      cfi.record(dwarfStackPointer, 16, [returnSave, frameSave]);
      emit({ op: "pop", dst: rbp });
      cfi.record(dwarfStackPointer, 8, [returnSave]);
      emit({ op: "ret" });
      emit({ op: "label", name: end });
      unwind.push({
        start: collectorWorker,
        end,
        rule: "rows",
        rows: cfi.rows,
      });
    }
    if (callbackThunks.size !== 0) {
      emit({ op: "label", name: callbackThunksLabel });
      for (const [site, thunk] of callbackThunks) {
        if (thunk === undefined) throw "callback thunk invariant";
        unwind.push(
          emitCallbackThunk({
            emit,
            site,
            thunk,
            call: foreign,
            constant,
            trap: trapLabel,
            far,
          }),
        );
      }
      emit({ op: "label", name: callbackThunksLabel + ":end" });
    }
    // Immutable binary64 constants live in the read-only code pool alongside
    // strings and descriptors so their loads resolve inside emitModule instead
    // of creating hundreds of thousands of image relocations. Only mutable
    // globals (callback key, JIT debug descriptor) occupy writable data.
    const callbackKeyOffset = needsCallbackKey ? 0 : undefined;
    if (callbackKeyOffset !== undefined)
      external.set(callbackKeyLabel, {
        kind: "data",
        offset: callbackKeyOffset,
      });
    const sharedDataBytes = callbackKeyOffset === undefined ? 0 : 8;
    if (jitDebug)
      external.set(debugDescriptor, { kind: "data", offset: sharedDataBytes });
    // Reserve the complete module span before copying code chunks. Large
    // compilations cannot keep separate instruction, pool and map buffers.
    const instructionBytes = assembler.byteLength();
    const poolBase = Math.ceil(instructionBytes / 8) * 8;
    const constantsBase = poolBase + poolBytes;
    const poolEnd = constantsBase + constants.length * 8;
    const withPool = poolEnd > poolBase ? poolEnd : instructionBytes;
    const tableOffset = Math.ceil(withPool / 8) * 8;
    const stackMaps: X64Module["stackMaps"][number][] = [];
    let stackMapPlan: WideStackMapPlan | undefined;
    if (stackMapBuilder !== undefined) {
      stackMapPlan = stackMapBuilder.finish(tableOffset);
      const thunkStart = assembler.labels.get(callbackThunksLabel);
      stackMaps.push({
        codeOffset: 0,
        codeLength: thunkStart ?? instructionBytes,
        tableOffset,
      });
      if (thunkStart !== undefined) {
        const end = assembler.labels.get(callbackThunksLabel + ":end");
        if (end === undefined) throw "callback range invariant";
        stackMaps.push({
          codeOffset: thunkStart,
          codeLength: end - thunkStart,
          tableOffset: -1,
        });
      }
    }
    const totalCodeBytes =
      stackMapPlan === undefined
        ? withPool
        : tableOffset + (stackMapPlan.wordLength + 2) * 8;
    const isExternalLabel = (name: string): boolean =>
      name === hostedThreadEntryLabel ||
      external.has(name) ||
      strings.has(name) ||
      descriptors.has(name) ||
      constantOffsets.has(name);
    const streamed = streamCodePlan && !live;
    const encodedChunks = streamed
      ? assembler.finishChunks(isExternalLabel)
      : undefined;
    const encodedLayout =
      encodedChunks === undefined
        ? assembler.finish(isExternalLabel, totalCodeBytes)
        : undefined;
    const encodedLabels =
      encodedChunks?.labels ?? encodedLayout?.labels ?? assembler.labels;
    const encodedExternalFixups =
      encodedChunks?.externalFixups ?? encodedLayout?.externalFixups ?? [];
    const code = encodedLayout?.bytes ?? new Uint8Array(0);
    const functions: X64Function[] = [];
    for (const fn of module.functions) {
      if (fn === undefined) throw "function invariant";
      if (fn.import === true) {
        functions.push({
          id: fn.id,
          name: fn.name,
          import: true,
          offset: 0,
          byteLength: 0,
        });
        continue;
      }
      const name = functionLabel(fn.id);
      const offset = encodedLabels.get(name);
      const end = encodedLabels.get(name + ":end");
      if (offset === undefined || end === undefined)
        throw "function label invariant";
      const body = encodedLabels.get(name + ":debug-body");
      const leave = encodedLabels.get(name + ":return");
      const parameters = debugFrames.get(fn.id);
      const frame =
        body === undefined ||
        leave === undefined ||
        parameters === undefined ||
        body >= leave
          ? undefined
          : { offset: body, byteLength: leave - body, parameters };
      functions.push({
        id: fn.id,
        name: fn.name,
        offset,
        byteLength: end - offset,
        ...(frame === undefined ? {} : { frame }),
      });
    }
    function writePool(target: Uint8Array, base: number): void {
      if (poolEnd <= poolBase) return;
      for (const [, item] of strings) {
        if (item === undefined) throw "x86-64 literal invariant";
        const start = base + item.offset,
          oneByte = isOneByteText(item.value);
        // Marker 1 in byte 0; the one-byte kind flag is bit 48 (byte 6).
        target[start] = 1;
        if (oneByte) target[start + 6] = 1;
        if (
          !writeUnsigned(
            target,
            start + nativeStringLengthOffset,
            4,
            item.value.length,
            "little",
          ).ok
        )
          throw "x86-64 literal length invariant";
        // Pool literals are read-only: their index/hash field is precomputed.
        const literalField = nativeStringLiteralField(item.value);
        if (
          !writeUnsigned(
            target,
            start + nativeStringIndexFieldOffset,
            4,
            literalField,
            "little",
          ).ok
        )
          throw "x86-64 literal index/hash field invariant";
        for (let i = 0; i < item.value.length; i++)
          if (
            !writeUnsigned(
              target,
              start + nativeStringDataOffset + (oneByte ? i : i * 2),
              oneByte ? 1 : 2,
              item.value.charCodeAt(i),
              "little",
            ).ok
          )
            throw "x86-64 literal unit invariant";
      }
      for (const [, item] of descriptors) {
        if (item === undefined) throw "x86-64 descriptor invariant";
        for (let index = 0; index < item.words.length; index++) {
          const value = item.words[index];
          if (
            value === undefined ||
            !writeWord64(
              target,
              base + item.offset + index * 8,
              { lo: value, hi: 0 },
              "little",
            ).ok
          )
            throw "x86-64 descriptor word invariant";
        }
      }
      const constantStart = base + poolBytes;
      for (let i = 0; i < constants.length; i++) {
        const word = constants[i];
        if (
          word === undefined ||
          !writeWord64(target, constantStart + i * 8, word, "little").ok
        )
          throw "binary64 data invariant";
      }
    }
    const poolData =
      encodedChunks !== undefined && poolEnd > poolBase
        ? new Uint8Array(poolEnd - poolBase)
        : undefined;
    if (encodedLayout !== undefined) {
      if (stackMapPlan !== undefined) {
        let offset = tableOffset;
        function writeMapWord(value: number): void {
          if (
            !writeWord64(
              code,
              offset,
              {
                lo: value % 4294967296,
                hi: Math.floor(value / 4294967296),
              },
              "little",
            ).ok
          )
            throw "x86-64 stack map word invariant";
          offset += 8;
        }
        stackMapPlan.forEachWord(writeMapWord);
        writeMapWord(nativeStackMapFooterMagic);
        writeMapWord(tableOffset);
      }
      writePool(code, poolBase);
    } else if (poolData !== undefined) {
      writePool(poolData, 0);
    }
    const imageFixups: RelativeFixup[] = [];
    const hostedThreadFixups: RelativeFixup[] = [];
    const managedFixups: X64ManagedReference[] = [];
    for (const fixup of encodedExternalFixups) {
      if (fixup === undefined) throw "x86-64 fixup invariant";
      if (fixup.ref.label === hostedThreadEntryLabel) {
        hostedThreadFixups.push(fixup);
        continue;
      }
      const imported = managedNames.get(fixup.ref.label);
      if (imported !== undefined && managed?.mode === "service") {
        managedFixups.push({ fixup, import: imported });
        continue;
      }
      const local =
        strings.get(fixup.ref.label)?.offset ??
        descriptors.get(fixup.ref.label)?.offset;
      const constantOffset = constantOffsets.get(fixup.ref.label);
      const offset =
        constantOffset !== undefined
          ? constantsBase + constantOffset
          : local === undefined
            ? undefined
            : poolBase + local;
      if (offset === undefined) imageFixups.push(fixup);
      else if (encodedChunks !== undefined) {
        encodedChunks.patch(fixup, offset);
      } else {
        const status = patchRelative(code, fixup, fixup.fieldOffset, offset);
        if (status === "range") throw "x86-64 rel32 displacement out of range";
        if (status !== "complete") throw "x86-64 pool fixup invariant";
      }
    }
    let codePlan: CodePlan | undefined;
    if (encodedChunks !== undefined) {
      const chunks = encodedChunks.chunks,
        chunkSize = encodedChunks.chunkBytes,
        chunkTotal = encodedChunks.byteLength,
        plan = stackMapPlan;
      codePlan = {
        byteLength: totalCodeBytes,
        write(output, origin) {
          let offset = 0;
          for (const chunk of chunks) {
            if (chunk === undefined) return "x86-64 code chunk invariant";
            const available = chunkTotal - offset;
            output.write(
              available < chunkSize ? chunk.subarray(0, available) : chunk,
              origin + offset,
            );
            offset += chunkSize;
          }
          if (poolData !== undefined) output.write(poolData, origin + poolBase);
          if (plan !== undefined) {
            const buffer = new Uint8Array(4096);
            let buffered = 0,
              at = tableOffset;
            function flush(): void {
              if (buffered === 0) return;
              output.write(
                buffered === buffer.length
                  ? buffer
                  : buffer.subarray(0, buffered),
                origin + at,
              );
              at += buffered;
              buffered = 0;
            }
            function writeMapWord(value: number): void {
              if (
                !writeWord64(
                  buffer,
                  buffered,
                  {
                    lo: value % 4294967296,
                    hi: Math.floor(value / 4294967296),
                  },
                  "little",
                ).ok
              )
                throw "x86-64 stack map word invariant";
              buffered += 8;
              if (buffered === buffer.length) flush();
            }
            plan.forEachWord(writeMapWord);
            writeMapWord(nativeStackMapFooterMagic);
            writeMapWord(tableOffset);
            flush();
          }
          return undefined;
        },
      };
    }
    const data = new Uint8Array(
      live ? 0 : sharedDataBytes + (jitDebug ? 24 : 0),
    );
    if (jitDebug) data[sharedDataBytes] = 1; // struct jit_descriptor.version
    const relocations = imageRelocations(imageFixups, external);
    const managedImports: NativeManagedPointerImport[] = [];
    for (let index = 0; index < abiRequests.length; index++) {
      const request = abiRequests[index];
      const slot = descriptors.get("managed:" + String(index));
      if (request === undefined || slot === undefined)
        throw "managed import invariant";
      managedImports.push({ ...request, offset: poolBase + slot.offset });
    }
    const nativeRecords: X64Record[] = [];
    let functionDescriptor: X64Record | undefined;
    let errorDescriptors: number[] | undefined;
    for (const [record, name] of recordNames) {
      const item = descriptors.get(name);
      if (item === undefined) throw "managed record invariant";
      const info = { record, offset: poolBase + item.offset };
      if (record === functionRecord) functionDescriptor = info;
      else if (record >= errorRecord) {
        if (errorDescriptors === undefined) errorDescriptors = [-1, -1, -1, -1];
        const kind = record - errorRecord;
        if (kind >= 0 && kind < 4) errorDescriptors[kind] = info.offset;
      } else nativeRecords.push(info);
    }
    const nativeSignatures: X64Signature[] = [];
    for (const [name, members] of signatureMembers) {
      const id = members[0];
      if (id === undefined) throw "managed signature member invariant";
      const fn = module.functions[id];
      const item = descriptors.get(name);
      if (fn === undefined || item === undefined)
        throw "managed signature invariant";
      const args = argumentsByFunction[id];
      if (args === undefined) throw "managed signature arguments invariant";
      const parameters: ScalarType[] = [];
      for (const arg of args) {
        if (arg === undefined) throw "managed argument invariant";
        parameters.push(arg.type);
      }
      nativeSignatures.push({
        functions: members,
        offset: poolBase + item.offset,
        parameters,
        returnType: fn.returnType,
      });
    }
    const sourceRanges: X64SourceRange[] = [];
    const debugRegisterOffset = encodedLabels.get(debugRegister);
    for (let index = 0; index + 1 < sourceLabels.length; index++) {
      const row = sourceLabels[index],
        next = sourceLabels[index + 1];
      if (row === undefined || next === undefined)
        throw "debug label invariant";
      if (row.span.start >= row.span.end) continue;
      const offset = encodedLabels.get(row.name);
      const end = encodedLabels.get(next.name);
      if (offset === undefined || end === undefined)
        throw "debug source boundary invariant";
      if (end > offset)
        sourceRanges.push({ ...row.span, offset, byteLength: end - offset });
    }
    for (const range of resolveUnwind(unwind, encodedLabels))
      if (range !== undefined) resolvedUnwind.push(range);
    return {
      ok: true,
      value: {
        code,
        ...(codePlan === undefined ? {} : { codePlan }),
        data,
        functions,
        imports: [...imports],
        hostedThreadFixups,
        far,
        linearAllocation: inlineAllocation,
        generationalBarriers: generational,
        managedImports,
        managedFixups,
        ...(live ? { liveSlotOffset: poolBase } : {}),
        ...(debugRegisterOffset === undefined
          ? {}
          : {
              jitDebug: {
                descriptorOffset: sharedDataBytes,
                registerOffset: debugRegisterOffset,
              },
            }),
        ...(functionDescriptor === undefined ? {} : { functionDescriptor }),
        ...(errorDescriptors === undefined ? {} : { errorDescriptors }),
        signatures: nativeSignatures,
        records: nativeRecords,
        unwind: resolvedUnwind,
        sourceRanges,
        probes: probes.resolve(encodedLabels),
        ...(callbackKeyOffset === undefined ? {} : { callbackKeyOffset }),
        stackMaps,
        addressFixups: relocations.addressFixups,
        ...(relocations.relativeFixups === undefined
          ? {}
          : { relativeFixups: relocations.relativeFixups }),
        ...(relocations.patchAddress === undefined
          ? {}
          : { patchAddress: relocations.patchAddress }),
      },
    };
  } catch (caught) {
    return {
      ok: false,
      error: failure ?? {
        code: "ENCODING",
        message:
          typeof caught === "string"
            ? caught
            : "x86-64 scalar: encoding failed (" + typeof caught + ")",
        function: functionId,
        block: blockId,
        span,
      },
    };
  }
}
