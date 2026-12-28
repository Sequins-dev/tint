import type { RealmReferrer } from "../modules/referrer.ts";
import { takePendingErrorMessage } from "../environments/records/index.ts";
import {
  createIntrinsicFunctions,
  type IntrinsicFunctions,
} from "./intrinsic-functions.ts";
import type { ByteAllocator } from "../bytes/index.ts";
import type { SharedBlockService } from "../bytes/shared.ts";
import type { ModuleLoader } from "../modules/loading.ts";
import { installModuleSourceIntrinsic } from "./module-source.ts";
import type { NamedTimeZoneProvider } from "./named-time-zones.ts";
import type { RegExpExecScratch } from "@tint/foundation/regexp/engine";
import {
  createRegExpLegacyState,
  type RegExpLegacyState,
} from "./regexp-legacy-state.ts";
import { getFunctionRealm } from "./function-realms.ts";
import type { PromiseRecord } from "../promises/index.ts";
import type { IteratorHooks } from "../iterators/index.ts";
import { getScriptIterator, collectScriptIterator } from "./iteration.ts";
import {
  activeExecutionFrames,
  createScriptAgent,
  lookupScriptOrigin,
  runScriptContext,
  type ScriptAgent,
  type ScriptExecutionContext,
  type ScriptOrigin,
  type ScriptPosition,
  type ScriptScopeLocations,
} from "./jobs.ts";
import { installAsyncFromSyncIntrinsics } from "./async-iteration.ts";
import { installAsyncGeneratorIntrinsics } from "./async-generators.ts";
import { installGeneratorIntrinsics } from "./generators.ts";
import { installIteratorIntrinsics } from "./iterator-intrinsics.ts";
import {
  createSymbolRegistry,
  createSymbolValue,
  viewSymbolValue,
  type SymbolRegistry,
  type SymbolValue,
} from "./symbols.ts";
import type { ScriptPropertyKey } from "./symbols.ts";
import {
  ensureArrayChildShape,
  ensureExoticSlots,
  ensureRareSlots,
  sharedRareSlotsForMethods,
  exoticSlots,
  initialName,
  createObject,
  createCallableObject,
  createConstructorObject,
  getProperty,
  getOwnProperty,
  createDataProperty,
  setProperty,
  hasProperty,
  preventExtensions,
  markPrototype,
  makePrototypeImmutable,
  defineOwnProperty,
  ownKeys,
  propertyEpoch,
  type PropertyEpoch,
  type OrdinaryObject,
  type OrdinaryPropertyShape,
  type OrdinaryRareSlots,
  type ObjectHooks,
  type ObjectInternalMethods,
  type ObjectExecutionContext,
  type ObjectRegisterCold,
  type ObjectRegisterEntry,
  type ObjectScriptCall,
} from "./operations.ts";
import { viewObjectValue, viewTypeofObject } from "./values.ts";
import { instanceOfValue } from "./functions.ts";
import { bigIntToString, viewBigIntValue } from "./bigints.ts";
import { createArrayObject, type ArrayObjectHooks } from "./arrays.ts";
import { scriptPropertyKeyOrder } from "./symbols.ts";
import { stringValue, numberValue } from "./coercion.ts";
import {
  builtinFunctionMetadata,
  builtinProperty,
  builtinFunction,
  builtinAccessor,
} from "./intrinsics.ts";
import type { ProgramRealmCore } from "./program-realm-core.ts";
import { installObjectPrototype } from "./object-prototype.ts";
import { createPrimitiveObject } from "./boxed-primitives.ts";
import type { TemplateCacheEntry } from "./templates.ts";
import {
  valueField,
  writableField,
  getField,
  setField,
  enumerableField,
  configurableField,
} from "../descriptors/index.ts";

/** Embedding-owned indirect PerformEval; the source is already a String. */
export type EvalCompiler = (source: string) => unknown;
/** Caller facts and site stay opaque to the realm's dispatch layer. */
export type DirectEvalCompiler = (
  source: string,
  flags: number,
  site: unknown,
) => unknown;
/** Compiler-owned source boundary. Inputs have already undergone ToString.
 * The compiler validates syntax/bindings before prototype lookup, creates the
 * function in this realm's global environment, or reports unsupported execution.
 * JavaScript properties cannot replace this embedding-owned callback. */
export type DynamicFunctionCompiler = (
  kind: "normal" | "generator" | "async" | "async-generator",
  parameters: readonly string[],
  body: string,
  newTarget: unknown,
) => OrdinaryObject<ScriptPropertyKey, unknown>;

/** Realm-local intrinsic identities and sticky embedding diagnostics. */
export interface ErrorRealm {
  readonly objectHooks: ObjectHooks<unknown>;
  readonly shadowRealmPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  abstractModuleSourceConstructor:
    OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  readonly abstractModuleSourcePrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  moduleLoader: ModuleLoader | undefined;
  importMetaUrl: ((hostDefined: unknown) => string | undefined) | undefined;
  realmReferrer: RealmReferrer | undefined;
  readonly supportedImportAttributes: readonly string[];
  /** The realm-owned %eval% identity; ordinary global writes cannot replace it. */
  evalFunction: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  /** %Function.prototype.apply%, which forwarding call sites compare. */
  functionApply: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  /** %Function.prototype.call%, which forwarding call sites compare. */
  functionCall: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  /** Private sentinel returned by scriptArrayPop when the fast path misses. */
  readonly arrayPopMiss: OrdinaryObject<ScriptPropertyKey, unknown>;
  evalCompiler: EvalCompiler | undefined;
  directEvalCompiler: DirectEvalCompiler | undefined;
  dynamicFunctionCompiler: DynamicFunctionCompiler | undefined;
  /** Whether eval / Function code generation from strings is allowed (Node vm codeGeneration.strings). */
  codeGenerationStrings: boolean;
  /** Whether typed native objects (such as native Error/class instances) are valid thrown/rejected values in this realm. */
  allowNativeValues: boolean;
  /** Lookup a VM context's inner ErrorRealm for `moveMessagePortToContext`. */
  vmContextRealm:
    | ((
        sandbox: OrdinaryObject<ScriptPropertyKey, unknown>,
      ) => ErrorRealm | undefined)
    | undefined;
  namedTimeZones: NamedTimeZoneProvider | undefined;
  /** Stable, sorted primary-name inventory supplied by the database adapter. */
  availableTimeZoneIdentifiers: (() => readonly string[]) | undefined;
  /** Embedding wall clock, independent of the monotonic benchmark capability. */
  wallClockMilliseconds: (() => number) | undefined;
  /** Host-supplied unref'd one-shot timer for AbortSignal.timeout(). */
  scheduleUnrefTimeout:
    ((delayMs: number, callback: () => void) => () => void) | undefined;
  /** Host-owned identifier, independent of transition bytes and user-visible methods. */
  systemTimeZoneIdentifier: (() => string) | undefined;
  localTimeOffsetSeconds: ((epochSeconds: number) => number) | undefined;
  localTimeToUTC: ((localMilliseconds: number) => number) | undefined;
  readonly asyncDisposableStackPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly disposableStackPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly datePrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly temporalInstantPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly localePrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly collatorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly listFormatPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly segmenterPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly segmentsPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly segmentIteratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly pluralRulesPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly relativeTimeFormatPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly durationFormatPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly displayNamesPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly dateTimeFormatPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly numberFormatPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly temporalPlainTimePrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly temporalZonedDateTimePrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly temporalPlainYearMonthPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly temporalPlainMonthDayPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly temporalPlainDateTimePrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly temporalDurationPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly temporalPlainDatePrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  bufferMaxBytes: number;
  bufferAllocator: ByteAllocator | undefined;
  sharedBlockService: SharedBlockService | undefined;
  readonly typedArrayPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly typedArrayPrototypes: Map<
    string,
    OrdinaryObject<ScriptPropertyKey, unknown>
  >;
  typedArrayIntegerIndexed:
    | {
        readonly hooks: ObjectHooks<unknown>;
        readonly methods: ObjectInternalMethods<ScriptPropertyKey, unknown>;
      }
    | undefined;
  readonly dataViewPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly arrayBufferPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly sharedArrayBufferPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  /** Undefined selects the engine's input-proportional default work allowance. */
  regexpMaxSteps: number | undefined;
  regexpScratch: RegExpExecScratch | undefined;
  readonly regexpLegacyState: RegExpLegacyState;
  readonly regexpPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  /** Last propertyEpoch at which RegExp.prototype kept its unmodified exec,
   * flags, and per-flag getters (-1 when unverified). */
  cleanRegExpPrototypeEpoch: number;
  regexpPrototypeExec: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  regexpPrototypeFlagsGetter:
    OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  regexpPrototypeFlagGetters:
    readonly OrdinaryObject<ScriptPropertyKey, unknown>[] | undefined;
  /** Embedding resource limit in base-2^26 digits; defaults to the representation limit. */
  bigIntMaxDigits: number;
  readonly asyncFromSyncIteratorPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly asyncGeneratorFunctionPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly asyncGeneratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly asyncIteratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly asyncFunctionPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  promiseRejectionTracker: (
    promise: PromiseRecord<unknown>,
    operation: "reject" | "handle",
  ) => void;
  arrayConstructor: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  readonly promisePrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  promiseConstructor: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  promiseResolve: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  promiseThen: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  readonly agent: ScriptAgent;
  readonly executionContext: ObjectExecutionContext<unknown>;
  cachedAnonymousContextKey: ScriptExecutionContext | undefined;
  cachedAnonymousExecution: ObjectExecutionContext<unknown> | undefined;
  cachedNativeEntryScript: ObjectScriptCall<unknown> | undefined;
  cachedNativeEntryContext: ScriptExecutionContext | undefined;
  cachedNativeEntry: ObjectRegisterEntry<unknown> | undefined;
  cachedAnonymousCold: ObjectRegisterCold<unknown> | undefined;
  cachedAnonymousRareSlotsKey: ObjectExecutionContext<unknown> | undefined;
  cachedAnonymousRareSlots:
    OrdinaryRareSlots<ScriptPropertyKey, unknown> | undefined;
  cachedTailRareSlotsKey: ObjectExecutionContext<unknown> | undefined;
  cachedTailRareSlots:
    OrdinaryRareSlots<ScriptPropertyKey, unknown> | undefined;
  readonly generatorFunctionPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly generatorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly setPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly setIteratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly mapPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly weakMapPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly weakSetPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly weakRefPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly finalizationRegistryPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly mapIteratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly iteratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly regexpStringIteratorPrototype: OrdinaryObject<
    ScriptPropertyKey,
    unknown
  >;
  readonly arrayIteratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly stringIteratorPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  arrayValues: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  arrayIteratorNext: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  typedArrayValues: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
  scriptIteratorHooks: IteratorHooks<unknown> | undefined;
  iteratorResultShape:
    OrdinaryPropertyShape<ScriptPropertyKey, unknown> | undefined;
  iteratorResultFlags: number;
  regexpMatchShape:
    OrdinaryPropertyShape<ScriptPropertyKey, unknown> | undefined;
  cleanArrayIteratorEpoch: number;
  /** Builtins generated calls may perform inline (see intrinsic-functions.ts). */
  readonly intrinsicFunctions: IntrinsicFunctions;
  readonly symbolRegistry: SymbolRegistry;
  readonly intlFallbackSymbol: SymbolValue;
  readonly symbolPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly bigIntPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly templateObjects: TemplateCacheEntry[];
  readonly numberPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly booleanPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly stringPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly arrayPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly arrayHooks: ArrayObjectHooks<ScriptPropertyKey, unknown>;
  /** Pre-initialized empty shape for dense arrays inheriting from arrayPrototype. */
  readonly arrayChildShape: OrdinaryPropertyShape<ScriptPropertyKey, unknown>;
  /** Pre-initialized exotic methods shared by arrays in this realm. */
  readonly arrayMethods: ObjectInternalMethods<ScriptPropertyKey, unknown>;
  /** Pre-initialized shared read-only rare slots carrying `arrayMethods`. */
  readonly arrayRareSlots: OrdinaryRareSlots<ScriptPropertyKey, unknown>;
  /** Last propertyEpoch at which arrayPrototype/objectPrototype satisfied the
   * fast packed-append prototype-chain invariant (-1 when unverified). */
  cleanArrayPushEpoch: number;
  /** Last propertyEpoch at which Array.prototype.constructor and Array[@@species]
   * satisfied the default-species fast-path invariant (-1 when unverified). */
  cleanArraySpeciesEpoch: number;
  /** Last Array.internalPropertyEpoch validated with cleanArraySpeciesEpoch. */
  cleanArraySpeciesCtorEpoch: number;
  /** Intrinsic Array[Symbol.species] getter installed at realm creation. */
  arraySpeciesGetter: unknown;
  /** Last propertyEpoch at which Promise.prototype.constructor and
   * Promise[@@species] had their initial values (-1 when unverified). */
  cleanPromiseSpeciesEpoch: number;
  /** Promise.internalPropertyEpoch validated with cleanPromiseSpeciesEpoch. */
  cleanPromiseSpeciesCtorEpoch: number;
  /** The context all built-in functions of the realm enter with, once one
   * exists. */
  builtinContext: ScriptExecutionContext | undefined;
  /** Cached `(length, name)` shape for built-in functions inheriting from
   * `functionPrototype`. */
  builtinFunctionShape:
    OrdinaryPropertyShape<ScriptPropertyKey, unknown> | undefined;
  builtinFunctionFlags: number;
  /** Cached 0-slot root shape for Promise instances inheriting from
   * `promisePrototype`. */
  promiseObjectShape:
    OrdinaryPropertyShape<ScriptPropertyKey, unknown> | undefined;
  /** Intrinsic Promise[Symbol.species] getter. */
  promiseSpeciesGetter: unknown;
  /** Shared property structure epoch cell, exposed on the realm so inlineable
   * fast helpers can validate epochs without capturing module globals. */
  readonly propertyEpoch: PropertyEpoch;
  readonly throwTypeError: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly functionPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  ordinaryHasInstanceMethod: unknown;
  readonly objectPrototype: OrdinaryObject<ScriptPropertyKey, unknown>;
  /** Sticky embedding diagnostic; reset only at the start of a new host job. */
  unsupported: boolean;
  unsupportedReason: string | undefined;
  readonly prototypes: Map<string, OrdinaryObject<ScriptPropertyKey, unknown>>;
  readonly constructors: Map<
    string,
    OrdinaryObject<ScriptPropertyKey, unknown>
  >;
}

function isAsciiIdentifierPart(code: number, start: boolean): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    code === 36 ||
    code === 95 ||
    (!start && code >= 48 && code <= 57)
  );
}

/** Conservative IdentifierName test (ASCII only; anything else is quoted). */
function isPlainIdentifierName(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i++)
    if (!isAsciiIdentifierPart(text.charCodeAt(i), i === 0)) return false;
  return true;
}

/** `[Symbol.name]`, the form initial names take for well-known symbol keys. */
function isSymbolPropertyName(text: string): boolean {
  const last = text.length - 1;
  if (last < 2 || text.charCodeAt(0) !== 91 || text.charCodeAt(last) !== 93)
    return false;
  // Dot-separated IdentifierNames between the brackets.
  let segmentStart = true;
  for (let i = 1; i < last; i++) {
    const code = text.charCodeAt(i);
    if (code === 46) {
      if (segmentStart) return false;
      segmentStart = true;
    } else if (isAsciiIdentifierPart(code, segmentStart)) segmentStart = false;
    else return false;
  }
  return !segmentStart;
}

function stringLiteral(text: string): string {
  let result = '"';
  for (let i = 0; i < text.length; i++) {
    const char = text.slice(i, i + 1);
    const code = text.charCodeAt(i);
    if (char === '"' || char === "\\") result += "\\" + char;
    else if (code === 10) result += "\\n";
    else if (code === 13) result += "\\r";
    else if (code === 0x2028) result += "\\u2028";
    else if (code === 0x2029) result += "\\u2029";
    else result += char;
  }
  return result + '"';
}

/** The NativeFunctionAccessor_opt PropertyName_opt part of a built-in's
 * Function.prototype.toString result. The result must be NativeFunction syntax
 * (ECMA-262 20.2.3.5), so a property name that is not an IdentifierName or a
 * well-known symbol key (Annex B's `get $&`, for example) is written as a
 * computed string-literal name. */
function nativeFunctionName(initialName: string): string {
  const accessor =
    initialName.startsWith("get ") || initialName.startsWith("set ")
      ? initialName.slice(0, 4)
      : "";
  const name = initialName.slice(accessor.length);
  return name === "" ||
    isPlainIdentifierName(name) ||
    isSymbolPropertyName(name)
    ? initialName
    : accessor + "[" + stringLiteral(name) + "]";
}

export function createErrorRealm(
  objectPrototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  hooks: ObjectHooks<unknown>,
  symbolRegistry: SymbolRegistry = createSymbolRegistry(),
  agent: ScriptAgent = createScriptAgent(),
  supportedImportAttributes: readonly string[] = [],
): ErrorRealm {
  makePrototypeImmutable<ScriptPropertyKey, unknown>(objectPrototype);
  const prototypes = new Map<
    string,
    OrdinaryObject<ScriptPropertyKey, unknown>
  >();
  function prototype(
    name: string,
    parent: OrdinaryObject<ScriptPropertyKey, unknown>,
  ): OrdinaryObject<ScriptPropertyKey, unknown> {
    const object = createObject<ScriptPropertyKey, unknown>(parent);
    builtinProperty(object, "name", name, true, true, hooks);
    builtinProperty(object, "message", "", true, true, hooks);
    return object;
  }
  const error = prototype("Error", objectPrototype);
  prototypes.set("error", error);
  const typePrototype = prototype("TypeError", error);
  prototypes.set("type", typePrototype);
  prototypes.set("reference", prototype("ReferenceError", error));
  prototypes.set("syntax", prototype("SyntaxError", error));
  prototypes.set("range", prototype("RangeError", error));
  prototypes.set("eval", prototype("EvalError", error));
  prototypes.set("uri", prototype("URIError", error));
  prototypes.set("aggregate", prototype("AggregateError", error));
  prototypes.set("suppressed", prototype("SuppressedError", error));
  const executionContext: ObjectExecutionContext<unknown> = {
    getRealm: (): ErrorRealm => realm,
    // Built-ins keep the caller's Script or module: a caller in this realm
    // already has that context record.
    run: (action): unknown => {
      const active = agent.activeContext;
      return runScriptContext<unknown>(
        agent,
        active !== undefined && active.realm === realm
          ? active
          : {
              realm,
              scriptOrModule:
                active === undefined ? undefined : active.scriptOrModule,
            },
        action,
      );
    },
    call: (implementation, receiver, args): unknown => {
      const active = agent.activeContext;
      if (active !== undefined && active.realm === realm)
        return implementation(receiver, args);
      const next: ScriptExecutionContext = {
        realm,
        scriptOrModule:
          active === undefined ? undefined : active.scriptOrModule,
      };
      const depth = agent.executionContextDepth;
      agent.executionContextDepth = depth + 1;
      agent.activeContext = next;
      try {
        return implementation(receiver, args);
      } finally {
        agent.executionContextDepth = depth;
        agent.activeContext = active;
      }
    },
    construct: (implementation, args, newTarget): unknown => {
      const active = agent.activeContext;
      if (active !== undefined && active.realm === realm)
        return implementation(args, newTarget);
      const next: ScriptExecutionContext = {
        realm,
        scriptOrModule:
          active === undefined ? undefined : active.scriptOrModule,
      };
      const depth = agent.executionContextDepth;
      agent.executionContextDepth = depth + 1;
      agent.activeContext = next;
      try {
        return implementation(args, newTarget);
      } finally {
        agent.executionContextDepth = depth;
        agent.activeContext = active;
      }
    },
  };
  const functionPrototype = createCallableObject<ScriptPropertyKey, unknown>(
    objectPrototype,
    (receiver, args): unknown => undefined,
    executionContext,
  );
  builtinFunctionMetadata(functionPrototype, "", 0, hooks);
  const throwTypeError = createCallableObject<ScriptPropertyKey, unknown>(
    functionPrototype,
    (receiver, args): unknown => {
      throw errorFromPrototype(typePrototype, agent, "TypeError");
    },
  );
  ensureRareSlots<ScriptPropertyKey, unknown>(
    throwTypeError,
  ).internalInitialName = "";
  builtinProperty(throwTypeError, "length", 0, false, false, hooks);
  builtinProperty(throwTypeError, "name", "", false, false, hooks);
  preventExtensions<ScriptPropertyKey, unknown>(throwTypeError);
  for (const name of ["caller", "arguments"]) {
    if (name === undefined) throw "RESTRICTED_FUNCTION_KEY_INVARIANT";
    if (
      defineOwnProperty<ScriptPropertyKey, unknown>(
        functionPrototype,
        name,
        {
          fields: getField | setField | enumerableField | configurableField,
          value: undefined,
          writable: false,
          get: throwTypeError,
          set: throwTypeError,
          enumerable: false,
          configurable: true,
        },
        hooks,
      ) !== "accepted"
    )
      throw "RESTRICTED_FUNCTION_PROPERTY_INVARIANT";
  }
  // Exotic array methods execute in their caller's context. The array's home
  // realm only supplies a fallback when an embedding calls without a context.
  function activeArrayRealm(): ErrorRealm {
    const context = realm.agent.activeContext;
    return context === undefined ? realm : context.realm;
  }
  const arrayHooks: ArrayObjectHooks<ScriptPropertyKey, unknown> = {
    lengthKey: "length",
    index: (key): number => scriptPropertyKeyOrder(key),
    indexKey: (index): ScriptPropertyKey => String(index),
    numberPayload: (value): number | undefined =>
      typeof value === "number" ? value : undefined,
    fromNumber: (value): unknown => value,
    fromGeneral: (value): unknown => value,
    toNumber: (value): number => {
      const current = activeArrayRealm();
      const result = numberValue(value, hooks, current);
      if (result.error === "unsupported") rejectUnsupportedExecution(current);
      if (result.error === "type") throw createRuntimeError(current, "type");
      return result.value;
    },
    rangeError: (): unknown =>
      createRuntimeError(activeArrayRealm(), "range", "Invalid array length"),
    internalMethods: undefined,
  };
  const arrayPrototype = createArrayObject<ScriptPropertyKey, unknown>(
    0,
    objectPrototype,
    arrayHooks,
    hooks,
  );
  markPrototype<ScriptPropertyKey, unknown>(arrayPrototype);
  const arrayChildShape = ensureArrayChildShape(arrayPrototype);
  const arrayMethods = arrayHooks.internalMethods;
  if (arrayMethods === undefined) throw "ARRAY_METHODS_INVARIANT";
  const arrayRareSlots = sharedRareSlotsForMethods<ScriptPropertyKey, unknown>(
    arrayMethods,
  );
  const iteratorPrototype = createObject<ScriptPropertyKey, unknown>(
    objectPrototype,
  );
  const asyncIteratorPrototype = createObject<ScriptPropertyKey, unknown>(
    objectPrototype,
  );
  const importAttributes: string[] = [];
  for (const attribute of supportedImportAttributes) {
    if (attribute === undefined) throw "IMPORT_ATTRIBUTE_POLICY_INVARIANT";
    importAttributes.push(attribute);
  }
  const realm: ErrorRealm = {
    objectHooks: hooks,
    shadowRealmPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    abstractModuleSourceConstructor: undefined,
    abstractModuleSourcePrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    moduleLoader: undefined,
    importMetaUrl: undefined,
    realmReferrer: undefined,
    supportedImportAttributes: importAttributes,
    dynamicFunctionCompiler: undefined,
    evalFunction: undefined,
    functionApply: undefined,
    functionCall: undefined,
    arrayPopMiss: createObject<ScriptPropertyKey, unknown>(undefined),
    evalCompiler: undefined,
    directEvalCompiler: undefined,
    codeGenerationStrings: true,
    allowNativeValues: false,
    vmContextRealm: undefined,
    namedTimeZones: undefined,
    availableTimeZoneIdentifiers: undefined,
    wallClockMilliseconds: undefined,
    scheduleUnrefTimeout: undefined,
    systemTimeZoneIdentifier: undefined,
    localTimeOffsetSeconds: undefined,
    localTimeToUTC: undefined,
    datePrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    temporalPlainYearMonthPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    temporalPlainMonthDayPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    temporalZonedDateTimePrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    temporalPlainTimePrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    localePrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    durationFormatPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    displayNamesPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    dateTimeFormatPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    numberFormatPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    relativeTimeFormatPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    pluralRulesPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    collatorPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    listFormatPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    segmenterPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    segmentsPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    segmentIteratorPrototype: createObject<ScriptPropertyKey, unknown>(
      iteratorPrototype,
    ),
    temporalInstantPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    temporalPlainDateTimePrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    temporalDurationPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    disposableStackPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    asyncDisposableStackPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    temporalPlainDatePrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    bigIntMaxDigits: 0xffffffff,
    asyncIteratorPrototype,
    asyncFromSyncIteratorPrototype: createObject<ScriptPropertyKey, unknown>(
      asyncIteratorPrototype,
    ),
    asyncGeneratorFunctionPrototype: createObject<ScriptPropertyKey, unknown>(
      functionPrototype,
    ),
    asyncGeneratorPrototype: createObject<ScriptPropertyKey, unknown>(
      asyncIteratorPrototype,
    ),
    asyncFunctionPrototype: createObject<ScriptPropertyKey, unknown>(
      functionPrototype,
    ),
    promiseRejectionTracker: (promise, operation): void => {},
    arrayConstructor: undefined,
    promisePrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    promiseConstructor: undefined,
    promiseResolve: undefined,
    promiseThen: undefined,
    agent,
    executionContext,
    cachedAnonymousContextKey: undefined,
    cachedAnonymousExecution: undefined,
    cachedNativeEntryScript: undefined,
    cachedNativeEntryContext: undefined,
    cachedNativeEntry: undefined,
    cachedAnonymousCold: undefined,
    cachedAnonymousRareSlotsKey: undefined,
    cachedAnonymousRareSlots: undefined,
    cachedTailRareSlotsKey: undefined,
    cachedTailRareSlots: undefined,
    generatorFunctionPrototype: createObject<ScriptPropertyKey, unknown>(
      functionPrototype,
    ),
    iteratorPrototype,
    setPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    setIteratorPrototype: createObject<ScriptPropertyKey, unknown>(
      iteratorPrototype,
    ),
    mapPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    weakMapPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    weakSetPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    weakRefPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    finalizationRegistryPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    mapIteratorPrototype: createObject<ScriptPropertyKey, unknown>(
      iteratorPrototype,
    ),
    generatorPrototype: createObject<ScriptPropertyKey, unknown>(
      iteratorPrototype,
    ),
    regexpStringIteratorPrototype: createObject<ScriptPropertyKey, unknown>(
      iteratorPrototype,
    ),
    arrayIteratorPrototype: createObject<ScriptPropertyKey, unknown>(
      iteratorPrototype,
    ),
    stringIteratorPrototype: createObject<ScriptPropertyKey, unknown>(
      iteratorPrototype,
    ),
    arrayValues: undefined,
    arrayIteratorNext: undefined,
    typedArrayValues: undefined,
    scriptIteratorHooks: undefined,
    iteratorResultShape: undefined,
    iteratorResultFlags: 0,
    regexpMatchShape: undefined,
    cleanArrayIteratorEpoch: -1,
    intrinsicFunctions: createIntrinsicFunctions(),
    symbolRegistry,
    intlFallbackSymbol: createSymbolValue("IntlLegacyConstructedSymbol"),
    symbolPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    typedArrayPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    typedArrayPrototypes: new Map<
      string,
      OrdinaryObject<ScriptPropertyKey, unknown>
    >(),
    typedArrayIntegerIndexed: undefined,
    dataViewPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    // Implementation allocation cap per buffer (CreateByteDataBlock may throw
    // RangeError). 32 MiB covers every pinned Test262 allocation that must
    // succeed (staging/sm/extensions/dataview.js: 20 MiB).
    bufferMaxBytes: 33554432,
    bufferAllocator: undefined,
    sharedBlockService: undefined,
    arrayBufferPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    sharedArrayBufferPrototype: createObject<ScriptPropertyKey, unknown>(
      objectPrototype,
    ),
    regexpMaxSteps: undefined,
    regexpScratch: undefined,
    regexpLegacyState: createRegExpLegacyState(),
    regexpPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    cleanRegExpPrototypeEpoch: -1,
    regexpPrototypeExec: undefined,
    regexpPrototypeFlagsGetter: undefined,
    regexpPrototypeFlagGetters: undefined,
    bigIntPrototype: createObject<ScriptPropertyKey, unknown>(objectPrototype),
    templateObjects: [],
    numberPrototype: createPrimitiveObject("number", 0, objectPrototype, hooks),
    booleanPrototype: createPrimitiveObject(
      "boolean",
      false,
      objectPrototype,
      hooks,
    ),
    stringPrototype: createPrimitiveObject(
      "string",
      "",
      objectPrototype,
      hooks,
    ),
    arrayPrototype,
    arrayHooks,
    arrayChildShape,
    arrayMethods,
    arrayRareSlots,
    cleanArrayPushEpoch: -1,
    cleanArraySpeciesEpoch: -1,
    cleanArraySpeciesCtorEpoch: -1,
    arraySpeciesGetter: undefined,
    cleanPromiseSpeciesEpoch: -1,
    cleanPromiseSpeciesCtorEpoch: -1,
    builtinContext: undefined,
    builtinFunctionShape: undefined,
    builtinFunctionFlags: 0,
    promiseObjectShape: undefined,
    promiseSpeciesGetter: undefined,
    propertyEpoch,
    throwTypeError,
    prototypes,
    constructors: new Map<string, OrdinaryObject<ScriptPropertyKey, unknown>>(),
    objectPrototype,
    functionPrototype,
    ordinaryHasInstanceMethod: undefined,
    unsupported: false,
    unsupportedReason: undefined,
  };
  installObjectPrototype(realm, hooks);
  installModuleSourceIntrinsic(realm, hooks);
  installIteratorIntrinsics(realm, hooks);
  installGeneratorIntrinsics(realm, hooks);
  installAsyncGeneratorIntrinsics(realm, hooks);
  installAsyncFromSyncIntrinsics(realm, hooks);
  // Retain native initial names without reading user-overridable properties.
  // Source-defined functions use compiler-retained text when supplied.
  const functionString = builtinFunction(
    realm.functionPrototype,
    "toString",
    0,
    (receiver, args): unknown => {
      const fn = viewObjectValue(receiver, realm.objectPrototype);
      if (fn === undefined || fn.internalRareSlots?.internalCall === undefined)
        throw createRuntimeError(realm, "type");
      const source = exoticSlots(fn).internalSourceText;
      if (source !== undefined) return source;
      const name = initialName(fn);
      if (name !== undefined)
        return "function " + nativeFunctionName(name) + "() { [native code] }";
      return "function () { [native code] }";
    },
    hooks,
  );
  builtinProperty(
    realm.functionPrototype,
    "toString",
    functionString,
    true,
    true,
    hooks,
  );
  // Array stringification requires join; do not inherit Object stringification.
  builtinProperty(
    arrayPrototype,
    "toString",
    builtinFunction(
      functionPrototype,
      "toString",
      0,
      (receiver, args): unknown => rejectUnsupportedExecution(realm),
      hooks,
    ),
    true,
    true,
    hooks,
  );
  return realm;
}
/** Engine-created errors need no user coercion; omit message on allocation-free paths. */
export function createRuntimeError(
  realm: ErrorRealm,
  kind: string,
  message?: string,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const pending = takePendingErrorMessage(kind);
  const text = message ?? pending;
  const prototype = realm.prototypes.get(kind);
  if (prototype === undefined) throw "UNKNOWN_RUNTIME_ERROR_KIND";
  const constructor = realm.constructors.get(kind);
  const name =
    (constructor === undefined ? undefined : initialName(constructor)) ??
    "Error";
  const error = errorFromPrototype(prototype, realm.agent, name, text ?? "");
  if (text !== undefined && text !== "")
    builtinProperty(error, "message", text, true, true, realm.objectHooks);
  return error;
}

/** Dispatch through an adapter-supplied operation without reaching program
 * instance state from a retained helper. */
export function realmErrorOperation(
  value: unknown,
  operation: string,
): unknown {
  // Retained: it reads the exotic slot directly instead of calling
  // exoticSlots in another module.
  const object = viewTypeofObject(value);
  const exotic =
    object === undefined
      ? undefined
      : object.internalRareSlots?.internalExoticSlots;
  const access =
    exotic === undefined ? undefined : exotic.internalTypedErrorAccess;
  return access === undefined ? undefined : access(operation);
}

function attachTypedErrorAccess(
  object: OrdinaryObject<ScriptPropertyKey, unknown>,
  value: unknown,
  identity: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
): void {
  function get(key: string): unknown {
    return getProperty<ScriptPropertyKey, unknown>(object, key, value, hooks);
  }
  ensureExoticSlots(object).internalTypedErrorAccess = (
    operation: string,
  ): unknown => {
    if (operation.startsWith("has:"))
      return hasProperty<ScriptPropertyKey, unknown>(
        object,
        operation.slice(4),
      );
    if (operation.startsWith("get:")) return get(operation.slice(4));
    switch (operation) {
      case "identity":
        return identity;
      case "attached":
        return true;
      case "contract": {
        if (
          typeof get("name") !== "string" ||
          typeof get("message") !== "string"
        )
          return false;
        if (!hasProperty<ScriptPropertyKey, unknown>(object, "stack"))
          return true;
        const stack = get("stack");
        return stack === undefined || typeof stack === "string";
      }
      case "message":
      case "name":
      case "stack": {
        const result = get(operation);
        if (
          typeof result === "string" ||
          (operation === "stack" && result === undefined)
        )
          return result;
        throw createRuntimeError(realm, "type");
      }
      default: {
        if (!hasProperty<ScriptPropertyKey, unknown>(global, operation))
          throw createRuntimeError(realm, "reference");
        const constructor = getProperty<ScriptPropertyKey, unknown>(
          global,
          operation,
          global,
          hooks,
        );
        const result = instanceOfValue(value, constructor, hooks, realm);
        if (result.error !== "none") throw createRuntimeError(realm, "type");
        return result.value;
      }
    }
  };
}

/** Enroll a realm argument in the typed error bridge, preserving identity. */
export function prepareRealmErrorArgument(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
): unknown {
  const object = viewObjectValue(value, realm.objectPrototype);
  if (object === undefined) return value;
  const access = exoticSlots(object).internalTypedErrorAccess;
  if (access !== undefined) return access("identity");
  attachTypedErrorAccess(object, value, value, realm, hooks, global);
  return value;
}

export function createNativeErrorView(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  kind: string,
  message: string,
  hasMessage: boolean,
  native: unknown,
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const object = createRuntimeError(realm, kind);
  if (hasMessage) {
    builtinProperty(object, "message", message, true, true, hooks);
    const ctor = realm.constructors.get(kind);
    updateErrorStackMessage(
      object,
      (ctor === undefined ? undefined : initialName(ctor)) ?? "Error",
      message,
    );
  }
  attachTypedErrorAccess(object, object, native, realm, hooks, global);
  return object;
}
/** Node's coded errors use ordinary data properties. The producer supplies
 * the ordering used by its own constructor or native error callback. */
export function createCodedRuntimeError(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  kind: string,
  message: string,
  code: string,
  errno: number | undefined,
  codeFirst: boolean,
  syscall?: string,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const object = createRuntimeError(realm, kind);
  if (codeFirst)
    createDataProperty<ScriptPropertyKey, unknown>(object, "code", code, hooks);
  builtinProperty(object, "message", message, true, true, hooks);
  const ctor = realm.constructors.get(kind);
  updateErrorStackMessage(
    object,
    (ctor === undefined ? undefined : initialName(ctor)) ?? "Error",
    message,
  );
  if (errno !== undefined)
    createDataProperty<ScriptPropertyKey, unknown>(
      object,
      "errno",
      errno,
      hooks,
    );
  if (!codeFirst)
    createDataProperty<ScriptPropertyKey, unknown>(object, "code", code, hooks);
  if (syscall !== undefined)
    createDataProperty<ScriptPropertyKey, unknown>(
      object,
      "syscall",
      syscall,
      hooks,
    );
  return object;
}

export function createNativeCodedErrorView(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  kind: string,
  message: string,
  code: string,
  errno: number | undefined,
  codeFirst: boolean,
  native: unknown,
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  syscall?: string,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const object = createCodedRuntimeError(
    realm,
    hooks,
    kind,
    message,
    code,
    errno,
    codeFirst,
    syscall,
  );
  attachTypedErrorAccess(object, object, native, realm, hooks, global);
  return object;
}

export function createNativeSystemErrorView(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  message: string,
  errno: number,
  code: string,
  text: string,
  syscall: string,
  native: unknown,
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const key = "node:system-error";
  const errorPrototype = realm.prototypes.get("error");
  if (errorPrototype === undefined) throw "ERROR_PROTOTYPE_INVARIANT";
  const existing = realm.prototypes.get(key);
  const prototype =
    existing ?? createObject<ScriptPropertyKey, unknown>(errorPrototype);
  if (existing === undefined) realm.prototypes.set(key, prototype);
  const object = errorFromPrototype(prototype, realm.agent, "SystemError");
  const info = createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
  createDataProperty<ScriptPropertyKey, unknown>(info, "errno", errno, hooks);
  createDataProperty<ScriptPropertyKey, unknown>(info, "code", code, hooks);
  createDataProperty<ScriptPropertyKey, unknown>(info, "message", text, hooks);
  createDataProperty<ScriptPropertyKey, unknown>(
    info,
    "syscall",
    syscall,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    object,
    "code",
    "ERR_SYSTEM_ERROR",
    hooks,
  );
  builtinProperty(object, "name", "SystemError", true, true, hooks);
  builtinProperty(object, "message", message, true, true, hooks);
  updateErrorStackMessage(object, "SystemError", message);
  defineOwnProperty<ScriptPropertyKey, unknown>(
    object,
    "info",
    {
      fields: 51,
      value: info,
      writable: false,
      enumerable: true,
      configurable: true,
      get: undefined,
      set: undefined,
    },
    hooks,
  );
  function alias(key: string): void {
    const get = builtinFunction(
      realm.functionPrototype,
      "get",
      0,
      (receiver, args): unknown =>
        getProperty<ScriptPropertyKey, unknown>(info, key, info, hooks),
      hooks,
    );
    const set = builtinFunction(
      realm.functionPrototype,
      "set",
      1,
      (receiver, args): unknown => {
        if (
          !setProperty<ScriptPropertyKey, unknown>(
            info,
            key,
            args[0],
            { object: info, value: info },
            hooks,
          )
        )
          throw createRuntimeError(realm, "type");
        return undefined;
      },
      hooks,
    );
    defineOwnProperty<ScriptPropertyKey, unknown>(
      object,
      key,
      {
        fields: 60,
        value: undefined,
        writable: false,
        enumerable: true,
        configurable: true,
        get,
        set,
      },
      hooks,
    );
  }
  alias("errno");
  alias("syscall");
  attachTypedErrorAccess(object, object, native, realm, hooks, global);
  return object;
}
/** Resource cleanup uses intrinsic failure objects, without invoking a mutable
 * global SuppressedError constructor or performing message coercion. */
export function createSuppressedRuntimeError(
  realm: ErrorRealm,
  error: unknown,
  suppressed: unknown,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const result = createRuntimeError(
    realm,
    "suppressed",
    "An error was suppressed during disposal",
  );
  initializeSuppressedError(result, error, suppressed, hooks);
  return result;
}
function initializeSuppressedError(
  target: OrdinaryObject<ScriptPropertyKey, unknown>,
  error: unknown,
  suppressed: unknown,
  hooks: ObjectHooks<unknown>,
): void {
  builtinProperty(target, "error", error, true, true, hooks);
  builtinProperty(target, "suppressed", suppressed, true, true, hooks);
}
function selectScriptScope(
  origin: ScriptOrigin,
  frameName: string,
  hasOuterSameScript: boolean,
): ScriptScopeLocations | undefined {
  const locations = origin.locations;
  if (locations === undefined) return undefined;
  if (frameName !== "")
    return locations.functions.get(frameName) ?? locations.topLevel;
  if (
    (hasOuterSameScript || origin.wrapperLineOffset > 0) &&
    locations.anonymous !== undefined
  )
    return locations.anonymous;
  return locations.topLevel;
}
function lookupPosition(
  map: ReadonlyMap<string, ScriptPosition> | undefined,
  key: string,
): ScriptPosition | undefined {
  return map === undefined || key === "" ? undefined : map.get(key);
}
function formatOriginLocation(
  origin: ScriptOrigin,
  pos: ScriptPosition,
): string {
  const userLine = Math.max(1, pos.line - origin.wrapperLineOffset);
  const displayLine = userLine + origin.lineOffset;
  const displayCol = pos.column + (userLine === 1 ? origin.columnOffset : 0);
  return origin.filename + ":" + String(displayLine) + ":" + String(displayCol);
}
export function captureErrorStack(
  error: OrdinaryObject<ScriptPropertyKey, unknown>,
  agent: ScriptAgent,
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  message: string = "",
): void {
  const slots = ensureExoticSlots(error);
  slots.internalErrorData = true;
  let trace =
    name === "" ? message : message === "" ? name : name + ": " + message;
  const frames = activeExecutionFrames(agent, prototype);
  if (frames.length > 0) {
    for (let index = 0; index < frames.length; index++) {
      const frame = frames[index];
      if (frame === undefined) continue;
      const origin = lookupScriptOrigin(agent, frame.scriptOrModule);
      if (origin === undefined) {
        trace += "\n    at " + (frame.name || "<anonymous>");
        continue;
      }
      let hasOuterSameScript = false;
      for (let outer = index + 1; outer < frames.length; outer++) {
        const candidate = frames[outer];
        if (
          candidate !== undefined &&
          candidate.scriptOrModule === frame.scriptOrModule
        ) {
          hasOuterSameScript = true;
          break;
        }
      }
      const scope = selectScriptScope(origin, frame.name, hasOuterSameScript);
      let pos: ScriptPosition = {
        line: 1 + origin.wrapperLineOffset,
        column: 1,
      };
      if (scope !== undefined) {
        if (index === 0) {
          pos =
            lookupPosition(scope.errorSitesByName, name) ??
            scope.errorSite ??
            lookupPosition(scope.throwSitesByName, name) ??
            scope.throwSite ??
            scope.start;
          const throwPos =
            lookupPosition(scope.throwSitesByName, name) ??
            scope.throwSite ??
            pos;
          slots.internalErrorOrigin = origin;
          slots.internalErrorThrowLine = throwPos.line;
          slots.internalErrorThrowColumn = throwPos.column;
        } else {
          const callee = frames[index - 1];
          const calleeName = callee === undefined ? "" : callee.name;
          pos =
            lookupPosition(scope.callSites, calleeName) ??
            scope.firstCallSite ??
            scope.errorSite ??
            scope.start;
        }
      } else if (index === 0) {
        slots.internalErrorOrigin = origin;
        slots.internalErrorThrowLine = pos.line;
        slots.internalErrorThrowColumn = pos.column;
      }
      const location = formatOriginLocation(origin, pos);
      trace +=
        frame.name === ""
          ? "\n    at " + location
          : "\n    at " + frame.name + " (" + location + ")";
    }
  } else {
    const active = agent.activeContext;
    if (active !== undefined) {
      const origin = lookupScriptOrigin(agent, active.scriptOrModule);
      if (origin !== undefined) {
        const scope = selectScriptScope(origin, "", false);
        const pos: ScriptPosition =
          scope === undefined
            ? { line: 1 + origin.wrapperLineOffset, column: 1 }
            : (lookupPosition(scope.errorSitesByName, name) ??
              scope.errorSite ??
              lookupPosition(scope.throwSitesByName, name) ??
              scope.throwSite ??
              scope.start);
        const throwPos =
          scope === undefined
            ? pos
            : (lookupPosition(scope.throwSitesByName, name) ??
              scope.throwSite ??
              pos);
        slots.internalErrorOrigin = origin;
        slots.internalErrorThrowLine = throwPos.line;
        slots.internalErrorThrowColumn = throwPos.column;
        trace += "\n    at " + formatOriginLocation(origin, pos);
      } else {
        trace +=
          active.scriptOrModule === undefined
            ? "\n    at <runtime>"
            : "\n    at <script>";
      }
    }
  }
  slots.internalErrorStack = trace;
}
function updateErrorStackMessage(
  error: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  message: string,
): void {
  if (message === "") return;
  const slots = error.internalRareSlots?.internalExoticSlots;
  if (slots === undefined) return;
  const stack = slots.internalErrorStack;
  if (stack === undefined) return;
  const newline = stack.indexOf("\n");
  const header = name === "" ? message : name + ": " + message;
  slots.internalErrorStack =
    newline < 0 ? header : header + stack.slice(newline);
}
function errorFromPrototype(
  prototype: OrdinaryObject<ScriptPropertyKey, unknown>,
  agent: ScriptAgent,
  name: string,
  message: string = "",
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const error = createObject<ScriptPropertyKey, unknown>(prototype);
  captureErrorStack(error, agent, prototype, name, message);
  return error;
}

const unsupportedExecutionAbort = (): void => {};

export function isUnsupportedExecutionAbort(value: unknown): boolean {
  return value === unsupportedExecutionAbort;
}

export function rejectUnsupportedExecution(
  realm: ErrorRealm,
  reason?: string,
): never {
  realm.unsupported = true;
  if (reason !== undefined && realm.unsupportedReason === undefined)
    realm.unsupportedReason = reason;
  throw unsupportedExecutionAbort;
}
/** Complete a lowered runtime result's error: "none" continues, "unsupported"
 * rejects the execution, and any other kind throws its engine-created error.
 * Lowered Scripts call this once per result instead of inlining both checks. */
export function throwIfRuntimeError(
  realm: ErrorRealm,
  error: string,
  message?: string,
): void {
  if (error === "none") return;
  if (error === "unsupported") {
    takePendingErrorMessage();
    rejectUnsupportedExecution(realm);
  }
  throw createRuntimeError(realm, error, message);
}
/** Shared result identity for AOT Scripts and runtime-compiled entries. */
export interface ScriptCompletionRecord {
  readonly error: string;
  readonly value: unknown;
}
/** The managed allocators throw a preallocated runtime closure when the heap
 * stays full after collection. A Script can only produce primitives, ordinary
 * objects (functions, proxies and namespaces included), symbols and bigints,
 * so a thrown reference that none of those views accepts is engine-internal:
 * reaching JavaScript would be an engine bug, so it is always an abort. This
 * needs no identity shared with the runtime unit, and every Script-thrown
 * value (including any string) stays ordinary. */
export function isEngineAbort(realm: ErrorRealm, value: unknown): boolean {
  if (typeof value === "function") return true;
  if (realm.allowNativeValues) return isUnsupportedExecutionAbort(value);
  return (
    typeof value === "object" &&
    value !== null &&
    viewObjectValue(value, realm.objectPrototype) === undefined &&
    viewSymbolValue(value) === undefined &&
    viewBigIntValue(value) === undefined
  );
}
/** A stack overflow or an impossible allocation observed at a JavaScript
 * boundary: the native stack guard, and the allocators for a request no heap
 * can satisfy (such as a string above the maximum length), throw a value that
 * no JavaScript value equals (undefined with a reserved payload). It becomes
 * a fresh RangeError of this realm. Recognition
 * depends only on the value, so an overflow that runtime code swallowed leaves
 * nothing behind, a JavaScript throw of undefined is never one, and an
 * overflow still unwinding is recognized however many unrelated catches ran
 * meanwhile. Other values have their ordinary treatment (undefined result). */
function stackOverflowError(realm: ErrorRealm, value: unknown): unknown {
  const guard = realm.agent.stackGuard;
  return guard !== undefined && guard.isOverflow(value)
    ? createRuntimeError(realm, "range")
    : undefined;
}
/** Every boundary where a thrown host value would become observable to
 * JavaScript (catch bindings, promise rejection, disposal and job error
 * reporting) passes it through this and uses the result. A stack overflow
 * becomes a RangeError. An engine abort marks the realm unsupported,
 * like the code budget and other engine limits, and keeps propagating, so no
 * handler runs with it. */
export function rejectEngineAbort(realm: ErrorRealm, value: unknown): unknown {
  const overflow = stackOverflowError(realm, value);
  if (overflow !== undefined) return overflow;
  if (!isEngineAbort(realm, value)) return value;
  realm.unsupported = true;
  throw value;
}
export function finishScriptExecution(
  realm: ErrorRealm,
  error: string,
  value: unknown,
): ScriptCompletionRecord {
  let completed = value;
  if (error === "throw") {
    const overflow = stackOverflowError(realm, value);
    if (overflow !== undefined) completed = overflow;
    else if (isEngineAbort(realm, value)) realm.unsupported = true;
  }
  return realm.unsupported
    ? { error: "unsupported", value: undefined }
    : { error, value: completed };
}

function messageString(
  value: unknown,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): string {
  const converted = stringValue(value, hooks, realm);
  if (converted.error === "unsupported") rejectUnsupportedExecution(realm);
  if (converted.error === "type") throw createRuntimeError(realm, "type");
  return converted.value;
}

interface CapturedStackFrame {
  readonly functionName: string;
  readonly fileName: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
  readonly isToplevel: boolean;
}

function formatCapturedFrameLine(frame: CapturedStackFrame): string {
  if (frame.fileName === "")
    return frame.functionName === "" ? "<anonymous>" : frame.functionName;
  const location =
    frame.fileName +
    ":" +
    String(frame.lineNumber) +
    ":" +
    String(frame.columnNumber);
  return frame.functionName === ""
    ? location
    : frame.functionName + " (" + location + ")";
}

function collectCapturedFrames(
  agent: ScriptAgent,
  witness: OrdinaryObject<ScriptPropertyKey, unknown>,
  name: string,
  limit: number,
  skipFunctionName: string | undefined,
): CapturedStackFrame[] {
  if (limit <= 0) return [];
  const rawFrames = activeExecutionFrames(agent, witness);
  const collected: CapturedStackFrame[] = [];
  if (rawFrames.length > 0) {
    for (let index = 0; index < rawFrames.length; index++) {
      const frame = rawFrames[index];
      if (frame === undefined) continue;
      const origin = lookupScriptOrigin(agent, frame.scriptOrModule);
      if (origin === undefined) {
        collected.push({
          functionName: frame.name,
          fileName: "",
          lineNumber: 1,
          columnNumber: 1,
          isToplevel: frame.name === "",
        });
        continue;
      }
      let hasOuterSameScript = false;
      for (let outer = index + 1; outer < rawFrames.length; outer++) {
        const candidate = rawFrames[outer];
        if (
          candidate !== undefined &&
          candidate.scriptOrModule === frame.scriptOrModule
        ) {
          hasOuterSameScript = true;
          break;
        }
      }
      const scope = selectScriptScope(origin, frame.name, hasOuterSameScript);
      let pos: ScriptPosition = {
        line: 1 + origin.wrapperLineOffset,
        column: 1,
      };
      if (scope !== undefined) {
        if (index === 0) {
          pos =
            lookupPosition(scope.errorSitesByName, name) ??
            scope.errorSite ??
            lookupPosition(scope.throwSitesByName, name) ??
            scope.throwSite ??
            scope.start;
        } else {
          const callee = rawFrames[index - 1];
          const calleeName = callee === undefined ? "" : callee.name;
          pos =
            lookupPosition(scope.callSites, calleeName) ??
            scope.firstCallSite ??
            scope.errorSite ??
            scope.start;
        }
      }
      const userLine = Math.max(1, pos.line - origin.wrapperLineOffset);
      const displayLine = userLine + origin.lineOffset;
      const displayCol =
        pos.column + (userLine === 1 ? origin.columnOffset : 0);
      collected.push({
        functionName: frame.name,
        fileName: origin.filename,
        lineNumber: displayLine,
        columnNumber: displayCol,
        isToplevel: frame.name === "" && !hasOuterSameScript,
      });
    }
  } else {
    const active = agent.activeContext;
    if (active !== undefined) {
      const origin = lookupScriptOrigin(agent, active.scriptOrModule);
      if (origin !== undefined) {
        const scope = selectScriptScope(origin, "", false);
        const pos: ScriptPosition =
          scope === undefined
            ? { line: 1 + origin.wrapperLineOffset, column: 1 }
            : (lookupPosition(scope.errorSitesByName, name) ??
              scope.errorSite ??
              lookupPosition(scope.throwSitesByName, name) ??
              scope.throwSite ??
              scope.start);
        const userLine = Math.max(1, pos.line - origin.wrapperLineOffset);
        const displayLine = userLine + origin.lineOffset;
        const displayCol =
          pos.column + (userLine === 1 ? origin.columnOffset : 0);
        collected.push({
          functionName: "",
          fileName: origin.filename,
          lineNumber: displayLine,
          columnNumber: displayCol,
          isToplevel: true,
        });
      }
    }
  }
  let start = 0;
  if (skipFunctionName !== undefined && skipFunctionName !== "") {
    for (let i = 0; i < collected.length; i++) {
      const item = collected[i];
      if (item !== undefined && item.functionName === skipFunctionName) {
        start = i + 1;
        break;
      }
    }
  }
  const end = Math.min(collected.length, start + limit);
  const sliced: CapturedStackFrame[] = [];
  for (let i = start; i < end; i++) {
    const item = collected[i];
    if (item !== undefined) sliced.push(item);
  }
  return sliced;
}

function createCallSiteObject(
  frame: CapturedStackFrame,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): OrdinaryObject<ScriptPropertyKey, unknown> {
  const site = createObject<ScriptPropertyKey, unknown>(realm.objectPrototype);
  const fnName: unknown = frame.functionName === "" ? null : frame.functionName;
  const fileName: unknown = frame.fileName === "" ? null : frame.fileName;
  const lineNumber = frame.lineNumber;
  const columnNumber = frame.columnNumber;
  const isToplevel = frame.isToplevel;
  const formatted = formatCapturedFrameLine(frame);
  function method(name: string, result: unknown): void {
    builtinProperty(
      site,
      name,
      builtinFunction(
        realm.functionPrototype,
        name,
        0,
        (): unknown => result,
        hooks,
      ),
      true,
      true,
      hooks,
    );
  }
  method("getThis", undefined);
  method("getTypeName", null);
  method("getFunction", undefined);
  method("getFunctionName", fnName);
  method("getMethodName", null);
  method("getFileName", fileName);
  method("getLineNumber", lineNumber);
  method("getColumnNumber", columnNumber);
  method("getEvalOrigin", undefined);
  method("getScriptNameOrSourceURL", fileName);
  method("isToplevel", isToplevel);
  method("isEval", false);
  method("isNative", false);
  method("isConstructor", false);
  method("isAsync", false);
  method("isPromiseAll", false);
  method("getPromiseIndex", null);
  method("toString", formatted);
  return site;
}

export function installErrorIntrinsics(
  global: OrdinaryObject<ScriptPropertyKey, unknown>,
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
): void {
  function install(
    kind: string,
    name: string,
    parent: OrdinaryObject<ScriptPropertyKey, unknown>,
  ): void {
    const prototype = realm.prototypes.get(kind);
    if (prototype === undefined) throw "ERROR_PROTOTYPE_INVARIANT";
    function initialize(
      args: readonly unknown[],
      selected: OrdinaryObject<ScriptPropertyKey, unknown>,
    ): unknown {
      const error = errorFromPrototype(selected, realm.agent, name);
      const aggregate = kind === "aggregate",
        suppressed = kind === "suppressed";
      const message = args[suppressed ? 2 : aggregate ? 1 : 0];
      if (message !== undefined) {
        const text = messageString(message, realm, hooks);
        builtinProperty(error, "message", text, true, true, hooks);
        updateErrorStackMessage(error, name, text);
      }
      // SuppressedError has no options argument and never installs a cause.
      const options = suppressed
        ? undefined
        : viewObjectValue(args[aggregate ? 2 : 1], realm.objectPrototype);
      if (
        options !== undefined &&
        hasProperty<ScriptPropertyKey, unknown>(options, "cause")
      ) {
        const cause = getProperty<ScriptPropertyKey, unknown>(
          options,
          "cause",
          options,
          hooks,
        );
        builtinProperty(error, "cause", cause, true, true, hooks);
      }
      if (suppressed) {
        initializeSuppressedError(error, args[0], args[1], hooks);
      }
      if (aggregate) {
        const iterator = getScriptIterator(args[0], realm, hooks);
        const errors = collectScriptIterator(iterator, realm, hooks);
        builtinProperty(error, "errors", errors, true, true, hooks);
      }
      return error;
    }
    const constructor = createConstructorObject<ScriptPropertyKey, unknown>(
      parent,
      (receiver, args): unknown => initialize(args, prototype),
      (args, targetValue): unknown => {
        const target = viewObjectValue(targetValue, realm.objectPrototype);
        if (target === undefined) throw "ERROR_NEWTARGET_INVARIANT";
        const selectedValue = getProperty<ScriptPropertyKey, unknown>(
          target,
          "prototype",
          targetValue,
          hooks,
        );
        const selected = viewObjectValue(selectedValue, realm.objectPrototype);
        if (selected !== undefined) return initialize(args, selected);
        const fallback = getFunctionRealm(target, realm).prototypes.get(kind);
        if (fallback === undefined) throw "ERROR_PROTOTYPE_INVARIANT";
        return initialize(args, fallback);
      },
    );
    ensureRareSlots<ScriptPropertyKey, unknown>(
      constructor,
    ).internalInitialName = name;
    realm.constructors.set(kind, constructor);
    builtinProperty(
      constructor,
      "length",
      kind === "suppressed" ? 3 : kind === "aggregate" ? 2 : 1,
      false,
      true,
      hooks,
    );
    builtinProperty(constructor, "name", name, false, true, hooks);
    builtinProperty(constructor, "prototype", prototype, false, false, hooks);
    builtinProperty(prototype, "constructor", constructor, true, true, hooks);
    builtinProperty(global, name, constructor, true, true, hooks);
  }
  install("error", "Error", realm.functionPrototype);
  const base = realm.constructors.get("error");
  if (base === undefined) throw "ERROR_CONSTRUCTOR_INVARIANT";
  builtinProperty(
    base,
    "isError",
    builtinFunction(
      realm.functionPrototype,
      "isError",
      1,
      (receiver, args): unknown => {
        const object = viewObjectValue(args[0], realm.objectPrototype);
        return object !== undefined && exoticSlots(object).internalErrorData;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  createDataProperty<ScriptPropertyKey, unknown>(
    base,
    "stackTraceLimit",
    10,
    hooks,
  );
  builtinProperty(
    base,
    "captureStackTrace",
    builtinFunction(
      realm.functionPrototype,
      "captureStackTrace",
      2,
      (receiver, args): unknown => {
        const targetValue = args[0];
        const target = viewObjectValue(targetValue, realm.objectPrototype);
        if (target === undefined) throw createRuntimeError(realm, "type");
        const limitValue = getProperty<ScriptPropertyKey, unknown>(
          base,
          "stackTraceLimit",
          base,
          hooks,
        );
        let limit = 0;
        if (typeof limitValue === "number" && !Number.isNaN(limitValue)) {
          if (limitValue > 0) {
            limit = Number.isFinite(limitValue) ? Math.floor(limitValue) : 1000;
          }
        }
        let skipName: string | undefined = undefined;
        const opt = viewObjectValue(args[1], realm.objectPrototype);
        const optRare = opt === undefined ? undefined : opt.internalRareSlots;
        if (
          opt !== undefined &&
          optRare !== undefined &&
          optRare.internalCall !== undefined
        ) {
          const initial = initialName(opt);
          if (initial !== undefined && initial !== "") {
            skipName = initial;
          } else {
            const nameDesc = getOwnProperty<ScriptPropertyKey, unknown>(
              opt,
              "name",
            );
            if (nameDesc !== undefined && !nameDesc.accessor) {
              const nameValue = nameDesc.value;
              if (typeof nameValue === "string" && nameValue !== "")
                skipName = nameValue;
            }
          }
        }
        const frames = collectCapturedFrames(
          realm.agent,
          realm.objectPrototype,
          "Error",
          limit,
          skipName,
        );
        let formatted: unknown = undefined;
        let isFormatted = false;
        const stackGetter = builtinFunction(
          realm.functionPrototype,
          "get stack",
          0,
          (): unknown => {
            if (isFormatted) return formatted;
            isFormatted = true;
            const prep = getProperty<ScriptPropertyKey, unknown>(
              base,
              "prepareStackTrace",
              base,
              hooks,
            );
            const prepFn = viewObjectValue(prep, realm.objectPrototype);
            const prepRare =
              prepFn === undefined ? undefined : prepFn.internalRareSlots;
            if (
              prepFn !== undefined &&
              prepRare !== undefined &&
              prepRare.internalCall !== undefined
            ) {
              const sites: unknown[] = [];
              for (let i = 0; i < frames.length; i++) {
                const f = frames[i];
                if (f !== undefined)
                  sites.push(createCallSiteObject(f, realm, hooks));
              }
              const array = createArrayObject<ScriptPropertyKey, unknown>(
                sites.length,
                realm.arrayPrototype,
                realm.arrayHooks,
                hooks,
              );
              for (let i = 0; i < sites.length; i++) {
                createDataProperty<ScriptPropertyKey, unknown>(
                  array,
                  String(i),
                  sites[i],
                  hooks,
                );
              }
              formatted = hooks.call(prep, base, [targetValue, array]);
              return formatted;
            }
            const nameValue = getProperty<ScriptPropertyKey, unknown>(
              target,
              "name",
              targetValue,
              hooks,
            );
            const nameText =
              nameValue === undefined
                ? "Error"
                : messageString(nameValue, realm, hooks);
            const messageValue = getProperty<ScriptPropertyKey, unknown>(
              target,
              "message",
              targetValue,
              hooks,
            );
            const messageText =
              messageValue === undefined
                ? ""
                : messageString(messageValue, realm, hooks);
            let trace =
              nameText === ""
                ? messageText
                : messageText === ""
                  ? nameText
                  : nameText + ": " + messageText;
            for (let i = 0; i < frames.length; i++) {
              const f = frames[i];
              if (f !== undefined)
                trace += "\n    at " + formatCapturedFrameLine(f);
            }
            formatted = trace;
            return formatted;
          },
          hooks,
        );
        const stackSetter = builtinFunction(
          realm.functionPrototype,
          "set stack",
          1,
          (self, setArgs): unknown => {
            const selfObject = viewObjectValue(self, realm.objectPrototype);
            if (selfObject === undefined)
              throw createRuntimeError(realm, "type");
            const ok = defineOwnProperty<ScriptPropertyKey, unknown>(
              selfObject,
              "stack",
              {
                fields:
                  valueField |
                  writableField |
                  enumerableField |
                  configurableField,
                value: setArgs[0],
                writable: true,
                enumerable: true,
                configurable: true,
                get: undefined,
                set: undefined,
              },
              hooks,
            );
            if (!ok) throw createRuntimeError(realm, "type");
            return undefined;
          },
          hooks,
        );
        const installed = defineOwnProperty<ScriptPropertyKey, unknown>(
          target,
          "stack",
          {
            fields: getField | setField | enumerableField | configurableField,
            value: undefined,
            writable: false,
            enumerable: false,
            configurable: true,
            get: stackGetter,
            set: stackSetter,
          },
          hooks,
        );
        if (!installed) throw createRuntimeError(realm, "type");
        return undefined;
      },
      hooks,
    ),
    true,
    true,
    hooks,
  );
  install("type", "TypeError", base);
  install("reference", "ReferenceError", base);
  install("syntax", "SyntaxError", base);
  install("range", "RangeError", base);
  install("eval", "EvalError", base);
  install("uri", "URIError", base);
  install("aggregate", "AggregateError", base);
  install("suppressed", "SuppressedError", base);
  const toString = createCallableObject<ScriptPropertyKey, unknown>(
    realm.functionPrototype,
    (receiver, args): unknown => {
      const object = viewObjectValue(receiver, realm.objectPrototype);
      if (object === undefined) throw createRuntimeError(realm, "type");
      const nameValue = getProperty<ScriptPropertyKey, unknown>(
        object,
        "name",
        receiver,
        hooks,
      );
      const name =
        nameValue === undefined
          ? "Error"
          : messageString(nameValue, realm, hooks);
      const messageValue = getProperty<ScriptPropertyKey, unknown>(
        object,
        "message",
        receiver,
        hooks,
      );
      const message =
        messageValue === undefined
          ? ""
          : messageString(messageValue, realm, hooks);
      if (name === "") return message;
      if (message === "") return name;
      return name + ": " + message;
    },
  );
  builtinFunctionMetadata(toString, "toString", 0, hooks);
  const prototype = realm.prototypes.get("error");
  if (prototype === undefined) throw "ERROR_PROTOTYPE_INVARIANT";
  builtinProperty(prototype, "toString", toString, true, true, hooks);
  // https://tc39.es/proposal-error-stack-accessor/
  // Read the ErrorData brand directly: neither inheritance nor Proxy targets
  // grant the slot, and public property writes do not replace the snapshot.
  builtinAccessor(
    prototype,
    "stack",
    builtinFunction(
      realm.functionPrototype,
      "get stack",
      0,
      (receiver, args): unknown => {
        const object = viewObjectValue(receiver, realm.objectPrototype);
        if (object === undefined) throw createRuntimeError(realm, "type");
        return exoticSlots(object).internalErrorData
          ? exoticSlots(object).internalErrorStack
          : undefined;
      },
      hooks,
    ),
    builtinFunction(
      realm.functionPrototype,
      "set stack",
      1,
      (receiver, args): unknown => {
        const object = viewObjectValue(receiver, realm.objectPrototype);
        const value = args[0];
        if (object === undefined || typeof value !== "string")
          throw createRuntimeError(realm, "type");
        if (object === prototype) throw createRuntimeError(realm, "type");
        const accepted =
          getOwnProperty<ScriptPropertyKey, unknown>(object, "stack") ===
          undefined
            ? createDataProperty<ScriptPropertyKey, unknown>(
                object,
                "stack",
                value,
                hooks,
              )
            : setProperty<ScriptPropertyKey, unknown>(
                object,
                "stack",
                value,
                { object, value: receiver },
                hooks,
              );
        if (!accepted) throw createRuntimeError(realm, "type");
        return undefined;
      },
      hooks,
    ),
    hooks,
  );
}

const nodeDiagnosticsVersion = "Node.js v26.13.1";

function quoteInspectString(input: string): string {
  let text = "'";
  for (let i = 0; i < input.length; i++) {
    const ch = input.charAt(i);
    const code = input.charCodeAt(i);
    if (ch === "'" || ch === "\\") text += "\\" + ch;
    else if (ch === "\n") text += "\\n";
    else if (ch === "\r") text += "\\r";
    else if (ch === "\t") text += "\\t";
    else if (code < 32 || code === 127)
      text += "\\x" + (code < 16 ? "0" : "") + code.toString(16);
    else text += ch;
  }
  return text + "'";
}

function isSimpleIdentifierKey(key: string): boolean {
  if (key.length === 0) return false;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    const alpha =
      (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
    const digit = c >= 48 && c <= 57;
    if (i === 0 ? !alpha : !alpha && !digit) return false;
  }
  return true;
}

function formatPropertyKey(key: ScriptPropertyKey): string {
  if (typeof key === "string")
    return isSimpleIdentifierKey(key) ? key : quoteInspectString(key);
  const sym = viewSymbolValue(key);
  if (sym !== undefined)
    return (
      "[Symbol(" + (sym.description === undefined ? "" : sym.description) + ")]"
    );
  return "[Symbol()]";
}

function inspectRuntimeValue(
  value: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
  depth: number,
  seen: OrdinaryObject<ScriptPropertyKey, unknown>[],
): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number")
    return value === 0 && 1 / value < 0 ? "-0" : String(value);
  if (typeof value === "string") return quoteInspectString(value);
  const sym = viewSymbolValue(value);
  if (sym !== undefined)
    return (
      "Symbol(" + (sym.description === undefined ? "" : sym.description) + ")"
    );
  const big = viewBigIntValue(value);
  if (big !== undefined) return (bigIntToString(big, 10) ?? "0") + "n";
  const obj = viewObjectValue(value, realm.objectPrototype);
  if (obj === undefined) return "<unprintable value>";
  if (obj.internalRareSlots?.internalCall !== undefined) {
    let fnName = "";
    try {
      const n = getProperty<ScriptPropertyKey, unknown>(
        obj,
        "name",
        obj,
        hooks,
      );
      if (typeof n === "string") fnName = n;
    } catch (_ignored) {}
    return fnName.length > 0
      ? "[Function: " + fnName + "]"
      : "[Function (anonymous)]";
  }
  if (seen.includes(obj)) return "[Circular]";
  if (depth <= 0) return "[Object]";
  seen.push(obj);
  try {
    const keys = ownKeys<ScriptPropertyKey, unknown>(
      obj,
      scriptPropertyKeyOrder,
    );
    const parts: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === undefined) continue;
      const desc = getOwnProperty<ScriptPropertyKey, unknown>(obj, k);
      if (desc === undefined || !desc.enumerable) continue;
      let formatted: string;
      if (desc.get !== undefined) formatted = "[Getter]";
      else
        formatted = inspectRuntimeValue(
          desc.value,
          hooks,
          realm,
          depth - 1,
          seen,
        );
      parts.push(formatPropertyKey(k) + ": " + formatted);
    }
    return parts.length === 0 ? "{}" : "{ " + parts.join(", ") + " }";
  } finally {
    seen.pop();
  }
}

function formatOwnEnumerableBlock(
  obj: OrdinaryObject<ScriptPropertyKey, unknown>,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): string {
  const keys = ownKeys<ScriptPropertyKey, unknown>(obj, scriptPropertyKeyOrder);
  const lines: string[] = [];
  const seen: OrdinaryObject<ScriptPropertyKey, unknown>[] = [obj];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === undefined) continue;
    const desc = getOwnProperty<ScriptPropertyKey, unknown>(obj, k);
    if (desc === undefined || !desc.enumerable) continue;
    let formatted: string;
    if (desc.get !== undefined) {
      try {
        const val = getProperty<ScriptPropertyKey, unknown>(obj, k, obj, hooks);
        formatted = inspectRuntimeValue(val, hooks, realm, 2, seen);
      } catch (_ignored) {
        formatted = "[Getter]";
      }
    } else {
      formatted = inspectRuntimeValue(desc.value, hooks, realm, 2, seen);
    }
    lines.push("  " + formatPropertyKey(k) + ": " + formatted);
  }
  return lines.length === 0 ? "" : " {\n" + lines.join(",\n") + "\n}";
}

function describeRejectionReason(
  reason: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): string {
  try {
    const converted = stringValue(reason, hooks, realm);
    if (converted.error === "none") return converted.value;
  } catch (_ignored) {}
  return inspectRuntimeValue(reason, hooks, realm, 1, []);
}

/** Wrap a non-Error promise rejection reason in Node's ERR_UNHANDLED_REJECTION
 * Error; return Error instances unchanged. */
export function createUnhandledRejectionError(
  realm: ErrorRealm,
  hooks: ObjectHooks<unknown>,
  reason: unknown,
): unknown {
  const obj = viewObjectValue(reason, realm.objectPrototype);
  if (obj !== undefined && exoticSlots(obj).internalErrorData) return reason;
  const text =
    'This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason "' +
    describeRejectionReason(reason, hooks, realm) +
    '".';
  return createCodedRuntimeError(
    realm,
    hooks,
    "error",
    text,
    "ERR_UNHANDLED_REJECTION",
    undefined,
    false,
  );
}

/** Format an uncaught JS exception in Node's shape: error.stack (when string)
 * plus own enumerable properties block, or inspected value, followed by the
 * Node version trailer. Never throws even if user getters/toString throw. */
export function formatUncaughtError(
  error: unknown,
  hooks: ObjectHooks<unknown>,
  realm: ErrorRealm,
): string {
  let body = "";
  const obj = viewObjectValue(error, realm.objectPrototype);
  if (obj !== undefined) {
    let stackText = "";
    try {
      const stack = getProperty<ScriptPropertyKey, unknown>(
        obj,
        "stack",
        error,
        hooks,
      );
      if (typeof stack === "string" && stack.length > 0) stackText = stack;
    } catch (_ignored) {}
    if (stackText.length > 0) {
      const slots = obj.internalRareSlots?.internalExoticSlots;
      if (
        slots !== undefined &&
        slots.internalErrorData &&
        slots.internalErrorStack === stackText &&
        getOwnProperty<ScriptPropertyKey, unknown>(obj, "stack") === undefined
      ) {
        const newline = stackText.indexOf("\n");
        const firstLine = newline < 0 ? stackText : stackText.slice(0, newline);
        if (firstLine.indexOf(": ") < 0) {
          let message = "";
          try {
            const m = getProperty<ScriptPropertyKey, unknown>(
              obj,
              "message",
              error,
              hooks,
            );
            if (typeof m === "string") message = m;
          } catch (_ignored) {}
          if (message.length > 0) {
            const header =
              firstLine === "" ? message : firstLine + ": " + message;
            stackText =
              newline < 0 ? header : header + stackText.slice(newline);
          }
        }
      }
      let extra = "";
      try {
        extra = formatOwnEnumerableBlock(obj, hooks, realm);
      } catch (_ignored) {}
      body = stackText + extra;
    } else if (exoticSlots(obj).internalErrorData) {
      let name = "Error";
      let message = "";
      try {
        const n = getProperty<ScriptPropertyKey, unknown>(
          obj,
          "name",
          error,
          hooks,
        );
        if (typeof n === "string") name = n;
        const m = getProperty<ScriptPropertyKey, unknown>(
          obj,
          "message",
          error,
          hooks,
        );
        if (typeof m === "string") message = m;
      } catch (_ignored) {}
      const header =
        name === "" ? message : message === "" ? name : name + ": " + message;
      let extra = "";
      try {
        extra = formatOwnEnumerableBlock(obj, hooks, realm);
      } catch (_ignored) {}
      body = header + extra;
    } else {
      try {
        body = inspectRuntimeValue(error, hooks, realm, 2, []);
      } catch (_ignored) {
        body = "<unprintable value>";
      }
    }
  } else {
    try {
      body = inspectRuntimeValue(error, hooks, realm, 2, []);
    } catch (_ignored) {
      body = "<unprintable value>";
    }
  }
  return body + "\n\n" + nodeDiagnosticsVersion + "\n";
}

export function installProgramErrorIntrinsics(core: ProgramRealmCore): void {
  if (core.installed.has("installErrorIntrinsics")) return;
  installErrorIntrinsics(core.object, core.realm, core.hooks);
  core.installed.add("installErrorIntrinsics");
}
