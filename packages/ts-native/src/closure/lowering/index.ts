import { createByteWriter, type ByteWriter } from "@tint/ir/storage";
import {
  decodePreparedLoweringEntry,
  defaultMaxPreparedBodyBytes,
  defaultMaxPreparedCohortBytes,
  defaultMaxPreparedCohortEntries,
  encodePreparedLoweringEntry,
  encodePreparedLoweringShared,
  type PreparedLoweringExecutor,
  type PreparedLoweringShared,
} from "../../prepared-lowering.ts";
export type {
  PreparedLoweringExecutor,
  PreparedLoweringRequest,
  PreparedLoweringResult,
} from "../../prepared-lowering.ts";
export {
  insertDynamicObjectRuntime,
  usesDynamicObjectRuntime,
  usesRealmGlobals,
  usesRealmInstanceof,
} from "./dynamic-objects.ts";
import {
  validateFunctionAddressBindings,
  bindFunctionAddress,
  type FunctionAddressBinding,
} from "./function-bindings.ts";
export type { FunctionAddressBinding } from "./function-bindings.ts";
export {
  buildClassDefinition,
  type ClassDefinitionPlan,
  type ClassDefinitionClosure,
  type ClassDefinitionEntry,
  type ClassDefinitionBinding,
} from "./class-definition.ts";
export {
  buildClassConstruction,
  buildClassInit,
  buildClassOwnFields,
  buildClassStaticInitialization,
  type ClassStaticInitializationPlan,
  type ClassConstructionPlan,
  type ClassInitPlan,
  type ClassOwnFieldsPlan,
  type ClassConstructionEntry,
  type ClassFieldInitialization,
} from "./class-construction.ts";
export type { RecordOperation } from "./record-bindings.ts";
import {
  buildClassEntries,
  classConstructionTarget,
  classConstructorContext,
  classStorage,
  ownedClassDefinitions,
  reserveClassEntries,
} from "./class-statements.ts";
import {
  arrayFlowReceiver,
  encodeDynamicContract,
  hasDynamicObject,
  dynamicObjectRuntime,
  planFlowPropertyStorage,
  planNonNullStorage,
  hasUninitializedReads,
  dynamicRuntimeAliasPrefix,
  type DynamicObjectRuntime,
} from "./dynamic-objects.ts";
import type { RecordOperation } from "./record-bindings.ts";
import {
  activationOperationField,
  bindActivationRead,
  bindFieldWord,
  bindPropertyLoad,
  bindPropertyStore,
  bindAbsentTest,
  bindObjectTagView,
  bindArrayElement,
  bindArrayStore,
  bindElementLoad,
  bindElementStore,
  bindGeneralElementLoad,
  bindGeneralElementStore,
  bindGeneralSlotLoad,
  bindGeneralSlotStore,
  bindReferenceVectorNew,
  bindReferenceVectorCopy,
  bindReferenceVectorClear,
  bindElementLength,
  bindRecordOperation,
  bindSlotWrite,
  bindRecordVariantNew,
  bindShapeMatch,
  bindShapeDispatch,
  bindScriptEntry,
  bindGlobalCell,
  bindGlobalChain,
} from "./record-bindings.ts";
import { incompatibleRepresentationView } from "./representation-views.ts";
import {
  checkedPropertyName,
  numericConstant,
  openRealmGlobal,
  realmLibraryConstructor,
} from "@tint/typescript/checker";
import { syntaxHash } from "@tint/typescript/syntax";
import type { Binding as BoundBinding } from "@tint/typescript/binding";
import { createKeyIndex } from "@tint/foundation/collections/key-index";
import {
  createRecordContracts,
  createRepresentationMemo,
  entryType,
  listElementClass,
  presentListElement,
  setElement,
  arrayElement,
  mapEncoding,
  stringType,
  bigIntType,
  usesBigInt,
  admitsUndefined,
  type RecordContracts,
  type RecordIdentityResolver,
} from "./records.ts";
import {
  createTypeSystem,
  type Result as TypeResult,
  type TypeSystem,
} from "@tint/typescript/types";
import { directFunctions, scalarType, planCaptures } from "./planning.ts";
import type {
  ScalarType as SourceScalarType,
  CheckedClosures,
  ClosureBody,
  CheckedFunction,
  Local,
  ExpressionInfo,
  DowncastTest,
  CViewUse,
} from "@tint/typescript/checker";
import type {
  Expression,
  Statement,
  Parameter,
  Binding,
  Span,
  BlockStatement,
} from "@tint/typescript/syntax";
import type { EnvironmentLayout, TargetDataLayout } from "../layout.ts";
import {
  lowerFunction,
  nativeClosureCallMessage,
  type FunctionSignature,
  type OwnedEnvironmentPlan,
  type OwnedHoistedFunction,
  type OwnedCell,
  type OwnedConstructor,
  type FiniteRecordAccess,
  type ListRuntimeBinding,
  type CollectionElement,
  type SetRuntimeBinding,
  type MapRuntimeBinding,
  type PrimitiveRuntime,
  type BigIntRuntime,
  type RealmErrorRuntime,
} from "../../scalar.ts";
import {
  verify,
  instructionResult,
  activationFieldType,
  type ModuleIR,
  type FunctionIR,
  type Block,
  type Instruction,
  type Terminator,
  type ScalarType,
  type RecordField,
  type Environment,
  type Span as IRSpan,
  type SourceVariable,
  type SlotBinding,
  scalarByteLength,
  recordHeaderBytes,
  recordAllocationAlignment,
  isNativeTypedArray,
  nativeTypedArray,
} from "@tint/ir/scalar";
export type Result =
  | {
      readonly ok: true;
      readonly value: {
        readonly module: ModuleIR;
        /** Native function index to checked source function ID; excludes witnesses. */
        readonly entries: readonly number[];
        readonly recordTypes: readonly (number | undefined)[] | undefined;
        /** Checked function type ID to semantic witness ID plus one. */
        readonly signatureTypes: Uint32Array | undefined;
      };
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly fallback?: LoweringFallback;
    };
export interface LoweringFallback {
  readonly capability: "native-callable-view";
  readonly location: IRSpan;
  readonly owner: IRSpan;
}
/** A record extent rounded up to the managed allocation granule. */
function alignAllocation(bytes: number): number {
  return (
    Math.ceil(bytes / recordAllocationAlignment) * recordAllocationAlignment
  );
}
export function lowerClosureEntries(
  checked: CheckedClosures,
  entries: readonly number[],
  layout: EnvironmentLayout,
): Result {
  return lowerEntries(checked, entries, layout, undefined);
}
interface RealmTypeof {
  readonly function: number;
  readonly applies: (span: IRSpan) => boolean;
}
interface RealmErrorSources {
  readonly view: number;
  readonly operation: number;
  readonly error: number;
  readonly typeError: number;
  readonly rangeError: number;
  readonly referenceError: number;
  readonly applies: (span: IRSpan) => boolean;
}

interface NodeErrorTypes {
  readonly coded?: number | undefined;
  readonly type?: number | undefined;
  readonly range?: number | undefined;
  readonly system?: number | undefined;
  readonly info?: number | undefined;
}
export interface ModuleEntryOptions {
  readonly realmTypeof?: RealmTypeof | undefined;
  readonly realmCall?: number | undefined;
  readonly fixedFfiCalls?: ReadonlyMap<number, number> | undefined;
  readonly mixedFfiCalls?: ReadonlyMap<number, number> | undefined;
  readonly realmConstruct?: number | undefined;
  readonly realmErrors?: RealmErrorSources | undefined;
  readonly nodeErrorTypes?: NodeErrorTypes | undefined;
  /** Caller-selected top-level managed functions supplied by the linker. Their
   * checked ABI is lowered, but their bodies and child closures are not. */
  readonly importedFunctions?: readonly number[];
  readonly functionAddressBindings?: readonly FunctionAddressBinding[];
  /** Keep checked callback types distinct even when their machine ABIs match. */
  readonly signatureTypes?: boolean;
  /** Snapshot checked type ID to emitted record ID for authorized linking. */
  readonly recordTypes?: boolean;
  /** Optional checked-type identity partition for otherwise equal record storage. */
  readonly recordIdentity?: RecordIdentityResolver;
  /** Caller-authorized module functions with a checked record test or view result. */
  readonly recordBindings?: readonly RecordBinding[];
  readonly primitives?: PrimitiveRuntime;
  /** Checked function IDs of the BigInt helpers (native-runtime values/bigint). */
  readonly bigints?: BigIntRuntime;
  /** A checked function whose result type is js-runtime's BigIntValue, so a
   * general value can be tested for being a BigInt (typeof, downcasts). */
  readonly bigIntRepresentation?: number;
  readonly numberFromString?: number;
  readonly numberToString?: number;
  /** A checked `(length: number) => number` creating a fixed-length block
   * of the isolate's shared block service and returning its payload
   * address (native-runtime shared-buffers newSharedBlock): typed
   * `new SharedArrayBuffer` needs it. */
  readonly sharedBlock?: number;
  /** A checked `(array: Uint8Array) => boolean` testing whether a borrowed
   * byte array views a block of the isolate's shared block service
   * (native-runtime shared-buffers isNativeSharedArrayBuffer). */
  readonly sharedBlockCheck?: number;
  /** Typed Atomics.wait helper (native-runtime shared-buffers nativeAtomicsWait). */
  readonly atomicsWait?: number;
  /** Typed Atomics.notify helper (native-runtime shared-buffers nativeAtomicsNotify). */
  readonly atomicsNotify?: number;
  /** On-demand stdlib helper functions keyed as `<namespace>:<exportName>`. */
  readonly builtinHelpers?: ReadonlyMap<string, number> | undefined;
  /** Native collection identity-hash intrinsics (key-index gcEpoch,
   * referenceHash, usesAddressHash), lowered inline without boxing keys. */
  readonly identityHash?:
    | {
        readonly gcEpoch: number;
        readonly referenceHash: number;
        readonly usesAddressHash: number;
      }
    | undefined;
  readonly lists?: readonly ListRuntimeBinding[];
  readonly sets?: readonly SetRuntimeBinding[];
  readonly maps?: readonly MapRuntimeBinding[];
  /** Attach source-debugging metadata (slot names, record names) to the IR. */
  readonly debug?: boolean;
  /** Linked binding names to source names (runtime messages). */
  readonly sourceNames?: ReadonlyMap<string, string> | undefined;
  /** Opt-in parallel executor for contiguous prepared ordinary typed entries. */
  readonly preparedLowering?: PreparedLoweringExecutor | undefined;
}
export interface RecordBinding {
  readonly function: number;
  readonly operation: RecordOperation;
  /** slot-read and the property cache operations: the first slot field's
   * name and the slot count; field-word: the field's name. */
  readonly field?: string | undefined;
  readonly count?: number | undefined;
  /** Property cache operations: the site record's first cache field (see
   * the IR property-load and property-store). Element operations (`field`
   * names the witness's elements field): the elements record's count field,
   * which its storage field immediately follows. */
  readonly siteField?: string | undefined;
  /** Property cache reads: the site's consecutive entries (default 1). */
  readonly entries?: number | undefined;
}
export function lowerModuleEntries(
  checked: CheckedClosures,
  entries: readonly number[],
  target: TargetDataLayout,
  maxBytes: number,
  options?: ModuleEntryOptions,
): Result {
  const expanded: number[] = [];
  const imported = new Set<number>();
  for (const id of options?.importedFunctions ?? []) {
    if (id === undefined || !Number.isInteger(id) || id < 0 || imported.has(id))
      return { ok: false, error: "invalid or duplicate imported function" };
    const fn = checked.bindings.functions[id];
    if (fn === undefined || fn.parent !== undefined)
      return {
        ok: false,
        error: "imported functions must be checked top-level functions",
      };
    imported.add(id);
  }
  const addressBindings = options?.functionAddressBindings ?? [];
  const addressStubs = new Set<number>();
  if (addressBindings.length > 0) {
    const recordBound = new Set<number>();
    for (const binding of options?.recordBindings ?? []) {
      if (binding === undefined)
        return {
          ok: false,
          error: "function address binding record capability is missing",
        };
      recordBound.add(binding.function);
    }
    const invalid = validateFunctionAddressBindings(
      checked,
      entries,
      addressBindings,
      imported,
      recordBound,
    );
    if (invalid !== undefined) return { ok: false, error: invalid };
    for (const binding of addressBindings) {
      if (binding === undefined) throw "address binding invariant";
      addressStubs.add(binding.function);
    }
  }
  const included = new Uint8Array(checked.bindings.functions.length),
    children: number[][] = [];
  for (const fn of checked.bindings.functions) {
    if (fn === undefined)
      return { ok: false, error: "function graph contains a hole" };
    const parent = fn.parent;
    if (parent === undefined) continue;
    let family = children[parent];
    if (family === undefined) {
      family = [];
      children[parent] = family;
    }
    family.push(fn.id);
  }
  for (const entry of entries) {
    if (entry === undefined)
      return { ok: false, error: "entry list contains a hole" };
    expanded.push(entry);
    included[entry] = 1;
  }
  for (const id of options?.importedFunctions ?? []) {
    if (id === undefined) throw "imported function invariant";
    if (included[id] !== 1) {
      expanded.push(id);
      included[id] = 1;
    }
  }
  for (let i = 0; i < expanded.length; i++) {
    const owner = expanded[i];
    if (owner === undefined) throw "expanded function invariant";
    if (imported.has(owner) || addressStubs.has(owner)) continue;
    for (const child of children[owner] ?? []) {
      if (child === undefined) throw "child function invariant";
      if (included[child] !== 1) {
        included[child] = 1;
        expanded.push(child);
      }
    }
  }
  const numberToString = options?.numberToString,
    numberFromString = options?.numberFromString,
    sharedBlock = options?.sharedBlock,
    sharedBlockCheck = options?.sharedBlockCheck,
    atomicsWait = options?.atomicsWait,
    atomicsNotify = options?.atomicsNotify;
  return lowerEntries(checked, expanded, undefined, undefined, {
    target,
    maxBytes,
    lists: options?.lists,
    sets: options?.sets,
    maps: options?.maps,
    primitives: options?.primitives,
    bigints: options?.bigints,
    bigIntRepresentation: options?.bigIntRepresentation,
    builtinHelpers: options?.builtinHelpers,
    identityHash: options?.identityHash,
    realmTypeof: options?.realmTypeof,
    realmCall: options?.realmCall,
    fixedFfiCalls: options?.fixedFfiCalls,
    mixedFfiCalls: options?.mixedFfiCalls,
    realmConstruct: options?.realmConstruct,
    realmErrors: options?.realmErrors,
    nodeErrorTypes: options?.nodeErrorTypes,
    recordBindings: options?.recordBindings,
    recordTypes: options?.recordTypes,
    recordIdentity: options?.recordIdentity,
    signatureTypes: options?.signatureTypes,
    importedFunctions: options?.importedFunctions,
    functionAddressBindings: options?.functionAddressBindings,
    debug: options?.debug,
    sourceNames: options?.sourceNames,
    preparedLowering: options?.preparedLowering,
    ...(numberToString === undefined ? {} : { numberToString }),
    ...(numberFromString === undefined ? {} : { numberFromString }),
    ...(sharedBlock === undefined ? {} : { sharedBlock }),
    ...(sharedBlockCheck === undefined ? {} : { sharedBlockCheck }),
    ...(atomicsWait === undefined ? {} : { atomicsWait }),
    ...(atomicsNotify === undefined ? {} : { atomicsNotify }),
  });
}
function mathHelperKey(intrinsic: string | undefined): string | undefined {
  if (intrinsic === undefined) return undefined;
  switch (intrinsic) {
    case "math-pow":
      return "math:mathPow";
    case "math-exp":
      return "math:mathExp";
    case "math-expm1":
      return "math:mathExpm1";
    case "math-log":
      return "math:mathLog";
    case "math-log2":
      return "math:mathLog2";
    case "math-log10":
      return "math:mathLog10";
    case "math-log1p":
      return "math:mathLog1p";
    case "math-cbrt":
      return "math:mathCbrt";
    case "math-sin":
      return "math:mathSin";
    case "math-cos":
      return "math:mathCos";
    case "math-tan":
      return "math:mathTan";
    case "math-asin":
      return "math:mathAsin";
    case "math-acos":
      return "math:mathAcos";
    case "math-atan":
      return "math:mathAtan";
    case "math-atan2":
      return "math:mathAtan2";
    case "math-sinh":
      return "math:mathSinh";
    case "math-cosh":
      return "math:mathCosh";
    case "math-tanh":
      return "math:mathTanh";
    case "math-asinh":
      return "math:mathAsinh";
    case "math-acosh":
      return "math:mathAcosh";
    case "math-atanh":
      return "math:mathAtanh";
    default:
      return undefined;
  }
}
function stringHelperKey(intrinsic: string | undefined): string | undefined {
  if (intrinsic === undefined) return undefined;
  switch (intrinsic) {
    case "string-to-lower":
      return "unicode-casing:unicodeLowercase";
    case "string-to-upper":
      return "unicode-casing:unicodeUppercase";
    case "string-replace":
      return "string-builtins:stringReplace";
    case "string-replace-all":
      return "string-builtins:stringReplaceAll";
    case "string-is-well-formed":
      return "text-encoding:isWellFormedUTF16";
    case "string-to-well-formed":
      return "text-encoding:toWellFormedUTF16";
    default:
      return undefined;
  }
}
function numberFormatHelperKey(
  intrinsic: string | undefined,
): string | undefined {
  if (intrinsic === undefined) return undefined;
  switch (intrinsic) {
    case "number-to-fixed":
      return "number-format:formatNumberFixed";
    case "number-to-exponential":
      return "number-format:formatNumberExponential";
    case "number-to-precision":
      return "number-format:formatNumberPrecision";
    case "number-to-string-radix":
      return "number-format:formatNumberToString";
    default:
      return undefined;
  }
}
function dataViewGetHelperKey(
  intrinsic: string | undefined,
): string | undefined {
  if (intrinsic === undefined) return undefined;
  switch (intrinsic) {
    case "data-view-get-int8":
      return "data-view:dataViewGetInt8";
    case "data-view-get-uint8":
      return "data-view:dataViewGetUint8";
    case "data-view-get-int16":
      return "data-view:dataViewGetInt16";
    case "data-view-get-uint16":
      return "data-view:dataViewGetUint16";
    case "data-view-get-int32":
      return "data-view:dataViewGetInt32";
    case "data-view-get-uint32":
      return "data-view:dataViewGetUint32";
    case "data-view-get-float16":
      return "data-view:dataViewGetFloat16";
    case "data-view-get-float32":
      return "data-view:dataViewGetFloat32";
    case "data-view-get-float64":
      return "data-view:dataViewGetFloat64";
    case "data-view-get-bigint64":
      return "data-view:dataViewGetBigInt64";
    case "data-view-get-biguint64":
      return "data-view:dataViewGetBigUint64";
    default:
      return undefined;
  }
}
function dataViewSetHelperKey(
  intrinsic: string | undefined,
): string | undefined {
  if (intrinsic === undefined) return undefined;
  switch (intrinsic) {
    case "data-view-set-int8":
      return "data-view:dataViewSetInt8";
    case "data-view-set-uint8":
      return "data-view:dataViewSetUint8";
    case "data-view-set-int16":
      return "data-view:dataViewSetInt16";
    case "data-view-set-uint16":
      return "data-view:dataViewSetUint16";
    case "data-view-set-int32":
      return "data-view:dataViewSetInt32";
    case "data-view-set-uint32":
      return "data-view:dataViewSetUint32";
    case "data-view-set-float16":
      return "data-view:dataViewSetFloat16";
    case "data-view-set-float32":
      return "data-view:dataViewSetFloat32";
    case "data-view-set-float64":
      return "data-view:dataViewSetFloat64";
    case "data-view-set-bigint64":
      return "data-view:dataViewSetBigInt64";
    case "data-view-set-biguint64":
      return "data-view:dataViewSetBigUint64";
    default:
      return undefined;
  }
}
function dataViewElementKind(
  intrinsic: string | undefined,
): ExpressionInfo["dataViewElement"] {
  if (intrinsic === undefined) return undefined;
  switch (intrinsic) {
    case "data-view-get-int8":
    case "data-view-set-int8":
      return "i8";
    case "data-view-get-uint8":
    case "data-view-set-uint8":
      return "u8";
    case "data-view-get-int16":
    case "data-view-set-int16":
      return "i16";
    case "data-view-get-uint16":
    case "data-view-set-uint16":
      return "u16";
    case "data-view-get-int32":
    case "data-view-set-int32":
      return "i32";
    case "data-view-get-uint32":
    case "data-view-set-uint32":
      return "u32";
    case "data-view-get-float16":
    case "data-view-set-float16":
      return "f16";
    case "data-view-get-float32":
    case "data-view-set-float32":
      return "f32";
    case "data-view-get-float64":
    case "data-view-set-float64":
      return "f64";
    default:
      return undefined;
  }
}
interface Initializer {
  readonly function: number;
  readonly body: BlockStatement;
}
interface IndexedOwnedConstruction {
  readonly rank: number;
  readonly target: number;
  readonly record: number;
  readonly bindings: readonly number[];
}
interface PendingDebugEntry {
  readonly slot: number;
  readonly variable: SourceVariable;
}
interface PendingPreparedEntry {
  readonly fnId: number;
  readonly scriptEntry: boolean;
  readonly noLegacyArguments: boolean;
  readonly debugCandidates: readonly PendingDebugEntry[] | undefined;
  readonly environment: Environment | undefined;
  readonly captureSlots: ReadonlyMap<number, number>;
  readonly parameterCount: number;
  readonly initialization: ReadonlyMap<number, Span | undefined> | undefined;
}
function lowerEntries(
  checked: CheckedClosures,
  entries: readonly number[],
  layoutInput: EnvironmentLayout | undefined,
  initializer: Initializer | undefined,
  recordOptions?: {
    target: TargetDataLayout;
    maxBytes: number;
    numberFromString?: number;
    numberToString?: number;
    sharedBlock?: number;
    sharedBlockCheck?: number;
    atomicsWait?: number;
    atomicsNotify?: number;
    builtinHelpers?: ReadonlyMap<string, number> | undefined;
    identityHash?:
      | {
          readonly gcEpoch: number;
          readonly referenceHash: number;
          readonly usesAddressHash: number;
        }
      | undefined;
    lists: readonly ListRuntimeBinding[] | undefined;
    sets: readonly SetRuntimeBinding[] | undefined;
    maps: readonly MapRuntimeBinding[] | undefined;
    primitives: PrimitiveRuntime | undefined;
    bigints?: BigIntRuntime | undefined;
    bigIntRepresentation?: number | undefined;
    realmTypeof?: RealmTypeof | undefined;
    realmCall?: number | undefined;
    fixedFfiCalls?: ReadonlyMap<number, number> | undefined;
    mixedFfiCalls?: ReadonlyMap<number, number> | undefined;
    realmConstruct?: number | undefined;
    realmErrors?: RealmErrorSources | undefined;
    nodeErrorTypes?: NodeErrorTypes | undefined;
    recordBindings?: readonly RecordBinding[] | undefined;
    recordTypes?: boolean | undefined;
    recordIdentity?: RecordIdentityResolver | undefined;
    signatureTypes?: boolean | undefined;
    importedFunctions?: readonly number[] | undefined;
    functionAddressBindings?: readonly FunctionAddressBinding[] | undefined;
    debug?: boolean | undefined;
    sourceNames?: ReadonlyMap<string, string> | undefined;
    preparedLowering?: PreparedLoweringExecutor | undefined;
  },
): Result {
  const recordTarget = recordOptions,
    layout = layoutInput;
  // An authorized object projection selects the general value runtime.
  const generalObjectViews =
    recordTarget?.recordBindings?.some(
      (binding): boolean => binding?.operation === "view",
    ) === true;
  const representations = createRepresentationMemo(checked);
  const imported = new Set(recordOptions?.importedFunctions ?? []);
  const addressStubs = new Set<number>();
  for (const binding of recordOptions?.functionAddressBindings ?? []) {
    if (binding === undefined) throw "address binding invariant";
    addressStubs.add(binding.function);
  }

  const abort = {},
    functions: FunctionIR[] = [],
    seen = new Uint8Array(checked.bindings.functions.length);
  let error = "";
  let fallback: LoweringFallback | undefined;
  function fail(message: string): never {
    error = message;
    throw abort;
  }
  function defaultInput(type: SourceScalarType): SourceScalarType {
    if (type === "boolean" || type === "optional-boolean")
      return "optional-boolean";
    if (type === "number" || type === "optional-number")
      return "optional-number";
    if (type === "string" || type === "optional-string")
      return "optional-string";
    if (
      type === "reference" ||
      type === "optional-reference" ||
      isNativeTypedArray(type)
    )
      return "optional-reference";
    return fail(
      "default parameter requires numeric, boolean, string or reference encoding",
    );
  }
  const scalarEncodings: SourceScalarType[] = [],
    listElements = (recordTarget?.lists ?? []).map((l) => l.element),
    setElements = (recordTarget?.sets ?? []).map((s) => s.element);
  function scalar(id: number | undefined): SourceScalarType {
    if (id === undefined) return fail("missing checked type");
    const cached = scalarEncodings[id];
    if (cached !== undefined) return cached;
    const bigint = bigIntType(checked, id);
    const checkedType = checked.types[id];
    const buffer =
      checkedType?.kind === "ArrayBuffer" ||
      checkedType?.kind === "DataView" ||
      (checkedType?.kind === "SharedArrayBuffer" &&
        checkedType.arrayFlow !== true) ||
      (checkedType?.kind === "union" &&
        checkedType.members.length > 0 &&
        checkedType.members.every((member) => {
          const kind = checked.types[member]?.kind;
          return kind === "ArrayBuffer" || kind === "SharedArrayBuffer";
        }));
    let type: SourceScalarType | undefined = buffer
      ? "reference"
      : bigint !== undefined
        ? bigint
        : layout === undefined
          ? entryType(
              checked,
              id,
              listElements,
              setElements,
              recordTarget?.maps ?? [],
            )
          : scalarType(checked, id);
    // A standalone null needs no allocated primitive wrapper. Preserve the
    // established primitive-runtime representation when that runtime is linked.
    if (
      checked.types[id]?.kind === "null" &&
      recordTarget?.primitives === undefined
    )
      type = "general";
    if (
      type === undefined ||
      (layout !== undefined &&
        type === "reference" &&
        !buffer &&
        bigint === undefined)
    )
      fail(
        "type requires an unsupported native representation (type " +
          id +
          ", kind " +
          (checked.types[id]?.kind ?? "missing") +
          ", encoding " +
          (type ?? "none") +
          ", context " +
          (layout === undefined ? "entry" : "closure") +
          ")",
      );
    if (type === "primitive" && recordTarget?.primitives === undefined)
      fail("mixed primitive unions require primitive runtime bindings");
    scalarEncodings[id] = type;
    return type;
  }
  const span = { start: 0, end: 0 };
  try {
    const bodyByFunction: (ClosureBody | undefined)[] = [];
    for (const [id, body] of checked.bodies) bodyByFunction[id] = body;
    const bindingsByNode = createKeyIndex<Span, number>(syntaxHash);
    const bindingsByOwner: number[][] = [];
    for (const binding of checked.bindings.bindings) {
      if (binding === undefined) throw "binding graph invariant";
      if (bindingsByNode.get(binding.node) === undefined)
        bindingsByNode.set(binding.node, binding.id);
      const owner = binding.owner;
      if (owner !== undefined) {
        let owned = bindingsByOwner[owner];
        if (owned === undefined) {
          owned = [];
          bindingsByOwner[owner] = owned;
        }
        owned.push(binding.id);
      }
    }
    for (const alias of checked.bindings.aliases ?? []) {
      if (alias === undefined) throw "binding alias invariant";
      bindingsByNode.set(alias.node, alias.binding);
    }
    function bindingId(node: Span | undefined): number {
      return node === undefined ? -1 : (bindingsByNode.get(node) ?? -1);
    }
    // The checker publishes its relation system in lockstep with exactly
    // this graph; rebuilding one per lowering repeated the whole-table
    // identity and depth analysis. A replaced graph builds its own.
    const owned = checked.typeSystem;
    const validatedTypes: TypeResult<TypeSystem> =
      owned !== undefined && owned.types === checked.types
        ? { ok: true, value: owned.system }
        : createTypeSystem(checked.types);
    // Typed classes lower where their statement is evaluated (module
    // instances move them into the initializer); a module-scope class has
    // no evaluation site here.
    if (checked.module.statements.some((node) => node.kind === "class"))
      fail("typed class declarations require class construction lowering");
    if (!validatedTypes.ok) fail("invalid checked type graph");
    const viewError = incompatibleRepresentationView(
      checked,
      validatedTypes.value,
    );
    if (viewError !== undefined) fail(viewError);
    // Witness types of view-slot bindings cross into JavaScript as views:
    // their layouts hold a hidden view slot.
    const viewed = new Set<number>();
    for (const binding of recordTarget?.recordBindings ?? []) {
      if (binding === undefined) fail("record binding invariant");
      if (
        binding.operation !== "view-slot" &&
        binding.operation !== "set-view-slot"
      )
        continue;
      const witness = bodyByFunction[binding.function]?.parameters[0];
      const type =
        witness === undefined
          ? undefined
          : checked.bindingTypes[bindingId(witness)];
      if (type === undefined)
        fail("view slot binding requires a record witness");
      viewed.add(type);
    }
    const nodeErrorTypes = recordTarget?.nodeErrorTypes;
    const branded =
      nodeErrorTypes === undefined ? undefined : new Set<number>();
    if (nodeErrorTypes !== undefined && branded !== undefined)
      for (const type of [
        nodeErrorTypes.coded,
        nodeErrorTypes.type,
        nodeErrorTypes.range,
        nodeErrorTypes.system,
      ])
        if (type !== undefined) branded.add(type);
    const recordContracts: RecordContracts | undefined =
      recordTarget === undefined
        ? undefined
        : createRecordContracts(
            checked,
            recordTarget.target,
            recordTarget.maxBytes,
            fail,
            listElements,
            setElements,
            recordTarget.maps ?? [],
            validatedTypes.value,
            recordTarget.recordIdentity,
            viewed,
            branded,
            (type) => {
              const signature = checked.types[type];
              if (signature?.kind !== "function")
                fail("class accessor witness requires a function type");
              const result = checked.types[signature.result]?.kind;
              return callbackSignature(
                signature.parameters.map(scalar),
                result === "void" || result === "never"
                  ? "void"
                  : scalar(signature.result),
                type,
              );
            },
          );
    const constants = new Map<number, number | boolean | string>();
    if (layout === undefined) {
      for (const statement of checked.module.statements) {
        if (statement === undefined) fail("module statement invariant");
        if (statement.kind !== "variable") continue;
        if (statement.mode !== "const")
          fail("mutable module state requires module initialization");
        for (const declaration of statement.declarations) {
          if (declaration === undefined) fail("module declaration invariant");
          const value = declaration.initializer;
          if (
            value === undefined ||
            (value.kind !== "number" &&
              value.kind !== "boolean" &&
              value.kind !== "string")
          )
            fail("module initializer requires runtime evaluation");
          const binding = checked.bindings.bindings[bindingId(declaration)];
          if (binding === undefined) fail("module binding invariant");
          constants.set(binding.id, value.value);
        }
      }
    }
    const direct = directFunctions(checked),
      targetIds: (number | undefined)[] = [];
    for (let binding = 0; binding < direct.length; binding++) {
      const fn = direct[binding];
      if (fn !== undefined && bodyByFunction[fn]?.scriptEntry === true)
        direct[binding] = undefined;
    }
    for (let index = 0; index < entries.length; index++) {
      const id = entries[index];
      if (id === undefined) fail("entry function invariant");
      targetIds[id] = index;
    }
    // A nested direct function may capture only other direct functions
    // (themselves included), which need no environment; removing one can
    // invalidate the functions that capture it, so iterate to a fixpoint.
    if (recordTarget !== undefined && layout === undefined)
      for (let changed = true; changed;) {
        changed = false;
        for (let binding = 0; binding < direct.length; binding++) {
          const id = direct[binding];
          if (id === undefined) continue;
          const fn = checked.bindings.functions[id];
          if (fn === undefined || fn.parent === undefined) continue;
          let environment =
            checked.bindings.bindings[binding]?.scope !==
            checked.bindings.functions[fn.parent]?.scope;
          for (const capture of fn.captures)
            if (capture === undefined || direct[capture.binding] === undefined)
              environment = true;
          if (environment) {
            direct[binding] = undefined;
            changed = true;
          }
        }
      }
    const signatures: FunctionSignature[] = entries.map((id) => {
      const body = bodyByFunction[id];
      if (body === undefined) fail("unknown source function");
      const parameters: ScalarType[] = [];
      for (const p of body.parameters) {
        if (p === undefined) fail("unknown source parameter");
        const b = checked.bindings.bindings[bindingId(p)];
        const type = scalar(
          b === undefined ? undefined : checked.bindingTypes[b.id],
        );
        if (p.initializer !== undefined) {
          if (layout !== undefined)
            fail("default parameters require managed module entries");
          parameters.push(defaultInput(type));
        } else parameters.push(type);
      }
      const extraParameters = body.extraParameters;
      if (extraParameters !== undefined)
        for (const extra of extraParameters) {
          if (extra === undefined) fail("unknown padded parameter");
          parameters.push(scalar(extra));
        }
      return {
        parameters,
        returnType:
          initializer?.function === id
            ? "boolean"
            : checked.voidValueReturns?.has(id) === true
              ? "general"
              : checked.types[body.result]?.kind === "void" ||
                  checked.types[body.result]?.kind === "never"
                ? "void"
                : scalar(body.result),
      };
    });
    // The first signature with a given contract that is not an imported
    // entry's, so interning a callback contract is one lookup instead of a
    // scan of every signature. Signatures are only appended, never changed.
    function signatureKey(
      parameters: readonly ScalarType[],
      result: FunctionSignature["returnType"],
    ): string {
      return result + "(" + parameters.join(",") + ")";
    }
    const classEntries = reserveClassEntries(
      checked,
      recordContracts?.classes ?? [],
      entries,
      bodyByFunction,
      targetIds,
      signatures,
      fail,
    );
    const signatureIds = new Map<string, number>();
    const scriptSignatures = new Set<number>();
    for (let index = 0; index < entries.length; index++) {
      const signature = signatures[index];
      if (signature === undefined || imported.has(entries[index] ?? -1))
        continue;
      const scriptEntry =
        bodyByFunction[entries[index] ?? -1]?.scriptEntry === true;
      if (scriptEntry) scriptSignatures.add(index);
      const key =
        (scriptEntry ? "javascript:" : "") +
        signatureKey(signature.parameters, signature.returnType);
      if (!signatureIds.has(key)) signatureIds.set(key, index);
    }

    const semanticWitnesses =
      recordOptions?.signatureTypes === true
        ? new Uint32Array(checked.types.length)
        : undefined;
    // Indirect calls use function IDs as ABI contracts. Intern missing contracts
    // once; their trap bodies are never dispatched by an indirect call.
    function callbackSignature(
      parameters: readonly ScalarType[],
      result: FunctionSignature["returnType"],
      type: number | undefined,
      scriptEntry?: true,
    ): number {
      if (semanticWitnesses !== undefined && scriptEntry !== true) {
        if (
          type === undefined ||
          !Number.isInteger(type) ||
          type < 0 ||
          type >= checked.types.length ||
          checked.types[type]?.kind !== "function"
        )
          fail("semantic callback witness requires a checked function type");
        const existing = semanticWitnesses[type] ?? 0;
        if (existing !== 0) return existing - 1;
        const id = signatures.length;
        signatures.push({ parameters, returnType: result });
        semanticWitnesses[type] = id + 1;
        return id;
      }
      const key =
          (scriptEntry === true ? "javascript:" : "") +
          signatureKey(parameters, result),
        found = signatureIds.get(key);
      if (found !== undefined) return found;
      const id = signatures.length;
      signatures.push({ parameters, returnType: result });
      if (scriptEntry === true) scriptSignatures.add(id);
      signatureIds.set(key, id);
      return id;
    }
    const voidResultsBySignature = new Map<number, readonly number[]>();
    function voidCallResults(target: number): readonly number[] {
      const known = voidResultsBySignature.get(target);
      if (known !== undefined) return known;
      if (semanticWitnesses !== undefined)
        fail(
          "observing a void callback result across managed signatures requires a result adapter",
        );
      const signature = signatures[target];
      if (signature === undefined) throw "void callback signature invariant";
      const parameters = signature.parameters;
      const allowPrefix =
        checked.shorterArityCallback === true && !scriptSignatures.has(target);
      const seen = new Set<string>();
      const witnesses: number[] = [];
      const count = signatures.length;
      for (let index = 0; index < count; index++) {
        const candidate = signatures[index];
        if (candidate === undefined) throw "void result signature invariant";
        if (
          allowPrefix
            ? scriptSignatures.has(index) ||
              candidate.parameters.length > parameters.length
            : candidate.parameters.length !== parameters.length
        )
          continue;
        if (
          !candidate.parameters.every(
            (type, position) => type === parameters[position],
          )
        )
          continue;
        const key = signatureKey(candidate.parameters, candidate.returnType);
        if (seen.has(key)) continue;
        seen.add(key);
        witnesses.push(signatures.length);
        // The stub supplies an environment-free signature address for the
        // guard. Dispatch always calls the closure's own entry.
        signatures.push({
          parameters: candidate.parameters,
          returnType: candidate.returnType,
        });
      }
      voidResultsBySignature.set(target, witnesses);
      return witnesses;
    }
    function parameterType(id: number, index: number): number | undefined {
      const parameter = bodyByFunction[id]?.parameters[index],
        binding = checked.bindings.bindings[bindingId(parameter)];
      return binding === undefined
        ? undefined
        : checked.bindingTypes[binding.id];
    }
    const primitiveSources = recordTarget?.primitives;
    const primitiveRepresentation =
      primitiveSources === undefined
        ? undefined
        : bodyByFunction[primitiveSources.fromUndefined]?.result;
    const primitiveValidator =
      primitiveSources === undefined
        ? undefined
        : runtimeHelpers("primitive", primitiveSources.fromUndefined, []);
    function primitiveHelper(
      source: number,
      parameters: readonly SourceScalarType[],
      result: SourceScalarType,
    ): number {
      const helper = checked.bindings.functions[source];
      if (
        primitiveValidator === undefined ||
        helper === undefined ||
        helper.parent !== undefined ||
        helper.captures.length !== 0
      )
        fail(
          "primitive runtime helper has an incompatible signature or is not included",
        );
      const target = primitiveValidator(source, parameters, result);
      if (!validatedTypes.ok || primitiveRepresentation === undefined)
        fail("invalid primitive representation contract");
      const system = validatedTypes.value;
      const contracts: number[] = [];
      const seenContracts = new Set<number>();
      function presentContract(id: number): void {
        if (seenContracts.has(id)) return;
        seenContracts.add(id);
        const type = checked.types[id];
        if (type?.kind === "undefined") return;
        if (type?.kind === "union") {
          for (const member of type.members) {
            if (member === undefined)
              throw "primitive union contract invariant";
            presentContract(member);
          }
        } else contracts.push(id);
      }
      for (let i = 0; i < parameters.length; i++)
        if (
          parameters[i] === "reference" ||
          parameters[i] === "optional-reference"
        ) {
          const type = parameterType(source, i);
          if (type === undefined) fail("missing primitive receiver contract");
          if (parameters[i] === "optional-reference") presentContract(type);
          else contracts.push(type);
        }
      if (result === "reference") {
        const type = bodyByFunction[source]?.result;
        if (type === undefined) fail("missing primitive result contract");
        contracts.push(type);
      }
      if (
        !contracts.every(
          (type) =>
            system.assignable(type, primitiveRepresentation) &&
            system.assignable(primitiveRepresentation, type),
        )
      )
        fail("primitive runtime representation mismatch");
      return target;
    }
    const primitives: PrimitiveRuntime | undefined =
      primitiveSources === undefined
        ? undefined
        : {
            fromNull: primitiveHelper(
              primitiveSources.fromNull,
              [],
              "reference",
            ),
            isNullish: primitiveHelper(
              primitiveSources.isNullish,
              ["reference"],
              "boolean",
            ),
            fromUndefined: primitiveHelper(
              primitiveSources.fromUndefined,
              [],
              "reference",
            ),
            fromNumber: primitiveHelper(
              primitiveSources.fromNumber,
              ["number"],
              "reference",
            ),
            fromBoolean: primitiveHelper(
              primitiveSources.fromBoolean,
              ["boolean"],
              "reference",
            ),
            fromString: primitiveHelper(
              primitiveSources.fromString,
              ["string"],
              "reference",
            ),
            fromOptionalNumber: primitiveHelper(
              primitiveSources.fromOptionalNumber,
              ["optional-number"],
              "reference",
            ),
            fromOptionalString: primitiveHelper(
              primitiveSources.fromOptionalString,
              ["optional-string"],
              "reference",
            ),
            fromOptionalBoolean: primitiveHelper(
              primitiveSources.fromOptionalBoolean,
              ["optional-boolean"],
              "reference",
            ),
            fromOptionalBox: primitiveHelper(
              primitiveSources.fromOptionalBox,
              ["optional-reference"],
              "reference",
            ),
            readNumber: primitiveHelper(
              primitiveSources.readNumber,
              ["reference"],
              "number",
            ),
            readBoolean: primitiveHelper(
              primitiveSources.readBoolean,
              ["reference"],
              "boolean",
            ),
            readString: primitiveHelper(
              primitiveSources.readString,
              ["reference"],
              "string",
            ),
            readOptionalNumber: primitiveHelper(
              primitiveSources.readOptionalNumber,
              ["reference"],
              "optional-number",
            ),
            readOptionalString: primitiveHelper(
              primitiveSources.readOptionalString,
              ["reference"],
              "optional-string",
            ),
            readOptionalBoolean: primitiveHelper(
              primitiveSources.readOptionalBoolean,
              ["reference"],
              "optional-boolean",
            ),
            kindOf: primitiveHelper(
              primitiveSources.kindOf,
              ["reference"],
              "string",
            ),
            truthy: primitiveHelper(
              primitiveSources.truthy,
              ["reference"],
              "boolean",
            ),
            canonicalKey: primitiveHelper(
              primitiveSources.canonicalKey,
              ["reference"],
              "reference",
            ),
            canonicalOptionalNumber: primitiveHelper(
              primitiveSources.canonicalOptionalNumber,
              ["optional-number"],
              "optional-number",
            ),
            strictEqual: primitiveHelper(
              primitiveSources.strictEqual,
              ["reference", "reference"],
              "boolean",
            ),
          };
    /** The BigInt helpers, validated once a checked type mentions bigint:
     * every reference parameter and result must be exactly the record the
     * literal helper returns (js-runtime's BigIntValue). */
    const bigIntSources = recordTarget?.bigints;
    const bigints: BigIntRuntime | undefined =
      bigIntSources === undefined || !usesBigInt(checked)
        ? undefined
        : validateBigIntRuntime(bigIntSources);
    function validateBigIntRuntime(sources: BigIntRuntime): BigIntRuntime {
      const representation = bodyByFunction[sources.literal]?.result;
      if (
        !validatedTypes.ok ||
        representation === undefined ||
        checked.types[representation]?.kind !== "object"
      )
        fail("BigInt runtime requires a BigIntValue record representation");
      const system = validatedTypes.value;
      function same(type: number | undefined): boolean {
        return (
          type !== undefined &&
          representation !== undefined &&
          system.assignable(type, representation) &&
          system.assignable(representation, type)
        );
      }
      function helper(
        source: number,
        parameters: readonly SourceScalarType[],
        result: SourceScalarType | "void",
      ): number {
        const target = targetIds[source],
          signature = target === undefined ? undefined : signatures[target],
          binding = checked.bindings.functions[source];
        if (
          target === undefined ||
          signature === undefined ||
          binding === undefined ||
          binding.parent !== undefined ||
          binding.captures.length !== 0 ||
          signature.returnType !== result ||
          signature.parameters.length !== parameters.length ||
          signature.parameters.some((p, i) => p !== parameters[i])
        )
          fail(
            "BigInt runtime helper " +
              String(source) +
              " is missing or has an incompatible signature",
          );
        for (let i = 0; i < parameters.length; i++)
          if (parameters[i] === "reference" && !same(parameterType(source, i)))
            fail("BigInt runtime parameter representation mismatch");
        if (result === "reference" && !same(bodyByFunction[source]?.result))
          fail("BigInt runtime result representation mismatch");
        return target;
      }
      const pair = (source: number): number =>
        helper(source, ["reference", "reference"], "reference");
      const unary = (source: number): number =>
        helper(source, ["reference"], "reference");
      const binary = sources.binary;
      return {
        literal: helper(sources.literal, ["string"], "reference"),
        literalInline: helper(
          sources.literalInline,
          ["boolean", "number", "number", "number", "number", "number"],
          "reference",
        ),
        binary: {
          "+": pair(binary["+"]),
          "-": pair(binary["-"]),
          "*": pair(binary["*"]),
          "/": pair(binary["/"]),
          "%": pair(binary["%"]),
          "**": pair(binary["**"]),
          "&": pair(binary["&"]),
          "|": pair(binary["|"]),
          "^": pair(binary["^"]),
          "<<": pair(binary["<<"]),
          ">>": pair(binary[">>"]),
        },
        negate: unary(sources.negate),
        not: unary(sources.not),
        compare: helper(sources.compare, ["reference", "reference"], "number"),
        compareNumber: helper(
          sources.compareNumber,
          ["reference", "number"],
          "number",
        ),
        equal: helper(sources.equal, ["reference", "reference"], "boolean"),
        truthy: helper(sources.truthy, ["reference"], "boolean"),
        toString: helper(sources.toString, ["reference"], "string"),
        toNumber: helper(sources.toNumber, ["reference"], "number"),
        fromNumber: helper(sources.fromNumber, ["number"], "reference"),
        fromBoolean: helper(sources.fromBoolean, ["boolean"], "reference"),
        asWidth: helper(
          sources.asWidth,
          ["number", "reference", "boolean"],
          "reference",
        ),
        toWord64: helper(
          sources.toWord64,
          ["reference", "Uint32Array", "number"],
          "void",
        ),
        fromWord64: helper(
          sources.fromWord64,
          ["Uint32Array", "boolean"],
          "reference",
        ),
        hash: helper(sources.hash, ["reference"], "number"),
      };
    }
    const realmTypeof = recordTarget?.realmTypeof;
    const realmErrorSources = recordTarget?.realmErrors;
    function generalRuntimeHelper(
      source: number,
      params: readonly ScalarType[],
      message: string,
    ): number {
      const target = targetIds[source];
      const signature = target === undefined ? undefined : signatures[target];
      if (
        target === undefined ||
        signature?.returnType !== "general" ||
        signature.parameters.length !== params.length ||
        params.some((type, index) => type !== signature.parameters[index]) ||
        checked.bindings.functions[source]?.parent !== undefined ||
        checked.bindings.functions[source]?.captures.length !== 0
      )
        fail(message);
      return target;
    }
    function errorRecord(source: number): number {
      const contracts = recordContracts;
      if (contracts === undefined) fail("missing mixed native error layouts");
      const witness = bodyByFunction[source]?.parameters[0];
      const type = checked.bindingTypes[bindingId(witness)];
      const record = type === undefined ? undefined : contracts.forType(type);
      if (record === undefined || contracts.viewSlot(record) !== 2)
        fail("native error layout requires a traced view slot");
      const fields = contracts.records[record]?.fields;
      const message = fields?.[0];
      if (
        message === undefined ||
        message.type !== "string" ||
        message.offset !== recordHeaderBytes ||
        fields?.[1]?.type !== "boolean"
      )
        fail("native error layout requires a message and presence flag");
      return record;
    }
    const realmErrors: RealmErrorRuntime | undefined =
      realmErrorSources === undefined
        ? undefined
        : {
            view: generalRuntimeHelper(
              realmErrorSources.view,
              ["general"],
              "invalid mixed native error helper signature",
            ),
            operation: generalRuntimeHelper(
              realmErrorSources.operation,
              ["general", "string"],
              "invalid mixed native error helper signature",
            ),
            error: errorRecord(realmErrorSources.error),
            typeError: errorRecord(realmErrorSources.typeError),
            rangeError: errorRecord(realmErrorSources.rangeError),
            referenceError: errorRecord(realmErrorSources.referenceError),
            applies: realmErrorSources.applies,
          };
    function nodeErrorRecord(type: number | undefined): number | undefined {
      return type === undefined ? undefined : recordContracts?.forType(type);
    }
    const nodeErrors =
      nodeErrorTypes === undefined
        ? undefined
        : {
            coded: nodeErrorRecord(nodeErrorTypes.coded),
            type: nodeErrorRecord(nodeErrorTypes.type),
            range: nodeErrorRecord(nodeErrorTypes.range),
            system: nodeErrorRecord(nodeErrorTypes.system),
            info: nodeErrorRecord(nodeErrorTypes.info),
          };
    const flowStorage =
      realmErrors === undefined && !hasUninitializedReads(checked)
        ? undefined
        : planFlowPropertyStorage(checked);
    const nonNullStorage = planNonNullStorage(checked, scalar);
    function bindingScalar(binding: number): SourceScalarType {
      if (flowStorage?.bindings.has(binding) === true) return "general";
      const nonNull = nonNullStorage?.bindings.get(binding);
      if (nonNull !== undefined) return nonNull;
      return scalar(checked.bindingTypes[binding]);
    }
    function realmTypeofTarget(span: IRSpan): number | undefined {
      if (realmTypeof === undefined || !realmTypeof.applies(span))
        return undefined;
      const target = targetIds[realmTypeof.function];
      const signature = target === undefined ? undefined : signatures[target];
      if (
        target === undefined ||
        signature?.returnType !== "string" ||
        signature.parameters.length !== 1 ||
        signature.parameters[0] !== "general" ||
        checked.bindings.functions[realmTypeof.function]?.parent !==
          undefined ||
        checked.bindings.functions[realmTypeof.function]?.captures.length !== 0
      )
        fail("realm typeof helper requires (unknown) => string");
      return target;
    }
    function realmCallTarget(): number | undefined {
      const source = recordTarget?.realmCall;
      if (source === undefined) return undefined;
      const target = generalRuntimeHelper(
        source,
        ["general", "general", "reference"],
        "invalid realm call helper signature",
      );
      const argumentsType = parameterType(source, 2);
      const argumentsList = checked.types[argumentsType ?? -1];
      if (
        argumentsList?.kind !== "array" ||
        checked.types[argumentsList.element]?.kind !== "unknown"
      )
        fail("realm call helper requires a general argument list");
      return target;
    }
    /** The BigIntValue record layout, planned on first use. */
    function bigIntRecord(): number | undefined {
      const source = recordTarget?.bigIntRepresentation;
      const type =
        source === undefined ? undefined : bodyByFunction[source]?.result;
      return type === undefined ? undefined : recordContracts?.forType(type);
    }
    /** An on-demand pure-TS stdlib runtime helper, verified top-level. */
    function builtinHelper(key: string): number {
      const source = recordTarget?.builtinHelpers?.get(key);
      const target = source === undefined ? undefined : targetIds[source];
      const helper =
        source === undefined ? undefined : checked.bindings.functions[source];
      if (
        target === undefined ||
        helper === undefined ||
        helper.parent !== undefined ||
        helper.captures.length !== 0
      )
        fail("builtin helper requires an included runtime function: " + key);
      return target;
    }
    /** The NativeDataViewBox record layout, planned on first use. */
    function dataViewRecord(): number | undefined {
      const source = recordTarget?.builtinHelpers?.get(
        "data-view:dataViewCreate",
      );
      const type =
        source === undefined ? undefined : bodyByFunction[source]?.result;
      return type === undefined ? undefined : recordContracts?.forType(type);
    }
    function numberFormatter(): number {
      const source = recordTarget?.numberToString;
      const target = source === undefined ? undefined : targetIds[source];
      const signature = target === undefined ? undefined : signatures[target];
      const parameter =
        source === undefined ? undefined : parameterType(source, 0);
      const helper =
        source === undefined ? undefined : checked.bindings.functions[source];
      if (
        target === undefined ||
        signature?.returnType !== "string" ||
        signature.parameters.length !== 1 ||
        signature.parameters[0] !== "number" ||
        parameter === undefined ||
        checked.types[parameter]?.kind !== "number" ||
        helper === undefined ||
        helper.parent !== undefined ||
        helper.captures.length !== 0
      )
        fail(
          "Number formatting requires an included (number) => string runtime helper",
        );
      return target;
    }
    function sharedBlockAllocator(): number {
      const source = recordTarget?.sharedBlock;
      const target = source === undefined ? undefined : targetIds[source];
      const signature = target === undefined ? undefined : signatures[target];
      const helper =
        source === undefined ? undefined : checked.bindings.functions[source];
      if (
        target === undefined ||
        signature?.returnType !== "number" ||
        signature.parameters.length !== 1 ||
        signature.parameters[0] !== "number" ||
        helper === undefined ||
        helper.parent !== undefined ||
        helper.captures.length !== 0
      )
        fail(
          "SharedArrayBuffer requires the shared buffer runtime (native-shared-buffer)",
        );
      return target;
    }
    function sharedBlockChecker(): number | undefined {
      const source = recordTarget?.sharedBlockCheck;
      if (source === undefined) return undefined;
      const target = targetIds[source];
      const signature = target === undefined ? undefined : signatures[target];
      const helper = checked.bindings.functions[source];
      if (
        target === undefined ||
        signature?.returnType !== "boolean" ||
        signature.parameters.length !== 1 ||
        signature.parameters[0] !== "Uint8Array" ||
        helper === undefined ||
        helper.parent !== undefined ||
        helper.captures.length !== 0
      )
        return undefined;
      return target;
    }
    function atomicsWaitHelper(): number {
      const source = recordTarget?.atomicsWait;
      const target = source === undefined ? undefined : targetIds[source];
      const signature = target === undefined ? undefined : signatures[target];
      const helper =
        source === undefined ? undefined : checked.bindings.functions[source];
      if (
        target === undefined ||
        signature?.returnType !== "string" ||
        signature.parameters.length !== 6 ||
        signature.parameters.some((p) => p !== "number") ||
        helper === undefined ||
        helper.parent !== undefined ||
        helper.captures.length !== 0
      )
        fail(
          "Atomics.wait requires the shared buffer runtime (native-shared-buffer)",
        );
      return target;
    }
    function atomicsNotifyHelper(): number {
      const source = recordTarget?.atomicsNotify;
      const target = source === undefined ? undefined : targetIds[source];
      const signature = target === undefined ? undefined : signatures[target];
      const helper =
        source === undefined ? undefined : checked.bindings.functions[source];
      if (
        target === undefined ||
        signature?.returnType !== "number" ||
        signature.parameters.length !== 4 ||
        signature.parameters.some((p) => p !== "number") ||
        helper === undefined ||
        helper.parent !== undefined ||
        helper.captures.length !== 0
      )
        fail(
          "Atomics.notify requires the shared buffer runtime (native-shared-buffer)",
        );
      return target;
    }
    function runtimeHelpers(
      name: string,
      create: number,
      receivers: readonly number[],
    ): (
      id: number,
      parameters: readonly ScalarType[],
      result: ScalarType | "void",
    ) => number {
      const runtimeTypes = validatedTypes,
        representation = bodyByFunction[create]?.result;
      if (
        !runtimeTypes.ok ||
        representation === undefined ||
        checked.types[representation]?.kind !== "object"
      )
        fail(name + " runtime requires an object representation");
      const runtimeSystem = runtimeTypes.value;
      for (const id of receivers) {
        if (id === undefined) fail(name + " runtime receiver invariant");
        const type = parameterType(id, 0);
        if (
          type === undefined ||
          !runtimeSystem.assignable(representation, type) ||
          !runtimeSystem.assignable(type, representation)
        )
          fail(name + " runtime receiver representation mismatch");
      }
      function helper(
        id: number,
        parameters: readonly ScalarType[],
        result: ScalarType | "void",
      ): number {
        const target = targetIds[id],
          signature = target === undefined ? undefined : signatures[target];
        if (
          target === undefined ||
          signature === undefined ||
          signature.returnType !== result ||
          signature.parameters.length !== parameters.length ||
          signature.parameters.some((p, i) => p !== parameters[i])
        )
          return fail(
            name +
              " runtime signature mismatch for " +
              String(id) +
              ": expected (" +
              parameters.join(",") +
              ") => " +
              result +
              "; received " +
              (signature === undefined
                ? "missing"
                : "(" +
                  signature.parameters.join(",") +
                  ") => " +
                  signature.returnType),
          );
        // Physical string/number encodings also cover literals. A helper must
        // accept every value promised by the source operation, not just a literal.
        for (let i = 0; i < parameters.length; i++) {
          const expected = parameters[i];
          const primitive =
            expected === "string" || expected === "optional-string"
              ? "string"
              : expected === "number" || expected === "optional-number"
                ? "number"
                : expected === "boolean" || expected === "optional-boolean"
                  ? "boolean"
                  : undefined;
          const nullable =
            expected === "optional-string" ||
            expected === "optional-boolean" ||
            expected === "optional-number" ||
            expected === "optional-reference";
          if (primitive === undefined && !nullable) continue;
          const actual = parameterType(id, i);
          const broad =
            primitive === undefined
              ? undefined
              : checked.types.findIndex(
                  (t) => t !== undefined && t.kind === primitive,
                );
          const absent = checked.types.findIndex(
            (t) => t !== undefined && t.kind === "undefined",
          );
          if (
            actual === undefined ||
            (broad !== undefined &&
              (broad < 0 || !runtimeSystem.assignable(broad, actual))) ||
            (nullable &&
              (absent < 0 || !runtimeSystem.assignable(absent, actual)))
          )
            fail(name + " runtime parameter contract mismatch");
        }
        return target;
      }
      return helper;
    }
    function validateCollectionElement(
      inputElement: CollectionElement,
      writes: readonly { readonly function: number; readonly index: number }[],
      read?: number,
      erasedRecords: boolean = false,
    ): void {
      const element = inputElement;
      if (typeof element !== "number") return;
      const objectType = element;
      const system = validatedTypes;
      const encoding =
        entryType(
          checked,
          element,
          listElements,
          setElements,
          recordTarget?.maps ?? [],
        ) ?? "";
      if (
        !system.ok ||
        !(
          isNativeTypedArray(encoding) ||
          [
            "reference",
            "optional-reference",
            "primitive",
            "general",
            "optional-number",
            "optional-string",
            "boolean",
            "optional-boolean",
          ].includes(encoding)
        )
      )
        fail(
          "collection runtime requires a supported registered element encoding",
        );
      // A binding vouching for erased elements accepts a helper specialized
      // for another element of the same encoding class.
      const erased = erasedRecords
        ? listElementClass(checked, element)
        : undefined;
      for (const write of writes) {
        if (write === undefined) fail("write array invariant");
        const actual = parameterType(write.function, write.index);
        if (
          actual === undefined ||
          !(
            system.value.assignable(element, actual) ||
            (erased !== undefined &&
              listElementClass(checked, presentListElement(checked, actual)) ===
                erased)
          )
        )
          fail("collection runtime parameter contract mismatch");
      }
      if (read === undefined) return;
      const result = bodyByFunction[read]?.result;
      const seen = new Set<number>();
      function validRead(id: number): boolean {
        if (seen.has(id)) return true;
        seen.add(id);
        if (erased !== undefined && listElementClass(checked, id) === erased)
          return true;
        const type = checked.types[id];
        if (type?.kind === "union") return type.members.every(validRead);
        return (
          type?.kind === "undefined" ||
          (system.ok && system.value.assignable(id, objectType))
        );
      }
      if (result === undefined || !validRead(result))
        fail("collection runtime read contract mismatch");
    }
    const lists: ListRuntimeBinding[] = [];
    for (const binding of recordTarget?.lists ?? []) {
      if (binding === undefined) fail("binding array invariant");
      const element = binding.element;
      if (lists.some((l) => l.element === element))
        fail("duplicate list runtime element binding");
      const source = binding.runtime;
      const encoding: ScalarType =
        typeof element === "number" ? scalar(element) : element;
      const optionalEncoding: ScalarType =
        encoding === "boolean" || encoding === "optional-boolean"
          ? "optional-boolean"
          : encoding === "number"
            ? "optional-number"
            : encoding === "string"
              ? "optional-string"
              : encoding === "primitive" || encoding === "general"
                ? encoding
                : "optional-reference";
      validateCollectionElement(
        element,
        [
          { function: source.write, index: 2 },
          { function: source.push, index: 1 },
        ],
        source.read,
        binding.erasedRecords === true,
      );
      const sort = source.sort,
        has = source.has,
        remove = source.delete,
        resize = source.resize,
        pop = source.pop,
        wrap = source.wrap,
        empty = source.empty,
        isDense = source.isDense;
      const receivers = [source.read, source.write, source.push, source.length];
      for (const receiver of [sort, has, remove, resize, pop, isDense]) {
        if (receiver !== undefined) receivers.push(receiver);
      }
      const helper = runtimeHelpers(
        encoding + " list",
        source.create,
        receivers,
      );
      let wrapId: number | undefined;
      if (wrap !== undefined) {
        const wrapContract = runtimeHelpers(encoding + " list wrap", wrap, [
          source.length,
        ]);
        wrapId = wrapContract(wrap, ["Float64Array"], "reference");
      }
      let emptyId: number | undefined;
      if (empty !== undefined) {
        const emptyContract = runtimeHelpers(encoding + " list empty", empty, [
          source.length,
        ]);
        emptyId = emptyContract(empty, [], "reference");
      }
      if (sort !== undefined) {
        const system = validatedTypes;
        if (!system.ok) fail("sort type system invariant");
        const representation = bodyByFunction[source.create]?.result;
        const returned = bodyByFunction[sort]?.result;
        const comparatorId = parameterType(sort, 1);
        const comparator =
          comparatorId === undefined ? undefined : checked.types[comparatorId];
        const elementType =
          typeof element === "number"
            ? element
            : checked.types.findIndex(
                (t) => t !== undefined && t.kind === element,
              );
        const numberType = checked.types.findIndex(
          (t) => t !== undefined && t.kind === "number",
        );
        if (
          representation === undefined ||
          returned === undefined ||
          !system.value.assignable(representation, returned) ||
          !system.value.assignable(returned, representation)
        )
          fail("sort runtime result representation mismatch");
        if (
          comparator?.kind !== "function" ||
          comparator.parameters.length !== 2 ||
          elementType < 0 ||
          numberType < 0 ||
          !system.value.assignable(numberType, comparator.result) ||
          !system.value.assignable(comparator.result, numberType) ||
          comparator.parameters.some(
            (p) =>
              !system.value.assignable(p, elementType) ||
              !system.value.assignable(elementType, p),
          )
        )
          fail("sort runtime comparator contract mismatch");
      }
      lists.push({
        element: element,
        runtime: {
          create: helper(source.create, ["number"], "reference"),
          ...(sort === undefined
            ? {}
            : {
                sort: helper(sort, ["reference", "reference"], "reference"),
              }),
          read: helper(source.read, ["reference", "number"], optionalEncoding),
          write: helper(
            source.write,
            ["reference", "number", optionalEncoding],
            "void",
          ),
          push: helper(source.push, ["reference", optionalEncoding], "number"),
          length: helper(source.length, ["reference"], "number"),
          ...(has === undefined
            ? {}
            : { has: helper(has, ["reference", "number"], "boolean") }),
          ...(remove === undefined
            ? {}
            : {
                delete: helper(remove, ["reference", "number"], "boolean"),
              }),
          ...(resize === undefined
            ? {}
            : {
                resize: helper(resize, ["reference", "number"], "void"),
              }),
          ...(pop === undefined
            ? {}
            : { pop: helper(pop, ["reference"], optionalEncoding) }),
          ...(wrapId === undefined ? {} : { wrap: wrapId }),
          ...(emptyId === undefined ? {} : { empty: emptyId }),
          ...(isDense === undefined
            ? {}
            : { isDense: helper(isDense, ["reference"], "boolean") }),
        },
      });
    }
    const sets: SetRuntimeBinding[] = [];
    for (const binding of recordTarget?.sets ?? []) {
      if (binding === undefined) fail("binding array invariant");
      if (sets.some((s) => s.element === binding.element))
        fail("duplicate set runtime element binding");
      const source = binding.runtime;
      const sourceElement = binding.element;
      const element: ScalarType =
        typeof sourceElement === "number"
          ? scalar(sourceElement)
          : sourceElement;
      if (element === "optional-number" && primitives === undefined)
        fail(
          "optional numeric collection keys require primitive runtime bindings",
        );
      validateCollectionElement(
        sourceElement,
        [
          { function: source.has, index: 1 },
          { function: source.add, index: 1 },
          { function: source.delete, index: 1 },
        ],
        source.iterator?.read,
      );
      const sourceIterator = source.iterator;
      const receivers = [
        source.has,
        source.add,
        source.delete,
        source.clear,
        source.size,
      ];
      if (sourceIterator !== undefined) receivers.push(sourceIterator.create);
      const sourceClone = source.clone;
      if (sourceClone !== undefined) receivers.push(sourceClone);
      const helper = runtimeHelpers(element + " set", source.create, receivers);
      let clone: number | undefined;
      if (sourceClone !== undefined) {
        // Validate the returned object representation as well as the receiver.
        const contract = runtimeHelpers(element + " set clone", sourceClone, [
          source.has,
        ]);
        clone = contract(sourceClone, ["reference"], "reference");
      }
      let iterator: SetRuntimeBinding["runtime"]["iterator"];
      if (sourceIterator !== undefined) {
        const contract = runtimeHelpers(
          element + " set iterator",
          sourceIterator.create,
          [sourceIterator.advance, sourceIterator.read],
        );
        iterator = {
          create: contract(sourceIterator.create, ["reference"], "reference"),
          advance: contract(sourceIterator.advance, ["reference"], "boolean"),
          read: contract(sourceIterator.read, ["reference"], element),
        };
      }
      sets.push({
        element: binding.element,
        runtime: {
          create: helper(source.create, [], "reference"),
          has: helper(source.has, ["reference", element], "boolean"),
          add: helper(source.add, ["reference", element], "boolean"),
          delete: helper(source.delete, ["reference", element], "boolean"),
          clear: helper(source.clear, ["reference"], "void"),
          size: helper(source.size, ["reference"], "number"),
          ...(clone === undefined ? {} : { clone }),
          ...(iterator === undefined ? {} : { iterator }),
        },
      });
    }
    const maps: MapRuntimeBinding[] = [];
    for (const binding of recordTarget?.maps ?? []) {
      if (binding === undefined) fail("binding array invariant");
      if (maps.some((m) => m.key === binding.key && m.value === binding.value))
        fail("duplicate map runtime key binding");
      const source = binding.runtime;
      const keyElement = binding.key,
        valueElement = binding.value;
      const key: ScalarType =
        typeof keyElement === "number" ? scalar(keyElement) : keyElement;
      const value: ScalarType =
        typeof valueElement === "number" ? scalar(valueElement) : valueElement;
      const erasedMap = binding.erasedRecords === true;
      validateCollectionElement(
        binding.key,
        [source.get, source.has, source.set, source.delete].map((id) => ({
          function: id,
          index: 1,
        })),
        undefined,
        erasedMap,
      );
      validateCollectionElement(
        binding.value,
        [{ function: source.set, index: 2 }],
        source.get,
        erasedMap,
      );
      const sourceIterator = source.iterator;
      if (sourceIterator !== undefined) {
        validateCollectionElement(
          binding.key,
          [{ function: source.set, index: 1 }],
          sourceIterator.key,
          erasedMap,
        );
        validateCollectionElement(
          binding.value,
          [{ function: source.set, index: 2 }],
          sourceIterator.value,
          erasedMap,
        );
      }
      const receivers = [
        source.get,
        source.has,
        source.set,
        source.delete,
        source.clear,
        source.size,
      ];
      if (sourceIterator !== undefined) receivers.push(sourceIterator.create);
      const helper = runtimeHelpers(key + " map", source.create, receivers);
      let iterator: MapRuntimeBinding["runtime"]["iterator"];
      if (sourceIterator !== undefined) {
        const contract = runtimeHelpers(
          key + " map iterator",
          sourceIterator.create,
          [sourceIterator.advance, sourceIterator.key, sourceIterator.value],
        );
        iterator = {
          create: contract(sourceIterator.create, ["reference"], "reference"),
          advance: contract(sourceIterator.advance, ["reference"], "boolean"),
          key: contract(sourceIterator.key, ["reference"], key),
          value: contract(sourceIterator.value, ["reference"], value),
        };
      }
      if (key === "optional-number" && primitives === undefined)
        fail(
          "optional numeric collection keys require primitive runtime bindings",
        );
      maps.push({
        key: binding.key,
        value: binding.value,
        runtime: {
          create: helper(source.create, [], "reference"),
          get: helper(
            source.get,
            ["reference", key],
            value === "primitive" || value === "general"
              ? value
              : value === "reference" || value === "optional-reference"
                ? "optional-reference"
                : value === "string" || value === "optional-string"
                  ? "optional-string"
                  : value === "boolean" || value === "optional-boolean"
                    ? "optional-boolean"
                    : "optional-number",
          ),
          has: helper(source.has, ["reference", key], "boolean"),
          set: helper(source.set, ["reference", key, value], "boolean"),
          delete: helper(source.delete, ["reference", key], "boolean"),
          clear: helper(source.clear, ["reference"], "void"),
          size: helper(source.size, ["reference"], "number"),
          ...(iterator === undefined ? {} : { iterator }),
        },
      });
    }
    const environment: Environment | undefined =
      layout === undefined
        ? undefined
        : {
            byteLength: layout.layout.size,
            cells: layout.cells.map((c) => {
              const b = checked.bindings.bindings[c.binding];
              if (
                b === undefined ||
                b.scope !== layout.scope ||
                b.mutable !== c.mutable
              )
                fail("layout does not match checked bindings");
              const type = scalar(checked.bindingTypes[c.binding]);
              if (
                c.storage.size !== scalarByteLength(type) ||
                c.storage.alignment !== 8
              )
                fail("layout does not use scalar cell encodings");
              const borrowed: { readonly borrowed?: true } = isNativeTypedArray(
                type,
              )
                ? { borrowed: true }
                : {};
              return {
                type,
                ...borrowed,
                stateOffset: c.stateOffset,
                valueOffset: c.valueOffset,
                mutable: c.mutable,
              };
            }),
          };
    const ownedCells: (number | undefined)[] = [],
      capturePlan = planCaptures(checked),
      valueCaptures = capturePlan.values;
    const ownedFunctions = new Map<
      number,
      { record: number; bindings: readonly number[] }
    >();
    if (recordContracts !== undefined && layout === undefined) {
      for (const binding of checked.bindings.bindings) {
        if (binding === undefined) fail("binding array invariant");
        const owner = binding.owner;
        if (
          !binding.captured ||
          owner === undefined ||
          targetIds[owner] === undefined ||
          imported.has(owner) ||
          addressStubs.has(owner) ||
          direct[binding.id] !== undefined ||
          constants.has(binding.id)
        )
          continue;
        const scope = checked.bindings.scopes[binding.scope];
        if (
          scope?.kind !== "function" &&
          scope?.kind !== "block" &&
          scope?.kind !== "for"
        )
          fail("unsupported owned capture scope");
        const type = bindingScalar(binding.id);
        // Preserve the existing capture layout of ordinary typed sources.
        // General lowering explicitly marks initialized value snapshots.
        if (
          valueCaptures[binding.id] === 1 &&
          binding.capture !== "value" &&
          scalarByteLength(type) !== 8
        )
          valueCaptures[binding.id] = 0;
        ownedCells[binding.id] = recordContracts.append({
          byteLength: alignAllocation(
            recordHeaderBytes + scalarByteLength(type) + 1,
          ),
          fields: [
            {
              offset: recordHeaderBytes,
              stateOffset: recordHeaderBytes + scalarByteLength(type),
              type,
              mutable: binding.mutable,
            },
          ],
        });
      }
      for (const sourceId of entries) {
        if (sourceId === undefined) fail("sourceId array invariant");
        if (imported.has(sourceId) || addressStubs.has(sourceId)) continue;
        const fn = checked.bindings.functions[sourceId];
        if (fn === undefined) continue;
        const bindings = fn.captures
          .map((c) => c.binding)
          .filter((id) => direct[id] === undefined && !constants.has(id));
        if (bindings.length === 0) continue;
        let offset: number = recordHeaderBytes;
        const fields: RecordField[] = [];
        for (const binding of bindings) {
          if (binding === undefined || ownedCells[binding] === undefined)
            fail("owned capture requires an included lexical owner");
          const type: ScalarType =
            valueCaptures[binding] === 1
              ? scalar(checked.bindingTypes[binding])
              : "reference";
          fields.push({ offset, type, mutable: false });
          offset += scalarByteLength(type);
        }
        ownedFunctions.set(sourceId, {
          bindings,
          record: recordContracts.append({
            byteLength: alignAllocation(offset),
            fields,
          }),
        });
      }
    }
    // Index owned construction plans by their first required binding so each
    // entry inspects only buckets for bindings it owns/captures instead of
    // scanning all ownedFunctions per entry, while preserving original plan
    // order (plus an explicit empty-binding lane if ever present).
    const ownedConstructorsByFirstBinding = new Map<
      number,
      IndexedOwnedConstruction[]
    >();
    const emptyOwnedConstructors: IndexedOwnedConstruction[] = [];
    let ownedRank = 0;
    for (const [source, construction] of ownedFunctions) {
      const target = targetIds[source];
      if (target === undefined) continue;
      const indexed: IndexedOwnedConstruction = {
        rank: ownedRank++,
        target,
        record: construction.record,
        bindings: construction.bindings,
      };
      const first = construction.bindings[0];
      if (first === undefined) {
        emptyOwnedConstructors.push(indexed);
      } else {
        let bucket = ownedConstructorsByFirstBinding.get(first);
        if (bucket === undefined) {
          bucket = [];
          ownedConstructorsByFirstBinding.set(first, bucket);
        }
        bucket.push(indexed);
      }
    }
    // Map checked function nodes to their function IDs once so hoisted
    // function lookup stays O(1) instead of scanning checked.bindings.functions.
    const functionIdByNode = createKeyIndex<Span, number>(syntaxHash);
    for (const boundFn of checked.bindings.functions) {
      if (boundFn !== undefined) functionIdByNode.set(boundFn.node, boundFn.id);
    }
    // Source node identity is shared by all function adaptations. Build this
    // once rather than allocating module-wide reference tables per function.
    const referenceBindings = createKeyIndex<Expression, number>(syntaxHash);
    for (const reference of checked.bindings.references) {
      if (reference === undefined) fail("reference graph invariant");
      const binding = reference.binding;
      if (binding !== undefined) referenceBindings.set(reference.node, binding);
    }
    const preparedLowering = recordTarget?.preparedLowering;
    const functionSlots: (FunctionIR | undefined)[] = [];
    const pendingEntries: PendingPreparedEntry[] = [];
    const pendingOffsets: number[] = [];
    const pendingWeights: number[] = [];
    const pendingFnIds: number[] = [];
    let pendingBodyWriter: ByteWriter = createByteWriter(
      preparedLowering === undefined ? 16 : 65536,
    );
    let pendingTotalWeight = 0;
    let serialFallbackCount = 0;

    function finalizeLoweredEntry(
      lowered: FunctionIR,
      meta: PendingPreparedEntry,
    ): void {
      let original: FunctionIR =
        meta.scriptEntry === true
          ? meta.noLegacyArguments === true
            ? {
                ...lowered,
                exported: false,
                scriptEntry: true,
                noLegacyArguments: true,
              }
            : { ...lowered, exported: false, scriptEntry: true }
          : lowered;
      if (meta.debugCandidates !== undefined) {
        const variables: SourceVariable[] = [],
          slots: SlotBinding[] = [];
        for (const candidate of meta.debugCandidates) {
          if (candidate === undefined || candidate.slot >= lowered.slots.length)
            continue;
          slots.push({ slot: candidate.slot, variable: variables.length });
          variables.push(candidate.variable);
        }
        original = {
          ...original,
          debug: { variables, slots, values: [], inlineSites: [] },
        };
      }
      functionSlots[meta.fnId] =
        meta.environment === undefined
          ? original
          : cells(
              original,
              meta.captureSlots,
              meta.environment,
              meta.parameterCount,
              meta.fnId,
              signatures,
              meta.initialization,
            );
    }

    function flushPendingBatch(): void {
      const count = pendingEntries.length;
      if (count === 0) return;
      const offsets = new Uint32Array(pendingOffsets);
      const weights = new Uint32Array(pendingWeights);
      const fnIds = new Uint32Array(pendingFnIds);
      const bodyBytes = pendingBodyWriter.bytes.subarray(
        0,
        pendingBodyWriter.length,
      );
      const sharedCheck = sharedBlockChecker();
      let workerFunctions: readonly (FunctionIR | undefined)[] | undefined;
      if (count >= 2 && preparedLowering !== undefined) {
        const shared: PreparedLoweringShared = {
          signatures,
          lists,
          sets,
          maps,
          primitives,
          bigints,
          dynamicSignatures: [],
          nodeErrors,
          generalObjectViews,
          sharedBlockCheck: sharedCheck,
        };
        const sharedBytes = encodePreparedLoweringShared(shared);
        const result = preparedLowering({
          sharedBytes,
          bodyBytes,
          offsets,
          weights,
          fnIds,
          totalWeight: pendingTotalWeight,
          serialCount: serialFallbackCount,
        });
        if (result !== undefined && result.functions.length === count) {
          workerFunctions = result.functions;
        }
      }
      for (let idx = 0; idx < count; idx++) {
        const meta = pendingEntries[idx];
        if (meta === undefined) throw "pending prepared entry invariant";
        let lowered =
          workerFunctions === undefined ? undefined : workerFunctions[idx];
        if (lowered === undefined) {
          const first = offsets[idx * 2] ?? 0;
          const end = offsets[idx * 2 + 1] ?? 0;
          const decoded = decodePreparedLoweringEntry(bodyBytes, first, end);
          const sigs =
            decoded.signatureCount === signatures.length
              ? signatures
              : signatures.slice(0, decoded.signatureCount);
          lowered = lowerFunction(
            decoded.fn,
            sigs,
            decoded.records,
            lists,
            sets,
            maps,
            decoded.owned,
            primitives,
            bigints,
            undefined,
            [],
            undefined,
            nodeErrors,
            generalObjectViews,
            sharedCheck,
          );
        }
        finalizeLoweredEntry(lowered, meta);
      }
      pendingEntries.length = 0;
      pendingOffsets.length = 0;
      pendingWeights.length = 0;
      pendingFnIds.length = 0;
      pendingTotalWeight = 0;
      pendingBodyWriter = createByteWriter(65536);
    }

    for (const sourceId of entries) {
      if (sourceId === undefined) fail("sourceId array invariant");
      if (seen[sourceId] === 1) fail("duplicate entry");
      seen[sourceId] = 1;
      const fn = checked.bindings.functions[sourceId],
        body = bodyByFunction[sourceId];
      const initializing = initializer?.function === sourceId;
      if (
        fn === undefined ||
        body === undefined ||
        (!initializing &&
          fn.captures.length === 0 &&
          (layout === undefined
            ? recordTarget === undefined && fn.parent !== undefined
            : fn.parent !== undefined &&
              checked.bindings.functions[fn.parent]?.scope !== layout.scope))
      )
        fail("entry must be a checked capturing function");
      const sourceOwner = body.node;
      if (imported.has(sourceId) || addressStubs.has(sourceId)) {
        if (
          fn.parent !== undefined ||
          fn.receiverBinding !== undefined ||
          fn.captures.some(
            (capture) =>
              capture === undefined ||
              (direct[capture.binding] === undefined &&
                !constants.has(capture.binding)),
          )
        )
          fail(
            addressStubs.has(sourceId)
              ? "function address binding stub must be environment-free"
              : "imported functions cannot carry an environment or receiver",
          );
        const stubId = functionSlots.length;
        const signature = signatures[stubId];
        if (signature === undefined) throw "imported signature invariant";
        const binding = checked.bindings.bindings[bindingId(body.node)];
        const name =
          binding?.kind === "function"
            ? binding.name
            : "import_" + String(sourceId);
        const declaration: FunctionIR = {
          id: stubId,
          name: name + "$" + String(sourceId),
          exported: false,
          parameters: signature.parameters.map((_, index) => index),
          slots: signature.parameters,
          returnType: signature.returnType,
          entry: 0,
          blocks: [],
        };
        functionSlots.push(
          imported.has(sourceId)
            ? { ...declaration, import: true }
            : {
                ...declaration,
                blocks: [
                  {
                    id: 0,
                    instructions: [],
                    terminator: {
                      kind: "trap",
                      start: body.node.start,
                      end: body.node.end,
                    },
                  },
                ],
              },
        );
        continue;
      }
      const sourceBody = body.body;
      const explicitResult =
        body.explicitResult === true ? body.result : undefined;
      const currentFunctionId = functionSlots.length;
      const functionSignature = signatures[currentFunctionId];
      if (functionSignature === undefined) throw "function signature invariant";
      const returnType = functionSignature.returnType,
        locals: Local[] = [],
        localByBinding = new Map<number, Local>(),
        localByNode = createKeyIndex<Span, Local>(syntaxHash),
        captureSlots = new Map<number, number>();
      const ownedBindingIds = bindingsByOwner[sourceId] ?? [];
      const selected: BoundBinding[] = [];
      for (const id of ownedBindingIds) {
        if (id === undefined) throw "owned binding invariant";
        const binding = checked.bindings.bindings[id];
        if (binding === undefined) throw "owned binding invariant";
        if (direct[binding.id] === undefined) selected.push(binding);
      }
      for (const capture of fn.captures) {
        if (capture === undefined) fail("capture array invariant");
        if (
          direct[capture.binding] !== undefined ||
          constants.has(capture.binding)
        )
          continue;
        const b = checked.bindings.bindings[capture.binding];
        if (
          b === undefined ||
          (layout === undefined
            ? ownedCells[b.id] === undefined
            : b.scope !== layout.scope)
        )
          fail("entries must capture one supplied lexical environment");
        selected.push(b);
      }
      for (const b of selected) {
        if (b === undefined) fail("b array invariant");
        const sourceName = recordTarget?.sourceNames?.get(b.name);
        const local: Local = {
          id: locals.length,
          name: b.name,
          ...(sourceName === undefined ? {} : { displayName: sourceName }),
          type: bindingScalar(b.id),
          mutable: b.mutable,
          parameter: b.kind === "parameter" || b.owner !== sourceId,
          hoisted: b.kind === "var",
          span: b.node,
        };
        locals.push(local);
        localByBinding.set(b.id, local);
        localByNode.set(b.node, local);
        if (
          layout !== undefined &&
          (b.owner !== sourceId || (initializing && b.captured))
        ) {
          if (layout === undefined)
            fail("module captures require managed module initialization");
          const cell = layout.cells.findIndex(
            (c) => c !== undefined && c.binding === b.id,
          );
          if (cell < 0) fail("missing capture cell");
          captureSlots.set(local.id, cell);
        }
      }
      for (const alias of checked.bindings.aliases ?? []) {
        if (alias === undefined) throw "binding alias invariant";
        const local = localByBinding.get(alias.binding);
        if (local !== undefined) localByNode.set(alias.node, local);
      }
      // Native object keys share one hash; index declaration nodes by syntax
      // hash so long entry bodies do not probe every prior declaration.
      const declarations = createKeyIndex<Binding | Parameter, Local>(
          syntaxHash,
        ),
        parameters: Parameter[] = [];
      for (const p of body.parameters) {
        if (p === undefined) fail("p array invariant");
        parameters.push(p);
        const local = localByNode.get(p);
        if (local === undefined) throw "parameter adapter invariant";
        declarations.set(p, local);
      }
      const bindingIterationLocals = createKeyIndex<Span, Local>(syntaxHash);
      const dynamicAliases = new Map<string, number>();
      const dynamicSignatures: number[] = [];
      for (const binding of selected) {
        if (binding === undefined) fail("entry binding invariant");
        if (!binding.name.startsWith(dynamicRuntimeAliasPrefix)) continue;
        const local = localByBinding.get(binding.id);
        const typeId = checked.bindingTypes[binding.id];
        const signature =
          typeId === undefined ? undefined : checked.types[typeId];
        if (
          local === undefined ||
          local.type !== "reference" ||
          signature?.kind !== "function"
        )
          fail("dynamic-object runtime requires a typed function");
        const result: SourceScalarType | "void" =
          checked.types[signature.result]?.kind === "void"
            ? "void"
            : scalar(signature.result);
        dynamicSignatures[local.id] = callbackSignature(
          signature.parameters.map(scalar),
          result,
          typeId,
        );
        dynamicAliases.set(
          binding.name.slice(dynamicRuntimeAliasPrefix.length),
          local.id,
        );
      }
      const dynamicObjects: DynamicObjectRuntime | undefined =
        !dynamicAliases.has("create")
          ? undefined
          : {
              ...dynamicObjectRuntime((name) => {
                const local = dynamicAliases.get(name);
                if (local === undefined)
                  fail("missing dynamic-object runtime helper: " + name);
                return local;
              }, dynamicAliases.has("bindingObject")),
              update: dynamicAliases.get("update"),
              invokeFixed: dynamicAliases.get("invokeArrayMethod"),
              speculativeBinary: dynamicAliases.get("speculativeBinary"),
              speculativeString: dynamicAliases.get("speculativeString"),
              speculativeUnary: dynamicAliases.get("speculativeUnary"),
              projectTypedArray: dynamicAliases.get("projectNativeTypedArray"),
              projectSharedArrayBuffer: dynamicAliases.get(
                "projectNativeSharedArrayBuffer",
              ),
              stringConstructor: dynamicAliases.get("stringConstructor"),
              bigIntFromString: dynamicAliases.get("bigIntFromStringOrThrow"),
              jsonParse: dynamicAliases.get("jsonParse"),
              jsonStringify: dynamicAliases.get("jsonStringify"),
              regexpLiteral: dynamicAliases.get("regexpLiteral"),
              stringReplaceRegExp: dynamicAliases.get("stringReplaceRegExp"),
              stringReplaceAllRegExp: dynamicAliases.get(
                "stringReplaceAllRegExp",
              ),
              stringSearchRegExp: dynamicAliases.get("stringSearchRegExp"),
              stringSplitRegExp: dynamicAliases.get("stringSplitRegExp"),
            };
      const expressions = createKeyIndex<Expression, ExpressionInfo>(
        syntaxHash,
      );
      const nativeClosures = new Set<number>();
      function knownNativeClosure(input: Expression): boolean {
        let node = input;
        while (node.kind === "group" || node.kind === "satisfies")
          node = node.expression;
        const type = checked.expressions.get(node);
        return (
          checked.types[type ?? -1]?.kind === "function" ||
          (node.kind === "identifier" &&
            nativeClosures.has(referenceBindings.get(node) ?? -1))
        );
      }
      function nativeCallableType(id: number): boolean {
        const type = checked.types[id];
        if (type?.kind === "function") return true;
        // Callable and constructible objects (class constructors) are functions.
        if (
          type?.kind === "object" &&
          (type.call !== undefined || type.construct !== undefined)
        )
          return true;
        if (type?.kind !== "union") return false;
        let callable = false;
        for (const member of type.members) {
          if (member === undefined) throw "callable union member invariant";
          if (checked.types[member]?.kind === "undefined") continue;
          if (!nativeCallableType(member)) return false;
          callable = true;
        }
        return callable;
      }
      function stringExpression(node: Expression): boolean {
        if (node.kind === "group") return stringExpression(node.expression);
        if (node.kind === "string") return true;
        const t = checked.expressions.get(node);
        return t !== undefined && stringType(checked, t);
      }
      function exprArguments(args: readonly Expression[]): void {
        for (const argument of args) {
          if (argument === undefined) fail("argument expression invariant");
          expr(argument.kind === "spread" ? argument.value : argument);
        }
      }
      function finiteAccess(
        node: Expression,
        receiver: Expression,
        type: SourceScalarType | "void",
        write: boolean,
      ): boolean {
        const keys = checked.finitePropertyKeys?.get(node);
        if (keys === undefined) return false;
        const contracts = recordContracts;
        if (contracts === undefined || type === "void")
          fail("finite property access requires native record lowering");
        const cases: FiniteRecordAccess[] = [];
        for (const key of keys) {
          if (key === undefined) fail("finite property key invariant");
          const access: Expression = {
            kind: "member",
            object: receiver,
            property: key,
            start: node.start,
            end: node.end,
          };
          contracts.access(access, receiver, key, type, write);
          const plan = contracts.accesses.get(access);
          if (plan === undefined) fail("finite property access invariant");
          cases.push({ key, access: plan });
        }
        contracts.addFiniteAccess(node, cases);
        return true;
      }
      function expr(input: Expression): void {
        const node = input;
        const chain = checked.chainValues.get(node);
        const receiverContract = checked.chainReceivers.get(node);
        const checkedType = checked.expressions.get(node);
        const dynamicIntrinsic = checked.intrinsics.get(node);
        const speculative = flowStorage?.values.has(node) === true;
        const nonNullScalar = speculative
          ? undefined
          : nonNullStorage?.values.get(node);
        const type: SourceScalarType | "void" =
          speculative ||
          dynamicIntrinsic === "flow-property-read-boxed" ||
          (node.kind === "null" && body?.scriptEntry === true)
            ? "general"
            : nonNullScalar !== undefined
              ? nonNullScalar
              : checkedType !== undefined &&
                  (checked.types[checkedType]?.kind === "void" ||
                    checked.types[checkedType]?.kind === "never")
                ? "void"
                : layout === undefined && stringExpression(node)
                  ? "string"
                  : scalar(checkedType);
        let callee: number | undefined;
        let functionTarget: number | undefined;
        let indirect = false,
          methodReceiver = false;
        const referenceBinding = referenceBindings.get(node);
        let constant = constants.get(referenceBinding ?? -1);
        let local = localByBinding.get(referenceBinding ?? -1)?.id,
          builtin: ExpressionInfo["builtin"];
        let element: ExpressionInfo["setElement"];
        let key: ExpressionInfo["mapKey"], mapValue: ExpressionInfo["mapValue"];
        function selectMap(receiver: Expression): void {
          const type = receiverContract ?? checked.expressions.get(receiver),
            encoding =
              type === undefined ? undefined : mapEncoding(checked, type);
          key = encoding?.key;
          mapValue = encoding?.value;
          if (
            encoding === undefined ||
            !maps.some((m) => m.key === key && m.value === mapValue)
          )
            fail("maps require an explicit compatible runtime");
        }
        function selectSet(receiver: Expression): void {
          const type = receiverContract ?? checked.expressions.get(receiver);
          element = type === undefined ? undefined : setElement(checked, type);
          if (element === undefined || !sets.some((s) => s.element === element))
            fail("sets require an explicit compatible runtime");
        }
        function markSetIterable(input: Expression): void {
          const type = checked.expressions.get(input);
          if (type === undefined || checked.types[type]?.kind !== "set") return;
          const encoding = setElement(checked, type);
          if (
            encoding === undefined ||
            sets.find((s) => s !== undefined && s.element === encoding)?.runtime
              .iterator === undefined
          )
            fail("Set iteration requires a registered iterator runtime");
          const metadata = expressions.get(input);
          if (metadata === undefined) fail("Set iterable expression invariant");
          expressions.set(input, { ...metadata, setElement: encoding });
        }
        // C views (docs/native-ffi.md): the scalar lowering emits each
        // creation, member and element access itself.
        const viewUse = checked.cViewUses.get(node);
        let viewTarget: CViewUse | undefined;
        let dynamicObject: ExpressionInfo["dynamicObject"];
        let dynamicContract: string | undefined;
        let propertyKey: string | undefined;
        function planProperty(
          receiver: Expression,
          key: string | undefined,
        ): void {
          if (
            key === undefined ||
            type === "void" ||
            recordContracts === undefined
          )
            fail("literal property operation requires record lowering");
          propertyKey = key;
          const receiverType =
            receiverContract ?? checked.expressions.get(receiver);
          if (receiverType === undefined)
            fail("literal property receiver invariant");
          recordContracts.planProperty(node, receiverType, key, type);
        }
        let realmGlobal: number | undefined;
        let realmInstaller: string | undefined;
        let realmMember = false;
        let realmInstanceOf: number | undefined;
        let arrayInstance: ExpressionInfo["arrayInstance"];
        let sharedBufferInstance = false;
        let dataViewRec: number | undefined;
        let dataViewEl: ExpressionInfo["dataViewElement"];
        let dataViewBytesCallee: number | undefined;
        let generalCall: ExpressionInfo["generalCall"];
        let fixedFfiCall: number | undefined;
        if (viewUse !== undefined) {
          if (node.kind === "member") expr(node.object);
          else if (node.kind === "index") {
            expr(node.object);
            expr(node.index);
          } else if (node.kind === "call") exprArguments(node.arguments);
          else fail("C view use invariant");
        } else
          switch (node.kind) {
            case "function-expression":
            case "arrow": {
              const fnId = functionIdByNode.get(node);
              functionTarget = fnId === undefined ? undefined : targetIds[fnId];
              if (functionTarget === undefined || layout !== undefined)
                fail("arrow requires an included managed function");
              if (
                node.kind === "function-expression" &&
                node.name !== undefined
              ) {
                const selfLocal = localByNode.get(node);
                if (selfLocal !== undefined) local = selfLocal.id;
              }
              break;
            }
            case "array": {
              if (dynamicIntrinsic === "dynamic-object-array-literal") {
                if (dynamicObjects === undefined)
                  fail("realm array literal requires the program realm");
                dynamicObject = "array-literal";
                for (const element of node.elements) {
                  if (element === undefined)
                    fail("realm array element invariant");
                  if (element.kind === "spread")
                    fail(
                      "realm array literals with spread require iterable lowering",
                    );
                  if (element.kind !== "elision") expr(element);
                }
                break;
              }
              const literalElement =
                checkedType === undefined
                  ? undefined
                  : representations.arrayElement(chain ?? checkedType);
              const runtime =
                checkedType === undefined
                  ? undefined
                  : lists.find(
                      (l) => l !== undefined && l.element === literalElement,
                    )?.runtime;
              if (runtime === undefined)
                fail("arrays require an explicit compatible list runtime");
              for (const element of node.elements) {
                if (element === undefined) fail("element array invariant");
                if (element.kind === "elision") {
                  if (runtime.resize === undefined)
                    fail("array elisions require a list resizing helper");
                  continue;
                }
                const input =
                  element.kind === "spread" ? element.value : element;
                expr(input);
                if (element.kind === "spread") markSetIterable(input);
              }
              break;
            }
            case "object":
              if (
                dynamicIntrinsic === "dynamic-object-literal" ||
                dynamicIntrinsic === "dynamic-object-open-literal"
              ) {
                if (dynamicObjects === undefined || checkedType === undefined)
                  fail("dynamic-key object literal requires the program realm");
                dynamicObject = "literal";
                if (dynamicIntrinsic === "dynamic-object-literal")
                  dynamicContract = encodeDynamicContract(checked, checkedType);
                for (const property of node.properties) {
                  if (property === undefined)
                    fail("dynamic object property invariant");
                  if (
                    property.kind !== "spread" &&
                    property.keyExpression !== undefined
                  )
                    expr(property.keyExpression);
                  expr(property.value);
                }
                break;
              }
              if (recordContracts === undefined)
                fail("object construction requires record lowering");
              recordContracts.construct(node);
              for (const property of node.properties) {
                if (property === undefined) fail("object property invariant");
                expr(property.value);
              }
              break;
            case "template-expression":
              if (layout !== undefined)
                fail("templates require managed module lowering");
              for (const substitution of node.substitutions) {
                if (substitution === undefined)
                  fail("template substitution invariant");
                expr(substitution);
                const subType = scalar(checked.expressions.get(substitution));
                if (subType === "number" || subType === "optional-number")
                  callee = numberFormatter();
              }
              break;
            case "string":
              if (layout !== undefined)
                fail("string values require managed module lowering");
              constant = node.value;
              break;
            case "bigint":
              // The literal helper takes the canonical decimal text.
              if (layout !== undefined)
                fail("BigInt literals require managed module lowering");
              if (bigints === undefined)
                fail("BigInt literals require the bigint runtime");
              break;
            case "regexp":
              if (dynamicObjects?.regexpLiteral === undefined)
                fail("RegExp literals require the program realm");
              builtin = "regexp-literal";
              break;
            case "class-expression": {
              if (
                !classEntries.some(
                  (item) => item !== undefined && item.node === node,
                )
              )
                fail(
                  "class expressions are lowered where their contract resolves",
                );
              const heritage = node.definition.heritage;
              if (heritage !== undefined) expr(heritage);
              break;
            }
            case "private-in": {
              const brand = checked.privateBrandChecks?.get(node);
              if (brand === undefined || recordContracts === undefined)
                fail("private brand check requires private layouts");
              const ownerLocal = localByNode.get(brand.contract.definition)?.id;
              recordContracts.planPrivateBrandCheck(node, brand, ownerLocal);
              expr(node.object);
              break;
            }
            case "new-target":
              break;
            case "this": {
              const owner = fn?.receiver;
              const binding =
                owner === undefined
                  ? undefined
                  : checked.bindings.functions[owner]?.receiverBinding;
              local =
                binding === undefined
                  ? undefined
                  : localByBinding.get(binding)?.id;
              if (owner !== sourceId && local === undefined)
                fail("missing lexical receiver storage");
              break;
            }
            case "null":
            case "number":
            case "boolean":
            case "identifier":
              if (
                node.kind === "identifier" &&
                dynamicIntrinsic === "realm-global"
              ) {
                realmGlobal = dynamicAliases.get("realmGlobal");
                realmInstaller =
                  realmLibraryConstructor(node.name)?.installer ??
                  openRealmGlobal(node.name)?.installer;
                if (realmInstaller === undefined)
                  fail("missing realm installer");
                if (realmGlobal === undefined)
                  fail("realm global requires the program realm");
                break;
              }
              if (
                node.kind === "identifier" &&
                checked.intrinsics.get(node) === "numeric-constant"
              )
                constant = numericConstant("", node.name);
              if (
                checkedType !== undefined &&
                checked.types[checkedType]?.kind === "function" &&
                local === undefined &&
                checked.bindingValues?.has(node) !== true
              )
                fail(
                  "named function values require managed hoisted initialization: " +
                    (node.kind === "identifier" ? node.name : node.kind) +
                    " (source " +
                    String(node.start) +
                    ":" +
                    String(node.end) +
                    ")",
                );
              break;
            case "index":
              if (flowStorage?.values.has(node.object) === true) {
                builtin = "speculative-property-read";
                expr(node.object);
                expr(node.index);
                break;
              }
              if (
                dynamicIntrinsic === "flow-property-read" ||
                dynamicIntrinsic === "flow-property-read-boxed"
              ) {
                builtin = dynamicIntrinsic;
                planProperty(
                  node.object,
                  checkedPropertyName(
                    node.index,
                    checked.types[checked.expressions.get(node.index) ?? -1],
                  ),
                );
                expr(node.object);
                expr(node.index);
                break;
              }
              if (finiteAccess(node, node.object, type, false)) {
                expr(node.object);
                expr(node.index);
                break;
              }
              if (dynamicIntrinsic === "dynamic-object-read") {
                if (dynamicObjects === undefined || checkedType === undefined)
                  fail("dynamic-key object read requires the program realm");
                dynamicObject = "read";
                dynamicContract = encodeDynamicContract(
                  checked,
                  chain ?? checkedType,
                );
                expr(node.object);
                expr(node.index);
                break;
              }
              if (checked.intrinsics.get(node) === "list-length")
                builtin = "list-length";
              else if (checked.intrinsics.get(node) === "string-length")
                builtin = "string-length";
              else if (checked.intrinsics.get(node) === "array-length")
                builtin = "array-length";
              else if (checked.intrinsics.get(node) === "function-length")
                builtin = "function-length";
              if (checked.intrinsics.get(node) === "record-read") {
                const property = checkedPropertyName(
                  node.index,
                  checked.types[checked.expressions.get(node.index) ?? -1],
                );
                if (
                  recordContracts === undefined ||
                  property === undefined ||
                  type === "void"
                )
                  fail("unsupported literal property read");
                recordContracts.access(
                  node,
                  node.object,
                  property,
                  type,
                  false,
                );
              }
              if (checked.intrinsics.get(node) === "list-read")
                builtin = "list-read";
              else if (checked.intrinsics.get(node) === "string-read")
                builtin = "string-read";
              expr(node.object);
              expr(node.index);
              break;
            case "member":
              if (node.private === true) {
                const priv = checked.privateAccesses?.get(node);
                if (
                  priv === undefined ||
                  recordContracts === undefined ||
                  type === "void"
                )
                  fail("unsupported private member read");
                const ownerLocal = localByNode.get(
                  priv.contract.definition,
                )?.id;
                recordContracts.planPrivateAccess(
                  node,
                  priv,
                  ownerLocal,
                  chain === undefined ? type : scalar(chain),
                );
                expr(node.object);
                break;
              }
              if (checked.intrinsics.get(node) === "super-member") {
                builtin = "super-member";
                const baseProtoType = checked.expressions.get(node.object);
                const receiverType = checked.chainReceivers.get(node);
                if (
                  recordContracts === undefined ||
                  baseProtoType === undefined ||
                  receiverType === undefined ||
                  type === "void"
                )
                  fail("unsupported super property access");
                recordContracts.superAccess(
                  node,
                  receiverType,
                  baseProtoType,
                  node.property,
                  chain === undefined ? type : scalar(chain),
                );
                break;
              }
              if (flowStorage?.values.has(node.object) === true) {
                builtin = "speculative-property-read";
                expr(node.object);

                break;
              }
              if (
                dynamicIntrinsic === "flow-property-read" ||
                dynamicIntrinsic === "flow-property-read-boxed"
              ) {
                builtin = dynamicIntrinsic;
                planProperty(node.object, node.property);
                expr(node.object);
                break;
              }
              if (dynamicIntrinsic === "realm-library-read") {
                realmMember = true;
                expr(node.object);
                break;
              }
              if (dynamicIntrinsic === "dynamic-object-read") {
                if (dynamicObjects === undefined || checkedType === undefined)
                  fail("dynamic-key object read requires the program realm");
                dynamicObject = "read";
                dynamicContract = encodeDynamicContract(
                  checked,
                  chain ?? checkedType,
                );
                expr(node.object);
                break;
              }
              if (
                checkedType !== undefined &&
                checked.types[checkedType]?.kind === "undefined"
              ) {
                expr(node.object);
                break;
              }
              if (checked.intrinsics.get(node) === "map-size") {
                selectMap(node.object);
                builtin = "map-size";
                expr(node.object);
                break;
              }
              if (checked.intrinsics.get(node) === "set-size") {
                selectSet(node.object);
                builtin = "set-size";
                expr(node.object);
                break;
              }
              if (checked.intrinsics.get(node) === "list-length") {
                builtin = "list-length";
                expr(node.object);
                break;
              }
              if (checked.intrinsics.get(node) === "numeric-constant") {
                let receiver = node.object;
                while (
                  receiver.kind === "group" ||
                  receiver.kind === "satisfies"
                )
                  receiver = receiver.expression;
                if (receiver.kind !== "identifier")
                  fail("numeric global receiver invariant");
                constant = numericConstant(receiver.name, node.property);
                break;
              }
              if (checked.intrinsics.get(node) === "string-length") {
                builtin = "string-length";
                expr(node.object);
                break;
              }
              if (checked.intrinsics.get(node) === "function-length") {
                builtin = "function-length";
                expr(node.object);
                break;
              }
              const metadata = checked.intrinsics.get(node);
              if (metadata === "error-property") {
                builtin = metadata;
                if (recordContracts !== undefined) {
                  const propertyType =
                    node.property === "stack" ? "optional-string" : "string";
                  recordContracts.errorProperty(
                    node,
                    node.property,
                    propertyType,
                  );
                }
                expr(node.object);
                break;
              }
              if (metadata === "array-bytes-per-element") {
                const receiverType =
                  receiverContract ?? checked.expressions.get(node.object);
                const receiverKind =
                  receiverType === undefined
                    ? undefined
                    : nativeTypedArray(checked.types[receiverType]?.kind);
                if (receiverKind === undefined)
                  fail("BYTES_PER_ELEMENT requires a typed-array receiver");
                builtin = "array-bytes-per-element";
                constant = numericConstant(receiverKind, "BYTES_PER_ELEMENT");
                expr(node.object);
                break;
              }
              if (
                metadata === "data-view-buffer" ||
                metadata === "data-view-byte-offset" ||
                metadata === "data-view-byte-length"
              ) {
                builtin = metadata;
                callee = builtinHelper("data-view:dataViewBytes");
                expr(node.object);
                break;
              }
              if (
                metadata === "array-buffer" ||
                metadata === "array-byte-offset" ||
                metadata === "array-byte-length" ||
                metadata === "array-buffer-byte-length"
              ) {
                builtin = metadata;
                expr(node.object);
                break;
              }
              if (metadata !== "array-length") {
                if (recordContracts === undefined || type === "void")
                  fail("unsupported member access");
                recordContracts.access(
                  node,
                  node.object,
                  node.property,
                  chain === undefined ? type : scalar(chain),
                  false,
                );
              }
              expr(node.object);
              break;
            case "satisfies":
              if (dynamicIntrinsic === "dynamic-object-enroll") {
                if (dynamicObjects === undefined || checkedType === undefined)
                  fail(
                    "dynamic-key object enrollment requires the program realm",
                  );
                dynamicObject = "enroll";
                dynamicContract = encodeDynamicContract(checked, checkedType);
              }
              expr(node.expression);
              break;
            case "group":
              expr(node.expression);
              break;
            case "unary":
              if (dynamicIntrinsic === "property-delete") {
                let target = node.operand;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                const fieldType = checked.expressions.get(target);
                if (
                  target.kind !== "member" ||
                  recordContracts === undefined ||
                  fieldType === undefined
                )
                  fail("property delete invariant");
                const representation = scalar(fieldType);
                recordContracts.access(
                  target,
                  target.object,
                  target.property,
                  representation,
                  true,
                );
                builtin = "property-delete";
                expr(target.object);
                break;
              }
              if (dynamicIntrinsic === "dynamic-object-delete") {
                if (dynamicObjects === undefined)
                  fail("dynamic-key object delete requires the program realm");
                let target = node.operand;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member" && target.kind !== "index")
                  fail("dynamic delete target invariant");
                dynamicObject = "delete";
                expr(target.object);
                if (target.kind === "index") expr(target.index);
                break;
              }
              expr(node.operand);
              break;
            case "binary": {
              if (node.operator === "instanceof") {
                const constructor = checked.expressions.get(node.right);
                const tested =
                  constructor === undefined
                    ? undefined
                    : classStorage(classEntries, constructor);
                if (tested !== undefined) {
                  if (recordContracts === undefined)
                    fail("class instance tests require record contracts");
                  recordContracts.testClassInstance(node, tested);
                  expr(node.left);
                  expr(node.right);
                  break;
                }
              }
              if (
                node.operator === "**" &&
                checked.intrinsics.get(node) === "math-pow"
              ) {
                builtin = "helper-call";
                callee = builtinHelper("math:mathPow");
                expr(node.left);
                expr(node.right);
                break;
              }
              if (dynamicIntrinsic === "list-has") {
                const element = representations.arrayElement(
                  checked.expressions.get(node.right) ?? -1,
                );
                if (
                  lists.find((list) => list?.element === element)?.runtime
                    .has === undefined
                )
                  fail("array membership requires the list presence helper");
                builtin = "list-has";
                expr(node.left);
                expr(node.right);
                break;
              }
              if (dynamicIntrinsic === "literal-property-has") {
                builtin = dynamicIntrinsic;
                planProperty(
                  node.right,
                  checkedPropertyName(
                    node.left,
                    checked.types[checked.expressions.get(node.left) ?? -1],
                  ),
                );
                expr(node.left);
                expr(node.right);
                break;
              }
              if (dynamicIntrinsic === "dynamic-object-has") {
                if (dynamicObjects === undefined)
                  fail(
                    "dynamic-key object membership requires the program realm",
                  );
                dynamicObject = "has";
                expr(node.left);
                expr(node.right);
                break;
              }
              const intrinsic = dynamicIntrinsic;
              if (intrinsic === "realm-instanceof") {
                realmInstanceOf = dynamicAliases.get("realmInstanceOf");
                if (realmInstanceOf === undefined)
                  fail("instanceof requires the program realm");
                expr(node.left);
                expr(node.right);
                break;
              }
              if (intrinsic === "array-instanceof") {
                let target = node.right;
                while (target.kind === "group") target = target.expression;
                if (target.kind !== "identifier")
                  fail("typed-array constructor invariant");
                const kind = nativeTypedArray(target.name);
                if (kind === undefined) fail("typed-array kind invariant");
                arrayInstance = kind;
                realmGlobal = dynamicAliases.get("realmGlobal");
                realmInstanceOf = dynamicAliases.get("realmInstanceOf");
                expr(node.left);
                break;
              }
              if (intrinsic === "shared-buffer-instanceof") {
                sharedBufferInstance = true;
                realmGlobal = dynamicAliases.get("realmGlobal");
                realmInstanceOf = dynamicAliases.get("realmInstanceOf");
                expr(node.left);
                break;
              }
              if (intrinsic === "data-view-instanceof") {
                builtin = "data-view-instanceof";
                dataViewRec = dataViewRecord();
                expr(node.left);
                break;
              }
              if (
                intrinsic === "type-error-is" ||
                intrinsic === "range-error-is" ||
                intrinsic === "error-is"
              ) {
                builtin = intrinsic;
                realmGlobal = dynamicAliases.get("realmGlobal");
                realmInstanceOf = dynamicAliases.get("realmInstanceOf");
                expr(node.left);
                break;
              }
              if (node.operator === ",") {
                expr(node.left);
                expr(node.right);
                break;
              }
              if (
                [node.left, node.right].some((operand): boolean => {
                  if (operand === undefined) return false;
                  const checkedType = checked.expressions.get(operand);
                  return (
                    checkedType !== undefined &&
                    (representations.entryType(checkedType) === "primitive" ||
                      representations.entryType(checkedType) === "general")
                  );
                })
              ) {
                if (!["===", "!==", "&&", "||", "??"].includes(node.operator))
                  fail(
                    "mixed primitive operation requires payload-aware lowering",
                  );
                expr(node.left);
                expr(node.right);
                break;
              }
              const ls = stringExpression(node.left),
                rs = stringExpression(node.right);
              if (node.operator === "+" && (ls || rs)) {
                const operands = [node.left, node.right].map((n) =>
                  scalar(checked.expressions.get(n)),
                );
                if (
                  !operands.every(
                    (t, i) =>
                      t === "string" ||
                      t === "number" ||
                      t === "boolean" ||
                      (t === "reference" &&
                        bigIntType(
                          checked,
                          checked.expressions.get(
                            i === 0 ? node.left : node.right,
                          ) ?? -1,
                        ) === "reference"),
                  )
                )
                  fail(
                    "string concatenation requires supported primitive operands",
                  );
                if (operands.includes("number")) {
                  callee = numberFormatter();
                }
                expr(node.left);
                expr(node.right);
                break;
              }
              if (
                (ls || rs) &&
                !(
                  ["===", "!==", "==", "!=", "??", "&&", "||"].includes(
                    node.operator,
                  ) &&
                  [node.left, node.right].every((n): boolean => {
                    const t = checked.expressions.get(n);
                    return (
                      t !== undefined &&
                      (checked.types[t]?.kind === "undefined" ||
                        ["string", "optional-string"].includes(
                          representations.entryType(t) ?? "",
                        ))
                    );
                  })
                ) &&
                (!(ls && rs) ||
                  ![
                    "===",
                    "!==",
                    "==",
                    "!=",
                    "&&",
                    "||",
                    "+",
                    "<",
                    ">",
                    "<=",
                    ">=",
                  ].includes(node.operator))
              )
                fail(
                  "string lowering requires string comparison or logical operands",
                );
              expr(node.left);
              expr(node.right);
              if (
                recordContracts !== undefined &&
                (node.operator === "===" || node.operator === "!==")
              ) {
                let left = node.left,
                  right = node.right;
                while (left.kind === "group" || left.kind === "satisfies")
                  left = left.expression;
                while (right.kind === "group" || right.kind === "satisfies")
                  right = right.expression;
                const isLit = (e: Expression): boolean => {
                  if (
                    e.kind === "string" ||
                    e.kind === "boolean" ||
                    (e.kind === "number" && !Number.isNaN(e.value))
                  )
                    return true;
                  if (e.kind === "unary" && e.operator === "-") {
                    const operand = e.operand;
                    return (
                      operand.kind === "number" && !Number.isNaN(operand.value)
                    );
                  }
                  return false;
                };
                if (left.kind === "member" && !left.optional && isLit(right))
                  recordContracts.planDiscriminant(
                    left,
                    left.object,
                    left.property,
                  );
                else if (
                  right.kind === "member" &&
                  !right.optional &&
                  isLit(left)
                )
                  recordContracts.planDiscriminant(
                    right,
                    right.object,
                    right.property,
                  );
              }
              break;
            }
            case "conditional":
              expr(node.test);
              expr(node.consequent);
              expr(node.alternate);
              break;
            case "assignment":
            case "compound":
            case "update": {
              if (
                node.kind === "assignment" &&
                checked.bindingInitializations?.has(node)
              ) {
                bindingPlan(node);
                break;
              }
              let target = node.target;
              while (target.kind === "group" || target.kind === "satisfies")
                target = target.expression;
              if (
                target.kind === "index" &&
                node.kind === "assignment" &&
                finiteAccess(node, target.object, type, true)
              ) {
                expr(target.object);
                expr(target.index);
                expr(node.value);
                break;
              }
              if (
                dynamicIntrinsic === "dynamic-object-update" ||
                dynamicIntrinsic === "dynamic-object-compound"
              ) {
                if (
                  dynamicObjects === undefined ||
                  checkedType === undefined ||
                  (target.kind !== "member" && target.kind !== "index")
                )
                  fail("realm property update requires the program realm");
                dynamicObject =
                  dynamicIntrinsic === "dynamic-object-update"
                    ? "update"
                    : "compound";
                dynamicContract = encodeDynamicContract(checked, checkedType);
                expr(target.object);
                if (target.kind === "index") expr(target.index);
                if (node.kind !== "update") expr(node.value);
                break;
              }
              if (
                dynamicIntrinsic === "dynamic-object-write" &&
                node.kind === "assignment"
              ) {
                if (
                  dynamicObjects === undefined ||
                  (target.kind !== "member" && target.kind !== "index")
                )
                  fail("dynamic-key object write requires the program realm");
                dynamicObject = "write";
                expr(target.object);
                if (target.kind === "index") expr(target.index);
                expr(node.value);
                break;
              }
              if (
                (target.kind === "member" || target.kind === "index") &&
                checked.cViewUses.has(target)
              ) {
                viewTarget = checked.cViewUses.get(target);
                expr(target.object);
                if (target.kind === "index") expr(target.index);
                if (node.kind !== "update") expr(node.value);
                break;
              }
              if (
                (target.kind === "member" || target.kind === "index") &&
                checked.intrinsics.get(node) === "list-resize"
              ) {
                const element = representations.arrayElement(
                  checked.expressions.get(target.object) ?? -1,
                );
                if (
                  lists.find((l) => l !== undefined && l.element === element)
                    ?.runtime.resize === undefined
                )
                  fail("array length assignment requires a resizing helper");
                builtin = "list-resize";
                expr(target.object);
                if (target.kind === "index") expr(target.index);
                if (node.kind !== "update") expr(node.value);
                break;
              }
              if (target.kind === "member" && target.private === true) {
                const priv = checked.privateAccesses?.get(target);
                const targetType = checked.expressions.get(target);
                if (
                  priv === undefined ||
                  recordContracts === undefined ||
                  targetType === undefined
                )
                  fail("unsupported private member assignment");
                const ownerLocal = localByNode.get(
                  priv.contract.definition,
                )?.id;
                recordContracts.planPrivateAccess(
                  target,
                  priv,
                  ownerLocal,
                  scalar(targetType),
                );
                expr(target.object);
                if (node.kind !== "update") expr(node.value);
                break;
              }
              if (
                target.kind === "member" ||
                (target.kind === "index" &&
                  checked.intrinsics.get(node) === "record-write")
              ) {
                const property =
                  target.kind === "member"
                    ? target.property
                    : checkedPropertyName(
                        target.index,
                        checked.types[
                          checked.expressions.get(target.index) ?? -1
                        ],
                      );
                if (property === undefined)
                  fail("missing literal property name");
                if (recordContracts === undefined || type === "void")
                  fail("unsupported property assignment");
                recordContracts.access(
                  target,
                  target.object,
                  property,
                  type,
                  true,
                );
                expr(target.object);
                if (target.kind === "index") expr(target.index);
                if (node.kind !== "update") expr(node.value);
                break;
              }
              if (node.kind === "assignment" && target.kind === "index") {
                if (checked.intrinsics.get(node) === "list-write")
                  builtin = "list-write";
                expr(target.object);
                expr(target.index);
                expr(node.value);
                break;
              }
              if (target.kind !== "identifier")
                fail(
                  "only local and captured scalar assignments are supported",
                );
              local = localByBinding.get(
                referenceBindings.get(target) ?? -1,
              )?.id;
              if (local === undefined) fail("unknown assignment target");
              if (node.kind !== "update") expr(node.value);
              break;
            }
            case "new": {
              const intrinsic = checked.intrinsics.get(node);
              if (intrinsic === "general-construct") {
                const source = recordTarget?.realmConstruct;
                if (source === undefined)
                  fail("general construction requires the program realm");
                generalCall = {
                  target: generalRuntimeHelper(
                    source,
                    ["general", "reference"],
                    "invalid realm construct helper signature",
                  ),
                };
                expr(node.callee);
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "type-error-new" ||
                intrinsic === "range-error-new" ||
                intrinsic === "error-new"
              ) {
                builtin = intrinsic;
                exprArguments(node.arguments);
                break;
              }
              if (checked.intrinsics.get(node) === "map-new") {
                selectMap(node);
                builtin = "map-new";
                break;
              }
              if (checked.intrinsics.get(node) === "set-new") {
                selectSet(node);
                builtin = "set-new";
                for (const argument of node.arguments) {
                  if (argument === undefined) fail("Set argument invariant");
                  expr(argument);
                  markSetIterable(argument);
                }
                break;
              }
              const calleeType = checked.expressions.get(node.callee);
              const classTarget =
                calleeType === undefined
                  ? undefined
                  : classConstructionTarget(classEntries, calleeType);
              if (classTarget !== undefined) {
                if (recordContracts === undefined)
                  fail("class construction requires record contracts");
                expr(node.callee);
                exprArguments(node.arguments);
                recordContracts.constructClass(node, classTarget);
                break;
              }
              const construction = checked.intrinsics.get(node);
              if (
                construction === "list-new-length" ||
                construction === "list-new-elements"
              ) {
                builtin = construction;
                exprArguments(node.arguments);
                break;
              }
              if (construction === "shared-array-buffer-new") {
                builtin = construction;
                callee = sharedBlockAllocator();
                exprArguments(node.arguments);
                break;
              }
              if (construction === "data-view-new") {
                if (layout !== undefined)
                  fail("DataView cannot enter borrowed closure environments");
                builtin = "data-view-new";
                callee = builtinHelper("data-view:dataViewCreate");
                exprArguments(node.arguments);
                break;
              }
              if (
                construction !== "array-new" &&
                construction !== "array-view-new" &&
                construction !== "array-buffer-new"
              )
                fail("unsupported constructor");
              if (layout !== undefined)
                fail("owned arrays cannot enter borrowed closure environments");
              builtin = construction;
              exprArguments(node.arguments);
              break;
            }
            case "call": {
              if (node.scriptArgument !== undefined) {
                exprArguments(node.arguments);
                break;
              }
              const intrinsic = checked.intrinsics.get(node);
              if (intrinsic === "super-call") {
                builtin = "super-call";
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "general-call") {
                if (knownNativeClosure(node.callee)) {
                  fallback = {
                    capability: "native-callable-view",
                    location: { start: node.start, end: node.end },
                    owner: { start: sourceOwner.start, end: sourceOwner.end },
                  };
                  fail(nativeClosureCallMessage);
                }
                generalCall = { target: realmCallTarget() };
                expr(node.callee);
                exprArguments(node.arguments);
                const numeric = node.arguments.every(
                  (argument) =>
                    argument !== undefined &&
                    expressions.get(argument)?.type === "number",
                );
                const source = (
                  numeric
                    ? recordTarget?.fixedFfiCalls
                    : recordTarget?.mixedFfiCalls
                )?.get(node.arguments.length);
                if (
                  source !== undefined &&
                  recordTarget?.realmTypeof?.applies(node) === true &&
                  node.arguments.every(
                    (argument) =>
                      argument !== undefined && argument.kind !== "spread",
                  )
                ) {
                  const target = targetIds[source];
                  const signature =
                    target === undefined ? undefined : signatures[target];
                  if (
                    target === undefined ||
                    signature?.returnType !== "optional-number" ||
                    signature.parameters.length !== node.arguments.length + 1 ||
                    signature.parameters[0] !== "general" ||
                    signature.parameters
                      .slice(1)
                      .some((type) => type !== (numeric ? "number" : "general"))
                  )
                    fail("invalid fixed-arity Node FFI entry");
                  fixedFfiCall = target;
                }
                break;
              }
              if (
                intrinsic === "dynamic-object-array-method" ||
                intrinsic === "dynamic-object-static-call"
              ) {
                const target = node.callee;
                if (
                  dynamicObjects === undefined ||
                  checkedType === undefined ||
                  target.kind !== "member"
                )
                  fail("realm method call requires the program realm");
                dynamicObject =
                  intrinsic === "dynamic-object-array-method"
                    ? "array-method"
                    : "static-call";
                dynamicContract = encodeDynamicContract(checked, checkedType);
                if (intrinsic === "dynamic-object-array-method")
                  expr(target.object);
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "realm-library-call") {
                let member = node.callee;
                while (member.kind === "group") member = member.expression;
                if (member.kind !== "member")
                  fail("realm library method invariant");
                realmMember = true;
                expr(member.object);
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "dynamic-object-own-enumeration") {
                if (dynamicObjects === undefined)
                  fail("Object enumeration requires the program realm");
                dynamicObject = "own-enumeration";
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "string-convert" ||
                intrinsic === "dynamic-object-string"
              ) {
                builtin = "string-convert";
                const argument = node.arguments[0];
                if (argument !== undefined) {
                  expr(argument);
                  const argScalar = scalar(checked.expressions.get(argument));
                  if (
                    intrinsic === "dynamic-object-string" ||
                    argScalar === "number" ||
                    argScalar === "optional-number" ||
                    argScalar === "primitive" ||
                    argScalar === "general"
                  )
                    callee = numberFormatter();
                }
                break;
              }
              if (
                intrinsic === "list-to-string" ||
                intrinsic === "array-to-string"
              ) {
                builtin = intrinsic;
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                const source =
                  target.kind === "member" ? target.object : node.arguments[0];
                if (source === undefined)
                  fail("invalid list-to-string receiver");
                if (
                  intrinsic === "array-to-string" ||
                  representations.arrayElement(
                    checked.expressions.get(source) ?? -1,
                  ) === "number"
                )
                  callee = numberFormatter();
                if (target.kind === "member") expr(target.object);
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "parse-int") {
                builtin = "parse-int";
                callee = builtinHelper("number-text:parseIntegerText");
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "parse-float") {
                builtin = "parse-float";
                callee = builtinHelper("number-text:parseFloatText");
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "object-is") {
                builtin = "object-is";
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "list-new-length" ||
                intrinsic === "list-new-elements"
              ) {
                builtin = intrinsic;
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "bigint-from-string") {
                if (bigints === undefined)
                  fail("BigInt conversion requires the bigint runtime");
                if (dynamicObjects?.bigIntFromString === undefined)
                  fail("BigInt(string) requires the program realm");
                builtin = "bigint-from-string";
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "json-parse") {
                if (dynamicObjects?.jsonParse === undefined)
                  fail("JSON.parse requires the program realm");
                builtin = "json-parse";
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "json-stringify") {
                if (dynamicObjects?.jsonStringify === undefined)
                  fail("JSON.stringify requires the program realm");
                builtin = "json-stringify";
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "date-now") {
                builtin = "date-now";
                break;
              }
              if (intrinsic === "date-utc") {
                builtin = "date-utc";
                callee = builtinHelper("date-utc:dateUtc");
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "string-replace-regexp" ||
                intrinsic === "string-replace-all-regexp" ||
                intrinsic === "string-search-regexp" ||
                intrinsic === "string-split-regexp"
              ) {
                const helper =
                  intrinsic === "string-replace-regexp"
                    ? dynamicObjects?.stringReplaceRegExp
                    : intrinsic === "string-replace-all-regexp"
                      ? dynamicObjects?.stringReplaceAllRegExp
                      : intrinsic === "string-search-regexp"
                        ? dynamicObjects?.stringSearchRegExp
                        : dynamicObjects?.stringSplitRegExp;
                if (helper === undefined)
                  fail(intrinsic + " requires the program realm");
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid string receiver");
                builtin = intrinsic;
                expr(target.object);
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "number-from-bigint" ||
                intrinsic === "bigint-identity" ||
                intrinsic === "bigint-from-number" ||
                intrinsic === "bigint-from-boolean"
              ) {
                if (bigints === undefined)
                  fail("BigInt conversion requires the bigint runtime");
                builtin = intrinsic;
                exprArguments(node.arguments);
                break;
              }
              if (intrinsic === "number-from-string") {
                const source = recordTarget?.numberFromString;
                const target =
                  source === undefined ? undefined : targetIds[source];
                const signature =
                  target === undefined ? undefined : signatures[target];
                const parameter =
                  source === undefined ? undefined : parameterType(source, 0);
                const helper =
                  source === undefined
                    ? undefined
                    : checked.bindings.functions[source];
                if (
                  target === undefined ||
                  signature?.returnType !== "number" ||
                  signature.parameters.length !== 1 ||
                  signature.parameters[0] !== "string" ||
                  parameter === undefined ||
                  checked.types[parameter]?.kind !== "string" ||
                  helper === undefined ||
                  helper.parent !== undefined ||
                  helper.captures.length !== 0
                )
                  fail(
                    "Number string conversion requires an included (string) => number runtime helper",
                  );
                callee = target;
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "map-get" ||
                intrinsic === "map-has" ||
                intrinsic === "map-set" ||
                intrinsic === "map-delete" ||
                intrinsic === "map-clear"
              ) {
                builtin = intrinsic;
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid map receiver");
                selectMap(target.object);
                expr(target.object);
                exprArguments(node.arguments);
                break;
              }

              if (
                intrinsic === "set-has" ||
                intrinsic === "set-add" ||
                intrinsic === "set-delete" ||
                intrinsic === "set-clear"
              ) {
                builtin = intrinsic;
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid set receiver");
                selectSet(target.object);
                expr(target.object);
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "indexed-for-each" ||
                intrinsic === "list-filter" ||
                intrinsic === "list-map" ||
                intrinsic === "indexed-some" ||
                intrinsic === "indexed-every" ||
                intrinsic === "indexed-find" ||
                intrinsic === "indexed-find-index" ||
                intrinsic === "indexed-find-last" ||
                intrinsic === "indexed-find-last-index" ||
                intrinsic === "indexed-reduce" ||
                intrinsic === "indexed-reduce-right"
              ) {
                builtin = intrinsic;
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member")
                  fail("invalid map array receiver");
                const receiverType =
                  checked.types[
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1
                  ]?.kind;
                const typed = isNativeTypedArray(receiverType);
                const inputElement = representations.arrayElement(
                  receiverContract ??
                    checked.expressions.get(target.object) ??
                    -1,
                );
                const outputElement = representations.arrayElement(
                  chain ?? checkedType ?? -1,
                );
                const inputRuntime = lists.find(
                  (l) => l !== undefined && l.element === inputElement,
                )?.runtime;
                const outputRuntime = lists.find(
                  (l) => l !== undefined && l.element === outputElement,
                )?.runtime;
                if (
                  (!typed && inputRuntime === undefined) ||
                  (!typed &&
                    intrinsic !== "indexed-find" &&
                    intrinsic !== "indexed-find-index" &&
                    intrinsic !== "indexed-find-last" &&
                    intrinsic !== "indexed-find-last-index" &&
                    inputRuntime?.has === undefined) ||
                  ((intrinsic === "list-map" || intrinsic === "list-filter") &&
                    outputRuntime === undefined) ||
                  (intrinsic === "list-map" &&
                    outputRuntime?.resize === undefined)
                )
                  fail(
                    "array map requires input presence and output resizing helpers",
                  );
                const callback = node.arguments[0];
                if (callback === undefined) fail("map callback invariant");
                const callbackType = checked.expressions.get(callback);
                const signature = checked.types[callbackType ?? -1];
                if (signature?.kind !== "function")
                  fail("map callback signature invariant");
                const parameters = signature.parameters.map(scalar);
                const result: ScalarType | "void" =
                  checked.types[signature.result]?.kind === "never" ||
                  checked.types[signature.result]?.kind === "void"
                    ? "void"
                    : scalar(signature.result);
                callee = callbackSignature(parameters, result, callbackType);
                expr(target.object);
                expr(callback);
                if (
                  intrinsic === "indexed-reduce" ||
                  intrinsic === "indexed-reduce-right"
                ) {
                  const initialArg = node.arguments[1];
                  if (initialArg !== undefined) expr(initialArg);
                }
                break;
              }
              if (
                intrinsic === "list-shift" ||
                intrinsic === "list-unshift" ||
                intrinsic === "list-fill" ||
                intrinsic === "list-reverse" ||
                intrinsic === "list-at" ||
                intrinsic === "list-sort" ||
                intrinsic === "list-sort-default" ||
                intrinsic === "list-push" ||
                intrinsic === "list-pop" ||
                intrinsic === "list-index-of" ||
                intrinsic === "list-includes" ||
                intrinsic === "list-join" ||
                intrinsic === "list-splice" ||
                intrinsic === "list-slice" ||
                intrinsic === "list-concat"
              ) {
                builtin = intrinsic;
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid list receiver");
                if (
                  intrinsic === "list-join" &&
                  representations.arrayElement(
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1,
                  ) === "number"
                )
                  callee = numberFormatter();
                if (intrinsic === "list-sort-default") {
                  const element = representations.arrayElement(
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1,
                  );
                  if (element === "number")
                    callee = builtinHelper("list-sort:sortNumberListDefault");
                  else if (element === "string")
                    callee = builtinHelper("list-sort:sortStringListDefault");
                  else if (
                    typeof element === "number" &&
                    (scalar(element) === "boolean" ||
                      scalar(element) === "optional-boolean")
                  )
                    callee = builtinHelper("list-sort:sortBooleanListDefault");
                  else
                    fail(
                      "default sort requires a number, string, or boolean list",
                    );
                }
                if (intrinsic === "list-sort") {
                  const element = representations.arrayElement(
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1,
                  );
                  if (
                    lists.find((l) => l !== undefined && l.element === element)
                      ?.runtime.sort === undefined
                  )
                    fail(
                      "sort requires a registered comparator-sorting helper",
                    );
                }
                if (intrinsic === "list-index-of") {
                  const element = representations.arrayElement(
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1,
                  );
                  if (
                    lists.find((l) => l !== undefined && l.element === element)
                      ?.runtime.has === undefined
                  )
                    fail("indexOf requires a list presence helper");
                }
                if (intrinsic === "list-slice" || intrinsic === "list-concat") {
                  const element = representations.arrayElement(
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1,
                  );
                  const runtime = lists.find(
                    (l) => l !== undefined && l.element === element,
                  )?.runtime;
                  if (
                    runtime === undefined ||
                    runtime.has === undefined ||
                    runtime.resize === undefined
                  )
                    fail(
                      intrinsic === "list-concat"
                        ? "concat requires list presence and resizing helpers"
                        : "slice requires list presence and resizing helpers",
                    );
                }
                if (intrinsic === "list-pop") {
                  const element = representations.arrayElement(
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1,
                  );
                  if (
                    lists.find((l) => l !== undefined && l.element === element)
                      ?.runtime.resize === undefined
                  )
                    fail("pop requires a list resizing helper");
                }
                if (
                  intrinsic === "list-splice" ||
                  intrinsic === "list-reverse" ||
                  intrinsic === "list-shift" ||
                  intrinsic === "list-unshift"
                ) {
                  const element = representations.arrayElement(
                    receiverContract ??
                      checked.expressions.get(target.object) ??
                      -1,
                  );
                  const runtime = lists.find(
                    (l) => l !== undefined && l.element === element,
                  )?.runtime;
                  if (
                    runtime === undefined ||
                    runtime.has === undefined ||
                    runtime.delete === undefined ||
                    (intrinsic !== "list-reverse" &&
                      runtime.resize === undefined)
                  )
                    fail(
                      "array mutation requires list presence, deletion and resizing helpers",
                    );
                }
                expr(target.object);
                exprArguments(node.arguments);
                break;
              }
              if (
                intrinsic === "math-ceil" ||
                intrinsic === "number-is-integer"
              )
                builtin = intrinsic === "math-ceil" ? "ceil" : "is-integer";
              else if (intrinsic === "number-is-safe-integer")
                builtin = "is-safe-integer";
              else if (intrinsic === "number-is-finite") builtin = "is-finite";
              else if (intrinsic === "number-is-nan") builtin = "is-nan";
              else if (intrinsic === "math-floor") builtin = "floor";
              else if (intrinsic === "math-sqrt") builtin = "sqrt";
              else if (intrinsic === "math-fround") builtin = "fround";
              else if (intrinsic === "math-f16round") builtin = "f16round";
              else if (intrinsic === "math-round") builtin = "round";
              else if (intrinsic === "math-clz32") builtin = "clz32";
              else if (intrinsic === "math-trunc") builtin = "trunc";
              else if (intrinsic === "math-abs") builtin = "abs";
              else if (intrinsic === "math-sign") builtin = "sign";
              else if (
                intrinsic === "math-min" ||
                intrinsic === "math-max" ||
                intrinsic === "math-imul"
              )
                builtin = intrinsic;
              else if (intrinsic === "math-hypot") {
                builtin = "math-hypot";
                if (node.arguments.length === 2)
                  callee = builtinHelper("math:mathHypot2");
                else if (node.arguments.length === 3)
                  callee = builtinHelper("math:mathHypot3");
                else if (node.arguments.length >= 4)
                  callee = builtinHelper("math:mathHypot");
              } else if (mathHelperKey(intrinsic) !== undefined) {
                const key = mathHelperKey(intrinsic);
                if (key === undefined) throw "math helper key invariant";
                builtin = "helper-call";
                callee = builtinHelper(key);
              } else if (stringHelperKey(intrinsic) !== undefined) {
                const key = stringHelperKey(intrinsic);
                if (key === undefined) throw "string helper key invariant";
                builtin = "string-helper";
                callee = builtinHelper(key);
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid string receiver");
                expr(target.object);
              } else if (intrinsic === "string-normalize") {
                builtin = "string-normalize";
                callee = builtinHelper("unicode-normalization:normalizeString");
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid string receiver");
                expr(target.object);
              } else if (intrinsic === "number-to-string") {
                builtin = "number-to-string";
                callee = numberFormatter();
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid number receiver");
                expr(target.object);
              } else if (numberFormatHelperKey(intrinsic) !== undefined) {
                const key = numberFormatHelperKey(intrinsic);
                if (key === undefined)
                  fail("number format helper key invariant");
                builtin = "number-format";
                callee = builtinHelper(key);
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid number receiver");
                expr(target.object);
              } else if (dataViewGetHelperKey(intrinsic) !== undefined) {
                if (
                  intrinsic === "data-view-get-bigint64" ||
                  intrinsic === "data-view-get-biguint64"
                ) {
                  builtin = intrinsic;
                  callee = builtinHelper("data-view:dataViewReadWord64");
                } else {
                  const key = dataViewGetHelperKey(intrinsic);
                  if (key === undefined) throw "dataView get helper invariant";
                  builtin = "data-view-get";
                  callee = builtinHelper(key);
                  dataViewEl = dataViewElementKind(intrinsic);
                }
                dataViewBytesCallee = builtinHelper("data-view:dataViewBytes");
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid DataView receiver");
                expr(target.object);
              } else if (dataViewSetHelperKey(intrinsic) !== undefined) {
                if (
                  intrinsic === "data-view-set-bigint64" ||
                  intrinsic === "data-view-set-biguint64"
                ) {
                  builtin = "data-view-set-word64";
                  callee = builtinHelper("data-view:dataViewWriteWord64");
                } else {
                  const key = dataViewSetHelperKey(intrinsic);
                  if (key === undefined) throw "dataView set helper invariant";
                  builtin = "data-view-set";
                  callee = builtinHelper(key);
                  dataViewEl = dataViewElementKind(intrinsic);
                }
                dataViewBytesCallee = builtinHelper("data-view:dataViewBytes");
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid DataView receiver");
                expr(target.object);
              } else if (intrinsic === "atomics") {
                // The array's checked kind: a narrowed unknown keeps its
                // general carrier, which the lowering converts.
                let memberTarget = node.callee;
                while (
                  memberTarget.kind === "group" ||
                  memberTarget.kind === "satisfies"
                )
                  memberTarget = memberTarget.expression;
                const prop =
                  memberTarget.kind === "member" ? memberTarget.property : "";
                const array = node.arguments[0];
                const kind =
                  array === undefined
                    ? undefined
                    : checked.types[checked.expressions.get(array) ?? -1]?.kind;
                if (prop === "wait") {
                  if (kind !== "Int32Array" && kind !== "BigInt64Array")
                    fail("Atomics.wait requires Int32Array or BigInt64Array");
                  if (kind === "BigInt64Array" && bigints === undefined)
                    fail(
                      "BigInt64Array Atomics.wait requires the bigint runtime",
                    );
                  builtin =
                    kind === "Int32Array"
                      ? "atomics-wait-int32"
                      : "atomics-wait-bigint64";
                  callee = atomicsWaitHelper();
                } else if (prop === "notify") {
                  if (kind !== "Int32Array" && kind !== "BigInt64Array")
                    fail("Atomics.notify requires Int32Array or BigInt64Array");
                  builtin =
                    kind === "Int32Array"
                      ? "atomics-notify-int32"
                      : "atomics-notify-bigint64";
                  callee = atomicsNotifyHelper();
                } else {
                  if (
                    (kind === "BigInt64Array" || kind === "BigUint64Array") &&
                    bigints === undefined
                  )
                    fail(
                      "BigInt typed-array Atomics require the bigint runtime",
                    );
                  builtin =
                    kind === "Uint8Array"
                      ? "atomics-uint8"
                      : kind === "Int8Array"
                        ? "atomics-int8"
                        : kind === "Uint16Array"
                          ? "atomics-uint16"
                          : kind === "Int16Array"
                            ? "atomics-int16"
                            : kind === "Uint32Array"
                              ? "atomics-uint32"
                              : kind === "Int32Array"
                                ? "atomics-int32"
                                : kind === "BigInt64Array"
                                  ? "atomics-bigint64"
                                  : kind === "BigUint64Array"
                                    ? "atomics-biguint64"
                                    : fail(
                                        "Atomics require a native integer array",
                                      );
                }
              } else if (
                intrinsic === "string-from-code-units" ||
                intrinsic === "string-from-code-points"
              )
                builtin = intrinsic;
              else if (
                intrinsic === "string-code-point" ||
                intrinsic === "string-char-at" ||
                intrinsic === "string-at" ||
                intrinsic === "string-code-unit" ||
                intrinsic === "string-pad-start" ||
                intrinsic === "string-pad-end" ||
                intrinsic === "string-repeat" ||
                intrinsic === "string-concat" ||
                intrinsic === "string-trim" ||
                intrinsic === "string-trim-start" ||
                intrinsic === "string-trim-end" ||
                intrinsic === "string-substring" ||
                intrinsic === "string-slice" ||
                intrinsic === "string-starts-with" ||
                intrinsic === "string-ends-with" ||
                intrinsic === "string-includes" ||
                intrinsic === "string-index-of" ||
                intrinsic === "string-last-index-of" ||
                intrinsic === "string-split"
              ) {
                builtin = intrinsic;
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member") fail("invalid string receiver");
                expr(target.object);
              } else if (
                intrinsic === "array-join" ||
                intrinsic === "array-reverse" ||
                intrinsic === "array-at" ||
                intrinsic === "array-fill" ||
                intrinsic === "array-slice" ||
                intrinsic === "array-subarray" ||
                intrinsic === "array-set"
              ) {
                if (
                  (intrinsic === "array-subarray" ||
                    intrinsic === "array-set") &&
                  layout !== undefined
                )
                  fail(
                    "array views and copy snapshots require managed environments",
                  );
                builtin = intrinsic;
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member")
                  fail("invalid typed-array receiver");
                if (intrinsic === "array-join") {
                  const objKind =
                    checked.types[checked.expressions.get(target.object) ?? -1]
                      ?.kind;
                  if (
                    objKind === "BigInt64Array" ||
                    objKind === "BigUint64Array"
                  ) {
                    if (bigints === undefined)
                      fail(
                        "BigInt typed-array join requires the bigint runtime",
                      );
                    callee = bigints.toString;
                  } else callee = numberFormatter();
                }
                expr(target.object);
              } else if (intrinsic === "function-call") {
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                if (target.kind !== "member")
                  fail("explicit receiver call invariant");
                const id =
                  checked.chainReceivers.get(node) ??
                  checked.expressions.get(target.object);
                const signature =
                  id === undefined ? undefined : checked.types[id];
                if (layout !== undefined || signature?.kind !== "function")
                  fail("explicit receiver call requires a managed callable");
                builtin = "function-call";
                callee = callbackSignature(
                  signature.parameters.map(scalar),
                  checked.types[signature.result]?.kind === "void" ||
                    checked.types[signature.result]?.kind === "never"
                    ? "void"
                    : scalar(signature.result),
                  id,
                );
                indirect = true;
                expr(target.object);
              } else {
                let target = node.callee;
                while (target.kind === "group" || target.kind === "satisfies")
                  target = target.expression;
                const binding = referenceBindings.get(target);
                const source =
                  binding === undefined ? undefined : direct[binding];
                const identity = recordTarget?.identityHash;
                if (
                  source !== undefined &&
                  node.scriptCall !== true &&
                  identity !== undefined &&
                  (source === identity.gcEpoch ||
                    source === identity.referenceHash ||
                    source === identity.usesAddressHash)
                ) {
                  builtin =
                    source === identity.gcEpoch
                      ? "gc-epoch"
                      : source === identity.referenceHash
                        ? "reference-hash"
                        : "uses-address-hash";
                  callee = undefined;
                } else {
                  callee =
                    source === undefined || node.scriptCall === true
                      ? undefined
                      : targetIds[source];
                  if (callee === undefined) {
                    const targetId =
                      (chain !== undefined || node.optional
                        ? checked.chainReceivers.get(node)
                        : undefined) ?? checked.expressions.get(target);
                    const id =
                      targetId !== undefined &&
                      checked.types[targetId]?.kind === "function"
                        ? targetId
                        : (checked.expressions.get(node.callee) ?? targetId);
                    const signature =
                      id === undefined ? undefined : checked.types[id];
                    if (layout !== undefined || signature?.kind !== "function")
                      fail(
                        "call requires a direct function or managed callback",
                      );
                    const parameters = signature.parameters.map(scalar);
                    const result: ScalarType | "void" =
                      checked.types[signature.result]?.kind === "void" ||
                      checked.types[signature.result]?.kind === "never"
                        ? "void"
                        : scalar(signature.result);
                    callee = callbackSignature(
                      parameters,
                      result,
                      id,
                      node.scriptCall,
                    );
                    indirect = true;
                    methodReceiver =
                      signature.method === true && target.kind === "member";
                    expr(node.callee);
                  } else {
                    if (source !== undefined && ownedFunctions.has(source))
                      fail(
                        "direct captured calls require owned environment forwarding",
                      );
                    const targetFn =
                      source === undefined
                        ? undefined
                        : checked.bindings.functions[source];
                    if (
                      targetFn === undefined ||
                      (layout !== undefined &&
                        checked.bindings.functions[targetFn.parent ?? -1]
                          ?.scope !== layout.scope &&
                        !(
                          targetFn.parent === undefined &&
                          targetFn.captures.length === 0
                        ))
                    )
                      fail(
                        "callee must share the supplied activation environment",
                      );
                  }
                }
              }
              exprArguments(node.arguments);
              break;
            }
            default:
              fail("expression is outside scalar closure entry lowering");
          }
        const callTarget = node.kind === "call" ? node.callee : undefined;
        const receiverNode =
          node.kind === "member" || node.kind === "index"
            ? node.object
            : builtin !== undefined && callTarget?.kind === "member"
              ? callTarget.object
              : undefined;
        if (
          chain !== undefined &&
          receiverContract !== undefined &&
          receiverNode !== undefined
        ) {
          const receiver = expressions.get(receiverNode);
          if (receiver !== undefined)
            expressions.set(receiverNode, {
              ...receiver,
              listElement:
                representations.arrayElement(receiverContract) ??
                receiver.listElement,
            });
        }
        if (
          realmMember &&
          type !== "void" &&
          type !== "general" &&
          checkedType !== undefined
        )
          dynamicContract = encodeDynamicContract(checked, checkedType);
        const arrayReceiver = arrayFlowReceiver(
          checked,
          node,
          dynamicIntrinsic,
        );
        const source =
          dynamicIntrinsic === "array-set" && node.kind === "call"
            ? node.arguments[0]
            : undefined;
        const sourceType =
          source === undefined ? undefined : checked.expressions.get(source);
        const sourceKind = checked.types[sourceType ?? -1]?.kind;
        const arraySetSource = nativeTypedArray(sourceKind);
        const generalTypeof =
          node.kind === "unary" &&
          node.operator === "typeof" &&
          (flowStorage?.values.has(node.operand) === true ||
            scalar(checked.expressions.get(node.operand)) === "general");
        const realmTypeof = generalTypeof ? realmTypeofTarget(node) : undefined;
        const restCall = checked.restCalls?.get(node);
        const restElement =
          restCall === undefined
            ? undefined
            : representations.arrayElement(restCall.list);
        if (restCall !== undefined && restElement === undefined)
          fail("rest parameter requires a supported list runtime");
        const checkedNodeType =
          checkedType === undefined ? undefined : checked.types[checkedType];
        const sharedBufferFlow =
          checkedNodeType?.kind === "SharedArrayBuffer" &&
          checkedNodeType.arrayFlow === true;
        expressions.set(node, {
          ...(propertyKey === undefined ? {} : { propertyKey }),
          rest:
            restCall === undefined || restElement === undefined
              ? undefined
              : {
                  start: restCall.start,
                  element: restElement,
                  admitsUndefined: restCall.admitsUndefined,
                },
          dynamicObject,
          dynamicContract,
          realmGlobal,
          realmInstaller,
          realmMember: realmMember ? true : undefined,
          realmInstanceOf,
          arrayInstance,
          sharedBufferInstance: sharedBufferInstance ? true : undefined,
          ...(dataViewRec === undefined ? {} : { dataViewRecord: dataViewRec }),
          ...(dataViewEl === undefined ? {} : { dataViewElement: dataViewEl }),
          ...(dataViewBytesCallee === undefined
            ? {}
            : { dataViewBytes: dataViewBytesCallee }),
          sharedBufferFlow: sharedBufferFlow ? true : undefined,
          arrayReceiver,
          arraySetSource,
          arrayMethod: dynamicAliases.get("invokeArrayMethod"),
          dynamicEnrollment: enrollment(checked.dynamicEnrollments?.get(node)),
          chainType:
            chain === undefined
              ? undefined
              : checked.types[chain]?.kind === "void"
                ? "void"
                : scalar(chain),
          chainReceiverType:
            chain === undefined || receiverContract === undefined
              ? undefined
              : scalar(receiverContract),
          never:
            checkedType !== undefined &&
            checked.types[checkedType]?.kind === "never",
          functionTarget,
          indirect,
          methodReceiver,
          voidValueCall: checked.voidValueCalls?.has(node),
          voidCallResults:
            indirect &&
            callee !== undefined &&
            checked.voidValueCalls?.has(node)
              ? voidCallResults(callee)
              : undefined,
          discardCallResult:
            indirect &&
            type === "void" &&
            (checked.voidResultDiscard === true ||
              (checked.voidValueReturns?.size ?? 0) !== 0),
          prefixArityCall:
            indirect &&
            checked.shorterArityCallback === true &&
            callee !== undefined &&
            !scriptSignatures.has(callee) &&
            (signatures[callee]?.parameters.length ?? 0) > 0,
          speculative,
          nonNullAssertion: nonNullScalar !== undefined,
          nonNullTarget:
            nonNullScalar !== undefined && checkedType !== undefined
              ? scalar(checkedType)
              : undefined,
          bigint:
            !speculative &&
            checkedType !== undefined &&
            bigIntType(checked, checkedType) !== undefined,
          realmTypeof,
          generalCall,
          fixedFfiCall,
          bigIntRecord:
            (generalTypeof && realmTypeof === undefined) ||
            (builtin === "reference-hash" && bigints !== undefined) ||
            (dynamicIntrinsic === "dynamic-object-string" &&
              bigints !== undefined) ||
            (dynamicIntrinsic === "flow-property-read" &&
              checkedType !== undefined &&
              bigIntType(checked, checkedType) !== undefined)
              ? bigIntRecord()
              : undefined,
          typeofFunction:
            node.kind === "unary" &&
            node.operator === "typeof" &&
            nativeCallableType(checked.expressions.get(node.operand) ?? -1),
          setElement: element,
          listElement:
            checkedType === undefined
              ? undefined
              : representations.arrayElement(chain ?? checkedType),
          mapKey: key,
          mapValue,
          nullValue:
            !speculative &&
            checkedType !== undefined &&
            checked.types[checkedType]?.kind === "null",
          undefinedValue:
            !speculative &&
            checkedType !== undefined &&
            checked.types[checkedType]?.kind === "undefined",
          type,
          local,
          callee,
          builtin,
          constant,
          cView: viewUse ?? viewTarget,
          downcast: downcastOf(node),
        });
      }
      function enrollment(type: number | undefined): string | undefined {
        const id = type;
        if (id === undefined || !hasDynamicObject(checked, id))
          return undefined;
        if (dynamicObjects === undefined)
          fail("dynamic contract requires the program realm");
        return encodeDynamicContract(checked, id);
      }
      function enrollExpression(
        node: Expression,
        type: number | undefined,
      ): void {
        const schema = enrollment(type);
        if (schema === undefined) return;
        const entry = expressions.get(node);
        if (entry === undefined) fail("dynamic contract expression invariant");
        expressions.set(node, { ...entry, dynamicEnrollment: schema });
      }
      /** The run-time tests of a checked downcast: a category per
       * primitive member and a record layout per object member. */
      function downcastOf(node: Expression):
        | {
            readonly tests: readonly DowncastTest[];
            readonly records: readonly number[];
            readonly errors?:
              readonly ("Error" | "TypeError" | "RangeError")[] | undefined;
            readonly sharedBuffer?: boolean | undefined;
          }
        | undefined {
        const target = checked.downcasts?.get(node);
        if (target === undefined) return undefined;
        const tests: DowncastTest[] = [],
          records: number[] = [],
          errors: ("Error" | "TypeError" | "RangeError")[] = [];
        let sharedBuffer = false;
        function visit(member: number): void {
          const type = checked.types[member];
          if (type === undefined) fail("downcast type invariant");
          switch (type.kind) {
            case "union":
              for (const inner of type.members) {
                if (inner === undefined) fail("downcast union invariant");
                visit(inner);
              }
              return;
            case "Error":
              for (const record of recordContracts?.errorRecords() ?? []) {
                if (record === undefined) throw "Error record invariant";
                if (!records.includes(record)) records.push(record);
              }
              if (!errors.includes("Error")) errors.push("Error");
              return;
            case "RangeError":
            case "TypeError":
              if (!errors.includes(type.kind)) errors.push(type.kind);
              return;
            case "number":
            case "string":
            case "boolean":
            case "undefined":
            case "null":
            case "Uint8Array":
              if (!tests.includes(type.kind)) tests.push(type.kind);
              return;
            case "SharedArrayBuffer":
              sharedBuffer = true;
              return;
            case "object": {
              const record = recordContracts?.forType(member);
              if (record === undefined)
                fail(
                  "checked downcasts to object types need one record layout",
                );
              if (!records.includes(record)) records.push(record);
              return;
            }
            case "bigint": {
              const record = bigIntRecord();
              if (record === undefined)
                fail("checked downcasts to bigint need the bigint runtime");
              if (!records.includes(record)) records.push(record);
              return;
            }
            default:
              fail("checked downcast to an untestable type");
          }
        }
        visit(target);
        return {
          tests,
          records,
          errors,
          ...(sharedBuffer ? { sharedBuffer: true } : {}),
        };
      }
      function bindingPlan(site: Span): void {
        const plan = checked.bindingInitializations?.get(site);
        if (plan === undefined) fail("unchecked binding pattern");
        if (plan.input !== undefined) expr(plan.input);
        expr(plan.root);
        for (const step of plan.steps) {
          if (step === undefined) fail("binding step invariant");
          expr(step.read);
          if (step.array?.realm === true) {
            const type = checked.expressions.get(step.read);
            const metadata = expressions.get(step.read);
            if (type === undefined || metadata === undefined)
              fail("realm iterator projection invariant");
            expressions.set(step.read, {
              ...metadata,
              dynamicContract: encodeDynamicContract(checked, type),
            });
          }
          if (step.initializer !== undefined) expr(step.initializer);
          expr(step.target);
          if (step.assignment !== undefined) expr(step.assignment);
          const binding = step.binding;
          if (binding !== undefined) {
            const local = localByNode.get(binding);
            if (local === undefined) fail("missing binding pattern local");
            declarations.set(binding, local);
          }
        }
      }
      function stmt(input: Statement): void {
        const node = input;
        switch (node.kind) {
          case "block":
            for (const s of node.statements) {
              if (s === undefined) fail("statement array invariant");
              stmt(s);
            }
            break;
          case "variable":
            for (const d of node.declarations) {
              if (d === undefined) fail("declaration array invariant");
              if (d.kind === "object-binding" || d.kind === "array-binding") {
                bindingPlan(d);
                continue;
              }
              const local = localByNode.get(d);
              if (local === undefined) fail("missing entry local");
              declarations.set(d, local);
              const initializer = d.initializer;
              if (initializer !== undefined) {
                expr(initializer);
                if (node.mode === "const" && knownNativeClosure(initializer))
                  nativeClosures.add(bindingId(d));
                if (d.type !== undefined)
                  enrollExpression(
                    initializer,
                    checked.bindingTypes[bindingId(d)],
                  );
              }
            }
            break;
          case "function": {
            const binding = checked.bindings.bindings[bindingId(node)];
            if (binding === undefined)
              fail("missing function declaration binding");
            if (
              layout === undefined &&
              recordTarget !== undefined &&
              direct[binding.id] === undefined
            ) {
              if (!localByBinding.has(binding.id))
                fail("hoisted function requires a local binding");
            } else {
              if (
                sourceBody.kind !== "block" ||
                !sourceBody.statements.includes(node)
              )
                fail("nested declaration placement is not supported");
              if (direct[binding.id] === undefined)
                fail("function declarations require direct-call-only uses");
            }
            break;
          }
          case "throw":
            if (node.expression.kind !== "string") expr(node.expression);
            break;
          case "return": {
            const result = node.expression;
            if (result === undefined) break;
            expr(result);
            enrollExpression(result, explicitResult);
            break;
          }
          case "expression":
            expr(node.expression);
            break;
          case "if":
            expr(node.test);
            stmt(node.consequent);
            if (node.alternate !== undefined) stmt(node.alternate);
            break;
          case "switch":
            expr(node.expression);
            if (recordContracts !== undefined) {
              let disc = node.expression;
              while (disc.kind === "group" || disc.kind === "satisfies")
                disc = disc.expression;
              if (disc.kind === "member" && !disc.optional) {
                let allLiterals = true;
                for (const clause of node.clauses) {
                  if (clause === undefined) fail("switch clause invariant");
                  if (clause.test === undefined) continue;
                  let testExpr = clause.test;
                  while (
                    testExpr.kind === "group" ||
                    testExpr.kind === "satisfies"
                  )
                    testExpr = testExpr.expression;
                  let lit =
                    testExpr.kind === "string" ||
                    testExpr.kind === "boolean" ||
                    (testExpr.kind === "number" &&
                      !Number.isNaN(testExpr.value));
                  if (
                    !lit &&
                    testExpr.kind === "unary" &&
                    testExpr.operator === "-"
                  ) {
                    const operand = testExpr.operand;
                    lit =
                      operand.kind === "number" && !Number.isNaN(operand.value);
                  }
                  if (!lit) {
                    allLiterals = false;
                    break;
                  }
                }
                if (allLiterals)
                  recordContracts.planDiscriminant(
                    disc,
                    disc.object,
                    disc.property,
                  );
              }
            }
            for (const clause of node.clauses) {
              if (clause === undefined) fail("switch clause invariant");
              const test = clause.test;
              if (test !== undefined) {
                if (
                  stringExpression(node.expression) !== stringExpression(test)
                ) {
                  const inputType = checked.expressions.get(node.expression);
                  fail(
                    "switch cannot compare strings with other encodings (source " +
                      String(node.expression.start) +
                      ":" +
                      String(node.expression.end) +
                      ") (type " +
                      (inputType === undefined
                        ? "missing"
                        : String(inputType)) +
                      ")",
                  );
                }
                expr(test);
              }
              for (const child of clause.statements) {
                if (child === undefined) fail("switch statement invariant");
                stmt(child);
              }
            }
            break;
          case "try": {
            stmt(node.body);
            const handler = node.handler;
            if (handler !== undefined) {
              const binding = handler.binding;
              if (binding !== undefined) {
                if (
                  binding.kind === "object-binding" ||
                  binding.kind === "array-binding"
                )
                  bindingPlan(binding);
                else {
                  const local = localByNode.get(binding);
                  if (local === undefined) fail("missing catch local");
                  declarations.set(binding, local);
                }
              }
              stmt(handler.body);
            }
            const finalizer = node.finalizer;
            if (finalizer !== undefined) stmt(finalizer);
            break;
          }
          case "label":
            stmt(node.body);
            break;
          case "do-while":
          case "while":
            expr(node.test);
            stmt(node.body);
            break;
          case "for-in":
          case "for-in-assignment": {
            if (dynamicObjects === undefined)
              fail("for-in requires the program realm");
            expr(node.iterable);
            if (node.kind === "for-in") {
              const binding = node.binding;
              if (
                binding.kind === "array-binding" ||
                binding.kind === "object-binding"
              )
                fail("unchecked for-in binding pattern");
              const local = localByNode.get(binding);
              if (local === undefined) fail("missing for-in binding");
              declarations.set(binding, local);
            } else if (node.kind === "for-in-assignment") {
              let target = node.target;
              while (target.kind === "group" || target.kind === "satisfies")
                target = target.expression;
              if (target.kind === "member" || target.kind === "index") {
                expr(target.object);
                if (target.kind === "index") expr(target.index);
              } else expr(target);
            }
            stmt(node.body);
            break;
          }
          case "for-of": {
            const iterationBinding = node.binding;
            const pattern =
              checked.bindingInitializations?.get(iterationBinding);
            if (
              iterationBinding.kind === "array-binding" &&
              pattern === undefined
            ) {
              expr(node.iterable);
              const iterableType = checked.expressions.get(node.iterable);
              const encoding =
                iterableType === undefined
                  ? undefined
                  : mapEncoding(checked, iterableType);
              if (
                encoding === undefined ||
                maps.find(
                  (m) =>
                    m !== undefined &&
                    m.key === encoding.key &&
                    m.value === encoding.value,
                )?.runtime.iterator === undefined
              )
                fail("map iteration requires a registered iterator runtime");
              const metadata = expressions.get(node.iterable);
              if (metadata === undefined)
                fail("map iterable expression invariant");
              expressions.set(node.iterable, {
                ...metadata,
                mapKey: encoding.key,
                mapValue: encoding.value,
              });
              for (const element of iterationBinding.elements) {
                if (element === undefined) continue;
                if (
                  element.kind === "object-binding" ||
                  element.kind === "array-binding"
                )
                  throw "unchecked nested iteration binding";
                const local = localByNode.get(element);
                if (local === undefined) fail("missing map iteration binding");
                declarations.set(element, local);
              }
              stmt(node.body);
              break;
            }
            const local: Local | undefined =
              pattern === undefined
                ? localByNode.get(iterationBinding)
                : {
                    id: locals.length,
                    name: "",
                    type: scalar(checked.expressions.get(pattern.root)),
                    mutable: false,
                    parameter: false,
                    span: iterationBinding,
                  };
            if (local === undefined) fail("missing iteration binding");
            if (pattern !== undefined) {
              locals.push(local);
              bindingIterationLocals.set(iterationBinding, local);
              bindingPlan(iterationBinding);
            } else {
              if (
                iterationBinding.kind === "object-binding" ||
                iterationBinding.kind === "array-binding"
              )
                fail("unchecked iteration pattern");
              declarations.set(iterationBinding, local);
            }
            const binding =
              checked.bindings.bindings[bindingId(iterationBinding)];
            if (binding?.captured && layout !== undefined)
              fail(
                "captured for-of bindings require per-iteration environments",
              );
            expr(node.iterable);
            const iterableType = checked.expressions.get(node.iterable);
            if (
              iterableType !== undefined &&
              checked.types[iterableType]?.kind === "set"
            ) {
              const element = setElement(checked, iterableType);
              if (
                element === undefined ||
                sets.find((s) => s !== undefined && s.element === element)
                  ?.runtime.iterator === undefined
              )
                fail("set iteration requires a registered iterator runtime");
              const metadata = expressions.get(node.iterable);
              if (metadata === undefined)
                fail("set iterable expression invariant");
              expressions.set(node.iterable, {
                ...metadata,
                setElement: element,
              });
            }
            const iteratedList =
              iterableType === undefined
                ? undefined
                : checked.types[iterableType];
            const elementType =
              pattern === undefined
                ? checked.bindingTypes[bindingId(iterationBinding)]
                : checked.expressions.get(pattern.root);
            if (
              iteratedList?.kind === "array" &&
              iteratedList.realmArray === true
            ) {
              if (dynamicObjects === undefined)
                fail("realm array iteration requires the program realm");
              const metadata = expressions.get(node.iterable);
              if (metadata === undefined)
                fail("realm array iterable expression invariant");
              expressions.set(node.iterable, {
                ...metadata,
                realmArrayElementContract: encodeDynamicContract(
                  checked,
                  iteratedList.element,
                ),
              });
            } else if (
              iteratedList?.kind === "array" &&
              elementType !== undefined &&
              !admitsUndefined(checked, elementType)
            ) {
              const metadata = expressions.get(node.iterable);
              if (metadata === undefined)
                fail("list iterable expression invariant");
              expressions.set(node.iterable, { ...metadata, holeCheck: true });
            }
            stmt(node.body);
            break;
          }
          case "for":
            if (node.initializer !== undefined) stmt(node.initializer);
            if (node.test !== undefined) expr(node.test);
            if (node.update !== undefined) expr(node.update);
            stmt(node.body);
            break;
          case "class":
            if (
              !classEntries.some(
                (item) => item !== undefined && item.node === node,
              )
            )
              fail(
                "class statements are lowered where their contract resolves",
              );
            const heritage = node.definition.heritage;
            if (heritage !== undefined) expr(heritage);
            break;
          case "break":
          case "continue":
          case "debugger":
          case "empty":
            break;
          default:
            fail("statement is outside scalar closure entry lowering");
        }
      }
      let block: BlockStatement;
      if (initializing && initializer !== undefined) block = initializer.body;
      else if (sourceBody.kind === "block") block = sourceBody;
      else
        block = {
          kind: "block",
          statements: [
            {
              kind: "return",
              expression: sourceBody,
              start: sourceBody.start,
              end: sourceBody.end,
            },
          ],
          start: body.node.start,
          end: body.node.end,
        };
      for (const p of parameters) {
        if (p === undefined) fail("parameter array invariant");
        if (p.initializer !== undefined) expr(p.initializer);
        if (p.kind === "pattern-parameter") bindingPlan(p);
      }
      stmt(block);
      let bindingPrologue: Statement | undefined;
      if (
        parameters.some(
          (parameter) =>
            parameter !== undefined &&
            checked.bindingRealm?.has(parameter) === true,
        )
      ) {
        const first = block.kind === "block" ? block.statements[0] : undefined;
        if (first?.kind !== "variable" || !dynamicAliases.has("bindingObject"))
          fail("realm binding parameter helper prologue is missing");
        bindingPrologue = first;
      }
      if (block.kind === "block")
        block = {
          ...block,
          statements: block.statements.filter((s) => s.kind !== "function"),
        };
      if (
        (returnType === "optional-number" ||
          returnType === "optional-boolean" ||
          returnType === "optional-string" ||
          returnType === "optional-reference" ||
          returnType === "primitive" ||
          returnType === "general") &&
        block.kind === "block"
      ) {
        const value: Expression = {
          kind: "identifier",
          name: "undefined",
          ...span,
        };
        expressions.set(value, {
          type: "optional-number",
          local: undefined,
          callee: undefined,
        });
        const statements: Statement[] = [];
        for (const statement of block.statements) {
          if (statement === undefined) fail("function statement invariant");
          statements.push(statement);
        }
        statements.push({ kind: "return", expression: value, ...span });
        block = { ...block, statements };
      }
      const sourceBinding = checked.bindings.bindings[bindingId(body.node)];
      const sourceName =
        sourceBinding?.kind === "function" ? sourceBinding.name : undefined;
      const receiverBinding = fn.receiverBinding;
      const receiverLocal =
        receiverBinding === undefined
          ? undefined
          : localByBinding.get(receiverBinding)?.id;
      const receiverType =
        fn.receiver === sourceId
          ? checked.receiverTypes.get(sourceId)
          : undefined;
      const constructorContext = classConstructorContext(
        classEntries,
        sourceId,
      );
      const adaptedParameters: SourceScalarType[] = parameters.map((p) => {
        const local = declarations.get(p);
        if (local === undefined) throw "parameter invariant";
        return p.initializer === undefined
          ? local.type
          : defaultInput(local.type);
      });
      if (
        constructorContext !== undefined ||
        body.extraParameters !== undefined
      ) {
        const targetId = targetIds[sourceId];
        const targetSignature =
          targetId === undefined ? undefined : signatures[targetId];
        if (targetSignature === undefined)
          throw "padded body signature invariant";
        for (
          let index = adaptedParameters.length;
          index < targetSignature.parameters.length;
          index++
        ) {
          const hidden = targetSignature.parameters[index];
          if (hidden === undefined) throw "padded hidden param invariant";
          adaptedParameters.push(hidden);
        }
      }
      const adapted: CheckedFunction = {
        ...(receiverLocal === undefined ? {} : { receiverLocal }),
        receiver: receiverType !== undefined,
        ...(receiverType !== undefined && scalar(receiverType) === "reference"
          ? { receiverReference: true }
          : {}),
        exhaustiveSwitches: checked.exhaustiveSwitches,
        id: currentFunctionId,
        node: {
          kind: "function",
          name:
            sourceName === undefined
              ? "closure_" + sourceId
              : sourceName + "$" + sourceId,
          exported: true,
          parameters,
          returnType: undefined,
          body: block,
          start: body.node.start,
          end: body.node.end,
        },
        parameters: adaptedParameters,
        returnType,
        locals,
        expressions,
        declarations,
        bindingInitializations: checked.bindingInitializations,
        bindingPrologue,
        bindingIterationLocals,
      };
      const incoming = ownedFunctions.get(sourceId);
      let owned: OwnedEnvironmentPlan | undefined;
      if (recordContracts !== undefined && layout === undefined) {
        const hoisted: OwnedHoistedFunction[] = [];
        const ownedLocalCells: OwnedCell[] = [];
        const constructors = new Map<number, OwnedConstructor>();
        for (const [bindingId, local] of localByBinding) {
          const binding = checked.bindings.bindings[bindingId];
          if (
            binding === undefined ||
            binding.owner !== sourceId ||
            binding.kind !== "function"
          )
            continue;
          const hoistedFnId = functionIdByNode.get(binding.node);
          const target =
            hoistedFnId === undefined ? undefined : targetIds[hoistedFnId];
          if (target === undefined) fail("hoisted function must be included");
          const scope = checked.bindings.scopes[binding.scope];
          const after = capturePlan.sinks.get(binding.node);
          hoisted.push({
            local: local.id,
            target,
            scope: scope?.kind === "block" ? scope.node : undefined,
            declaration: binding.node,
            ...(after === undefined ? {} : { after }),
          });
        }
        // Declarations created at one point are created in source order:
        // value captures of function declarations rely on it (planning).
        hoisted.sort(
          (left, right) => left.declaration.start - right.declaration.start,
        );
        for (const [bindingId, local] of localByBinding) {
          const record = ownedCells[bindingId];
          if (record === undefined) continue;
          const binding = checked.bindings.bindings[bindingId];
          if (binding === undefined) throw "owned binding invariant";
          const scope = checked.bindings.scopes[binding.scope];
          const field =
            incoming === undefined
              ? undefined
              : incoming.bindings.indexOf(bindingId);
          ownedLocalCells.push({
            local: local.id,
            record,
            byValue: valueCaptures[bindingId] === 1,
            incoming: field === undefined || field < 0 ? undefined : field,
            perIteration: binding.kind === "let" && scope?.kind === "for",
            scope:
              binding.owner === sourceId &&
              (scope?.kind === "block" || scope?.kind === "for")
                ? scope.node
                : undefined,
            declaration: binding.node,
          });
        }
        const candidates: IndexedOwnedConstruction[] = [];
        for (const item of emptyOwnedConstructors) {
          if (item !== undefined) candidates.push(item);
        }
        for (const [bindingId] of localByBinding) {
          const bucket = ownedConstructorsByFirstBinding.get(bindingId);
          if (bucket === undefined) continue;
          for (const item of bucket) {
            if (item !== undefined) candidates.push(item);
          }
        }
        if (candidates.length > 1) {
          candidates.sort((left, right) => left.rank - right.rank);
        }
        for (const candidate of candidates) {
          if (candidate === undefined) continue;
          const constructorLocals: number[] = [];
          let complete = true;
          for (const binding of candidate.bindings) {
            if (binding === undefined) fail("constructor binding invariant");
            const local = localByBinding.get(binding);
            if (local === undefined) {
              complete = false;
              break;
            }
            constructorLocals.push(local.id);
          }
          if (complete)
            constructors.set(candidate.target, {
              record: candidate.record,
              locals: constructorLocals,
            });
        }
        owned = {
          hoisted,
          record: incoming?.record,
          cells: ownedLocalCells,
          constructors,
          classes: ownedClassDefinitions(
            classEntries,
            sourceId,
            (node) => localByNode.get(node)?.id,
            fail,
          ),
          ...(constructorContext === undefined ? {} : { constructorContext }),
        };
      }
      let debugCandidates: PendingDebugEntry[] | undefined;
      if (recordTarget?.debug === true) {
        debugCandidates = [];
        for (const [bindingId, local] of localByBinding) {
          const binding = checked.bindings.bindings[bindingId];
          if (binding === undefined) throw "debug binding invariant";
          if (
            binding.owner !== sourceId ||
            captureSlots.has(local.id) ||
            ownedCells[bindingId] !== undefined
          )
            continue;
          const type = checked.bindingTypes[bindingId],
            record =
              type === undefined || recordContracts === undefined
                ? undefined
                : recordContracts.plannedRecord(type);
          debugCandidates.push({
            slot: local.id,
            variable: {
              name: local.name,
              start: local.span.start,
              end: local.span.end,
              parameter: binding.kind === "parameter",
              ...(record === undefined ? {} : { record }),
            },
          });
        }
      }
      let initialization: Map<number, Span | undefined> | undefined;
      if (environment !== undefined && initializing) {
        const initialized = new Map<number, Span | undefined>();
        for (const [slot] of captureSlots)
          initialized.set(slot, locals[slot]?.span);
        initialization = initialized;
      }
      const entryMeta: PendingPreparedEntry = {
        fnId: currentFunctionId,
        scriptEntry: body.scriptEntry === true,
        noLegacyArguments: body.noLegacyArguments === true,
        debugCandidates,
        environment,
        captureSlots,
        parameterCount: adapted.parameters.length,
        initialization,
      };
      let queuedPrepared = false;
      if (
        preparedLowering !== undefined &&
        dynamicObjects === undefined &&
        dynamicSignatures.length === 0 &&
        realmErrors === undefined
      ) {
        const startOffset = pendingBodyWriter.length;
        if (
          encodePreparedLoweringEntry(
            pendingBodyWriter,
            {
              fn: adapted,
              signatureCount: signatures.length,
              records: recordContracts,
              owned,
            },
            defaultMaxPreparedBodyBytes,
          )
        ) {
          const endOffset = pendingBodyWriter.length;
          const weight = Math.max(1, endOffset - startOffset);
          functionSlots.push(undefined);
          pendingOffsets.push(startOffset, endOffset);
          pendingWeights.push(weight);
          pendingFnIds.push(currentFunctionId);
          pendingEntries.push(entryMeta);
          pendingTotalWeight += weight;
          recordContracts?.clearFunctionOperations();
          queuedPrepared = true;
          if (
            pendingEntries.length >= defaultMaxPreparedCohortEntries ||
            pendingBodyWriter.length >= defaultMaxPreparedCohortBytes
          ) {
            flushPendingBatch();
          }
        }
      }
      if (!queuedPrepared) {
        if (preparedLowering !== undefined) serialFallbackCount++;
        functionSlots.push(undefined);
        let lowered: FunctionIR;
        try {
          lowered = lowerFunction(
            adapted,
            signatures,
            recordContracts,
            lists,
            sets,
            maps,
            owned,
            primitives,
            bigints,
            dynamicObjects,
            dynamicSignatures,
            realmErrors,
            nodeErrors,
            generalObjectViews,
            sharedBlockChecker(),
          );
        } catch (error) {
          recordContracts?.clearFunctionOperations();
          flushPendingBatch();
          throw error;
        }
        recordContracts?.clearFunctionOperations();
        finalizeLoweredEntry(lowered, entryMeta);
      }
    }
    flushPendingBatch();
    for (const slotFn of functionSlots) {
      if (slotFn === undefined) throw "lowered function slot invariant";
      functions.push(slotFn);
    }
    const classFunctions: (FunctionIR | undefined)[] = [];
    for (const item of classEntries) {
      if (item === undefined) throw "class entry invariant";
      if (recordContracts === undefined) throw "class records invariant";
      for (const generated of buildClassEntries(
        item,
        classEntries,
        recordContracts.records,
        signatures,
        realmErrors?.typeError,
      ))
        classFunctions[generated.id] = generated;
    }

    for (let id = entries.length; id < signatures.length; id++) {
      const signature = signatures[id];
      if (signature === undefined) throw "callback signature invariant";
      const generated = classFunctions[id];
      if (generated !== undefined) {
        functions.push(generated);
        continue;
      }
      functions.push({
        id,
        name: "$callback$" + String(id),
        exported: false,
        scriptEntry: scriptSignatures.has(id) ? true : undefined,
        parameters: signature.parameters.map((_, index) => index),
        slots: signature.parameters,
        returnType: signature.returnType,
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [],
            terminator: { kind: "trap", start: 0, end: 0 },
          },
        ],
      });
    }
    const boundRecordBindings = new Set<number>();
    const pendingVariantAllocs: {
      readonly fn: FunctionIR;
      readonly record: number;
      readonly fieldCount: number;
      readonly fieldTypes: readonly ScalarType[];
      readonly fieldToParam: readonly (number | undefined)[];
      readonly span: { readonly start: number; readonly end: number };
    }[] = [];
    for (const binding of recordTarget?.recordBindings ?? []) {
      if (binding === undefined) fail("record binding invariant");
      const source = binding.function;
      if (imported.has(source))
        fail("record bindings cannot target imported functions");
      if (boundRecordBindings.has(source))
        fail("invalid or duplicate record binding");
      boundRecordBindings.add(source);
      const target = targetIds[source];
      const body = bodyByFunction[source];
      const bound = checked.bindings.functions[source];
      const fn = target === undefined ? undefined : functions[target];
      if (
        fn === undefined ||
        body === undefined ||
        bound === undefined ||
        bound.parent !== undefined ||
        recordContracts === undefined
      )
        fail("record binding requires a module function");
      const first = fn.parameters[0],
        second = fn.parameters[1];
      const span = { start: body.node.start, end: body.node.end };
      if (binding.operation === "field-word") {
        const witnessType = checked.bindingTypes[bindingId(body.parameters[0])];
        const record =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const name = binding.field;
        const field =
          record === undefined || name === undefined
            ? undefined
            : recordContracts.fieldIndex(record, name);
        const placed =
          record === undefined || field === undefined
            ? undefined
            : recordContracts.records[record]?.fields[field];
        if (
          first === undefined ||
          fn.parameters.length !== 1 ||
          fn.slots[first] !== "reference" ||
          fn.returnType !== "number" ||
          placed === undefined ||
          placed.offset % 8 !== 0 ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail("field word bindings take a record witness with a named field");
        functions[fn.id] = bindFieldWord(fn, placed.offset / 8, span);
        continue;
      }
      const activationField = activationOperationField(binding.operation);
      if (activationField !== undefined) {
        // top takes no parameters; argument a record and an index; the
        // other fields a record. Records and indexes are numbers.
        const arity =
          activationField === "top"
            ? 0
            : activationField === "argument"
              ? 2
              : 1;
        let numbers: boolean = true;
        for (const slot of fn.parameters)
          if (slot === undefined || fn.slots[slot] !== "number")
            numbers = false;
        if (
          fn.parameters.length !== arity ||
          !numbers ||
          fn.returnType !== activationFieldType(activationField) ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "activation bindings take numeric record and index parameters and return their field",
          );
        functions[fn.id] = bindActivationRead(fn, activationField, span);
        continue;
      }
      if (binding.operation === "absent-test") {
        if (
          first === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "general" ||
          fn.returnType !== "boolean" ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail("absent test bindings take an unknown value and a cache site");
        functions[fn.id] = bindAbsentTest(fn, first, span);
        continue;
      }
      if (binding.operation === "object-tag-view") {
        if (
          first === undefined ||
          fn.parameters.length !== 1 ||
          fn.slots[first] !== "general" ||
          fn.returnType !== "optional-reference" ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "object tag view bindings take an unknown value and return an optional reference",
          );
        functions[fn.id] = bindObjectTagView(fn, first, span);
        continue;
      }
      if (
        binding.operation === "script-call-entry" ||
        binding.operation === "script-construct-entry"
      ) {
        const unwrapObjectType = (
          typeId: number | undefined,
        ): number | undefined => {
          if (typeId === undefined) return undefined;
          const current = checked.types[typeId];
          if (current?.kind === "object") return typeId;
          if (current?.kind === "union") {
            for (const member of current.members) {
              if (
                member !== undefined &&
                checked.types[member]?.kind === "object"
              )
                return member;
            }
          }
          return undefined;
        };
        const propertyType = (
          objectTypeId: number | undefined,
          name: string,
        ): number | undefined => {
          if (objectTypeId === undefined) return undefined;
          const object = checked.types[objectTypeId];
          if (object?.kind !== "object") return undefined;
          for (const property of object.properties) {
            if (property !== undefined && property.name === name)
              return property.type;
          }
          return undefined;
        };
        const realmType = unwrapObjectType(
          checked.bindingTypes[bindingId(body.parameters[1])],
        );
        const realmRecord =
          realmType === undefined
            ? undefined
            : recordContracts.forType(realmType);
        const agentField =
          realmRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(realmRecord, "agent");
        const agentType = unwrapObjectType(propertyType(realmType, "agent"));
        const agentRecord =
          agentType === undefined
            ? undefined
            : recordContracts.forType(agentType);
        const activeField =
          agentRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(agentRecord, "activeContext");
        const activeType = unwrapObjectType(
          propertyType(agentType, "activeContext"),
        );
        const contextRecord =
          activeType === undefined
            ? undefined
            : recordContracts.forType(activeType);
        const realmField =
          contextRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(contextRecord, "realm");
        const scriptOrModuleField =
          contextRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(contextRecord, "scriptOrModule");
        const objectType = unwrapObjectType(
          propertyType(realmType, "objectPrototype"),
        );
        const objectRecord =
          objectType === undefined
            ? undefined
            : recordContracts.forType(objectType);
        let rareRecord: number | undefined = undefined;
        let rareField: number | undefined = undefined;
        let registerCallField =
          objectRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(objectRecord, "internalRegisterCall");
        let entryType = unwrapObjectType(
          propertyType(objectType, "internalRegisterCall"),
        );
        if (registerCallField === undefined && objectRecord !== undefined) {
          const candidateRareField = recordContracts.fieldIndex(
            objectRecord,
            "internalRareSlots",
          );
          const rareType = unwrapObjectType(
            propertyType(objectType, "internalRareSlots"),
          );
          const candidateRareRecord =
            rareType === undefined
              ? undefined
              : recordContracts.forType(rareType);
          if (
            candidateRareField !== undefined &&
            candidateRareRecord !== undefined
          ) {
            const nestedRegisterCall = recordContracts.fieldIndex(
              candidateRareRecord,
              "internalRegisterCall",
            );
            if (nestedRegisterCall !== undefined) {
              rareRecord = candidateRareRecord;
              rareField = candidateRareField;
              registerCallField = nestedRegisterCall;
              entryType = unwrapObjectType(
                propertyType(rareType, "internalRegisterCall"),
              );
            }
          }
        }
        const entryRecord =
          entryType === undefined
            ? undefined
            : recordContracts.forType(entryType);
        const invokeField =
          entryRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(entryRecord, "scriptInvoke");
        const contextField =
          entryRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(entryRecord, "context");
        const constructibleField =
          entryRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(entryRecord, "constructible");
        if (
          first === undefined ||
          second === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "general" ||
          fn.slots[second] !== "reference" ||
          fn.returnType !== "optional-reference" ||
          realmRecord === undefined ||
          agentField === undefined ||
          agentRecord === undefined ||
          activeField === undefined ||
          objectRecord === undefined ||
          registerCallField === undefined ||
          entryRecord === undefined ||
          invokeField === undefined ||
          contextField === undefined ||
          constructibleField === undefined ||
          contextRecord === undefined ||
          realmField === undefined ||
          scriptOrModuleField === undefined ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "script entry bindings take a callee value and a realm with agent.activeContext",
          );
        functions[fn.id] = bindScriptEntry(
          fn,
          first,
          second,
          binding.operation === "script-construct-entry",
          {
            realmRecord,
            agentField,
            agentRecord,
            activeField,
            objectRecord,
            ...(rareRecord !== undefined && rareField !== undefined
              ? { rareRecord, rareField }
              : {}),
            registerCallField,
            entryRecord,
            invokeField,
            contextField,
            constructibleField,
            contextRecord,
            realmField,
            scriptOrModuleField,
          },
          span,
        );
        continue;
      }
      if (
        binding.operation === "global-cell" ||
        binding.operation === "global-chain"
      ) {
        const unwrapObjectType = (
          typeId: number | undefined,
        ): number | undefined => {
          if (typeId === undefined) return undefined;
          const current = checked.types[typeId];
          if (current?.kind === "object") return typeId;
          if (current?.kind === "union") {
            for (const member of current.members) {
              if (
                member !== undefined &&
                checked.types[member]?.kind === "object"
              )
                return member;
            }
          }
          return undefined;
        };
        const propertyType = (
          objectTypeId: number | undefined,
          name: string,
        ): number | undefined => {
          if (objectTypeId === undefined) return undefined;
          const object = checked.types[objectTypeId];
          if (object?.kind !== "object") return undefined;
          for (const property of object.properties) {
            if (property !== undefined && property.name === name)
              return property.type;
          }
          return undefined;
        };
        if (binding.operation === "global-chain") {
          const siteType = unwrapObjectType(
            checked.bindingTypes[bindingId(body.parameters[0])],
          );
          const siteRecord =
            siteType === undefined
              ? undefined
              : recordContracts.forType(siteType);
          const epochRefField =
            siteRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(siteRecord, "chainEpochRef");
          const epochBoxType = unwrapObjectType(
            propertyType(siteType, "chainEpochRef"),
          );
          const epochBoxRecord =
            epochBoxType === undefined
              ? undefined
              : recordContracts.forType(epochBoxType);
          const epochValueField =
            epochBoxRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(epochBoxRecord, "propertyEpochTick");
          const epochField =
            siteRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(siteRecord, "chainEpoch");
          const cellField =
            siteRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(siteRecord, "chainCell");
          const cellType = unwrapObjectType(
            propertyType(siteType, "chainCell"),
          );
          const cellRecord =
            cellType === undefined
              ? undefined
              : recordContracts.forType(cellType);
          const cellValueField =
            cellRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(cellRecord, "value");
          const rootField =
            siteRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(siteRecord, "chainRoot");
          const valueField =
            siteRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(siteRecord, "chainValue");
          const first = fn.parameters[0];
          if (
            first === undefined ||
            fn.parameters.length !== 1 ||
            fn.slots[first] !== "reference" ||
            fn.returnType !== "general" ||
            siteRecord === undefined ||
            epochRefField === undefined ||
            epochBoxRecord === undefined ||
            epochValueField === undefined ||
            epochField === undefined ||
            cellField === undefined ||
            cellRecord === undefined ||
            cellValueField === undefined ||
            rootField === undefined ||
            valueField === undefined ||
            fn.environment !== undefined ||
            fn.receiverSlot !== undefined
          )
            fail("global chain binding takes a global chain cache record");
          functions[fn.id] = bindGlobalChain(
            fn,
            first,
            {
              siteRecord,
              epochRefField,
              epochBoxRecord,
              epochValueField,
              epochField,
              cellField,
              cellRecord,
              cellValueField,
              rootField,
              valueField,
            },
            span,
          );
          continue;
        }
        if (fn.parameters.length === 1) {
          const cacheType = unwrapObjectType(
            checked.bindingTypes[bindingId(body.parameters[0])],
          );
          const cacheRecord =
            cacheType === undefined
              ? undefined
              : recordContracts.forType(cacheType);
          const epochRefField =
            cacheRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(cacheRecord, "epochRef");
          const epochBoxType = unwrapObjectType(
            propertyType(cacheType, "epochRef"),
          );
          const epochBoxRecord =
            epochBoxType === undefined
              ? undefined
              : recordContracts.forType(epochBoxType);
          const epochValueField =
            epochBoxRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(epochBoxRecord, "propertyEpochTick");
          const epochField =
            cacheRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(cacheRecord, "epoch");
          const cacheCellField =
            cacheRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(cacheRecord, "cell");
          const cellType = unwrapObjectType(propertyType(cacheType, "cell"));
          const cellRecord =
            cellType === undefined
              ? undefined
              : recordContracts.forType(cellType);
          if (
            first === undefined ||
            fn.slots[first] !== "reference" ||
            fn.returnType !== "optional-reference" ||
            cacheRecord === undefined ||
            epochRefField === undefined ||
            epochBoxRecord === undefined ||
            epochValueField === undefined ||
            epochField === undefined ||
            cacheCellField === undefined ||
            fn.closureEnvironment !== undefined ||
            fn.environment !== undefined ||
            fn.receiverSlot !== undefined
          )
            fail(
              "direct global cell binding takes a global identifier cache record",
            );
          functions[fn.id] = bindGlobalCell(
            fn,
            first,
            first,
            {
              scopeRecord: 0,
              declarativeField: 0,
              objectField: 0,
              globalField: 0,
              globalRecord: 0,
              lexicalEpochField: 0,
              globalObjectField: 0,
              globalObjectRecord: 0,
              propertyEpochField: 0,
              cacheRecord,
              cacheGlobalField: 0,
              cacheLexicalEpochField: 0,
              cacheObjectEpochField: 0,
              cacheCellField,
              ...(cellRecord === undefined ? {} : { cellRecord }),
              epochBoxRecord,
              epochRefField,
              epochValueField,
              epochField,
            },
            span,
          );
          continue;
        }
        const scopeType = unwrapObjectType(
          checked.bindingTypes[bindingId(body.parameters[0])],
        );
        const cacheType = unwrapObjectType(
          checked.bindingTypes[bindingId(body.parameters[1])],
        );
        const scopeRecord =
          scopeType === undefined
            ? undefined
            : recordContracts.forType(scopeType);
        const declarativeField =
          scopeRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(scopeRecord, "declarative");
        const objectField =
          scopeRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(scopeRecord, "object");
        const globalField =
          scopeRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(scopeRecord, "global");
        const globalType = unwrapObjectType(propertyType(scopeType, "global"));
        const globalRecord =
          globalType === undefined
            ? undefined
            : recordContracts.forType(globalType);
        const lexicalEpochField =
          globalRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(globalRecord, "lexicalEpoch");
        const globalObjectField =
          globalRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(globalRecord, "objectRareSlots");
        const globalObjectType = unwrapObjectType(
          propertyType(globalType, "objectRareSlots"),
        );
        const globalObjectRecord =
          globalObjectType === undefined
            ? undefined
            : recordContracts.forType(globalObjectType);
        const propertyEpochField =
          globalObjectRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(
                globalObjectRecord,
                "internalPropertyEpoch",
              );
        const cacheRecord =
          cacheType === undefined
            ? undefined
            : recordContracts.forType(cacheType);
        const cacheGlobalField =
          cacheRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(cacheRecord, "global");
        const cacheLexicalEpochField =
          cacheRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(cacheRecord, "lexicalEpoch");
        const cacheObjectEpochField =
          cacheRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(cacheRecord, "objectEpoch");
        const cacheCellField =
          cacheRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(cacheRecord, "cell");
        const cellType = unwrapObjectType(propertyType(cacheType, "cell"));
        const cellRecord =
          cellType === undefined
            ? undefined
            : recordContracts.forType(cellType);
        if (
          first === undefined ||
          second === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "reference" ||
          fn.returnType !== "optional-reference" ||
          scopeRecord === undefined ||
          declarativeField === undefined ||
          objectField === undefined ||
          globalField === undefined ||
          globalRecord === undefined ||
          lexicalEpochField === undefined ||
          globalObjectField === undefined ||
          globalObjectRecord === undefined ||
          propertyEpochField === undefined ||
          cacheRecord === undefined ||
          cacheGlobalField === undefined ||
          cacheLexicalEpochField === undefined ||
          cacheObjectEpochField === undefined ||
          cacheCellField === undefined ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "global cell bindings take an environment scope and a global identifier cache",
          );
        functions[fn.id] = bindGlobalCell(
          fn,
          first,
          second,
          {
            scopeRecord,
            declarativeField,
            objectField,
            globalField,
            globalRecord,
            lexicalEpochField,
            globalObjectField,
            globalObjectRecord,
            propertyEpochField,
            cacheRecord,
            cacheGlobalField,
            cacheLexicalEpochField,
            cacheObjectEpochField,
            cacheCellField,
            ...(cellRecord === undefined ? {} : { cellRecord }),
          },
          span,
        );
        continue;
      }
      if (
        binding.operation === "property-load" ||
        binding.operation === "inherited-property-load" ||
        binding.operation === "property-store"
      ) {
        const store = binding.operation === "property-store";
        const siteParameter = store ? 2 : 1;
        const siteType =
          checked.bindingTypes[bindingId(body.parameters[siteParameter])];
        const siteRecord =
          siteType === undefined
            ? undefined
            : recordContracts.forType(siteType);
        const valueName = binding.field,
          siteName = binding.siteField,
          count = binding.count,
          entries = binding.entries ?? 1;
        // Read the object record layout from `site.witnessObject`
        // (`OrdinaryObject | undefined`) and the epoch record from
        // `site.epoch` so callers pass no dead witness argument.
        let record: number | undefined = undefined,
          objectTypeId: number | undefined = undefined,
          epochRecord: number | undefined = undefined,
          epochField: number | undefined = undefined;
        const site =
          siteType === undefined ? undefined : checked.types[siteType];
        if (site?.kind === "object") {
          const witness = site.properties.find(
            (property) =>
              property !== undefined && property.name === "witnessObject",
          );
          const witnessType =
            witness === undefined ? undefined : checked.types[witness.type];
          if (witness !== undefined && witnessType?.kind === "object") {
            objectTypeId = witness.type;
            record = recordContracts.forType(witness.type);
          } else if (witnessType?.kind === "union") {
            for (const member of witnessType.members) {
              if (
                member !== undefined &&
                checked.types[member]?.kind === "object"
              ) {
                objectTypeId = member;
                record = recordContracts.forType(member);
                break;
              }
            }
          }
          const epoch = site.properties.find(
            (property) => property !== undefined && property.name === "epoch",
          );
          epochRecord =
            epoch === undefined
              ? undefined
              : recordContracts.forType(epoch.type);
          epochField =
            epochRecord === undefined
              ? undefined
              : recordContracts.fieldIndex(epochRecord, "propertyEpochTick");
        }
        let spillRecord: number | undefined = undefined,
          spillField: number | undefined = undefined,
          spillOwnerRecord: number | undefined = undefined,
          spillOwnerField: number | undefined = undefined;
        if (!store && record !== undefined && objectTypeId !== undefined) {
          const objectType = checked.types[objectTypeId];
          const firstObjectTypeMember = (
            typeId: number,
          ): number | undefined => {
            const target = checked.types[typeId];
            if (target?.kind === "object") return typeId;
            if (target?.kind === "union") {
              for (const member of target.members) {
                if (
                  member !== undefined &&
                  checked.types[member]?.kind === "object"
                )
                  return member;
              }
            }
            return undefined;
          };
          const resolveSpillOn = (
            hostRecord: number,
            hostTypeId: number,
          ): { record: number; field: number } | undefined => {
            const candidateSpillField = recordContracts.fieldIndex(
              hostRecord,
              "internalValues",
            );
            const hostType = checked.types[hostTypeId];
            if (
              candidateSpillField === undefined ||
              hostType?.kind !== "object"
            )
              return undefined;
            const valuesProp = hostType.properties.find(
              (property) =>
                property !== undefined && property.name === "internalValues",
            );
            const spillTypeId =
              valuesProp === undefined
                ? undefined
                : firstObjectTypeMember(valuesProp.type);
            const candidateSpillRecord =
              spillTypeId === undefined
                ? undefined
                : recordContracts.forType(spillTypeId);
            return candidateSpillRecord === undefined
              ? undefined
              : { record: candidateSpillRecord, field: candidateSpillField };
          };
          const directSpill = resolveSpillOn(record, objectTypeId);
          if (directSpill !== undefined) {
            spillRecord = directSpill.record;
            spillField = directSpill.field;
          } else if (objectType?.kind === "object") {
            const rareField = recordContracts.fieldIndex(
              record,
              "internalRareSlots",
            );
            const rareProp = objectType.properties.find(
              (property) =>
                property !== undefined && property.name === "internalRareSlots",
            );
            const rareTypeId =
              rareProp === undefined
                ? undefined
                : firstObjectTypeMember(rareProp.type);
            const rareRecord =
              rareTypeId === undefined
                ? undefined
                : recordContracts.forType(rareTypeId);
            if (
              rareField !== undefined &&
              rareRecord !== undefined &&
              rareTypeId !== undefined
            ) {
              const rareSpill = resolveSpillOn(rareRecord, rareTypeId);
              if (rareSpill !== undefined) {
                spillOwnerRecord = rareRecord;
                spillOwnerField = rareField;
                spillRecord = rareSpill.record;
                spillField = rareSpill.field;
              }
            }
          }
        }
        const field =
            record === undefined || valueName === undefined
              ? undefined
              : recordContracts.fieldIndex(record, valueName),
          siteField =
            siteRecord === undefined || siteName === undefined
              ? undefined
              : recordContracts.fieldIndex(siteRecord, siteName);
        const parameters = store ? 3 : 2;
        const target = fn.parameters[siteParameter];
        if (
          first === undefined ||
          second === undefined ||
          target === undefined ||
          fn.parameters.length !== parameters ||
          fn.slots[first] !== "general" ||
          (store && fn.slots[second] !== "general") ||
          fn.slots[target] !== "reference" ||
          fn.returnType !== (store ? "boolean" : "general") ||
          record === undefined ||
          siteRecord === undefined ||
          field === undefined ||
          siteField === undefined ||
          count === undefined ||
          !Number.isSafeInteger(count) ||
          count < 1 ||
          !Number.isSafeInteger(entries) ||
          entries < 1 ||
          entries > (store ? 4 : 8) ||
          epochRecord === undefined ||
          epochField === undefined ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "property cache bindings take unknown values and a cache site with named object and epoch fields",
          );
        const layout = {
          record,
          field,
          count,
          siteRecord,
          siteField,
          ...(spillRecord !== undefined && spillField !== undefined
            ? {
                spillRecord,
                spillField,
                ...(spillOwnerRecord !== undefined &&
                spillOwnerField !== undefined
                  ? { spillOwnerRecord, spillOwnerField }
                  : {}),
              }
            : {}),
        };
        functions[fn.id] = store
          ? bindPropertyStore(
              fn,
              first,
              second,
              target,
              layout,
              entries,
              epochRecord,
              epochField,
              span,
            )
          : bindPropertyLoad(
              fn,
              first,
              target,
              layout,
              binding.operation === "inherited-property-load",
              entries,
              epochRecord,
              epochField,
              span,
            );
        continue;
      }
      if (
        binding.operation === "array-element" ||
        binding.operation === "array-store"
      ) {
        const store = binding.operation === "array-store";
        const third = fn.parameters[2];
        if (
          first === undefined ||
          second === undefined ||
          (store && third === undefined) ||
          fn.parameters.length !== (store ? 3 : 2) ||
          fn.slots[first] !== "Float64Array" ||
          fn.slots[second] !== "number" ||
          (store && third !== undefined && fn.slots[third] !== "number") ||
          fn.returnType !== (store ? "void" : "number") ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "array element bindings take a Float64Array, a number index, and (for stores) a number value",
          );
        functions[fn.id] =
          store && third !== undefined
            ? bindArrayStore(fn, first, second, third, span)
            : bindArrayElement(fn, first, second, span);
        continue;
      }
      if (
        binding.operation === "element-load" ||
        binding.operation === "element-store"
      ) {
        const store = binding.operation === "element-store";
        let witnessType = checked.bindingTypes[bindingId(body.parameters[0])];
        const elementsName = binding.field,
          countName = binding.siteField;
        // Accept either OrdinaryObject or ErrorRealm (extracting
        // objectPrototype's record type) as parameter 0 so call sites can
        // pass $errors directly without loading $errors.objectPrototype.
        let witness =
          witnessType === undefined ? undefined : checked.types[witnessType];
        if (
          witness?.kind === "object" &&
          elementsName !== undefined &&
          !witness.properties.some(
            (item) => item !== undefined && item.name === elementsName,
          )
        ) {
          const proto = witness.properties.find(
            (item) => item !== undefined && item.name === "objectPrototype",
          );
          if (proto !== undefined) {
            witnessType = proto.type;
            witness = checked.types[witnessType];
          }
        }
        const record =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const field =
          record === undefined || elementsName === undefined
            ? undefined
            : recordContracts.fieldIndex(record, elementsName);
        // The elements field holds `Elements | undefined`.
        const property =
          witness?.kind === "object" && elementsName !== undefined
            ? witness.properties.find(
                (item) => item !== undefined && item.name === elementsName,
              )
            : undefined;
        let elementsType: number | undefined = undefined;
        const declared =
          property === undefined ? undefined : checked.types[property.type];
        if (declared?.kind === "union") {
          for (const member of declared.members) {
            if (member === undefined) throw "element binding union invariant";
            if (checked.types[member]?.kind === "undefined") continue;
            elementsType = elementsType === undefined ? member : -1;
          }
        } else if (property !== undefined) elementsType = property.type;
        const elementsRecord =
          elementsType === undefined || elementsType < 0
            ? undefined
            : recordContracts.forType(elementsType);
        const countField =
          elementsRecord === undefined || countName === undefined
            ? undefined
            : recordContracts.fieldIndex(elementsRecord, countName);
        const third = fn.parameters[2],
          fourth = fn.parameters[3];
        if (
          first === undefined ||
          second === undefined ||
          third === undefined ||
          (store && fourth === undefined) ||
          fn.parameters.length !== (store ? 4 : 3) ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "general" ||
          fn.slots[third] !== "number" ||
          (store && fourth !== undefined && fn.slots[fourth] !== "general") ||
          fn.returnType !== (store ? "boolean" : "general") ||
          record === undefined ||
          field === undefined ||
          elementsRecord === undefined ||
          countField === undefined ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "element bindings take a record witness with an elements field, an unknown value and a number index",
          );
        const layout = {
          record,
          field,
          elementsRecord,
          countField,
          storageField: countField + 1,
        };
        functions[fn.id] =
          store && fourth !== undefined
            ? bindElementStore(fn, second, third, fourth, layout, span)
            : bindElementLoad(fn, second, third, layout, span);
        continue;
      }
      if (
        binding.operation === "general-element-load" ||
        binding.operation === "any-element-load" ||
        binding.operation === "general-element-store"
      ) {
        const store = binding.operation === "general-element-store";
        const unified = binding.operation === "any-element-load";
        let witnessType = checked.bindingTypes[bindingId(body.parameters[0])];
        const elementsName = binding.field,
          countName = binding.siteField;
        let witness =
          witnessType === undefined ? undefined : checked.types[witnessType];
        if (
          witness?.kind === "object" &&
          elementsName !== undefined &&
          !witness.properties.some(
            (item) => item !== undefined && item.name === elementsName,
          )
        ) {
          const proto = witness.properties.find(
            (item) => item !== undefined && item.name === "objectPrototype",
          );
          if (proto !== undefined) {
            witnessType = proto.type;
            witness = checked.types[witnessType];
          }
        }
        const record =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const field =
          record === undefined || elementsName === undefined
            ? undefined
            : recordContracts.fieldIndex(record, elementsName);
        const property =
          witness?.kind === "object" && elementsName !== undefined
            ? witness.properties.find(
                (item) => item !== undefined && item.name === elementsName,
              )
            : undefined;
        let elementsType: number | undefined = undefined;
        const declared =
          property === undefined ? undefined : checked.types[property.type];
        if (declared?.kind === "union") {
          for (const member of declared.members) {
            if (member === undefined) throw "general element binding invariant";
            if (checked.types[member]?.kind === "undefined") continue;
            elementsType = elementsType === undefined ? member : -1;
          }
        } else if (property !== undefined) elementsType = property.type;
        const elementsRecord =
          elementsType === undefined || elementsType < 0
            ? undefined
            : recordContracts.forType(elementsType);
        const countField =
          elementsRecord === undefined || countName === undefined
            ? undefined
            : recordContracts.fieldIndex(elementsRecord, countName);
        const tagsField =
          elementsRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(elementsRecord, "generalTags");
        const refsField =
          elementsRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(elementsRecord, "generalRefs");
        const numbersField =
          elementsRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(elementsRecord, "numbers");
        const numberCountField =
          !unified || elementsRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(elementsRecord, "numberCount");
        const third = fn.parameters[2],
          fourth = fn.parameters[3];
        if (
          first === undefined ||
          second === undefined ||
          third === undefined ||
          (store && fourth === undefined) ||
          fn.parameters.length !== (store ? 4 : 3) ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "general" ||
          fn.slots[third] !== "number" ||
          (store && fourth !== undefined && fn.slots[fourth] !== "general") ||
          fn.returnType !== (store ? "boolean" : "general") ||
          record === undefined ||
          field === undefined ||
          elementsRecord === undefined ||
          countField === undefined ||
          tagsField === undefined ||
          refsField === undefined ||
          numbersField === undefined ||
          (unified && numberCountField === undefined) ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "general element bindings take a record witness with an elements field, an unknown value and a number index",
          );
        const layout = {
          record,
          field,
          elementsRecord,
          countField,
          tagsField,
          refsField,
          numbersField,
        };
        functions[fn.id] =
          store && fourth !== undefined
            ? bindGeneralElementStore(fn, second, third, fourth, layout, span)
            : bindGeneralElementLoad(
                fn,
                second,
                third,
                layout,
                span,
                numberCountField,
              );
        continue;
      }
      if (
        binding.operation === "general-slot-load" ||
        binding.operation === "general-slot-store"
      ) {
        const store = binding.operation === "general-slot-store";
        const third = fn.parameters[2],
          fourth = fn.parameters[3],
          fifth = fn.parameters[4];
        if (
          first === undefined ||
          second === undefined ||
          third === undefined ||
          fourth === undefined ||
          (store && fifth === undefined) ||
          fn.parameters.length !== (store ? 5 : 4) ||
          fn.slots[first] !== "Uint8Array" ||
          fn.slots[second] !== "reference" ||
          fn.slots[third] !== "Float64Array" ||
          fn.slots[fourth] !== "number" ||
          (store && fifth !== undefined && fn.slots[fifth] !== "general") ||
          fn.returnType !== (store ? "boolean" : "general") ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "general slot bindings take Uint8Array tags, reference storage, Float64Array numbers, and a number index",
          );
        functions[fn.id] =
          store && fifth !== undefined
            ? bindGeneralSlotStore(
                fn,
                first,
                second,
                third,
                fourth,
                fifth,
                span,
              )
            : bindGeneralSlotLoad(fn, first, second, third, fourth, span);
        continue;
      }
      if (binding.operation === "reference-vector-new") {
        if (
          first === undefined ||
          fn.parameters.length !== 1 ||
          fn.slots[first] !== "number" ||
          fn.returnType !== "reference" ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "reference-vector-new binding takes a number capacity and returns a reference",
          );
        functions[fn.id] = bindReferenceVectorNew(fn, first, span);
        continue;
      }
      if (binding.operation === "reference-vector-copy") {
        const third = fn.parameters[2];
        if (
          first === undefined ||
          second === undefined ||
          third === undefined ||
          fn.parameters.length !== 3 ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "reference" ||
          fn.slots[third] !== "number" ||
          fn.returnType !== "void" ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "reference-vector-copy binding takes source reference, target reference, and number count",
          );
        functions[fn.id] = bindReferenceVectorCopy(
          fn,
          first,
          second,
          third,
          span,
        );
        continue;
      }
      if (binding.operation === "reference-vector-clear") {
        if (
          first === undefined ||
          second === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "number" ||
          fn.returnType !== "void" ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "reference-vector-clear binding takes a reference vector and a number index",
          );
        functions[fn.id] = bindReferenceVectorClear(fn, first, second, span);
        continue;
      }
      if (binding.operation === "element-length") {
        let witnessType = checked.bindingTypes[bindingId(body.parameters[0])];
        const elementsName = binding.field,
          lengthName = binding.siteField;
        let witness =
          witnessType === undefined ? undefined : checked.types[witnessType];
        if (
          witness?.kind === "object" &&
          elementsName !== undefined &&
          !witness.properties.some(
            (item) => item !== undefined && item.name === elementsName,
          )
        ) {
          const proto = witness.properties.find(
            (item) => item !== undefined && item.name === "objectPrototype",
          );
          if (proto !== undefined) {
            witnessType = proto.type;
            witness = checked.types[witnessType];
          }
        }
        const record =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const field =
          record === undefined || elementsName === undefined
            ? undefined
            : recordContracts.fieldIndex(record, elementsName);
        const property =
          witness?.kind === "object" && elementsName !== undefined
            ? witness.properties.find(
                (item) => item !== undefined && item.name === elementsName,
              )
            : undefined;
        let elementsType: number | undefined = undefined;
        const declared =
          property === undefined ? undefined : checked.types[property.type];
        if (declared?.kind === "union") {
          for (const member of declared.members) {
            if (member === undefined) throw "element binding union invariant";
            if (checked.types[member]?.kind === "undefined") continue;
            elementsType = elementsType === undefined ? member : -1;
          }
        } else if (property !== undefined) elementsType = property.type;
        const elementsRecord =
          elementsType === undefined || elementsType < 0
            ? undefined
            : recordContracts.forType(elementsType);
        const lengthField =
          elementsRecord === undefined || lengthName === undefined
            ? undefined
            : recordContracts.fieldIndex(elementsRecord, lengthName);
        if (
          first === undefined ||
          second === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "general" ||
          fn.returnType !== "general" ||
          record === undefined ||
          field === undefined ||
          elementsRecord === undefined ||
          lengthField === undefined ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "element-length binding takes a record witness with an elements field and an unknown value",
          );
        functions[fn.id] = bindElementLength(
          fn,
          second,
          { record, field, elementsRecord, lengthField },
          span,
        );
        continue;
      }
      if (binding.operation === "slot-read") {
        const witnessType = checked.bindingTypes[bindingId(body.parameters[0])];
        const record =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const name = binding.field,
          count = binding.count;
        const field =
          record === undefined || name === undefined
            ? undefined
            : recordContracts.fieldIndex(record, name);
        if (
          first === undefined ||
          second === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "number" ||
          record === undefined ||
          field === undefined ||
          count === undefined ||
          !Number.isSafeInteger(count) ||
          count < 1 ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "slot read bindings take a record with named consecutive slot fields and a number index",
          );
        functions[fn.id] = bindRecordOperation(
          fn,
          first,
          record,
          "slot-read",
          { start: body.node.start, end: body.node.end },
          field,
          count,
          second,
        );
        continue;
      }
      if (binding.operation === "slot-write") {
        const witnessType = checked.bindingTypes[bindingId(body.parameters[0])];
        const record =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const name = binding.field,
          count = binding.count;
        const field =
          record === undefined || name === undefined
            ? undefined
            : recordContracts.fieldIndex(record, name);
        const third = fn.parameters[2];
        if (
          first === undefined ||
          second === undefined ||
          third === undefined ||
          fn.parameters.length !== 3 ||
          fn.slots[first] !== "reference" ||
          fn.slots[second] !== "number" ||
          fn.returnType !== "void" ||
          record === undefined ||
          field === undefined ||
          count === undefined ||
          !Number.isSafeInteger(count) ||
          count < 1 ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "slot write bindings take a record with named consecutive mutable slot fields, a number index, and a value",
          );
        functions[fn.id] = bindSlotWrite(
          fn,
          first,
          record,
          field,
          count,
          second,
          third,
          { start: body.node.start, end: body.node.end },
        );
        continue;
      }
      if (binding.operation === "record-variant-new") {
        const resultType = checked.types[body.result];
        const record =
          resultType?.kind === "object"
            ? recordContracts.forType(body.result)
            : undefined;
        const layout =
          record === undefined ? undefined : recordContracts.records[record];
        const name = binding.field,
          count = binding.count;
        const firstSlot =
          record === undefined || name === undefined
            ? undefined
            : recordContracts.fieldIndex(record, name);
        if (
          record === undefined ||
          layout === undefined ||
          firstSlot === undefined ||
          count === undefined ||
          !Number.isSafeInteger(count) ||
          count < 0 ||
          firstSlot + count >= layout.fields.length ||
          fn.returnType !== "reference" ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined ||
          body.parameters.some((p) => p.initializer !== undefined)
        )
          fail(
            "record variant allocation bindings return a record with trailing general slots",
          );
        const fieldCount = firstSlot + count;
        const fieldToParam: (number | undefined)[] = [];
        const fieldTypes: ScalarType[] = [];
        for (let f = 0; f < fieldCount; f++) {
          const placed = layout.fields[f];
          if (placed === undefined) throw "record variant layout invariant";
          fieldTypes.push(placed.type);
          fieldToParam.push(undefined);
        }
        const paramByBinding = new Map<number, number>();
        const paramUsed: number[] = [];
        for (let p = 0; p < body.parameters.length; p++) {
          const param = body.parameters[p];
          const id = bindingId(param);
          if (id < 0 || paramByBinding.has(id))
            fail("record variant allocation parameter binding invariant");
          paramByBinding.set(id, p);
          paramUsed.push(0);
        }
        const fnBody = body.body;
        if (fnBody.kind !== "block" || fnBody.statements.length !== 1)
          fail(
            "record variant allocation body must return a single object literal",
          );
        const firstStmt = fnBody.statements[0];
        if (firstStmt === undefined || firstStmt.kind !== "return")
          fail(
            "record variant allocation body must return a single object literal",
          );
        const retExpr = firstStmt.expression;
        if (retExpr === undefined || retExpr.kind !== "object")
          fail(
            "record variant allocation body must return a single object literal",
          );
        for (const prop of retExpr.properties) {
          if (
            prop === undefined ||
            prop.kind === "spread" ||
            prop.computed === true ||
            prop.keyExpression !== undefined
          )
            fail(
              "record variant allocation literal must contain static named properties",
            );
          const fieldIndex = recordContracts.fieldIndex(record, prop.name);
          if (fieldIndex === undefined)
            fail(
              "record variant allocation literal property must match record field",
            );
          const val = prop.value;
          if (val.kind !== "identifier")
            fail(
              "record variant allocation literal properties must be parameters or undefined",
            );
          const refBinding = referenceBindings.get(val);
          const p =
            refBinding === undefined
              ? undefined
              : paramByBinding.get(refBinding);
          if (p !== undefined) {
            const paramSlot = fn.parameters[p];
            if (
              paramSlot === undefined ||
              fieldIndex >= fieldCount ||
              fieldToParam[fieldIndex] !== undefined ||
              paramUsed[p] !== 0 ||
              fn.slots[paramSlot] !== fieldTypes[fieldIndex]
            )
              fail(
                "record variant allocation parameter must match a unique variant field by name and type",
              );
            fieldToParam[fieldIndex] = p;
            paramUsed[p] = 1;
          } else if (refBinding !== undefined || val.name !== "undefined") {
            fail(
              "record variant allocation omitted property must initialize to undefined",
            );
          }
        }
        for (let p = 0; p < paramUsed.length; p++) {
          if (paramUsed[p] !== 1)
            fail(
              "every record variant allocation parameter must initialize a variant field",
            );
        }
        for (let f = 0; f < fieldCount; f++) {
          if (fieldToParam[f] !== undefined) continue;
          const ft = fieldTypes[f];
          if (
            ft !== "optional-reference" &&
            ft !== "general" &&
            ft !== "optional-string"
          )
            fail(
              "record variant allocation may omit only optional-reference, general, or optional-string fields",
            );
        }
        pendingVariantAllocs.push({
          fn,
          record,
          fieldCount,
          fieldTypes,
          fieldToParam,
          span: { start: body.node.start, end: body.node.end },
        });
        continue;
      }
      if (binding.operation === "shape-match") {
        const resultType = checked.types[body.result];
        let objectRecord: number | undefined = undefined;
        if (resultType?.kind === "union") {
          for (const member of resultType.members) {
            if (
              member !== undefined &&
              checked.types[member]?.kind === "object"
            ) {
              objectRecord = recordContracts.forType(member);
              break;
            }
          }
        }
        if (
          first === undefined ||
          second === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "general" ||
          fn.slots[second] !== "optional-reference" ||
          fn.returnType !== "optional-reference" ||
          objectRecord === undefined ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "shape match bindings take an unknown value and optional shape and return an optional object record",
          );
        functions[fn.id] = bindShapeMatch(fn, first, second, objectRecord, {
          start: body.node.start,
          end: body.node.end,
        });
        continue;
      }
      if (
        binding.operation === "method-dispatch" ||
        binding.operation === "call-dispatch"
      ) {
        const unwrapObjectType = (
          typeId: number | undefined,
        ): number | undefined => {
          if (typeId === undefined) return undefined;
          const current = checked.types[typeId];
          if (current?.kind === "object") return typeId;
          if (current?.kind === "union") {
            for (const member of current.members) {
              if (
                member !== undefined &&
                checked.types[member]?.kind === "object"
              )
                return member;
            }
          }
          return undefined;
        };
        const propertyType = (
          objectTypeId: number | undefined,
          name: string,
        ): number | undefined => {
          if (objectTypeId === undefined) return undefined;
          const object = checked.types[objectTypeId];
          if (object?.kind !== "object") return undefined;
          for (const property of object.properties) {
            if (property !== undefined && property.name === name)
              return property.type;
          }
          return undefined;
        };
        const isMethod = binding.operation === "method-dispatch";
        const siteType = unwrapObjectType(
          checked.bindingTypes[bindingId(body.parameters[1])],
        );
        const siteRecord =
          siteType === undefined
            ? undefined
            : recordContracts.forType(siteType);
        const epochRefField =
          siteRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(siteRecord, "dispatchEpochRef");
        const epochBoxType = unwrapObjectType(
          propertyType(siteType, "dispatchEpochRef"),
        );
        const epochBoxRecord =
          epochBoxType === undefined
            ? undefined
            : recordContracts.forType(epochBoxType);
        const epochValueField =
          epochBoxRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(epochBoxRecord, "propertyEpochTick");
        const epochField =
          siteRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(siteRecord, "dispatchEpoch");
        const witnessType = unwrapObjectType(
          propertyType(siteType, isMethod ? "dispatchWitness" : "callCallee0"),
        );
        const objectRecord =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const shape0Field =
          siteRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(siteRecord, "dispatchShape0");
        const shape1Field =
          siteRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(siteRecord, "dispatchShape1");
        const shape2Field =
          siteRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(siteRecord, "dispatchShape2");
        const shape3Field =
          siteRecord === undefined
            ? undefined
            : recordContracts.fieldIndex(siteRecord, "dispatchShape3");
        const target0Field =
          isMethod && siteRecord !== undefined
            ? recordContracts.fieldIndex(siteRecord, "dispatchTarget0")
            : undefined;
        const target1Field =
          isMethod && siteRecord !== undefined
            ? recordContracts.fieldIndex(siteRecord, "dispatchTarget1")
            : undefined;
        const target2Field =
          isMethod && siteRecord !== undefined
            ? recordContracts.fieldIndex(siteRecord, "dispatchTarget2")
            : undefined;
        const target3Field =
          isMethod && siteRecord !== undefined
            ? recordContracts.fieldIndex(siteRecord, "dispatchTarget3")
            : undefined;
        if (
          first === undefined ||
          second === undefined ||
          fn.parameters.length !== 2 ||
          fn.slots[first] !== "general" ||
          fn.slots[second] !== "reference" ||
          fn.returnType !== "number" ||
          siteRecord === undefined ||
          epochRefField === undefined ||
          epochBoxRecord === undefined ||
          epochValueField === undefined ||
          epochField === undefined ||
          objectRecord === undefined ||
          shape0Field === undefined ||
          shape1Field === undefined ||
          shape2Field === undefined ||
          shape3Field === undefined ||
          (isMethod &&
            (target0Field === undefined ||
              target1Field === undefined ||
              target2Field === undefined ||
              target3Field === undefined)) ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "shape dispatch bindings take a receiver and a dispatch site record",
          );
        functions[fn.id] = bindShapeDispatch(
          fn,
          first,
          second,
          {
            siteRecord,
            epochRefField,
            epochBoxRecord,
            epochValueField,
            epochField,
            objectRecord,
            shape0Field,
            shape1Field,
            shape2Field,
            shape3Field,
            ...(target0Field === undefined ? {} : { target0Field }),
            ...(target1Field === undefined ? {} : { target1Field }),
            ...(target2Field === undefined ? {} : { target2Field }),
            ...(target3Field === undefined ? {} : { target3Field }),
          },
          { start: body.node.start, end: body.node.end },
        );
        continue;
      }
      if (
        binding.operation === "view-slot" ||
        binding.operation === "set-view-slot"
      ) {
        const read = binding.operation === "view-slot";
        const witnessType = checked.bindingTypes[bindingId(body.parameters[0])];
        const record =
          witnessType === undefined
            ? undefined
            : recordContracts.forType(witnessType);
        const field =
          record === undefined ? undefined : recordContracts.viewSlot(record);
        if (
          first === undefined ||
          fn.slots[first] !== "reference" ||
          (read
            ? fn.parameters.length !== 1 || fn.returnType !== "general"
            : fn.parameters.length !== 2 ||
              second === undefined ||
              fn.slots[second] !== "general" ||
              fn.returnType !== "void") ||
          record === undefined ||
          field === undefined ||
          fn.closureEnvironment !== undefined ||
          fn.environment !== undefined ||
          fn.receiverSlot !== undefined
        )
          fail(
            "view slot bindings take a viewed record (and, to store, an unknown view)",
          );
        functions[fn.id] = bindRecordOperation(
          fn,
          first,
          record,
          binding.operation,
          { start: body.node.start, end: body.node.end },
          field,
        );
        continue;
      }
      const identity = binding.operation === "identity";
      const witness = body.parameters[identity ? 0 : 1];
      const resultView =
        binding.operation === "view" && fn.parameters.length === 1;
      const optionalWitness =
        (binding.operation === "test" || binding.operation === "view") &&
        !resultView &&
        second !== undefined &&
        fn.slots[second] === "optional-reference";
      if (
        first === undefined ||
        (identity
          ? fn.parameters.length !== 1 ||
            fn.slots[first] !== "optional-reference"
          : fn.slots[first] !== "general" ||
            (!resultView &&
              (second === undefined ||
                witness === undefined ||
                fn.parameters.length !== 2 ||
                (fn.slots[second] !== "reference" && !optionalWitness)))) ||
        (binding.operation === "test"
          ? fn.returnType !== "boolean"
          : binding.operation === "descriptor" || identity
            ? fn.returnType !== "number"
            : binding.operation !== "view" ||
              fn.returnType !== "optional-reference") ||
        fn.closureEnvironment !== undefined ||
        fn.environment !== undefined ||
        fn.receiverSlot !== undefined ||
        body.parameters.some((p) => p.initializer !== undefined)
      )
        fail(
          "record binding requires unknown plus a concrete witness, an optional record identity witness, or a concrete optional view result",
        );
      let selectedType =
        witness === undefined
          ? undefined
          : checked.bindingTypes[bindingId(witness)];
      if (identity || optionalWitness) {
        const optional =
          selectedType === undefined ? undefined : checked.types[selectedType];
        if (
          optional === undefined ||
          optional.kind !== "union" ||
          optional.members.length !== 2
        )
          fail(
            "record identity requires a concrete record or undefined witness",
          );
        let absent = false;
        selectedType = undefined;
        for (const member of optional.members) {
          if (member === undefined) throw "record identity type invariant";
          const type = checked.types[member];
          if (type?.kind === "undefined") absent = true;
          else if (type?.kind === "object") selectedType = member;
          else
            fail(
              "record identity requires a concrete record or undefined witness",
            );
        }
        if (!absent || selectedType === undefined)
          fail(
            "record identity requires a concrete record or undefined witness",
          );
      }
      if (resultView) {
        const result = checked.types[body.result];
        if (result?.kind === "union") {
          for (const member of result.members) {
            if (member === undefined) throw "record view type invariant";
            if (checked.types[member]?.kind === "object") {
              selectedType = member;
              break;
            }
          }
        }
      }
      const type = selectedType;
      if (type === undefined || checked.types[type]?.kind !== "object")
        fail("record binding requires a concrete object type");
      const record = recordContracts.forType(type);
      if (record === undefined)
        fail("record witness has no managed record layout");
      if (binding.operation === "view") {
        const result = checked.types[body.result];
        if (result === undefined || result.kind !== "union")
          fail("record view requires the witness type or undefined");
        let absent = false,
          present = false;
        for (const member of result.members) {
          if (member === undefined) throw "record view type invariant";
          const memberType = checked.types[member];
          if (memberType?.kind === "undefined") {
            absent = true;
            continue;
          }
          if (
            memberType?.kind !== "object" ||
            !validatedTypes.value.assignable(type, member) ||
            !validatedTypes.value.assignable(member, type) ||
            recordContracts.forType(member) !== record
          )
            fail("record view result must match the witness type and layout");
          present = true;
        }
        if (!absent || !present)
          fail("record view requires the witness type or undefined");
      }
      functions[fn.id] = bindRecordOperation(
        fn,
        first,
        record,
        binding.operation,
        { start: body.node.start, end: body.node.end },
      );
    }
    const recordVariants = new Map<number, number[]>();
    if (pendingVariantAllocs.length > 0 && recordContracts !== undefined) {
      for (const entry of pendingVariantAllocs) {
        if (entry === undefined) throw "record variant entry invariant";
        let list = recordVariants.get(entry.record);
        if (list === undefined) {
          list = [];
          recordVariants.set(entry.record, list);
        }
        if (list.indexOf(entry.fieldCount) < 0) list.push(entry.fieldCount);
      }
      for (const [, list] of recordVariants) list.sort((a, b) => a - b);
      for (const entry of pendingVariantAllocs) {
        if (entry === undefined) throw "record variant entry invariant";
        const list = recordVariants.get(entry.record);
        const variant =
          list === undefined ? -1 : list.indexOf(entry.fieldCount);
        if (variant < 0) throw "record variant index invariant";
        functions[entry.fn.id] = bindRecordVariantNew(
          entry.fn,
          entry.record,
          variant,
          entry.fieldTypes,
          entry.fieldToParam,
          entry.span,
        );
      }
    }
    for (const binding of recordTarget?.functionAddressBindings ?? []) {
      if (binding === undefined) throw "function address binding invariant";
      const stubId = targetIds[binding.function],
        targetId = targetIds[binding.target];
      const stub = stubId === undefined ? undefined : functions[stubId],
        target = targetId === undefined ? undefined : functions[targetId];
      const body = bodyByFunction[binding.function];
      if (stub === undefined || target === undefined || body === undefined)
        fail("function address binding requires included lowered functions");
      if (
        stub.import === true ||
        stub.environment !== undefined ||
        stub.closureEnvironment !== undefined ||
        stub.receiverSlot !== undefined ||
        stub.parameters.length !== 0 ||
        stub.returnType !== "number"
      )
        fail("function address binding has an invalid lowered stub");
      if (
        target.import === true ||
        target.environment !== undefined ||
        target.closureEnvironment !== undefined ||
        target.receiverSlot !== undefined
      )
        fail("function address binding target must be environment-free");
      functions[stub.id] = bindFunctionAddress(stub, target.id, binding.part, {
        start: body.node.start,
        end: body.node.end,
      });
    }
    const module: ModuleIR =
        recordContracts === undefined
          ? { functions }
          : {
              functions,
              records:
                recordTarget?.debug === true || recordVariants.size > 0
                  ? recordContracts.records.map((layout, id) => {
                      const names =
                        recordTarget?.debug === true
                          ? recordContracts.debugNames(id)
                          : undefined;
                      const variants = recordVariants.get(id);
                      if (names === undefined && variants === undefined)
                        return layout;
                      return {
                        ...layout,
                        ...(variants === undefined ? {} : { variants }),
                        ...(names === undefined ? {} : { debug: names }),
                      };
                    })
                  : recordContracts.records,
            },
      valid = verify(module);
    if (!valid.ok) {
      const block = valid.error.block,
        instruction = valid.error.instruction;
      const original = entries[valid.error.function];
      const source = checked.bindings.functions.find(
        (f) => f !== undefined && f.id === original,
      )?.node;
      const invalidFunction = functions[valid.error.function];
      const invalidBlock =
        invalidFunction === undefined
          ? undefined
          : invalidFunction.blocks.find(
              (b) => b !== undefined && b.id === block,
            );
      const operation =
        invalidBlock === undefined
          ? undefined
          : instruction === undefined
            ? invalidBlock.terminator
            : invalidBlock.instructions[instruction];
      const origin = operation === undefined ? source : operation;
      const location =
        origin === undefined
          ? ""
          : " (source " + String(origin.start) + ":" + String(origin.end) + ")";
      fail(
        valid.error.message +
          " in function " +
          String(valid.error.function) +
          " block " +
          (block === undefined ? "none" : String(block)) +
          " instruction " +
          (instruction === undefined ? "none" : String(instruction)) +
          location,
      );
    }
    const resultEntries: number[] = [];
    for (const entry of entries) {
      if (entry === undefined) fail("entry invariant");
      resultEntries.push(entry);
    }
    return {
      ok: true,
      value: {
        module,
        entries: resultEntries,
        signatureTypes: semanticWitnesses,
        recordTypes:
          recordOptions?.recordTypes === true
            ? recordContracts?.typeRecords.slice()
            : undefined,
      },
    };
  } catch (e) {
    if (e !== abort) throw e;
  }
  return fallback === undefined
    ? { ok: false, error }
    : { ok: false, error, fallback };
}
// Spill original SSA values so guard-induced block splits cannot create cross-block uses.
function cells(
  original: FunctionIR,
  captures: ReadonlyMap<number, number>,
  environment: Environment,
  parameterCount: number,
  id: number,
  signatures: readonly FunctionSignature[],
  initialization: ReadonlyMap<number, Span | undefined> | undefined,
): FunctionIR {
  const slots: ScalarType[] = [];
  for (const slot of original.slots) {
    if (slot === undefined) throw "source slot invariant";
    slots.push(slot);
  }
  const spills = new Map<number, { slot: number; type: ScalarType }>();
  for (const b of original.blocks) {
    if (b === undefined) throw "source block invariant";
    for (const op of b.instructions) {
      if (op === undefined) throw "source instruction invariant";
      const resultId = instructionResult(op);
      if (resultId !== undefined) {
        let type: ScalarType;
        switch (op.kind) {
          case "general-record-is":
          case "general-is":
            type = "boolean";
            break;
          case "error-message":
          case "general-kind":
            type = "string";
            break;
          case "general-null":
          case "general-none":
          case "general-wrap":
            type = "general";
            break;
          case "general-value":
            type = op.type;
            break;
          case "boolean-none":
          case "boolean-wrap":
            type = "optional-boolean";
            break;
          case "error-is":
          case "general-equal":
          case "record-has":
          case "boolean-value":
          case "boolean-present":
            type = "boolean";
            break;
          case "primitive-wrap":
            type = "primitive";
            break;
          case "error-new":
          case "array-buffer":
          case "primitive-reference":
            type = "reference";
            break;
          case "function-new":
            type = "reference";
            break;
          case "function-environment":
            type = "optional-reference";
            break;
          case "constant":
            type = typeof op.value === "number" ? "number" : "boolean";
            break;
          case "string-literal":
            type = "string";
            break;
          case "load": {
            const t = slots[op.slot];
            if (t === undefined) throw "slot invariant";
            type = t;
            break;
          }
          case "undefined":
          case "optional-wrap":
          case "array-read":
            type = "optional-number";
            break;
          case "optional-present":
          case "array-valid":
            type = "boolean";
            break;
          case "unary":
            type = ["!", "truthy", "is-integer"].includes(op.operator)
              ? "boolean"
              : "number";
            break;
          case "binary":
            type = ["===", "!==", "==", "!=", "<", ">", "<=", ">="].includes(
              op.operator,
            )
              ? "boolean"
              : "number";
            break;
          case "array-new":
            type = op.type;
            break;
          case "call-indirect":
          case "call": {
            const result = signatures[op.target]?.returnType;
            if (result === undefined || result === "void")
              throw "call result invariant";
            type = result;
            break;
          }
          default:
            type = "number";
            break;
        }
        spills.set(resultId, { slot: slots.length, type });
        slots.push(type);
      }
    }
  }
  const blocks: {
      id: number;
      instructions: Instruction[];
      terminator: Terminator | undefined;
    }[] = [],
    starts = new Map<number, number>();
  let next = 0,
    guarded = false;
  function block(): {
    id: number;
    instructions: Instruction[];
    terminator: Terminator | undefined;
  } {
    const typed: {
      id: number;
      instructions: Instruction[];
      terminator: Terminator | undefined;
    } = { id: blocks.length, instructions: [], terminator: undefined };
    blocks.push(typed);
    return typed;
  }
  let current = block();
  function reload(value: number, node: IRSpan): number {
    const saved = spills.get(value);
    if (saved === undefined) throw "spill invariant";
    const id = next++;
    current.instructions.push({
      kind: "load",
      id,
      slot: saved.slot,
      start: node.start,
      end: node.end,
    });
    return id;
  }
  function guard(
    cell: number,
    slot: number,
    operation: "initialize" | "read" | "write",
    node: IRSpan,
  ): void {
    const after = block();
    current.terminator = {
      kind: "cell",
      cell,
      slot,
      operation,
      consequent: after.id,
      alternate: -1,
      start: node.start,
      end: node.end,
    };
    current = after;
    guarded = true;
  }
  for (const old of original.blocks) {
    if (old === undefined) throw "source block invariant";
    if (old.id !== original.entry || starts.size !== 0) current = block();
    starts.set(old.id, current.id);
    if (old.id === original.entry)
      for (const [slot, cell] of captures) {
        if (
          initialization !== undefined &&
          original.parameters.includes(slot)
        ) {
          guard(cell, slot, "initialize", { start: 0, end: 0 });
          continue;
        }
      }
    for (const op of old.instructions) {
      if (op === undefined) throw "source instruction invariant";
      if (op.kind === "load") {
        const cell = captures.get(op.slot);
        if (cell !== undefined) guard(cell, op.slot, "read", op);
      }
      let transformed: Instruction;
      const originalId = instructionResult(op);
      const valueId = originalId === undefined ? undefined : next++;
      switch (op.kind) {
        case "function-environment":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, callee: reload(op.callee, op) };
          break;
        case "error-new":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, message: reload(op.message, op) };
          break;
        case "error-message":
        case "error-is":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, value: reload(op.value, op) };
          break;
        case "record-has":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, object: reload(op.object, op) };
          break;
        case "function-new":
          if (valueId === undefined) throw "definition invariant";
          transformed = {
            ...op,
            id: valueId,
            ...(op.environment === undefined
              ? {}
              : { environment: reload(op.environment, op) }),
          };
          break;
        case "constant":
        case "string-literal":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId };
          break;
        case "general-null":
        case "general-none":
        case "boolean-none":
        case "undefined":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId };
          break;
        case "load":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId };
          break;

        case "array-buffer":
        case "array-byte-offset":
        case "array-byte-length":
        case "array-length":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, array: reload(op.array, op) };
          break;
        case "array-valid":
          if (valueId === undefined) throw "definition invariant";
          transformed = {
            ...op,
            id: valueId,
            array: reload(op.array, op),
            index: reload(op.index, op),
          };
          break;
        case "array-read":
          if (valueId === undefined) throw "definition invariant";
          transformed = {
            ...op,
            id: valueId,
            array: reload(op.array, op),
            index: reload(op.index, op),
          };
          break;

        case "array-write":
          transformed = {
            ...op,
            array: reload(op.array, op),
            index: reload(op.index, op),
            value: reload(op.value, op),
          };
          break;
        case "array-fill":
          transformed = {
            ...op,
            array: reload(op.array, op),
            value: reload(op.value, op),
            from: reload(op.from, op),
            to: reload(op.to, op),
          };
          break;
        case "call-indirect":
          transformed = {
            ...op,
            id: valueId,
            callee: reload(op.callee, op),
            arguments: op.arguments.map((arg): number => {
              if (arg === undefined) throw "argument invariant";
              return reload(arg, op);
            }),
          };
          break;
        case "call":
          transformed = {
            ...op,
            id: valueId,
            arguments: op.arguments.map((arg): number => {
              if (arg === undefined) throw "argument invariant";
              return reload(arg, op);
            }),
            environment: "inherit",
          };
          break;
        case "store":
          transformed = { ...op, value: reload(op.value, op) };
          break;
        case "unary":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, operand: reload(op.operand, op) };
          break;
        case "general-equal":
        case "binary":
          if (valueId === undefined) throw "definition invariant";
          transformed = {
            ...op,
            id: valueId,
            left: reload(op.left, op),
            right: reload(op.right, op),
          };
          break;
        case "general-kind":
        case "general-record-is":
        case "general-is":
        case "general-wrap":
        case "general-value":
        case "primitive-wrap":
        case "primitive-reference":
        case "boolean-wrap":
        case "boolean-value":
        case "boolean-present":
        case "optional-wrap":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, value: reload(op.value, op) };
          break;
        case "optional-present":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, value: reload(op.value, op) };
          break;
        case "optional-value":
          if (valueId === undefined) throw "definition invariant";
          transformed = { ...op, id: valueId, value: reload(op.value, op) };
          break;
        case "optional-value-or":
          if (valueId === undefined) throw "definition invariant";
          transformed = {
            ...op,
            id: valueId,
            value: reload(op.value, op),
            fallback: reload(op.fallback, op),
          };
          break;

        default:
          throw "scalar entry operation invariant";
      }
      current.instructions.push(transformed);
      if (originalId !== undefined && valueId !== undefined) {
        const saved = spills.get(originalId);
        if (saved === undefined) throw "spill invariant";
        current.instructions.push({
          kind: "store",
          slot: saved.slot,
          value: valueId,
          start: op.start,
          end: op.end,
        });
      }
      if (op.kind === "store") {
        const cell = captures.get(op.slot);
        if (cell !== undefined) {
          const declaration =
            initialization === undefined
              ? undefined
              : initialization.get(op.slot);
          const operation: "initialize" | "write" =
            declaration !== undefined &&
            declaration.start === op.start &&
            declaration.end === op.end
              ? "initialize"
              : "write";
          guard(cell, op.slot, operation, op);
        }
      }
    }
    const t = old.terminator;
    if (t.kind === "branch")
      current.terminator = { ...t, condition: reload(t.condition, t) };
    else if (t.kind === "throw")
      current.terminator = { ...t, value: reload(t.value, t) };
    else if (t.kind === "return") {
      const value = t.value;
      current.terminator =
        value === undefined ? t : { ...t, value: reload(value, t) };
    } else current.terminator = t;
  }
  const failure = blocks.length;
  if (guarded) {
    const b = block();
    b.terminator = { kind: "trap", start: 0, end: 0 };
  }
  function target(id: number): number {
    const n = starts.get(id);
    if (n === undefined) throw "block remap invariant";
    return n;
  }
  const completed: Block[] = blocks.map((b): Block => {
    if (b === undefined) throw "cell block invariant";
    const t = b.terminator;
    if (t === undefined) throw "cell block invariant";
    return {
      id: b.id,
      instructions: b.instructions,
      terminator:
        t.kind === "cell"
          ? { ...t, alternate: failure }
          : t.kind === "jump"
            ? { ...t, target: target(t.target) }
            : t.kind === "branch"
              ? {
                  ...t,
                  consequent: target(t.consequent),
                  alternate: target(t.alternate),
                }
              : t,
    };
  });
  return {
    ...original,
    id,
    environment,
    slots,
    parameters: original.parameters.slice(0, parameterCount),
    entry: target(original.entry),
    blocks: completed,
  };
}

export type FactoryResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly module: ModuleIR;
        readonly initializer: number;
        readonly exports: readonly {
          readonly name: string;
          readonly function: number;
        }[];
      };
    }
  | { readonly ok: false; readonly error: string };
export function lowerClosureFactory(
  checked: CheckedClosures,
  factory: number,
  layout: EnvironmentLayout,
): FactoryResult {
  const fn = checked.bindings.functions[factory],
    body = checked.bodies.get(factory);
  const factoryBody = body?.body;
  if (
    fn === undefined ||
    body === undefined ||
    factoryBody === undefined ||
    factoryBody.kind !== "block" ||
    fn.captures.length !== 0 ||
    fn.scope !== layout.scope ||
    layout.cells.length === 0
  )
    return {
      ok: false,
      error: "factory requires one owned activation environment",
    };
  const statements = factoryBody.statements,
    last = statements[statements.length - 1];
  const returned = last?.kind === "return" ? last.expression : undefined;
  if (
    last === undefined ||
    returned === undefined ||
    returned.kind !== "object"
  )
    return {
      ok: false,
      error: "factory must end with a closure object return",
    };
  const exports: { name: string; function: number }[] = [],
    entries = [factory];
  for (const property of returned.properties) {
    if (property === undefined)
      return { ok: false, error: "missing factory property" };
    if (
      property.kind === "spread" ||
      (property.value.kind !== "arrow" &&
        property.value.kind !== "function-expression")
    )
      return {
        ok: false,
        error: "factory result properties must be inline closures",
      };
    const child = checked.bindings.functions.find(
      (f) =>
        f !== undefined && f.node === property.value && f.parent === factory,
    );
    if (child === undefined)
      return { ok: false, error: "missing checked factory member" };
    exports.push({ name: property.name, function: entries.length });
    entries.push(child.id);
  }
  const direct = directFunctions(checked);
  for (const statement of statements)
    if (statement !== undefined && statement.kind === "function") {
      const binding = checked.bindings.bindings.find(
          (b) => b !== undefined && b.node === statement,
        ),
        id = binding === undefined ? undefined : direct[binding.id];
      if (id === undefined)
        return {
          ok: false,
          error: "factory helper must be used only as a direct callee",
        };
      if (!entries.includes(id)) entries.push(id);
    }
  // Factory exports may share uncaptured module helpers with other consumers.
  // Follow direct references transitively without adding unrelated module code.
  for (let index = 0; index < entries.length; index++) {
    const owner = entries[index];
    for (const reference of checked.bindings.references) {
      if (reference === undefined) throw "factory reference invariant";
      const binding = reference.binding;
      if (
        binding === undefined ||
        checked.bindings.scopes[reference.scope]?.owner !== owner
      )
        continue;
      const target = direct[binding];
      if (target === undefined || entries.includes(target)) continue;
      const helper = checked.bindings.functions[target];
      if (
        helper !== undefined &&
        helper.parent === undefined &&
        helper.captures.length === 0
      )
        entries.push(target);
    }
  }
  function earlyReturn(input: Statement | undefined): boolean {
    if (input === undefined) throw "statement invariant";
    const node = input;
    switch (node.kind) {
      case "return": {
        const type =
          node.expression === undefined
            ? undefined
            : checked.expressions.get(node.expression);
        return (
          node.expression !== undefined &&
          (type === undefined || checked.types[type]?.kind !== "undefined")
        );
      }
      case "block":
        return node.statements.some(earlyReturn);
      case "if":
        return (
          earlyReturn(node.consequent) ||
          (node.alternate !== undefined && earlyReturn(node.alternate))
        );
      case "switch":
        return node.clauses.some(
          (c) => c !== undefined && c.statements.some(earlyReturn),
        );
      case "label":
      case "do-while":
      case "while":
      case "for-of":
      case "for-in":
      case "for-in-assignment":
      case "for":
        return earlyReturn(node.body);
      default:
        return false;
    }
  }
  const prefix = statements.slice(0, -1);
  if (prefix.some(earlyReturn))
    return { ok: false, error: "factory initializer cannot return early" };
  for (const cell of layout.cells) {
    if (cell === undefined) return { ok: false, error: "missing factory cell" };
    const binding = checked.bindings.bindings[cell.binding];
    if (
      binding === undefined ||
      binding.owner !== factory ||
      binding.scope !== fn.scope
    )
      return { ok: false, error: "factory layout contains unrelated cells" };
  }
  const exhaustiveSwitches = new Set(checked.exhaustiveSwitches);
  const expressions = createKeyIndex<Expression, number>(syntaxHash);
  checked.expressions.forEach((type, expression) =>
    expressions.set(expression, type),
  );
  const booleanType = checked.types.findIndex(
    (t) => t !== undefined && t.kind === "boolean",
  );
  function status(value: boolean, node: Span): Expression {
    const expression: Expression = {
      kind: "boolean",
      value,
      start: node.start,
      end: node.end,
    };
    expressions.set(expression, booleanType);
    return expression;
  }
  function project(input: Statement | undefined): Statement {
    if (input === undefined) throw "statement invariant";
    const node = input;
    switch (node.kind) {
      case "return": {
        const projected: Statement[] = [];
        if (node.expression !== undefined)
          projected.push({
            kind: "expression",
            expression: node.expression,
            start: node.start,
            end: node.end,
          });
        projected.push({
          kind: "return",
          expression: status(false, node),
          start: node.start,
          end: node.end,
        });
        return {
          kind: "block",
          statements: projected,
          start: node.start,
          end: node.end,
        };
      }
      case "block":
        return { ...node, statements: node.statements.map(project) };
      case "if":
        return {
          ...node,
          consequent: project(node.consequent),
          alternate:
            node.alternate === undefined ? undefined : project(node.alternate),
        };
      case "switch": {
        const mapped: Statement = {
          ...node,
          clauses: node.clauses.map((c) => {
            if (c === undefined) throw "switch clause invariant";
            return { ...c, statements: c.statements.map(project) };
          }),
        };
        if (exhaustiveSwitches.has(node)) exhaustiveSwitches.add(mapped);
        return mapped;
      }
      case "label":
      case "do-while":
        return { ...node, body: project(node.body) };
      case "while":
        return { ...node, body: project(node.body) };
      case "for-of":
      case "for-in":
      case "for-in-assignment":
        return { ...node, body: project(node.body) };
      case "for":
        return { ...node, body: project(node.body) };

      default:
        return node;
    }
  }
  const projectedStatements: Statement[] = [];
  for (const statement of prefix) projectedStatements.push(project(statement));
  projectedStatements.push({
    kind: "return",
    expression: status(true, last),
    start: last.start,
    end: last.end,
  });
  const result = lowerEntries(
    { ...checked, expressions, exhaustiveSwitches },
    entries,
    layout,
    {
      function: factory,
      body: {
        kind: "block",
        statements: projectedStatements,
        start: factoryBody.start,
        end: factoryBody.end,
      },
    },
  );
  return result.ok
    ? {
        ok: true,
        value: { module: result.value.module, initializer: 0, exports },
      }
    : result;
}
export { planScalarClosures } from "./planning.ts";
export {
  collectRuntimeRequirements,
  type RuntimeRequirements,
} from "./runtime-requirements.ts";
