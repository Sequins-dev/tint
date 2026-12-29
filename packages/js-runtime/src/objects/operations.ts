import type { WeakData } from "./weak-storage.ts";
import type { WebEventSlots } from "./web-events.ts";
import type {
  WebHeadersIteratorState,
  WebHeadersState,
} from "./web-headers.ts";
import type {
  URLState,
  ParametersState,
  ParametersIteratorState,
} from "./url-intrinsics.ts";
import { hashString } from "@tint/foundation/collections/key-index";
import { setPendingErrorMessage } from "../environments/records/index.ts";
import { canonicalNumericIndex } from "./integer-index.ts";
import type { ShadowRealmHost } from "./shadow-realm.ts";
import type { SegmenterState } from "./segmenter-state.ts";
import type { RelativeTimeFormatter } from "./relative-time.ts";
import type { DecimalNumberFormatter } from "./decimal-number-format.ts";
import type { PluralFormatter } from "./plural-format.ts";
import type { DisposalStack } from "../disposal/index.ts";
import type { LocaleData } from "./locale-id.ts";
import type { CollatorData } from "./collator.ts";
import type { ListFormatter } from "./list-format.ts";
import type { BigIntValue } from "./bigints.ts";
import type { TemporalZonedDateTime } from "./temporal-zoned-date-time.ts";
import type {
  ISODateTime,
  ISOTime,
} from "@tint/foundation/chrono/iso-date-time";
import type { Duration } from "@tint/foundation/chrono/temporal-duration";
import type { GregorianDate } from "@tint/foundation/chrono/gregorian-calendar";
import type { TextDecoderState } from "@tint/foundation/text/text-encoding";
import type { ScriptMap, ScriptMapCursor } from "./collection-data.ts";
import type { TypedArrayData } from "./typed-array-data.ts";
import type { RegExpIteratorData } from "./regexp-iterator.ts";
import type { DataViewData } from "./data-view.ts";
import type { ByteStorage } from "../bytes/index.ts";
import type { SharedBlockStorage } from "../bytes/shared.ts";
import type { ErrorRealm } from "./errors.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import type { ObjectShapeContract } from "./property-contracts.ts";
import type { RegExpData } from "./regexp-data.ts";
import type { PromiseRecord } from "../promises/index.ts";
import type { ScriptExecutionContext, ScriptOrigin } from "./jobs.ts";
import type {
  AsyncGeneratorRecord,
  AsyncGeneratorHooks,
  IteratorRecord,
  GeneratorRecord,
} from "../iterators/index.ts";
import type { PrivateElement } from "./private-elements.ts";
import {
  applyDescriptor,
  emptyUpdate,
  valueField,
  writableField,
  enumerableField,
  configurableField,
  type Descriptor,
  type DescriptorUpdate,
} from "../descriptors/index.ts";
import {
  arrayElementCount,
  arrayElementDescriptor,
  arrayLengthDescriptor,
  packedElementUpdate,
  readArrayElement,
  truncateArrayElements,
  writeArrayElement,
  type ArrayElements,
} from "./array-elements.ts";
/** Compiler-owned suspension work; never exposed as a JavaScript property. */
export interface NativeAwaitOperation<Value> {
  readonly subscribe: (
    fulfilled: (value: Value) => void,
    rejected: (error: Value) => void,
  ) => void;
}
export interface PropertyWriteContract<Key, Value> {
  readonly schemas: readonly ObjectShapeContract[];
  readonly beforeDefine: (
    key: Key,
    descriptor: Descriptor<Value>,
    writesValue: boolean,
  ) => void;
  readonly beforeSetValue?: (key: Key, value: Value) => void;
  readonly beforeElementWrite?: (value: Value) => void;
  readonly canDelete: (key: Key) => boolean;
}
/** Linked 16-slot spill chunk for fast-mode own properties past propertySlots.
 * `next` is first (offset 8) followed by 16 consecutive general value slots so
 * generated property-load instructions can walk chunks and index slots inline. */
export interface PropertySpill<Value> {
  next: PropertySpill<Value> | undefined;
  v0: Value | undefined;
  v1: Value | undefined;
  v2: Value | undefined;
  v3: Value | undefined;
  v4: Value | undefined;
  v5: Value | undefined;
  v6: Value | undefined;
  v7: Value | undefined;
  v8: Value | undefined;
  v9: Value | undefined;
  v10: Value | undefined;
  v11: Value | undefined;
  v12: Value | undefined;
  v13: Value | undefined;
  v14: Value | undefined;
  v15: Value | undefined;
}
/** Packed boolean flags stored in the low 9 bits of `OrdinaryObject.internalFlags`
 * (bits 0..8), inline general-slot capacity deficit `8 - capacity` in bits 9..12,
 * and an optional host handle tag in bits 13..31 (0 when absent), preserved across
 * all bitwise flag updates. */
export const objectFlagExtensible = 1;
export const objectFlagDictionary = 2;
export const objectFlagUsedAsPrototype = 4;
export const objectFlagArrayData = 8;
export const objectFlagContracted = 16;
/** Set on global objects whose own property cells are cached by `GlobalChainCache`:
 * bumps `propertyEpoch` on structural changes (add/delete/accessor/prototype)
 * without bumping on in-place writable data overwrites. */
export const objectFlagGlobalStructure = 32;
/** Set on objects cached by non-enrolling parameter contract validation. */
export const objectFlagContractObserved = 64;
/** Set on objects reached as descendants during non-enrolling validation so
 * mutating them bumps `contractObservationEpoch` and invalidates ancestors. */
export const objectFlagContractObservedChild = 128;
/** Set on transparent per-reference contract views (Option 3 provenance). */
export const objectFlagContractView = 256;
/** Set on Promise instances so `internalPromiseData` distinguishes Promises from
 * resolving functions that reuse the same direct slot for their target record. */
export const objectFlagPromise = 8192;
/** Inline general-slot capacity encoding in bits 9..12 of `internalFlags`.
 * Stores `deficit = 8 - capacity` (0..8), so 0 is the canonical 8-slot layout
 * and existing `internalFlags` literals stay valid with capacity 8. */
export const objectInlineCapacityShift: number = 9;
export const objectInlineCapacityMask: number = 15 << objectInlineCapacityShift;
export function objectInlineCapacityFlags(capacity: number): number {
  return (8 - capacity) << objectInlineCapacityShift;
}
export function objectInlineCapacity<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): number {
  return 8 - ((object.internalFlags >>> objectInlineCapacityShift) & 15);
}

export interface ContractViewData<Key, Value> {
  readonly target: OrdinaryObject<Key, Value>;
  readonly schema: ObjectShapeContract;
}

export function unwrapContractView<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): OrdinaryObject<Key, Value> {
  if ((object.internalFlags & objectFlagContractView) === 0) return object;
  return (
    object.internalRareSlots?.internalColdSlots?.internalContractView?.target ??
    object
  );
}
export const contractObservationEpoch = { value: 1 };
export const objectFlagsPackedArray =
  objectFlagExtensible | objectFlagDictionary | objectFlagArrayData;
/** Packed array flags for fast-mode arrays that also carry inline named properties (e.g. RegExp match arrays). */
export const objectFlagsPackedArrayFast =
  objectFlagExtensible | objectFlagArrayData;
/** Packed array flags for 0-inline-slot size-class array allocations (80 B). */
export const objectFlagsPackedArray0: number =
  objectFlagsPackedArray | ((8 - 0) << objectInlineCapacityShift);

/** Internal object state with optional runtime capabilities. Keys must be canonical;
 * values and callable handles belong to the embedding runtime. Mutate through this module. */
export interface OrdinaryObject<Key, Value> {
  /** Fast mode (objectFlagDictionary clear): the shared shape of the own
   * properties, whose values are internalValue0..7 and internalValues in
   * key order; undefined while the object has none and its prototype has no
   * root shape yet. Dictionary mode: undefined, except packed arrays with no
   * expando properties may carry their prototype's shared empty-array shape
   * for inherited method caches. It is the first field, so a
   * generated cache compares the first word of any object record: no other
   * record a JavaScript value can hold has a shape in that word. */
  internalShape: OrdinaryPropertyShape<Key, Value> | undefined;
  /** Packed boolean flags: bit 1 = extensible, bit 2 = internalDictionary,
   * bit 4 = internalUsedAsPrototype, bit 8 = internalArrayData. */
  internalFlags: number;
  /** Packed own elements; present only on array exotic objects until a
   * property operation requires ordinary descriptors for their indices. */
  internalArrayElements: ArrayElements<Key, Value> | undefined;
  /** Lazily allocated side record for rarely-present ordinary-object,
   * dictionary, prototype, callable, and exotic internal slots. Undefined on
   * plain fast-mode instances and packed arrays. */
  internalRareSlots: OrdinaryRareSlots<Key, Value> | undefined;
  /** Direct Promise state (when `objectFlagPromise` is set) or Promise
   * resolving-function target record (when `objectFlagPromise` is clear). */
  internalPromiseData: PromiseRecord<unknown> | undefined;
  /** Fast-mode values of the shape's first propertySlots keys, in place so
   * generated caches load and store them at a computed offset. Undefined
   * (no value) past the shape's keys; a present JavaScript undefined is
   * the shape's undefinedValue. */
  internalValue0: Value | undefined;
  internalValue1: Value | undefined;
  internalValue2: Value | undefined;
  internalValue3: Value | undefined;
  internalValue4: Value | undefined;
  internalValue5: Value | undefined;
  internalValue6: Value | undefined;
  internalValue7: Value | undefined;
}
/** Infrequently used generic internal slots, allocated lazily behind
 * `OrdinaryRareSlots.internalColdSlots` so functions and promises stay compact. */
export interface OrdinaryColdSlots<Key, Value> {
  /** Per-capacity root shapes (`0..7`) for size-classed children whose
   * [[Prototype]] is this object; allocated lazily when a child uses a
   * capacity below 8. */
  internalChildShapes:
    (OrdinaryPropertyShape<Key, Value> | undefined)[] | undefined;
  /** Remaining constructor warmup allocations for prototype-based slack
   * tracking (`createPrototypeInstance`); starts at 8 and settles at 0. */
  internalSlackCount: number;
  /** Settled inline-slot capacity (`0..8`) for instances constructed with this
   * object as `[[Prototype]]`, or `-1` while slack tracking is still active. */
  internalSettledCapacity: number;
  /** Maximum own key count observed across warmup samples on this prototype. */
  internalSlackMaxKeys: number;
  /** Most recently allocated warmup instance for this prototype (cleared once settled). */
  internalSlackSample: OrdinaryObject<Key, Value> | undefined;
  internalImmutablePrototype: boolean;
  /** Presence of [[ParameterMap]], including unmapped arguments objects. */
  internalArgumentsData: boolean;
  internalPrivateElements: PrivateElement<Value>[] | undefined;
  /** Compiler/runtime-owned call steps. Each step owns and restores its context
   * before returning a transfer; JavaScript return values never select a step. */
  internalTailDispatch: ObjectTailDispatch<Key, Value> | undefined;
  internalBoundTarget: OrdinaryObject<Key, Value> | undefined;
  /** Definition-time [[HomeObject]] for super; independent of call receiver. */
  internalHomeObject: OrdinaryObject<Key, Value> | undefined;
  /** Shared shape for packed array instances with this prototype and no
   * expando properties, kept distinct from internalChildShape so numeric/length
   * sites never conflate plain objects with packed arrays. */
  internalArrayChildShape: OrdinaryPropertyShape<Key, Value> | undefined;
  /** Host-owned timer slot (> 0 active slot, < 0 negated public timer ID after close/fire, 0 none). */
  internalTimerId: number;
  /** Host-owned state retained on a fired/closed timeout handle for refresh/unref. */
  internalFiredTimer: FiredTimerData<Key, Value> | undefined;
  internalPropertyContract: PropertyWriteContract<Key, Value> | undefined;
  internalContractView: ContractViewData<Key, Value> | undefined;
  /** Packed elements retained read-only after attaching a property contract.
   * Moving elements out of `internalArrayElements` forces every inline element
   * store to miss to the contract-checked path while preserving O(1) reads and
   * avoiding eager Map allocation until the first mutation. */
  internalContractedElements: ArrayElements<Key, Value> | undefined;
  /** Epoch at which `internalValidatedSchema0/1` were confirmed valid. */
  internalValidatedEpoch: number;
  internalValidatedSchema0: number;
  internalValidatedSchema1: number;
  internalDataAliases: Map<Key, DataAlias<Value>> | undefined;
}
/** Generic internal slots present only on specialized ordinary objects.
 * Allocated lazily via ensureRareSlots so plain instances stay compact. */
export interface OrdinaryRareSlots<Key, Value> {
  /** Dictionary-mode own properties. In fast mode, allocated lazily only for
   * accessor keys' descriptors (data values live in the shape's slots). */
  properties: Map<Key, Descriptor<Value>> | undefined;
  /** Root of the shared shapes of objects whose [[Prototype]] is this
   * object, so equal shapes also imply the same prototype. */
  internalChildShape: OrdinaryPropertyShape<Key, Value> | undefined;
  /** Internal [[Call]], never a named/inherited JavaScript property. */
  readonly internalCall: ObjectCall<Value> | undefined;
  readonly internalTailInvoke:
    | ((
        target: OrdinaryObject<Key, Value>,
        receiver: Value,
        arguments_: readonly Value[],
      ) => ObjectCallDispatch<Key, Value>)
    | undefined;
  readonly internalConstruct: ObjectConstruct<Value> | undefined;
  readonly internalMethods: ObjectInternalMethods<Key, Value> | undefined;
  /** Lazily allocated side record for rarely-present builtin and exotic
   * internal slots. Undefined on ordinary objects; read via exoticSlots and
   * initialized via ensureExoticSlots. */
  internalExoticSlots: ExoticObjectSlots | undefined;
  /** Built-in [[InitialName]], independent of the mutable public name property. */
  internalInitialName: string | undefined;
  /** Lazy numeric-key view of own descriptor storage. Null is an empty view. */
  internalIndexedProperties: IndexedPropertyLayout<Value> | null | undefined;
  readonly internalExecutionContext: ObjectExecutionContext<Value> | undefined;
  /** Lazily allocated cold generic slots (slack tracking, private elements,
   * bound target, home object, timers, contracts, data aliases, etc.). */
  internalColdSlots: OrdinaryColdSlots<Key, Value> | undefined;
  /** Bumped whenever a key is added or deleted or a stored descriptor is
   * replaced on an object with rare slots (dictionary objects, prototypes,
   * functions, globals). */
  internalPropertyEpoch: number;
  /** Fast-mode values of the shape's keys past inline capacity, in linked
   * 16-slot chunks. */
  internalValues: PropertySpill<Value> | undefined;
  /** Fast register-call entry for callable objects. */
  internalRegisterCall: ObjectRegisterEntry<Value> | undefined;
  /** [[Prototype]] for unshaped or dictionary-mode objects (`internalShape === undefined`). */
  prototype: OrdinaryObject<Key, Value> | undefined;
  /** True when this record is shared read-only across multiple objects;
   * `ensureRareSlots` clones it on the first mutation. */
  readonly internalShared: boolean;
}
export interface FiredTimerData<Key, Value> {
  fn: OrdinaryObject<Key, Value> | undefined;
  delay: number;
  parameters: readonly Value[];
  context: { readonly value: unknown } | undefined;
  unreffed: boolean;
}
/** Internal slots present only on specific builtin, exotic, error or host
 * objects. Kept out of OrdinaryObject so ordinary instances stay compact. */
export interface ExoticObjectSlots {
  internalSourceText: string | undefined;
  internalAwaitOperation: NativeAwaitOperation<unknown> | undefined;
  /** Agent-unique identity for weak-collection indexing, 0 until first needed.
   * A number, so indexes keyed by it never retain the object. */
  internalIdentity: number;
  internalGeneratorData: GeneratorRecord<unknown> | undefined;
  internalAsyncGeneratorData:
    | {
        readonly record: AsyncGeneratorRecord<unknown>;
        readonly hooks: AsyncGeneratorHooks<unknown>;
        readonly context: ScriptExecutionContext;
      }
    | undefined;
  internalArrayIteratorData:
    | {
        iterated: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
        index: number;
        readonly kind: "key" | "value" | "entry";
      }
    | undefined;
  /** Frozen primitive JSON text; presence is the non-proxy-forwarding raw JSON brand. */
  internalRawJSON: string | undefined;
  internalTextEncoder: boolean;
  internalWebEvents: WebEventSlots | undefined;
  internalHeaders: WebHeadersState | undefined;
  internalHeadersIterator: WebHeadersIteratorState | undefined;
  internalURL: URLState | undefined;
  internalURLParameters: ParametersState | undefined;
  internalURLParametersIterator: ParametersIteratorState | undefined;
  internalTextDecoder: TextDecoderState | undefined;
  internalModuleSourceClassName: string | undefined;
  internalShadowRealm: ShadowRealmHost | undefined;
  /** Presence of [[ErrorData]], independent of the object's prototype chain. */
  internalErrorData: boolean;
  /** Creation-time logical stack, independent of the public stack property. */
  internalErrorStack: string | undefined;
  /** Whether a VM displayErrors location header has already been prepended. */
  internalErrorDecorated: boolean;
  /** VM script origin where this error was constructed, if any. */
  internalErrorOrigin: ScriptOrigin | undefined;
  /** 1-based raw source line of the throw/error site within internalErrorOrigin (0 if unknown). */
  internalErrorThrowLine: number;
  /** 1-based raw source column of the throw/error site within internalErrorOrigin (0 if unknown). */
  internalErrorThrowColumn: number;
  /** Typed error operations supplied by a mixed-program boundary adapter. */
  internalTypedErrorAccess: ((operation: string) => unknown) | undefined;
  internalDisposableStack: DisposalStack<unknown> | undefined;
  internalAsyncDisposableStack: DisposalStack<unknown> | undefined;
  internalTemporalPlainYearMonth: GregorianDate | undefined;
  internalTemporalPlainMonthDay: GregorianDate | undefined;
  internalTemporalPlainDate: GregorianDate | undefined;
  internalTemporalDuration: Duration | undefined;
  internalTemporalPlainTime: ISOTime | undefined;
  internalTemporalPlainDateTime: ISODateTime | undefined;
  internalTemporalZonedDateTime: TemporalZonedDateTime | undefined;
  internalTemporalCalendar: string | undefined;
  internalTemporalInstant: BigIntValue | undefined;
  internalLocaleData: LocaleData | undefined;
  internalListFormatData: ListFormatter | undefined;
  /** Intl.Segmenter, Segments and Segment Iterator slots, tagged by kind. */
  internalSegmenterData: SegmenterState | undefined;
  internalCollatorData: CollatorData | undefined;
  internalPluralRulesData: PluralFormatter | undefined;
  /** DateTimeFormat or DurationFormat formatter record, read only through the
   * checked views in intl-format-views.ts; undefined for every other object. */
  internalIntlFormatData: unknown;
  internalRelativeTimeData: RelativeTimeFormatter | undefined;
  internalNumberFormatData: DecimalNumberFormatter | undefined;
  /** [[DateValue]] is present even for an invalid (NaN) Date. */
  internalDateValue: number | undefined;
  /** Host-only [[IsHTMLDDA]]; neither inherited nor forwarded through proxies. */
  internalIsHTMLDDA: boolean;
  internalRegExpData: RegExpData | undefined;
  internalArrayBufferData: ByteStorage | undefined;
  internalSharedArrayBufferData: SharedBlockStorage | undefined;
  internalArrayBufferView: boolean;
  /** Marked via `worker_threads.markAsUntransferable`. */
  internalUntransferable: boolean;
  /** Marked via `worker_threads.markAsUncloneable`. */
  internalUncloneable: boolean;
  internalDataViewData: DataViewData | undefined;
  internalTypedArrayData: TypedArrayData | undefined;
  internalProxyData: ProxyState<ScriptPropertyKey, unknown> | undefined;
  internalSetData: ScriptMap | undefined;
  internalSetIteratorData:
    | {
        readonly cursor: ScriptMapCursor;
        readonly entries: boolean;
      }
    | undefined;
  internalMapData: ScriptMap | undefined;
  internalWeakData: WeakData | undefined;
  internalMapIteratorData:
    | {
        readonly cursor: ScriptMapCursor;
        readonly kind: "key" | "value" | "entry";
      }
    | undefined;
  internalSyncIteratorData: IteratorRecord<unknown> | undefined;
  /** Separate [[Iterated]] brand from async-from-sync wrappers. */
  internalWrappedIteratorData: IteratorRecord<unknown> | undefined;
  internalIteratorHelperData:
    | {
        readonly generator: GeneratorRecord<unknown>;
        readonly close: () => void;
      }
    | undefined;
  internalRegExpIteratorData: RegExpIteratorData | undefined;
  internalStringIteratorData:
    { text: string | undefined; index: number } | undefined;
  internalPrimitiveData:
    | {
        readonly kind: "number" | "boolean" | "string" | "symbol" | "bigint";
        readonly value: unknown;
      }
    | undefined;
}
export interface ProxyState<Key, Value> {
  target: OrdinaryObject<Key, Value> | undefined;
  handler: OrdinaryObject<Key, Value> | undefined;
}
export type PropertyDefinitionResult = "accepted" | "rejected" | "invalid";
/** Internal exotic definition capability. Implementations delegate ordinary
 * descriptor work to ordinaryDefineOwnProperty to avoid recursive dispatch. */
export type ObjectDefineOwnProperty<Key, Value> = (
  object: OrdinaryObject<Key, Value>,
  key: Key,
  update: DescriptorUpdate<Value>,
  hooks: ObjectHooks<Value>,
) => PropertyDefinitionResult;
/** Optional internal-method overrides. Missing entries retain ordinary semantics;
 * traps own their invariants and may propagate arbitrary abrupt completions. */
export interface ObjectInternalMethods<Key, Value> {
  readonly getOwnProperty?: (
    object: OrdinaryObject<Key, Value>,
    key: Key,
  ) => Descriptor<Value> | undefined;
  readonly defineOwnProperty?: ObjectDefineOwnProperty<Key, Value>;
  readonly deleteProperty?: (
    object: OrdinaryObject<Key, Value>,
    key: Key,
  ) => boolean;
  readonly hasProperty?: (
    object: OrdinaryObject<Key, Value>,
    key: Key,
  ) => boolean;
  readonly get?: (
    object: OrdinaryObject<Key, Value>,
    key: Key,
    receiver: Value,
    hooks: ObjectHooks<Value>,
  ) => Value;
  readonly set?: (
    object: OrdinaryObject<Key, Value>,
    key: Key,
    value: Value,
    receiver: Receiver<Key, Value>,
    hooks: ObjectHooks<Value>,
  ) => boolean;
  readonly ownKeys?: (object: OrdinaryObject<Key, Value>) => Key[];
  readonly getPrototype?: (
    object: OrdinaryObject<Key, Value>,
  ) => OrdinaryObject<Key, Value> | undefined;
  readonly setPrototype?: (
    object: OrdinaryObject<Key, Value>,
    prototype: OrdinaryObject<Key, Value> | undefined,
  ) => boolean;
  readonly isExtensible?: (object: OrdinaryObject<Key, Value>) => boolean;
  readonly preventExtensions?: (object: OrdinaryObject<Key, Value>) => boolean;
  /** The typed (native) record a record view presents (record-views.ts). */
  readonly typedRecord?: () => unknown;
  /** The same view when it never changes, so hot typed callers read it
   * without calling `typedRecord`. */
  readonly typedView?: TypedRecordView;
  /** Bitmask of writable fields for record views with <= 32 fields. */
  readonly recordViewWritableMask?: number;
  /** Direct field write hook for record views (avoids per-view closure). */
  readonly recordViewWrite?: (field: number, value: Value) => void;
  /** Direct field access for typed RecordView objects (record-views.ts). */
  readonly recordViewAccess?: {
    readonly keys: readonly string[];
    readonly read: (field: number) => Value;
  };
  /** True when none of `recordViewAccess.keys` is `"toJSON"`. */
  readonly recordViewNoToJSON?: boolean;
  /** True when none of `recordViewAccess.keys` is an integer array index. */
  readonly recordViewNoIntegerKeys?: boolean;
  /** Direct indexed access for typed NativeListView objects (native-views.ts). */
  readonly nativeListAccess?: {
    readonly length: () => number;
    readonly has: (index: number) => boolean;
    readonly read: (index: number) => Value;
  };
}
export interface TypedRecordView {
  readonly value: unknown;
}
/** Internal parameter access, never user-visible accessor functions. Callbacks
 * must not execute user code; descriptor changes can disconnect this alias. */
export interface DataAlias<Value> {
  readonly get: () => Value;
  readonly set: (value: Value) => void;
}
/** Embedding-owned dynamic context, independent of mutable JavaScript properties.
 * run must restore the previous context on both normal and abrupt completion. */
export interface ObjectExecutionContext<Value> {
  /** Script contexts expose their realm without entering it or invoking code. */
  readonly getRealm?: () => ErrorRealm;
  readonly run: (action: () => Value) => Value;
  /** Zero-closure fast path for `callObjectCore` / `callObjectValueOrThrow`. */
  readonly call?: (
    implementation: ObjectCall<Value>,
    receiver: Value,
    arguments_: readonly Value[],
  ) => Value;
  /** Zero-closure fast path for `constructObjectCore`. */
  readonly construct?: (
    implementation: ObjectConstruct<Value>,
    arguments_: readonly Value[],
    newTarget: Value,
  ) => Value;
}
export type ObjectConstruct<Value> = (
  arguments_: readonly Value[],
  newTarget: Value,
) => Value;
export type ObjectCall<Value> = (
  receiver: Value,
  arguments_: readonly Value[],
) => Value;
export type ObjectScriptCall<Value> = (
  callee: Value,
  receiver: Value,
  newTarget: Value,
  arguments_: readonly Value[] | undefined,
) => Value;
export type ObjectRegisterCall<Value> = (
  callee: Value,
  receiver: Value,
  newTarget: Value,
  count: number,
  first: Value,
  second: Value,
) => Value;
export type ObjectWideRegisterCall<Value> = (
  callee: Value,
  receiver: Value,
  newTarget: Value,
  count: number,
  first: Value,
  second: Value,
  third: Value,
  fourth: Value,
  fifth: Value,
  sixth: Value,
) => Value;
export interface ObjectRegisterCold<Value> {
  /** Stack-trace name and caller policy (SourceCallerPolicy) of the source
   * function, for native activation records naming it as their callee. */
  readonly traceName: string;
  readonly callerPolicy: string;
  /** Non-zero when the body is a pure forwarding constructor such as
   * `function() { this.initialize.apply(this, arguments); }` (tag 1). */
  forwardingTag: number;
  readonly invoke: ObjectRegisterCall<Value> | undefined;
  readonly invokeWide: ObjectWideRegisterCall<Value> | undefined;
  /** Whether a call keeps its caller's Script or module (typed exports): any
   * active context of the callee's realm runs `invoke` as is, and a call from
   * another realm takes the list path, which enters the callee's realm. */
  readonly keepsCallerScript: boolean;
  /** Optional list-call entry receiving `callee` directly so source functions
   * and builtin resolving functions can avoid per-instance wrapper closures. */
  readonly listInvoke:
    | ((
        receiver: Value,
        arguments_: readonly Value[],
        callee: unknown,
        newTarget: Value,
      ) => Value)
    | undefined;
  /** Optional agent-level list dispatcher for `scriptInvoke`, avoiding a
   * per-function bridge closure when `listInvoke` is omitted. */
  readonly listScript?:
    | ((
        entry: ObjectScriptCall<Value>,
        callee: unknown,
        receiver: Value,
        newTarget: Value,
        args: readonly Value[],
      ) => Value)
    | undefined;
  /** Optional register-call `[[Construct]]` entry for builtin constructors
   * (e.g. `Promise`) called with 0–2 positional arguments. */
  readonly constructInvoke:
    | ((
        callee: Value,
        newTarget: Value,
        count: number,
        first: Value,
        second: Value,
      ) => Value)
    | undefined;
}
export interface ObjectRegisterEntry<Value> {
  /** Hot dispatch fields first (offsets 8, 16, 24 — cache line 0) so native
   * `script-entry` loads `context` and `scriptInvoke` with one `ldp`. */
  readonly context: ScriptExecutionContext;
  readonly scriptInvoke: ObjectScriptCall<Value> | undefined;
  /** Whether its [[Construct]] is the ordinary one of a base source
   * function (OrdinaryCreateFromConstructor, then the body). */
  readonly constructible: boolean;
  /** True for arrow functions with <= 1 parameter and no rest parameter,
   * which can never observe a 2nd argument. */
  readonly ignoresSecondArg: boolean;
  /** Shared cold/builtin metadata so capturing source functions only allocate
   * the 5-field hot entry (48 B instead of 112 B). */
  readonly cold: ObjectRegisterCold<Value>;
}
/** The ordered keys of a fast-mode object's own data properties and the
 * attributes of each (propertyWritable | propertyEnumerable |
 * propertyConfigurable). Shapes reached by the same keys and attributes from
 * the same prototype's root are one shared object, so caches compare
 * identities, and a matching shape proves a cached slot's attributes. */
export interface OrdinaryPropertyShape<Key, Value> {
  readonly keys: readonly Key[];
  readonly kinds: readonly number[];
  readonly hash: number;
  /** Whether successors are shared (false for a null prototype's shapes
   * and past the key and successor limits). Shared successors form a list
   * (firstSuccessor, nextSibling) keyed by their last key and kind; records
   * instead of a map keep the runtime's collection instantiations
   * unchanged. */
  readonly shared: boolean;
  firstSuccessor: OrdinaryPropertyShape<Key, Value> | undefined;
  readonly nextSibling: OrdinaryPropertyShape<Key, Value> | undefined;
  successors: number;
  /** The realm's undefined: a value slot holding no value reads as it. */
  readonly undefinedValue: Value;
  /** String key positions, built on first lookup for shapes past
   * indexedShapeKeys keys (shapes never change their keys). A map with
   * string keys reuses the runtime's existing collection instantiation;
   * symbol keys are scanned. */
  index: Map<string, number> | undefined;
  /** Parallel shape identity assigned to contracted fast-mode objects so
   * uncontracted inline store caches never match them while reads keep using
   * the same inline slots and key tables. */
  contractedShape: OrdinaryPropertyShape<Key, Value> | undefined;
  /** Back-pointer from a contracted shape to its uncontracted twin so
   * observed-only objects can restore fast inline stores on first write. */
  uncontractedShape: OrdinaryPropertyShape<Key, Value> | undefined;
  /** Fixed inline general-slot capacity (`0..8`) of every object holding this
   * shape. Properties at `index < inlineCapacity` live in `internalValue0..7`;
   * properties at `index >= inlineCapacity` spill into `internalValues`. */
  readonly inlineCapacity: number;
  /** [[Prototype]] of every object holding this shape. */
  readonly prototype: OrdinaryObject<Key, Value> | undefined;
}
type ScriptObject = OrdinaryObject<ScriptPropertyKey, unknown>;
export type ScriptShape = OrdinaryPropertyShape<ScriptPropertyKey, unknown>;
interface IndexedPropertyLayout<Value> {
  readonly keys: Float64Array;
  readonly cells: readonly Descriptor<Value>[];
}
interface ScriptPropertyCacheEntry {
  name: string;
  receiver: ScriptShape | undefined;
  /** Non-undefined for inherited properties; validated by epoch === propertyEpoch.propertyEpochTick. */
  holderObject: ScriptObject | undefined;
  /** Value cached directly when holderObject !== undefined (works for any
   * depth, spilled slots, and dictionary-mode prototypes). */
  directValue: unknown;
  epoch: number;
  offset: number;
}
/** Bumped by every structural change or own property value write of an object
 * used as a prototype, so cached transitions and direct inherited value caches
 * stay valid while the epoch is unchanged. */
export interface PropertyEpoch {
  propertyEpochTick: number;
}
export const propertyEpoch: PropertyEpoch = { propertyEpochTick: 1 };
/** Shared epoch bumped ONLY when a watched global constant binding, a watched
 * constant root object, or a global lexical scope changes. Isolated from
 * `propertyEpoch` so unrelated prototype definitions or new global `var`s in
 * later scripts never disarm an earlier script's watched constant fold. */
export const globalConstantEpoch: PropertyEpoch = { propertyEpochTick: 1 };
/** Inline entries per site for own reads and stores (IR property-load /
 * property-store `entries`). */
export const propertyCacheEntries = 4;
/** Inline entries per site for inherited/method reads (IR inherited
 * property-load `entries`). Entry 0 is checked inline on AArch64 and entries
 * 1..7 live in a cold stub, so monomorphic sites keep their offset-8/offset-72
 * cache lines while 5..8-shape polymorphic method sites hit inline. */
export const propertyInheritedCacheEntries = 8;
export interface ScriptPropertyCache {
  /** Own entries first (offsets 8..71, cache line 0), followed by 4 store
   * entries (72..199, entry 0 on cache line 0, last entry+16 at 184 <= 504)
   * and `epoch` (200), then 8 inherited entries (208..463, last entry at
   * offset 432 <= AArch64 ldp max 496) and `inheritedEpoch`/`inheritedEpochs`/
   * `stringShape` (464..487). */
  ownShape: ScriptShape;
  ownSlot: number;
  ownShape1: ScriptShape;
  ownSlot1: number;
  ownShape2: ScriptShape;
  ownSlot2: number;
  ownShape3: ScriptShape;
  ownSlot3: number;
  storeShape: ScriptShape;
  storeSlot: number;
  storeTransition: ScriptShape | undefined;
  storeEpoch: number;
  storeShape1: ScriptShape;
  storeSlot1: number;
  storeTransition1: ScriptShape | undefined;
  storeEpoch1: number;
  storeShape2: ScriptShape;
  storeSlot2: number;
  storeTransition2: ScriptShape | undefined;
  storeEpoch2: number;
  storeShape3: ScriptShape;
  storeSlot3: number;
  storeTransition3: ScriptShape | undefined;
  storeEpoch3: number;
  readonly epoch: PropertyEpoch;
  inheritedShape: ScriptShape;
  inheritedSlot: number;
  inheritedValue: unknown;
  inheritedShape1: ScriptShape;
  inheritedSlot1: number;
  inheritedValue1: unknown;
  inheritedShape2: ScriptShape;
  inheritedSlot2: number;
  inheritedValue2: unknown;
  inheritedShape3: ScriptShape;
  inheritedSlot3: number;
  inheritedValue3: unknown;
  inheritedShape4: ScriptShape;
  inheritedSlot4: number;
  inheritedValue4: unknown;
  inheritedShape5: ScriptShape;
  inheritedSlot5: number;
  inheritedValue5: unknown;
  inheritedShape6: ScriptShape;
  inheritedSlot6: number;
  inheritedValue6: unknown;
  inheritedShape7: ScriptShape;
  inheritedSlot7: number;
  inheritedValue7: unknown;
  inheritedEpoch: number;
  readonly inheritedEpochs: PropertyEpoch;
  readonly stringShape: ScriptShape;
  /** Carries the OrdinaryObject record layout for ts-native property-load/store bindings. */
  readonly witnessObject: ScriptObject | undefined;
  /** The shape index of the property the last lookup found (-1 for direct value). */
  foundIndex: number;
  /** The value found by the last dictionary/direct inherited lookup. */
  foundValue: unknown;
  readonly first: ScriptPropertyCacheEntry;
  readonly entries: readonly ScriptPropertyCacheEntry[];
  readonly nameHash: number;
  used: number;
  megamorphic: boolean;
  /** A method site (`o.m()`) reads only its inherited entries, so it keeps
   * the receiver's own properties there too, with non-zero slot. */
  readonly method: boolean;
}
function propertyCacheEntry(): ScriptPropertyCacheEntry {
  return {
    name: "",
    receiver: undefined,
    holderObject: undefined,
    directValue: undefined,
    epoch: -1,
    offset: 0,
  };
}
export function createScriptPropertyCache(
  name: string = "",
  method: boolean = false,
): ScriptPropertyCache {
  const first = propertyCacheEntry();
  return {
    ownShape: unusedPropertyShape,
    ownSlot: 0,
    ownShape1: unusedPropertyShape,
    ownSlot1: 0,
    ownShape2: unusedPropertyShape,
    ownSlot2: 0,
    ownShape3: unusedPropertyShape,
    ownSlot3: 0,
    storeShape: unusedPropertyShape,
    storeSlot: 0,
    storeTransition: undefined,
    storeEpoch: 0,
    storeShape1: unusedPropertyShape,
    storeSlot1: 0,
    storeTransition1: undefined,
    storeEpoch1: 0,
    storeShape2: unusedPropertyShape,
    storeSlot2: 0,
    storeTransition2: undefined,
    storeEpoch2: 0,
    storeShape3: unusedPropertyShape,
    storeSlot3: 0,
    storeTransition3: undefined,
    storeEpoch3: 0,
    epoch: propertyEpoch,
    inheritedShape: unusedPropertyShape,
    inheritedSlot: 0,
    inheritedValue: undefined,
    inheritedShape1: unusedPropertyShape,
    inheritedSlot1: 0,
    inheritedValue1: undefined,
    inheritedShape2: unusedPropertyShape,
    inheritedSlot2: 0,
    inheritedValue2: undefined,
    inheritedShape3: unusedPropertyShape,
    inheritedSlot3: 0,
    inheritedValue3: undefined,
    inheritedShape4: unusedPropertyShape,
    inheritedSlot4: 0,
    inheritedValue4: undefined,
    inheritedShape5: unusedPropertyShape,
    inheritedSlot5: 0,
    inheritedValue5: undefined,
    inheritedShape6: unusedPropertyShape,
    inheritedSlot6: 0,
    inheritedValue6: undefined,
    inheritedShape7: unusedPropertyShape,
    inheritedSlot7: 0,
    inheritedValue7: undefined,
    inheritedEpoch: 0,
    inheritedEpochs: propertyEpoch,
    stringShape: stringPrimitiveShape,
    witnessObject: undefined,
    foundIndex: -1,
    foundValue: undefined,
    first,
    entries: [
      first,
      propertyCacheEntry(),
      propertyCacheEntry(),
      propertyCacheEntry(),
      propertyCacheEntry(),
      propertyCacheEntry(),
      propertyCacheEntry(),
      propertyCacheEntry(),
    ],
    nameHash: hashString(name),
    used: 0,
    megamorphic: false,
    method,
  };
}
export interface ScriptPropertyStubCache {
  readonly buckets: readonly ScriptPropertyCacheEntry[];
}
export function createScriptPropertyStubCache(): ScriptPropertyStubCache {
  const buckets: ScriptPropertyCacheEntry[] = [];
  for (let i = 0; i < 256; i++) buckets.push(propertyCacheEntry());
  return { buckets };
}
export type ObjectCallDispatch<Key, Value> =
  | { readonly kind: "return"; readonly value: Value }
  | {
      readonly kind: "call";
      readonly target: OrdinaryObject<Key, Value> | undefined;
      readonly receiver: Value;
      readonly arguments: readonly Value[];
    };
export type ObjectTailDispatch<Key, Value> = (
  receiver: Value,
  arguments_: readonly Value[],
) => ObjectCallDispatch<Key, Value>;
export interface ObjectHooks<Value> {
  readonly undefinedValue: Value;
  readonly sameValue: (left: Value, right: Value) => boolean;
  readonly call: (
    callee: Value,
    receiver: Value,
    arguments_: readonly Value[],
  ) => Value;
}
/** object is present exactly when value represents that object in the embedding runtime. */
export interface Receiver<Key, Value> {
  readonly value: Value;
  readonly object: OrdinaryObject<Key, Value> | undefined;
}
function createExoticSlots(): ExoticObjectSlots {
  return {
    internalSourceText: undefined,
    internalAwaitOperation: undefined,
    internalIdentity: 0,
    internalGeneratorData: undefined,
    internalAsyncGeneratorData: undefined,
    internalArrayIteratorData: undefined,
    internalRawJSON: undefined,
    internalTextEncoder: false,
    internalWebEvents: undefined,
    internalHeaders: undefined,
    internalHeadersIterator: undefined,
    internalURL: undefined,
    internalURLParameters: undefined,
    internalURLParametersIterator: undefined,
    internalTextDecoder: undefined,
    internalModuleSourceClassName: undefined,
    internalShadowRealm: undefined,
    internalErrorData: false,
    internalErrorStack: undefined,
    internalErrorDecorated: false,
    internalErrorOrigin: undefined,
    internalErrorThrowLine: 0,
    internalErrorThrowColumn: 0,
    internalTypedErrorAccess: undefined,
    internalDisposableStack: undefined,
    internalAsyncDisposableStack: undefined,
    internalTemporalPlainYearMonth: undefined,
    internalTemporalPlainMonthDay: undefined,
    internalTemporalPlainDate: undefined,
    internalTemporalDuration: undefined,
    internalTemporalPlainTime: undefined,
    internalTemporalPlainDateTime: undefined,
    internalTemporalZonedDateTime: undefined,
    internalTemporalCalendar: undefined,
    internalTemporalInstant: undefined,
    internalLocaleData: undefined,
    internalListFormatData: undefined,
    internalSegmenterData: undefined,
    internalCollatorData: undefined,
    internalPluralRulesData: undefined,
    internalIntlFormatData: undefined,
    internalRelativeTimeData: undefined,
    internalNumberFormatData: undefined,
    internalDateValue: undefined,
    internalIsHTMLDDA: false,
    internalRegExpData: undefined,
    internalArrayBufferData: undefined,
    internalSharedArrayBufferData: undefined,
    internalArrayBufferView: false,
    internalUntransferable: false,
    internalUncloneable: false,
    internalDataViewData: undefined,
    internalTypedArrayData: undefined,
    internalProxyData: undefined,
    internalSetData: undefined,
    internalSetIteratorData: undefined,
    internalMapData: undefined,
    internalWeakData: undefined,
    internalMapIteratorData: undefined,
    internalSyncIteratorData: undefined,
    internalWrappedIteratorData: undefined,
    internalIteratorHelperData: undefined,
    internalRegExpIteratorData: undefined,
    internalStringIteratorData: undefined,
    internalPrimitiveData: undefined,
  };
}
/** Shared read-only defaults for objects without exotic slots; never mutate. */
const emptyExoticSlots: ExoticObjectSlots = createExoticSlots();
/** The internal slots few objects have: a builtin kind's data ([[DateValue]],
 * [[RegExpMatcher]], [[MapData]], ...) and rarely read function and error
 * details. Every read goes through exoticSlots (an object without any reads
 * the defaults: undefined or false) and every write through
 * ensureExoticSlots. */
export function exoticSlots(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
): ExoticObjectSlots {
  const rare = object.internalRareSlots;
  const slots = rare === undefined ? undefined : rare.internalExoticSlots;
  return slots === undefined ? emptyExoticSlots : slots;
}
/** The promise slots of `object`, or undefined for any other object. */
export function promiseData(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
): PromiseRecord<unknown> | undefined {
  return (object.internalFlags & objectFlagPromise) !== 0
    ? object.internalPromiseData
    : undefined;
}
/** Attach Promise state directly to `object` and set its Promise brand flag. */
export function setPromiseData(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  record: PromiseRecord<unknown>,
): void {
  object.internalFlags |= objectFlagPromise;
  object.internalPromiseData = record;
}
/** The [[InitialName]] of a built-in function, undefined for any other object. */
export function initialName(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
): string | undefined {
  const rare = object.internalRareSlots;
  return rare === undefined ? undefined : rare.internalInitialName;
}
/** The exotic slots of `object` for a write. Neither function is generic:
 * every object with such slots is a script object. */
export function ensureExoticSlots(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
): ExoticObjectSlots {
  const rare = ensureRareSlots<ScriptPropertyKey, unknown>(object);
  const existing = rare.internalExoticSlots;
  if (existing !== undefined) return existing;
  const created = createExoticSlots();
  rare.internalExoticSlots = created;
  return created;
}
export function ensureRareSlots<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): OrdinaryRareSlots<Key, Value> {
  const existing = object.internalRareSlots;
  if (existing !== undefined) {
    if (!existing.internalShared) return existing;
    const cloned: OrdinaryRareSlots<Key, Value> = {
      properties: existing.properties,
      internalChildShape: existing.internalChildShape,
      internalCall: existing.internalCall,
      internalTailInvoke: existing.internalTailInvoke,
      internalConstruct: existing.internalConstruct,
      internalMethods: existing.internalMethods,
      internalExoticSlots: existing.internalExoticSlots,
      internalInitialName: existing.internalInitialName,
      internalIndexedProperties: existing.internalIndexedProperties,
      internalExecutionContext: existing.internalExecutionContext,
      internalColdSlots: existing.internalColdSlots,
      internalPropertyEpoch: existing.internalPropertyEpoch,
      internalValues: existing.internalValues,
      internalRegisterCall: existing.internalRegisterCall,
      prototype: existing.prototype,
      internalShared: false,
    };
    object.internalRareSlots = cloned;
    return cloned;
  }
  const created: OrdinaryRareSlots<Key, Value> = {
    properties: undefined,
    internalChildShape: undefined,
    internalCall: undefined,
    internalTailInvoke: undefined,
    internalConstruct: undefined,
    internalMethods: undefined,
    internalExoticSlots: undefined,
    internalInitialName: undefined,
    internalIndexedProperties: undefined,
    internalExecutionContext: undefined,
    internalColdSlots: undefined,
    internalPropertyEpoch: 0,
    internalValues: undefined,
    internalRegisterCall: undefined,
    prototype: undefined,
    internalShared: false,
  };
  object.internalRareSlots = created;
  return created;
}
export function objectPrototype<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): OrdinaryObject<Key, Value> | undefined {
  const shape = object.internalShape;
  if (shape !== undefined) return shape.prototype;
  const rare = object.internalRareSlots;
  return rare === undefined ? undefined : rare.prototype;
}
export function objectRegisterCall<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): ObjectRegisterEntry<Value> | undefined {
  const rare = object.internalRareSlots;
  return rare === undefined ? undefined : rare.internalRegisterCall;
}
export function setRegisterCall<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  entry: ObjectRegisterEntry<Value> | undefined,
): void {
  ensureRareSlots<Key, Value>(object).internalRegisterCall = entry;
}
export function objectPropertyEpoch<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): number {
  const rare = object.internalRareSlots;
  return rare === undefined ? 0 : rare.internalPropertyEpoch;
}
export function sharedRareSlotsForMethods<Key, Value>(
  internalMethods: ObjectInternalMethods<Key, Value>,
): OrdinaryRareSlots<Key, Value> {
  return {
    properties: undefined,
    internalChildShape: undefined,
    internalCall: undefined,
    internalTailInvoke: undefined,
    internalConstruct: undefined,
    internalMethods,
    internalExoticSlots: undefined,
    internalInitialName: undefined,
    internalIndexedProperties: undefined,
    internalExecutionContext: undefined,
    internalColdSlots: undefined,
    internalPropertyEpoch: 0,
    internalValues: undefined,
    internalRegisterCall: undefined,
    prototype: undefined,
    internalShared: true,
  };
}
export function coldSlots<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): OrdinaryColdSlots<Key, Value> | undefined {
  const rare = object.internalRareSlots;
  return rare === undefined ? undefined : rare.internalColdSlots;
}
export function ensureColdSlots<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): OrdinaryColdSlots<Key, Value> {
  const rare = ensureRareSlots<Key, Value>(object);
  const existing = rare.internalColdSlots;
  if (existing !== undefined) return existing;
  const created: OrdinaryColdSlots<Key, Value> = {
    internalChildShapes: undefined,
    internalSlackCount: 8,
    internalSettledCapacity: -1,
    internalSlackMaxKeys: 0,
    internalSlackSample: undefined,
    internalImmutablePrototype: false,
    internalArgumentsData: false,
    internalPrivateElements: undefined,
    internalTailDispatch: undefined,
    internalBoundTarget: undefined,
    internalHomeObject: undefined,
    internalArrayChildShape: undefined,
    internalTimerId: 0,
    internalFiredTimer: undefined,
    internalPropertyContract: undefined,
    internalContractView: undefined,
    internalContractedElements: undefined,
    internalValidatedEpoch: 0,
    internalValidatedSchema0: 0,
    internalValidatedSchema1: 0,
    internalDataAliases: undefined,
  };
  rare.internalColdSlots = created;
  return created;
}
export function createObject<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
): OrdinaryObject<Key, Value> {
  if (
    prototype !== undefined &&
    (prototype.internalFlags & objectFlagUsedAsPrototype) === 0
  )
    markPrototype<Key, Value>(prototype);
  const shape =
    prototype === undefined
      ? undefined
      : prototype.internalRareSlots?.internalChildShape;
  return {
    internalShape: shape,
    internalFlags: objectFlagExtensible,
    internalArrayElements: undefined,
    internalRareSlots:
      shape !== undefined || prototype === undefined
        ? undefined
        : {
            properties: undefined,
            internalChildShape: undefined,
            internalCall: undefined,
            internalTailInvoke: undefined,
            internalConstruct: undefined,
            internalMethods: undefined,
            internalExoticSlots: undefined,
            internalInitialName: undefined,
            internalIndexedProperties: undefined,
            internalExecutionContext: undefined,
            internalColdSlots: undefined,
            internalPropertyEpoch: 0,
            internalValues: undefined,
            internalRegisterCall: undefined,
            prototype,
            internalShared: false,
          },
    internalPromiseData: undefined,
    internalValue0: undefined,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
/** Compact array exotic object with packed elements, lazy property map, and
 * shared exotic dispatch. */
export function createPackedArrayObject<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
  elements: ArrayElements<Key, Value>,
  methods: ObjectInternalMethods<Key, Value>,
): OrdinaryObject<Key, Value> {
  if (
    prototype !== undefined &&
    (prototype.internalFlags & objectFlagUsedAsPrototype) === 0
  )
    markPrototype<Key, Value>(prototype);
  const shape =
    prototype === undefined
      ? undefined
      : prototype.internalRareSlots?.internalColdSlots?.internalArrayChildShape;
  return {
    internalShape: shape,
    internalFlags: objectFlagsPackedArray,
    internalArrayElements: elements,
    internalRareSlots:
      shape !== undefined || prototype === undefined
        ? sharedRareSlotsForMethods<Key, Value>(methods)
        : {
            properties: undefined,
            internalChildShape: undefined,
            internalCall: undefined,
            internalTailInvoke: undefined,
            internalConstruct: undefined,
            internalMethods: methods,
            internalExoticSlots: undefined,
            internalInitialName: undefined,
            internalIndexedProperties: undefined,
            internalExecutionContext: undefined,
            internalColdSlots: undefined,
            internalPropertyEpoch: 0,
            internalValues: undefined,
            internalRegisterCall: undefined,
            prototype,
            internalShared: false,
          },
    internalPromiseData: undefined,
    internalValue0: undefined,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
/** Only ordinary data storage and the standard Array exotic can enroll. */
export function acceptsPropertyContract<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  allowCallable: boolean = false,
): boolean {
  const rare = object.internalRareSlots;
  const methods = rare === undefined ? undefined : rare.internalMethods;
  return (
    (methods === undefined ||
      (object.internalFlags & objectFlagArrayData) !== 0 ||
      methods.typedView !== undefined) &&
    (rare === undefined ||
      (rare.internalColdSlots?.internalDataAliases === undefined &&
        !(rare.internalColdSlots?.internalArgumentsData ?? false) &&
        (allowCallable ||
          (rare.internalCall === undefined &&
            rare.internalConstruct === undefined))))
  );
}
/** Return packed elements readable on `object` (either active or contracted). */
export function readableArrayElements<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): ArrayElements<Key, Value> | undefined {
  const direct = object.internalArrayElements;
  if (direct !== undefined) return direct;
  const cold = coldSlots<Key, Value>(object);
  return cold === undefined ? undefined : cold.internalContractedElements;
}
function contractedOfShape<Key, Value>(
  shape: OrdinaryPropertyShape<Key, Value>,
): OrdinaryPropertyShape<Key, Value> {
  const existing = shape.contractedShape;
  if (existing !== undefined) return existing;
  const created: OrdinaryPropertyShape<Key, Value> = {
    keys: shape.keys,
    kinds: shape.kinds,
    hash: (shape.hash ^ 0x434f4e54) >>> 0,
    shared: false,
    firstSuccessor: undefined,
    nextSibling: undefined,
    successors: 0,
    undefinedValue: shape.undefinedValue,
    index: shape.index,
    contractedShape: undefined,
    uncontractedShape: shape,
    inlineCapacity: shape.inlineCapacity,
    prototype: shape.prototype,
  };
  created.contractedShape = created;
  shape.contractedShape = created;
  return created;
}
export function noteObservedObjectMutation<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): void {
  const flags = object.internalFlags;
  if ((flags & objectFlagContractObserved) === 0) return;
  if ((flags & objectFlagContractObservedChild) !== 0)
    contractObservationEpoch.value++;
  object.internalFlags =
    flags & ~(objectFlagContractObserved | objectFlagContractObservedChild);
  const cold = coldSlots<Key, Value>(object);
  if (cold !== undefined) {
    cold.internalValidatedEpoch = 0;
    cold.internalValidatedSchema0 = 0;
    cold.internalValidatedSchema1 = 0;
  }
}
export function observeObjectForContractCache(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  asChild: boolean,
): void {
  const flags = object.internalFlags;
  const alreadyObserved = (flags & objectFlagContractObserved) !== 0;
  if (alreadyObserved) {
    if (asChild && (flags & objectFlagContractObservedChild) === 0)
      object.internalFlags = flags | objectFlagContractObservedChild;
  } else {
    const nextFlags =
      flags |
      objectFlagContractObserved |
      (asChild ? objectFlagContractObservedChild : 0);
    object.internalFlags = nextFlags;
    if (
      (nextFlags & objectFlagContracted) === 0 &&
      (object.internalRareSlots?.internalMethods === undefined ||
        (nextFlags & objectFlagArrayData) !== 0)
    ) {
      object.internalFlags = nextFlags | objectFlagContracted;
      if ((nextFlags & objectFlagDictionary) === 0) {
        const shape = object.internalShape;
        if (shape !== undefined)
          object.internalShape = contractedOfShape<ScriptPropertyKey, unknown>(
            shape,
          );
        else object.internalFlags |= objectFlagDictionary;
      }
      const elements = object.internalArrayElements;
      if (elements !== undefined) {
        const cold = ensureColdSlots<ScriptPropertyKey, unknown>(object);
        cold.internalContractedElements = elements;
        object.internalArrayElements = undefined;
        const arrayShape = object.internalShape;
        object.internalShape = undefined;
        if (arrayShape !== undefined)
          object.internalShape = contractedOfShape<ScriptPropertyKey, unknown>(
            arrayShape,
          );
      }
      noteStructureChange<ScriptPropertyKey, unknown>(object);
    }
  }
  const rare = object.internalRareSlots;
  const exotic = rare === undefined ? undefined : rare.internalExoticSlots;
  if (exotic !== undefined) {
    const mapData = exotic.internalMapData;
    if (mapData !== undefined) {
      mapData.observedTarget = ensureColdSlots<ScriptPropertyKey, unknown>(
        object,
      );
      if (asChild) mapData.observedEpochCell = contractObservationEpoch;
    }
    const setData = exotic.internalSetData;
    if (setData !== undefined) {
      setData.observedTarget = ensureColdSlots<ScriptPropertyKey, unknown>(
        object,
      );
      if (asChild) setData.observedEpochCell = contractObservationEpoch;
    }
  }
}
function unpackContractedElements<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): void {
  const cold = coldSlots<Key, Value>(object);
  if (cold === undefined) return;
  const elements = cold.internalContractedElements;
  if (elements === undefined) return;
  cold.internalContractedElements = undefined;
  unpackArrayElements<Key, Value>(object, elements);
}
/** Publish a previously validated contract and invalidate any direct cell. */
export function attachPropertyContract<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  contract: PropertyWriteContract<Key, Value>,
  allowCallable: boolean = false,
): void {
  if (!acceptsPropertyContract<Key, Value>(object, allowCallable))
    throw "PROPERTY_CONTRACT_OBJECT_INVARIANT";
  const cold = ensureColdSlots<Key, Value>(object);
  cold.internalPropertyContract = contract;
  object.internalFlags |= objectFlagContracted;
  // Keep shape-mode objects on a distinct contracted shape (never entered into
  // inline store caches) and keep packed arrays in internalContractedElements
  // (forcing inline element-store to miss) until the first mutation.
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    if (shape !== undefined)
      object.internalShape = contractedOfShape<Key, Value>(shape);
    else object.internalFlags |= objectFlagDictionary;
  }
  const elements = object.internalArrayElements;
  if (elements !== undefined) {
    cold.internalContractedElements = elements;
    object.internalArrayElements = undefined;
    const arrayShape = object.internalShape;
    object.internalShape = undefined;
    if (arrayShape !== undefined)
      object.internalShape = contractedOfShape<Key, Value>(arrayShape);
  }
  noteStructureChange<Key, Value>(object);
}
/** Restore an observed-only packed array (no active write contract) back to
 * fast `internalArrayElements` mode on its first mutation. */
export function restoreObservedPackedArray<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): ArrayElements<Key, Value> | undefined {
  const cold = coldSlots<Key, Value>(object);
  const elements =
    cold === undefined ? undefined : cold.internalContractedElements;
  if (elements === undefined || cold === undefined) return undefined;
  noteObservedObjectMutation<Key, Value>(object);
  object.internalFlags &= ~objectFlagContracted;
  cold.internalContractedElements = undefined;
  object.internalArrayElements = elements;
  const shape = object.internalShape;
  object.internalShape = undefined;
  if (shape !== undefined) object.internalShape = shape.uncontractedShape;
  noteStructureChange<Key, Value>(object);
  return elements;
}
export function createAliasedObject<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
): OrdinaryObject<Key, Value> {
  return allocateObject<Key, Value>(
    prototype,
    undefined,
    undefined,
    new Map<Key, DataAlias<Value>>(),
    undefined,
  );
}
function ensureProperties<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): Map<Key, Descriptor<Value>> {
  const rare = ensureRareSlots<Key, Value>(object);
  const existing = rare.properties;
  if (existing !== undefined) return existing;
  const created = new Map<Key, Descriptor<Value>>();
  rare.properties = created;
  if ((object.internalFlags & objectFlagDictionary) !== 0)
    object.internalShape = undefined;
  return created;
}
/** Attach only to an existing writable data property. This is an internal
 * construction operation; source property redefinition uses defineOwnProperty. */
export function aliasDataProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  alias: DataAlias<Value>,
): void {
  const rare = object.internalRareSlots;
  const aliases =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalDataAliases;
  const properties = rare === undefined ? undefined : rare.properties;
  const descriptor = properties === undefined ? undefined : properties.get(key);
  if (
    aliases === undefined ||
    descriptor === undefined ||
    descriptor.accessor ||
    !descriptor.writable
  )
    throw "DATA_ALIAS_PROPERTY_INVARIANT";
  aliases.set(key, alias);
}
/** One ordinary identity with call behavior; this factory does not grant [[Construct]]. */
export function createCallableObject<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
  implementation: ObjectCall<Value>,
  context: ObjectExecutionContext<Value> | undefined = prototype === undefined
    ? undefined
    : prototype.internalRareSlots?.internalExecutionContext,
): OrdinaryObject<Key, Value> {
  return allocateObject<Key, Value>(
    prototype,
    implementation,
    undefined,
    undefined,
    undefined,
    context,
  );
}
function attachCallableSlots(
  fn: ScriptObject,
  internalInitialName: string | undefined,
  internalCall: ObjectCall<unknown>,
  internalRegisterCall: ObjectRegisterEntry<unknown> | undefined,
  internalExecutionContext: ObjectExecutionContext<unknown> | undefined,
): ScriptObject {
  const existingRare = fn.internalRareSlots;
  const rare: OrdinaryRareSlots<ScriptPropertyKey, unknown> = {
    properties: undefined,
    internalChildShape: undefined,
    internalCall,
    internalTailInvoke: undefined,
    internalConstruct: undefined,
    internalMethods: undefined,
    internalExoticSlots: undefined,
    internalInitialName,
    internalIndexedProperties: undefined,
    internalExecutionContext,
    internalColdSlots: undefined,
    internalPropertyEpoch: 0,
    internalValues: undefined,
    internalRegisterCall,
    prototype: existingRare === undefined ? undefined : existingRare.prototype,
    internalShared: false,
  };
  fn.internalRareSlots = rare;
  return fn;
}
/** Allocate a size-classed callable object whose shape and flags match
 * `allocOrdinaryObject<capacity>` so cached shapes can be reused safely. */
export function createSizedCallableObject(
  prototype: ScriptObject,
  capacity: number,
  name: string,
  internalCall: ObjectCall<unknown>,
  internalRegisterCall: ObjectRegisterEntry<unknown> | undefined,
): ScriptObject {
  return attachCallableSlots(
    createSizedObject(prototype, capacity),
    name,
    internalCall,
    internalRegisterCall,
    prototype.internalRareSlots?.internalExecutionContext,
  );
}
const promiseObjectFlags =
  objectFlagExtensible | objectInlineCapacityFlags(0) | objectFlagPromise;
/** Allocate a capacity-0 Promise object shell before its `PromiseRecord` so
 * `createPromiseRecord(promise, ...)` can initialize `record.promise` directly
 * in the record literal without a post-allocation general write barrier. */
export function allocShapedPromiseShell(shape: ScriptShape): ScriptObject {
  return allocOrdinaryObject0(shape, promiseObjectFlags, undefined, undefined);
}
/** Fast-path allocation for a Promise inheriting from a prototype whose
 * capacity-0 root shape is already cached. */
export function createShapedPromiseObject(
  _prototype: ScriptObject,
  shape: ScriptShape,
  internalPromiseData: PromiseRecord<unknown>,
): ScriptObject {
  const promise = allocOrdinaryObject0(
    shape,
    promiseObjectFlags,
    undefined,
    undefined,
  );
  promise.internalPromiseData = internalPromiseData;
  internalPromiseData.promise = promise;
  return promise;
}
/** Fast-path allocation for a built-in function inheriting from a prototype
 * whose capacity-2 `(length, name)` shape is already cached. */
export function createShapedBuiltinFunction(
  shape: ScriptShape,
  prototype: ScriptObject,
  flags: number,
  length: number,
  name: string,
  internalCall: ObjectCall<unknown>,
  internalRegisterCall: ObjectRegisterEntry<unknown> | undefined,
): ScriptObject {
  return attachCallableSlots(
    allocOrdinaryObject2(shape, flags, length, name),
    name,
    internalCall,
    internalRegisterCall,
    prototype.internalRareSlots?.internalExecutionContext,
  );
}
/** Size-classed allocation for a non-constructible source function (no
 * `[[InitialName]]`, explicit execution context). */
export function createSizedSourceFunction(
  prototype: ScriptObject,
  capacity: number,
  internalCall: ObjectCall<unknown>,
  internalExecutionContext: ObjectExecutionContext<unknown> | undefined,
): ScriptObject {
  return attachCallableSlots(
    createSizedObject(prototype, capacity),
    undefined,
    internalCall,
    undefined,
    internalExecutionContext,
  );
}
/** Fast-path allocation for a non-constructible source function inheriting
 * from a prototype whose capacity-2 `(length, name)` shape is already cached. */
export function createShapedSourceFunction(
  shape: ScriptShape,
  _prototype: ScriptObject,
  flags: number,
  length: number,
  name: string,
  internalCall: ObjectCall<unknown>,
  internalExecutionContext: ObjectExecutionContext<unknown> | undefined,
): ScriptObject {
  return attachCallableSlots(
    allocOrdinaryObject2(shape, flags, length, name),
    undefined,
    internalCall,
    undefined,
    internalExecutionContext,
  );
}
/** Create a read-only shared `OrdinaryRareSlots` for non-constructible source
 * functions sharing the same `internalCall`, `internalRegisterCall` and
 * `internalExecutionContext`. */
export function createSharedCallableRareSlots(
  internalCall: ObjectCall<unknown>,
  internalExecutionContext: ObjectExecutionContext<unknown> | undefined,
  internalRegisterCall: ObjectRegisterEntry<unknown> | undefined = undefined,
  internalInitialName: string | undefined = undefined,
  internalTailInvoke?: (
    target: OrdinaryObject<ScriptPropertyKey, unknown>,
    receiver: unknown,
    arguments_: readonly unknown[],
  ) => ObjectCallDispatch<ScriptPropertyKey, unknown>,
): OrdinaryRareSlots<ScriptPropertyKey, unknown> {
  return {
    properties: undefined,
    internalChildShape: undefined,
    internalCall,
    internalTailInvoke,
    internalConstruct: undefined,
    internalMethods: undefined,
    internalExoticSlots: undefined,
    internalInitialName,
    internalIndexedProperties: undefined,
    internalExecutionContext,
    internalColdSlots: undefined,
    internalPropertyEpoch: 0,
    internalValues: undefined,
    internalRegisterCall,
    prototype: undefined,
    internalShared: true,
  };
}
/** Single-allocation fast path for a non-constructible source function with a
 * cached `(length, name)` shape and shared rare slots. */
export function createShapedSharedSourceFunction(
  shape: ScriptShape,
  flags: number,
  length: number,
  name: string,
  internalRareSlots: OrdinaryRareSlots<ScriptPropertyKey, unknown>,
): ScriptObject {
  const fn = allocOrdinaryObject2(shape, flags, length, name);
  fn.internalRareSlots = internalRareSlots;
  return fn;
}
/** Call and construct capabilities are independent; neither is inferred from properties. */
export function createConstructorObject<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
  call: ObjectCall<Value> | undefined,
  construct: ObjectConstruct<Value>,
  context: ObjectExecutionContext<Value> | undefined = prototype === undefined
    ? undefined
    : prototype.internalRareSlots?.internalExecutionContext,
): OrdinaryObject<Key, Value> {
  return allocateObject<Key, Value>(
    prototype,
    call,
    construct,
    undefined,
    undefined,
    context,
  );
}
export function createContractViewObject<Key, Value>(
  target: OrdinaryObject<Key, Value>,
  schema: ObjectShapeContract,
  methods: ObjectInternalMethods<Key, Value>,
  internalCall: ObjectCall<Value> | undefined,
  internalConstruct: ObjectConstruct<Value> | undefined,
): OrdinaryObject<Key, Value> {
  return {
    internalShape: undefined,
    internalFlags:
      objectFlagExtensible | objectFlagDictionary | objectFlagContractView,
    internalArrayElements: undefined,
    internalRareSlots: {
      properties: undefined,
      internalChildShape: undefined,
      internalCall,
      internalTailInvoke: undefined,
      internalConstruct,
      internalMethods: methods,
      internalExoticSlots: undefined,
      internalInitialName: undefined,
      internalIndexedProperties: undefined,
      internalExecutionContext: undefined,
      internalColdSlots: {
        internalChildShapes: undefined,
        internalSlackCount: 8,
        internalSettledCapacity: -1,
        internalSlackMaxKeys: 0,
        internalSlackSample: undefined,
        internalImmutablePrototype: false,
        internalArgumentsData: false,
        internalPrivateElements: undefined,
        internalTailDispatch: undefined,
        internalBoundTarget: undefined,
        internalHomeObject: undefined,
        internalArrayChildShape: undefined,
        internalTimerId: 0,
        internalFiredTimer: undefined,
        internalPropertyContract: undefined,
        internalContractView: { target, schema },
        internalContractedElements: undefined,
        internalValidatedEpoch: 0,
        internalValidatedSchema0: 0,
        internalValidatedSchema1: 0,
        internalDataAliases: undefined,
      },
      internalPropertyEpoch: 0,
      internalValues: undefined,
      internalRegisterCall: undefined,
      prototype: objectPrototype<Key, Value>(target),
      internalShared: false,
    },
    internalPromiseData: undefined,
    internalValue0: undefined,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function createExoticObject<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
  methods: ObjectInternalMethods<Key, Value>,
  call?: ObjectCall<Value>,
  construct?: ObjectConstruct<Value>,
  context?: ObjectExecutionContext<Value>,
): OrdinaryObject<Key, Value> {
  return allocateObject<Key, Value>(
    prototype,
    call,
    construct,
    undefined,
    methods,
    context,
  );
}
function allocateObject<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
  internalCall: ObjectCall<Value> | undefined,
  internalConstruct: ObjectConstruct<Value> | undefined,
  internalDataAliases: Map<Key, DataAlias<Value>> | undefined,
  internalMethods: ObjectInternalMethods<Key, Value> | undefined,
  internalExecutionContext?: ObjectExecutionContext<Value>,
): OrdinaryObject<Key, Value> {
  const dictionary =
    internalMethods !== undefined || internalDataAliases !== undefined;
  if (
    prototype !== undefined &&
    (prototype.internalFlags & objectFlagUsedAsPrototype) === 0
  )
    markPrototype<Key, Value>(prototype);
  const shape =
    dictionary || prototype === undefined
      ? undefined
      : prototype.internalRareSlots?.internalChildShape;
  const internalRareSlots: OrdinaryRareSlots<Key, Value> | undefined =
    !dictionary &&
    internalCall === undefined &&
    internalConstruct === undefined &&
    internalDataAliases === undefined &&
    internalExecutionContext === undefined &&
    (shape !== undefined || prototype === undefined)
      ? undefined
      : {
          properties: dictionary
            ? new Map<Key, Descriptor<Value>>()
            : undefined,
          internalChildShape: undefined,
          internalCall,
          internalTailInvoke: undefined,
          internalConstruct,
          internalMethods,
          internalExoticSlots: undefined,
          internalInitialName: undefined,
          internalIndexedProperties: undefined,
          internalExecutionContext,
          internalColdSlots:
            internalDataAliases === undefined
              ? undefined
              : {
                  internalChildShapes: undefined,
                  internalSlackCount: 8,
                  internalSettledCapacity: -1,
                  internalSlackMaxKeys: 0,
                  internalSlackSample: undefined,
                  internalImmutablePrototype: false,
                  internalArgumentsData: false,
                  internalPrivateElements: undefined,
                  internalTailDispatch: undefined,
                  internalBoundTarget: undefined,
                  internalHomeObject: undefined,
                  internalArrayChildShape: undefined,
                  internalTimerId: 0,
                  internalFiredTimer: undefined,
                  internalPropertyContract: undefined,
                  internalContractView: undefined,
                  internalContractedElements: undefined,
                  internalValidatedEpoch: 0,
                  internalValidatedSchema0: 0,
                  internalValidatedSchema1: 0,
                  internalDataAliases,
                },
          internalPropertyEpoch: 0,
          internalValues: undefined,
          internalRegisterCall: undefined,
          prototype: shape === undefined ? prototype : undefined,
          internalShared: false,
        };
  return {
    // A fast object starts at its prototype's root shape once one exists.
    internalShape: shape,
    internalFlags: dictionary
      ? objectFlagExtensible | objectFlagDictionary
      : objectFlagExtensible,
    internalArrayElements: undefined,
    internalRareSlots,
    internalPromiseData: undefined,
    internalValue0: undefined,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function getOwnProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): Descriptor<Value> | undefined {
  const method = object.internalRareSlots?.internalMethods?.getOwnProperty;
  if (method !== undefined) return method(object, key);
  return ordinaryGetOwnProperty<Key, Value>(object, key);
}
export function ordinaryGetOwnProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): Descriptor<Value> | undefined {
  const elements = readableArrayElements<Key, Value>(object);
  if (elements !== undefined) {
    if (key === elements.keys.lengthKey)
      return arrayLengthDescriptor<Key, Value>(elements);
    const index = elements.keys.index(key);
    // Packed storage owns every array index; the property map holds none.
    if (index >= 0)
      return index < arrayElementCount<Key, Value>(elements)
        ? arrayElementDescriptor<Key, Value>(elements, index)
        : undefined;
  }
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    const index =
      shape === undefined ? -1 : shapeKeyIndex<Key, Value>(shape, key);
    return shape === undefined || index < 0
      ? undefined
      : fastDescriptor<Key, Value>(object, shape, index);
  }
  const rare = object.internalRareSlots;
  const properties = rare === undefined ? undefined : rare.properties;
  const descriptor = properties === undefined ? undefined : properties.get(key);
  if (descriptor === undefined) return undefined;
  const aliases =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalDataAliases;
  const alias = aliases === undefined ? undefined : aliases.get(key);
  if (alias === undefined) return descriptor;
  return {
    accessor: descriptor.accessor,
    value: alias.get(),
    writable: descriptor.writable,
    get: descriptor.get,
    set: descriptor.set,
    enumerable: descriptor.enumerable,
    configurable: descriptor.configurable,
  };
}
/** Descriptors have already passed ToPropertyDescriptor, including accessor callability checks. */
export function defineOwnProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  update: DescriptorUpdate<Value>,
  hooks: ObjectHooks<Value>,
): "accepted" | "rejected" | "invalid" {
  const define = object.internalRareSlots?.internalMethods?.defineOwnProperty;
  return define === undefined
    ? ordinaryDefineOwnProperty<Key, Value>(object, key, update, hooks)
    : define(object, key, update, hooks);
}
/** Descriptor storage operation; bypasses exotic dispatch for internal algorithms. */
export function ordinaryDefineOwnProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  update: DescriptorUpdate<Value>,
  hooks: ObjectHooks<Value>,
): PropertyDefinitionResult {
  if ((object.internalFlags & objectFlagContracted) !== 0) {
    const rare = object.internalRareSlots;
    const contract =
      rare === undefined
        ? undefined
        : rare.internalColdSlots?.internalPropertyContract;
    if (contract === undefined) {
      if (restoreObservedPackedArray<Key, Value>(object) === undefined) {
        noteObservedObjectMutation<Key, Value>(object);
        object.internalFlags &= ~objectFlagContracted;
        if ((object.internalFlags & objectFlagDictionary) === 0) {
          const shape = object.internalShape;
          if (shape !== undefined && shape.uncontractedShape !== undefined) {
            object.internalShape = shape.uncontractedShape;
            noteStructureChange<Key, Value>(object);
          }
        }
      }
    } else {
      const contracted =
        rare === undefined
          ? undefined
          : rare.internalColdSlots?.internalContractedElements;
      if (contracted !== undefined) {
        if (key === contracted.keys.lengthKey) {
          const result = applyDescriptor<Value>(
            arrayLengthDescriptor<Key, Value>(contracted),
            (object.internalFlags & objectFlagExtensible) !== 0,
            update,
            hooks.undefinedValue,
            hooks.sameValue,
          );
          const descriptor = result.descriptor;
          if (result.status === "accepted") {
            if (descriptor === undefined) throw "ACCEPTED_DESCRIPTOR_INVARIANT";
            if (
              descriptor.accessor ||
              descriptor.enumerable ||
              descriptor.configurable
            )
              throw "ARRAY_LENGTH_INVARIANT";
            const value = contracted.keys.numberPayload(descriptor.value);
            if (value === undefined) throw "ARRAY_LENGTH_INVARIANT";
            contract.beforeDefine(
              key,
              descriptor,
              (update.fields & valueField) !== 0,
            );
            contracted.length = value;
            contracted.lengthWritable = descriptor.writable;
            noteObservedObjectMutation<Key, Value>(object);
            noteStructureChange<Key, Value>(object);
          }
          return result.status;
        }
        const index = contracted.keys.index(key);
        if (index >= 0) {
          const count = arrayElementCount<Key, Value>(contracted);
          if (index < count && packedElementUpdate<Value>(update, false)) {
            const writesValue = (update.fields & valueField) !== 0;
            const nextValue = writesValue
              ? update.value
              : readArrayElement<Key, Value>(contracted, index);
            const beforeElementWrite = contract.beforeElementWrite;
            if (beforeElementWrite !== undefined) {
              if (writesValue) beforeElementWrite(nextValue);
            } else {
              contract.beforeDefine(
                key,
                {
                  accessor: false,
                  value: nextValue,
                  writable: true,
                  get: hooks.undefinedValue,
                  set: hooks.undefinedValue,
                  enumerable: true,
                  configurable: true,
                },
                writesValue,
              );
            }
            if (writesValue) {
              writeArrayElement<Key, Value>(contracted, index, nextValue);
              noteObservedObjectMutation<Key, Value>(object);
            }
            if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
              propertyEpoch.propertyEpochTick++;
            return "accepted";
          }
          if (
            index === count &&
            (object.internalFlags & objectFlagExtensible) !== 0 &&
            packedElementUpdate<Value>(update, true)
          ) {
            const nextValue =
              (update.fields & valueField) !== 0
                ? update.value
                : hooks.undefinedValue;
            const beforeElementWrite = contract.beforeElementWrite;
            if (beforeElementWrite !== undefined) {
              beforeElementWrite(nextValue);
            } else {
              contract.beforeDefine(
                key,
                {
                  accessor: false,
                  value: nextValue,
                  writable: true,
                  get: hooks.undefinedValue,
                  set: hooks.undefinedValue,
                  enumerable: true,
                  configurable: true,
                },
                true,
              );
            }
            writeArrayElement<Key, Value>(contracted, index, nextValue);
            noteObservedObjectMutation<Key, Value>(object);
            if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
              propertyEpoch.propertyEpochTick++;
            return "accepted";
          }
        }
        unpackContractedElements<Key, Value>(object);
      }
      if ((object.internalFlags & objectFlagDictionary) === 0) {
        const shape = object.internalShape;
        const beforeSetValue = contract.beforeSetValue;
        if (
          shape !== undefined &&
          beforeSetValue !== undefined &&
          (update.fields & ~valueField) === 0
        ) {
          const pos = shapeKeyIndex<Key, Value>(shape, key);
          if (
            pos >= 0 &&
            ((shape.kinds[pos] ?? 0) &
              (propertyAccessor | propertyWritable)) ===
              propertyWritable
          ) {
            if ((update.fields & valueField) !== 0) {
              beforeSetValue(key, update.value);
              setFastValue<Key, Value>(object, pos, update.value);
              if ((object.internalFlags & objectFlagContractObserved) !== 0)
                noteObservedObjectMutation<Key, Value>(object);
              if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
                propertyEpoch.propertyEpochTick++;
            }
            return "accepted";
          }
        }
        useDictionaryProperties<Key, Value>(object);
      }
    }
  }
  const elements = object.internalArrayElements;
  if (elements !== undefined) {
    if (key === elements.keys.lengthKey) {
      const result = applyDescriptor<Value>(
        arrayLengthDescriptor<Key, Value>(elements),
        (object.internalFlags & objectFlagExtensible) !== 0,
        update,
        hooks.undefinedValue,
        hooks.sameValue,
      );
      const descriptor = result.descriptor;
      if (result.status === "accepted") {
        if (descriptor === undefined) throw "ACCEPTED_DESCRIPTOR_INVARIANT";
        if (
          descriptor.accessor ||
          descriptor.enumerable ||
          descriptor.configurable
        )
          throw "ARRAY_LENGTH_INVARIANT";
        const value = elements.keys.numberPayload(descriptor.value);
        if (value === undefined) throw "ARRAY_LENGTH_INVARIANT";
        elements.length = value;
        elements.lengthWritable = descriptor.writable;
        noteStructureChange<Key, Value>(object);
      }
      return result.status;
    }
    const index = elements.keys.index(key);
    if (index >= 0) {
      const count = arrayElementCount<Key, Value>(elements);
      if (index < count && packedElementUpdate<Value>(update, false)) {
        if ((update.fields & valueField) !== 0) {
          writeArrayElement<Key, Value>(elements, index, update.value);
          if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
            propertyEpoch.propertyEpochTick++;
        }
        return "accepted";
      }
      if (
        index === count &&
        (object.internalFlags & objectFlagExtensible) !== 0 &&
        packedElementUpdate<Value>(update, true)
      ) {
        writeArrayElement<Key, Value>(
          elements,
          index,
          (update.fields & valueField) !== 0
            ? update.value
            : hooks.undefinedValue,
        );
        if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
          propertyEpoch.propertyEpochTick++;
        return "accepted";
      }
      unpackArrayElements<Key, Value>(object, elements);
    }
  }
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    const index =
      shape === undefined ? -1 : shapeKeyIndex<Key, Value>(shape, key);
    const current =
      shape === undefined || index < 0
        ? undefined
        : fastDescriptor<Key, Value>(object, shape, index);
    const result = applyDescriptor<Value>(
      current,
      (object.internalFlags & objectFlagExtensible) !== 0,
      update,
      hooks.undefinedValue,
      hooks.sameValue,
    );
    const descriptor = result.descriptor;
    if (result.status !== "accepted") return result.status;
    if (descriptor === undefined) throw "ACCEPTED_DESCRIPTOR_INVARIANT";
    if (fastKey<Key>(key)) {
      const kind = descriptorKind<Value>(descriptor);
      const value = descriptor.accessor
        ? hooks.undefinedValue
        : descriptor.value;
      if (shape !== undefined && index >= 0) {
        const previous = shape.kinds[index] ?? 0;
        if (descriptor.accessor)
          ensureProperties<Key, Value>(object).set(key, descriptor);
        else if ((previous & propertyAccessor) !== 0) {
          const properties = object.internalRareSlots?.properties;
          if (properties !== undefined) properties.delete(key);
        }
        if (previous !== kind)
          reshapeFastProperty<Key, Value>(object, shape, index, kind);
        setFastValue<Key, Value>(object, index, value);
        return "accepted";
      }
      const base =
        shape === undefined
          ? rootPropertyShape<Key, Value>(object, hooks.undefinedValue)
          : shape;
      if (base.keys.length < maxFastKeys) {
        if (descriptor.accessor)
          ensureProperties<Key, Value>(object).set(key, descriptor);
        addFastProperty<Key, Value>(object, base, key, kind, value);
        return "accepted";
      }
    }
    useDictionaryProperties<Key, Value>(object);
    ensureProperties<Key, Value>(object).set(key, descriptor);
    noteObservedObjectMutation<Key, Value>(object);
    const currentWatch = current === undefined ? undefined : current.watchState;
    if (currentWatch !== undefined && (currentWatch & 1) !== 0)
      globalConstantEpoch.propertyEpochTick++;
    noteStructureChange<Key, Value>(object);
    return "accepted";
  }
  const rare = object.internalRareSlots;
  const aliases =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalDataAliases;
  const alias = aliases === undefined ? undefined : aliases.get(key);
  let applied = update;
  if (
    alias !== undefined &&
    (update.fields & valueField) === 0 &&
    (update.fields & writableField) !== 0 &&
    !update.writable
  )
    applied = {
      ...update,
      fields: update.fields | valueField,
      value: alias.get(),
    };
  const current = ordinaryGetOwnProperty<Key, Value>(object, key);
  const result = applyDescriptor<Value>(
    current,
    (object.internalFlags & objectFlagExtensible) !== 0,
    applied,
    hooks.undefinedValue,
    hooks.sameValue,
  );
  const descriptor = result.descriptor;
  if (result.status === "accepted") {
    if (descriptor === undefined) throw "ACCEPTED_DESCRIPTOR_INVARIANT";
    const contract =
      rare === undefined
        ? undefined
        : rare.internalColdSlots?.internalPropertyContract;
    if (contract !== undefined)
      contract.beforeDefine(
        key,
        descriptor,
        current === undefined || (update.fields & valueField) !== 0,
      );
    ensureProperties<Key, Value>(object).set(key, descriptor);
    noteObservedObjectMutation<Key, Value>(object);
    const currentWatch = current === undefined ? undefined : current.watchState;
    if (currentWatch !== undefined && (currentWatch & 1) !== 0)
      globalConstantEpoch.propertyEpochTick++;
    noteStructureChange<Key, Value>(object);
    if (aliases !== undefined && alias !== undefined) {
      if (descriptor.accessor) aliases.delete(key);
      else {
        if ((update.fields & valueField) !== 0) alias.set(update.value);
        if (!descriptor.writable) aliases.delete(key);
      }
    }
  }
  return result.status;
}
/** Move packed elements and inline "length" to ordinary descriptors
 * permanently. "length" is inserted before any existing expando keys so
 * insertion order matches creation order. */
function unpackArrayElements<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  elements: ArrayElements<Key, Value>,
): void {
  if ((object.internalFlags & objectFlagDictionary) === 0)
    useDictionaryProperties<Key, Value>(object);
  const existing = object.internalRareSlots?.properties;
  const properties = new Map<Key, Descriptor<Value>>();
  properties.set(
    elements.keys.lengthKey,
    arrayLengthDescriptor<Key, Value>(elements),
  );
  const count = arrayElementCount<Key, Value>(elements);
  const keys = elements.keys;
  if (elements.generalCount === 0 && elements.queueMode === 0) {
    const numbers = elements.numbers;
    const undef = elements.undefinedValue;
    for (let index = 0; index < count; index++) {
      const n = numbers[index];
      if (n === undefined) throw "ARRAY_ELEMENT_INVARIANT";
      properties.set(keys.indexKey(index), {
        accessor: false,
        value: keys.fromNumber(n),
        writable: true,
        get: undef,
        set: undef,
        enumerable: true,
        configurable: true,
      });
    }
  } else {
    for (let index = 0; index < count; index++)
      properties.set(
        keys.indexKey(index),
        arrayElementDescriptor<Key, Value>(elements, index),
      );
  }
  if (existing !== undefined)
    for (const [key, descriptor] of existing) properties.set(key, descriptor);
  ensureRareSlots<Key, Value>(object).properties = properties;
  object.internalShape = undefined;
  noteStructureChange<Key, Value>(object);
  object.internalArrayElements = undefined;
}
/** Match an unescaped JSON object key directly against a cached default-data
 * shape transition without allocating a substring slice. */
export function findParsedDataTransition<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  source: string,
  begin: number,
  end: number,
  hooks: ObjectHooks<Value>,
): OrdinaryPropertyShape<Key, Value> | undefined {
  if (
    (object.internalFlags & (objectFlagDictionary | objectFlagContracted)) !==
    0
  )
    return undefined;
  const shape = object.internalShape;
  const base =
    shape === undefined
      ? rootPropertyShape<Key, Value>(object, hooks.undefinedValue)
      : shape;
  const defaultKind =
    propertyWritable | propertyEnumerable | propertyConfigurable;
  const slot = base.keys.length;
  const keyLen = end - begin;
  let successor = base.firstSuccessor;
  while (successor !== undefined) {
    const candidate = successor.keys[slot];
    if (
      successor.kinds[slot] === defaultKind &&
      typeof candidate === "string" &&
      candidate.length === keyLen
    ) {
      let match = true;
      for (let i = 0; i < keyLen; i++) {
        if (candidate.charCodeAt(i) !== source.charCodeAt(begin + i)) {
          match = false;
          break;
        }
      }
      if (match) return successor;
    }
    successor = successor.nextSibling;
  }
  return undefined;
}
/** Commit a property value using a transition previously returned by
 * `findParsedDataTransition` on the same freshly constructed JSON object. */
export function commitParsedDataTransition<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  successor: OrdinaryPropertyShape<Key, Value>,
  value: Value,
): void {
  setFastValue<Key, Value>(object, successor.keys.length - 1, value);
  object.internalShape = successor;
  noteStructureChange<Key, Value>(object);
}
/** Fast property append for freshly constructed JSON objects: hits cached
 * default-data shape transitions without re-running `fastKey` or `shapeKeyIndex`
 * (cached transitions exist only for non-numeric keys absent from the base
 * shape), falling back to `createDataProperty` for first-time shapes,
 * duplicate keys, and integer indices. */
export function createParsedDataProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  value: Value,
  hooks: ObjectHooks<Value>,
): boolean {
  if (
    (object.internalFlags & (objectFlagDictionary | objectFlagContracted)) ===
    0
  ) {
    const shape = object.internalShape;
    const base =
      shape === undefined
        ? rootPropertyShape<Key, Value>(object, hooks.undefinedValue)
        : shape;
    const defaultKind =
      propertyWritable | propertyEnumerable | propertyConfigurable;
    const slot = base.keys.length;
    let successor = base.firstSuccessor;
    while (successor !== undefined) {
      if (
        successor.keys[slot] === key &&
        successor.kinds[slot] === defaultKind
      ) {
        setFastValue<Key, Value>(object, slot, value);
        object.internalShape = successor;
        noteStructureChange<Key, Value>(object);
        return true;
      }
      successor = successor.nextSibling;
    }
  }
  return createDataProperty<Key, Value>(object, key, value, hooks);
}
/** Append a data property of shape kind `kind` to an object in fast mode;
 * false, changing nothing, when it cannot take the key. */
function appendFastProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  kind: number,
  value: Value,
  hooks: ObjectHooks<Value>,
): boolean {
  const shape = object.internalShape;
  if (
    (object.internalFlags & objectFlagExtensible) === 0 ||
    !fastKey<Key>(key) ||
    (shape !== undefined && shapeKeyIndex<Key, Value>(shape, key) >= 0)
  )
    return false;
  const base =
    shape === undefined
      ? rootPropertyShape<Key, Value>(object, hooks.undefinedValue)
      : shape;
  if (base.keys.length >= maxFastKeys) return false;
  addFastProperty<Key, Value>(object, base, key, kind, value);
  return true;
}
/** Define a non-enumerable data property, as intrinsics have. */
export function defineHiddenProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  value: Value,
  writable: boolean,
  configurable: boolean,
  hooks: ObjectHooks<Value>,
): "accepted" | "rejected" | "invalid" {
  if (
    object.internalRareSlots?.internalMethods === undefined &&
    (object.internalFlags & (objectFlagDictionary | objectFlagContracted)) ===
      0 &&
    appendFastProperty<Key, Value>(
      object,
      key,
      (writable ? propertyWritable : 0) |
        (configurable ? propertyConfigurable : 0),
      value,
      hooks,
    )
  )
    return "accepted";
  return defineOwnProperty<Key, Value>(
    object,
    key,
    {
      ...emptyUpdate<Value>(hooks.undefinedValue),
      fields: valueField | writableField | enumerableField | configurableField,
      value,
      writable,
      configurable,
    },
    hooks,
  );
}
/** Create or replace an own data property, without invoking setters. */
export function createDataProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  value: Value,
  hooks: ObjectHooks<Value>,
): boolean {
  // A new property on an ordinary extensible object already has a complete,
  // valid descriptor. Existing properties and exotic objects still use
  // DefineOwnProperty for redefinitions, aliases and length constraints.
  if (
    (object.internalFlags & (objectFlagDictionary | objectFlagContracted)) ===
    0
  ) {
    if (
      appendFastProperty<Key, Value>(
        object,
        key,
        propertyWritable | propertyEnumerable | propertyConfigurable,
        value,
        hooks,
      )
    )
      return true;
  } else if (
    object.internalRareSlots?.internalMethods === undefined &&
    object.internalArrayElements === undefined &&
    (object.internalFlags & objectFlagExtensible) !== 0
  ) {
    const rare = object.internalRareSlots;
    const existing = rare === undefined ? undefined : rare.properties;
    if (
      (rare === undefined ||
        (rare.internalColdSlots?.internalDataAliases === undefined &&
          rare.internalColdSlots?.internalPropertyContract === undefined)) &&
      (existing === undefined || !existing.has(key))
    ) {
      const descriptor: Descriptor<Value> = {
        accessor: false,
        value,
        writable: true,
        get: hooks.undefinedValue,
        set: hooks.undefinedValue,
        enumerable: true,
        configurable: true,
      };
      const target =
        existing === undefined
          ? ensureProperties<Key, Value>(object)
          : existing;
      target.set(key, descriptor);
      noteStructureChange<Key, Value>(object);
      return true;
    }
  }
  return (
    defineOwnProperty<Key, Value>(
      object,
      key,
      {
        ...emptyUpdate<Value>(hooks.undefinedValue),
        fields:
          valueField | writableField | enumerableField | configurableField,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      },
      hooks,
    ) === "accepted"
  );
}
/** An object literal site whose properties are all `key: value` data
 * definitions with static keys, and the shape they reached from the
 * prototype's root shape when an evaluation first left the object in fast
 * mode on a shared shape. */
export interface ObjectLiteralSite {
  readonly keys: readonly ScriptPropertyKey[];
  prototype: ScriptObject | undefined;
  root: ScriptShape | undefined;
  shape: ScriptShape | undefined;
  /** Remaining warmup samples for empty `{}` literal slack tracking (0 = settled). */
  slack: number;
  /** Settled inline capacity (`0..8`) for empty `{}` literal sites. */
  capacity: number;
  /** Maximum own key count observed during warmup at an empty `{}` literal site. */
  maxKeys: number;
  /** Most recently allocated warmup sample at an empty `{}` site (cleared once settled). */
  sample: ScriptObject | undefined;
}
export function createObjectLiteralSite(
  keys: readonly ScriptPropertyKey[],
): ObjectLiteralSite {
  return {
    keys,
    prototype: undefined,
    root: undefined,
    shape: undefined,
    slack: 8,
    capacity: 8,
    maxKeys: 0,
    sample: undefined,
  };
}
/** Per-size-class `OrdinaryObject` allocators (`0..7` inline general slots).
 * Native builds bind each to IR `record-new` with the corresponding truncated
 * record variant and GC descriptor; Node builds execute the plain literal. */
export function allocOrdinaryObject0(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalArrayElements: ArrayElements<ScriptPropertyKey, unknown> | undefined,
  internalRareSlots: OrdinaryRareSlots<ScriptPropertyKey, unknown> | undefined,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements,
    internalRareSlots,
    internalPromiseData: undefined,
    internalValue0: undefined,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function allocOrdinaryObject1(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalValue0: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1: undefined,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function allocOrdinaryObject2(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalValue0: unknown,
  internalValue1: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1,
    internalValue2: undefined,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function allocOrdinaryObject3(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalValue0: unknown,
  internalValue1: unknown,
  internalValue2: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1,
    internalValue2,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function createFastPackedArray3(
  internalShape: ScriptShape | undefined,
  internalArrayElements: ArrayElements<ScriptPropertyKey, unknown>,
  internalRareSlots: OrdinaryRareSlots<ScriptPropertyKey, unknown>,
  internalValue0: unknown,
  internalValue1: unknown,
  internalValue2: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags: objectFlagsPackedArrayFast,
    internalArrayElements,
    internalRareSlots,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1,
    internalValue2,
    internalValue3: undefined,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function allocOrdinaryObject4(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalValue0: unknown,
  internalValue1: unknown,
  internalValue2: unknown,
  internalValue3: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1,
    internalValue2,
    internalValue3,
    internalValue4: undefined,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function allocOrdinaryObject5(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalValue0: unknown,
  internalValue1: unknown,
  internalValue2: unknown,
  internalValue3: unknown,
  internalValue4: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1,
    internalValue2,
    internalValue3,
    internalValue4,
    internalValue5: undefined,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function allocOrdinaryObject6(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalValue0: unknown,
  internalValue1: unknown,
  internalValue2: unknown,
  internalValue3: unknown,
  internalValue4: unknown,
  internalValue5: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1,
    internalValue2,
    internalValue3,
    internalValue4,
    internalValue5,
    internalValue6: undefined,
    internalValue7: undefined,
  };
}
export function allocOrdinaryObject7(
  internalShape: ScriptShape | undefined,
  internalFlags: number,
  internalValue0: unknown,
  internalValue1: unknown,
  internalValue2: unknown,
  internalValue3: unknown,
  internalValue4: unknown,
  internalValue5: unknown,
  internalValue6: unknown,
): ScriptObject {
  return {
    internalShape,
    internalFlags,
    internalArrayElements: undefined,
    internalRareSlots: undefined,
    internalPromiseData: undefined,
    internalValue0,
    internalValue1,
    internalValue2,
    internalValue3,
    internalValue4,
    internalValue5,
    internalValue6,
    internalValue7: undefined,
  };
}
/** Look up a prototype's shared root child shape for `capacity` (`0..8`). */
export function prototypeChildShape<Key, Value>(
  prototype: OrdinaryObject<Key, Value> | undefined,
  capacity: number,
): OrdinaryPropertyShape<Key, Value> | undefined {
  if (prototype === undefined) return undefined;
  const rare = prototype.internalRareSlots;
  if (rare === undefined) return undefined;
  if (capacity === propertySlots) return rare.internalChildShape;
  const shapes = rare.internalColdSlots?.internalChildShapes;
  return shapes === undefined ? undefined : shapes[capacity];
}
/** Maximum own key count observed anywhere in a prototype's shared child shape
 * tree (bounded traversal for prototype-based constructor slack tracking). */
export function maxChildShapeKeys<Key, Value>(
  root: OrdinaryPropertyShape<Key, Value> | undefined,
): number {
  if (root === undefined) return 0;
  let maxKeys = root.keys.length;
  const stack: OrdinaryPropertyShape<Key, Value>[] = [root];
  let visited = 0;
  while (stack.length > 0 && visited < 64) {
    const current = stack.pop();
    if (current === undefined) break;
    visited++;
    if (current.keys.length > maxKeys) {
      maxKeys = current.keys.length;
      if (maxKeys >= propertySlots) return propertySlots;
    }
    let child = current.firstSuccessor;
    while (child !== undefined && visited + stack.length < 64) {
      stack.push(child);
      child = child.nextSibling;
    }
  }
  return maxKeys;
}
/** Allocate a fast-mode ScriptObject with `prototype`, pre-resolved `root`
 * shape, and exact inline general-slot `capacity` (`0..8`). */
export function createSizedObjectWithRoot(
  prototype: ScriptObject | undefined,
  root: ScriptShape | undefined,
  capacity: number,
): ScriptObject {
  const effectiveRoot =
    root === undefined && prototype !== undefined
      ? ensurePrototypeChildShapeForCapacity<ScriptPropertyKey, unknown>(
          prototype,
          capacity,
          undefined,
        )
      : root;
  const flags = objectFlagExtensible | objectInlineCapacityFlags(capacity);
  switch (capacity) {
    case 0:
      return allocOrdinaryObject0(effectiveRoot, flags, undefined, undefined);
    case 1:
      return allocOrdinaryObject1(effectiveRoot, flags, undefined);
    case 2:
      return allocOrdinaryObject2(effectiveRoot, flags, undefined, undefined);
    case 3:
      return allocOrdinaryObject3(
        effectiveRoot,
        flags,
        undefined,
        undefined,
        undefined,
      );
    case 4:
      return allocOrdinaryObject4(
        effectiveRoot,
        flags,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    case 5:
      return allocOrdinaryObject5(
        effectiveRoot,
        flags,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    case 6:
      return allocOrdinaryObject6(
        effectiveRoot,
        flags,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    case 7:
      return allocOrdinaryObject7(
        effectiveRoot,
        flags,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    default:
      return {
        internalShape: effectiveRoot,
        internalFlags: objectFlagExtensible,
        internalArrayElements: undefined,
        internalRareSlots: undefined,
        internalPromiseData: undefined,
        internalValue0: undefined,
        internalValue1: undefined,
        internalValue2: undefined,
        internalValue3: undefined,
        internalValue4: undefined,
        internalValue5: undefined,
        internalValue6: undefined,
        internalValue7: undefined,
      };
  }
}
/** Allocate a fast-mode ScriptObject with `prototype` and exact inline
 * general-slot `capacity` (`0..8`), marking `prototype` as used-as-prototype. */
export function createSizedObject(
  prototype: ScriptObject | undefined,
  capacity: number,
): ScriptObject {
  if (
    prototype !== undefined &&
    (prototype.internalFlags & objectFlagUsedAsPrototype) === 0
  )
    markPrototype<ScriptPropertyKey, unknown>(prototype);
  return createSizedObjectWithRoot(
    prototype,
    prototypeChildShape<ScriptPropertyKey, unknown>(prototype, capacity),
    capacity,
  );
}
function createLiteralObject0Slow(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
): ScriptObject {
  if (site.slack > 0) {
    const prev = site.sample;
    if (
      prev !== undefined &&
      (prev.internalFlags & objectFlagDictionary) === 0
    ) {
      const prevShape = prev.internalShape;
      const n = prevShape === undefined ? 0 : prevShape.keys.length;
      if (n > site.maxKeys) site.maxKeys = n;
    }
    site.slack--;
    if (site.slack === 0) {
      site.sample = undefined;
      const settled =
        site.maxKeys > propertySlots ? propertySlots : site.maxKeys;
      site.capacity = settled;
      site.prototype = prototype;
      if ((prototype.internalFlags & objectFlagUsedAsPrototype) === 0)
        markPrototype<ScriptPropertyKey, unknown>(prototype);
      site.root = prototypeChildShape<ScriptPropertyKey, unknown>(
        prototype,
        settled,
      );
      return createSizedObjectWithRoot(prototype, site.root, settled);
    }
    const obj = createObject<ScriptPropertyKey, unknown>(prototype);
    site.sample = obj;
    return obj;
  }
  return createSizedObject(prototype, site.capacity);
}
/** Empty object literal `{}` allocator with 8-sample per-site slack tracking:
 * settles to the observed final inline slot count (`0..8`) and clears its
 * warmup sample reference once settled. */
export function createLiteralObject0(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
): ScriptObject {
  if (site.slack === 0 && site.prototype === prototype) {
    const cap = site.capacity;
    const root =
      site.root ??
      prototypeChildShape<ScriptPropertyKey, unknown>(prototype, cap);
    if (root !== undefined && site.root === undefined) site.root = root;
    if (cap === 0)
      return allocOrdinaryObject0(
        root ??
          ensurePrototypeChildShapeForCapacity<ScriptPropertyKey, unknown>(
            prototype,
            0,
            undefined,
          ),
        objectFlagExtensible | ((8 - 0) << objectInlineCapacityShift),
        undefined,
        undefined,
      );
    return createSizedObjectWithRoot(prototype, root, cap);
  }
  return createLiteralObject0Slow(prototype, site);
}
/** A new ordinary object with `prototype` and the site's keys defined as data
 * properties with `values`, as the literal's CreateDataPropertyOrThrow steps
 * define them on a fresh extensible object (whose prototype they never
 * consult). Shared shapes come from the prototype's root through one
 * transition per key, so an evaluation starting at the root the site
 * recorded reaches the recorded shape: it takes that shape and fills the
 * slots in key order. Any other evaluation defines each key, which also
 * covers duplicate, index-like and too many keys (they never leave a
 * recordable shape). */
export function createLiteralObject(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  values: readonly unknown[],
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  const keys = site.keys;
  if (values.length !== keys.length) throw "OBJECT_LITERAL_INVARIANT";
  const capacity = keys.length > propertySlots ? propertySlots : keys.length;
  const object = createSizedObject(prototype, capacity);
  const shape = site.shape;
  if (
    shape !== undefined &&
    shape.inlineCapacity === capacity &&
    object.internalShape === site.root
  ) {
    for (let index = 0; index < keys.length; index++)
      setFastValue<ScriptPropertyKey, unknown>(object, index, values[index]);
    object.internalShape = shape;
    return object;
  }
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key === undefined) throw "OBJECT_LITERAL_INVARIANT";
    if (
      !createDataProperty<ScriptPropertyKey, unknown>(
        object,
        key,
        values[index],
        hooks,
      )
    )
      throw "OBJECT_LITERAL_INVARIANT";
  }
  const reached = object.internalShape;
  if (
    (object.internalFlags & objectFlagDictionary) === 0 &&
    reached !== undefined &&
    reached.shared &&
    reached.inlineCapacity === capacity &&
    reached.keys.length === keys.length
  ) {
    site.prototype = prototype;
    site.root = prototypeChildShape<ScriptPropertyKey, unknown>(
      prototype,
      capacity,
    );
    site.shape = reached;
  }
  return object;
}
/** A site record for an inlined constructor allocating an ordinary object
 * directly in its final shape after verifying the prototype chain has no
 * exotic objects, accessors, or non-writable data properties for `keys`. */
export interface ConstructSite {
  readonly constructKeys: readonly ScriptPropertyKey[];
  readonly constructEpochRef: PropertyEpoch;
  constructCtor: ScriptObject | undefined;
  constructProto: ScriptObject | undefined;
  constructRoot: ScriptShape | undefined;
  constructShape: ScriptShape | undefined;
  constructEpoch: number;
}
export function createConstructSite(
  keys: readonly ScriptPropertyKey[],
): ConstructSite {
  return {
    constructKeys: keys,
    constructEpochRef: propertyEpoch,
    constructCtor: undefined,
    constructProto: undefined,
    constructRoot: undefined,
    constructShape: undefined,
    constructEpoch: -1,
  };
}
/** A site record for an epoch-guarded static global-root member chain
 * (`A.B` .. `A.B.C.D`). Native code binds `cachedGlobalChain` to IR
 * `global-chain`, which checks `chainEpoch === chainEpochRef.propertyEpochTick` and
 * `chainCell.value === chainRoot` before returning `chainValue`. */
export interface GlobalChainCache {
  readonly chainEpochRef: PropertyEpoch;
  chainEpoch: number;
  chainCell: Descriptor<unknown> | undefined;
  chainRoot: ScriptObject | undefined;
  chainValue: unknown;
  chainInvalidations: number;
}
export function createGlobalChainCache(): GlobalChainCache {
  return {
    chainEpochRef: propertyEpoch,
    chainEpoch: -1,
    chainCell: undefined,
    chainRoot: undefined,
    chainValue: undefined,
    chainInvalidations: 0,
  };
}
/** Shared per-script epoch record for watched top-level classic-script
 * primitive constants (`STATE_HELD = 4`, `Direction.FORWARD = 1`). Starts
 * disarmed (`constEpoch = -1`) until every watched constant initializer has
 * executed and verified cleanly; any subsequent mutation, deletion,
 * `defineProperty`, or global lexical shadowing bumps
 * `globalConstantEpoch.propertyEpochTick`, invalidating `constEpoch === constEpochRef.propertyEpochTick`
 * in one check. */
export interface GlobalConstantEpoch {
  readonly constEpochRef: PropertyEpoch;
  constEpoch: number;
  watchedCount: number;
  watchEpoch: number;
}
export function createGlobalConstantEpoch(): GlobalConstantEpoch {
  return {
    constEpochRef: globalConstantEpoch,
    constEpoch: -1,
    watchedCount: 0,
    watchEpoch: -1,
  };
}
/** Advance the shared prototype/global-structure epoch (called on global
 * lexical declaration/deletion so `GlobalChainCache` and `GlobalConstantEpoch`
 * invalidate immediately). */
export function bumpPropertyEpoch(): void {
  propertyEpoch.propertyEpochTick++;
  globalConstantEpoch.propertyEpochTick++;
}
/** A 2-entry per-site cache mapping fast-mode `ScriptShape`s to packed 4-bit
 * inline slot indices (`0..7`) for up to 8 own data properties of an object. */
export interface ShapeGroupCache {
  readonly groupKeys: readonly string[];
  readonly groupWrittenMask: number;
  groupShape0: ScriptShape | undefined;
  groupSlots0: number;
  groupShape1: ScriptShape | undefined;
  groupSlots1: number;
  groupMisses: number;
}
export function createShapeGroupCache(
  keys: readonly string[],
  writtenMask: number,
): ShapeGroupCache {
  return {
    groupKeys: keys,
    groupWrittenMask: writtenMask,
    groupShape0: undefined,
    groupSlots0: 0,
    groupShape1: undefined,
    groupSlots1: 0,
    groupMisses: 0,
  };
}
/** A 4-entry epoch-guarded shape-keyed dispatch site for inlined method calls. */
export interface MethodDispatchSite {
  readonly dispatchEpochRef: PropertyEpoch;
  dispatchEpoch: number;
  readonly dispatchWitness: ScriptObject | undefined;
  dispatchShape0: ScriptShape | undefined;
  dispatchShape1: ScriptShape | undefined;
  dispatchShape2: ScriptShape | undefined;
  dispatchShape3: ScriptShape | undefined;
  dispatchTarget0: number;
  dispatchTarget1: number;
  dispatchTarget2: number;
  dispatchTarget3: number;
  dispatchMisses: number;
}
export function createMethodDispatchSite(): MethodDispatchSite {
  return {
    dispatchEpochRef: propertyEpoch,
    dispatchEpoch: -1,
    dispatchWitness: undefined,
    dispatchShape0: undefined,
    dispatchShape1: undefined,
    dispatchShape2: undefined,
    dispatchShape3: undefined,
    dispatchTarget0: -1,
    dispatchTarget1: -1,
    dispatchTarget2: -1,
    dispatchTarget3: -1,
    dispatchMisses: 0,
  };
}
/** A 4-entry epoch-guarded shape-keyed dispatch site for non-inlined script
 * method calls, caching `(shape -> callee, ObjectScriptCall / ObjectRegisterCall)`. */
export interface CallDispatchSite {
  readonly dispatchEpochRef: PropertyEpoch;
  dispatchEpoch: number;
  dispatchShape0: ScriptShape | undefined;
  dispatchShape1: ScriptShape | undefined;
  dispatchShape2: ScriptShape | undefined;
  dispatchShape3: ScriptShape | undefined;
  callCallee0: ScriptObject | undefined;
  callCallee1: ScriptObject | undefined;
  callCallee2: ScriptObject | undefined;
  callCallee3: ScriptObject | undefined;
  callEntry0: ObjectScriptCall<unknown> | undefined;
  callEntry1: ObjectScriptCall<unknown> | undefined;
  callEntry2: ObjectScriptCall<unknown> | undefined;
  callEntry3: ObjectScriptCall<unknown> | undefined;
  callInvoke0: ObjectRegisterCall<unknown> | undefined;
  callInvoke1: ObjectRegisterCall<unknown> | undefined;
  callInvoke2: ObjectRegisterCall<unknown> | undefined;
  callInvoke3: ObjectRegisterCall<unknown> | undefined;
  callWideInvoke0: ObjectWideRegisterCall<unknown> | undefined;
  callWideInvoke1: ObjectWideRegisterCall<unknown> | undefined;
  callWideInvoke2: ObjectWideRegisterCall<unknown> | undefined;
  callWideInvoke3: ObjectWideRegisterCall<unknown> | undefined;
  dispatchMisses: number;
}
export function createCallDispatchSite(): CallDispatchSite {
  return {
    dispatchEpochRef: propertyEpoch,
    dispatchEpoch: -1,
    dispatchShape0: undefined,
    dispatchShape1: undefined,
    dispatchShape2: undefined,
    dispatchShape3: undefined,
    callCallee0: undefined,
    callCallee1: undefined,
    callCallee2: undefined,
    callCallee3: undefined,
    callEntry0: undefined,
    callEntry1: undefined,
    callEntry2: undefined,
    callEntry3: undefined,
    callInvoke0: undefined,
    callInvoke1: undefined,
    callInvoke2: undefined,
    callInvoke3: undefined,
    callWideInvoke0: undefined,
    callWideInvoke1: undefined,
    callWideInvoke2: undefined,
    callWideInvoke3: undefined,
    dispatchMisses: 0,
  };
}
function createLiteralObject1Slow(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  return createLiteralObject(prototype, site, [v0], hooks);
}
function createLiteralObject2Slow(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  v1: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  return createLiteralObject(prototype, site, [v0, v1], hooks);
}
function createLiteralObject3Slow(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  return createLiteralObject(prototype, site, [v0, v1, v2], hooks);
}
function createLiteralObject4Slow(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  v3: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  return createLiteralObject(prototype, site, [v0, v1, v2, v3], hooks);
}
/** Direct fixed-arity static-key object literal constructors (1..4 keys):
 * bypass temporary value lists, `createObject`, and `setFastValue` once the
 * site has recorded its shared shape from `prototype`'s root child shape.
 * Cold miss paths live in separate helpers so IR inlining expands the fast
 * path directly at literal sites. */
export function createLiteralObject1(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  const shape = site.shape;
  if (shape !== undefined && site.prototype === prototype)
    return allocOrdinaryObject1(
      shape,
      objectFlagExtensible | ((8 - 1) << objectInlineCapacityShift),
      v0,
    );
  return createLiteralObject1Slow(prototype, site, v0, hooks);
}
export function createLiteralObject2(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  v1: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  const shape = site.shape;
  if (shape !== undefined && site.prototype === prototype)
    return allocOrdinaryObject2(
      shape,
      objectFlagExtensible | ((8 - 2) << objectInlineCapacityShift),
      v0,
      v1,
    );
  return createLiteralObject2Slow(prototype, site, v0, v1, hooks);
}
export function createLiteralObject3(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  const shape = site.shape;
  if (shape !== undefined && site.prototype === prototype)
    return allocOrdinaryObject3(
      shape,
      objectFlagExtensible | ((8 - 3) << objectInlineCapacityShift),
      v0,
      v1,
      v2,
    );
  return createLiteralObject3Slow(prototype, site, v0, v1, v2, hooks);
}
export function createLiteralObject4(
  prototype: ScriptObject,
  site: ObjectLiteralSite,
  v0: unknown,
  v1: unknown,
  v2: unknown,
  v3: unknown,
  hooks: ObjectHooks<unknown>,
): ScriptObject {
  const shape = site.shape;
  if (shape !== undefined && site.prototype === prototype)
    return allocOrdinaryObject4(
      shape,
      objectFlagExtensible | ((8 - 4) << objectInlineCapacityShift),
      v0,
      v1,
      v2,
      v3,
    );
  return createLiteralObject4Slow(prototype, site, v0, v1, v2, v3, hooks);
}
/** Define one literal accessor half; the other half survives repeated definitions. */
export function createAccessorProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  value: Value,
  setter: boolean,
  hooks: ObjectHooks<Value>,
): boolean {
  return (
    defineOwnProperty<Key, Value>(
      object,
      key,
      {
        fields: (setter ? 8 : 4) | 16 | 32,
        value: hooks.undefinedValue,
        writable: false,
        get: setter ? hooks.undefinedValue : value,
        set: setter ? value : hooks.undefinedValue,
        enumerable: true,
        configurable: true,
      },
      hooks,
    ) === "accepted"
  );
}
export function deleteProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): boolean {
  const method = object.internalRareSlots?.internalMethods?.deleteProperty;
  if (method !== undefined) return method(object, key);
  return ordinaryDeleteProperty<Key, Value>(object, key);
}
export function ordinaryDeleteProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): boolean {
  if ((object.internalFlags & objectFlagContracted) !== 0) {
    const rare = object.internalRareSlots;
    const contract =
      rare === undefined
        ? undefined
        : rare.internalColdSlots?.internalPropertyContract;
    if (contract === undefined) {
      if (restoreObservedPackedArray<Key, Value>(object) === undefined) {
        noteObservedObjectMutation<Key, Value>(object);
        object.internalFlags &= ~objectFlagContracted;
        if ((object.internalFlags & objectFlagDictionary) === 0) {
          const shape = object.internalShape;
          if (shape !== undefined && shape.uncontractedShape !== undefined) {
            object.internalShape = shape.uncontractedShape;
            noteStructureChange<Key, Value>(object);
          }
        }
      }
    } else {
      const contracted =
        rare === undefined
          ? undefined
          : rare.internalColdSlots?.internalContractedElements;
      if (contracted !== undefined) {
        if (key === contracted.keys.lengthKey)
          return failPropertyOperation(4, key);
        const index = contracted.keys.index(key);
        if (index >= 0) {
          const count = arrayElementCount<Key, Value>(contracted);
          if (index >= count) return true;
          if (index === count - 1) {
            if (!contract.canDelete(key)) return failPropertyOperation(4, key);
            truncateArrayElements<Key, Value>(contracted, index);
            noteObservedObjectMutation<Key, Value>(object);
            return true;
          }
        }
        unpackContractedElements<Key, Value>(object);
      }
      if ((object.internalFlags & objectFlagDictionary) === 0)
        useDictionaryProperties<Key, Value>(object);
    }
  }
  const elements = object.internalArrayElements;
  if (elements !== undefined) {
    if (key === elements.keys.lengthKey) return failPropertyOperation(4, key);
    const index = elements.keys.index(key);
    if (index >= 0) {
      const count = arrayElementCount<Key, Value>(elements);
      if (index >= count) return true;
      if (index === count - 1) {
        truncateArrayElements<Key, Value>(elements, index);
        return true;
      }
      unpackArrayElements<Key, Value>(object, elements);
    }
  }
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    const index =
      shape === undefined ? -1 : shapeKeyIndex<Key, Value>(shape, key);
    if (shape === undefined || index < 0) return true;
    if (((shape.kinds[index] ?? 0) & propertyConfigurable) === 0)
      return failPropertyOperation(4, key);
    useDictionaryProperties<Key, Value>(object);
  }
  const rare = object.internalRareSlots;
  const properties = rare === undefined ? undefined : rare.properties;
  const descriptor = properties === undefined ? undefined : properties.get(key);
  if (descriptor === undefined) return true;
  if (!descriptor.configurable) return failPropertyOperation(4, key);
  const contract =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalPropertyContract;
  if (contract !== undefined && !contract.canDelete(key))
    return failPropertyOperation(4, key);
  if (properties !== undefined) properties.delete(key);
  noteObservedObjectMutation<Key, Value>(object);
  const deletedWatch = descriptor.watchState;
  if (deletedWatch !== undefined && (deletedWatch & 1) !== 0)
    globalConstantEpoch.propertyEpochTick++;
  noteStructureChange<Key, Value>(object);
  const aliases =
    rare === undefined
      ? undefined
      : rare.internalColdSlots?.internalDataAliases;
  if (aliases !== undefined) aliases.delete(key);
  return true;
}
export function preventExtensions<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): boolean {
  const method = object.internalRareSlots?.internalMethods?.preventExtensions;
  if (method !== undefined) return method(object);
  // Cached transitions rely on fast-mode objects being extensible.
  if (
    object.internalRareSlots?.internalColdSlots?.internalContractedElements !==
    undefined
  )
    unpackContractedElements<Key, Value>(object);
  useDictionaryProperties<Key, Value>(object);
  object.internalShape = undefined;
  object.internalFlags &= ~objectFlagExtensible;
  return true;
}
export function isExtensible<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): boolean {
  const method = object.internalRareSlots?.internalMethods?.isExtensible;
  return method === undefined
    ? (object.internalFlags & objectFlagExtensible) !== 0
    : method(object);
}
export function getPrototype<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): OrdinaryObject<Key, Value> | undefined {
  const method = object.internalRareSlots?.internalMethods?.getPrototype;
  return method === undefined
    ? objectPrototype<Key, Value>(object)
    : method(object);
}
export function setPrototype<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  prototype: OrdinaryObject<Key, Value> | undefined,
): boolean {
  const method = object.internalRareSlots?.internalMethods?.setPrototype;
  if (method !== undefined) return method(object, prototype);
  if (objectPrototype<Key, Value>(object) === prototype) return true;
  const rare = object.internalRareSlots;
  const cold = rare === undefined ? undefined : rare.internalColdSlots;
  if (
    (cold !== undefined && cold.internalImmutablePrototype) ||
    (object.internalFlags & objectFlagExtensible) === 0
  )
    return false;
  let cursor = prototype;
  while (cursor !== undefined) {
    if (cursor === object) return false;
    // OrdinarySetPrototypeOf stops at a non-ordinary [[GetPrototypeOf]].
    if (cursor.internalRareSlots?.internalMethods?.getPrototype !== undefined)
      break;
    cursor = objectPrototype<Key, Value>(cursor);
  }
  noteObservedObjectMutation<Key, Value>(object);
  if (rare?.internalColdSlots?.internalPropertyContract !== undefined)
    contractObservationEpoch.value++;
  if (
    (object.internalFlags & objectFlagContracted) !== 0 &&
    rare?.internalColdSlots?.internalPropertyContract === undefined
  ) {
    object.internalFlags &= ~objectFlagContracted;
    if ((object.internalFlags & objectFlagDictionary) === 0) {
      const curShape = object.internalShape;
      if (curShape !== undefined && curShape.uncontractedShape !== undefined)
        object.internalShape = curShape.uncontractedShape;
    }
  }
  if (
    prototype !== undefined &&
    (prototype.internalFlags & objectFlagUsedAsPrototype) === 0
  )
    markPrototype<Key, Value>(prototype);
  // Shapes grow from the prototype's root: replay the keys from the new one.
  if (
    (object.internalFlags & objectFlagContracted) !== 0 &&
    (object.internalFlags & objectFlagDictionary) === 0
  )
    useDictionaryProperties<Key, Value>(object);
  const shape = object.internalShape;
  if (
    (object.internalFlags & objectFlagDictionary) === 0 &&
    shape !== undefined
  ) {
    object.internalShape = replayPropertyShape<Key, Value>(
      object,
      shape,
      -1,
      0,
      prototype,
      true,
    );
    if (object.internalRareSlots !== undefined)
      ensureRareSlots<Key, Value>(object).prototype = undefined;
  } else if ((object.internalFlags & objectFlagDictionary) === 0) {
    // An empty prototype grows a private shape when it gets a property.
    const nextShape =
      prototype === undefined ||
      (object.internalFlags & objectFlagUsedAsPrototype) !== 0
        ? undefined
        : prototype.internalRareSlots?.internalChildShape;
    object.internalShape = nextShape;
    if (nextShape === undefined) {
      if (prototype !== undefined || object.internalRareSlots !== undefined)
        ensureRareSlots<Key, Value>(object).prototype = prototype;
    } else if (object.internalRareSlots !== undefined) {
      ensureRareSlots<Key, Value>(object).prototype = undefined;
    }
  } else {
    object.internalShape = undefined;
    ensureRareSlots<Key, Value>(object).prototype = prototype;
  }
  noteStructureChange<Key, Value>(object);
  return true;
}
/** Freeze only the prototype identity; own properties can remain extensible. */
export function makePrototypeImmutable<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): void {
  ensureColdSlots<Key, Value>(object).internalImmutablePrototype = true;
}
/** Ordinary prototype membership excludes the receiver itself. */
export function hasPrototype<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  prototype: OrdinaryObject<Key, Value>,
): boolean {
  let cursor = getPrototype<Key, Value>(object);
  while (cursor !== undefined) {
    if (cursor === prototype) return true;
    cursor = getPrototype<Key, Value>(cursor);
  }
  return false;
}
export function hasProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): boolean {
  let cursor: OrdinaryObject<Key, Value> | undefined = object;
  while (cursor !== undefined) {
    const method = cursor.internalRareSlots?.internalMethods?.hasProperty;
    if (method !== undefined) return method(cursor, key);
    if (
      (cursor.internalFlags & (objectFlagDictionary | objectFlagArrayData)) ===
      0
    ) {
      const shape = cursor.internalShape;
      if (shape !== undefined && shapeKeyIndex<Key, Value>(shape, key) >= 0)
        return true;
      cursor = objectPrototype<Key, Value>(cursor);
      continue;
    }
    if (
      cursor.internalRareSlots?.internalMethods?.getOwnProperty === undefined
        ? ordinaryHasOwnProperty<Key, Value>(cursor, key)
        : getOwnProperty<Key, Value>(cursor, key) !== undefined
    )
      return true;
    cursor = getPrototype<Key, Value>(cursor);
  }
  return false;
}
/** A per-site cache of one object's own data property cell. Valid while the
 * object's property epoch is unchanged; the cell's [[Value]] is read live. */
export interface PropertyCellCache<Key, Value> {
  object: OrdinaryObject<Key, Value> | undefined;
  epoch: number;
  cell: Descriptor<Value> | undefined;
}
export function createPropertyCellCache<Key, Value>(): PropertyCellCache<
  Key,
  Value
> {
  return { object: undefined, epoch: 0, cell: undefined };
}
/** The cached cell when it is still the live own data descriptor of object. */
export function cachedPropertyCell<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  cache: PropertyCellCache<Key, Value>,
): Descriptor<Value> | undefined {
  return cache.object === object &&
    cache.epoch === objectPropertyEpoch<Key, Value>(object)
    ? cache.cell
    : undefined;
}
/** Look up and cache an own data property of an entirely ordinary
 * dictionary-mode object without arguments aliases; undefined (and nothing
 * cached) otherwise. */
export function refreshPropertyCell<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  cache: PropertyCellCache<Key, Value>,
): Descriptor<Value> | undefined {
  const rare = object.internalRareSlots;
  if (
    (object.internalFlags & objectFlagDictionary) === 0 ||
    object.internalRareSlots?.internalMethods !== undefined ||
    (rare !== undefined &&
      (rare.internalColdSlots?.internalDataAliases !== undefined ||
        rare.internalColdSlots?.internalPropertyContract !== undefined))
  )
    return undefined;
  const properties = rare === undefined ? undefined : rare.properties;
  const descriptor = properties === undefined ? undefined : properties.get(key);
  if (descriptor === undefined || descriptor.accessor) return undefined;
  cache.object = object;
  cache.epoch = objectPropertyEpoch<Key, Value>(object);
  cache.cell = descriptor;
  return descriptor;
}
/** Replace [[Value]] of a stored writable data descriptor in place. */
export function writePropertyCell<Value>(
  cell: Descriptor<Value>,
  value: Value,
): void {
  cell.value = value;
  const state = cell.watchState;
  if (state !== undefined && (state & 1) !== 0) {
    cell.watchState = state + 1;
    propertyEpoch.propertyEpochTick++;
    globalConstantEpoch.propertyEpochTick++;
  }
}

/** Attributes a shape records for a fast-mode key: an open bit set, and
 * transitions key on the exact kind, so a new bit gives new shapes. */
export const propertyWritable = 1;
export const propertyEnumerable = 2;
const propertyConfigurable = 4;
/** An accessor: its descriptor stays in `properties` and its value slot
 * holds no value. */
export const propertyAccessor = 8;
/** Kinds whose value is not a plain general value in the object's own value
 * slots, so site caches, cached stores and cached transitions leave them to
 * the ordinary lookup. Kinds added later for values held elsewhere or for
 * checked stores (docs/design-typed-classes.md, record-backed views) belong
 * in this mask until generated code learns their hit sequences. */
const propertyNotInlineData = propertyAccessor;
/** Whether a key of this kind holds a writable plain data value in place,
 * which cached stores may overwrite and cached transitions may shadow. */
function inlineWritableData(kind: number): boolean {
  return (
    (kind & propertyWritable) !== 0 && (kind & propertyNotInlineData) === 0
  );
}
/** Fast-mode objects past this many keys move to dictionary mode, so a key
 * lookup stays a bounded scan of the shape. */
const maxFastKeys = 128;
/** Keys fast mode holds: symbols and strings other than canonical numeric
 * strings (numeric keys use the dictionary's indexed view). */
function fastKey<Key>(key: Key): boolean {
  const candidate: unknown = key;
  return (
    typeof candidate !== "string" ||
    canonicalNumericIndex(candidate) === undefined
  );
}
/** The shape kind of a complete descriptor. */
function descriptorKind<Value>(descriptor: Descriptor<Value>): number {
  return (
    (descriptor.accessor
      ? propertyAccessor
      : descriptor.writable
        ? propertyWritable
        : 0) |
    (descriptor.enumerable ? propertyEnumerable : 0) |
    (descriptor.configurable ? propertyConfigurable : 0)
  );
}
/** Shapes past this many keys find a key through a hashed index; smaller
 * ones scan their keys. */
const indexedShapeKeys = 8;
/** The position of `key` in the shape, or -1. */
export function shapeKeyIndex<Key, Value>(
  shape: OrdinaryPropertyShape<Key, Value>,
  key: Key,
): number {
  const keys = shape.keys;
  if (keys.length <= indexedShapeKeys) return keys.indexOf(key);
  const candidate: unknown = key;
  if (typeof candidate === "string") {
    const existing = shape.index;
    const index =
      existing === undefined ? indexShapeKeys<Key, Value>(shape) : existing;
    const position = index.get(candidate);
    return position === undefined ? -1 : position;
  }
  return keys.indexOf(key);
}
function indexShapeKeys<Key, Value>(
  shape: OrdinaryPropertyShape<Key, Value>,
): Map<string, number> {
  const index = new Map<string, number>();
  for (let position = 0; position < shape.keys.length; position++) {
    const candidate: unknown = shape.keys[position];
    if (typeof candidate === "string") index.set(candidate, position);
  }
  shape.index = index;
  return index;
}
/** Records a structural change of the object's own properties. */
function noteStructureChange<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): void {
  const rare = object.internalRareSlots;
  if (rare !== undefined) {
    const writable = rare.internalShared
      ? ensureRareSlots<Key, Value>(object)
      : rare;
    writable.internalPropertyEpoch++;
    if (writable.internalIndexedProperties !== undefined)
      writable.internalIndexedProperties = undefined;
  }
  if (
    (object.internalFlags &
      (objectFlagUsedAsPrototype | objectFlagGlobalStructure)) !==
    0
  )
    propertyEpoch.propertyEpochTick++;
}
/** In-place value slots per object (internalValue0..7). storedValue and
 * setFastValue are the only places that locate a key's value from its
 * shape position, the extension point for values held outside the
 * object's own slots. */
export const propertySlots: number = 8;
/** Slots per PropertySpill chunk. */
const propertySpillSlots = 16;
function createPropertySpill<Value>(): PropertySpill<Value> {
  return {
    next: undefined,
    v0: undefined,
    v1: undefined,
    v2: undefined,
    v3: undefined,
    v4: undefined,
    v5: undefined,
    v6: undefined,
    v7: undefined,
    v8: undefined,
    v9: undefined,
    v10: undefined,
    v11: undefined,
    v12: undefined,
    v13: undefined,
    v14: undefined,
    v15: undefined,
  };
}
export function readSpillSlot<Value>(
  spill: PropertySpill<Value>,
  slot: number,
): Value | undefined {
  switch (slot) {
    case 0:
      return spill.v0;
    case 1:
      return spill.v1;
    case 2:
      return spill.v2;
    case 3:
      return spill.v3;
    case 4:
      return spill.v4;
    case 5:
      return spill.v5;
    case 6:
      return spill.v6;
    case 7:
      return spill.v7;
    case 8:
      return spill.v8;
    case 9:
      return spill.v9;
    case 10:
      return spill.v10;
    case 11:
      return spill.v11;
    case 12:
      return spill.v12;
    case 13:
      return spill.v13;
    case 14:
      return spill.v14;
    case 15:
      return spill.v15;
  }
  throw "PROPERTY_VALUE_INDEX_INVARIANT";
}
function writeSpillSlot<Value>(
  spill: PropertySpill<Value>,
  slot: number,
  value: Value,
): void {
  switch (slot) {
    case 0:
      spill.v0 = value;
      return;
    case 1:
      spill.v1 = value;
      return;
    case 2:
      spill.v2 = value;
      return;
    case 3:
      spill.v3 = value;
      return;
    case 4:
      spill.v4 = value;
      return;
    case 5:
      spill.v5 = value;
      return;
    case 6:
      spill.v6 = value;
      return;
    case 7:
      spill.v7 = value;
      return;
    case 8:
      spill.v8 = value;
      return;
    case 9:
      spill.v9 = value;
      return;
    case 10:
      spill.v10 = value;
      return;
    case 11:
      spill.v11 = value;
      return;
    case 12:
      spill.v12 = value;
      return;
    case 13:
      spill.v13 = value;
      return;
    case 14:
      spill.v14 = value;
      return;
    case 15:
      spill.v15 = value;
      return;
  }
  throw "PROPERTY_VALUE_INDEX_INVARIANT";
}
export function storedValue<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  index: number,
): Value | undefined {
  const capacity = objectInlineCapacity<Key, Value>(object);
  if (index < capacity) {
    switch (index) {
      case 0:
        return object.internalValue0;
      case 1:
        return object.internalValue1;
      case 2:
        return object.internalValue2;
      case 3:
        return object.internalValue3;
      case 4:
        return object.internalValue4;
      case 5:
        return object.internalValue5;
      case 6:
        return object.internalValue6;
      case 7:
        return object.internalValue7;
    }
  }
  const spillIndex = index - capacity;
  let chunkIndex = spillIndex >>> 4;
  const rare = object.internalRareSlots;
  let chunk: PropertySpill<Value> | undefined =
    rare === undefined ? undefined : rare.internalValues;
  while (chunkIndex > 0 && chunk !== undefined) {
    chunk = chunk.next;
    chunkIndex--;
  }
  return chunk === undefined
    ? undefined
    : readSpillSlot<Value>(chunk, spillIndex & (propertySpillSlots - 1));
}
/** The value of the shape's key at index of a fast-mode object. */
function fastValue<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  shape: OrdinaryPropertyShape<Key, Value>,
  index: number,
): Value {
  const value = storedValue<Key, Value>(object, index);
  return value === undefined ? shape.undefinedValue : value;
}
/** Store the value of the shape's key at index. Indices past the in-place
 * slots extend linked PropertySpill chunks in order. */
export function setFastValue<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  index: number,
  value: Value,
): void {
  if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
    propertyEpoch.propertyEpochTick++;
  const capacity = objectInlineCapacity<Key, Value>(object);
  if (index < capacity) {
    switch (index) {
      case 0:
        object.internalValue0 = value;
        return;
      case 1:
        object.internalValue1 = value;
        return;
      case 2:
        object.internalValue2 = value;
        return;
      case 3:
        object.internalValue3 = value;
        return;
      case 4:
        object.internalValue4 = value;
        return;
      case 5:
        object.internalValue5 = value;
        return;
      case 6:
        object.internalValue6 = value;
        return;
      case 7:
        object.internalValue7 = value;
        return;
    }
  }
  const spillIndex = index - capacity;
  let chunkIndex = spillIndex >>> 4;
  let chunk: PropertySpill<Value>;
  const rare = ensureRareSlots<Key, Value>(object);
  const existing = rare.internalValues;
  if (existing === undefined) {
    if (spillIndex !== 0) throw "PROPERTY_VALUE_INDEX_INVARIANT";
    const created = createPropertySpill<Value>();
    rare.internalValues = created;
    chunk = created;
  } else chunk = existing;
  while (chunkIndex > 0) {
    const next = chunk.next;
    if (next === undefined) {
      if (chunkIndex !== 1 || (spillIndex & (propertySpillSlots - 1)) !== 0)
        throw "PROPERTY_VALUE_INDEX_INVARIANT";
      const created = createPropertySpill<Value>();
      chunk.next = created;
      chunk = created;
    } else chunk = next;
    chunkIndex--;
  }
  writeSpillSlot<Value>(chunk, spillIndex & (propertySpillSlots - 1), value);
}
/** A fast-mode property as a (fresh) data descriptor. */
function fastDescriptor<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  shape: OrdinaryPropertyShape<Key, Value>,
  index: number,
): Descriptor<Value> {
  const kind = shape.kinds[index] ?? 0;
  if ((kind & propertyAccessor) !== 0)
    return fastAccessor<Key, Value>(object, shape, index);
  return {
    accessor: false,
    value: fastValue<Key, Value>(object, shape, index),
    writable: (kind & propertyWritable) !== 0,
    get: shape.undefinedValue,
    set: shape.undefinedValue,
    enumerable: (kind & propertyEnumerable) !== 0,
    configurable: (kind & propertyConfigurable) !== 0,
  };
}
/** The stored descriptor of a fast-mode accessor. */
function fastAccessor<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  shape: OrdinaryPropertyShape<Key, Value>,
  index: number,
): Descriptor<Value> {
  const key = shape.keys[index];
  const properties = object.internalRareSlots?.properties;
  const descriptor =
    key === undefined || properties === undefined
      ? undefined
      : properties.get(key);
  if (descriptor === undefined || !descriptor.accessor)
    throw "FAST_ACCESSOR_INVARIANT";
  return descriptor;
}
function addFastProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  shape: OrdinaryPropertyShape<Key, Value>,
  key: Key,
  kind: number,
  value: Value,
): void {
  setFastValue<Key, Value>(object, shape.keys.length, value);
  object.internalShape = transitionPropertyShape<Key, Value>(shape, key, kind);
  noteStructureChange<Key, Value>(object);
}
/** The object's keys grown again from its prototype's root, with key
 * `index` given `kind` (index -1 keeps every kind). Values keep their
 * slots. */
function replayPropertyShape<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  shape: OrdinaryPropertyShape<Key, Value>,
  index: number,
  kind: number,
  overridePrototype?: OrdinaryObject<Key, Value> | undefined,
  useOverridePrototype: boolean = false,
): OrdinaryPropertyShape<Key, Value> {
  let next = rootPropertyShape<Key, Value>(
    object,
    shape.undefinedValue,
    overridePrototype,
    useOverridePrototype,
  );
  for (let position = 0; position < shape.keys.length; position++) {
    const key = shape.keys[position];
    if (key === undefined) throw "PROPERTY_KEY_INVARIANT";
    const keyKind = position === index ? kind : (shape.kinds[position] ?? 0);
    next = transitionPropertyShape<Key, Value>(next, key, keyKind);
  }
  return next;
}
function reshapeFastProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  shape: OrdinaryPropertyShape<Key, Value>,
  index: number,
  kind: number,
): void {
  object.internalShape = replayPropertyShape<Key, Value>(
    object,
    shape,
    index,
    kind,
  );
  noteStructureChange<Key, Value>(object);
}
/** Note that object is a [[Prototype]]: from now on it grows private shapes,
 * which cached transitions never start at, and its structural changes bump
 * propertyEpoch. */
export function markPrototype<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): void {
  if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0) return;
  object.internalFlags |= objectFlagUsedAsPrototype;
  const shape = object.internalShape;
  if (
    (object.internalFlags & objectFlagDictionary) === 0 &&
    shape !== undefined
  )
    object.internalShape = replayPropertyShape<Key, Value>(
      object,
      shape,
      -1,
      0,
    );
}
/** Move the object's own properties to descriptor storage, permanently. */
export function useDictionaryProperties<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): void {
  if ((object.internalFlags & objectFlagDictionary) !== 0) return;
  const shape = object.internalShape;
  const existing = object.internalRareSlots?.properties;
  const properties =
    existing === undefined ? ensureProperties<Key, Value>(object) : existing;
  if (shape !== undefined) {
    const keys = shape.keys;
    if (existing === undefined) {
      // No accessors stored in properties: populate directly in shape order.
      const kinds = shape.kinds;
      const undef = shape.undefinedValue;
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        if (key === undefined) throw "PROPERTY_KEY_INVARIANT";
        const kind = kinds[index] ?? 0;
        const raw = storedValue<Key, Value>(object, index);
        properties.set(key, {
          accessor: false,
          value: raw === undefined ? undef : raw,
          writable: (kind & propertyWritable) !== 0,
          get: undef,
          set: undef,
          enumerable: (kind & propertyEnumerable) !== 0,
          configurable: (kind & propertyConfigurable) !== 0,
        });
      }
    } else {
      // Accessors are already stored; insert every key in shape order.
      const descriptors: Descriptor<Value>[] = [];
      for (let index = 0; index < keys.length; index++)
        descriptors.push(fastDescriptor<Key, Value>(object, shape, index));
      properties.clear();
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index],
          descriptor = descriptors[index];
        if (key === undefined || descriptor === undefined)
          throw "PROPERTY_KEY_INVARIANT";
        properties.set(key, descriptor);
      }
    }
  }
  const proto = objectPrototype<Key, Value>(object);
  object.internalFlags |= objectFlagDictionary;
  object.internalShape = undefined;
  const dictRare = ensureRareSlots<Key, Value>(object);
  dictRare.prototype = proto;
  if (dictRare.internalValues !== undefined)
    dictRare.internalValues = undefined;
  const capacity = objectInlineCapacity<Key, Value>(object);
  if (capacity > 0) object.internalValue0 = undefined;
  if (capacity > 1) object.internalValue1 = undefined;
  if (capacity > 2) object.internalValue2 = undefined;
  if (capacity > 3) object.internalValue3 = undefined;
  if (capacity > 4) object.internalValue4 = undefined;
  if (capacity > 5) object.internalValue5 = undefined;
  if (capacity > 6) object.internalValue6 = undefined;
  if (capacity > 7) object.internalValue7 = undefined;
  noteStructureChange<Key, Value>(object);
}
/** Whether an ordinary object has an own property `key`, without exotic
 * dispatch and without building a descriptor. */
export function ordinaryHasOwnProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): boolean {
  const elements = readableArrayElements<Key, Value>(object);
  if (elements !== undefined) {
    if (key === elements.keys.lengthKey) return true;
    const index = elements.keys.index(key);
    if (index >= 0) return index < arrayElementCount<Key, Value>(elements);
  }
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    return shape !== undefined && shapeKeyIndex<Key, Value>(shape, key) >= 0;
  }
  const properties = object.internalRareSlots?.properties;
  return properties !== undefined && properties.has(key);
}

const emptyPropertyShapeHash = 2166136261;
/** Ensure a prototype has a shared empty root shape so 0-field constructed
 * instances share one root shape and hit prototype method inline caches. */
export function ensurePrototypeChildShape<Key, Value>(
  prototype: OrdinaryObject<Key, Value>,
  undefinedValue: Value,
): OrdinaryPropertyShape<Key, Value> {
  const existing = prototype.internalRareSlots?.internalChildShape;
  if (existing !== undefined) return existing;
  const root: OrdinaryPropertyShape<Key, Value> = {
    keys: [],
    kinds: [],
    hash: (emptyPropertyShapeHash ^ Math.imul(propertySlots, 0x9e3779b1)) >>> 0,
    shared: true,
    firstSuccessor: undefined,
    nextSibling: undefined,
    successors: 0,
    undefinedValue,
    index: undefined,
    contractedShape: undefined,
    uncontractedShape: undefined,
    inlineCapacity: propertySlots,
    prototype,
  };
  ensureRareSlots<Key, Value>(prototype).internalChildShape = root;
  return root;
}
export function ensurePrototypeChildShapeForCapacity<Key, Value>(
  prototype: OrdinaryObject<Key, Value>,
  capacity: number,
  undefinedValue: Value,
): OrdinaryPropertyShape<Key, Value> {
  const existing = prototypeChildShape<Key, Value>(prototype, capacity);
  if (existing !== undefined) return existing;
  const root: OrdinaryPropertyShape<Key, Value> = {
    keys: [],
    kinds: [],
    hash: (emptyPropertyShapeHash ^ Math.imul(capacity, 0x9e3779b1)) >>> 0,
    shared: true,
    firstSuccessor: undefined,
    nextSibling: undefined,
    successors: 0,
    undefinedValue,
    index: undefined,
    contractedShape: undefined,
    uncontractedShape: undefined,
    inlineCapacity: capacity,
    prototype,
  };
  const rare = ensureRareSlots<Key, Value>(prototype);
  if (capacity === propertySlots) rare.internalChildShape = root;
  else {
    const cold = ensureColdSlots<Key, Value>(prototype);
    let shapes = cold.internalChildShapes;
    if (shapes === undefined) {
      shapes = [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ];
      cold.internalChildShapes = shapes;
    }
    shapes[capacity] = root;
  }
  return root;
}
/** Shared shapes start at the prototype's root. Shapes of objects with a
 * null prototype, and of prototypes, stay private to the object. */
function rootPropertyShape<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  undefinedValue: Value,
  overridePrototype?: OrdinaryObject<Key, Value> | undefined,
  useOverridePrototype: boolean = false,
): OrdinaryPropertyShape<Key, Value> {
  const capacity = objectInlineCapacity<Key, Value>(object);
  const actualPrototype = useOverridePrototype
    ? overridePrototype
    : objectPrototype<Key, Value>(object);
  const prototype =
    (object.internalFlags & objectFlagUsedAsPrototype) !== 0
      ? undefined
      : actualPrototype;
  const shared = prototypeChildShape<Key, Value>(prototype, capacity);
  if (shared !== undefined) return shared;
  const root: OrdinaryPropertyShape<Key, Value> = {
    keys: [],
    kinds: [],
    hash: (emptyPropertyShapeHash ^ Math.imul(capacity, 0x9e3779b1)) >>> 0,
    shared: prototype !== undefined,
    firstSuccessor: undefined,
    nextSibling: undefined,
    successors: 0,
    undefinedValue,
    index: undefined,
    contractedShape: undefined,
    uncontractedShape: undefined,
    inlineCapacity: capacity,
    prototype: actualPrototype,
  };
  if (prototype !== undefined) {
    const rare = ensureRareSlots<Key, Value>(prototype);
    if (capacity === propertySlots) rare.internalChildShape = root;
    else {
      const cold = ensureColdSlots<Key, Value>(prototype);
      let shapes = cold.internalChildShapes;
      if (shapes === undefined) {
        shapes = [
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
        ];
        cold.internalChildShapes = shapes;
      }
      shapes[capacity] = root;
    }
  }
  return root;
}
/** Never the shape of an object: an empty cache entry holds it, so an object
 * without a shape cannot match one. */
export const unusedPropertyShape: ScriptShape = {
  keys: [],
  kinds: [],
  hash: emptyPropertyShapeHash,
  shared: false,
  firstSuccessor: undefined,
  nextSibling: undefined,
  successors: 0,
  undefinedValue: undefined,
  index: undefined,
  contractedShape: undefined,
  uncontractedShape: undefined,
  inlineCapacity: propertySlots,
  prototype: undefined,
};
/** Sentinel shape for String primitives on inherited method sites: never
 * installed on any object, so object hits never match it while tag-3 string
 * primitives load it from the site's stringShape field. */
export const stringPrimitiveShape: ScriptShape = {
  keys: [],
  kinds: [],
  hash: emptyPropertyShapeHash ^ 0x53545249,
  shared: false,
  firstSuccessor: undefined,
  nextSibling: undefined,
  successors: 0,
  undefinedValue: undefined,
  index: undefined,
  contractedShape: undefined,
  uncontractedShape: undefined,
  inlineCapacity: 0,
  prototype: undefined,
};
/** Shapes past this many keys, or past this many successors of one shape,
 * stay private to their object so dictionary-like use cannot grow the
 * shared trees without bound. */
const maxSharedPropertyKeys = 64,
  maxPropertyTransitions = 32;
function transitionPropertyShape<Key, Value>(
  shape: OrdinaryPropertyShape<Key, Value>,
  key: Key,
  kind: number,
): OrdinaryPropertyShape<Key, Value> {
  let successor = shape.firstSuccessor;
  while (successor !== undefined) {
    const last = successor.keys.length - 1;
    if (successor.keys[last] === key && successor.kinds[last] === kind)
      return successor;
    successor = successor.nextSibling;
  }
  const keys = shape.keys.slice();
  keys.push(key);
  const kinds = shape.kinds.slice();
  kinds.push(kind);
  const linked = shape.shared && shape.successors < maxPropertyTransitions;
  const candidate: unknown = key;
  const keyHash = typeof candidate === "string" ? hashString(candidate) : 0;
  const next: OrdinaryPropertyShape<Key, Value> = {
    keys,
    kinds,
    hash: Math.imul(shape.hash ^ keyHash ^ kind, 16777619) >>> 0,
    shared: linked && keys.length < maxSharedPropertyKeys,
    firstSuccessor: undefined,
    nextSibling: linked ? shape.firstSuccessor : undefined,
    successors: 0,
    undefinedValue: shape.undefinedValue,
    index: undefined,
    contractedShape: undefined,
    uncontractedShape: undefined,
    inlineCapacity: shape.inlineCapacity,
    prototype: shape.prototype,
  };
  if (linked) {
    shape.firstSuccessor = next;
    shape.successors++;
  }
  return next;
}

function indexedPropertyBucket(index: number, mask: number): number {
  const folded = index ^ Math.floor(index / 4294967296);
  const mixed = Math.imul(folded ^ (folded >>> 16), 0x85ebca6b);
  return (mixed ^ (mixed >>> 13)) & mask;
}

function buildIndexedPropertyLayout<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): IndexedPropertyLayout<Value> | null {
  let keys: number[] | undefined = undefined;
  let cells: Descriptor<Value>[] | undefined = undefined;
  const properties = object.internalRareSlots?.properties;
  if (properties === undefined) return null;
  for (const [key, descriptor] of properties) {
    const candidate: unknown = key;
    if (typeof candidate !== "string") continue;
    const numeric = canonicalNumericIndex(candidate);
    if (
      numeric === undefined ||
      !Number.isSafeInteger(numeric) ||
      (numeric === 0 && 1 / numeric < 0)
    )
      continue;
    const indexedKeys: number[] = keys ?? [];
    const indexedCells: Descriptor<Value>[] = cells ?? [];
    indexedKeys.push(numeric);
    indexedCells.push(descriptor);
    keys = indexedKeys;
    cells = indexedCells;
  }
  const indexedKeys = keys,
    indexedCells = cells;
  if (indexedKeys === undefined || indexedCells === undefined) return null;
  const count = indexedKeys.length;
  let capacity = 4;
  while (capacity < count * 2) capacity *= 2;
  const table = new Float64Array(capacity);
  const descriptors: Descriptor<Value>[] = [];
  table.fill(NaN);
  // The view is rebuilt on shape changes. Half occupancy leaves an empty
  // bucket for every failed lookup, with no tombstones.
  const mask = capacity - 1;
  for (let index = 0; index < count; index++) {
    const key = indexedKeys[index],
      descriptor = indexedCells[index];
    if (key === undefined || descriptor === undefined)
      throw "INDEXED_PROPERTY_CELL_INVARIANT";
    let position = indexedPropertyBucket(key, mask);
    while (!Number.isNaN(table[position])) position = (position + 1) & mask;
    table[position] = key;
    descriptors[position] = descriptor;
  }
  return { keys: table, cells: descriptors };
}

/** Look up an integer already in Number representation. The numeric view
 * and the named layout share the original descriptor cells. */
export function indexedPropertyCell<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  index: number,
): Descriptor<Value> | undefined {
  const rare = object.internalRareSlots;
  if (rare === undefined || rare.properties === undefined) return undefined;
  let layout = rare.internalIndexedProperties;
  if (layout === undefined) {
    layout = buildIndexedPropertyLayout<Key, Value>(object);
    if (layout !== null || rare !== undefined)
      ensureRareSlots<Key, Value>(object).internalIndexedProperties = layout;
  }
  if (layout === undefined || layout === null) return undefined;
  const keys = layout.keys,
    cells = layout.cells;
  const mask = keys.length - 1;
  let position = indexedPropertyBucket(index, mask);
  for (;;) {
    const key = keys[position];
    if (key === undefined || key !== key) return undefined;
    if (key === index) return cells[position];
    position = (position + 1) & mask;
  }
}

/** True when `object` overrides an internal method that can intercept or
 * observe property lookup or prototype traversal. Array exotic objects only
 * override [[DefineOwnProperty]], so they return false. */
function hasCustomPropertyGet<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): boolean {
  const methods = object.internalRareSlots?.internalMethods;
  return (
    methods !== undefined &&
    (methods.getOwnProperty !== undefined ||
      methods.get !== undefined ||
      methods.getPrototype !== undefined)
  );
}
/** Ensure and return the shared empty shape for packed arrays inheriting from
 * `prototype`. Stored on `prototype.internalRareSlots` so plain objects keep
 * using `prototype.internalChildShape`. */
export function ensureArrayChildShape(prototype: ScriptObject): ScriptShape {
  const cold = ensureColdSlots<ScriptPropertyKey, unknown>(prototype);
  const existing = cold.internalArrayChildShape;
  if (existing !== undefined) return existing;
  const created: ScriptShape = {
    keys: [],
    kinds: [],
    hash: emptyPropertyShapeHash ^ 0x41525259,
    shared: false,
    firstSuccessor: undefined,
    nextSibling: undefined,
    successors: 0,
    undefinedValue: undefined,
    index: undefined,
    contractedShape: undefined,
    uncontractedShape: undefined,
    inlineCapacity: 0,
    prototype,
  };
  cold.internalArrayChildShape = created;
  return created;
}
/** Shared empty shape for packed arrays with `prototype` and no expando
 * properties. Stored on `prototype.internalRareSlots` so plain objects keep
 * using `prototype.internalChildShape`. */
function arrayEmptyShape(object: ScriptObject): ScriptShape | undefined {
  const prototype = objectPrototype<ScriptPropertyKey, unknown>(object);
  if (
    prototype === undefined ||
    (object.internalFlags & objectFlagUsedAsPrototype) !== 0
  )
    return undefined;
  const shape = ensureArrayChildShape(prototype);
  object.internalShape = shape;
  return shape;
}
/** A fast-mode object's shape (or a packed array's clean empty-array shape for
 * non-index, non-length keys), which the per-site caches key on. */
function cacheableShape(
  object: ScriptObject,
  key: string,
): ScriptShape | undefined {
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    if (
      (object.internalFlags & objectFlagArrayData) !== 0 &&
      (key === "length" || !fastKey<string>(key))
    )
      return undefined;
    const shape = object.internalShape;
    if (shape !== undefined) return shape;
    // An object without own properties takes its (empty) root shape so its
    // inherited properties cache too.
    const root = rootPropertyShape<ScriptPropertyKey, unknown>(
      object,
      undefined,
    );
    object.internalShape = root;
    return root;
  }
  // A packed array with no expando properties has no own named keys other than
  // "length" and array indices, so inherited method reads can cache on its
  // prototype-specific empty-array shape.
  const rare = object.internalRareSlots;
  if (
    (object.internalArrayElements !== undefined ||
      rare?.internalColdSlots?.internalContractedElements !== undefined) &&
    rare?.properties === undefined &&
    !hasCustomPropertyGet<ScriptPropertyKey, unknown>(object) &&
    key !== "length" &&
    fastKey<string>(key)
  ) {
    const existing = object.internalShape;
    if (existing !== undefined) return existing;
    const baseShape = arrayEmptyShape(object);
    if (baseShape === undefined) return undefined;
    if ((object.internalFlags & objectFlagContracted) !== 0) {
      const contractedShape = contractedOfShape<ScriptPropertyKey, unknown>(
        baseShape,
      );
      object.internalShape = contractedShape;
      return contractedShape;
    }
    return baseShape;
  }
  return undefined;
}
/** The holder an entry names for an object of the entry's receiver shape. */
function cachedScriptPropertyHolder(
  object: ScriptObject,
  entry: ScriptPropertyCacheEntry,
  own: boolean,
): ScriptObject | undefined {
  if (entry.receiver !== object.internalShape) return undefined;
  if (entry.holderObject === undefined) {
    return (object.internalFlags & objectFlagDictionary) !== 0
      ? undefined
      : object;
  }
  if (own || entry.epoch !== propertyEpoch.propertyEpochTick) return undefined;
  return entry.holderObject;
}
/** A cached value's word index as generated code reads it: the binary64
 * whose bits are the integer (exact as a subnormal multiple of the least
 * positive value, with flush-to-zero off as native code runs). */
export function inlineSlotBits(word: number): number {
  return word * Number.MIN_VALUE;
}
/** A spilled own property's chunk index and chunk-local word index, encoded
 * with sign bit (bit 63) set so generated code distinguishes it from in-place
 * slots with a single `tbnz x13, #63` test. */
export function inlineSpillSlotBits(chunk: number, word: number): number {
  return -(chunk * 65536 + word) * Number.MIN_VALUE;
}
/** The receiver shape of a site's inline own (or inherited) entry. */
export function inlineEntryShape(
  cache: ScriptPropertyCache,
  inherited: boolean,
  index: number,
): ScriptShape {
  switch (index) {
    case 0:
      return inherited ? cache.inheritedShape : cache.ownShape;
    case 1:
      return inherited ? cache.inheritedShape1 : cache.ownShape1;
    case 2:
      return inherited ? cache.inheritedShape2 : cache.ownShape2;
    case 3:
      return inherited ? cache.inheritedShape3 : cache.ownShape3;
    case 4:
      if (inherited) return cache.inheritedShape4;
      break;
    case 5:
      if (inherited) return cache.inheritedShape5;
      break;
    case 6:
      if (inherited) return cache.inheritedShape6;
      break;
    case 7:
      if (inherited) return cache.inheritedShape7;
      break;
  }
  throw "PROPERTY_CACHE_ENTRY_INVARIANT";
}
/** The raw-bit word index of a site's inline own (or inherited) entry. */
export function inlineEntrySlot(
  cache: ScriptPropertyCache,
  inherited: boolean,
  index: number,
): number {
  switch (index) {
    case 0:
      return inherited ? cache.inheritedSlot : cache.ownSlot;
    case 1:
      return inherited ? cache.inheritedSlot1 : cache.ownSlot1;
    case 2:
      return inherited ? cache.inheritedSlot2 : cache.ownSlot2;
    case 3:
      return inherited ? cache.inheritedSlot3 : cache.ownSlot3;
    case 4:
      if (inherited) return cache.inheritedSlot4;
      break;
    case 5:
      if (inherited) return cache.inheritedSlot5;
      break;
    case 6:
      if (inherited) return cache.inheritedSlot6;
      break;
    case 7:
      if (inherited) return cache.inheritedSlot7;
      break;
  }
  throw "PROPERTY_CACHE_ENTRY_INVARIANT";
}
/** The directly cached value of a site's inline inherited entry. */
export function inlineEntryValue(
  cache: ScriptPropertyCache,
  index: number,
): unknown {
  switch (index) {
    case 0:
      return cache.inheritedValue;
    case 1:
      return cache.inheritedValue1;
    case 2:
      return cache.inheritedValue2;
    case 3:
      return cache.inheritedValue3;
    case 4:
      return cache.inheritedValue4;
    case 5:
      return cache.inheritedValue5;
    case 6:
      return cache.inheritedValue6;
    case 7:
      return cache.inheritedValue7;
  }
  throw "PROPERTY_CACHE_ENTRY_INVARIANT";
}
function setOwnEntry(
  cache: ScriptPropertyCache,
  index: number,
  shape: ScriptShape,
  slot: number,
): void {
  switch (index) {
    case 0:
      cache.ownShape = shape;
      cache.ownSlot = slot;
      return;
    case 1:
      cache.ownShape1 = shape;
      cache.ownSlot1 = slot;
      return;
    case 2:
      cache.ownShape2 = shape;
      cache.ownSlot2 = slot;
      return;
    case 3:
      cache.ownShape3 = shape;
      cache.ownSlot3 = slot;
      return;
  }
  throw "PROPERTY_CACHE_ENTRY_INVARIANT";
}
function setInheritedEntry(
  cache: ScriptPropertyCache,
  index: number,
  shape: ScriptShape,
  slot: number,
  value: unknown,
): void {
  switch (index) {
    case 0:
      cache.inheritedShape = shape;
      cache.inheritedSlot = slot;
      cache.inheritedValue = value;
      return;
    case 1:
      cache.inheritedShape1 = shape;
      cache.inheritedSlot1 = slot;
      cache.inheritedValue1 = value;
      return;
    case 2:
      cache.inheritedShape2 = shape;
      cache.inheritedSlot2 = slot;
      cache.inheritedValue2 = value;
      return;
    case 3:
      cache.inheritedShape3 = shape;
      cache.inheritedSlot3 = slot;
      cache.inheritedValue3 = value;
      return;
    case 4:
      cache.inheritedShape4 = shape;
      cache.inheritedSlot4 = slot;
      cache.inheritedValue4 = value;
      return;
    case 5:
      cache.inheritedShape5 = shape;
      cache.inheritedSlot5 = slot;
      cache.inheritedValue5 = value;
      return;
    case 6:
      cache.inheritedShape6 = shape;
      cache.inheritedSlot6 = slot;
      cache.inheritedValue6 = value;
      return;
    case 7:
      cache.inheritedShape7 = shape;
      cache.inheritedSlot7 = slot;
      cache.inheritedValue7 = value;
      return;
  }
  throw "PROPERTY_CACHE_ENTRY_INVARIANT";
}
/** The inline entry to (re)fill for a receiver shape: its own entry, else
 * the first empty one, else -1. Entries therefore fill in order, and the
 * last one is used only once all are. Full entries stay: a site with more
 * shapes is megamorphic, and rotating entries through a cycle of more
 * shapes than they hold would miss on every read. */
function inlineEntryIndex(
  cache: ScriptPropertyCache,
  inherited: boolean,
  shape: ScriptShape,
  startIndex: number = 0,
): number {
  const limit = inherited
    ? propertyInheritedCacheEntries
    : propertyCacheEntries;
  let empty = -1;
  for (let index = startIndex; index < limit; index++) {
    const current = inlineEntryShape(cache, inherited, index);
    if (current === shape) return index;
    if (empty < 0 && current === unusedPropertyShape) empty = index;
  }
  return empty;
}
/** Encode an own fast-mode property's slot bits: positive word index for
 * in-place slots `0..inlineCapacity-1`, negative `(chunk << 16 | chunkWord)`
 * for spilled slots `>= inlineCapacity`. */
function ownSlotBits(
  offset: number,
  slotWord: number,
  inlineCapacity: number,
): number {
  if (offset < inlineCapacity) return inlineSlotBits(slotWord + offset * 2);
  const spillIndex = offset - inlineCapacity;
  return inlineSpillSlotBits(
    spillIndex >>> 4,
    2 + (spillIndex & (propertySpillSlots - 1)) * 2,
  );
}
/** Clear stale inherited entries when propertyEpoch has advanced. Returns true
 * if an entry may be inserted (site is not full under the current epoch). */
function prepareInheritedEpoch(cache: ScriptPropertyCache): boolean {
  const epoch = propertyEpoch.propertyEpochTick;
  if (cache.inheritedEpoch !== epoch) {
    for (let index = 0; index < propertyInheritedCacheEntries; index++)
      setInheritedEntry(cache, index, unusedPropertyShape, 0, undefined);
    cache.inheritedEpoch = epoch;
    return true;
  }
  return cache.inheritedShape7 === unusedPropertyShape;
}
/** Sampled eviction clock for full megamorphic inline caches (1-in-64 misses):
 * lets hot shapes replace cold startup shapes (e.g. shared Class.create
 * `this.initialize` sites) without thrashing round-robin megamorphic sites. */
const megamorphicEvictClock: { value: number } = { value: 0 };
function sampleEvictInlineEntry(
  cache: ScriptPropertyCache,
  object: ScriptObject,
  shape: ScriptShape,
  holder: ScriptObject,
  offset: number,
  directValue: unknown,
  slotWord: number,
): void {
  const tick = (megamorphicEvictClock.value + 1) | 0;
  megamorphicEvictClock.value = tick;
  if ((tick & 63) !== 0) return;
  if (holder === object) {
    const inlineCapacity = shape.inlineCapacity;
    const bits = ownSlotBits(offset, slotWord, inlineCapacity);
    if (!cache.method) {
      // Entry 0 only caches non-spilled inline slots (`offset < inlineCapacity`).
      const spilled = offset >= inlineCapacity;
      const start = spilled ? 1 : 0;
      if (inlineEntryIndex(cache, false, shape, start) >= 0) return;
      const slotIndex = spilled
        ? 1 + ((tick >>> 6) % (propertyCacheEntries - 1))
        : (tick >>> 6) & (propertyCacheEntries - 1);
      setOwnEntry(cache, slotIndex, shape, bits);
    } else {
      if (cache.inheritedEpoch !== propertyEpoch.propertyEpochTick) return;
      if (inlineEntryIndex(cache, true, shape, 0) >= 0) return;
      const slotIndex = (tick >>> 6) & (propertyInheritedCacheEntries - 1);
      setInheritedEntry(cache, slotIndex, shape, bits, undefined);
    }
    return;
  }
  if (cache.inheritedEpoch !== propertyEpoch.propertyEpochTick) return;
  if (inlineEntryIndex(cache, true, shape, 0) >= 0) return;
  const slotIndex = (tick >>> 6) & (propertyInheritedCacheEntries - 1);
  setInheritedEntry(cache, slotIndex, shape, 0, directValue);
}
/** Make a found property an inline entry: own when the object holds it,
 * except at a method site, else inherited (direct value cached with slot = 0
 * for prototype hits, or non-zero slot for the receiver's own property).
 * On own sites, entry 0 is reserved for non-spilled inline slots while spilled
 * slots populate entries 1..3.
 * Once all eligible inline entries are occupied, keep them sticky with 1-in-64
 * sampled eviction so hot shapes replace cold startup shapes without thrashing
 * round-robin megamorphic sites. */
function addInlineEntry(
  cache: ScriptPropertyCache,
  object: ScriptObject,
  shape: ScriptShape,
  holder: ScriptObject,
  offset: number,
  directValue: unknown,
  slotWord: number,
): void {
  if (holder === object) {
    const inlineCapacity = shape.inlineCapacity;
    const bits = ownSlotBits(offset, slotWord, inlineCapacity);
    if (!cache.method) {
      const start = offset >= inlineCapacity ? 1 : 0;
      const index = inlineEntryIndex(cache, false, shape, start);
      if (index >= 0) {
        setOwnEntry(cache, index, shape, bits);
        return;
      }
      sampleEvictInlineEntry(
        cache,
        object,
        shape,
        holder,
        offset,
        directValue,
        slotWord,
      );
      return;
    }
    if (!prepareInheritedEpoch(cache)) {
      sampleEvictInlineEntry(
        cache,
        object,
        shape,
        holder,
        offset,
        directValue,
        slotWord,
      );
      return;
    }
    const index = inlineEntryIndex(cache, true, shape, 0);
    if (index >= 0) setInheritedEntry(cache, index, shape, bits, undefined);
    return;
  }
  if (!prepareInheritedEpoch(cache)) {
    sampleEvictInlineEntry(
      cache,
      object,
      shape,
      holder,
      offset,
      directValue,
      slotWord,
    );
    return;
  }
  const index = inlineEntryIndex(cache, true, shape, 0);
  if (index >= 0) setInheritedEntry(cache, index, shape, 0, directValue);
}
/** Make `value`, inherited by objects of `shape`, a method site's first entry.
 * The entry it displaces returns to a free one when it next misses. */
export function cacheInheritedFirst(
  cache: ScriptPropertyCache,
  shape: ScriptShape,
  value: unknown,
): void {
  prepareInheritedEpoch(cache);
  setInheritedEntry(cache, 0, shape, 0, value);
}
/** Maximum prototype hops cached in lookupCachedScriptProperty. */
const maxCachedPrototypeDepth = 16;
/** Sentinel holder for a cached absent property (foundIndex = -1,
 * foundValue = undefined); never equal to any user receiver. */
const missingPropertyHolder = createObject<ScriptPropertyKey, unknown>(
  undefined,
);
/** Find `key` on a fast-mode object, a clean packed array, or any prototype
 * chain up to maxCachedPrototypeDepth (including dictionary-mode prototypes
 * such as Array.prototype, Map.prototype, String.prototype) and cache it.
 * Returns the holder of the data property, with either its shape index in
 * cache.foundIndex (for own hits) or cache.foundIndex = -1 and the value in
 * cache.foundValue (for direct inherited hits). */
export function lookupCachedScriptProperty(
  object: ScriptObject,
  key: string,
  cache: ScriptPropertyCache,
  own: boolean,
  global: ScriptPropertyStubCache,
  slotWord: number,
): ScriptObject | undefined {
  if ((object.internalFlags & objectFlagContractView) !== 0) {
    const cv =
      object.internalRareSlots?.internalColdSlots?.internalContractView;
    if (cv === undefined || cv.schema.hasResultCheckedFields === true)
      return undefined;
    object = cv.target;
  }
  const shape = cacheableShape(object, key);
  if (shape === undefined) return undefined;
  const stubIndex = ((shape.hash ^ cache.nameHash) >>> 0) & 255;
  const stub = global.buckets[stubIndex];
  if (stub === undefined) throw "PROPERTY_STUB_ENTRY_INVARIANT";
  // On megamorphic sites, check the direct-mapped global stub cache first so
  // misses skip scanning the 4 per-site entries that already missed inline.
  if (cache.megamorphic && stub.name === key) {
    const holder = cachedScriptPropertyHolder(object, stub, own);
    if (holder !== undefined) {
      if (holder === object) {
        cache.foundIndex = stub.offset;
        if (
          (!cache.method &&
            (cache.ownShape3 === unusedPropertyShape ||
              (stub.offset < shape.inlineCapacity &&
                cache.ownShape === unusedPropertyShape))) ||
          (cache.method &&
            (cache.inheritedEpoch !== propertyEpoch.propertyEpochTick ||
              cache.inheritedShape7 === unusedPropertyShape))
        )
          addInlineEntry(
            cache,
            object,
            shape,
            holder,
            stub.offset,
            undefined,
            slotWord,
          );
        else
          sampleEvictInlineEntry(
            cache,
            object,
            shape,
            holder,
            stub.offset,
            undefined,
            slotWord,
          );
      } else {
        cache.foundIndex = -1;
        cache.foundValue = stub.directValue;
        if (
          cache.inheritedEpoch !== propertyEpoch.propertyEpochTick ||
          cache.inheritedShape === unusedPropertyShape ||
          cache.inheritedShape7 === unusedPropertyShape
        )
          addInlineEntry(
            cache,
            object,
            shape,
            holder,
            -1,
            stub.directValue,
            slotWord,
          );
        else
          sampleEvictInlineEntry(
            cache,
            object,
            shape,
            holder,
            -1,
            stub.directValue,
            slotWord,
          );
      }
      return holder;
    }
  }
  // Generated code missed every inline entry: an entry found below goes
  // back inline.
  for (let index = 0; index < cache.used; index++) {
    const entry = cache.entries[index];
    if (entry === undefined) throw "PROPERTY_CACHE_ENTRY_INVARIANT";
    const holder = cachedScriptPropertyHolder(object, entry, own);
    if (holder !== undefined) {
      if (holder === object) {
        cache.foundIndex = entry.offset;
        addInlineEntry(
          cache,
          object,
          shape,
          holder,
          entry.offset,
          undefined,
          slotWord,
        );
      } else {
        cache.foundIndex = -1;
        cache.foundValue = entry.directValue;
        addInlineEntry(
          cache,
          object,
          shape,
          holder,
          -1,
          entry.directValue,
          slotWord,
        );
      }
      return holder;
    }
  }
  let holder: ScriptObject | undefined = undefined;
  let offset = -1;
  let directValue: unknown = undefined;
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const ownOffset = shapeKeyIndex<ScriptPropertyKey, unknown>(shape, key);
    if (ownOffset >= 0) {
      if (((shape.kinds[ownOffset] ?? 0) & propertyNotInlineData) !== 0)
        return undefined;
      holder = object;
      offset = ownOffset;
    }
  }
  if (holder === undefined && !own) {
    let prototype = objectPrototype<ScriptPropertyKey, unknown>(object);
    for (let depth = 0; depth < maxCachedPrototypeDepth; depth++) {
      const current = prototype;
      if (current === undefined) {
        if ((object.internalFlags & objectFlagDictionary) === 0) {
          holder = missingPropertyHolder;
          directValue = undefined;
        }
        break;
      }
      if (hasCustomPropertyGet<ScriptPropertyKey, unknown>(current))
        return undefined;
      if ((current.internalFlags & objectFlagUsedAsPrototype) === 0)
        markPrototype<ScriptPropertyKey, unknown>(current);
      if ((current.internalFlags & objectFlagDictionary) === 0) {
        if (
          (current.internalFlags & objectFlagArrayData) !== 0 &&
          (key === "length" || !fastKey<string>(key))
        )
          return undefined;
        const inherited = current.internalShape;
        if (inherited !== undefined) {
          const found = shapeKeyIndex<ScriptPropertyKey, unknown>(
            inherited,
            key,
          );
          if (found >= 0) {
            if (((inherited.kinds[found] ?? 0) & propertyNotInlineData) !== 0)
              return undefined;
            holder = current;
            directValue = fastValue<ScriptPropertyKey, unknown>(
              current,
              inherited,
              found,
            );
            break;
          }
        }
      } else {
        const rare = current.internalRareSlots;
        if (
          rare !== undefined &&
          rare.internalColdSlots?.internalDataAliases !== undefined
        )
          return undefined;
        // Packed array prototype with numeric/length key stays on ordinary path.
        if (
          (current.internalArrayElements !== undefined ||
            rare?.internalColdSlots?.internalContractedElements !==
              undefined) &&
          (key === "length" || !fastKey<string>(key))
        )
          return undefined;
        const properties = rare === undefined ? undefined : rare.properties;
        const descriptor =
          properties === undefined ? undefined : properties.get(key);
        if (descriptor !== undefined) {
          if (descriptor.accessor) return undefined;
          holder = current;
          directValue = descriptor.value;
          break;
        }
      }
      prototype = objectPrototype<ScriptPropertyKey, unknown>(current);
    }
  }
  if (holder === undefined) return undefined;
  const maxEntries =
    cache.method || holder !== object
      ? propertyInheritedCacheEntries
      : propertyCacheEntries;
  let entry = cache.used < maxEntries ? cache.entries[cache.used] : undefined;
  if (entry === undefined) {
    cache.megamorphic = true;
    stub.name = key;
    entry = stub;
  } else cache.used++;
  entry.receiver = shape;
  entry.holderObject = holder === object ? undefined : holder;
  entry.directValue = holder === object ? undefined : directValue;
  entry.epoch = holder === object ? -1 : propertyEpoch.propertyEpochTick;
  entry.offset = offset;
  if (holder === object) {
    cache.foundIndex = offset;
    addInlineEntry(cache, object, shape, holder, offset, undefined, slotWord);
  } else {
    cache.foundIndex = -1;
    cache.foundValue = directValue;
    addInlineEntry(cache, object, shape, holder, -1, directValue, slotWord);
  }
  return holder;
}
/** Look up a non-length, non-index property on a String primitive's prototype
 * chain and cache its value directly under stringPrimitiveShape. */
export function lookupCachedStringPrimitiveProperty(
  prototype: ScriptObject,
  key: string,
  cache: ScriptPropertyCache,
): boolean {
  let cursor: ScriptObject | undefined = prototype;
  for (let depth = 0; depth < maxCachedPrototypeDepth; depth++) {
    const current: ScriptObject | undefined = cursor;
    if (
      current === undefined ||
      hasCustomPropertyGet<ScriptPropertyKey, unknown>(current)
    )
      return false;
    if ((current.internalFlags & objectFlagUsedAsPrototype) === 0)
      markPrototype<ScriptPropertyKey, unknown>(current);
    if ((current.internalFlags & objectFlagDictionary) === 0) {
      const inherited = current.internalShape;
      if (inherited !== undefined) {
        const found = shapeKeyIndex<ScriptPropertyKey, unknown>(inherited, key);
        if (found >= 0) {
          if (((inherited.kinds[found] ?? 0) & propertyNotInlineData) !== 0)
            return false;
          const value = fastValue<ScriptPropertyKey, unknown>(
            current,
            inherited,
            found,
          );
          cache.foundIndex = -1;
          cache.foundValue = value;
          if (prepareInheritedEpoch(cache)) {
            const index = inlineEntryIndex(cache, true, stringPrimitiveShape);
            if (index >= 0)
              setInheritedEntry(cache, index, stringPrimitiveShape, 0, value);
          }
          return true;
        }
      }
    } else {
      const rare = current.internalRareSlots;
      if (
        rare !== undefined &&
        rare.internalColdSlots?.internalDataAliases !== undefined
      )
        return false;
      const properties = rare === undefined ? undefined : rare.properties;
      const descriptor =
        properties === undefined ? undefined : properties.get(key);
      if (descriptor !== undefined) {
        if (descriptor.accessor) return false;
        const value = descriptor.value;
        cache.foundIndex = -1;
        cache.foundValue = value;
        if (prepareInheritedEpoch(cache)) {
          const index = inlineEntryIndex(cache, true, stringPrimitiveShape);
          if (index >= 0)
            setInheritedEntry(cache, index, stringPrimitiveShape, 0, value);
        }
        return true;
      }
    }
    cursor = objectPrototype<ScriptPropertyKey, unknown>(current);
  }
  return false;
}
/** The value of the property a cached lookup found on holder. */
export function cachedScriptPropertyValue(
  holder: ScriptObject,
  cache: ScriptPropertyCache,
): unknown {
  return cache.foundIndex < 0
    ? cache.foundValue
    : storedValue<ScriptPropertyKey, unknown>(holder, cache.foundIndex);
}
/** Whether [[Set]] of `key` on the object, which lacks it, adds a writable
 * data property to the object itself: every object on the prototype chain
 * is ordinary, and the first one holding `key`, if any, holds it as a
 * writable data property (OrdinarySet then defines the receiver's own). */
function chainAddsOwnProperty(object: ScriptObject, key: string): boolean {
  let cursor = objectPrototype<ScriptPropertyKey, unknown>(object);
  while (cursor !== undefined) {
    if (cursor.internalRareSlots?.internalMethods !== undefined) return false;
    if ((cursor.internalFlags & objectFlagDictionary) === 0) {
      const shape = cursor.internalShape;
      const index =
        shape === undefined
          ? -1
          : shapeKeyIndex<ScriptPropertyKey, unknown>(shape, key);
      if (shape !== undefined && index >= 0)
        return inlineWritableData(shape.kinds[index] ?? 0);
    } else {
      const descriptor = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
        cursor,
        key,
      );
      if (descriptor !== undefined)
        return !descriptor.accessor && descriptor.writable;
    }
    cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
  }
  return true;
}
/** Store a property of a fast-mode object the way generated code repeats
 * it: to an existing writable own data property, or by adding a writable
 * data property when the prototype chain lets [[Set]] add one. Caches the store at the site
 * and returns true; false leaves the store to the ordinary path. */
function recordStoreCache(
  cache: ScriptPropertyCache,
  shape: ScriptShape,
  slot: number,
  transition: ScriptShape | undefined,
  epoch: number,
): void {
  const liveEpoch = propertyEpoch.propertyEpochTick;
  if (
    cache.storeShape === shape ||
    cache.storeShape === unusedPropertyShape ||
    (cache.storeTransition !== undefined && cache.storeEpoch !== liveEpoch)
  ) {
    cache.storeShape = shape;
    cache.storeSlot = slot;
    cache.storeTransition = transition;
    cache.storeEpoch = epoch;
    return;
  }
  if (
    cache.storeShape1 === shape ||
    cache.storeShape1 === unusedPropertyShape ||
    (cache.storeTransition1 !== undefined && cache.storeEpoch1 !== liveEpoch)
  ) {
    cache.storeShape1 = shape;
    cache.storeSlot1 = slot;
    cache.storeTransition1 = transition;
    cache.storeEpoch1 = epoch;
    return;
  }
  if (
    cache.storeShape2 === shape ||
    cache.storeShape2 === unusedPropertyShape ||
    (cache.storeTransition2 !== undefined && cache.storeEpoch2 !== liveEpoch)
  ) {
    cache.storeShape2 = shape;
    cache.storeSlot2 = slot;
    cache.storeTransition2 = transition;
    cache.storeEpoch2 = epoch;
    return;
  }
  if (
    cache.storeShape3 === shape ||
    cache.storeShape3 === unusedPropertyShape ||
    (cache.storeTransition3 !== undefined && cache.storeEpoch3 !== liveEpoch)
  ) {
    cache.storeShape3 = shape;
    cache.storeSlot3 = slot;
    cache.storeTransition3 = transition;
    cache.storeEpoch3 = epoch;
  }
}

export function storeCachedScriptProperty(
  object: ScriptObject,
  key: string,
  value: unknown,
  cache: ScriptPropertyCache,
  slotWord: number,
): boolean {
  if (
    (object.internalFlags & (objectFlagDictionary | objectFlagContracted)) !==
    0
  )
    return false;
  const shape = object.internalShape;
  const index =
    shape === undefined
      ? -1
      : shapeKeyIndex<ScriptPropertyKey, unknown>(shape, key);
  if (shape !== undefined && index >= 0) {
    if (!inlineWritableData(shape.kinds[index] ?? 0)) return false;
    setFastValue<ScriptPropertyKey, unknown>(object, index, value);
    if (
      index < shape.inlineCapacity &&
      (object.internalFlags & objectFlagUsedAsPrototype) === 0
    ) {
      recordStoreCache(
        cache,
        shape,
        inlineSlotBits(slotWord + index * 2),
        undefined,
        0,
      );
    }
    return true;
  }
  if (
    (object.internalFlags & objectFlagExtensible) === 0 ||
    !fastKey<string>(key)
  )
    return false;
  const epoch = propertyEpoch.propertyEpochTick;
  if (!chainAddsOwnProperty(object, key)) return false;
  const base =
    shape === undefined
      ? rootPropertyShape<ScriptPropertyKey, unknown>(object, undefined)
      : shape;
  const added = base.keys.length;
  if (added >= maxFastKeys) return false;
  addFastProperty<ScriptPropertyKey, unknown>(
    object,
    base,
    key,
    propertyWritable | propertyEnumerable | propertyConfigurable,
    value,
  );
  const next = object.internalShape;
  if (
    added < base.inlineCapacity &&
    next !== undefined &&
    (object.internalFlags & objectFlagUsedAsPrototype) === 0
  ) {
    recordStoreCache(
      cache,
      base,
      inlineSlotBits(slotWord + added * 2),
      next,
      epoch,
    );
  }
  return true;
}
/** True when no object on the prototype chain overrides an internal method,
 * so HasProperty and Get are unobservable lookups until a getter runs. */
export function isOrdinaryPrototypeChain<Key, Value>(
  object: OrdinaryObject<Key, Value>,
): boolean {
  let cursor: OrdinaryObject<Key, Value> | undefined = object;
  while (cursor !== undefined) {
    if (cursor.internalRareSlots?.internalMethods !== undefined) return false;
    cursor = objectPrototype<Key, Value>(cursor);
  }
  return true;
}
/** The first own property along a chain that isOrdinaryPrototypeChain accepted. */
export function findOrdinaryProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): Descriptor<Value> | undefined {
  let cursor: OrdinaryObject<Key, Value> | undefined = object;
  while (cursor !== undefined) {
    if ((cursor.internalFlags & objectFlagDictionary) === 0) {
      const shape = cursor.internalShape;
      const index =
        shape === undefined ? -1 : shapeKeyIndex<Key, Value>(shape, key);
      if (shape !== undefined && index >= 0)
        return fastDescriptor<Key, Value>(cursor, shape, index);
      cursor = objectPrototype<Key, Value>(cursor);
      continue;
    }
    const descriptor = ordinaryGetOwnProperty<Key, Value>(cursor, key);
    if (descriptor !== undefined) return descriptor;
    cursor = objectPrototype<Key, Value>(cursor);
  }
  return undefined;
}
export function getProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  receiver: Value,
  hooks: ObjectHooks<Value>,
): Value {
  let cursor: OrdinaryObject<Key, Value> | undefined = object;
  if ((cursor.internalFlags & objectFlagContractView) !== 0) {
    const cv =
      cursor.internalRareSlots?.internalColdSlots?.internalContractView;
    if (cv !== undefined && cv.schema.hasResultCheckedFields !== true) {
      const target = cv.target;
      if (
        target.internalRareSlots?.internalMethods === undefined &&
        (target.internalFlags & objectFlagDictionary) === 0
      ) {
        const shape = target.internalShape;
        const index =
          shape === undefined ? -1 : shapeKeyIndex<Key, Value>(shape, key);
        if (
          shape !== undefined &&
          index >= 0 &&
          ((shape.kinds[index] ?? 0) & propertyAccessor) === 0
        )
          return fastValue<Key, Value>(target, shape, index);
      }
    }
  }
  while (cursor !== undefined) {
    const method = cursor.internalRareSlots?.internalMethods?.get;
    if (method !== undefined) return method(cursor, key, receiver, hooks);
    if ((cursor.internalFlags & objectFlagDictionary) === 0) {
      const shape = cursor.internalShape;
      const index =
        shape === undefined ? -1 : shapeKeyIndex<Key, Value>(shape, key);
      if (shape !== undefined && index >= 0) {
        if (((shape.kinds[index] ?? 0) & propertyAccessor) === 0)
          return fastValue<Key, Value>(cursor, shape, index);
        const getter = fastAccessor<Key, Value>(cursor, shape, index).get;
        return hooks.sameValue(getter, hooks.undefinedValue)
          ? hooks.undefinedValue
          : hooks.call(getter, receiver, []);
      }
      if ((cursor.internalFlags & objectFlagArrayData) === 0) {
        cursor = objectPrototype<Key, Value>(cursor);
        continue;
      }
    }
    const elements = readableArrayElements<Key, Value>(cursor);
    if (
      elements !== undefined &&
      cursor.internalRareSlots?.internalMethods?.getOwnProperty === undefined
    ) {
      if (key === elements.keys.lengthKey)
        return elements.keys.fromNumber(elements.length);
      const index = elements.keys.index(key);
      if (index >= 0) {
        if (index < arrayElementCount<Key, Value>(elements))
          return readArrayElement<Key, Value>(elements, index);
        cursor = getPrototype<Key, Value>(cursor);
        continue;
      }
    }
    const descriptor = getOwnProperty<Key, Value>(cursor, key);
    if (descriptor !== undefined) {
      if (!descriptor.accessor) return descriptor.value;
      if (hooks.sameValue(descriptor.get, hooks.undefinedValue))
        return hooks.undefinedValue;
      return hooks.call(descriptor.get, receiver, []);
    }
    cursor = getPrototype<Key, Value>(cursor);
  }
  return hooks.undefinedValue;
}
export function setProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  value: Value,
  receiver: Receiver<Key, Value>,
  hooks: ObjectHooks<Value>,
): boolean {
  let cursor: OrdinaryObject<Key, Value> | undefined = object;
  while (cursor !== undefined) {
    const method = cursor.internalRareSlots?.internalMethods?.set;
    if (method !== undefined)
      return method(cursor, key, value, receiver, hooks);
    if ((cursor.internalFlags & objectFlagDictionary) === 0) {
      const shape = cursor.internalShape;
      const index =
        shape === undefined ? -1 : shapeKeyIndex<Key, Value>(shape, key);
      if (shape === undefined || index < 0) {
        if ((cursor.internalFlags & objectFlagArrayData) === 0) {
          cursor = objectPrototype<Key, Value>(cursor);
          continue;
        }
      } else {
        const kind = shape.kinds[index] ?? 0;
        if ((kind & propertyAccessor) !== 0) {
          const setter = fastAccessor<Key, Value>(cursor, shape, index).set;
          if (hooks.sameValue(setter, hooks.undefinedValue))
            return failPropertyOperation(2, key);
          hooks.call(setter, receiver.value, [value]);
          return true;
        }
        if ((kind & propertyWritable) === 0)
          return failPropertyOperation(1, key);
        // OrdinarySetWithOwnDescriptor on the receiver redefines only [[Value]].
        if (cursor !== object || receiver.object !== object) break;
        if ((object.internalFlags & objectFlagContracted) !== 0) {
          const rare = object.internalRareSlots;
          const contract =
            rare === undefined
              ? undefined
              : rare.internalColdSlots?.internalPropertyContract;
          if (contract === undefined) {
            noteObservedObjectMutation<Key, Value>(object);
            object.internalFlags &= ~objectFlagContracted;
            if (shape.uncontractedShape !== undefined) {
              object.internalShape = shape.uncontractedShape;
              noteStructureChange<Key, Value>(object);
            }
            setFastValue<Key, Value>(object, index, value);
            return true;
          }
          const beforeSetValue = contract.beforeSetValue;
          if (beforeSetValue === undefined) break;
          beforeSetValue(key, value);
          setFastValue<Key, Value>(object, index, value);
          if ((object.internalFlags & objectFlagContractObserved) !== 0)
            noteObservedObjectMutation<Key, Value>(object);
          if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
            propertyEpoch.propertyEpochTick++;
          return true;
        }
        setFastValue<Key, Value>(object, index, value);
        return true;
      }
    }
    const elements = cursor.internalArrayElements;
    if (
      elements !== undefined &&
      cursor.internalRareSlots?.internalMethods?.getOwnProperty === undefined
    ) {
      if (key === elements.keys.lengthKey) {
        if (!elements.lengthWritable) return failPropertyOperation(1, key);
        break;
      }
      const index = elements.keys.index(key);
      if (index >= 0) {
        if (index >= arrayElementCount<Key, Value>(elements)) {
          cursor = getPrototype<Key, Value>(cursor);
          continue;
        }
        // A present packed element is a writable data property below length,
        // so the receiver's own redefinition only replaces its value. Another
        // receiver gets its own property through the ordinary path.
        if (receiver.object !== cursor) break;
        writeArrayElement<Key, Value>(elements, index, value);
        if ((cursor.internalFlags & objectFlagUsedAsPrototype) !== 0)
          propertyEpoch.propertyEpochTick++;
        return true;
      }
    }
    const descriptor = getOwnProperty<Key, Value>(cursor, key);
    if (descriptor !== undefined) {
      if (descriptor.accessor) {
        if (hooks.sameValue(descriptor.set, hooks.undefinedValue))
          return failPropertyOperation(2, key);
        hooks.call(descriptor.set, receiver.value, [value]);
        return true;
      }
      if (!descriptor.writable) return failPropertyOperation(1, key);
      // OrdinarySetWithOwnDescriptor on the receiver itself redefines only
      // [[Value]]. An entirely ordinary object without an arguments alias for
      // the key cannot observe that define, so store the result directly.
      const rare = object.internalRareSlots;
      const aliases =
        rare === undefined
          ? undefined
          : rare.internalColdSlots?.internalDataAliases;
      if (
        cursor === object &&
        receiver.object === object &&
        object.internalRareSlots?.internalMethods === undefined &&
        (rare === undefined ||
          rare.internalColdSlots?.internalPropertyContract === undefined) &&
        (aliases === undefined || !aliases.has(key))
      ) {
        // The stored descriptor is this object's own cell (no alias built a
        // copy), so the value is replaced in place and caches stay valid.
        writePropertyCell<Value>(descriptor, value);
        if ((object.internalFlags & objectFlagUsedAsPrototype) !== 0)
          propertyEpoch.propertyEpochTick++;
        return true;
      }
      break;
    }
    cursor = getPrototype<Key, Value>(cursor);
  }
  return writeReceiverProperty<Key, Value>(key, value, receiver, hooks);
}
function failPropertyOperation(reason: number, key: unknown): false {
  const name = typeof key === "string" ? key : "Symbol(...)";
  if (reason === 1)
    setPendingErrorMessage(
      "Cannot assign to read only property '" +
        name +
        "' of object '#<Object>'",
      "type",
    );
  else if (reason === 2)
    setPendingErrorMessage(
      "Cannot set property " + name + " of #<Object> which has only a getter",
      "type",
    );
  else if (reason === 3)
    setPendingErrorMessage(
      "Cannot add property " + name + ", object is not extensible",
      "type",
    );
  else if (reason === 4)
    setPendingErrorMessage(
      "Cannot delete property '" + name + "' of #<Object>",
      "type",
    );
  else
    setPendingErrorMessage(
      "Cannot assign to property '" + name + "' of primitive value",
      "type",
    );
  return false;
}
function writeReceiverProperty<Key, Value>(
  key: Key,
  value: Value,
  receiver: Receiver<Key, Value>,
  hooks: ObjectHooks<Value>,
): boolean {
  const target = receiver.object;
  if (target === undefined) return failPropertyOperation(5, key);
  const existing = getOwnProperty<Key, Value>(target, key);
  if (existing !== undefined) {
    if (existing.accessor) return failPropertyOperation(2, key);
    if (!existing.writable) return failPropertyOperation(1, key);
  }
  const update: DescriptorUpdate<Value> = {
    ...emptyUpdate<Value>(hooks.undefinedValue),
    fields: existing === undefined ? 51 : 1,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  };
  if (defineOwnProperty<Key, Value>(target, key, update, hooks) === "accepted")
    return true;
  if (existing === undefined && !isExtensible<Key, Value>(target))
    return failPropertyOperation(3, key);
  return failPropertyOperation(1, key);
}
/** keyOrder is a pure internal classifier: array index 0..2^32-2, -1 for other
 * strings, -2 for symbols. Stable sorting retains insertion order within the latter groups. */
export function ownKeys<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  keyOrder: (key: Key) => number,
): Key[] {
  const method = object.internalRareSlots?.internalMethods?.ownKeys;
  if (method !== undefined) return method(object);
  return ordinaryOwnKeys<Key, Value>(object, keyOrder);
}
export function ordinaryOwnKeys<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  keyOrder: (key: Key) => number,
): Key[] {
  const keys: Key[] = [];
  const shape = object.internalShape;
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    // Fast mode: `properties` holds only the accessors' descriptors.
    if (shape !== undefined)
      for (const key of shape.keys) {
        if (key === undefined) throw "PROPERTY_KEY_INVARIANT";
        keys.push(key);
      }
  } else {
    const properties = object.internalRareSlots?.properties;
    if (properties !== undefined)
      for (const [key, descriptor] of properties) keys.push(key);
  }
  const elements = readableArrayElements<Key, Value>(object);
  if (elements !== undefined) {
    // Packed indices precede every other key, and "length" was created at
    // array construction so it precedes every non-index string key.
    const ordered: Key[] = [];
    const count = arrayElementCount<Key, Value>(elements);
    for (let index = 0; index < count; index++)
      ordered.push(elements.keys.indexKey(index));
    ordered.push(elements.keys.lengthKey);
    if (keys.length > 0) {
      const sorted = sortPropertyKeys<Key>(keys, keyOrder);
      for (let position = 0; position < sorted.length; position++) {
        const key = sorted[position];
        if (key === undefined) throw "PROPERTY_KEY_INVARIANT";
        ordered.push(key);
      }
    }
    return ordered;
  }
  return sortPropertyKeys<Key>(keys, keyOrder);
}
/** The keys of `object`'s property map in [[OwnPropertyKeys]] order: every
 * own key except packed array indices, which precede them. */
export function propertyMapKeys<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  keyOrder: (key: Key) => number,
): Key[] {
  const keys: Key[] = [];
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    const shape = object.internalShape;
    if (shape !== undefined)
      for (const key of shape.keys) {
        if (key === undefined) throw "PROPERTY_KEY_INVARIANT";
        keys.push(key);
      }
  } else {
    const properties = object.internalRareSlots?.properties;
    if (properties !== undefined)
      for (const [key, descriptor] of properties) keys.push(key);
  }
  return sortPropertyKeys<Key>(keys, keyOrder);
}
function sortPropertyKeys<Key>(
  keys: Key[],
  keyOrder: (key: Key) => number,
): Key[] {
  keys.sort((left, right): number => {
    if (left === undefined || right === undefined)
      throw "PROPERTY_KEY_INVARIANT";
    const a = keyOrder(left),
      b = keyOrder(right);
    const groupA = a >= 0 ? 0 : a === -1 ? 1 : 2,
      groupB = b >= 0 ? 0 : b === -1 ? 1 : 2;
    return groupA !== groupB ? groupA - groupB : groupA === 0 ? a - b : 0;
  });
  return keys;
}

/** Ordinary fallbacks skip only this object's override. Prototype and descriptor
 * operations still dispatch normally, including through other exotic objects. */
export function ordinaryHasProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
): boolean {
  if (getOwnProperty<Key, Value>(object, key) !== undefined) return true;
  const parent = getPrototype<Key, Value>(object);
  return parent !== undefined && hasProperty<Key, Value>(parent, key);
}
export function ordinaryGetProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  receiver: Value,
  hooks: ObjectHooks<Value>,
): Value {
  const descriptor = getOwnProperty<Key, Value>(object, key);
  if (descriptor !== undefined) {
    if (!descriptor.accessor) return descriptor.value;
    if (hooks.sameValue(descriptor.get, hooks.undefinedValue))
      return hooks.undefinedValue;
    return hooks.call(descriptor.get, receiver, []);
  }
  const parent = getPrototype<Key, Value>(object);
  return parent === undefined
    ? hooks.undefinedValue
    : getProperty<Key, Value>(parent, key, receiver, hooks);
}
export function ordinarySetProperty<Key, Value>(
  object: OrdinaryObject<Key, Value>,
  key: Key,
  value: Value,
  receiver: Receiver<Key, Value>,
  hooks: ObjectHooks<Value>,
): boolean {
  const descriptor = getOwnProperty<Key, Value>(object, key);
  if (descriptor === undefined) {
    const parent = getPrototype<Key, Value>(object);
    if (parent !== undefined)
      return setProperty<Key, Value>(parent, key, value, receiver, hooks);
  } else {
    if (descriptor.accessor) {
      if (hooks.sameValue(descriptor.set, hooks.undefinedValue))
        return failPropertyOperation(2, key);
      hooks.call(descriptor.set, receiver.value, [value]);
      return true;
    }
    if (!descriptor.writable) return failPropertyOperation(1, key);
  }
  return writeReceiverProperty<Key, Value>(key, value, receiver, hooks);
}
/** Compute packed 4-bit inline slot indices (`0..7`) for `keys` on a fast-mode
 * ordinary uncontracted object, or return -1 when any key is missing, spilled,
 * non-inline-data, non-writable (when written), or the object is contracted,
 * exotic, dictionary-mode, or (when writing) used as a prototype. */
export function computeShapeGroupSlots(
  object: ScriptObject,
  keys: readonly string[],
  writtenMask: number,
): number {
  const count = keys.length;
  if (count === 0 || count > 8) return -1;
  if (
    (object.internalFlags & (objectFlagDictionary | objectFlagContracted)) !==
      0 ||
    object.internalRareSlots?.internalMethods !== undefined ||
    object.internalRareSlots?.internalColdSlots?.internalPropertyContract !==
      undefined
  )
    return -1;
  const shape = object.internalShape;
  if (shape === undefined || shape.keys.length === 0) return -1;
  const exactOrder = (writtenMask & 0x100) !== 0;
  const writes = writtenMask & 0xff;
  if (
    writes !== 0 &&
    ((object.internalFlags & objectFlagUsedAsPrototype) !== 0 || !shape.shared)
  )
    return -1;
  let packed = 0;
  for (let i = 0; i < count; i++) {
    const key = keys[i];
    if (key === undefined) return -1;
    const slot = shapeKeyIndex<ScriptPropertyKey, unknown>(shape, key);
    if (slot < 0 || slot >= shape.inlineCapacity) return -1;
    if (exactOrder && slot !== i) return -1;
    const kind = shape.kinds[slot] ?? 0;
    if ((kind & propertyNotInlineData) !== 0) return -1;
    if (((writes >>> i) & 1) !== 0 && !inlineWritableData(kind)) return -1;
    packed = (packed | (slot << (i * 4))) >>> 0;
  }
  return packed;
}
/** Verify that `object` has a cacheable shape with NO own property `key` and
 * inherits `expectedValue` as an ordinary non-accessor data property from an
 * ordinary prototype chain. Marks every traversed prototype with
 * `markPrototype` only after verification succeeds, and returns `object`'s
 * shape (or undefined when uncacheable). */
export function verifyInheritedMethodShape(
  object: ScriptObject,
  key: string,
  expectedValue: unknown,
): ScriptShape | undefined {
  if (hasCustomPropertyGet<ScriptPropertyKey, unknown>(object))
    return undefined;
  const shape = cacheableShape(object, key);
  if (shape === undefined) return undefined;
  if ((object.internalFlags & objectFlagDictionary) === 0) {
    if (shapeKeyIndex<ScriptPropertyKey, unknown>(shape, key) >= 0)
      return undefined;
  }
  const visited: ScriptObject[] = [];
  let cursor = objectPrototype<ScriptPropertyKey, unknown>(object);
  let found = false;
  for (let depth = 0; depth < maxCachedPrototypeDepth; depth++) {
    if (cursor === undefined) return undefined;
    if (hasCustomPropertyGet<ScriptPropertyKey, unknown>(cursor))
      return undefined;
    visited.push(cursor);
    if ((cursor.internalFlags & objectFlagDictionary) === 0) {
      const inherited = cursor.internalShape;
      if (inherited !== undefined) {
        const idx = shapeKeyIndex<ScriptPropertyKey, unknown>(inherited, key);
        if (idx >= 0) {
          if (((inherited.kinds[idx] ?? 0) & propertyNotInlineData) !== 0)
            return undefined;
          if (
            fastValue<ScriptPropertyKey, unknown>(cursor, inherited, idx) !==
            expectedValue
          )
            return undefined;
          found = true;
          break;
        }
      }
    } else {
      const desc = ordinaryGetOwnProperty<ScriptPropertyKey, unknown>(
        cursor,
        key,
      );
      if (desc !== undefined) {
        if (desc.accessor || desc.value !== expectedValue) return undefined;
        found = true;
        break;
      }
    }
    cursor = objectPrototype<ScriptPropertyKey, unknown>(cursor);
  }
  if (!found) return undefined;
  for (let i = 0; i < visited.length; i++) {
    const proto = visited[i];
    if (
      proto !== undefined &&
      (proto.internalFlags & objectFlagUsedAsPrototype) === 0
    )
      markPrototype<ScriptPropertyKey, unknown>(proto);
  }
  return object.internalShape;
}
