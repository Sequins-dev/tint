import { forwardSingleUseTemporaries } from "./forward-temporaries.ts";
import {
  specializeNumericForLoop,
  specializeUint8ForLoop,
  type NumericLoopSpecContext,
} from "./numeric-loop-spec.ts";
import {
  analyzeScalarReturnConstructor,
  candidateEscapesParam,
  candidateEscapesReceiver,
  scalarCallCandidates,
  candidatesAlwaysReturnBoolean,
  collectInlineCandidates,
  countInlineAstNodes,
  emitInlineCandidates,
  emitInlineConstructCandidates,
  isForwardingInitializeConstructor,
  resolveUniqueNewConstructor,
  selectMethodCandidates,
  type InlineCandidate,
  type InlineCandidatePlan,
  type InlineEmitterContext,
  type ResolvedScalarCtor,
  type ScalarObjectBinding,
  type ScalarObjectSink,
} from "./inline-methods.ts";
import { inlineLocalClosures } from "./local-closures.ts";
import { collectTailCalls } from "./tail-position.ts";
import { argumentsForwardingSites } from "./arguments-forwarding.ts";
import { sourceModuleShape } from "./module-shape.ts";
import {
  directEvalStrict,
  directEvalInFunction,
  directEvalInMethod,
  directEvalInDerivedConstructor,
  directEvalInPrivateEnvironment,
  directEvalInClassFieldInitializer,
} from "./direct-eval-flags.ts";
export * from "./direct-eval-flags.ts";
import {
  scriptRuntimeImports,
  scriptRuntimeTypeArguments,
} from "./runtime-imports.ts";
export {
  scriptRuntimeImports,
  scriptRuntimeSurface,
  scriptRuntimeSupportsDynamicImport,
  scriptRuntimeSupportsTemplateSites,
  scriptRuntimeSupportsCompactResults,
  scriptRuntimeSupportsFusedResults,
  scriptRuntimeSupportsRetainedFunctions,
  scriptRuntimeSupportsLiteralTables,
  scriptRuntimeSupportsEngineAborts,
  type ScriptRuntimeSurfaceEntry,
} from "./runtime-imports.ts";
import { generatorContinuation } from "./generators.ts";
import {
  buildContractTypeEnvironment,
  buildSubstitution,
  derivePatternContracts,
  isBuiltinContractClass,
  isIntrinsicContractClass,
  isStructuralErrorClass,
  resolveClassObjectShape,
  resolveIntrinsicErrorShape,
  resolveObjectShape,
  resolvePrimitiveContractMask,
  substituteTypeNode,
  type ImportedTypeDeclaration,
  type ResolvedObjectShape,
} from "./type-contracts.ts";
import { primitiveContractBit } from "@tint/foundation/values/primitive-contract";
import {
  isOptionalChain,
  isDirectEvalCandidate,
  expectedArgumentCount,
  bindingIdentifiers,
  rewriteModule,
  parameterIdentifiers,
  parameterHasExpressions,
  typeParameterCount,
  isSimpleParameter,
  type BlockStatement,
  type CatchClause,
  type Parameter,
  type DynamicFunctionSyntax,
  type Binding,
  type VariableBinding,
  type SwitchClause,
  type ImportDeclaration,
  type Module,
  type Statement,
  type Expression,
  type Span,
  type TypeNode,
  type TypeParameters,
  type PropertySignature,
  type ObjectProperty,
  type ClassDefinition,
  type ClassElement,
} from "@tint/typescript/syntax";
import {
  bindScript,
  type BindingResult,
  bindJavaScriptModule,
  directEvalUnavailable,
  collectModuleDeclarations,
  type ModuleDefaultFunction,
  bindEvalScript,
  type EvalBindingContext,
  collectScriptDeclarations,
  statementFunctionDeclaration,
  type BindingAlias,
  type Reference,
} from "@tint/typescript/binding";

const maxInlineSitesPerFunction = 32;
const maxInlineNodesPreCheck = 3600;
const maxInlineConstructNodesPerSite = 1500;
const maxInlineCallNodesPerSite = 1400;
const maxMonomorphicInlineCallNodesPerSite = 1800;
const maxInlineConstructTotalNodes = 4200;
const maxInlineCallTotalNodes = 4400;
// Scalar-object-replaced sites (`new`/method calls whose returned object never
// escapes the caller) eliminate heap allocations and let scalar replacement
// fold entire vector/color chains, so they get a higher per-function budget
// without expanding general (non-scalar-replaced) call/construct inlining.
const maxScalarInlineSitesPerFunction = 48;
const maxScalarInlineNodesPreCheck = 10800;
const maxScalarInlineCallNodesPerSite = 2800;
const maxScalarInlineTotalNodes = 12000;

export interface ScriptLoweringError extends Span {
  readonly code: "EARLY_ERROR" | "UNSUPPORTED" | "LIMIT";
  readonly message: string;
}
export type ScriptLoweringResult =
  | { readonly ok: true; readonly value: Module }
  | { readonly ok: false; readonly error: ScriptLoweringError };
/** Code compiled at runtime shares a per-entry native code budget. Such entries
 * complete runtime results through out-of-line helpers (throwIfRuntimeError,
 * getIdentifierValue) with unchanged semantics; AOT output keeps inline checks. */
export interface ScriptLoweringOptions {
  readonly runtimeCompiled?: boolean;
  readonly nativeScriptCalls?: boolean;
  /** The Annex B [[IsHTMLDDA]] host capability (B.3.6). Defaults to true,
   * which is correct for every host. False declares that the host creates no
   * such objects: inline loose equality with null omits their brand check,
   * and the lowered code excludes them when it initializes, so a host that
   * marks one (markHTMLDDAObject) fails loudly instead of changing `==`. */
  readonly htmlDDAObjects?: boolean;
}
/** How a native entry's `f.apply(x, arguments)` calls forward its actuals
 * (argumentsForwardingSites): the calls (their `arguments` operand's
 * start), the actual count and operand `index`, the parameters mapped to
 * the object (sloppy simple parameters, else none) and how to create the
 * object for any other use. */
interface ArgumentsForwarding {
  readonly sites: ReadonlySet<number>;
  readonly count: () => Expression;
  readonly actual: (index: number) => Expression;
  readonly mapped: readonly string[];
  readonly materialize: () => void;
}
/** Actual operands a native script entry receives in registers (codegen's
 * scriptActualRegisterPairs): tail calls pass no stack actuals. */
const scriptRegisterActuals = 7;
/** Most actuals a positional runtime call carries (js-runtime
 * callWideRegisterObjectValue). */
const wideRegisterActuals = 6;
/** In-place value slots of an ordinary object (js-runtime propertySlots). */
export const propertySlots = 8;
/** Inline own read and store entries per site (js-runtime
 * propertyCacheEntries). */
export const propertyCacheEntries = 4;
/** Inline inherited/method read entries per site (js-runtime
 * propertyInheritedCacheEntries). */
export const propertyInheritedCacheEntries = 8;
/** The runtime functions generated property caches read and store values
 * with, and the slot accessors their portable bodies share. */
export const propertyCacheNames: readonly string[] = [
  "cachedOwnPropertyValue",
  "cachedInheritedPropertyValue",
  "absentPropertyValue",
  "cachedPropertyStore",
  "cachedGlobalChain",
  "absentGlobalChainValue",
  "propertySlotWord",
  "readPropertyValueSlot",
  "writePropertyValueSlot",
  // Packed number and general element access (js-runtime objects/element-access.ts, array-elements.ts).
  "packedNumberElement",
  "absentElementValue",
  "storePackedNumberElement",
  "packedGeneralElement",
  "packedAnyElement",
  "storePackedGeneralElement",
  "allocGeneralRefs",
  "copyGeneralRefs",
  "clearGeneralRef",
  "readGeneralSlot",
  "writeGeneralSlot",
  "readFloat64Element",
  "writeFloat64Element",
  "isOrdinaryObject",
  "objectReferenceOrUndefined",
  "matchObjectShape",
  "readInlineSlot",
  "writeInlineSlot",
  "probeMethodDispatch",
  "probeCallDispatch",
  "readCallCallee",
  "readCallEntry",
  "readCallInvoke",
  "readCallWideInvoke",
  "packedArrayLength",
  "allocOrdinaryObject0",
  "allocOrdinaryObject1",
  "allocOrdinaryObject2",
  "allocOrdinaryObject3",
  "allocOrdinaryObject4",
  "allocOrdinaryObject5",
  "allocOrdinaryObject6",
  "allocOrdinaryObject7",
];
export interface PropertyCacheBinding {
  readonly module: string;
  readonly name: string;
  readonly operation:
    | "field-word"
    | "property-load"
    | "inherited-property-load"
    | "absent-test"
    | "object-tag-view"
    | "slot-read"
    | "slot-write"
    | "record-variant-new"
    | "shape-match"
    | "method-dispatch"
    | "call-dispatch"
    | "property-store"
    | "element-load"
    | "element-store"
    | "general-element-load"
    | "any-element-load"
    | "general-element-store"
    | "general-slot-load"
    | "general-slot-store"
    | "reference-vector-new"
    | "reference-vector-copy"
    | "reference-vector-clear"
    | "array-element"
    | "array-store"
    | "test"
    | "element-length"
    | "activation-top"
    | "activation-previous"
    | "activation-kind"
    | "activation-callee"
    | "activation-count"
    | "activation-argument"
    | "script-call-entry"
    | "script-construct-entry"
    | "global-cell"
    | "global-chain";
  readonly field?: string;
  readonly count?: number;
  readonly siteField?: string;
  /** Property cache reads: the site's consecutive entries (default 1). */
  readonly entries?: number;
}
/** Native record bindings of the property cache functions in the runtime's
 * objects module: inline shape compares with value loads (IR property-load)
 * and stores (IR property-store), the miss test, and the constant word
 * index of the first in-place value; and of the element access functions:
 * packed number element loads (IR element-load) and overwrites (IR
 * element-store). */
export function propertyCacheBindings(
  module: string,
): readonly PropertyCacheBinding[] {
  return [
    {
      module,
      name: "propertySlotWord",
      operation: "field-word",
      field: "internalValue0",
    },
    {
      module,
      name: "cachedOwnPropertyValue",
      operation: "property-load",
      field: "internalValue0",
      count: propertySlots,
      siteField: "ownShape",
      entries: propertyCacheEntries,
    },
    {
      module,
      name: "cachedInheritedPropertyValue",
      operation: "inherited-property-load",
      field: "internalValue0",
      count: propertySlots,
      siteField: "inheritedShape",
      entries: propertyInheritedCacheEntries,
    },
    { module, name: "absentPropertyValue", operation: "absent-test" },
    { module, name: "cachedGlobalChain", operation: "global-chain" },
    { module, name: "absentGlobalChainValue", operation: "absent-test" },
    {
      module,
      name: "cachedPropertyStore",
      operation: "property-store",
      field: "internalValue0",
      count: propertySlots,
      siteField: "storeShape",
      entries: propertyCacheEntries,
    },
    // Packed number elements: `field` names the object's elements and
    // `siteField` their count, which the binary64 storage field follows.
    {
      module,
      name: "packedNumberElement",
      operation: "element-load",
      field: "internalArrayElements",
      siteField: "numberCount",
    },
    { module, name: "absentElementValue", operation: "absent-test" },
    {
      module,
      name: "storePackedNumberElement",
      operation: "element-store",
      field: "internalArrayElements",
      siteField: "numberCount",
    },
    {
      module,
      name: "packedGeneralElement",
      operation: "general-element-load",
      field: "internalArrayElements",
      siteField: "generalCount",
    },
    {
      module,
      name: "packedAnyElement",
      operation: "any-element-load",
      field: "internalArrayElements",
      siteField: "generalCount",
    },
    {
      module,
      name: "storePackedGeneralElement",
      operation: "general-element-store",
      field: "internalArrayElements",
      siteField: "generalCount",
    },
    { module, name: "allocGeneralRefs", operation: "reference-vector-new" },
    { module, name: "copyGeneralRefs", operation: "reference-vector-copy" },
    { module, name: "clearGeneralRef", operation: "reference-vector-clear" },
    { module, name: "readGeneralSlot", operation: "general-slot-load" },
    { module, name: "writeGeneralSlot", operation: "general-slot-store" },
    { module, name: "readFloat64Element", operation: "array-element" },
    { module, name: "writeFloat64Element", operation: "array-store" },
    { module, name: "isOrdinaryObject", operation: "test" },
    {
      module,
      name: "objectReferenceOrUndefined",
      operation: "object-tag-view",
    },
    {
      module,
      name: "matchObjectShape",
      operation: "shape-match",
    },
    {
      module,
      name: "readInlineSlot",
      operation: "slot-read",
      field: "internalValue0",
      count: propertySlots,
    },
    {
      module,
      name: "writeInlineSlot",
      operation: "slot-write",
      field: "internalValue0",
      count: propertySlots,
    },
    {
      module,
      name: "probeMethodDispatch",
      operation: "method-dispatch",
    },
    {
      module,
      name: "probeCallDispatch",
      operation: "call-dispatch",
    },
    {
      module,
      name: "readCallCallee",
      operation: "slot-read",
      field: "callCallee0",
      count: 4,
    },
    {
      module,
      name: "readCallEntry",
      operation: "slot-read",
      field: "callEntry0",
      count: 4,
    },
    {
      module,
      name: "readCallInvoke",
      operation: "slot-read",
      field: "callInvoke0",
      count: 4,
    },
    {
      module,
      name: "readCallWideInvoke",
      operation: "slot-read",
      field: "callWideInvoke0",
      count: 4,
    },
    {
      module,
      name: "packedArrayLength",
      operation: "element-length",
      field: "internalArrayElements",
      siteField: "length",
    },
    {
      module,
      name: "allocOrdinaryObject0",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 0,
    },
    {
      module,
      name: "allocOrdinaryObject1",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 1,
    },
    {
      module,
      name: "allocOrdinaryObject2",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 2,
    },
    {
      module,
      name: "allocOrdinaryObject3",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 3,
    },
    {
      module,
      name: "allocOrdinaryObject4",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 4,
    },
    {
      module,
      name: "allocOrdinaryObject5",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 5,
    },
    {
      module,
      name: "allocOrdinaryObject6",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 6,
    },
    {
      module,
      name: "allocOrdinaryObject7",
      operation: "record-variant-new",
      field: "internalValue0",
      count: 7,
    },
  ];
}
/** The runtime objects module's activation chain reads (js-runtime
 * activations.ts), retained for their native bindings. */
export const activationNames: readonly string[] = [
  "activationTop",
  "activationPrevious",
  "activationKind",
  "activationCallee",
  "activationArgumentCount",
  "activationArgument",
  "resolveScriptCallEntry",
  "resolveScriptConstructEntry",
];
/** Native bindings of the activation chain reads (IR activation-read) and
 * native script entry dispatch (IR script-entry): native script entries link
 * activation records into their frames instead of heap bookkeeping. */
export function activationBindings(
  module: string,
): readonly PropertyCacheBinding[] {
  return [
    { module, name: "activationTop", operation: "activation-top" },
    { module, name: "activationPrevious", operation: "activation-previous" },
    { module, name: "activationKind", operation: "activation-kind" },
    { module, name: "activationCallee", operation: "activation-callee" },
    {
      module,
      name: "activationArgumentCount",
      operation: "activation-count",
    },
    { module, name: "activationArgument", operation: "activation-argument" },
    {
      module,
      name: "resolveScriptCallEntry",
      operation: "script-call-entry",
    },
    {
      module,
      name: "resolveScriptConstructEntry",
      operation: "script-construct-entry",
    },
  ];
}
/** The runtime global-environment module's cached global cell lookup, retained
 * for its native binding (IR global-cell). */
export const globalCellNames: readonly string[] = [
  "cachedGlobalIdentifierCell",
  "cachedDirectGlobalIdentifierCell",
];
/** Native binding of cachedGlobalIdentifierCell / cachedDirectGlobalIdentifierCell (IR global-cell). */
export function globalCellBindings(
  module: string,
): readonly PropertyCacheBinding[] {
  return [
    { module, name: "cachedGlobalIdentifierCell", operation: "global-cell" },
    {
      module,
      name: "cachedDirectGlobalIdentifierCell",
      operation: "global-cell",
    },
  ];
}
/** Immutable numeric imports proved by the hosted function planner. */
export interface NumericCallSite extends Span {
  readonly target: string;
}

interface NumericLeaf {
  readonly witness: Expression;
  readonly implementation: Expression;
  readonly arity: number;
  readonly mutable: boolean;
}

interface NumericRecord {
  readonly kind: "numeric-record";
  readonly fields: ReadonlySet<string>;
  readonly methods: ReadonlyMap<string, number>;
}
type NumericBinding =
  | "mutable"
  | "constant"
  | "string"
  | number
  | { readonly kind: "numeric-array"; readonly length: number }
  | {
      readonly kind: "numeric-factory";
      readonly arguments: number;
      readonly closureArguments: number;
    }
  | NumericRecord;

function numericRecord(
  object: Expression,
  bindings: ReadonlyMap<string, NumericBinding>,
): NumericRecord | undefined {
  if (object.kind !== "identifier") return undefined;
  const binding = bindings.get(object.name);
  return typeof binding === "object" && binding.kind === "numeric-record"
    ? binding
    : undefined;
}
function numericMember(
  node: Expression,
  bindings: ReadonlyMap<string, NumericBinding>,
): boolean {
  return (
    node.kind === "member" &&
    !node.optional &&
    !node.private &&
    numericRecord(node.object, bindings)?.fields.has(node.property) === true
  );
}
function numericArrayRead(
  node: Expression,
  bindings: ReadonlyMap<string, NumericBinding>,
): boolean {
  if (node.kind !== "index" || node.optional) return false;
  const object = node.object;
  if (object.kind !== "identifier") return false;
  const array = bindings.get(object.name);
  if (typeof array !== "object" || array.kind !== "numeric-array") return false;
  let index = node.index;
  while (index.kind === "group") index = index.expression;
  if (index.kind === "number")
    return (
      Number.isInteger(index.value) &&
      index.value >= 0 &&
      index.value < array.length
    );
  if (index.kind !== "binary" || index.operator !== "&") return false;
  const mask = index.right;
  return (
    mask.kind === "number" &&
    Number.isInteger(mask.value) &&
    mask.value >= 0 &&
    mask.value <= 2147483647 &&
    mask.value < array.length &&
    numericLeafExpression(index.left, bindings)
  );
}

/** Returns true when `expr` inside `(r) => r(expr)` does not reference `paramName`
 * and contains no suspension (`await`/`yield`) or nested function/class/eval. */
function isSimpleArrowResolveArg(expr: Expression, paramName: string): boolean {
  switch (expr.kind) {
    case "number":
    case "string":
    case "boolean":
    case "null":
    case "this":
      return true;
    case "identifier":
      return expr.name !== paramName && expr.name !== "eval";
    case "group":
      return isSimpleArrowResolveArg(expr.expression, paramName);
    case "unary":
      return isSimpleArrowResolveArg(expr.operand, paramName);
    case "binary":
      return (
        isSimpleArrowResolveArg(expr.left, paramName) &&
        isSimpleArrowResolveArg(expr.right, paramName)
      );
    case "conditional":
      return (
        isSimpleArrowResolveArg(expr.test, paramName) &&
        isSimpleArrowResolveArg(expr.consequent, paramName) &&
        isSimpleArrowResolveArg(expr.alternate, paramName)
      );
    case "member":
      return isSimpleArrowResolveArg(expr.object, paramName);
    case "index":
      return (
        isSimpleArrowResolveArg(expr.object, paramName) &&
        isSimpleArrowResolveArg(expr.index, paramName)
      );
    default:
      return false;
  }
}

interface DirectAsyncInline {
  readonly slotName: string;
  readonly parameters: readonly string[];
  readonly expr: Expression;
}

/** Returns true when `expr` is a simple return expression for a direct-async
 * function that only references its declared parameters and literals. */
function isPureDirectAsyncExpr(
  expr: Expression,
  params: ReadonlySet<string>,
): boolean {
  switch (expr.kind) {
    case "number":
    case "string":
    case "boolean":
    case "null":
      return true;
    case "identifier":
      return params.has(expr.name);
    case "group":
      return isPureDirectAsyncExpr(expr.expression, params);
    case "unary":
      return (
        (expr.operator === "+" ||
          expr.operator === "-" ||
          expr.operator === "!" ||
          expr.operator === "~") &&
        isPureDirectAsyncExpr(expr.operand, params)
      );
    case "binary":
      return (
        (expr.operator === "+" ||
          expr.operator === "-" ||
          expr.operator === "*" ||
          expr.operator === "/" ||
          expr.operator === "%" ||
          expr.operator === "|" ||
          expr.operator === "&" ||
          expr.operator === "^" ||
          expr.operator === "<<" ||
          expr.operator === ">>" ||
          expr.operator === ">>>" ||
          expr.operator === "<" ||
          expr.operator === "<=" ||
          expr.operator === ">" ||
          expr.operator === ">=" ||
          expr.operator === "===" ||
          expr.operator === "!==") &&
        isPureDirectAsyncExpr(expr.left, params) &&
        isPureDirectAsyncExpr(expr.right, params)
      );
    default:
      return false;
  }
}

/** These expressions cannot call user code once the parameters are numbers. */
function numericLeafExpression(
  node: Expression,
  bindings: ReadonlyMap<string, NumericBinding>,
): boolean {
  switch (node.kind) {
    case "number":
      return true;
    case "identifier": {
      const binding = bindings.get(node.name);
      return binding === "mutable" || binding === "constant";
    }
    case "group":
      return numericLeafExpression(node.expression, bindings);
    case "member":
      return numericMember(node, bindings);
    // A bare read of a numeric literal stays general: the typed checker reads
    // `number[]` elements as `number | undefined`, so only `read ?? number`
    // (below) is a number to it.
    case "unary":
      return (
        (node.operator === "+" || node.operator === "-") &&
        numericLeafExpression(node.operand, bindings)
      );
    case "binary":
      if (node.operator === "??")
        return (
          numericArrayRead(node.left, bindings) &&
          numericLeafExpression(node.right, bindings)
        );
      return (
        (node.operator === "+" ||
          node.operator === "-" ||
          node.operator === "*" ||
          node.operator === "/" ||
          node.operator === "%" ||
          node.operator === "&" ||
          node.operator === "|" ||
          node.operator === "^" ||
          node.operator === "<<" ||
          node.operator === ">>" ||
          node.operator === ">>>") &&
        numericLeafExpression(node.left, bindings) &&
        numericLeafExpression(node.right, bindings)
      );
    case "call": {
      const callee = node.callee;
      if (node.optional) return false;
      const arity =
        callee.kind === "identifier"
          ? bindings.get(callee.name)
          : callee.kind === "member" && !callee.optional && !callee.private
            ? numericRecord(callee.object, bindings)?.methods.get(
                callee.property,
              )
            : undefined;
      return (
        typeof arity === "number" &&
        node.arguments.length === arity &&
        node.arguments.every(
          (argument) =>
            argument !== undefined && numericLeafExpression(argument, bindings),
        )
      );
    }
    case "conditional": {
      const test = node.test;
      return (
        test.kind === "binary" &&
        (test.operator === "<" ||
          test.operator === "<=" ||
          test.operator === ">" ||
          test.operator === ">=" ||
          test.operator === "===" ||
          test.operator === "!==" ||
          test.operator === "==" ||
          test.operator === "!=") &&
        numericLeafExpression(test.left, bindings) &&
        numericLeafExpression(test.right, bindings) &&
        numericLeafExpression(node.consequent, bindings) &&
        numericLeafExpression(node.alternate, bindings)
      );
    }
    default:
      return false;
  }
}

/** Runtime-compiled entries read the global environment's fields (hooks,
 * object witness, lexical record, this value; fixed per realm) from
 * execute-level constants read once at entry, instead of a guarded record
 * read per operation. */
function hoistedEntryField(
  span: Span,
  field: string,
  owner: string = "$global",
): Statement {
  return {
    ...span,
    kind: "variable",
    mode: "const",
    exported: false,
    declarations: [
      {
        ...span,
        name: "$" + field,
        type: undefined,
        initializer: {
          ...span,
          kind: "member",
          object: { ...span, kind: "identifier", name: owner },
          property: field,
        },
      },
    ],
  };
}
const realmEntryFields: readonly string[] = [
  "agent",
  "arrayHooks",
  "arrayPrototype",
  "objectPrototype",
];
/** Global-environment and realm fields an entry body reads, each fixed for
 * the realm. Hoisting them keeps long entry bodies free of repeated field
 * reads whose layout proofs would have to reach back across the whole body. */
function hoistedFieldOwner(owner: string, property: string): boolean {
  if (owner === "$global")
    return (
      property === "hooks" ||
      property === "object" ||
      property === "lexical" ||
      property === "thisValue"
    );
  return (
    owner === "$errors" &&
    (property === "agent" ||
      property === "arrayHooks" ||
      property === "arrayPrototype" ||
      property === "objectPrototype")
  );
}
function localizeEntryFields(body: BlockStatement): BlockStatement {
  const rewritten = rewriteModule(
    { start: body.start, end: body.end, imports: [], statements: [body] },
    {
      expression: (mapped: Expression, _original: Expression): Expression => {
        if (mapped.kind !== "member") return mapped;
        const object = mapped.object;
        if (
          object.kind === "identifier" &&
          hoistedFieldOwner(object.name, mapped.property)
        )
          return {
            start: mapped.start,
            end: mapped.end,
            kind: "identifier",
            name: "$" + mapped.property,
          };
        return mapped;
      },
    },
  );
  const localized = rewritten.statements[0];
  if (localized === undefined || localized.kind !== "block")
    throw "SCRIPT_ENTRY_FIELD_INVARIANT";
  return localized;
}

/** Operations with a fused `<name>OrThrow` runtime helper for runtime-compiled
 * entries, and where the helper takes `$errors` when the operation's own
 * arguments lack the realm: 0 never, 1 after them, 2 before them. */
function fusedResultRealm(name: string): number | undefined {
  switch (name) {
    case "binaryObjectValueOperation":
    case "unaryObjectValueOperation":
    case "objectPropertyKey":
    case "stringValue":
    case "getObjectValueProperty":
    case "getObjectValuePropertyWithReceiver":
    case "setObjectValueProperty":
    case "setObjectValuePropertyWithReceiver":
    case "sloppyCallReceiver":
      return 0;
    case "deleteObjectValueProperty":
    case "callObjectValue":
    case "getBindingReference":
    case "putBindingReference":
      return 1;
    case "constructObjectValue":
      return 2;
    default:
      return undefined;
  }
}

interface ScriptResourceScope {
  readonly outer: Expression | undefined;
  readonly asynchronous: boolean;
  readonly resource: Expression;
  readonly failed: Expression;
  readonly thrown: Expression;
  readonly position: number;
}
interface CallableOptions {
  readonly resultType?: TypeNode | undefined;
  readonly typeParameters?: TypeParameters | undefined;
  readonly sourceStart?: number | undefined;
  readonly generator?: boolean | undefined;
  readonly async?: boolean | undefined;
  readonly derived?: boolean;
  readonly method?: boolean;
  readonly classFieldInitializer?: boolean;
  readonly raw?: boolean;
  /** Hidden dynamic-body carrier receives [callee, newTarget, ...arguments]. */
  readonly packed?: boolean;
  readonly baseConstructor?: boolean;
  readonly onNativeClassEntry?: ((entry: Expression) => void) | undefined;
  readonly inferredName?: Expression | undefined;
  readonly codeStrict?: boolean;
  readonly functionName?: Expression | undefined;
  readonly homeObject?: Expression | undefined;
  readonly selfDeclarationName?: string | undefined;
}

interface PrivateMethodDefinition extends Span {
  readonly name: Expression;
  readonly static: boolean;
  readonly kind: "method" | "accessor";
  readonly value: Expression;
  get: Expression;
  set: Expression;
}

interface ActiveShapeGroup {
  readonly keys: readonly string[];
  readonly writtenMask: number;
  readonly targetExpr: Expression;
  readonly siteExpr: Expression;
  readonly objVar: string;
  readonly slotsVar: string;
  readonly shapeVar: string;
  readonly isLocal: boolean;
  readonly exactOrder: boolean;
  readonly narrowed?: boolean;
}

interface WholeBodyExactThisPlan {
  readonly writtenMask: number;
  readonly numericKeyIndices: readonly number[];
}

function collectLoopAssignedBindings(
  stmt: Statement,
  localBindingReferences: ReadonlyMap<number, number>,
  localBindingDeclarations: ReadonlyMap<number, number>,
): Set<number> {
  const assigned = new Set<number>();
  function recTarget(e: Expression | undefined): void {
    if (e === undefined) return;
    const raw = unwrapShapeGroupExpr(e);
    if (raw.kind === "identifier") {
      const b = localBindingReferences.get(raw.start);
      if (b !== undefined) assigned.add(b);
    }
  }
  function walkExpr(e: Expression | undefined): void {
    if (e === undefined) return;
    switch (e.kind) {
      case "group":
        walkExpr(e.expression);
        return;
      case "assignment":
      case "compound":
        recTarget(e.target);
        walkExpr(e.target);
        walkExpr(e.value);
        return;
      case "update":
        recTarget(e.target);
        walkExpr(e.target);
        return;
      case "binary":
        walkExpr(e.left);
        walkExpr(e.right);
        return;
      case "unary":
        walkExpr(e.operand);
        return;
      case "conditional":
        walkExpr(e.test);
        walkExpr(e.consequent);
        walkExpr(e.alternate);
        return;
      case "member":
        walkExpr(e.object);
        return;
      case "index":
        walkExpr(e.object);
        walkExpr(e.index);
        return;
      case "call":
      case "new":
        walkExpr(e.callee);
        for (const a of e.arguments) walkExpr(a);
        return;
      case "array":
        for (const el of e.elements) walkExpr(el);
        return;
      case "object":
        for (const p of e.properties) if (p !== undefined) walkExpr(p.value);
        return;
      default:
        return;
    }
  }
  function walkStmt(s: Statement | undefined): void {
    if (s === undefined) return;
    switch (s.kind) {
      case "block":
        for (const c of s.statements) walkStmt(c);
        return;
      case "expression":
        walkExpr(s.expression);
        return;
      case "variable":
        for (const d of s.declarations) {
          if (d === undefined) continue;
          const b = localBindingDeclarations.get(d.start);
          if (b !== undefined && d.initializer !== undefined) assigned.add(b);
          walkExpr(d.initializer);
        }
        return;
      case "if":
        walkExpr(s.test);
        walkStmt(s.consequent);
        walkStmt(s.alternate);
        return;
      case "while":
      case "do-while":
        walkExpr(s.test);
        walkStmt(s.body);
        return;
      case "for":
        walkStmt(s.initializer);
        walkExpr(s.test);
        walkExpr(s.update);
        walkStmt(s.body);
        return;
      case "return":
      case "throw":
        walkExpr(s.expression);
        return;
      case "switch":
        walkExpr(s.expression);
        for (const cl of s.clauses) {
          if (cl === undefined) continue;
          walkExpr(cl.test);
          for (const c of cl.statements) walkStmt(c);
        }
        return;
      case "try":
        walkStmt(s.body);
        if (s.handler !== undefined) walkStmt(s.handler.body);
        if (s.finalizer !== undefined) walkStmt(s.finalizer);
        return;
      case "label":
        walkStmt(s.body);
        return;
      default:
        return;
    }
  }
  walkStmt(stmt);
  return assigned;
}

interface WholeBodyExactObjectSpec {
  /** -1 for `this`, or local binding id for a non-reassigned simple parameter. */
  readonly bindingId: number;
  readonly keys: readonly string[];
  readonly writtenMask: number;
  readonly numericKeyIndices: readonly number[];
}
interface WholeBodyExactPlan {
  readonly objects: readonly WholeBodyExactObjectSpec[];
  readonly numericParamBindings: readonly number[];
}
interface WholeBodyCandObj {
  readonly bindingId: number;
  readonly keys: readonly string[];
  readCount: number;
  writeCount: number;
  writtenMask: number;
  readonly distinctKeys: Set<string>;
  readonly numericIndices: Set<number>;
}

/** Check whether a compact function/method body can run under entry
 * `matchObjectShape` guards (for `this` and/or up to 2 non-reassigned simple
 * parameters matching unique flat constructor prefixes) with unconditional
 * `readInlineSlot`/`writeInlineSlot` and ZERO per-access branches. Every
 * non-tail call, unguarded property/index access, and unguarded `valueOf()`-
 * capable op must either be absent or occur strictly after the final guarded
 * access. */
function analyzeWholeBodyExactObjects(
  bodyStmts: readonly Statement[],
  thisExactKeys: readonly string[] | undefined,
  simpleParamBindings: ReadonlySet<number>,
  localBindingRefs: ReadonlyMap<number, number>,
  uniqueCtorKeysByKeySet: ReadonlyMap<string, readonly string[]>,
  uniqueCtorKeysByKeySubset: ReadonlyMap<string, readonly string[]>,
): WholeBodyExactPlan | undefined {
  // Pass 1: discover which simple parameters are reassigned and which own
  // properties each non-reassigned parameter accesses.
  const reassigned = new Set<number>();
  const paramKeys = new Map<number, Set<string>>();
  const paramCounts = new Map<number, number>();
  function scanTarget(e: Expression | undefined): void {
    if (e === undefined) return;
    const r = unwrapShapeGroupExpr(e);
    if (r.kind === "identifier") {
      const b = localBindingRefs.get(r.start);
      if (b !== undefined) reassigned.add(b);
    }
  }
  function noteParamKey(e: Expression, prop: string): void {
    const r = unwrapShapeGroupExpr(e);
    if (r.kind !== "identifier") return;
    const b = localBindingRefs.get(r.start);
    if (b === undefined || !simpleParamBindings.has(b)) return;
    let ks = paramKeys.get(b);
    if (ks === undefined) {
      ks = new Set<string>();
      paramKeys.set(b, ks);
    }
    ks.add(prop);
    paramCounts.set(b, (paramCounts.get(b) ?? 0) + 1);
  }
  function scanExpr(e: Expression | undefined): void {
    if (e === undefined) return;
    switch (e.kind) {
      case "group":
        scanExpr(e.expression);
        return;
      case "member":
        if (!e.optional && !e.private) noteParamKey(e.object, e.property);
        scanExpr(e.object);
        return;
      case "index":
        scanExpr(e.object);
        scanExpr(e.index);
        return;
      case "assignment":
      case "compound":
        scanTarget(e.target);
        scanExpr(e.target);
        scanExpr(e.value);
        return;
      case "update":
        scanTarget(e.target);
        scanExpr(e.target);
        return;
      case "unary":
        scanExpr(e.operand);
        return;
      case "binary":
        scanExpr(e.left);
        scanExpr(e.right);
        return;
      case "conditional":
        scanExpr(e.test);
        scanExpr(e.consequent);
        scanExpr(e.alternate);
        return;
      case "call":
      case "new":
        scanExpr(e.callee);
        for (const a of e.arguments) scanExpr(a);
        return;
      case "array":
        for (const el of e.elements) scanExpr(el);
        return;
      case "object":
        for (const p of e.properties) if (p !== undefined) scanExpr(p.value);
        return;
      default:
        return;
    }
  }
  function scanStmt(s: Statement | undefined): void {
    if (s === undefined) return;
    switch (s.kind) {
      case "block":
        for (const c of s.statements) scanStmt(c);
        return;
      case "expression":
        scanExpr(s.expression);
        return;
      case "variable":
        for (const d of s.declarations) {
          if (d !== undefined) scanExpr(d.initializer);
        }
        return;
      case "return":
      case "throw":
        scanExpr(s.expression);
        return;
      case "if":
        scanExpr(s.test);
        scanStmt(s.consequent);
        scanStmt(s.alternate);
        return;
      case "while":
      case "do-while":
        scanExpr(s.test);
        scanStmt(s.body);
        return;
      case "for":
        scanStmt(s.initializer);
        scanExpr(s.test);
        scanExpr(s.update);
        scanStmt(s.body);
        return;
      default:
        return;
    }
  }
  for (const s of bodyStmts) scanStmt(s);

  // Build candidate guarded objects: `this` (id = -1) plus up to 2 matching params.
  const byBinding = new Map<number, WholeBodyCandObj>();
  if (thisExactKeys !== undefined) {
    byBinding.set(-1, {
      bindingId: -1,
      keys: thisExactKeys,
      readCount: 0,
      writeCount: 0,
      writtenMask: 0,
      distinctKeys: new Set<string>(),
      numericIndices: new Set<number>(),
    });
  }
  let addedParams = 0;
  for (const [b, ks] of paramKeys) {
    if (addedParams >= 2) break;
    if (reassigned.has(b)) continue;
    if (ks.size < 2 || ks.size > 8 || (paramCounts.get(b) ?? 0) < 2) continue;
    const pkList: string[] = [];
    for (const k of ks) pkList.push(k);
    for (let si = 1; si < pkList.length; si++) {
      const cur = pkList[si];
      if (cur === undefined) continue;
      let sj = si - 1;
      while (sj >= 0) {
        const prev = pkList[sj];
        if (prev === undefined || prev <= cur) break;
        pkList[sj + 1] = prev;
        sj--;
      }
      pkList[sj + 1] = cur;
    }
    const sorted = pkList.join("\0");
    const matched =
      uniqueCtorKeysByKeySet.get(sorted) ??
      uniqueCtorKeysByKeySubset.get(sorted);
    if (matched === undefined) continue;
    byBinding.set(b, {
      bindingId: b,
      keys: matched,
      readCount: 0,
      writeCount: 0,
      writtenMask: 0,
      distinctKeys: new Set<string>(),
      numericIndices: new Set<number>(),
    });
    addedParams++;
  }
  if (byBinding.size === 0) return undefined;

  let nodes = 0;
  let aborted = false;
  let sawSideEffect = false;
  const numericParams = new Set<number>();

  function lookupObj(e: Expression): WholeBodyCandObj | undefined {
    const r = unwrapShapeGroupExpr(e);
    if (r.kind === "this") return byBinding.get(-1);
    if (r.kind === "identifier") {
      const b = localBindingRefs.get(r.start);
      if (b !== undefined) return byBinding.get(b);
    }
    return undefined;
  }
  function isNullLit(e: Expression): boolean {
    const r = unwrapShapeGroupExpr(e);
    return (
      r.kind === "null" || (r.kind === "identifier" && r.name === "undefined")
    );
  }
  function isNumLit(e: Expression): boolean {
    const r = unwrapShapeGroupExpr(e);
    if (r.kind === "number") return true;
    if (
      r.kind === "unary" &&
      (r.operator === "-" || r.operator === "+" || r.operator === "~")
    )
      return isNumLit(r.operand);
    return false;
  }
  function isGuaranteedNumericExpr(e: Expression): boolean {
    const r = unwrapShapeGroupExpr(e);
    if (isNumLit(r)) return true;
    if (r.kind === "identifier") {
      const b = localBindingRefs.get(r.start);
      if (
        b !== undefined &&
        simpleParamBindings.has(b) &&
        !reassigned.has(b) &&
        !byBinding.has(b)
      ) {
        numericParams.add(b);
        return true;
      }
      return false;
    }
    if (r.kind === "member" && !r.optional && !r.private) {
      const obj = lookupObj(r.object);
      if (obj !== undefined) {
        const ki = obj.keys.indexOf(r.property);
        if (ki >= 0) {
          obj.numericIndices.add(ki);
          return true;
        }
      }
      return false;
    }
    if (r.kind === "binary") {
      const op = r.operator;
      if (
        op === "+" ||
        op === "-" ||
        op === "*" ||
        op === "/" ||
        op === "%" ||
        op === "&" ||
        op === "|" ||
        op === "^" ||
        op === "<<" ||
        op === ">>" ||
        op === ">>>"
      ) {
        return (
          isGuaranteedNumericExpr(r.left) && isGuaranteedNumericExpr(r.right)
        );
      }
    }
    if (
      r.kind === "unary" &&
      (r.operator === "-" || r.operator === "+" || r.operator === "~")
    ) {
      return isGuaranteedNumericExpr(r.operand);
    }
    return false;
  }
  function noteAccess(
    obj: WholeBodyCandObj,
    prop: string,
    isWrite: boolean,
    isRead: boolean,
  ): void {
    const ki = obj.keys.indexOf(prop);
    if (ki < 0) {
      aborted = true;
      return;
    }
    if (sawSideEffect) {
      aborted = true;
      return;
    }
    obj.distinctKeys.add(prop);
    if (isRead) obj.readCount++;
    if (isWrite) {
      obj.writeCount++;
      obj.writtenMask |= 1 << ki;
    }
  }
  function walkExpr(e: Expression | undefined, allowTailCall: boolean): void {
    if (e === undefined || aborted) return;
    if (++nodes > 110) {
      aborted = true;
      return;
    }
    switch (e.kind) {
      case "group":
        walkExpr(e.expression, allowTailCall);
        return;
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "this":
        return;
      case "identifier":
        if (e.name === "arguments" || e.name === "eval") aborted = true;
        return;
      case "super":
      case "function-expression":
      case "arrow":
      case "class-expression":
      case "await":
      case "yield":
      case "import-call":
      case "import-meta":
        aborted = true;
        return;
      case "member": {
        if (e.optional || e.private) {
          aborted = true;
          return;
        }
        const obj = lookupObj(e.object);
        if (obj !== undefined) {
          noteAccess(obj, e.property, false, true);
          return;
        }
        walkExpr(e.object, false);
        sawSideEffect = true;
        return;
      }
      case "index":
        walkExpr(e.object, false);
        walkExpr(e.index, false);
        sawSideEffect = true;
        return;
      case "assignment": {
        const t = unwrapShapeGroupExpr(e.target);
        if (t.kind === "member" && !t.optional && !t.private) {
          const obj = lookupObj(t.object);
          if (obj !== undefined) {
            walkExpr(e.value, false);
            noteAccess(obj, t.property, true, false);
            return;
          }
          walkExpr(t.object, false);
          walkExpr(e.value, false);
          sawSideEffect = true;
          return;
        }
        if (t.kind === "identifier") {
          walkExpr(e.value, false);
          return;
        }
        walkExpr(e.target, false);
        walkExpr(e.value, false);
        sawSideEffect = true;
        return;
      }
      case "compound": {
        const t = unwrapShapeGroupExpr(e.target);
        if (t.kind === "member" && !t.optional && !t.private) {
          const obj = lookupObj(t.object);
          if (obj !== undefined) {
            const ki = obj.keys.indexOf(t.property);
            if (ki < 0 || !isGuaranteedNumericExpr(e.value)) {
              aborted = true;
              return;
            }
            obj.numericIndices.add(ki);
            walkExpr(e.value, false);
            noteAccess(obj, t.property, true, true);
            return;
          }
        }
        aborted = true;
        return;
      }
      case "update": {
        const t = unwrapShapeGroupExpr(e.target);
        if (t.kind === "member" && !t.optional && !t.private) {
          const obj = lookupObj(t.object);
          if (obj !== undefined) {
            const ki = obj.keys.indexOf(t.property);
            if (ki < 0) {
              aborted = true;
              return;
            }
            obj.numericIndices.add(ki);
            noteAccess(obj, t.property, true, true);
            return;
          }
        }
        walkExpr(e.target, false);
        sawSideEffect = true;
        return;
      }
      case "unary": {
        if (e.operator === "delete") {
          aborted = true;
          return;
        }
        walkExpr(e.operand, false);
        if (
          e.operator !== "!" &&
          e.operator !== "typeof" &&
          e.operator !== "void"
        ) {
          if (!isGuaranteedNumericExpr(e.operand)) sawSideEffect = true;
        }
        return;
      }
      case "binary": {
        walkExpr(e.left, false);
        walkExpr(e.right, false);
        const op = e.operator;
        if (
          op === "===" ||
          op === "!==" ||
          op === "&&" ||
          op === "||" ||
          op === "??"
        ) {
          return;
        }
        if (
          (op === "==" || op === "!=") &&
          (isNullLit(e.left) || isNullLit(e.right))
        ) {
          return;
        }
        if (
          isGuaranteedNumericExpr(e.left) &&
          isGuaranteedNumericExpr(e.right)
        ) {
          return;
        }
        sawSideEffect = true;
        return;
      }
      case "conditional":
        walkExpr(e.test, false);
        walkExpr(e.consequent, allowTailCall);
        walkExpr(e.alternate, allowTailCall);
        return;
      case "call": {
        if (!allowTailCall) {
          aborted = true;
          return;
        }
        const c = unwrapShapeGroupExpr(e.callee);
        if (c.kind === "member" && !c.optional && !c.private) {
          walkExpr(c.object, false);
        } else {
          walkExpr(e.callee, false);
        }
        for (const a of e.arguments) walkExpr(a, false);
        sawSideEffect = true;
        return;
      }
      case "new":
        walkExpr(e.callee, false);
        for (const a of e.arguments) walkExpr(a, false);
        sawSideEffect = true;
        return;
      default:
        aborted = true;
        return;
    }
  }
  function walkStmt(s: Statement | undefined): boolean {
    if (s === undefined || aborted) return false;
    if (++nodes > 110) {
      aborted = true;
      return false;
    }
    switch (s.kind) {
      case "empty":
        return false;
      case "block": {
        let returned = false;
        for (const c of s.statements) {
          if (returned) break;
          if (walkStmt(c)) returned = true;
        }
        return returned;
      }
      case "expression":
        walkExpr(s.expression, false);
        return false;
      case "variable":
        if (s.mode !== "var") {
          aborted = true;
          return false;
        }
        for (const d of s.declarations) {
          if (d !== undefined) walkExpr(d.initializer, false);
        }
        return false;
      case "return":
        walkExpr(s.expression, true);
        return true;
      case "if": {
        walkExpr(s.test, false);
        const before = sawSideEffect;
        const conseqRet = walkStmt(s.consequent);
        const afterConseq = sawSideEffect;
        sawSideEffect = before;
        const altRet = walkStmt(s.alternate);
        const afterAlt = sawSideEffect;
        if (conseqRet && altRet) {
          sawSideEffect = true;
          return true;
        }
        if (conseqRet) {
          sawSideEffect = afterAlt;
          return false;
        }
        if (altRet) {
          sawSideEffect = afterConseq;
          return false;
        }
        sawSideEffect = afterConseq || afterAlt;
        return false;
      }
      case "while": {
        const before = sawSideEffect;
        walkExpr(s.test, false);
        walkStmt(s.body);
        if (sawSideEffect && !before) {
          walkExpr(s.test, false);
          walkStmt(s.body);
        }
        return false;
      }
      case "for": {
        walkStmt(s.initializer);
        const before = sawSideEffect;
        walkExpr(s.test, false);
        walkStmt(s.body);
        walkExpr(s.update, false);
        if (sawSideEffect && !before) {
          walkExpr(s.test, false);
          walkStmt(s.body);
          walkExpr(s.update, false);
        }
        return false;
      }
      default:
        aborted = true;
        return false;
    }
  }
  for (const s of bodyStmts) {
    if (walkStmt(s)) break;
  }
  if (aborted) return undefined;
  const objects: WholeBodyExactObjectSpec[] = [];
  let totalNumericGuards = numericParams.size;
  for (const [, obj] of byBinding) {
    if (obj.readCount + obj.writeCount < 2) continue;
    if (obj.distinctKeys.size <= 1 && obj.writeCount === 0) continue;
    totalNumericGuards += obj.numericIndices.size;
    const niList: number[] = [];
    for (const ni of obj.numericIndices) niList.push(ni);
    objects.push({
      bindingId: obj.bindingId,
      keys: obj.keys,
      writtenMask: obj.writtenMask,
      numericKeyIndices: niList,
    });
  }
  if (objects.length === 0 || totalNumericGuards > 6) return undefined;
  const npList: number[] = [];
  for (const np of numericParams) npList.push(np);
  return {
    objects,
    numericParamBindings: npList,
  };
}
function unwrapShapeGroupExpr(expr: Expression): Expression {
  let cur: Expression = expr;
  while (cur.kind === "group") cur = cur.expression;
  return cur;
}
interface AssignmentReference extends Span {
  readonly invalid?: boolean;
  readonly local?: boolean;
  readonly fixedBinding?: number;
  readonly globalCell?: {
    readonly start: Expression;
    readonly cache: Expression;
    readonly cell: Expression;
    readonly name: string;
  };
  readonly base: Expression;
  readonly property: Expression | undefined;
  /** Read-modify-write references keep a computed key in a mutable temporary.
   * Like ECMA-262 GetValue/PutValue, the first ToPropertyKey result replaces
   * it, so the key is converted once; reconverting a property key is
   * unobservable. */
  readonly retainedKey?: boolean;
  /** Prefer probing packedGeneralElement before packedNumberElement when the
   * computed read directly feeds a member access (`arr[i].prop`, `arr[i].m()`),
   * so object-array reads skip a failing numeric probe while preserving
   * packedNumberElement first for numeric array loops and `obj.arr[i]` reads. */
  readonly preferGeneralElement?: boolean;
  readonly superReceiver?: Expression;
  readonly privateName?: Expression;
  readonly shapeGroup?: {
    readonly group: ActiveShapeGroup;
    readonly keyIndex: number;
    readonly writable: boolean;
  };
  readonly hoistedTypedArray?: {
    readonly f64: Expression;
    readonly u8: Expression;
    readonly i32: Expression;
  };
}

/** Lower a parsed strict Script to the shared typed native pipeline. Unsupported
 * execution is explicit; no source assertion or harness code is rewritten away. */
export function lowerStrictScript(
  script: Module,
  sourceText?: string,
): ScriptLoweringResult {
  if (script.strict === false)
    return {
      ok: false,
      error: {
        start: script.start,
        end: script.end,
        code: "UNSUPPORTED",
        message: "strict lowering requires strict Script input",
      },
    };
  return lowerScript(script, sourceText);
}
/** Lower supported Script forms while preserving their parsed code modes. */
export function lowerScript(
  script: Module,
  sourceText?: string,
  options: ScriptLoweringOptions = {},
): ScriptLoweringResult {
  return lowerScriptEntry(
    script,
    sourceText,
    "script",
    0,
    undefined,
    options.runtimeCompiled === true,
    undefined,
    false,
    false,
    undefined,
    options.nativeScriptCalls === true,
    options.htmlDDAObjects !== false,
  );
}
export interface SharedContractRulePool {
  readonly moduleId: string;
  readonly rules: Expression[];
  readonly ruleKinds: string[];
  readonly ruleKeys: Map<string, number>;
  readonly unionMembers: Map<number, number[]>;
  unknownId: number;
}
export function createSharedContractRulePool(
  moduleId: string,
): SharedContractRulePool {
  return {
    moduleId,
    rules: [],
    ruleKinds: [],
    ruleKeys: new Map<string, number>(),
    unionMembers: new Map<number, number[]>(),
    unknownId: -1,
  };
}
/** Lower source-module bodies through the shared execution lowering. */
export function lowerSourceTextModule(
  module: Module,
  sourceText?: string,
  numericCalls?: readonly NumericCallSite[],
  checkContracts: boolean = false,
  checkMethodCalls: boolean = false,
  sourceTypes?: Module,
  nativeScriptCalls: boolean = false,
  htmlDDAObjects: boolean = true,
  allowDirectEvalContracts: boolean = false,
  importedTypes?: readonly ImportedTypeDeclaration[],
  importedClasses?: readonly string[],
  contractPool?: SharedContractRulePool,
  moduleId?: string,
): ScriptLoweringResult {
  return lowerScriptEntry(
    module,
    sourceText,
    "module",
    0,
    undefined,
    false,
    numericCalls,
    checkContracts,
    checkMethodCalls,
    sourceTypes,
    nativeScriptCalls,
    htmlDDAObjects,
    allowDirectEvalContracts,
    importedTypes,
    importedClasses,
    contractPool,
    moduleId,
  );
}
/** Indirect eval uses fresh lexical storage and eval declaration admission. */
export function lowerEvalScript(
  script: Module,
  sourceText?: string,
): ScriptLoweringResult {
  return lowerScriptEntry(
    script,
    sourceText,
    "indirect-eval",
    0,
    undefined,
    true,
  );
}
/** Lower a CreateDynamicFunction body of any kind behind a hidden callable carrier. */
export function lowerDynamicFunctionImplementation(
  syntax: DynamicFunctionSyntax,
): ScriptLoweringResult {
  return lowerScriptEntry(
    syntax.module,
    syntax.parseText,
    "dynamic-function",
    0,
    undefined,
    true,
  );
}
/** Direct eval retains its caller's scopes, receiver and effective Script identity. */
export function lowerDirectEvalScript(
  script: Module,
  sourceText: string | undefined,
  flags: number,
  context: EvalBindingContext,
): ScriptLoweringResult {
  return lowerScriptEntry(
    script,
    sourceText,
    "direct-eval",
    flags,
    context,
    true,
  );
}
interface ScalarObjectCandidateInfo {
  readonly keys: readonly string[];
  readonly ctor: ResolvedScalarCtor | undefined;
  readonly isVar: boolean;
  readonly nestedCtors?:
    readonly (ResolvedScalarCtor | undefined)[] | undefined;
}
interface ScalarObjectSlot {
  readonly keys: readonly string[];
  readonly fieldVars: readonly string[];
  readonly liveVar: string;
  readonly materializedVar: string;
  readonly constructSite: Expression | undefined;
  readonly literalSite: Expression | undefined;
  readonly ctorSlotIndex: number;
  readonly nestedFieldSlots?:
    readonly (ScalarObjectSink | undefined)[] | undefined;
}
interface PendingObjCand {
  readonly declEnd: number;
  readonly info: ScalarObjectCandidateInfo;
}
interface AllowedObjRef {
  readonly kind: "read" | "write" | "method" | "arg" | "assign";
  readonly prop: string;
  readonly callExpr: Expression | undefined;
  readonly argIndex: number;
}
function scalarKeysMatch(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
function unwrapObjGroupExpr(expr: Expression): Expression {
  let cur: Expression = expr;
  while (cur.kind === "group") cur = cur.expression;
  return cur;
}
function isNonIndexStaticObjKey(key: string): boolean {
  if (key === "" || key === "__proto__") return false;
  const c0 = key.charCodeAt(0);
  if (c0 < 48 || c0 > 57) return true;
  if (key.length > 1 && c0 === 48) return true;
  if (key.length > 10) return true;
  for (let i = 1; i < key.length; i++) {
    const c = key.charCodeAt(i);
    if (c < 48 || c > 57) return true;
  }
  const parsed = Number(key);
  return !(parsed >= 0 && parsed < 4294967295 && String(parsed) === key);
}
function extractStaticLiteralObjKeys(
  expr: Expression,
): readonly string[] | undefined {
  const raw = unwrapObjGroupExpr(expr);
  if (
    raw.kind !== "object" ||
    raw.properties.length < 1 ||
    raw.properties.length > 6
  )
    return undefined;
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const prop of raw.properties) {
    if (
      prop === undefined ||
      prop.kind === "spread" ||
      prop.keyExpression !== undefined ||
      prop.computed === true ||
      prop.accessor !== undefined ||
      prop.prototypeSetter === true ||
      prop.method === true ||
      !isNonIndexStaticObjKey(prop.name) ||
      seen.has(prop.name)
    )
      return undefined;
    seen.add(prop.name);
    keys.push(prop.name);
  }
  return keys;
}
function resolveScalarCallCtorTop(
  plan: InlineCandidatePlan | undefined,
  expr: Expression,
): ResolvedScalarCtor | undefined {
  if (plan === undefined) return undefined;
  const raw = unwrapObjGroupExpr(expr);
  if (raw.kind !== "call" || raw.optional) return undefined;
  for (const arg of raw.arguments) {
    if (arg === undefined || arg.kind === "spread") return undefined;
  }
  const callee = unwrapObjGroupExpr(raw.callee);
  if (callee.kind !== "member" || callee.optional || callee.private)
    return undefined;
  const list = selectMethodCandidates(plan, callee, -1, raw.arguments.length);
  if (list === undefined || list.length !== 1) return undefined;
  const single = list[0];
  if (single === undefined || single.slotIndex < 0) return undefined;
  return analyzeScalarReturnConstructor(plan, single);
}
function analyzeScalarObjectCandidates(
  script: Module,
  varInitializerTargets: readonly BindingAlias[] | undefined,
  references: readonly Reference[],
  localBindingDeclarations: ReadonlyMap<number, number>,
  capturedBindings: ReadonlySet<number>,
  writtenSlots: ReadonlySet<number>,
  bindingContracts: ReadonlyMap<number, number>,
  bindingRecordContracts: ReadonlyMap<number, TypeNode>,
  inlineCandidatePlan: InlineCandidatePlan | undefined,
  scalarObjectCandidates: Map<number, ScalarObjectCandidateInfo>,
  deadScalarCopyDecls: Set<number>,
  discardedCalls: Set<number>,
): void {
  const varInitCounts = new Map<number, number>();
  for (const target of varInitializerTargets ?? []) {
    if (target !== undefined)
      varInitCounts.set(
        target.binding,
        (varInitCounts.get(target.binding) ?? 0) + 1,
      );
  }
  const refCountByBinding = new Map<number, number>();
  for (const ref of references) {
    if (ref === undefined) continue;
    const rb = ref.binding;
    if (rb !== undefined) {
      refCountByBinding.set(rb, (refCountByBinding.get(rb) ?? 0) + 1);
    }
  }
  const objCandidateDecls = new Map<number, PendingObjCand>();
  const multiDeclBindings = new Set<number>();
  const allowedObjRefs = new Map<number, AllowedObjRef>();
  const standaloneAssignTargets = new Set<number>();
  const deadCopySourceRefs = new Map<number, number>();
  const pendingObjStmts: Statement[] = [];
  const pendingObjExprs: Expression[] = [];
  function noteDiscarded(expr: Expression): void {
    const raw = unwrapObjGroupExpr(expr);
    if (raw.kind === "call") discardedCalls.add(raw.end);
    else if (raw.kind === "binary" && raw.operator === ",")
      noteDiscarded(raw.right);
  }
  for (const stmt of script.statements) {
    if (stmt !== undefined) pendingObjStmts.push(stmt);
  }
  while (pendingObjStmts.length > 0 || pendingObjExprs.length > 0) {
    while (pendingObjExprs.length > 0) {
      const expr = pendingObjExprs.pop();
      if (expr === undefined) continue;
      switch (expr.kind) {
        case "group":
        case "satisfies":
        case "await":
        case "yield": {
          const inner = expr.expression;
          if (inner !== undefined) pendingObjExprs.push(inner);
          break;
        }
        case "unary":
          if (expr.operator === "delete") {
            const inner = expr.operand;
            if (inner.kind === "member") {
              pendingObjExprs.push(inner.object);
              break;
            }
            if (inner.kind === "index") {
              pendingObjExprs.push(inner.object);
              pendingObjExprs.push(inner.index);
              break;
            }
          }
          pendingObjExprs.push(expr.operand);
          break;
        case "update": {
          const inner = expr.target;
          if (inner.kind === "member") pendingObjExprs.push(inner.object);
          else if (inner.kind === "index") {
            pendingObjExprs.push(inner.object);
            pendingObjExprs.push(inner.index);
          } else pendingObjExprs.push(inner);
          break;
        }
        case "binary":
          if (expr.operator === ",") noteDiscarded(expr.left);
          pendingObjExprs.push(expr.left);
          pendingObjExprs.push(expr.right);
          break;
        case "conditional":
          pendingObjExprs.push(expr.test);
          pendingObjExprs.push(expr.consequent);
          pendingObjExprs.push(expr.alternate);
          break;
        case "assignment": {
          const t = expr.target;
          if (t.kind === "identifier" && standaloneAssignTargets.has(t.start)) {
            allowedObjRefs.set(t.start, {
              kind: "assign",
              prop: "",
              callExpr: expr.value,
              argIndex: -1,
            });
          } else if (
            t.kind === "member" &&
            !t.optional &&
            !t.private &&
            t.object.kind === "identifier"
          ) {
            allowedObjRefs.set(t.object.start, {
              kind: "write",
              prop: t.property,
              callExpr: undefined,
              argIndex: -1,
            });
          } else if (t.kind === "member") {
            pendingObjExprs.push(t.object);
          } else if (t.kind === "index") {
            pendingObjExprs.push(t.object);
            pendingObjExprs.push(t.index);
          }
          pendingObjExprs.push(expr.value);
          break;
        }
        case "compound": {
          const t = expr.target;
          if (t.kind === "member") pendingObjExprs.push(t.object);
          else if (t.kind === "index") {
            pendingObjExprs.push(t.object);
            pendingObjExprs.push(t.index);
          }
          pendingObjExprs.push(expr.value);
          break;
        }
        case "member":
          if (
            !expr.optional &&
            !expr.private &&
            expr.object.kind === "identifier"
          ) {
            allowedObjRefs.set(expr.object.start, {
              kind: "read",
              prop: expr.property,
              callExpr: undefined,
              argIndex: -1,
            });
          } else {
            pendingObjExprs.push(expr.object);
          }
          break;
        case "index":
          pendingObjExprs.push(expr.object);
          pendingObjExprs.push(expr.index);
          break;
        case "call": {
          const c = unwrapObjGroupExpr(expr.callee);
          const hasSpread = expr.arguments.some(
            (a) => a === undefined || a.kind === "spread",
          );
          const callCanInline =
            inlineCandidatePlan !== undefined && !expr.optional && !hasSpread;
          if (
            callCanInline &&
            c.kind === "member" &&
            !c.optional &&
            !c.private &&
            c.object.kind === "identifier"
          ) {
            allowedObjRefs.set(c.object.start, {
              kind: "method",
              prop: c.property,
              callExpr: expr,
              argIndex: -1,
            });
          } else if (c.kind === "member") {
            pendingObjExprs.push(c.object);
          } else if (c.kind === "index") {
            pendingObjExprs.push(c.object);
            pendingObjExprs.push(c.index);
          } else {
            pendingObjExprs.push(c);
          }
          for (let ai = 0; ai < expr.arguments.length; ai++) {
            const arg = expr.arguments[ai];
            if (arg === undefined) continue;
            if (arg.kind === "spread") {
              pendingObjExprs.push(arg.value);
            } else if (callCanInline && arg.kind === "identifier") {
              allowedObjRefs.set(arg.start, {
                kind: "arg",
                prop: "",
                callExpr: expr,
                argIndex: ai,
              });
            } else {
              pendingObjExprs.push(arg);
            }
          }
          break;
        }
        case "new": {
          const c = expr.callee;
          if (c.kind === "member") pendingObjExprs.push(c.object);
          else if (c.kind === "index") {
            pendingObjExprs.push(c.object);
            pendingObjExprs.push(c.index);
          } else pendingObjExprs.push(c);
          for (const arg of expr.arguments) {
            if (arg === undefined) continue;
            pendingObjExprs.push(arg.kind === "spread" ? arg.value : arg);
          }
          break;
        }
        case "array":
          for (const el of expr.elements) {
            if (el === undefined || el.kind === "elision") continue;
            pendingObjExprs.push(el.kind === "spread" ? el.value : el);
          }
          break;
        case "object":
          for (const prop of expr.properties) {
            if (prop === undefined) continue;
            if (prop.kind === "spread") pendingObjExprs.push(prop.value);
            else {
              const keyExpr = prop.keyExpression;
              if (keyExpr !== undefined) pendingObjExprs.push(keyExpr);
              pendingObjExprs.push(prop.value);
            }
          }
          break;
        case "template-expression":
          for (const item of expr.substitutions) {
            if (item !== undefined) pendingObjExprs.push(item);
          }
          break;
        case "tagged-template": {
          const t = expr.tag;
          if (t.kind === "member") pendingObjExprs.push(t.object);
          else if (t.kind === "index") {
            pendingObjExprs.push(t.object);
            pendingObjExprs.push(t.index);
          } else pendingObjExprs.push(t);
          for (const item of expr.template.substitutions) {
            if (item !== undefined) pendingObjExprs.push(item);
          }
          break;
        }
        case "private-in":
          pendingObjExprs.push(expr.object);
          break;
        case "function-expression":
          pendingObjStmts.push(expr.body);
          break;
        case "arrow": {
          const arrowBody = expr.body;
          if (arrowBody.kind === "block") pendingObjStmts.push(arrowBody);
          else pendingObjExprs.push(arrowBody);
          break;
        }
        default:
          break;
      }
    }
    if (pendingObjStmts.length === 0) break;
    const stmt = pendingObjStmts.pop();
    if (stmt === undefined) continue;
    switch (stmt.kind) {
      case "block":
        for (const child of stmt.statements) {
          if (child !== undefined) pendingObjStmts.push(child);
        }
        break;
      case "expression": {
        const rawStmtExpr = unwrapObjGroupExpr(stmt.expression);
        if (
          rawStmtExpr.kind === "assignment" &&
          rawStmtExpr.target.kind === "identifier"
        ) {
          standaloneAssignTargets.add(rawStmtExpr.target.start);
        }
        noteDiscarded(stmt.expression);
        pendingObjExprs.push(stmt.expression);
        break;
      }
      case "variable":
        for (const decl of stmt.declarations) {
          if (decl === undefined) continue;
          const declInit = decl.initializer;
          if (decl.kind !== "object-binding" && decl.kind !== "array-binding") {
            const binding = localBindingDeclarations.get(decl.start);
            if (binding !== undefined) {
              if (objCandidateDecls.has(binding)) {
                multiDeclBindings.add(binding);
              } else if (
                stmt.disposal === undefined &&
                decl.type === undefined &&
                !bindingContracts.has(decl.start) &&
                !bindingRecordContracts.has(decl.start) &&
                declInit !== undefined &&
                !capturedBindings.has(binding) &&
                (stmt.mode === "var"
                  ? (varInitCounts.get(binding) ?? 0) <= 1
                  : stmt.mode === "let" || !writtenSlots.has(binding))
              ) {
                const rawInit = unwrapObjGroupExpr(declInit);
                if (
                  rawInit.kind === "identifier" &&
                  (refCountByBinding.get(binding) ?? 0) === 0
                ) {
                  deadCopySourceRefs.set(rawInit.start, decl.start);
                } else {
                  const litKeys = extractStaticLiteralObjKeys(declInit);
                  if (litKeys !== undefined) {
                    objCandidateDecls.set(binding, {
                      declEnd: decl.end,
                      info: {
                        keys: litKeys,
                        ctor: undefined,
                        isVar: stmt.mode === "var",
                      },
                    });
                  } else if (inlineCandidatePlan !== undefined) {
                    const resolvedCtor =
                      resolveUniqueNewConstructor(
                        inlineCandidatePlan,
                        declInit,
                      ) ??
                      resolveScalarCallCtorTop(inlineCandidatePlan, declInit);
                    if (resolvedCtor !== undefined) {
                      objCandidateDecls.set(binding, {
                        declEnd: decl.end,
                        info: {
                          keys: resolvedCtor.keys,
                          ctor: resolvedCtor,
                          isVar: stmt.mode === "var",
                        },
                      });
                    }
                  }
                }
              }
            }
          }
          if (declInit !== undefined) pendingObjExprs.push(declInit);
        }
        break;
      case "function":
        pendingObjStmts.push(stmt.body);
        break;
      case "if": {
        pendingObjExprs.push(stmt.test);
        pendingObjStmts.push(stmt.consequent);
        const alt = stmt.alternate;
        if (alt !== undefined) pendingObjStmts.push(alt);
        break;
      }
      case "for": {
        const forInit = stmt.initializer;
        if (forInit !== undefined) {
          if (forInit.kind === "variable") pendingObjStmts.push(forInit);
          else if (forInit.kind === "expression")
            pendingObjExprs.push(forInit.expression);
        }
        const forTest = stmt.test;
        if (forTest !== undefined) pendingObjExprs.push(forTest);
        const forUpdate = stmt.update;
        if (forUpdate !== undefined) {
          noteDiscarded(forUpdate);
          pendingObjExprs.push(forUpdate);
        }
        pendingObjStmts.push(stmt.body);
        break;
      }
      case "while":
      case "do-while":
        pendingObjExprs.push(stmt.test);
        pendingObjStmts.push(stmt.body);
        break;
      case "for-in":
      case "for-of":
      case "for-in-assignment":
      case "for-of-assignment":
        pendingObjExprs.push(stmt.iterable);
        pendingObjStmts.push(stmt.body);
        break;
      case "switch":
        pendingObjExprs.push(stmt.expression);
        for (const clause of stmt.clauses) {
          if (clause === undefined) continue;
          const clauseTest = clause.test;
          if (clauseTest !== undefined) pendingObjExprs.push(clauseTest);
          for (const child of clause.statements) {
            if (child !== undefined) pendingObjStmts.push(child);
          }
        }
        break;
      case "try": {
        pendingObjStmts.push(stmt.body);
        const handler = stmt.handler;
        if (handler !== undefined) pendingObjStmts.push(handler.body);
        const finalizer = stmt.finalizer;
        if (finalizer !== undefined) pendingObjStmts.push(finalizer);
        break;
      }
      case "label":
        pendingObjStmts.push(stmt.body);
        break;
      case "with":
        pendingObjExprs.push(stmt.object);
        pendingObjStmts.push(stmt.body);
        break;
      case "return":
      case "throw": {
        const stmtExpr = stmt.expression;
        if (stmtExpr !== undefined) pendingObjExprs.push(stmtExpr);
        break;
      }
      case "export-default":
        pendingObjExprs.push(stmt.value);
        break;
      default:
        break;
    }
  }
  if (objCandidateDecls.size === 0) return;
  const nonEscapeCounts = new Map<number, number>();
  const scalarAssignCounts = new Map<number, number>();
  const generalAssignCounts = new Map<number, number>();
  const escapeCounts = new Map<number, number>();
  const nonOwnWriteCounts = new Map<number, number>();
  const touchedKeysByBinding = new Map<number, Set<string>>();
  const deadCopiesByBinding = new Map<number, number[]>();
  const rejected = new Set<number>(multiDeclBindings);
  for (const reference of references) {
    if (reference === undefined) continue;
    const refBinding = reference.binding;
    if (refBinding === undefined) continue;
    const cand = objCandidateDecls.get(refBinding);
    if (cand === undefined) continue;
    if (rejected.has(refBinding)) continue;
    if (reference.node.start <= cand.declEnd) {
      rejected.add(refBinding);
      continue;
    }
    const allowed = allowedObjRefs.get(reference.node.start);
    const candCtor = cand.info.ctor;
    if (reference.access === "write") {
      const assignRhs =
        allowed !== undefined && allowed.kind === "assign"
          ? allowed.callExpr
          : undefined;
      if (assignRhs !== undefined) {
        const rhsCtor =
          candCtor !== undefined && inlineCandidatePlan !== undefined
            ? (resolveUniqueNewConstructor(inlineCandidatePlan, assignRhs) ??
              resolveScalarCallCtorTop(inlineCandidatePlan, assignRhs))
            : undefined;
        if (
          rhsCtor !== undefined &&
          candCtor !== undefined &&
          rhsCtor.ctor.slotIndex === candCtor.ctor.slotIndex &&
          scalarKeysMatch(rhsCtor.keys, cand.info.keys)
        ) {
          scalarAssignCounts.set(
            refBinding,
            (scalarAssignCounts.get(refBinding) ?? 0) + 1,
          );
        } else {
          generalAssignCounts.set(
            refBinding,
            (generalAssignCounts.get(refBinding) ?? 0) + 1,
          );
        }
      } else {
        rejected.add(refBinding);
      }
      continue;
    }
    if (reference.access !== "read") {
      rejected.add(refBinding);
      continue;
    }
    const deadDeclStart = deadCopySourceRefs.get(reference.node.start);
    if (deadDeclStart !== undefined) {
      let list = deadCopiesByBinding.get(refBinding);
      if (list === undefined) {
        list = [];
        deadCopiesByBinding.set(refBinding, list);
      }
      list.push(deadDeclStart);
      continue;
    }
    let nonEscaping = false;
    const allowedCall = allowed !== undefined ? allowed.callExpr : undefined;
    if (
      allowed !== undefined &&
      (allowed.kind === "read" || allowed.kind === "write")
    ) {
      if (cand.info.keys.includes(allowed.prop)) {
        nonEscaping = true;
        let tk = touchedKeysByBinding.get(refBinding);
        if (tk === undefined) {
          tk = new Set<string>();
          touchedKeysByBinding.set(refBinding, tk);
        }
        tk.add(allowed.prop);
      } else if (allowed.kind === "write") {
        nonOwnWriteCounts.set(
          refBinding,
          (nonOwnWriteCounts.get(refBinding) ?? 0) + 1,
        );
      }
    } else if (
      allowed !== undefined &&
      allowed.kind === "method" &&
      inlineCandidatePlan !== undefined &&
      candCtor !== undefined &&
      !cand.info.keys.includes(allowed.prop) &&
      allowedCall !== undefined &&
      allowedCall.kind === "call"
    ) {
      const c = unwrapObjGroupExpr(allowedCall.callee);
      if (c.kind === "member") {
        const list = selectMethodCandidates(
          inlineCandidatePlan,
          c,
          -1,
          allowedCall.arguments.length,
        );
        if (list !== undefined && list.length > 0) {
          nonEscaping = true;
          for (const sc of scalarCallCandidates(
            inlineCandidatePlan,
            list,
            candCtor.ctor.slotIndex,
            discardedCalls.has(allowedCall.end),
          )) {
            if (
              sc === undefined ||
              candidateEscapesReceiver(inlineCandidatePlan, sc, true)
            ) {
              nonEscaping = false;
              break;
            }
          }
        }
      }
    } else if (
      allowed !== undefined &&
      allowed.kind === "arg" &&
      inlineCandidatePlan !== undefined &&
      allowedCall !== undefined &&
      allowedCall.kind === "call" &&
      allowed.argIndex >= 0
    ) {
      const c = unwrapObjGroupExpr(allowedCall.callee);
      const list =
        c.kind === "member" && !c.optional && !c.private
          ? selectMethodCandidates(
              inlineCandidatePlan,
              c,
              -1,
              allowedCall.arguments.length,
            )
          : c.kind === "identifier"
            ? inlineCandidatePlan.byIdentifier.get(c.name)
            : undefined;
      if (list !== undefined && list.length > 0) {
        nonEscaping = true;
        for (const sc of list) {
          if (
            sc === undefined ||
            candidateEscapesParam(inlineCandidatePlan, sc, allowed.argIndex)
          ) {
            nonEscaping = false;
            break;
          }
        }
      }
    }
    if (nonEscaping) {
      nonEscapeCounts.set(
        refBinding,
        (nonEscapeCounts.get(refBinding) ?? 0) + 1,
      );
    } else {
      escapeCounts.set(refBinding, (escapeCounts.get(refBinding) ?? 0) + 1);
    }
  }
  for (const [binding, cand] of objCandidateDecls) {
    if (rejected.has(binding)) continue;
    const nonEsc = nonEscapeCounts.get(binding) ?? 0;
    const sAssign = scalarAssignCounts.get(binding) ?? 0;
    const gAssign = generalAssignCounts.get(binding) ?? 0;
    const esc = escapeCounts.get(binding) ?? 0;
    const nonOwnW = nonOwnWriteCounts.get(binding) ?? 0;
    const profitable =
      esc === 0
        ? nonEsc > 0 || sAssign > 0
        : sAssign > 0 || (gAssign > 0 && nonOwnW === 0);
    if (!profitable) continue;
    let nestedCtors: (ResolvedScalarCtor | undefined)[] | undefined = undefined;
    const finalCandCtor = cand.info.ctor;
    if (
      finalCandCtor !== undefined &&
      inlineCandidatePlan !== undefined &&
      sAssign === 0 &&
      nonEsc === 0
    ) {
      const touched = touchedKeysByBinding.get(binding);
      const fields = finalCandCtor.ctor.fields;
      for (let k = 0; k < fields.length; k++) {
        const f = fields[k];
        if (f === undefined || (touched !== undefined && touched.has(f.key)))
          continue;
        const rawVal = unwrapObjGroupExpr(f.value);
        if (rawVal.kind !== "new") continue;
        const subCtor = resolveUniqueNewConstructor(
          inlineCandidatePlan,
          rawVal,
        );
        if (
          subCtor !== undefined &&
          subCtor.ctor.slotIndex >= 0 &&
          subCtor.keys.length >= 1 &&
          subCtor.keys.length <= 6 &&
          subCtor.ctor.spanStart !== finalCandCtor.ctor.spanStart
        ) {
          if (nestedCtors === undefined) {
            nestedCtors = [];
            for (let j = 0; j < fields.length; j++) nestedCtors.push(undefined);
          }
          nestedCtors[k] = subCtor;
        }
      }
    }
    scalarObjectCandidates.set(
      binding,
      nestedCtors !== undefined ? { ...cand.info, nestedCtors } : cand.info,
    );
    const deadList = deadCopiesByBinding.get(binding);
    if (deadList !== undefined) {
      for (const ds of deadList) deadScalarCopyDecls.add(ds);
    }
  }
}
function isActivationReflectionName(name: string): boolean {
  return (
    name === "stack" ||
    name === "caller" ||
    name === "arguments" ||
    name === "captureStackTrace" ||
    name === "prepareStackTrace"
  );
}

function bindingObservesActivations(binding: VariableBinding): boolean {
  if (binding.kind === "object-binding") {
    for (const prop of binding.properties) {
      if (
        prop !== undefined &&
        (isActivationReflectionName(prop.name) ||
          bindingObservesActivations(prop.binding))
      )
        return true;
    }
  } else if (binding.kind === "array-binding") {
    for (const element of binding.elements) {
      if (element !== undefined && bindingObservesActivations(element))
        return true;
    }
  }
  return false;
}

function parametersObserveActivations(
  parameters: readonly Parameter[],
): boolean {
  for (const param of parameters) {
    if (
      param !== undefined &&
      param.kind === "pattern-parameter" &&
      bindingObservesActivations(param.pattern)
    )
      return true;
  }
  return false;
}

function assignmentTargetObservesActivations(target: Expression): boolean {
  if (target.kind === "group")
    return assignmentTargetObservesActivations(target.expression);
  if (target.kind === "object") {
    for (const prop of target.properties) {
      if (prop === undefined) continue;
      if (prop.kind === "spread") {
        if (assignmentTargetObservesActivations(prop.value)) return true;
        continue;
      }
      if (
        isActivationReflectionName(prop.name) ||
        assignmentTargetObservesActivations(prop.value)
      )
        return true;
    }
  } else if (target.kind === "array") {
    for (const element of target.elements) {
      if (element === undefined) continue;
      const expr = element.kind === "spread" ? element.value : element;
      if (assignmentTargetObservesActivations(expr)) return true;
    }
  } else if (target.kind === "assignment") {
    return assignmentTargetObservesActivations(target.target);
  }
  return false;
}

/** True when any syntax in `script` can inspect Error stack traces or legacy
 * function caller/arguments activation chains, so committed inlining (which
 * elides the inlined callee's activation record across calls/fallbacks) must
 * stay disabled in favor of transactional inlining alone. */
function scriptObservesActivations(script: Module): boolean {
  let observed = false;
  rewriteModule(script, {
    statement: (node, _original) => {
      if (observed) return node;
      if (node.kind === "variable") {
        for (const decl of node.declarations) {
          if (decl !== undefined && bindingObservesActivations(decl)) {
            observed = true;
            break;
          }
        }
      } else if (node.kind === "function") {
        if (parametersObserveActivations(node.parameters)) observed = true;
      } else if (node.kind === "try") {
        const catchBinding = node.handler?.binding;
        if (
          catchBinding !== undefined &&
          bindingObservesActivations(catchBinding)
        )
          observed = true;
      }
      return node;
    },
    expression: (node, _original) => {
      if (observed) return node;
      if (
        (node.kind === "member" && isActivationReflectionName(node.property)) ||
        (node.kind === "string" && isActivationReflectionName(node.value))
      ) {
        observed = true;
      } else if (node.kind === "assignment") {
        if (assignmentTargetObservesActivations(node.target)) observed = true;
      } else if (node.kind === "function-expression" || node.kind === "arrow") {
        if (parametersObserveActivations(node.parameters)) observed = true;
      }
      return node;
    },
  });
  return observed;
}

/** Binds `script`, first inlining local functions that are only called. That
 * may expose further ones, so it repeats until nothing changes. */
function bindInlined(
  script: Module,
  isModule: boolean,
): { readonly script: Module; readonly bound: BindingResult } {
  let current = script;
  let bound = isModule ? bindJavaScriptModule(current) : bindScript(current);
  for (let round = 0; bound.ok; round++) {
    const value = bound.value;
    if (value.containsWith || (value.directEvalOwners ?? []).length !== 0)
      break;
    const inlined = inlineLocalClosures(
      current,
      value,
      "$lc" + String(round) + "_",
    );
    if (inlined === undefined) break;
    current = inlined;
    bound = isModule ? bindJavaScriptModule(current) : bindScript(current);
  }
  return { script: current, bound };
}

function lowerScriptEntry(
  source: Module,
  sourceText: string | undefined,
  entryKind:
    "script" | "indirect-eval" | "dynamic-function" | "direct-eval" | "module",
  directFlags: number = 0,
  directContext: EvalBindingContext | undefined = undefined,
  compactResults: boolean = false,
  numericCalls?: readonly NumericCallSite[],
  checkContracts: boolean = false,
  checkMethodCalls: boolean = false,
  sourceTypes?: Module,
  nativeScriptCalls: boolean = false,
  htmlDDAObjects: boolean = true,
  allowDirectEvalContracts: boolean = false,
  importedTypes?: readonly ImportedTypeDeclaration[],
  importedClasses?: readonly string[],
  contractPool?: SharedContractRulePool,
  moduleId?: string,
): ScriptLoweringResult {
  const inlined =
    nativeScriptCalls &&
    !compactResults &&
    !checkContracts &&
    !checkMethodCalls &&
    numericCalls === undefined &&
    (entryKind === "script" || entryKind === "module") &&
    !scriptObservesActivations(source)
      ? bindInlined(source, entryKind === "module")
      : undefined;
  const script = inlined === undefined ? source : inlined.script;
  const bound =
    inlined !== undefined
      ? inlined.bound
      : entryKind === "module"
        ? bindJavaScriptModule(script)
        : directContext === undefined
          ? bindScript(script)
          : bindEvalScript(script, directContext);
  if (!bound.ok) {
    const diagnostic = bound.error;
    return {
      ok: false,
      error: {
        start: diagnostic.start,
        end: diagnostic.end,
        message: diagnostic.message,
        code:
          diagnostic.code === "LIMIT"
            ? "LIMIT"
            : diagnostic.code === "UNSUPPORTED"
              ? "UNSUPPORTED"
              : "EARLY_ERROR",
      },
    };
  }
  const moduleDeclarations =
    entryKind === "module" ? collectModuleDeclarations(script) : undefined;
  const declarations = moduleDeclarations ?? collectScriptDeclarations(script);
  const moduleShape =
    entryKind === "module" ? sourceModuleShape(script) : undefined;
  if (moduleShape !== undefined && !moduleShape.ok)
    return { ok: false, error: { ...moduleShape.error, code: "UNSUPPORTED" } };
  const directEvalOwners = bound.value.directEvalOwners ?? [];
  if (
    checkContracts &&
    !allowDirectEvalContracts &&
    directEvalOwners.length !== 0
  ) {
    const first = directEvalOwners[0];
    if (first === undefined) throw "DIRECT_EVAL_OWNER_INVARIANT";
    const site = first.owner ?? script;
    return {
      ok: false,
      error: {
        start: site.start,
        end: site.end,
        code: "UNSUPPORTED",
        message: directEvalUnavailable,
      },
    };
  }
  const bindingWrites = new Map<number, number>();
  const bindingContracts = new Map<number, number>();
  const bindingRecordContracts = new Map<number, TypeNode>();
  const typeEnv = checkContracts
    ? buildContractTypeEnvironment(
        sourceTypes ?? script,
        importedTypes,
        importedClasses,
      )
    : buildContractTypeEnvironment(undefined);
  const typeOwners = new Map<string, string>();
  if (checkContracts && contractPool !== undefined && moduleId !== undefined) {
    const currentModId: string = moduleId;
    if (importedTypes !== undefined) {
      for (const entry of importedTypes) {
        if (entry === undefined) continue;
        const stmt = entry.statement;
        const origName =
          stmt.kind === "interface" || stmt.kind === "type-alias"
            ? stmt.name
            : entry.local;
        const owner = entry.owner === undefined ? currentModId : entry.owner;
        typeOwners.set(entry.local, owner + "#" + origName);
      }
    }
    const localTypeSource = sourceTypes ?? script;
    for (const stmt of localTypeSource.statements) {
      if (stmt === undefined) continue;
      if (stmt.kind === "interface" || stmt.kind === "type-alias") {
        typeOwners.set(stmt.name, currentModId + "#" + stmt.name);
      } else if (stmt.kind === "class" && stmt.name !== undefined) {
        typeOwners.set(stmt.name, currentModId + "#" + stmt.name);
      }
    }
  }
  const activeTypeParameters = new Set<string>();
  let currentClassConstructor:
    { readonly name: string; readonly expr: Expression } | undefined =
    undefined;
  const boundBindings = bound.value.bindings;
  const declaredBindingNames = new Set<string>();
  for (let i = 0; i < boundBindings.length; i++) {
    const b = boundBindings[i];
    if (b !== undefined) declaredBindingNames.add(b.name);
  }
  const containsWith = bound.value.containsWith;
  const dynamicBindings = directEvalOwners.length !== 0 || containsWith;
  // A closure created by eval can outlive each visible activation, even in
  // strict mode. A with lookup can fall through to every enclosing scope.
  // Retain their named cells and let unrelated scopes use native slots.
  const namedScopes = new Set<number>();
  for (const site of bound.value.dynamicNameScopes ?? []) {
    let scope: number | undefined = site;
    while (scope !== undefined && !namedScopes.has(scope)) {
      namedScopes.add(scope);
      scope = bound.value.scopes[scope]?.parent;
    }
  }
  // The binder's capture flag excludes Script scopes. Compare owners for
  // those references as well so a Script's loop can elide unobservable cells.
  const capturedBindings = new Set<number>();
  for (const reference of bound.value.references) {
    if (reference === undefined) throw "SCRIPT_REFERENCE_INVARIANT";
    const index = reference.binding;
    if (index === undefined) continue;
    const binding = boundBindings[index];
    if (
      binding !== undefined &&
      (binding.captured ||
        binding.owner !== bound.value.scopes[reference.scope]?.owner)
    )
      capturedBindings.add(index);
  }
  const copyLoopEnvironments = new Set<number>();
  const localBindingDeclarations = new Map<number, number>();
  const variableDeclarationBindings = new Map<number, number>();
  const functionVariables = new Map<number, number[]>();
  const selfBindings = new Map<Span, number>();
  const blockFunctions = new Map<Span, number>();
  for (const binding of boundBindings) {
    if (binding === undefined) throw "SCRIPT_BINDING_INVARIANT";
    const slotEligible = !namedScopes.has(binding.scope);
    if (
      slotEligible &&
      (binding.kind === "parameter" || binding.kind === "catch")
    ) {
      localBindingDeclarations.set(binding.node.start, binding.id);
      continue;
    }
    const bindingScope = bound.value.scopes[binding.scope];
    if (
      slotEligible &&
      binding.kind === "const" &&
      bindingScope?.kind === "block" &&
      bindingScope.node === binding.node
    ) {
      selfBindings.set(binding.node, binding.id);
      continue;
    }
    if (
      slotEligible &&
      binding.kind === "function" &&
      bindingScope?.kind === "block"
    ) {
      blockFunctions.set(binding.node, binding.id);
      continue;
    }
    if (
      slotEligible &&
      (binding.kind === "var" || binding.kind === "function") &&
      (bindingScope?.kind === "function" ||
        bindingScope?.kind === "function-body") &&
      binding.name !== "arguments"
    ) {
      const owner = binding.owner;
      const fn = owner === undefined ? undefined : bound.value.functions[owner];
      if (fn === undefined) throw "SCRIPT_VARIABLE_OWNER_INVARIANT";
      localBindingDeclarations.set(binding.node.start, binding.id);
      variableDeclarationBindings.set(binding.node.start, binding.id);
      let variables = functionVariables.get(fn.node.end);
      if (variables === undefined) {
        variables = [];
        functionVariables.set(fn.node.end, variables);
      }
      variables.push(binding.id);
      continue;
    }
    if (binding.kind !== "let" && binding.kind !== "const") continue;
    if (
      binding.kind === "let" &&
      bindingScope?.kind === "for" &&
      (capturedBindings.has(binding.id) || namedScopes.has(binding.scope))
    )
      copyLoopEnvironments.add(bindingScope.node.start);
    if (
      slotEligible &&
      (bindingScope?.kind === "for" ||
        bindingScope?.kind === "function" ||
        bindingScope?.kind === "function-body" ||
        bindingScope?.kind === "block")
    )
      localBindingDeclarations.set(binding.node.start, binding.id);
  }
  for (const alias of bound.value.aliases ?? []) {
    if (alias === undefined) throw "SCRIPT_BINDING_ALIAS_INVARIANT";
    const binding = boundBindings[alias.binding];
    if (
      binding !== undefined &&
      variableDeclarationBindings.get(binding.node.start) === binding.id
    )
      variableDeclarationBindings.set(alias.node.start, binding.id);
  }
  for (const target of bound.value.varInitializerTargets ?? []) {
    if (target === undefined) throw "SCRIPT_BINDING_ALIAS_INVARIANT";
    variableDeclarationBindings.set(target.node.start, target.binding);
  }
  const localBindingReferences = new Map<number, number>();
  const capturedFunctionReadBindings = new Map<number, number>();
  const writtenSlots = new Set<number>();
  for (const target of bound.value.varInitializerTargets ?? []) {
    if (target === undefined) throw "SCRIPT_BINDING_ALIAS_INVARIANT";
    writtenSlots.add(target.binding);
  }
  if (
    localBindingDeclarations.size !== 0 ||
    selfBindings.size !== 0 ||
    blockFunctions.size !== 0
  )
    for (const reference of bound.value.references) {
      if (reference === undefined) throw "SCRIPT_REFERENCE_INVARIANT";
      const binding = reference.binding;
      if (binding === undefined) continue;
      const target = boundBindings[binding];
      if (
        target !== undefined &&
        (localBindingDeclarations.get(target.node.start) === binding ||
          selfBindings.get(target.node) === binding ||
          blockFunctions.get(target.node) === binding)
      ) {
        localBindingReferences.set(reference.node.start, binding);
        if (reference.access !== "read") writtenSlots.add(binding);
      }
    }
  const fixedCellIndices = new Map<number, number>();
  const fixedCellReferences = new Map<number, number>();
  const fixedCellNames: string[] = [];
  const staticScriptLexicals =
    (entryKind === "script" || entryKind === "indirect-eval") &&
    !dynamicBindings;
  if (entryKind === "module" || staticScriptLexicals)
    for (const reference of bound.value.references) {
      if (reference === undefined) throw "SCRIPT_REFERENCE_INVARIANT";
      const binding = reference.binding;
      if (binding === undefined) continue;
      const target = boundBindings[binding];
      if (target === undefined) continue;
      const kind = bound.value.scopes[target.scope]?.kind;
      if (
        kind !== "module" &&
        !(
          kind === "script" &&
          (target.kind === "let" || target.kind === "const")
        )
      )
        continue;
      fixedCellReferences.set(reference.node.start, binding);
      if (!fixedCellIndices.has(binding)) {
        fixedCellIndices.set(binding, fixedCellNames.length);
        fixedCellNames.push(target.name);
      }
    }
  const localSlots = new Map<number, Expression>();
  const scalarArraySlots = new Map<number, readonly Expression[]>();
  const scalarObjectSlots = new Map<number, ScalarObjectSlot>();
  const scalarObjectCandidates = new Map<number, ScalarObjectCandidateInfo>();
  const deadScalarCopyDecls = new Set<number>();
  // Calls whose result nothing uses, by end offset: a call shares its start
  // with its callee's object, but no two calls end at the same parenthesis.
  const discardedCalls = new Set<number>();
  const frameLexicals = new Set<number>();
  const sloppySelfBindings = new Set<number>();

  // Non-escaping fresh dense array literals (`const a = [e0..ek]`, 1 <= k <= 4)
  // whose only references are pure R-value `a.length` or `a[idx]` reads after
  // the declaration. Scalar-replacing `a` into `k` local element temporaries
  // avoids heap allocation while remaining ECMAScript-exact (own data elements
  // 0..k-1 and own non-configurable `length` cannot be shadowed by
  // Array.prototype; out-of-range or non-number keys materialize on the cold
  // fallback path).
  const scalarArrayCandidates = new Set<number>();
  if (
    !dynamicBindings &&
    !compactResults &&
    localBindingDeclarations.size > 0
  ) {
    const candidateDecls = new Map<number, number>();
    const allowedRefs = new Set<number>();
    const pendingStmts: Statement[] = [];
    const pendingExprs: Expression[] = [];
    for (const stmt of script.statements) {
      if (stmt !== undefined) pendingStmts.push(stmt);
    }
    while (pendingStmts.length > 0 || pendingExprs.length > 0) {
      while (pendingExprs.length > 0) {
        const expr = pendingExprs.pop();
        if (expr === undefined) continue;
        switch (expr.kind) {
          case "group":
          case "satisfies":
          case "await":
          case "yield": {
            const innerExpr = expr.expression;
            if (innerExpr !== undefined) pendingExprs.push(innerExpr);
            break;
          }
          case "unary":
            if (expr.operator === "delete") {
              const inner = expr.operand;
              if (inner.kind === "member") {
                pendingExprs.push(inner.object);
                break;
              }
              if (inner.kind === "index") {
                pendingExprs.push(inner.object);
                pendingExprs.push(inner.index);
                break;
              }
            }
            pendingExprs.push(expr.operand);
            break;
          case "update": {
            const inner = expr.target;
            if (inner.kind === "member") {
              pendingExprs.push(inner.object);
              break;
            }
            if (inner.kind === "index") {
              pendingExprs.push(inner.object);
              pendingExprs.push(inner.index);
              break;
            }
            pendingExprs.push(inner);
            break;
          }
          case "binary":
            pendingExprs.push(expr.left);
            pendingExprs.push(expr.right);
            break;
          case "conditional":
            pendingExprs.push(expr.test);
            pendingExprs.push(expr.consequent);
            pendingExprs.push(expr.alternate);
            break;
          case "assignment":
          case "compound": {
            const t = expr.target;
            if (t.kind === "member") pendingExprs.push(t.object);
            else if (t.kind === "index") {
              pendingExprs.push(t.object);
              pendingExprs.push(t.index);
            }
            pendingExprs.push(expr.value);
            break;
          }
          case "member":
            if (
              !expr.optional &&
              !expr.private &&
              expr.property === "length" &&
              expr.object.kind === "identifier"
            ) {
              allowedRefs.add(expr.object.start);
            } else {
              pendingExprs.push(expr.object);
            }
            break;
          case "index":
            if (!expr.optional && expr.object.kind === "identifier") {
              allowedRefs.add(expr.object.start);
            } else {
              pendingExprs.push(expr.object);
            }
            pendingExprs.push(expr.index);
            break;
          case "call":
          case "new": {
            const c = expr.callee;
            if (c.kind === "member") pendingExprs.push(c.object);
            else if (c.kind === "index") {
              pendingExprs.push(c.object);
              pendingExprs.push(c.index);
            } else pendingExprs.push(c);
            for (const arg of expr.arguments) {
              if (arg === undefined) continue;
              pendingExprs.push(arg.kind === "spread" ? arg.value : arg);
            }
            break;
          }
          case "array":
            for (const el of expr.elements) {
              if (el === undefined || el.kind === "elision") continue;
              pendingExprs.push(el.kind === "spread" ? el.value : el);
            }
            break;
          case "object":
            for (const prop of expr.properties) {
              if (prop === undefined) continue;
              if (prop.kind === "spread") pendingExprs.push(prop.value);
              else {
                const keyExpr = prop.keyExpression;
                if (keyExpr !== undefined) pendingExprs.push(keyExpr);
                pendingExprs.push(prop.value);
              }
            }
            break;
          case "template-expression":
            for (const item of expr.substitutions) {
              if (item !== undefined) pendingExprs.push(item);
            }
            break;
          case "tagged-template": {
            const t = expr.tag;
            if (t.kind === "member") pendingExprs.push(t.object);
            else if (t.kind === "index") {
              pendingExprs.push(t.object);
              pendingExprs.push(t.index);
            } else pendingExprs.push(t);
            for (const item of expr.template.substitutions) {
              if (item !== undefined) pendingExprs.push(item);
            }
            break;
          }
          case "private-in":
            pendingExprs.push(expr.object);
            break;
          case "function-expression":
            pendingStmts.push(expr.body);
            break;
          case "arrow": {
            const arrowBody = expr.body;
            if (arrowBody.kind === "block") pendingStmts.push(arrowBody);
            else pendingExprs.push(arrowBody);
            break;
          }
          default:
            break;
        }
      }
      if (pendingStmts.length === 0) break;
      const stmt = pendingStmts.pop();
      if (stmt === undefined) continue;
      switch (stmt.kind) {
        case "block":
          for (const child of stmt.statements) {
            if (child !== undefined) pendingStmts.push(child);
          }
          break;
        case "expression":
          pendingExprs.push(stmt.expression);
          break;
        case "variable":
          for (const decl of stmt.declarations) {
            if (decl === undefined) continue;
            const declInit = decl.initializer;
            if (
              stmt.mode === "const" &&
              stmt.disposal === undefined &&
              decl.kind !== "object-binding" &&
              decl.kind !== "array-binding" &&
              decl.type === undefined &&
              !hasBindingContract(decl) &&
              declInit !== undefined &&
              declInit.kind === "array" &&
              declInit.elements.length >= 1 &&
              declInit.elements.length <= 4
            ) {
              const elems = declInit.elements;
              let dense = true;
              for (const el of elems) {
                if (
                  el === undefined ||
                  el.kind === "spread" ||
                  el.kind === "elision"
                ) {
                  dense = false;
                  break;
                }
              }
              const binding = localBindingDeclarations.get(decl.start);
              if (
                dense &&
                binding !== undefined &&
                !capturedBindings.has(binding) &&
                !writtenSlots.has(binding)
              ) {
                candidateDecls.set(binding, decl.end);
              }
            }
            if (declInit !== undefined) pendingExprs.push(declInit);
          }
          break;
        case "function":
          pendingStmts.push(stmt.body);
          break;
        case "if": {
          pendingExprs.push(stmt.test);
          pendingStmts.push(stmt.consequent);
          const alt = stmt.alternate;
          if (alt !== undefined) pendingStmts.push(alt);
          break;
        }
        case "for": {
          const forInit = stmt.initializer;
          if (forInit !== undefined) {
            if (forInit.kind === "variable") pendingStmts.push(forInit);
            else if (forInit.kind === "expression")
              pendingExprs.push(forInit.expression);
          }
          const forTest = stmt.test;
          if (forTest !== undefined) pendingExprs.push(forTest);
          const forUpdate = stmt.update;
          if (forUpdate !== undefined) pendingExprs.push(forUpdate);
          pendingStmts.push(stmt.body);
          break;
        }
        case "while":
        case "do-while":
          pendingExprs.push(stmt.test);
          pendingStmts.push(stmt.body);
          break;
        case "for-in":
        case "for-of":
          pendingExprs.push(stmt.iterable);
          pendingStmts.push(stmt.body);
          break;
        case "for-in-assignment":
        case "for-of-assignment":
          pendingExprs.push(stmt.iterable);
          pendingStmts.push(stmt.body);
          break;
        case "switch":
          pendingExprs.push(stmt.expression);
          for (const clause of stmt.clauses) {
            if (clause === undefined) continue;
            const clauseTest = clause.test;
            if (clauseTest !== undefined) pendingExprs.push(clauseTest);
            for (const child of clause.statements) {
              if (child !== undefined) pendingStmts.push(child);
            }
          }
          break;
        case "try": {
          pendingStmts.push(stmt.body);
          const handler = stmt.handler;
          if (handler !== undefined) pendingStmts.push(handler.body);
          const finalizer = stmt.finalizer;
          if (finalizer !== undefined) pendingStmts.push(finalizer);
          break;
        }
        case "label":
          pendingStmts.push(stmt.body);
          break;
        case "with":
          pendingExprs.push(stmt.object);
          pendingStmts.push(stmt.body);
          break;
        case "return":
        case "throw": {
          const stmtExpr = stmt.expression;
          if (stmtExpr !== undefined) pendingExprs.push(stmtExpr);
          break;
        }
        case "export-default":
          pendingExprs.push(stmt.value);
          break;
        default:
          break;
      }
    }
    if (candidateDecls.size > 0) {
      const refCounts = new Map<number, number>();
      const rejected = new Set<number>();
      for (const reference of bound.value.references) {
        if (reference === undefined) continue;
        const refBinding = reference.binding;
        if (refBinding === undefined) continue;
        const declEnd = candidateDecls.get(refBinding);
        if (declEnd === undefined) continue;
        if (
          reference.access !== "read" ||
          reference.node.start <= declEnd ||
          !allowedRefs.has(reference.node.start)
        ) {
          rejected.add(refBinding);
        } else {
          refCounts.set(refBinding, (refCounts.get(refBinding) ?? 0) + 1);
        }
      }
      for (const [binding] of candidateDecls) {
        if (!rejected.has(binding) && (refCounts.get(binding) ?? 0) > 0)
          scalarArrayCandidates.add(binding);
      }
    }
  }
  const slotInitialization = new Map<number, Expression>();
  const numericLeaves = new Map<number, NumericLeaf>();
  if (checkContracts) {
    const genericParamNames = new Set<string>();
    function collectTypeParams(params: TypeParameters | undefined): void {
      if (params === undefined) return;
      for (const p of params) {
        if (p !== undefined) genericParamNames.add(p.name);
      }
    }
    rewriteModule(script, {
      statement: (node, _original) => {
        if (node.kind === "function") collectTypeParams(node.typeParameters);
        else if (node.kind === "class") {
          collectTypeParams(node.definition.typeParameters);
          for (const el of node.definition.elements) {
            if (
              el !== undefined &&
              el.kind !== "static-block" &&
              el.kind !== "field" &&
              el.ambient === undefined
            )
              collectTypeParams(el.typeParameters);
          }
        }
        return node;
      },
      expression: (node, _original) => {
        if (node.kind === "arrow" || node.kind === "function-expression")
          collectTypeParams(node.typeParameters);
        else if (node.kind === "class-expression") {
          collectTypeParams(node.definition.typeParameters);
          for (const el of node.definition.elements) {
            if (
              el !== undefined &&
              el.kind !== "static-block" &&
              el.kind !== "field" &&
              el.ambient === undefined
            )
              collectTypeParams(el.typeParameters);
          }
        }
        return node;
      },
    });
    function isOpenTopType(type: TypeNode): boolean {
      let current = type;
      while (current.kind === "group") current = current.type;
      return (
        current.kind === "named" &&
        (current.arguments?.length ?? 0) === 0 &&
        (current.name === "any" ||
          current.name === "unknown" ||
          current.name === "void")
      );
    }
    function registerBindingType(span: Span, type: TypeNode): void {
      if (isOpenTopType(type)) return;
      const mask = resolvePrimitiveContractMask(
        type,
        typeEnv,
        genericParamNames,
      );
      if (mask !== 0) bindingContracts.set(span.start, mask);
      else bindingRecordContracts.set(span.start, type);
    }
    function registerPatternParameters(params: readonly Parameter[]): void {
      for (const parameter of params) {
        if (parameter === undefined) continue;
        if (
          parameter.kind === "pattern-parameter" &&
          parameter.type !== undefined
        ) {
          derivePatternContracts(
            parameter.pattern,
            parameter.type,
            typeEnv,
            (binding, bindingType) => registerBindingType(binding, bindingType),
          );
        }
      }
    }
    rewriteModule(script, {
      statement: (node, _original) => {
        if (node.kind === "variable") {
          for (const declaration of node.declarations) {
            if (declaration === undefined) throw "SCRIPT_DECLARATION_INVARIANT";
            const type = declaration.type;
            if (type === undefined) continue;
            if (
              declaration.kind === "object-binding" ||
              declaration.kind === "array-binding"
            ) {
              derivePatternContracts(
                declaration,
                type,
                typeEnv,
                (binding, bindingType) =>
                  registerBindingType(binding, bindingType),
              );
              continue;
            }
            registerBindingType(declaration, type);
          }
        } else if (node.kind === "function") {
          registerPatternParameters(node.parameters);
        } else if (node.kind === "class") {
          for (const el of node.definition.elements) {
            if (
              el !== undefined &&
              el.kind !== "static-block" &&
              el.kind !== "field" &&
              el.ambient === undefined
            )
              registerPatternParameters(el.parameters);
          }
        }
        return node;
      },
      expression: (node, _original) => {
        if (node.kind === "arrow" || node.kind === "function-expression")
          registerPatternParameters(node.parameters);
        else if (node.kind === "class-expression") {
          for (const el of node.definition.elements) {
            if (
              el !== undefined &&
              el.kind !== "static-block" &&
              el.kind !== "field" &&
              el.ambient === undefined
            )
              registerPatternParameters(el.parameters);
          }
        }
        return node;
      },
    });
    function writtenBinding(binding: number, site: Span): void {
      const target = boundBindings[binding];
      if (
        target !== undefined &&
        (target.kind === "parameter" ||
          bindingContracts.has(target.node.start) ||
          bindingRecordContracts.has(target.node.start))
      )
        bindingWrites.set(site.start, target.node.start);
    }
    for (const reference of bound.value.references) {
      if (reference.access === "read" || reference.binding === undefined)
        continue;
      writtenBinding(reference.binding, reference.node);
    }
    for (const alias of bound.value.aliases ?? []) {
      if (alias === undefined) throw "BINDING_ALIAS_INVARIANT";
      writtenBinding(alias.binding, alias.node);
    }
  }
  const argumentsOwners = bound.value.argumentsOwners;
  // Global references use a per-site cache. Closures share the table, which
  // keeps their capture layouts independent of the number of identifier sites.
  const globalIdentifierSites = new Set<string>();
  // The global `undefined` property is neither writable nor configurable, and
  // a global lexical declaration cannot shadow it, so a statically global read
  // is the constant. Eval variables and `with` objects can still shadow it.
  const undefinedReads = new Set<number>();
  const staticGlobalScope = !dynamicBindings && entryKind !== "direct-eval";
  for (const reference of bound.value.references) {
    if (reference === undefined) throw "GLOBAL_REFERENCE_INVARIANT";
    const node = reference.node;
    if (
      staticGlobalScope &&
      reference.binding === undefined &&
      reference.access === "read" &&
      node.kind === "identifier" &&
      node.name === "undefined"
    )
      undefinedReads.add(node.start);
    // The binder tracks implicit arguments separately from named declarations.
    if (node.kind === "identifier" && node.name === "arguments") continue;
    const binding =
      reference.binding === undefined
        ? undefined
        : boundBindings[reference.binding];
    if (
      binding !== undefined &&
      reference.access === "read" &&
      !namedScopes.has(binding.scope) &&
      bound.value.scopes[binding.scope]?.kind !== "script" &&
      (binding.kind === "var" || binding.kind === "parameter")
    )
      capturedFunctionReadBindings.set(node.start, binding.id);
    const reachesGlobal =
      binding === undefined ||
      (bound.value.scopes[binding.scope]?.kind === "script" &&
        (binding.kind === "var" || binding.kind === "function"));
    if (reachesGlobal)
      globalIdentifierSites.add(
        String(reference.node.start) + ":" + String(reference.node.end),
      );
  }
  const globalIdentifierCaches = new Map<string, number>();
  const globalCacheInitializers: Expression[] = [];
  const propertyCacheInitializers: Expression[] = [];
  const sharedPropertyCaches = new Map<string, number>();
  const generated: Span = { start: script.start, end: script.start };
  const objectLiteralSiteInitializers: Expression[] = [];
  const sharedObjectLiteralSites = new Map<string, number>();
  const constructSiteInitializers: Expression[] = [];
  const sharedConstructSites = new Map<string, number>();
  const shapeGroupInitializers: Expression[] = [];
  const methodDispatchInitializers: Expression[] = [];
  const callDispatchInitializers: Expression[] = [];
  const globalChainInitializers: Expression[] = [];
  const sharedGlobalChains = new Map<string, number>();
  const mutatedGlobalChains =
    !dynamicBindings && !compactResults
      ? collectMutatedGlobalChains(script.statements)
      : new Set<string>();
  const watchedGlobalConstants: WatchedGlobalConstantPlan | undefined =
    nativeScriptCalls &&
    entryKind === "script" &&
    !compactResults &&
    !dynamicBindings &&
    !checkContracts &&
    !checkMethodCalls
      ? collectWatchedGlobalConstants(script.statements)
      : undefined;
  const usesWatchedGlobalConstants = watchedGlobalConstants !== undefined;
  let suppressWatchedConstStart = -1;
  const inlineCandidatePlan: InlineCandidatePlan | undefined =
    nativeScriptCalls &&
    !compactResults &&
    !dynamicBindings &&
    !checkContracts &&
    !checkMethodCalls &&
    (entryKind === "script" || entryKind === "module")
      ? collectInlineCandidates(
          script.statements,
          script.strict ?? false,
          !scriptObservesActivations(script),
        )
      : undefined;
  const functionCandidateInitializers: Expression[] = [];
  if (inlineCandidatePlan !== undefined) {
    for (let i: number = 0; i < inlineCandidatePlan.slotCount; i++)
      functionCandidateInitializers.push(id("undefined", generated));
  }
  const activeInlineSpans = new Set<number>();
  let currentInlineCount: number = 0;
  let currentInlineNodes: number = 0;
  let currentScalarInlineCount: number = 0;
  let currentScalarInlineNodes: number = 0;
  let currentFunctionStart: number = -1;

  // Non-escaping fresh constructed objects (`new Ctor(...)` / inlined factory
  // calls returning a unique 1..6-field constructor) and plain object literals
  // (`{ k0: e0, ..., kn: en }`, 1 <= n <= 6). Scalar-replacing their fields
  // into local variables avoids 208-byte OrdinaryObject allocations and
  // property-load/store ICs while lazily materializing on any cold bailout.
  if (
    !dynamicBindings &&
    !compactResults &&
    localBindingDeclarations.size > 0
  ) {
    analyzeScalarObjectCandidates(
      script,
      bound.value.varInitializerTargets,
      bound.value.references,
      localBindingDeclarations,
      capturedBindings,
      writtenSlots,
      bindingContracts,
      bindingRecordContracts,
      inlineCandidatePlan,
      scalarObjectCandidates,
      deadScalarCopyDecls,
      discardedCalls,
    );
  }
  // Fixed record fields work in AOT and managed entries. Each closure
  // captures the groups it uses, and one large host harness cannot exceed a
  // native record's field limit. Give every slot entry a table-, structure-,
  // and index-unique deterministic field name so separate chunks and distinct
  // scripts never collide on structural record layouts (which would otherwise
  // turn every cache lookup into a multi-way union record dispatch and block
  // LICM/hoisting), while structurally identical scripts differing only in
  // binding names or literals still share one compiled entry.
  const slotGroupWidth = 24;
  let structHash = 2166136261 ^ script.statements.length;
  for (let i = 0; i < script.statements.length; i++) {
    const st = script.statements[i];
    if (st === undefined) continue;
    const k = st.kind;
    for (let j = 0; j < k.length; j++) {
      structHash = Math.imul(structHash ^ k.charCodeAt(j), 16777619) >>> 0;
    }
    if (st.kind === "function") {
      structHash = Math.imul(structHash ^ st.parameters.length, 16777619) >>> 0;
    } else if (st.kind === "variable") {
      structHash =
        Math.imul(structHash ^ st.declarations.length, 16777619) >>> 0;
    }
  }
  const slotTableTag = String(structHash);
  function slotGroupName(prefix: string, index: number): string {
    return prefix + Math.floor(index / slotGroupWidth);
  }
  function slotFieldName(prefix: string, index: number): string {
    return prefix + "_" + slotTableTag + "_" + index;
  }
  function slotField(prefix: string, index: number, span: Span): Expression {
    return member(
      id(slotGroupName(prefix, index), span),
      slotFieldName(prefix, index),
      span,
    );
  }
  function slotTable(
    prefix: string,
    values: readonly Expression[],
    type: TypeNode | undefined = undefined,
  ): Statement[] {
    const result: Statement[] = [];
    for (let start = 0; start < values.length; start += slotGroupWidth) {
      const entries = values.slice(start, start + slotGroupWidth);
      const names = entries.map((_entry, i) =>
        slotFieldName(prefix, start + i),
      );
      let layout: TypeNode | undefined = undefined;
      if (type !== undefined) {
        const fieldType: TypeNode = type;
        const properties: PropertySignature[] = [];
        for (const name of names) {
          if (name === undefined) throw "SCRIPT_SLOT_FIELD_INVARIANT";
          properties.push({
            ...generated,
            name,
            readonly: false,
            type: fieldType,
          });
        }
        layout = { ...generated, kind: "object", properties };
      }
      result.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: slotGroupName(prefix, start),
            type: layout,
            initializer: object(names, entries, generated),
          },
        ],
      });
    }
    return result;
  }
  function globalCacheDeclarations(): Statement[] {
    const tables = slotTable("$gc", globalCacheInitializers);
    appendStatements(tables, slotTable("$pc", propertyCacheInitializers));
    appendStatements(tables, slotTable("$oc", objectLiteralSiteInitializers));
    if (constructSiteInitializers.length > 0)
      appendStatements(tables, slotTable("$cs", constructSiteInitializers));
    if (shapeGroupInitializers.length > 0)
      appendStatements(tables, slotTable("$sg", shapeGroupInitializers));
    if (methodDispatchInitializers.length > 0)
      appendStatements(tables, slotTable("$md", methodDispatchInitializers));
    if (callDispatchInitializers.length > 0)
      appendStatements(tables, slotTable("$cd", callDispatchInitializers));
    if (globalChainInitializers.length > 0)
      appendStatements(tables, slotTable("$gch", globalChainInitializers));
    if (usesWatchedGlobalConstants) {
      tables.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: "$gce0",
            type: undefined,
            initializer: runtimeCall(
              "createGlobalConstantEpoch",
              [],
              generated,
            ),
          },
        ],
      });
    }
    if (functionCandidateInitializers.length > 0)
      appendStatements(
        tables,
        slotTable("$fc", functionCandidateInitializers, {
          ...generated,
          kind: "union",
          members: [
            {
              ...generated,
              kind: "named",
              name: "OrdinaryObject",
              arguments: instantiation("OrdinaryObject"),
            },
            named("undefined"),
          ],
        }),
      );
    return tables;
  }
  /** A site record for an inlined constructor's final-shape allocation. */
  function constructSite(
    keys: readonly string[],
    span: Span,
    candidateSlot: number,
  ): Expression {
    usesNativeScriptCalls = true;
    const sharedKey =
      span.start >= 0 && span.end > span.start
        ? String(span.start) +
          ":" +
          String(span.end) +
          ":" +
          String(candidateSlot) +
          ":" +
          keys.join(",")
        : undefined;
    if (sharedKey !== undefined) {
      const existing = sharedConstructSites.get(sharedKey);
      if (existing !== undefined) return slotField("$cs", existing, span);
    }
    const index = constructSiteInitializers.length;
    const names: Expression[] = [];
    for (const key of keys) names.push(text(key, generated));
    constructSiteInitializers.push(
      runtimeCall(
        "createConstructSite",
        [{ ...generated, kind: "array", elements: names }],
        generated,
      ),
    );
    if (sharedKey !== undefined) sharedConstructSites.set(sharedKey, index);
    return slotField("$cs", index, span);
  }
  /** A 2-entry ShapeGroupCache site for grouped own inline slot reads/writes. */
  function shapeGroupCache(
    keys: readonly string[],
    writtenMask: number,
    span: Span,
  ): Expression {
    usesNativeScriptCalls = true;
    const index = shapeGroupInitializers.length;
    const names: Expression[] = [];
    for (const key of keys) names.push(text(key, generated));
    shapeGroupInitializers.push(
      runtimeCall(
        "createShapeGroupCache",
        [
          { ...generated, kind: "array", elements: names },
          scalarNumber(writtenMask, generated),
        ],
        generated,
      ),
    );
    return slotField("$sg", index, span);
  }
  /** A 4-entry epoch-guarded MethodDispatchSite for inlined method calls. */
  function methodDispatchSite(span: Span): Expression {
    usesNativeScriptCalls = true;
    const index = methodDispatchInitializers.length;
    methodDispatchInitializers.push(
      runtimeCall("createMethodDispatchSite", [], generated),
    );
    return slotField("$md", index, span);
  }
  /** A 4-entry epoch-guarded CallDispatchSite for non-inlined method calls. */
  function callDispatchSite(span: Span): Expression {
    usesNativeScriptCalls = true;
    const index = callDispatchInitializers.length;
    callDispatchInitializers.push(
      runtimeCall("createCallDispatchSite", [], generated),
    );
    return slotField("$cd", index, span);
  }
  /** A shared epoch-guarded cache record for a static global-root member chain. */
  function globalChainCache(chainKey: string, span: Span): Expression {
    const existing = sharedGlobalChains.get(chainKey);
    if (existing !== undefined) return slotField("$gch", existing, span);
    const index = globalChainInitializers.length;
    globalChainInitializers.push(
      runtimeCall("createGlobalChainCache", [], generated),
    );
    sharedGlobalChains.set(chainKey, index);
    return slotField("$gch", index, span);
  }
  function globalChainAllowed(
    rootName: string,
    rootSpan: Span,
    props: readonly string[],
  ): string | undefined {
    if (
      dynamicBindings ||
      compactResults ||
      (entryKind !== "script" && entryKind !== "module") ||
      props.length === 0 ||
      props.length > 4
    )
      return undefined;
    if (localSlot(rootSpan) !== undefined) return undefined;
    if (fixedCellReferences.has(rootSpan.start)) return undefined;
    const gKey = String(rootSpan.start) + ":" + String(rootSpan.end);
    if (!globalIdentifierSites.has(gKey)) return undefined;
    let prefix = rootName;
    for (let i = 0; i < props.length; i++) {
      const prop = props[i];
      if (prop === undefined) return undefined;
      prefix = prefix + "." + prop;
      if (mutatedGlobalChains.has(prefix)) return undefined;
    }
    return prefix;
  }
  function watchedLiteralExpr(
    val: WatchedConstantValue,
    span: Span,
  ): Expression {
    if (val.kind === "number") return scalarNumber(val.value, span);
    if (val.kind === "boolean")
      return { ...at(span), kind: "boolean", value: val.value };
    if (val.kind === "string") return text(val.value, span);
    return { ...at(span), kind: "null" };
  }
  function watchedConstValid(span: Span): Expression {
    return scalarBinary(
      "===",
      member(id("$gce0", span), "constEpoch", span),
      member(
        member(id("$gce0", span), "constEpochRef", span),
        "propertyEpochTick",
        span,
      ),
      span,
    );
  }
  function watchedConstInvalid(span: Span): Expression {
    return scalarBinary(
      "!==",
      member(id("$gce0", span), "constEpoch", span),
      member(
        member(id("$gce0", span), "constEpochRef", span),
        "propertyEpochTick",
        span,
      ),
      span,
    );
  }
  function lookupWatchedVar(
    name: string,
    span: Span,
  ): WatchedConstantValue | undefined {
    if (
      watchedGlobalConstants === undefined ||
      span.start === suppressWatchedConstStart
    )
      return undefined;
    if (localSlot(span) !== undefined || fixedCellReferences.has(span.start))
      return undefined;
    const gKey = String(span.start) + ":" + String(span.end);
    if (!globalIdentifierSites.has(gKey)) return undefined;
    return watchedGlobalConstants.vars.get(name)?.value;
  }
  function lookupWatchedMember(
    rootName: string,
    rootSpan: Span,
    propName: string,
    memberSpan: Span,
  ): WatchedConstantValue | undefined {
    if (
      watchedGlobalConstants === undefined ||
      memberSpan.start === suppressWatchedConstStart
    )
      return undefined;
    if (
      localSlot(rootSpan) !== undefined ||
      fixedCellReferences.has(rootSpan.start)
    )
      return undefined;
    const gKey = String(rootSpan.start) + ":" + String(rootSpan.end);
    if (!globalIdentifierSites.has(gKey)) return undefined;
    return watchedGlobalConstants.namespaceProps.get(rootName + "." + propName)
      ?.value;
  }
  function lookupWatchedExpr(
    expr: Expression,
  ): WatchedConstantValue | undefined {
    if (watchedGlobalConstants === undefined) return undefined;
    const inner = ungroup(expr);
    if (inner.start === suppressWatchedConstStart) return undefined;
    if (inner.kind === "identifier") {
      return lookupWatchedVar(inner.name, inner);
    }
    if (inner.kind === "member" && !inner.optional && !inner.private) {
      const obj = ungroup(inner.object);
      if (obj.kind === "identifier") {
        return lookupWatchedMember(obj.name, obj, inner.property, inner);
      }
    }
    return undefined;
  }
  function emitWatchGlobalConstants(plan: WatchedGlobalConstantPlan): void {
    usesNativeScriptCalls = true;
    const total = plan.entries.length;
    for (let i = 0; i < total; i++) {
      const entry = plan.entries[i];
      if (entry === undefined) continue;
      statements.push({
        ...generated,
        kind: "expression",
        expression: call(
          "watchGlobalConstant",
          [
            id("$global", generated),
            text(entry.name, generated),
            watchedLiteralExpr(entry.value, generated),
            id("$gce0", generated),
            scalarNumber(total, generated),
            entry.kind === "namespace-prop"
              ? text(entry.property, generated)
              : id("undefined", generated),
          ],
          generated,
        ),
      });
    }
  }
  /** A site record for an object literal of static-key data definitions. */
  function objectLiteralSite(keys: readonly string[], span: Span): Expression {
    const sharedKey =
      span.start >= 0 && span.end > span.start
        ? String(span.start) + ":" + String(span.end) + ":" + keys.join(",")
        : undefined;
    if (sharedKey !== undefined) {
      const existing = sharedObjectLiteralSites.get(sharedKey);
      if (existing !== undefined) return slotField("$oc", existing, span);
    }
    const index = objectLiteralSiteInitializers.length;
    const names: Expression[] = [];
    for (const key of keys) names.push(text(key, generated));
    objectLiteralSiteInitializers.push(
      runtimeCall(
        "createObjectLiteralSite",
        [{ ...generated, kind: "array", elements: names }],
        generated,
      ),
    );
    if (sharedKey !== undefined) sharedObjectLiteralSites.set(sharedKey, index);
    return slotField("$oc", index, span);
  }
  /** A site's property cache; a method site (`o.m()`) caches the
   * receiver's own properties among its inherited entries. */
  let functionHoistedCaches: Map<number, string> | undefined = undefined;
  function propertyCacheRef(index: number, span: Span): Expression {
    const caches = functionHoistedCaches;
    if (caches !== undefined && enclosingLoopAssigned !== undefined) {
      let local = caches.get(index);
      if (local === undefined) {
        local = "$pcs" + String(index);
        caches.set(index, local);
      }
      return id(local, span);
    }
    return slotField("$pc", index, span);
  }
  function propertyCache(
    name: string,
    span: Span,
    method: boolean = false,
    isStore: boolean = false,
  ): Expression {
    const sharedKey =
      span.start >= 0 && span.end > span.start
        ? String(span.start) +
          ":" +
          String(span.end) +
          ":" +
          name +
          ":" +
          (method ? "1" : "0") +
          ":" +
          (isStore ? "1" : "0")
        : undefined;
    if (sharedKey !== undefined) {
      const existing = sharedPropertyCaches.get(sharedKey);
      if (existing !== undefined) return propertyCacheRef(existing, span);
    }
    const index = propertyCacheInitializers.length;
    propertyCacheInitializers.push(
      runtimeCall(
        "createScriptPropertyCache",
        [text(name), { ...at(generated), kind: "boolean", value: method }],
        generated,
      ),
    );
    if (sharedKey !== undefined) sharedPropertyCaches.set(sharedKey, index);
    return propertyCacheRef(index, span);
  }
  function withGlobalIdentifierCache(
    args: readonly Expression[],
    span: Span,
  ): readonly Expression[] {
    const key = String(span.start) + ":" + String(span.end);
    if (!globalIdentifierSites.has(key)) return args;
    const nameArg = args[1];
    const cacheKey =
      !dynamicBindings && nameArg !== undefined && nameArg.kind === "string"
        ? "name:" + nameArg.value
        : key;
    let index = globalIdentifierCaches.get(cacheKey);
    if (index === undefined) {
      index = globalCacheInitializers.length;
      globalIdentifierCaches.set(cacheKey, index);
      globalCacheInitializers.push(
        call("createGlobalIdentifierCache", [], generated),
      );
    }
    const extended = args.slice();
    if (
      (entryKind === "script" || entryKind === "indirect-eval") &&
      !dynamicBindings
    )
      extended[0] = id("$scope");
    else if (entryKind === "module" && !dynamicBindings)
      extended[0] = id("$globalScope");
    extended.push(slotField("$gc", index, span));
    return extended;
  }
  /** Direct eval code may run inside a caller's `with` body. Elsewhere, an
   * identifier callee without any `with` in its unit has an undefined this. */
  const identifierCalleesUnbased =
    entryKind !== "direct-eval" && !bound.value.containsWith;
  /** FunctionDeclarationInstantiation's arguments object is unobservable when
   * the binder found no `arguments` reference or direct eval for this function.
   * Lowering spans of generator/async methods start after modifiers such as
   * `static` (retained source text), so only the closing offset is compared:
   * distinct ordinary functions never share one (only arrows can, and arrows
   * never own an arguments object), and any coincidence only adds an object. */
  /** Functions whose own receiver is read: `this` or `super` in the function
   * or a nested arrow, found by the binder. Compared by closing offset like
   * observesArguments; a coincidence only keeps the receiver conversion. */
  const receiverObservers = new Set<number>();
  for (const reference of bound.value.receiverReferences) {
    if (reference === undefined) throw "RECEIVER_REFERENCE_INVARIANT";
    const owner = reference.owner;
    if (owner === undefined) continue;
    const fn = bound.value.functions[owner];
    if (fn === undefined) throw "RECEIVER_OWNER_INVARIANT";
    receiverObservers.add(fn.node.end);
  }
  // A direct eval can read `this`, and inside an arrow (or an arrow's
  // parameters) that is the enclosing function's receiver: the eval site's
  // owner is the arrow, so mark the function that owns its receiver.
  for (const site of directEvalOwners) {
    if (site === undefined) throw "DIRECT_EVAL_OWNER_INVARIANT";
    const owner = site.owner;
    if (owner === undefined) continue;
    for (const fn of bound.value.functions) {
      if (fn === undefined) throw "RECEIVER_OWNER_INVARIANT";
      if (fn.node.start !== owner.start || fn.node.end !== owner.end) continue;
      const receiverOwner = fn.receiver;
      if (receiverOwner === undefined) continue;
      const receiverFunction = bound.value.functions[receiverOwner];
      if (receiverFunction === undefined) throw "RECEIVER_OWNER_INVARIANT";
      receiverObservers.add(receiverFunction.node.end);
    }
  }
  function observesArguments(span: Span): boolean {
    for (const owner of argumentsOwners) {
      if (owner === undefined) throw "ARGUMENTS_OWNER_INVARIANT";
      if (owner.end === span.end) return true;
    }
    return false;
  }
  const moduleInstantiation: Statement[] = [],
    moduleFunctions: Expression[] = [],
    moduleFunctionNames: string[] = [];
  const statements: Statement[] = [];
  function appendStatements(
    target: Statement[],
    additions: readonly Statement[],
  ): void {
    for (const statement of additions) {
      if (statement === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
      target.push(statement);
    }
  }
  let serial = 0;
  // Names of const temporaries, and those declared `unknown` (general).
  const immutableTemporaries: Set<string> = new Set<string>(),
    generalTemporaries: Set<string> = new Set<string>();
  let usesAutoAccessors = false;
  let usesDecorators = false;
  // Set when a catch boundary emits rejectEngineAbort.
  let usesEngineAborts = false;
  const abort = {};
  let error: ScriptLoweringError | undefined;
  let scope: Expression = id("$scope");
  let variableScope: Expression =
    entryKind === "indirect-eval" && script.strict === false
      ? call("createGlobalScope", [id("$global")], generated)
      : entryKind === "direct-eval" && script.strict === false
        ? member(id("$site"), "variables")
        : id("$scope");
  let inFunction =
    entryKind === "direct-eval" && (directFlags & directEvalInFunction) !== 0;
  let tryDepth = 0;
  let withDepth = 0;
  let functionHasDirectEval = false;
  let catchRecords: Expression[] = [];
  let inheritedCatches: Expression =
    entryKind === "direct-eval"
      ? member(id("$site"), "catches")
      : id("undefined");
  let lexical: Expression =
    entryKind === "module"
      ? id("$environment")
      : entryKind === "indirect-eval" || entryKind === "direct-eval"
        ? id("$evalLexical")
        : member(id("$global"), "lexical");
  let receiver: Expression =
    entryKind === "module"
      ? id("undefined")
      : entryKind === "direct-eval"
        ? member(id("$site"), "thisValue")
        : member(id("$global"), "thisValue");
  let receiverIsOrdinary: boolean = false;
  let activeShapeGroups: ActiveShapeGroup[] = [];
  let thisShapeGroup: ActiveShapeGroup | undefined = undefined;
  let bindingShapeGroups = new Map<number, ActiveShapeGroup>();
  let enclosingLoopAssigned: ReadonlySet<number> | undefined = undefined;
  const scriptStrict = entryKind === "module" || script.strict !== false;
  let strict: boolean = scriptStrict;
  let home: Expression | undefined =
    entryKind === "direct-eval" && (directFlags & directEvalInMethod) !== 0
      ? id("$home")
      : undefined;
  let derivedContext: Expression | undefined =
    entryKind === "direct-eval" &&
    (directFlags & directEvalInDerivedConstructor) !== 0
      ? id("$derived")
      : undefined;
  let activeConstructor: Expression | undefined =
    derivedContext === undefined ? undefined : id("$activeFunction");
  let inClassFieldInitializer =
    entryKind === "direct-eval" &&
    (directFlags & directEvalInClassFieldInitializer) !== 0;
  let newTarget: Expression =
    entryKind === "direct-eval"
      ? member(id("$site"), "newTarget")
      : id("undefined");
  const privateScopes: { names: Map<string, Expression> }[] = [];
  const privateInherited =
    entryKind === "direct-eval" &&
    (directFlags & directEvalInPrivateEnvironment) !== 0;
  const inheritedPrivate: Expression = privateInherited
    ? id("$privateEnvironment")
    : id("undefined");
  const externalPrivate = new Map<string, Expression>();
  const templateSites: Statement[] = [];
  const specLoopHelpers: Statement[] = [];
  let functionDepth = 0;
  let suppressingNumericLoopSpec = false;
  let loopIntrinsics: Expression | undefined = undefined;
  let loopAgent: Expression | undefined = undefined;
  let loopIntrinsicFields = new Map<string, Expression>();
  let loopCollections = new Map<
    string,
    {
      readonly mapData: Expression | undefined;
      readonly setData: Expression | undefined;
    }
  >();
  let loopAtomicsViews = new Map<string, Expression>();
  let loopTypedArrayViews = new Map<
    string,
    {
      readonly f64: Expression;
      readonly u8: Expression;
      readonly i32: Expression;
    }
  >();
  let loopConstFixedCells = new Map<
    number,
    {
      readonly initialized: Expression;
      readonly value: Expression;
    }
  >();
  function copyIdentifier(expr: Expression, span: Span): Expression {
    if (expr.kind !== "identifier") throw "SCRIPT_IDENTIFIER_INVARIANT";
    return id(expr.name, span);
  }
  let tailEnds: ReadonlyMap<number, number> = new Map<number, number>();
  /** In a native entry's body, the parameter holding its materialized
   * argument list (undefined when called with actual operands). */
  let nativeListName: string | undefined = undefined;
  /** In a native entry whose `arguments` only feed `f.apply(x, arguments)`
   * (argumentsForwardingSites), how those calls forward its actuals. */
  let argumentsForwarding: ArgumentsForwarding | undefined = undefined;
  let usesTailCalls = false;
  let usesRegisterCalls = false;
  let usesWideRegisterCalls = false;
  let usesNativeScriptCalls: boolean = false;
  let usesIndexedWrites: boolean = false;
  let usesElementAccess: boolean = false;
  let usesIntrinsicCalls: boolean = false;
  let usesObjectLiterals: boolean = false;
  let usesSmallArrays = false;
  let usesNullishEquality = false;
  let excludesHTMLDDAObjects = false;
  let usesRelationalFallback = false;
  let usesUnaryFallback = false;
  let usesRegExpLiterals = false;
  let usesDirectAsync = false;
  let usesRegisterConstruct = false;
  let usesLooseEqualityFallback = false;
  let usesPrimitiveContracts = false;
  const hoistedSchemas = new Map<string, string>();
  const hoistedSchemaStatements: Statement[] = [];
  const hoistedNativeBodies: Statement[] = [];
  const directAsyncByName = new Map<string, DirectAsyncInline>();
  const directAsyncBySpan = new Map<number, DirectAsyncInline>();
  if (!compactResults) {
    const seenNames = new Set<string>();
    const dupNames = new Set<string>();
    for (const stmt of script.statements) {
      if (stmt !== undefined && stmt.kind === "function") {
        if (seenNames.has(stmt.name)) dupNames.add(stmt.name);
        seenNames.add(stmt.name);
      }
    }
    for (const stmt of script.statements) {
      if (
        stmt === undefined ||
        stmt.kind !== "function" ||
        !stmt.async ||
        stmt.generator ||
        stmt.returnType !== undefined ||
        stmt.parameters.length > 2 ||
        dupNames.has(stmt.name)
      )
        continue;
      const stmtBody = stmt.body;
      if (stmtBody.kind !== "block" || stmtBody.statements.length !== 1)
        continue;
      const only = stmtBody.statements[0];
      if (only === undefined || only.kind !== "return") continue;
      const retExpr = only.expression;
      const paramNames: string[] = [];
      const paramSet = new Set<string>();
      let paramsOk = true;
      for (const p of stmt.parameters) {
        if (
          p === undefined ||
          p.kind === "pattern-parameter" ||
          p.rest ||
          p.initializer !== undefined ||
          p.type !== undefined ||
          paramSet.has(p.name)
        ) {
          paramsOk = false;
          break;
        }
        paramNames.push(p.name);
        paramSet.add(p.name);
      }
      if (
        !paramsOk ||
        retExpr === undefined ||
        !isPureDirectAsyncExpr(retExpr, paramSet)
      )
        continue;
      const slotName = "$da" + String(directAsyncByName.size);
      const entry: DirectAsyncInline = {
        slotName,
        parameters: paramNames,
        expr: retExpr,
      };
      directAsyncByName.set(stmt.name, entry);
      directAsyncBySpan.set(stmt.start, entry);
      if (stmt.sourceStart !== undefined)
        directAsyncBySpan.set(stmt.sourceStart, entry);
      hoistedNativeBodies.push({
        ...generated,
        kind: "variable",
        mode: "let",
        exported: false,
        declarations: [
          {
            ...generated,
            name: slotName,
            type: named("unknown"),
            initializer: id("undefined", generated),
          },
        ],
      });
    }
  }
  function canHoistNativeBody(arrow: Expression): boolean {
    const declared = new Set<string>();
    const wrapper: Module = {
      start: 0,
      end: 0,
      imports: [],
      statements: [{ start: 0, end: 0, kind: "expression", expression: arrow }],
    };
    const addParameters = (params: readonly Parameter[]): void => {
      for (const param of params) {
        if (param !== undefined && param.kind !== "pattern-parameter")
          declared.add(param.name);
      }
    };
    rewriteModule(wrapper, {
      statement: (stmt: Statement): Statement => {
        if (stmt.kind === "variable") {
          for (const decl of stmt.declarations)
            if (
              decl !== undefined &&
              decl.kind !== "object-binding" &&
              decl.kind !== "array-binding"
            )
              declared.add(decl.name);
        } else if (stmt.kind === "function") {
          declared.add(stmt.name);
          addParameters(stmt.parameters);
        } else if (stmt.kind === "try") {
          const handler = stmt.handler;
          const binding = handler === undefined ? undefined : handler.binding;
          if (
            binding !== undefined &&
            binding.kind !== "object-binding" &&
            binding.kind !== "array-binding"
          )
            declared.add(binding.name);
        }
        return stmt;
      },
      expression: (expr: Expression): Expression => {
        if (expr.kind === "arrow") addParameters(expr.parameters);
        else if (expr.kind === "function-expression") {
          if (expr.name !== undefined) declared.add(expr.name);
          addParameters(expr.parameters);
        }
        return expr;
      },
    });
    let ok = true;
    rewriteModule(wrapper, {
      expression: (expr: Expression): Expression => {
        if (!ok) return expr;
        if (expr.kind === "this" || expr.kind === "super") {
          ok = false;
        } else if (expr.kind === "identifier") {
          const name = expr.name;
          if (
            name !== "$global" &&
            name !== "$errors" &&
            name.startsWith("$") &&
            !declared.has(name)
          ) {
            ok = false;
          }
        }
        return expr;
      },
    });
    return ok;
  }
  const sharedContractRules: Expression[] =
    contractPool !== undefined ? contractPool.rules : [];
  const sharedContractRuleKinds: string[] =
    contractPool !== undefined ? contractPool.ruleKinds : [];
  const sharedContractRuleKeys: Map<string, number> =
    contractPool !== undefined
      ? contractPool.ruleKeys
      : new Map<string, number>();
  const sharedContractUnionMembers: Map<number, number[]> =
    contractPool !== undefined
      ? contractPool.unionMembers
      : new Map<number, number[]>();
  let sharedContractUnknownId = -1;
  let usesProgramContractPool = false;
  let suspensionInput: string | undefined =
    entryKind === "module" ? "$moduleInput" : undefined;
  let moduleSuspends = false;
  let moduleContinuation: BlockStatement | undefined;
  let asyncGeneratorBody = false;
  let yieldContract = 0;
  /** Checks a value the current function returns against its declared result
   * type; undefined when nothing is checked in place. */
  let activeResultCheck:
    ((value: Expression, span: Span) => Expression) | undefined;
  let disposalScope: Expression | undefined;
  let usesDirectEval = false;
  let usesImportCall = false;
  let usesImportMeta = false;
  let usesDisposal = false;
  let usesAsyncDisposal = false;
  const annexCopies = bound.value.annexFunctionCopies ?? [];
  const annexAdmissions = new Map<string, Expression>();
  let annexVariableRecord: Expression | undefined;
  function at(node: Span): Span {
    return { start: node.start, end: node.end };
  }
  function finishOutput(
    moduleOutput: Module,
    goal: string,
  ): ScriptLoweringResult {
    try {
      // Generated references often share spans. Fresh per-occurrence hashes keep
      // identity-based binding and import-renaming indexes from clustering them.
      return { ok: true, value: rewriteModule(moduleOutput, { hashes: true }) };
    } catch (caught) {
      if (caught !== "syntax rewrite nesting limit exceeded") throw caught;
      return {
        ok: false,
        error: {
          ...at(script),
          code: "LIMIT",
          message:
            "generated " + goal + " syntax exceeds the supported nesting limit",
        },
      };
    }
  }
  function fail(node: Span, message: string): never {
    error = { start: node.start, end: node.end, code: "UNSUPPORTED", message };
    throw abort;
  }
  function id(name: string, span: Span = generated): Expression {
    return { ...at(span), kind: "identifier", name };
  }
  function scriptIdentity(): Expression {
    if (entryKind === "module") {
      // Module callbacks and source functions already run under their defining
      // context. Capture it after argument evaluation, as for the existing site.
      const context = temporary(
        member(member(id("$errors"), "agent"), "activeContext"),
      );
      statements.push({
        ...generated,
        kind: "if",
        test: {
          ...generated,
          kind: "binary",
          operator: "===",
          left: context,
          right: id("undefined"),
        },
        consequent: {
          ...generated,
          kind: "throw",
          expression: call(
            "rejectUnsupportedExecution",
            [id("$errors")],
            generated,
          ),
        },
        alternate: undefined,
      });
      return member(context, "scriptOrModule");
    }
    return entryKind === "script"
      ? id("$script")
      : entryKind === "direct-eval"
        ? member(id("$site"), "scriptOrModule")
        : member(id("$script"), "hostDefined");
  }
  function text(value: string, span: Span = generated): Expression {
    return { ...at(span), kind: "string", value };
  }
  function named(name: string): TypeNode {
    return { ...generated, kind: "named", name };
  }
  function instantiation(name: string): readonly TypeNode[] {
    return scriptRuntimeTypeArguments(name).map((argument) => named(argument));
  }
  function member(
    object: Expression,
    property: string,
    span: Span = generated,
  ): Expression {
    return { ...at(span), kind: "member", object, property };
  }
  function optionalMember(
    object: Expression,
    property: string,
    span: Span,
  ): Expression {
    return { ...at(span), kind: "member", object, property, optional: true };
  }
  function call(
    name: string,
    args: readonly Expression[],
    span: Span,
  ): Expression {
    return {
      ...at(span),
      kind: "call",
      callee: id(name, span),
      arguments: args,
      typeArguments: instantiation(name),
    };
  }
  function object(
    names: readonly string[],
    values: readonly Expression[],
    span: Span,
  ): Expression {
    return {
      ...at(span),
      kind: "object",
      properties: names.map((name, i) => {
        const value = values[i];
        if (value === undefined) throw "SCRIPT_PROPERTY_INVARIANT";
        return { ...at(span), name, value, shorthand: false };
      }),
    };
  }
  function objectRuntime(
    name: string,
    args: readonly Expression[],
    span: Span,
  ): Expression {
    const arguments_ = args.slice();
    arguments_.push(
      name === "looselyEqual" ||
        name === "objectValueHasProperty" ||
        name === "instanceOfValue"
        ? id("$errors")
        : member(id("$global"), "object", span),
    );
    return runtimeCall(name, arguments_, span);
  }
  function runtimeCall(
    name: string,
    args: readonly Expression[],
    span: Span,
  ): Expression {
    return {
      ...at(span),
      kind: "call",
      callee: id(name, span),
      arguments: args,
      typeArguments: instantiation(name),
    };
  }
  function numericCallAt(span: Span): NumericCallSite | undefined {
    if (numericCalls === undefined) return undefined;
    for (const site of numericCalls)
      if (
        site !== undefined &&
        site.start === span.start &&
        site.end === span.end
      )
        return site;
    return undefined;
  }
  function expression(value: Expression): void {
    statements.push({ ...at(value), kind: "expression", expression: value });
  }
  function temporary(
    value: Expression,
    general: boolean = false,
    mutable: boolean = false,
    annotation: TypeNode | undefined = undefined,
    capture: "reference" | "value" | undefined = undefined,
  ): Expression {
    if (compactResults && !mutable && annotation === undefined) {
      // Runtime-compiled entries never name a scalar literal or a copy of an
      // immutable temporary: each named temporary is a frame slot, which
      // made large entries' frames and code grow with every operation.
      // String literals stay named: shared entries abstract exactly those
      // constants into per-parse literal tables (abstractScriptLiterals).
      if (
        value.kind === "number" ||
        value.kind === "boolean" ||
        value.kind === "null" ||
        (value.kind === "identifier" &&
          (value.name === "undefined" ||
            (immutableTemporaries.has(value.name) &&
              (!general || generalTemporaries.has(value.name)))))
      )
        return value;
    }
    const name = "$value" + serial++;
    if (!mutable) {
      immutableTemporaries.add(name);
      if (general) generalTemporaries.add(name);
    }
    statements.push({
      ...at(value),
      kind: "variable",
      mode: mutable ? "let" : "const",
      exported: false,
      declarations: [
        {
          ...at(value),
          name,
          type: general ? named("unknown") : annotation,
          initializer: value,
          ...(capture === undefined ? {} : { capture }),
        },
      ],
    });
    return id(name, value);
  }
  /** An uninitialized mutable `unknown` temporary, used when every branch of
   * an immediately following `if`/`else` assigns it before any read. */
  function uninitializedGeneralTemporary(span: Span): Expression {
    const name = "$value" + serial++;
    statements.push({
      ...at(span),
      kind: "variable",
      mode: "let",
      exported: false,
      declarations: [
        {
          ...at(span),
          name,
          type: named("unknown"),
          initializer: undefined,
        },
      ],
    });
    return id(name, span);
  }
  function resetCompletion(
    span: Span,
    result: Expression = id("undefined"),
  ): void {
    expression({
      ...at(span),
      kind: "assignment",
      target: id("$completion"),
      value: result,
    });
  }
  function check(
    error: Expression,
    span: Span,
    message: string | undefined = undefined,
  ): void {
    const errorArgs: Expression[] =
      message === undefined
        ? [id("$errors"), error]
        : [id("$errors"), error, text(message, span)];
    if (compactResults) {
      // One out-of-line call: inlining both string checks at every result
      // multiplies native entry size (see throwIfRuntimeError).
      expression({
        ...at(span),
        kind: "call",
        callee: id("throwIfRuntimeError", span),
        arguments: errorArgs,
        typeArguments: [],
      });
      return;
    }
    statements.push({
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "===",
        left: error,
        right: text("unsupported", span),
      },
      consequent: {
        ...at(span),
        kind: "expression",
        expression: {
          ...at(span),
          kind: "call",
          callee: id("rejectUnsupportedExecution"),
          arguments: [id("$errors")],
          typeArguments: [],
        },
      },
      alternate: undefined,
    });
    statements.push({
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "!==",
        left: error,
        right: text("none", span),
      },
      consequent: {
        ...at(span),
        kind: "throw",
        expression: {
          ...at(span),
          kind: "call",
          callee: id("createRuntimeError", span),
          arguments: errorArgs,
          typeArguments: [],
        },
      },
      alternate: undefined,
    });
  }
  // Capture every emitted operand effect, including reference-error returns,
  // inside the selected arm. Nested branches use the same statement builder.
  function branchValue(
    target: Expression,
    operand: Expression,
    inferredName: Expression | undefined = undefined,
  ): BlockStatement {
    const start = statements.length;
    const evaluated = value(operand, inferredName);
    expression({
      ...at(operand),
      kind: "assignment",
      target,
      value: evaluated,
    });
    return {
      ...at(operand),
      kind: "block",
      statements: statements.splice(start),
    };
  }
  function reference(name: string, span: Span): Expression {
    return temporary(
      call(
        "resolveBinding",
        withGlobalIdentifierCache(
          [
            scope,
            text(name, span),
            { ...at(span), kind: "boolean", value: strict },
          ],
          span,
        ),
        span,
      ),
    );
  }
  function write(target: Expression, value: Expression, span: Span): void {
    if (hasBindingContract(span)) {
      const assigned = temporary(value, true);
      // PutValue checks the binding's initialization after evaluating the RHS.
      expression(read(target, span));
      value = bindingWriteValue(assigned, span);
    }
    checkedRuntimeCompletion("putBindingReference", [target, value], span);
  }
  function hasBindingContract(span: Span): boolean {
    const declaration = bindingWrites.get(span.start) ?? span.start;
    if (bindingContracts.has(declaration)) return true;
    const type = bindingRecordContracts.get(declaration);
    return (
      type !== undefined &&
      (contract(type) !== 0 ||
        buildValueContractSchema(type, span, false) !== undefined)
    );
  }
  function isDeeplyFreshValue(
    expr: Expression | undefined,
    depth: number,
  ): boolean {
    if (depth > 8) return false;
    let cur = expr;
    while (cur !== undefined) {
      if (cur.kind === "group" || cur.kind === "satisfies") {
        cur = cur.expression;
        continue;
      }
      break;
    }
    if (cur === undefined) return true;
    switch (cur.kind) {
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "bigint":
        return true;
      case "identifier":
        return cur.name === "undefined";
      case "unary":
        return (
          (cur.operator === "-" ||
            cur.operator === "+" ||
            cur.operator === "!" ||
            cur.operator === "~" ||
            cur.operator === "void") &&
          isDeeplyFreshValue(cur.operand, depth + 1)
        );
      case "object": {
        for (const prop of cur.properties) {
          if (prop === undefined) continue;
          if (prop.kind !== "property" || prop.accessor !== undefined)
            return false;
          if (!isDeeplyFreshValue(prop.value, depth + 1)) return false;
        }
        return true;
      }
      case "array": {
        for (const el of cur.elements) {
          if (el === undefined) continue;
          if (el.kind === "spread") return false;
          if (!isDeeplyFreshValue(el, depth + 1)) return false;
        }
        return true;
      }
      case "new": {
        const callee = cur.callee;
        if (
          callee.kind !== "identifier" ||
          (callee.name !== "Map" && callee.name !== "Set")
        )
          return false;
        for (const arg of cur.arguments) {
          if (arg === undefined || arg.kind === "spread") return false;
          if (!isDeeplyFreshValue(arg, depth + 1)) return false;
        }
        return true;
      }
      default:
        return false;
    }
  }
  function isFreshBindingAllocation(expr: Expression | undefined): boolean {
    let cur = expr;
    while (cur !== undefined) {
      if (cur.kind === "group" || cur.kind === "satisfies") {
        cur = cur.expression;
        continue;
      }
      break;
    }
    if (cur === undefined) return false;
    if (cur.kind === "object" || cur.kind === "array" || cur.kind === "new")
      return isDeeplyFreshValue(cur, 0);
    return false;
  }
  function bindingWriteValue(
    assigned: Expression,
    span: Span,
    freshAllocation: boolean = false,
  ): Expression {
    const declaration = bindingWrites.get(span.start) ?? span.start;
    const mask = bindingContracts.get(declaration);
    if (mask !== undefined) return checkedContract(assigned, mask, span);
    const type = bindingRecordContracts.get(declaration);
    if (type === undefined) return assigned;
    const dynamicMask = contract(type);
    if (dynamicMask !== 0) return checkedContract(assigned, dynamicMask, span);
    return (
      recordContract(assigned, type, span, true, freshAllocation) ?? assigned
    );
  }
  function read(
    target: Expression,
    span: Span,
    forTypeof: boolean = false,
  ): Expression {
    if (!forTypeof)
      return checkedRuntimeValue("getBindingReference", [target], span);
    const result = temporary(
      call(
        forTypeof ? "getBindingReferenceForTypeof" : "getBindingReference",
        [target],
        span,
      ),
    );
    check(member(result, "error", span), span);
    return member(result, "value", span);
  }
  /** An identifier read whose reference is not needed afterwards. Resolution
   * and GetValue are adjacent, so every entry fuses them into one call, which
   * reads declarative bindings without allocating a reference or result. */
  function identifierValue(
    name: string,
    span: Span,
    forTypeof: boolean = false,
  ): Expression {
    if (undefinedReads.has(span.start)) return id("undefined", span);
    const local = localSlot(span);
    if (local !== undefined) {
      checkSlotInitialized(span);
      const scalarBinding = localBindingReferences.get(span.start);
      const so =
        scalarBinding !== undefined
          ? scalarObjectSlots.get(scalarBinding)
          : undefined;
      if (so !== undefined) emitMaterializeScalarObject(so, span);
      return temporary({ ...local, ...at(span) }, true);
    }
    const fixedBinding = fixedCellReferences.get(span.start);
    if (fixedBinding !== undefined) {
      const hoisted = loopConstFixedCells.get(fixedBinding);
      if (hoisted !== undefined) {
        checkBindingInitialized(
          copyIdentifier(hoisted.initialized, span),
          span,
          name,
        );
        return copyIdentifier(hoisted.value, span);
      }
      const cell = fixedCell(fixedBinding, span);
      checkBindingInitialized(member(cell, "initialized", span), span, name);
      return temporary(member(cell, "value", span), true);
    }
    const watchedStandalone =
      !forTypeof && !compactResults ? lookupWatchedVar(name, span) : undefined;
    if (watchedStandalone !== undefined) {
      const resName = "$wcv" + serial++;
      statements.push({
        ...at(span),
        kind: "variable",
        mode: "let",
        exported: false,
        declarations: [
          {
            ...at(span),
            name: resName,
            type: named("unknown"),
            initializer: id("undefined", span),
          },
        ],
      });
      const fastStmts = nestedStatements(() => {
        statements.push(
          assignTo(resName, watchedLiteralExpr(watchedStandalone, span), span),
        );
      });
      const slowStmts = nestedStatements(() => {
        const prevSup = suppressWatchedConstStart;
        suppressWatchedConstStart = span.start;
        const slowVal = identifierValue(name, span, forTypeof);
        suppressWatchedConstStart = prevSup;
        statements.push(assignTo(resName, slowVal, span));
      });
      statements.push({
        ...at(span),
        kind: "if",
        test: watchedConstValid(span),
        consequent: block(fastStmts, span),
        alternate: block(slowStmts, span),
      });
      return id(resName, span);
    }
    const args = withGlobalIdentifierCache(
      [
        scope,
        text(name, span),
        { ...at(span), kind: "boolean", value: strict },
        id("$errors"),
        { ...at(span), kind: "boolean", value: forTypeof },
      ],
      span,
    );
    const lookup = call("getIdentifierValue", args, span);
    const start = args[0],
      cache = args[5];
    // Runtime-compiled entries keep one fused lookup per site.
    if (start === undefined || cache === undefined || compactResults)
      return temporary(lookup);
    // A warm cached global binding reads its cell inline.
    const cell = temporary(
      !dynamicBindings &&
        (entryKind === "script" ||
          entryKind === "indirect-eval" ||
          entryKind === "module")
        ? call("cachedDirectGlobalIdentifierCell", [cache], span)
        : call("cachedGlobalIdentifierCell", [start, cache], span),
    );
    return temporary(
      scalarBranch(
        scalarBinary("!==", cell, id("undefined", span), span),
        member(cell, "value", span),
        lookup,
        span,
      ),
      true,
    );
  }
  function localSlot(
    span: Span,
    forWrite: boolean = false,
  ): Expression | undefined {
    const binding = localBindingReferences.get(span.start);
    const kind =
      binding === undefined ? undefined : boundBindings[binding]?.kind;
    if (
      binding === undefined ||
      (forWrite &&
        kind !== "let" &&
        kind !== "parameter" &&
        kind !== "var" &&
        kind !== "function" &&
        !frameLexicals.has(binding))
    )
      return undefined;
    return localSlots.get(binding);
  }
  function checkSlotInitialized(span: Span): void {
    const binding = localBindingReferences.get(span.start);
    if (binding === undefined) return;
    const initialized = slotInitialization.get(binding);
    if (initialized === undefined) return;
    const entry = boundBindings[binding];
    checkBindingInitialized(
      initialized,
      span,
      entry === undefined ? undefined : entry.name,
    );
  }
  function fixedCellTable(): Statement[] {
    if (fixedCellNames.length === 0) return [];
    const type: TypeNode = {
      ...generated,
      kind: "named",
      name: "Binding",
      arguments: instantiation("Binding"),
    };
    const placeholder: Statement = {
      ...generated,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          ...generated,
          name: "$fixedCellPlaceholder",
          type,
          initializer: {
            ...generated,
            kind: "object",
            properties: [
              {
                ...generated,
                name: "value",
                value: id("undefined"),
                shorthand: false,
              },
              {
                ...generated,
                name: "initialized",
                value: { ...generated, kind: "boolean", value: false },
                shorthand: false,
              },
              {
                ...generated,
                name: "mutable",
                value: { ...generated, kind: "boolean", value: false },
                shorthand: false,
              },
              {
                ...generated,
                name: "strict",
                value: { ...generated, kind: "boolean", value: true },
                shorthand: false,
              },
              {
                ...generated,
                name: "deletable",
                value: { ...generated, kind: "boolean", value: false },
                shorthand: false,
              },
            ],
          },
        },
      ],
    };
    const initializers: Expression[] = [];
    for (let i = 0; i < fixedCellNames.length; i++)
      initializers.push(id("$fixedCellPlaceholder"));
    const statements: Statement[] = [placeholder];
    for (const stmt of slotTable("$fixedCells", initializers, type)) {
      if (stmt !== undefined) statements.push(stmt);
    }
    return statements;
  }
  // Copy cell identities after declaration instantiation, including aliases
  // established by module linking. The values and TDZ remain live.
  function loadFixedCells(environment: Expression): Statement[] {
    const initializeCells: Statement[] = [];
    for (let index = 0; index < fixedCellNames.length; index++) {
      const name = fixedCellNames[index];
      if (name === undefined) throw "FIXED_BINDING_CELL_INVARIANT";
      const variable = "$cell" + serial++;
      const cell = id(variable);
      initializeCells.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: variable,
            type: undefined,
            initializer: call(
              "findBinding",
              [environment, text(name)],
              generated,
            ),
          },
        ],
      });
      initializeCells.push(requireFixedCell(cell, generated));
      initializeCells.push({
        ...generated,
        kind: "expression",
        expression: {
          ...generated,
          kind: "assignment",
          target: slotField("$fixedCells", index, generated),
          value: cell,
        },
      });
    }
    return initializeCells;
  }
  function fixedCell(binding: number, span: Span): Expression {
    const index = fixedCellIndices.get(binding);
    if (index === undefined) throw "FIXED_BINDING_CELL_INVARIANT";
    return temporary(slotField("$fixedCells", index, span));
  }
  function requireFixedCell(cell: Expression, span: Span): Statement {
    return {
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "===",
        left: cell,
        right: id("undefined", span),
      },
      consequent: {
        ...at(span),
        kind: "throw",
        expression: text("FIXED_BINDING_CELL_INVARIANT", span),
      },
      alternate: undefined,
    };
  }
  function checkBindingInitialized(
    initialized: Expression,
    span: Span,
    name: string | undefined = undefined,
  ): void {
    const args: Expression[] =
      name === undefined
        ? [id("$errors"), text("reference", span)]
        : [
            id("$errors"),
            text("reference", span),
            text("Cannot access '" + name + "' before initialization", span),
          ];
    statements.push({
      ...at(span),
      kind: "if",
      test: { ...at(span), kind: "unary", operator: "!", operand: initialized },
      consequent: {
        ...at(span),
        kind: "throw",
        expression: call("createRuntimeError", args, span),
      },
      alternate: undefined,
    });
  }
  function groupedSlotIndexExpr(
    sg: ActiveShapeGroup,
    keyIndex: number,
    span: Span,
  ): Expression {
    if (sg.exactOrder) return scalarNumber(keyIndex, span);
    return keyIndex === 0
      ? scalarBinary("&", id(sg.slotsVar, span), scalarNumber(7, span), span)
      : scalarBinary(
          "&",
          scalarBinary(
            ">>>",
            id(sg.slotsVar, span),
            scalarNumber(keyIndex * 4, span),
            span,
          ),
          scalarNumber(7, span),
          span,
        );
  }
  function storeSlot(target: Expression, value: Expression, span: Span): void {
    expression({ ...at(span), kind: "assignment", target, value });
  }
  function reserveLexicalSlots(children: readonly Statement[]): number[] {
    const lexicalSlots: number[] = [];
    for (const child of children) {
      if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
      const fn = statementFunctionDeclaration(child);
      const blockBinding =
        fn === undefined ? undefined : blockFunctions.get(fn);
      if (blockBinding !== undefined) {
        lexicalSlots.push(blockBinding);
        reserveLexicalSlot(blockBinding, child, false);
        continue;
      }
      if (child.kind === "class") {
        const binding = localBindingDeclarations.get(child.start);
        if (binding !== undefined) {
          lexicalSlots.push(binding);
          reserveLexicalSlot(binding, child, true);
        }
        continue;
      }
      if (
        child.kind !== "variable" ||
        child.mode === "var" ||
        child.disposal !== undefined
      )
        continue;
      for (const declaration of child.declarations) {
        if (declaration === undefined) throw "SCRIPT_DECLARATION_INVARIANT";
        reservePatternSlots(declaration, lexicalSlots);
      }
    }
    return lexicalSlots;
  }
  function reservePatternSlots(
    declaration: VariableBinding,
    slots: number[],
  ): void {
    // Every initialization and assignment of a slot applies its declared
    // type (bindingWriteValue), so annotated bindings need no record.
    for (const identifier of bindingIdentifiers(declaration)) {
      if (identifier === undefined) throw "SCRIPT_BINDING_INVARIANT";
      const binding = localBindingDeclarations.get(identifier.start);
      if (binding === undefined) continue;
      slots.push(binding);
      reserveLexicalSlot(binding, identifier, true);
    }
  }
  function reserveLexicalSlot(
    binding: number,
    span: Span,
    hasTDZ: boolean,
  ): Expression {
    const slot = temporary(id("undefined", span), true, true);
    frameLexicals.add(binding);
    localSlots.set(binding, slot);
    if (hasTDZ)
      slotInitialization.set(
        binding,
        temporary(
          { ...at(span), kind: "boolean", value: false },
          false,
          true,
          undefined,
          "reference",
        ),
      );
    return slot;
  }
  function frameLexicalBinding(span: Span): number | undefined {
    const binding = localBindingDeclarations.get(span.start);
    return binding !== undefined && frameLexicals.has(binding)
      ? binding
      : undefined;
  }
  function initializeLexicalSlot(value: Expression, span: Span): boolean {
    const binding = frameLexicalBinding(span);
    if (binding === undefined) return false;
    initializeKnownLexical(binding, value, span);
    return true;
  }
  function initializeKnownLexical(
    binding: number,
    value: Expression,
    span: Span,
  ): void {
    const target = localSlots.get(binding);
    if (target === undefined) throw "SCRIPT_LEXICAL_SLOT_INVARIANT";
    const initialized = slotInitialization.get(binding);
    storeSlot(target, value, span);
    if (initialized !== undefined)
      storeSlot(
        initialized,
        { ...at(span), kind: "boolean", value: true },
        span,
      );
  }
  /** The original scope handles TDZ and declaration initialization. Only
   * initialized bindings invisible to closures and dynamic lookup get slots. */
  function localizeInitialized(node: Statement, initialized: number[]): void {
    if (node.kind === "class") {
      const binding = frameLexicalBinding(node);
      if (binding !== undefined) finalizeLexicalSlot(binding);
      return;
    }
    if (
      node.kind !== "variable" ||
      node.mode === "var" ||
      node.disposal !== undefined
    )
      return;
    for (const declaration of node.declarations) {
      if (declaration === undefined) throw "SCRIPT_BINDING_INVARIANT";
      if (
        declaration.kind === "object-binding" ||
        declaration.kind === "array-binding"
      ) {
        for (const identifier of bindingIdentifiers(declaration)) {
          if (identifier === undefined) throw "SCRIPT_BINDING_INVARIANT";
          const binding = frameLexicalBinding(identifier);
          if (binding !== undefined) finalizeLexicalSlot(binding);
        }
        continue;
      }
      const contracted = hasBindingContract(declaration);
      const binding = localBindingDeclarations.get(declaration.start);
      if (binding === undefined) continue;
      const frameSlot = localSlots.get(binding);
      let slot: Expression;
      if (frameSlot === undefined) {
        if (contracted) continue;
        if (capturedBindings.has(binding)) continue;
        const initial = temporary(
          call(
            "getBindingValue",
            [lexical, text(declaration.name, declaration)],
            declaration,
          ),
        );
        check(member(initial, "error", declaration), declaration);
        slot = temporary(
          member(initial, "value", declaration),
          true,
          node.mode === "let",
        );
        initialized.push(binding);
      } else slot = finalizeLexicalSlot(binding);
      localSlots.set(binding, slot);
      if (contracted) continue;
      const implementation = numericLeaf(declaration.initializer);
      if (implementation !== undefined) {
        const mutable = node.mode === "let";
        numericLeaves.set(binding, {
          witness: mutable ? temporary(slot, true) : slot,
          implementation: temporary(implementation),
          arity: implementation.parameters.length,
          mutable,
        });
      }
    }
  }
  function finalizeLexicalSlot(binding: number): Expression {
    const current = localSlots.get(binding);
    if (current === undefined) throw "SCRIPT_LEXICAL_SLOT_INVARIANT";
    // Earlier closures retain their checked cell. Later closures can copy
    // an initialized value when no source write can change it.
    const finalized =
      writtenSlots.has(binding) || scalarObjectSlots.has(binding)
        ? current
        : temporary(current, true, false, undefined, "value");
    localSlots.set(binding, finalized);
    slotInitialization.delete(binding);
    return finalized;
  }
  function releaseLocalSlots(initialized: readonly number[]): void {
    for (const binding of initialized) {
      if (binding === undefined) throw "SCRIPT_BINDING_INVARIANT";
      localSlots.delete(binding);
      scalarArraySlots.delete(binding);
      scalarObjectSlots.delete(binding);
      frameLexicals.delete(binding);
      slotInitialization.delete(binding);
      numericLeaves.delete(binding);
    }
  }
  function numericLeaf(
    initializer: Expression | undefined,
    outer: ReadonlyMap<string, NumericBinding> | undefined = undefined,
  ): (Expression & { readonly kind: "arrow" }) | undefined {
    if (initializer === undefined) return undefined;
    let node = initializer;
    while (node.kind === "group") node = node.expression;
    if (node.kind !== "arrow" && node.kind !== "function-expression")
      return undefined;
    if (
      node.async ||
      node.returnType !== undefined ||
      typeParameterCount(node.typeParameters) !== 0 ||
      (node.kind === "function-expression" &&
        (node.generator ||
          node.receiver !== undefined ||
          node.name !== undefined))
    )
      return undefined;
    let returned: Expression | undefined;
    const body = node.body;
    if (body.kind !== "block") returned = body;
    else if (body.statements.length === 1) {
      const statement = body.statements[0];
      if (statement?.kind === "return") returned = statement.expression;
    }
    const result = returned;
    if (result === undefined) return undefined;
    const bindings = new Map<string, NumericBinding>();
    const parameters = numericParameters(node.parameters, bindings);
    if (parameters === undefined) return undefined;
    if (outer !== undefined)
      for (const [name, binding] of outer)
        if (
          !bindings.has(name) &&
          (node.kind === "arrow" || name !== "arguments")
        )
          bindings.set(name, binding);
    if (
      !numericLeafExpression(result, bindings) ||
      collectTailCalls(body, { strict: true }).size !== 0
    )
      return undefined;
    return {
      ...at(node),
      kind: "arrow",
      parameters,
      returnType: named("number"),
      body: result,
    };
  }
  function numericParameters(
    source: readonly Parameter[],
    bindings: Map<string, NumericBinding>,
  ): Parameter[] | undefined {
    const parameters: Parameter[] = [];
    for (const parameter of source) {
      if (
        parameter === undefined ||
        parameter.kind === "pattern-parameter" ||
        parameter.type !== undefined ||
        parameter.optional ||
        parameter.initializer !== undefined ||
        parameter.rest ||
        bindings.has(parameter.name)
      )
        return undefined;
      bindings.set(parameter.name, "mutable");
      parameters.push({ ...parameter, type: named("number") });
    }
    return parameters;
  }
  function numericWrite(
    node: Expression,
    bindings: ReadonlyMap<string, NumericBinding>,
  ): boolean {
    if (
      node.kind !== "update" &&
      node.kind !== "assignment" &&
      node.kind !== "compound"
    )
      return false;
    const target = node.target;
    if (
      !(
        target.kind === "identifier" && bindings.get(target.name) === "mutable"
      ) &&
      !numericMember(target, bindings)
    )
      return false;
    if (node.kind === "update") return true;
    if (
      node.kind === "compound" &&
      node.operator !== "+" &&
      node.operator !== "-" &&
      node.operator !== "*" &&
      node.operator !== "/"
    )
      return false;
    return numericLeafExpression(node.value, bindings);
  }
  /** Infer a record layout only for fresh, nonescaping literals whose fields
   * remain numeric and whose methods can only observe that fixed receiver. */
  function numericObjectLiteral(
    node: Expression & { readonly kind: "object" },
    outer: ReadonlyMap<string, NumericBinding>,
  ):
    | { readonly value: Expression; readonly binding: NumericRecord }
    | undefined {
    const seen = new Set<string>();
    const fields = new Set<string>();
    const methods = new Map<string, number>();
    const properties: PropertySignature[] = [];
    for (const property of node.properties) {
      if (
        property === undefined ||
        property.kind === "spread" ||
        property.keyExpression !== undefined ||
        property.prototypeSetter ||
        property.accessor !== undefined ||
        seen.has(property.name)
      )
        return undefined;
      seen.add(property.name);
      if (property.method) continue;
      if (!numericLeafExpression(property.value, outer)) return undefined;
      fields.add(property.name);
      properties.push({
        ...at(property),
        name: property.name,
        type: named("number"),
        readonly: false,
      });
    }
    const receiverType: TypeNode = { ...at(node), kind: "object", properties };
    const typedProperties: ObjectProperty[] = [];
    for (const property of node.properties) {
      if (property === undefined || property.kind === "spread")
        throw "SCRIPT_NUMERIC_RECORD_PROPERTY_INVARIANT";
      if (!property.method) {
        typedProperties.push(property);
        continue;
      }
      const method = property.value;
      if (method.kind !== "function-expression") return undefined;
      if (
        method.generator ||
        method.async ||
        method.returnType !== undefined ||
        typeParameterCount(method.typeParameters) !== 0
      )
        return undefined;
      const bindings = new Map<string, NumericBinding>();
      const parameters = numericParameters(method.parameters, bindings);
      if (parameters === undefined) return undefined;
      for (const [name, binding] of outer)
        if (name !== "arguments" && !bindings.has(name))
          bindings.set(name, binding);
      const receiver = "\0numericReceiver";
      bindings.set(receiver, {
        kind: "numeric-record",
        fields,
        methods: new Map<string, number>(),
      });
      const checked = rewriteModule(
        { ...at(method), imports: [], statements: [method.body] },
        {
          expression: (value, _original) =>
            value.kind === "this" ? id(receiver, value) : value,
        },
      ).statements[0];
      const statements = method.body.statements;
      if (
        checked === undefined ||
        statements[statements.length - 1]?.kind !== "return" ||
        !numericReturnTree(checked, bindings) ||
        collectTailCalls(method.body, { strict: true }).size !== 0
      )
        return undefined;
      methods.set(property.name, parameters.length);
      typedProperties.push({
        ...property,
        value: {
          ...method,
          receiver: receiverType,
          parameters,
          returnType: named("number"),
        },
      });
    }
    return {
      value: { ...node, properties: typedProperties },
      binding: { kind: "numeric-record", fields, methods },
    };
  }
  function numericDeclarations(
    node: Statement,
    bindings: Map<string, NumericBinding>,
  ): Statement | undefined {
    if (
      node.kind !== "variable" ||
      node.mode === "var" ||
      node.disposal !== undefined
    )
      return undefined;
    const declarations: VariableBinding[] = [];
    for (const declaration of node.declarations) {
      if (
        declaration === undefined ||
        declaration.kind === "array-binding" ||
        declaration.kind === "object-binding" ||
        declaration.type !== undefined ||
        bindings.has(declaration.name)
      )
        return undefined;
      const initial = declaration.initializer;
      if (initial === undefined) return undefined;
      if (node.mode === "const" && numericString(initial, bindings)) {
        bindings.set(declaration.name, "string");
        declarations.push({ ...declaration, type: named("string") });
        continue;
      }
      if (
        node.mode === "const" &&
        initial.kind === "call" &&
        !initial.optional
      ) {
        const callee = initial.callee;
        const factory =
          callee.kind === "identifier" ? bindings.get(callee.name) : undefined;
        if (
          typeof factory === "object" &&
          factory.kind === "numeric-factory" &&
          initial.arguments.length === factory.arguments &&
          initial.arguments.every(
            (item) =>
              item !== undefined && numericLeafExpression(item, bindings),
          )
        ) {
          bindings.set(declaration.name, factory.closureArguments);
          declarations.push(declaration);
          continue;
        }
      }
      if (node.mode === "const" && initial.kind === "array") {
        if (
          !initial.elements.every(
            (item) =>
              item !== undefined && numericLeafExpression(item, bindings),
          )
        )
          return undefined;
        bindings.set(declaration.name, {
          kind: "numeric-array",
          length: initial.elements.length,
        });
        declarations.push({
          ...declaration,
          type: { ...at(initial), kind: "array", element: named("number") },
        });
        continue;
      }
      if (node.mode === "const" && initial.kind === "object") {
        const numeric = numericObjectLiteral(initial, bindings);
        if (numeric === undefined) return undefined;
        bindings.set(declaration.name, numeric.binding);
        declarations.push({ ...declaration, initializer: numeric.value });
        continue;
      }
      const leaf =
        node.mode === "const" ? numericLeaf(initial, bindings) : undefined;
      if (leaf !== undefined) {
        bindings.set(declaration.name, leaf.parameters.length);
        declarations.push({ ...declaration, initializer: leaf });
      } else {
        if (!numericLeafExpression(initial, bindings)) return undefined;
        bindings.set(
          declaration.name,
          node.mode === "const" ? "constant" : "mutable",
        );
        declarations.push(declaration);
      }
    }
    return { ...node, declarations };
  }
  function numericString(
    node: Expression,
    bindings: ReadonlyMap<string, NumericBinding>,
  ): boolean {
    switch (node.kind) {
      case "string":
        return true;
      case "identifier":
        return bindings.get(node.name) === "string";
      case "group":
        return numericString(node.expression, bindings);
      case "conditional":
        return (
          numericTest(node.test, bindings) &&
          numericString(node.consequent, bindings) &&
          numericString(node.alternate, bindings)
        );
      default:
        return false;
    }
  }
  function numericTest(
    node: Expression,
    bindings: ReadonlyMap<string, NumericBinding>,
  ): boolean {
    if (node.kind === "group") return numericTest(node.expression, bindings);
    if (node.kind !== "binary") return false;
    const equality = node.operator === "===" || node.operator === "!==";
    if (
      equality &&
      numericString(node.left, bindings) &&
      numericString(node.right, bindings)
    )
      return true;
    return (
      (equality || ["<", "<=", ">", ">="].includes(node.operator)) &&
      numericLeafExpression(node.left, bindings) &&
      numericLeafExpression(node.right, bindings)
    );
  }
  function numericLoopAction(
    node: Statement,
    bindings: Map<string, NumericBinding>,
  ): Statement | undefined {
    if (node.kind === "expression")
      return numericWrite(node.expression, bindings) ? node : undefined;
    if (node.kind === "variable") return numericDeclarations(node, bindings);
    if (node.kind === "if") {
      if (!numericTest(node.test, bindings)) return undefined;
      const consequent = numericLoopAction(node.consequent, bindings);
      if (consequent === undefined) return undefined;
      if (node.alternate === undefined) return { ...node, consequent };
      const alternate = numericLoopAction(node.alternate, bindings);
      return alternate === undefined
        ? undefined
        : { ...node, consequent, alternate };
    }
    if (node.kind !== "block") return undefined;
    const local = new Map<string, NumericBinding>();
    for (const [name, binding] of bindings) local.set(name, binding);
    const statements: Statement[] = [];
    for (const child of node.statements) {
      if (child === undefined) return undefined;
      const step = numericLoopAction(child, local);
      if (step === undefined) return undefined;
      statements.push(step);
    }
    return { ...node, statements };
  }
  function numericReturnTree(
    node: Statement,
    bindings: ReadonlyMap<string, NumericBinding>,
  ): boolean {
    switch (node.kind) {
      case "return":
        return (
          node.expression !== undefined &&
          numericLeafExpression(node.expression, bindings)
        );
      case "block":
        return node.statements.every(
          (child) => child !== undefined && numericReturnTree(child, bindings),
        );
      case "if":
        return (
          numericTest(node.test, bindings) &&
          numericReturnTree(node.consequent, bindings) &&
          (node.alternate === undefined ||
            numericReturnTree(node.alternate, bindings))
        );
      default:
        return false;
    }
  }
  function numericRestArguments(
    declaration: Statement & { readonly kind: "function" },
    rest: Parameter,
    owner: BlockStatement,
    body: BlockStatement,
    parameters: Parameter[],
    bindings: Map<string, NumericBinding>,
    outer: ReadonlyMap<string, NumericBinding>,
  ): BlockStatement | undefined {
    if (
      rest.kind === "pattern-parameter" ||
      rest.type !== undefined ||
      bindings.has(rest.name)
    )
      return undefined;
    const restName = rest.name;
    const counts = new Set<number>();
    rewriteModule(
      { ...at(owner), imports: [], statements: owner.statements },
      {
        expression: (value, _original) => {
          if (value.kind !== "call") return value;
          const callee = value.callee;
          if (callee.kind === "identifier" && callee.name === declaration.name)
            counts.add(
              value.arguments.some((argument) => argument?.kind === "spread")
                ? -1
                : value.arguments.length,
            );
          return value;
        },
      },
    );
    if (counts.size !== 1) return undefined;
    let count = -1;
    for (const observed of counts) count = observed;
    const length = count - parameters.length;
    if (length < 0 || length > 8) return undefined;
    const slots: string[] = [];
    for (let i = 0; i < length; i++) {
      let name = "$restValue" + serial++;
      while (bindings.has(name) || outer.has(name) || name === restName)
        name = "$restValue" + serial++;
      slots.push(name);
      bindings.set(name, "constant");
      parameters.push({
        ...at(rest),
        name,
        type: named("number"),
        rest: false,
        optional: false,
      });
    }
    function slot(value: Expression): string | undefined {
      if (value.kind !== "index" || value.optional) return undefined;
      const object = value.object,
        index = value.index;
      if (
        object.kind !== "identifier" ||
        object.name !== restName ||
        index.kind !== "number" ||
        !Number.isInteger(index.value) ||
        index.value < 0
      )
        return undefined;
      return slots[index.value];
    }
    // Packed numeric arguments have an own element at every index before
    // length. Other accesses keep the normal rest object and its prototype.
    const rewritten = rewriteModule(
      { ...at(body), imports: [], statements: [body] },
      {
        hashes: true,
        expression: (value, original) => {
          const name = slot(original);
          if (name !== undefined) return id(name, original);
          if (value.kind === "member" && !value.optional) {
            const object = value.object;
            if (
              object.kind === "identifier" &&
              object.name === restName &&
              value.property === "length"
            )
              return scalarNumber(length, value);
          }
          if (
            value.kind === "binary" &&
            value.operator === "??" &&
            original.kind === "binary" &&
            slot(original.left) !== undefined
          )
            return value.left;
          return value;
        },
      },
    ).statements[0];
    return rewritten?.kind === "block" ? rewritten : undefined;
  }
  /** Infer a native signature when all inputs, captures and return paths
   * stay numeric, including calls to the function's own unchanged binding. */
  function numericClosedFunction(
    node: Statement,
    outer: Map<string, NumericBinding>,
    owner: BlockStatement,
  ): Statement | undefined {
    if (node.kind !== "function") return undefined;
    if (
      node.generator ||
      node.async ||
      node.returnType !== undefined ||
      typeParameterCount(node.typeParameters) !== 0 ||
      node.name === "arguments" ||
      outer.has(node.name)
    )
      return undefined;
    const body = node.body;
    if (
      body.kind !== "block" ||
      body.statements[body.statements.length - 1]?.kind !== "return" ||
      collectTailCalls(body, { strict: true }).size !== 0
    )
      return undefined;
    const bindings = new Map<string, NumericBinding>();
    const last = node.parameters[node.parameters.length - 1];
    const rest = last?.rest ? last : undefined;
    let restName: string | undefined;
    if (rest !== undefined) {
      if (rest.kind === "pattern-parameter") return undefined;
      restName = rest.name;
    }
    const parameters = numericParameters(
      rest === undefined ? node.parameters : node.parameters.slice(0, -1),
      bindings,
    );
    if (parameters === undefined || bindings.has(node.name)) return undefined;
    const implementation =
      rest === undefined
        ? body
        : numericRestArguments(
            node,
            rest,
            owner,
            body,
            parameters,
            bindings,
            outer,
          );
    if (implementation === undefined) return undefined;
    for (const [name, binding] of outer)
      if (!bindings.has(name) && name !== "arguments" && name !== restName)
        bindings.set(name, binding);
    const returned = implementation.statements[0];
    if (
      rest === undefined &&
      implementation.statements.length === 1 &&
      returned?.kind === "return"
    ) {
      const closure = numericLeaf(returned.expression, bindings);
      if (closure !== undefined) {
        outer.set(node.name, {
          kind: "numeric-factory",
          arguments: parameters.length,
          closureArguments: closure.parameters.length,
        });
        const returnedClosure: Statement = { ...returned, expression: closure };
        const factoryBody: BlockStatement = {
          ...implementation,
          statements: [returnedClosure],
        };
        return {
          ...node,
          parameters,
          returnType: {
            ...at(closure),
            kind: "function",
            parameters: closure.parameters,
            returnType: named("number"),
          },
          body: factoryBody,
        };
      }
    }
    bindings.set(node.name, parameters.length);
    if (!numericReturnTree(implementation, bindings)) return undefined;
    outer.set(node.name, parameters.length);
    return {
      ...node,
      parameters,
      body: implementation,
      returnType: named("number"),
    };
  }
  /** Counted loops use a word counter when the bound is an exact nonnegative
   * int32. A four-lane block preserves order, with the original loop for any
   * Number bound outside that lane. The surrounding analysis proves the
   * body cannot call user code or expose its iteration binding. */
  function unrollNumericLoop(
    node: Statement & { readonly kind: "for" },
    initializer: Statement,
    bindings: ReadonlyMap<string, NumericBinding>,
    earlier: readonly Statement[],
  ): Statement | undefined {
    if (
      initializer.kind !== "variable" ||
      initializer.declarations.length !== 1
    )
      return undefined;
    const variable = initializer.declarations[0];
    if (
      variable === undefined ||
      variable.kind === "array-binding" ||
      variable.kind === "object-binding"
    )
      return undefined;
    const start = variable.initializer;
    if (start?.kind !== "number" || start.value !== 0) return undefined;
    const name = variable.name;
    const test = node.test;
    const update = node.update;
    if (
      test?.kind !== "binary" ||
      test.operator !== "<" ||
      update?.kind !== "update" ||
      update.operator !== "++"
    )
      return undefined;
    const bound = test.right;
    const index = test.left,
      target = update.target;
    if (
      index.kind !== "identifier" ||
      index.name !== name ||
      (bound.kind !== "identifier" && bound.kind !== "number") ||
      target.kind !== "identifier" ||
      target.name !== name
    )
      return undefined;
    const body = node.body;
    const items = body.kind === "block" ? body.statements : [body];
    for (const child of items) {
      if (child?.kind !== "expression") return undefined;
      const op = child.expression;
      if (
        op.kind !== "update" &&
        op.kind !== "assignment" &&
        op.kind !== "compound"
      )
        return undefined;
      const written = op.target;
      if (
        written.kind !== "identifier" ||
        written.name === name ||
        (bound.kind === "identifier" && written.name === bound.name)
      )
        return undefined;
    }
    function fresh(): string {
      let candidate = "$counted" + serial++;
      while (bindings.has(candidate)) candidate = "$counted" + serial++;
      return candidate;
    }
    function constant(name: string, value: Expression): Statement {
      return {
        ...at(node),
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          { ...at(node), name, type: named("number"), initializer: value },
        ],
      };
    }
    function word(value: Expression): Expression {
      return scalarBinary(">>>", value, scalarNumber(0, node), node);
    }
    function counter(): Expression {
      return id(name, node);
    }
    function loop(
      initial: Expression,
      end: Expression,
      stride: number,
      body: Statement,
    ): Statement {
      return {
        ...node,
        initializer: {
          ...at(initializer),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            { ...at(node), name, type: undefined, initializer: initial },
          ],
        },
        test: scalarBinary("<", counter(), end, node),
        update: {
          ...at(node),
          kind: "assignment",
          target: counter(),
          value: word(
            scalarBinary("+", counter(), scalarNumber(stride, node), node),
          ),
        },
        body,
      };
    }
    function lane(offset: number): Statement {
      const copied = rewriteModule(
        { ...at(body), imports: [], statements: [body] },
        {
          hashes: true,
          expression: (value, _original) =>
            offset !== 0 && value.kind === "identifier" && value.name === name
              ? scalarBinary("+", value, scalarNumber(offset, value), value)
              : value,
        },
      ).statements[0];
      if (copied === undefined) throw "SCRIPT_COUNTED_LOOP_BODY_INVARIANT";
      return copied;
    }
    const lengthName = fresh(),
      wideName = fresh();
    const length = id(lengthName, node),
      wide = id(wideName, node);
    const first = items[0];
    const reduction =
      items.length === 1 && first?.kind === "expression"
        ? signedIntegerReduction(first.expression, earlier)
        : undefined;
    const hot: Statement[] = [
      constant(
        wideName,
        scalarBinary("&", length, scalarNumber(-4, node), node),
      ),
    ];
    if (reduction === undefined) {
      const group: BlockStatement = {
        ...at(body),
        kind: "block",
        statements: [lane(0), lane(1), lane(2), lane(3)],
      };
      hot.push(
        loop(scalarNumber(0, node), wide, 4, group),
        loop(wide, length, 1, lane(0)),
      );
    } else {
      const target = id(reduction.name, node);
      const accumulatorName = fresh();
      const accumulator = id(accumulatorName, node);
      function signed(value: Expression): Expression {
        return scalarBinary("|", value, scalarNumber(0, node), node);
      }
      function advance(delta: number): Statement {
        return {
          ...at(body),
          kind: "expression",
          expression: {
            ...at(body),
            kind: "assignment",
            target: accumulator,
            value: signed(
              scalarBinary("+", accumulator, scalarNumber(delta, node), node),
            ),
          },
        };
      }
      hot.push(
        {
          ...at(node),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            {
              ...at(node),
              name: accumulatorName,
              type: named("number"),
              initializer: signed(target),
            },
          ],
        },
        loop(scalarNumber(0, node), wide, 4, advance(reduction.delta * 4)),
        loop(wide, length, 1, advance(reduction.delta)),
        {
          ...at(node),
          kind: "expression",
          expression: {
            ...at(node),
            kind: "assignment",
            target,
            value: accumulator,
          },
        },
      );
    }
    return {
      ...at(node),
      kind: "block",
      statements: [
        constant(lengthName, word(bound)),
        {
          ...at(node),
          kind: "if",
          test: scalarBinary(
            "&&",
            scalarBinary("===", length, bound, node),
            scalarBinary(
              "<=",
              length,
              scalarNumber(reduction?.count ?? 2147483647, node),
              node,
            ),
            node,
          ),
          consequent: {
            ...at(node),
            kind: "block",
            statements: hot,
          },
          alternate: { ...node, initializer },
        },
      ],
    };
  }
  function signedIntegerLiteral(
    node: Expression | undefined,
  ): number | undefined {
    if (node === undefined) return undefined;
    if (node.kind === "group") return signedIntegerLiteral(node.expression);
    if (
      node.kind === "unary" &&
      (node.operator === "-" || node.operator === "+")
    ) {
      const operand = signedIntegerLiteral(node.operand);
      return operand === undefined
        ? undefined
        : node.operator === "-"
          ? -operand
          : operand;
    }
    return node.kind === "number" && Number.isInteger(node.value)
      ? node.value
      : undefined;
  }
  /** An exact signed range makes four additions equivalent to a single
   * word addition. A double continuation covers all other loop bounds. */
  function signedIntegerReduction(
    operation: Expression,
    earlier: readonly Statement[],
  ):
    | { readonly name: string; readonly delta: number; readonly count: number }
    | undefined {
    if (
      operation.kind !== "compound" ||
      (operation.operator !== "+" && operation.operator !== "-")
    )
      return undefined;
    const target = operation.target;
    if (target.kind !== "identifier") return undefined;
    const name = target.name;
    const term = operation.value;
    const called =
      term.kind === "call" && term.arguments.length === 0
        ? term.callee
        : undefined;
    const callee = called?.kind === "identifier" ? called.name : undefined;
    let initial: number | undefined = undefined;
    let operand = signedIntegerLiteral(term);
    for (const statement of earlier) {
      if (statement?.kind === "function") {
        const body = statement.body;
        if (
          statement.name === callee &&
          body.kind === "block" &&
          body.statements.length === 1
        ) {
          const returned = body.statements[0];
          if (returned?.kind === "return")
            operand = signedIntegerLiteral(returned.expression);
        }
        continue;
      }
      if (statement?.kind !== "variable") return undefined;
      for (const binding of statement.declarations) {
        if (
          binding === undefined ||
          binding.kind === "object-binding" ||
          binding.kind === "array-binding"
        )
          return undefined;
        const value = binding.initializer;
        if (binding.name === name) initial = signedIntegerLiteral(value);
        if (
          binding.name !== callee ||
          statement.mode !== "const" ||
          value?.kind !== "arrow"
        )
          continue;
        const body = value.body;
        if (body.kind !== "block") operand = signedIntegerLiteral(body);
        else if (body.statements.length === 1) {
          const returned = body.statements[0];
          if (returned?.kind === "return")
            operand = signedIntegerLiteral(returned.expression);
        }
      }
    }
    if (
      initial === undefined ||
      (initial === 0 && 1 / initial < 0) ||
      initial > 2147483647 ||
      initial < -2147483648 ||
      operand === undefined ||
      operand === 0 ||
      Math.abs(operand) > 536870911
    )
      return undefined;
    const delta = operation.operator === "+" ? operand : -operand;
    const span = delta > 0 ? 2147483647 - initial : initial + 2147483648;
    return {
      name,
      delta,
      count: Math.min(2147483647, Math.floor(span / Math.abs(delta))),
    };
  }
  /** Accept a closed numeric program with at least one loop. Once the entry
   * operands are numbers, local writes and closed calls preserve that fact. */
  function numericLoopImplementation(
    source: readonly Parameter[],
    body: Expression | BlockStatement,
    span: Span,
  ): Expression | undefined {
    if (body.kind !== "block") return undefined;
    if (!body.statements.some((node) => node?.kind === "for")) return undefined;
    const bindings = new Map<string, NumericBinding>();
    const parameters = numericParameters(source, bindings);
    if (parameters === undefined || parameters.length === 0) return undefined;
    const finish = body.statements[body.statements.length - 1];
    if (finish?.kind !== "return") return undefined;
    const returned = finish.expression;
    if (returned === undefined) return undefined;
    const result: Statement[] = [];
    let loops = 0;
    for (let index = 0; index < body.statements.length - 1; index++) {
      const node = body.statements[index];
      if (node?.kind === "function") {
        const local = numericClosedFunction(node, bindings, body);
        if (local === undefined) return undefined;
        result.push(local);
        continue;
      }
      if (node?.kind === "variable") {
        const local = numericDeclarations(node, bindings);
        if (local === undefined) return undefined;
        result.push(local);
        continue;
      }
      if (node?.kind !== "for") return undefined;
      const test = node.test,
        update = node.update,
        initial = node.initializer;
      if (initial === undefined || test === undefined || update === undefined)
        return undefined;
      const loopBindings = new Map<string, NumericBinding>();
      for (const [name, binding] of bindings) loopBindings.set(name, binding);
      const initializer = numericDeclarations(initial, loopBindings);
      if (
        initializer === undefined ||
        !numericTest(test, loopBindings) ||
        !numericWrite(update, loopBindings)
      )
        return undefined;
      const loopBody = numericLoopAction(node.body, loopBindings);
      if (loopBody === undefined) return undefined;
      loops++;
      const numericLoop: Statement & { readonly kind: "for" } = {
        ...node,
        body: loopBody,
      };
      result.push(
        unrollNumericLoop(numericLoop, initializer, loopBindings, result) ?? {
          ...numericLoop,
          initializer,
        },
      );
    }
    if (loops === 0 || !numericLeafExpression(returned, bindings))
      return undefined;
    result.push(finish);
    const implementationBody: BlockStatement = { ...body, statements: result };
    return {
      ...at(span),
      kind: "arrow",
      parameters,
      returnType: named("number"),
      body: implementationBody,
    };
  }
  /** Accept a closed self-recursive numeric function declaration whose self
   * calls resolve to its own fixed module/lexical cell. Emits a typed top-level
   * helper function and returns its identifier plus the self-binding index for
   * a one-time entry identity check (`cell.value === callee`). */
  function numericRecursiveImplementation(
    source: readonly Parameter[],
    body: Expression | BlockStatement,
    span: Span,
    selfName: string,
  ): { readonly callee: Expression; readonly selfBinding: number } | undefined {
    if (body.kind !== "block" || body.statements.length === 0) return undefined;
    const finish = body.statements[body.statements.length - 1];
    if (finish?.kind !== "return" || finish.expression === undefined)
      return undefined;
    const bindings = new Map<string, NumericBinding>();
    const parameters = numericParameters(source, bindings);
    if (
      parameters === undefined ||
      parameters.length === 0 ||
      bindings.has(selfName)
    )
      return undefined;
    bindings.set(selfName, parameters.length);
    if (!numericReturnTree(body, bindings)) return undefined;

    // Verify at least one self-call exists and every self-call resolves to
    // THIS declaration's fixed binding cell.
    let selfBinding: number | undefined;
    let selfCalls = 0;
    let valid = true;
    function scanExpr(expr: Expression): void {
      if (!valid) return;
      switch (expr.kind) {
        case "group":
          scanExpr(expr.expression);
          return;
        case "unary":
          scanExpr(expr.operand);
          return;
        case "binary":
          scanExpr(expr.left);
          scanExpr(expr.right);
          return;
        case "conditional":
          scanExpr(expr.test);
          scanExpr(expr.consequent);
          scanExpr(expr.alternate);
          return;
        case "call": {
          const callee = expr.callee;
          if (callee.kind === "identifier" && callee.name === selfName) {
            const refBinding = fixedCellReferences.get(callee.start);
            if (
              refBinding === undefined ||
              !fixedCellIndices.has(refBinding) ||
              boundBindings[refBinding]?.node.start !== span.start
            ) {
              valid = false;
              return;
            }
            if (selfBinding === undefined) selfBinding = refBinding;
            else if (selfBinding !== refBinding) {
              valid = false;
              return;
            }
            selfCalls++;
          }
          for (const arg of expr.arguments) {
            if (arg !== undefined) scanExpr(arg);
          }
          return;
        }
        default:
          return;
      }
    }
    function scanStmt(stmt: Statement): void {
      if (!valid) return;
      switch (stmt.kind) {
        case "return":
          if (stmt.expression !== undefined) scanExpr(stmt.expression);
          return;
        case "block":
          for (const child of stmt.statements) {
            if (child !== undefined) scanStmt(child);
          }
          return;
        case "if":
          scanExpr(stmt.test);
          scanStmt(stmt.consequent);
          if (stmt.alternate !== undefined) scanStmt(stmt.alternate);
          return;
        default:
          return;
      }
    }
    scanStmt(body);
    const resolvedSelfBinding = selfBinding;
    if (!valid || selfCalls === 0 || resolvedSelfBinding === undefined)
      return undefined;

    const helperName = "__tint_spec_rec_" + serial++;
    const rewrittenBody = rewriteModule(
      { ...at(body), imports: [], statements: [body] },
      {
        hashes: true,
        expression: (value) =>
          value.kind === "identifier" && value.name === selfName
            ? id(helperName, value)
            : value,
      },
    ).statements[0];
    if (rewrittenBody === undefined || rewrittenBody.kind !== "block")
      return undefined;
    specLoopHelpers.push({
      ...at(span),
      kind: "function",
      name: helperName,
      exported: false,
      async: false,
      generator: false,
      parameters,
      returnType: named("number"),
      body: rewrittenBody,
    });
    return {
      callee: id(helperName, span),
      selfBinding: resolvedSelfBinding,
    };
  }
  /** Rewrite a pure numeric return expression (parameters + numeric literals
   * and arithmetic/bitwise ops) by substituting parameter names with narrowed
   * local names, for inline specialization inside native script entries. */
  function substituteNumericLeaf(
    node: Expression,
    substitutions: ReadonlyMap<string, string>,
  ): Expression | undefined {
    switch (node.kind) {
      case "number":
        return node;
      case "identifier": {
        const replacement = substitutions.get(node.name);
        return replacement === undefined ? undefined : id(replacement, node);
      }
      case "group": {
        const inner = substituteNumericLeaf(node.expression, substitutions);
        return inner === undefined ? undefined : { ...node, expression: inner };
      }
      case "unary": {
        const operand = substituteNumericLeaf(node.operand, substitutions);
        return operand === undefined ? undefined : { ...node, operand };
      }
      case "binary": {
        const left = substituteNumericLeaf(node.left, substitutions);
        const right = substituteNumericLeaf(node.right, substitutions);
        return left === undefined || right === undefined
          ? undefined
          : { ...node, left, right };
      }
      default:
        return undefined;
    }
  }
  function inlineNumericReturn(
    source: readonly Parameter[],
    body: Expression | BlockStatement,
    names: readonly string[],
  ): Expression | undefined {
    if (body.kind !== "block" || body.statements.length !== 1) return undefined;
    const finish = body.statements[0];
    if (finish?.kind !== "return") return undefined;
    const returned = finish.expression;
    if (
      returned === undefined ||
      (returned.kind !== "binary" && returned.kind !== "unary")
    )
      return undefined;
    const bindings = new Map<string, NumericBinding>();
    const numericParams = numericParameters(source, bindings);
    if (numericParams === undefined || numericParams.length !== names.length)
      return undefined;
    if (!numericLeafExpression(returned, bindings)) return undefined;
    const substitutions = new Map<string, string>();
    for (let i = 0; i < numericParams.length; i++) {
      const param = numericParams[i];
      const name = names[i];
      if (
        param === undefined ||
        param.kind === "pattern-parameter" ||
        name === undefined
      )
        return undefined;
      substitutions.set(param.name, name);
    }
    return substituteNumericLeaf(returned, substitutions);
  }
  /** ToPropertyKey of a constant string key is the key itself, and its only
   * other effect, RequireObjectCoercible(base), is repeated by the adjacent
   * get or set helper, so constant keys skip the conversion call. */
  function convertedKey(
    base: Expression,
    property: Expression,
    span: Span,
  ): Expression {
    if (property.kind === "string") return property;
    return checkedOperatorValue("objectPropertyKey", [base, property], span);
  }
  function propertyValue(
    base: Expression,
    property: Expression,
    span: Span,
  ): Expression {
    const key = convertedKey(base, property, span);
    return readProperty(base, key, span);
  }
  /** `if (absentPropertyValue(value, cache)) fallback` */
  function ifAbsent(
    value: string,
    cache: Expression,
    fallback: Statement,
    span: Span,
  ): Statement {
    return {
      ...at(span),
      kind: "if",
      test: runtimeCall("absentPropertyValue", [id(value, span), cache], span),
      consequent: fallback,
      alternate: undefined,
    };
  }
  function assignTo(name: string, value: Expression, span: Span): Statement {
    return {
      ...at(span),
      kind: "expression",
      expression: {
        ...at(span),
        kind: "assignment",
        target: id(name, span),
        value,
      },
    };
  }
  /** `method` reads a callee (`o.m()`), served from the prototype. */
  function readProperty(
    base: Expression,
    key: Expression,
    span: Span,
    method: boolean = false,
  ): Expression {
    const cached = key.kind === "string" && !compactResults;
    const object =
      cached && key.kind === "string" && key.value !== "length"
        ? temporary(base, true)
        : base;
    const args = [
      object,
      key,
      member(id("$global"), "hooks", span),
      id("$errors"),
    ];
    const cache =
      cached && key.kind === "string"
        ? propertyCache(key.value, span, method)
        : undefined;
    if (cache !== undefined) args.push(cache);
    const read = runtimeCall(
      cached ? "readCachedObjectValueProperty" : "readObjectValueProperty",
      args,
      span,
    );
    if (cached && key.kind === "string" && key.value === "length") {
      // A String's length; for other values, inline packed array length (IR
      // element-length, zero FP registers) with fused miss to the cached read.
      usesElementAccess = true;
      const result = temporary(id("undefined", span), true, true);
      if (result.kind !== "identifier")
        throw "element length temporary invariant";
      const name = result.name;
      const fallback = nestedStatements(() => {
        statements.push(
          assignTo(
            name,
            runtimeCall("packedArrayLength", [id("$errors"), object], span),
            span,
          ),
        );
        statements.push({
          ...at(span),
          kind: "if",
          test: runtimeCall(
            "absentElementValue",
            [id(name, span), id("$errors")],
            span,
          ),
          consequent: assignTo(name, read, span),
          alternate: undefined,
        });
      });
      statements.push({
        ...at(span),
        kind: "if",
        test: categoryOperand(base, "string", span),
        consequent: assignTo(name, member(base, "length", span), span),
        alternate: block(fallback, span),
      });
      return id(name, span);
    }
    if (cache === undefined) {
      const r = temporary(read, true);
      return r;
    }
    // The site's inline value (IR property-load natively); a miss takes the
    // runtime read, which refills the site. A method call (`o.m()`) reads
    // the inherited entries, which hold the receiver's own methods too.
    const result = temporary(
      runtimeCall(
        method ? "cachedInheritedPropertyValue" : "cachedOwnPropertyValue",
        [object, cache],
        span,
      ),
      true,
      true,
    );
    if (result.kind !== "identifier")
      throw "property cache temporary invariant";
    const name = result.name;
    if (method) {
      statements.push(ifAbsent(name, cache, assignTo(name, read, span), span));
    } else {
      // On own-entry miss, also probe the site's direct inherited entries
      // inline before falling back to the runtime: own hits pay zero overhead
      // (both property-loads fuse cleanly with their miss tests), while
      // inherited data and method reads hit inline.
      const inheritedProbe = block(
        [
          assignTo(
            name,
            runtimeCall("cachedInheritedPropertyValue", [object, cache], span),
            span,
          ),
          ifAbsent(name, cache, assignTo(name, read, span), span),
        ],
        span,
      );
      statements.push(ifAbsent(name, cache, inheritedProbe, span));
    }
    return id(name, span);
  }
  /** The statements `build` emits, removed from the current list so the
   * caller can nest them. Temporaries they declare are block scoped. */
  function nestedStatements(build: () => void): Statement[] {
    const mark = statements.length;
    build();
    return statements.splice(mark);
  }
  function block(nested: Statement[], span: Span): Statement {
    return { ...at(span), kind: "block", statements: nested };
  }
  /** The element index of a computed key: the key when it is a Number,
   * else -1, which no element has. */
  function elementIndex(key: Expression, span: Span): Expression {
    return scalarBranch(
      numberOperand(key, span),
      { ...key },
      scalarNumber(-1, span),
      span,
    );
  }
  /** `name = ` the packed number element (IR element-load natively), else
   * `fallback()`. */
  function readNumberElement(
    name: string,
    base: Expression,
    key: Expression,
    fallback: () => void,
    span: Span,
  ): void {
    usesElementAccess = true;
    statements.push(
      assignTo(
        name,
        runtimeCall(
          "packedNumberElement",
          [id("$errors"), base, elementIndex(key, span)],
          span,
        ),
        span,
      ),
    );
    statements.push({
      ...at(span),
      kind: "if",
      test: runtimeCall(
        "absentElementValue",
        [id(name, span), id("$errors")],
        span,
      ),
      consequent: block(nestedStatements(fallback), span),
      alternate: undefined,
    });
  }
  /** `name = ` the packed general element (IR general-element-load natively,
   * without a numberCount pre-check), else `fallback()`. Used when the read is
   * likely targeting an object array (`arr[i].prop`, `obj.arr[i]`) so hot
   * object-element reads skip both `packedNumberElement` and `numberCount`
   * probes completely. */
  function readGeneralElement(
    name: string,
    base: Expression,
    key: Expression,
    fallback: () => void,
    span: Span,
  ): void {
    usesElementAccess = true;
    statements.push(
      assignTo(
        name,
        runtimeCall(
          "packedGeneralElement",
          [id("$errors"), base, elementIndex(key, span)],
          span,
        ),
        span,
      ),
    );
    statements.push({
      ...at(span),
      kind: "if",
      test: runtimeCall(
        "absentElementValue",
        [id(name, span), id("$errors")],
        span,
      ),
      consequent: block(nestedStatements(fallback), span),
      alternate: undefined,
    });
  }
  /** Overwrite the packed number element (IR element-store natively) or
   * packed general element (IR general-element-store natively), else PutValue
   * through the runtime (which also appends at the count in place when nothing
   * can observe it). A key that is not a Number never reaches the store;
   * ToPropertyKey of a Number, String or Symbol calls no user code, so a
   * retained key converted by GetValue converts again unobservably. */
  function writeElement(
    base: Expression,
    key: Expression,
    value: Expression,
    span: Span,
    hoistedTyped?: {
      readonly f64: Expression;
      readonly u8: Expression;
      readonly i32: Expression;
    },
  ): void {
    usesElementAccess = true;
    usesIndexedWrites = true;
    const index = temporary(elementIndex(key, span));
    const generalWrite = nestedStatements(() => {
      statements.push({
        ...at(span),
        kind: "if",
        test: runtimeCall(
          "storePackedGeneralElement",
          [id("$errors"), { ...base }, { ...index }, { ...value }],
          span,
        ),
        consequent: block([], span),
        alternate: {
          ...at(span),
          kind: "expression",
          expression: runtimeCall(
            "writeObjectValuePropertyKey",
            [
              { ...base },
              { ...key },
              { ...value },
              { ...at(span), kind: "boolean", value: strict },
              member(id("$global"), "hooks", span),
              id("$errors"),
            ],
            span,
          ),
        },
      });
    });
    const arrayWrite = nestedStatements(() => {
      statements.push({
        ...at(span),
        kind: "if",
        test: runtimeCall(
          "storePackedNumberElement",
          [id("$errors"), { ...base }, { ...index }, { ...value }],
          span,
        ),
        consequent: block([], span),
        alternate: block(generalWrite, span),
      });
    });
    if (hoistedTyped !== undefined) {
      const valIdent =
        value.kind === "identifier" ? value : temporary(value, true);
      const uint = temporary(
        scalarBinary(">>>", { ...index }, scalarNumber(0, span), span),
      );
      const isUint = scalarBinary("===", { ...index }, { ...uint }, span);
      const isNumVal = scalarBinary(
        "===",
        {
          ...at(span),
          kind: "unary",
          operator: "typeof",
          operand: { ...valIdent },
        },
        text("number", span),
        span,
      );
      const emitTypedStore = (
        view: Expression,
        rhs: Expression,
        fallback: Statement[],
      ): Statement => ({
        ...at(span),
        kind: "if",
        test: scalarBinary(
          "!==",
          copyIdentifier(view, span),
          id("undefined", span),
          span,
        ),
        consequent: block(
          [
            {
              ...at(span),
              kind: "if",
              test: scalarBinary(
                "<",
                { ...uint },
                member(copyIdentifier(view, span), "length", span),
                span,
              ),
              consequent: block(
                [
                  {
                    ...at(span),
                    kind: "expression",
                    expression: {
                      ...at(span),
                      kind: "assignment",
                      target: {
                        ...at(span),
                        kind: "index",
                        object: copyIdentifier(view, span),
                        index: { ...uint },
                      },
                      value: rhs,
                    },
                  },
                ],
                span,
              ),
              alternate: undefined,
            },
          ],
          span,
        ),
        alternate: block(fallback, span),
      });
      const i32Check = emitTypedStore(
        hoistedTyped.i32,
        scalarBinary(">>>", { ...valIdent }, scalarNumber(0, span), span),
        arrayWrite,
      );
      const u8Check = emitTypedStore(
        hoistedTyped.u8,
        scalarBinary("|", { ...valIdent }, scalarNumber(0, span), span),
        [i32Check],
      );
      const f64Check = emitTypedStore(hoistedTyped.f64, { ...valIdent }, [
        u8Check,
      ]);
      statements.push({
        ...at(span),
        kind: "if",
        test: scalarBinary("&&", isUint, isNumVal, span),
        consequent: block([f64Check], span),
        alternate: block(arrayWrite, span),
      });
      return;
    }
    // The store's own result selects the branch, so a miss jumps straight to
    // the general path natively (as for cached property stores).
    for (const st of arrayWrite) statements.push(st);
  }
  function readComputedProperty(
    base: Expression,
    key: Expression,
    span: Span,
    preferGeneral: boolean = false,
    hoistedTyped?: {
      readonly f64: Expression;
      readonly u8: Expression;
      readonly i32: Expression;
    },
  ): Expression {
    const slow = (): Expression =>
      runtimeCall(
        "readObjectValuePropertyKey",
        [
          { ...base },
          { ...key },
          member(id("$global"), "hooks", span),
          id("$errors"),
        ],
        span,
      );
    if (compactResults) return temporary(slow(), true);
    const result = temporary(id("undefined", span), true, true);
    if (result.kind !== "identifier") throw "element read temporary invariant";
    const name = result.name;
    if (hoistedTyped !== undefined) {
      const index = temporary(elementIndex(key, span));
      const uint = temporary(
        scalarBinary(">>>", { ...index }, scalarNumber(0, span), span),
      );
      const isUint = scalarBinary("===", { ...index }, { ...uint }, span);
      const slowPath = nestedStatements(() => {
        statements.push(assignTo(name, slow(), span));
      });
      const emitTypedRead = (
        view: Expression,
        fallback: Statement[],
        signed32: boolean = false,
      ): Statement => {
        const elemExpr: Expression = {
          ...at(span),
          kind: "index",
          object: copyIdentifier(view, span),
          index: { ...uint },
        };
        const valueExpr = signed32
          ? scalarBinary(
              "|",
              {
                ...at(span),
                kind: "binary",
                operator: "??",
                left: elemExpr,
                right: scalarNumber(0, span),
              },
              scalarNumber(0, span),
              span,
            )
          : elemExpr;
        return {
          ...at(span),
          kind: "if",
          test: scalarBinary(
            "!==",
            copyIdentifier(view, span),
            id("undefined", span),
            span,
          ),
          consequent: block(
            [
              assignTo(
                name,
                scalarBranch(
                  scalarBinary(
                    "<",
                    { ...uint },
                    member(copyIdentifier(view, span), "length", span),
                    span,
                  ),
                  valueExpr,
                  id("undefined", span),
                  span,
                ),
                span,
              ),
            ],
            span,
          ),
          alternate: block(fallback, span),
        };
      };
      const i32Read = emitTypedRead(hoistedTyped.i32, slowPath, true);
      const u8Read = emitTypedRead(hoistedTyped.u8, [i32Read]);
      const f64Read = emitTypedRead(hoistedTyped.f64, [u8Read]);
      statements.push({
        ...at(span),
        kind: "if",
        test: isUint,
        consequent: block([f64Read], span),
        alternate: block(slowPath, span),
      });
      return id(name, span);
    }
    const emitNonPackedFallback = (index: Expression): void => {
      const text = base.kind === "identifier" ? base : temporary(base, true);
      const uint = temporary(
        scalarBinary(">>>", { ...index }, scalarNumber(0, span), span),
      );
      const valid = scalarBinary(
        "&&",
        scalarBinary("===", { ...index }, uint, span),
        scalarBinary("<", { ...uint }, member(text, "length", span), span),
        span,
      );
      statements.push(
        assignTo(
          name,
          scalarBranch(
            scalarBinary(
              "&&",
              categoryOperand(text, "string", span),
              valid,
              span,
            ),
            {
              ...at(span),
              kind: "call",
              callee: member({ ...text }, "charAt", span),
              arguments: [{ ...uint }],
            },
            slow(),
            span,
          ),
          span,
        ),
      );
    };
    if (preferGeneral) {
      // Probe packed general element first (IR general-element-load without a
      // numberCount check) when the element directly feeds a member access
      // (`arr[i].prop`, `arr[i].m()`), falling back to packed number element ->
      // String code unit -> ordinary runtime lookup on miss.
      readGeneralElement(
        name,
        base,
        key,
        () => {
          readNumberElement(
            name,
            { ...base },
            key,
            () => {
              emitNonPackedFallback(temporary(elementIndex(key, span)));
            },
            span,
          );
        },
        span,
      );
      return id(name, span);
    }
    // Try packed binary64 element (IR element-load), then packed general
    // element (IR general-element-load), then a String's code unit, else the
    // ordinary runtime path (which observes holes and inherited properties).
    readNumberElement(
      name,
      base,
      key,
      () => {
        const index = temporary(elementIndex(key, span));
        statements.push(
          assignTo(
            name,
            runtimeCall(
              "packedGeneralElement",
              [id("$errors"), { ...base }, index],
              span,
            ),
            span,
          ),
        );
        const nonPackedFallback = nestedStatements(() => {
          emitNonPackedFallback(index);
        });
        statements.push({
          ...at(span),
          kind: "if",
          test: runtimeCall(
            "absentElementValue",
            [id(name, span), id("$errors")],
            span,
          ),
          consequent: block(nonPackedFallback, span),
          alternate: undefined,
        });
      },
      span,
    );
    return id(name, span);
  }
  function typedList(elementType: string, span: Span): Expression {
    return temporary(
      { ...at(span), kind: "array", elements: [] },
      false,
      false,
      {
        ...at(span),
        kind: "array",
        element: named(elementType),
        readonly: false,
      },
    );
  }
  function privateName(name: string, span: Span): Expression {
    for (let i = privateScopes.length - 1; i >= 0; i--) {
      const privateScope = privateScopes[i];
      if (privateScope === undefined) throw "PRIVATE_SCOPE_INVARIANT";
      const found = privateScope.names.get(name);
      if (found !== undefined) return found;
    }
    const external = externalPrivate.get(name);
    if (external !== undefined) return external;
    return fail(span, "unresolved private name: " + name);
  }
  function thisValue(span: Span): Expression {
    const context = derivedContext;
    if (context === undefined) return receiver;
    const result = temporary(call("getDerivedThis", [context], span));
    check(member(result, "error", span), span);
    return member(result, "value", span);
  }
  function valueAsMemberBase(expr: Expression): Expression {
    let raw: Expression = expr;
    while (raw.kind === "group") raw = raw.expression;
    if (
      raw.kind === "index" &&
      !raw.optional &&
      raw.object.kind !== "super" &&
      !(
        raw.object.kind === "identifier" &&
        scalarArraySlots.has(localBindingReferences.get(raw.object.start) ?? -1)
      )
    )
      return readAssignment(captureAssignment(raw, false, true));
    return value(expr);
  }
  function captureAssignment(
    target: Expression,
    readModifyWrite: boolean = false,
    preferGeneralElement: boolean = false,
  ): AssignmentReference {
    while (target.kind === "group") target = target.expression;
    if (target.kind === "identifier") {
      const local = localSlot(target, true);
      if (local !== undefined)
        return { ...at(target), base: local, property: undefined, local: true };
      const fixedBinding = fixedCellReferences.get(target.start);
      if (fixedBinding !== undefined)
        return {
          ...at(target),
          base: fixedCell(fixedBinding, target),
          property: undefined,
          fixedBinding,
        };
      if (!compactResults && !hasBindingContract(target)) {
        const args = withGlobalIdentifierCache(
          [
            scope,
            text(target.name, target),
            { ...at(target), kind: "boolean", value: strict },
          ],
          target,
        );
        const start = args[0],
          cache = args[3];
        if (start !== undefined && cache !== undefined) {
          const directGlobal =
            !dynamicBindings &&
            (entryKind === "script" ||
              entryKind === "indirect-eval" ||
              entryKind === "module");
          const cell = temporary(
            directGlobal
              ? call("cachedDirectGlobalIdentifierCell", [cache], target)
              : call("cachedGlobalIdentifierCell", [start, cache], target),
          );
          const ref = temporary(
            scalarBranch(
              scalarBinary("!==", cell, id("undefined", target), target),
              id("undefined", target),
              call("resolveBinding", args, target),
              target,
            ),
          );
          return {
            ...at(target),
            base: ref,
            property: undefined,
            globalCell: { start, cache, cell, name: target.name },
          };
        }
      }
      return {
        ...at(target),
        base: reference(target.name, target),
        property: undefined,
      };
    }
    if (target.kind === "member" || target.kind === "index") {
      if (target.optional)
        fail(target, "Script optional property assignment is not implemented");
      if (target.object.kind === "super") {
        const methodHome = home;
        if (methodHome === undefined)
          fail(target, "super requires a compiled method home object");
        const superReceiver = temporary(thisValue(target), true);
        const key =
          target.kind === "member"
            ? text(target.property, target)
            : temporary(value(target.index), true, readModifyWrite);
        const base = temporary(
          call("objectPrototype", [methodHome], target),
          true,
        );
        return {
          ...at(target),
          base,
          property: key,
          superReceiver,
          retainedKey: readModifyWrite && target.kind === "index",
        };
      }
      let shapeGroup: AssignmentReference["shapeGroup"] = undefined;
      if (
        target.kind === "member" &&
        !target.private &&
        activeShapeGroups.length > 0
      ) {
        const rawObj = ungroup(target.object);
        let group: ActiveShapeGroup | undefined = undefined;
        if (rawObj.kind === "this") {
          group = thisShapeGroup;
        } else if (rawObj.kind === "identifier") {
          const b = localBindingReferences.get(rawObj.start);
          if (b !== undefined) group = bindingShapeGroups.get(b);
        }
        if (group !== undefined) {
          const keyIndex = group.keys.indexOf(target.property);
          if (keyIndex >= 0) {
            shapeGroup = {
              group,
              keyIndex,
              writable: ((group.writtenMask >>> keyIndex) & 1) !== 0,
            };
          }
        }
      }
      let hoistedTypedArray:
        | {
            readonly f64: Expression;
            readonly u8: Expression;
            readonly i32: Expression;
          }
        | undefined = undefined;
      if (target.kind === "index") {
        const rawObj = ungroup(target.object);
        if (rawObj.kind === "identifier") {
          const b = localBindingReferences.get(rawObj.start);
          const slot = b !== undefined ? localSlots.get(b) : undefined;
          if (slot !== undefined && slot.kind === "identifier") {
            hoistedTypedArray = loopTypedArrayViews.get(slot.name);
          }
        }
      }
      const ref = propertyReference(
        temporary(
          target.kind === "member"
            ? valueAsMemberBase(target.object)
            : value(target.object),
          true,
        ),
        target,
        readModifyWrite,
        preferGeneralElement,
      );
      if (shapeGroup === undefined && hoistedTypedArray === undefined)
        return ref;
      return {
        ...ref,
        ...(shapeGroup === undefined ? {} : { shapeGroup }),
        ...(hoistedTypedArray === undefined ? {} : { hoistedTypedArray }),
      };
    }
    if (target.kind === "call") {
      // Annex B.3.9 evaluates the call, then throws before evaluating the RHS.
      temporary(value(target), true);
      check(
        text("reference", target),
        target,
        "Invalid left-hand side in assignment",
      );
      return {
        ...at(target),
        base: id("undefined"),
        property: undefined,
        invalid: true,
      };
    }
    return fail(target, "Script assignment target is not implemented");
  }
  function declareVariableTarget(
    name: string,
    span: Span,
  ): AssignmentReference {
    const binding = variableDeclarationBindings.get(span.start);
    const local = binding === undefined ? undefined : localSlots.get(binding);
    return local === undefined
      ? { ...at(span), base: reference(name, span), property: undefined }
      : { ...at(span), base: local, property: undefined, local: true };
  }
  function propertyReference(
    base: Expression,
    node: Expression,
    readModifyWrite: boolean = false,
    preferGeneralElement: boolean = false,
  ): AssignmentReference {
    if (node.kind === "member") {
      if (node.private)
        return {
          ...at(node),
          base,
          property: undefined,
          privateName: privateName(node.property, node),
        };
      return { ...at(node), base, property: text(node.property, node) };
    }
    if (node.kind === "index")
      return {
        ...at(node),
        base,
        property: temporary(value(node.index), true, readModifyWrite),
        retainedKey: readModifyWrite,
        preferGeneralElement,
      };
    throw "PROPERTY_REFERENCE_INVARIANT";
  }
  function assignmentName(target: Expression): Expression | undefined {
    // NamedEvaluation uses the original IsIdentifierRef syntax. Parentheses
    // preserve an assignment reference but do not qualify it for name inference.
    return target.kind === "identifier" ? text(target.name, target) : undefined;
  }
  /** Convert a property Reference key. GetValue stores the result back into
   * a retained key temporary so the later PutValue reuses it unobservably. */
  function referenceKey(
    target: AssignmentReference,
    property: Expression,
    span: Span,
    store: boolean,
  ): Expression {
    const key = convertedKey(target.base, property, span);
    // Return the typed conversion; the stored copy serves the later write.
    if (store && target.retainedKey === true)
      expression({
        ...at(span),
        kind: "assignment",
        target: property,
        value: { ...key },
      });
    return key;
  }
  /** `method` reads a callee (`o.m()`), see readProperty. */
  function readAssignment(
    target: AssignmentReference,
    method: boolean = false,
  ): Expression {
    if (target.invalid) return id("undefined");
    if (target.local) {
      checkSlotInitialized(target);
      const scalarBinding = localBindingReferences.get(target.start);
      const so =
        scalarBinding !== undefined
          ? scalarObjectSlots.get(scalarBinding)
          : undefined;
      if (so !== undefined) emitMaterializeScalarObject(so, target);
      return { ...target.base, ...at(target) };
    }
    if (target.fixedBinding !== undefined) {
      const entry = boundBindings[target.fixedBinding];
      checkBindingInitialized(
        member(target.base, "initialized", target),
        target,
        entry === undefined ? undefined : entry.name,
      );
      return temporary(member(target.base, "value", target), true);
    }
    const gc = target.globalCell;
    if (gc !== undefined) {
      const result = temporary(id("undefined", target), true, true);
      if (result.kind !== "identifier")
        throw "global cell read temporary invariant";
      statements.push({
        ...at(target),
        kind: "if",
        test: scalarBinary("!==", gc.cell, id("undefined", target), target),
        consequent: assignTo(
          result.name,
          member(gc.cell, "value", target),
          target,
        ),
        alternate: block(
          nestedStatements(() => {
            statements.push({
              ...at(target),
              kind: "if",
              test: scalarBinary(
                "!==",
                target.base,
                id("undefined", target),
                target,
              ),
              consequent: block(
                nestedStatements(() => {
                  statements.push(
                    assignTo(result.name, read(target.base, target), target),
                  );
                }),
                target,
              ),
              alternate: undefined,
            });
          }),
          target,
        ),
      });
      return result;
    }
    const property = target.property;
    const superReceiver = target.superReceiver;
    const privateKey = target.privateName;
    if (privateKey !== undefined)
      return temporary(
        runtimeCall(
          "getPrivateObjectValueOrThrow",
          [
            target.base,
            privateKey,
            member(id("$global"), "hooks", target),
            id("$errors"),
          ],
          target,
        ),
        true,
      );
    if (property === undefined) return read(target.base, target);
    const sgRef = target.shapeGroup;
    if (!method && superReceiver === undefined && sgRef !== undefined) {
      const sg = sgRef.group;
      if (sg.narrowed === true) {
        return temporary(
          runtimeCall(
            "readInlineSlot",
            [
              id(sg.objVar, target),
              groupedSlotIndexExpr(sg, sgRef.keyIndex, target),
            ],
            target,
          ),
          true,
        );
      }
      const result = temporary(id("undefined", target), true, true);
      if (result.kind !== "identifier")
        throw "shape group read temporary invariant";
      const slow = nestedStatements(() => {
        const key = referenceKey(target, property, target, true);
        const cache =
          key.kind === "string"
            ? propertyCache(key.value, target, false)
            : undefined;
        statements.push(
          assignTo(
            result.name,
            runtimeCall(
              cache !== undefined
                ? "readCachedObjectValueProperty"
                : "readObjectValueProperty",
              cache !== undefined
                ? [
                    target.base,
                    key,
                    member(id("$global"), "hooks", target),
                    id("$errors"),
                    cache,
                  ]
                : [
                    target.base,
                    key,
                    member(id("$global"), "hooks", target),
                    id("$errors"),
                  ],
              target,
            ),
            target,
          ),
        );
      });
      statements.push({
        ...at(target),
        kind: "if",
        test: scalarBinary(
          "!==",
          id(sg.objVar, target),
          id("undefined", target),
          target,
        ),
        consequent: assignTo(
          result.name,
          runtimeCall(
            "readInlineSlot",
            [
              id(sg.objVar, target),
              groupedSlotIndexExpr(sg, sgRef.keyIndex, target),
            ],
            target,
          ),
          target,
        ),
        alternate: block(slow, target),
      });
      return id(result.name, target);
    }
    // A computed key that no later PutValue reuses converts inside the read.
    if (
      superReceiver === undefined &&
      property.kind !== "string" &&
      target.retainedKey !== true
    )
      return readComputedProperty(
        target.base,
        property,
        target,
        target.preferGeneralElement === true,
        target.hoistedTypedArray,
      );
    if (
      superReceiver === undefined &&
      property.kind !== "string" &&
      !compactResults
    ) {
      // A retained Number key needs no conversion record: ToPropertyKey of
      // a Number calls no user code, so PutValue converts it again.
      const result = temporary(id("undefined", target), true, true);
      if (result.kind !== "identifier")
        throw "element read temporary invariant";
      const name = result.name;
      readNumberElement(
        name,
        target.base,
        property,
        () =>
          statements.push({
            ...at(target),
            kind: "if",
            test: numberOperand(property, target),
            consequent: assignTo(
              name,
              runtimeCall(
                "readObjectValuePropertyKey",
                [
                  target.base,
                  property,
                  member(id("$global"), "hooks", target),
                  id("$errors"),
                ],
                target,
              ),
              target,
            ),
            alternate: block(
              nestedStatements(() => {
                const key = referenceKey(target, property, target, true);
                statements.push(
                  assignTo(
                    name,
                    readProperty(target.base, key, target, method),
                    target,
                  ),
                );
              }),
              target,
            ),
          }),
        target,
      );
      return id(name, target);
    }
    const key = referenceKey(target, property, target, true);
    if (superReceiver === undefined)
      return readProperty(target.base, key, target, method);
    return checkedRuntimeValue(
      "getObjectValuePropertyWithReceiver",
      [
        target.base,
        key,
        superReceiver,
        member(id("$global"), "hooks", target),
        id("$errors"),
      ],
      target,
    );
  }
  function writeAssignment(
    target: AssignmentReference,
    assigned: Expression,
    knownInitialized: boolean = false,
  ): void {
    if (target.invalid) return;
    if (target.local) {
      const value = temporary(assigned, true);
      checkSlotInitialized(target);
      const binding =
        localBindingReferences.get(target.start) ??
        variableDeclarationBindings.get(target.start);
      if (binding !== undefined && boundBindings[binding]?.kind === "const") {
        if (strict || !sloppySelfBindings.has(binding))
          check(
            text("type", target),
            target,
            "Assignment to constant variable.",
          );
      } else {
        storeSlot(target.base, bindingWriteValue(value, target), target);
        const so =
          binding !== undefined ? scalarObjectSlots.get(binding) : undefined;
        if (so !== undefined) {
          statements.push(
            assignTo(
              so.liveVar,
              { ...at(target), kind: "boolean", value: false },
              target,
            ),
          );
        }
      }
      return;
    }
    const fixedBinding = target.fixedBinding;
    if (fixedBinding !== undefined) {
      const value = temporary(assigned, true);
      const binding = boundBindings[fixedBinding];
      if (binding === undefined) throw "FIXED_BINDING_CELL_INVARIANT";
      if (binding.kind === "import") {
        check(text("type", target), target, "Assignment to constant variable.");
        return;
      }
      if (!knownInitialized)
        checkBindingInitialized(
          member(target.base, "initialized", target),
          target,
          binding.name,
        );
      if (!binding.mutable)
        check(text("type", target), target, "Assignment to constant variable.");
      else
        storeSlot(
          member(target.base, "value", target),
          bindingWriteValue(value, target),
          target,
        );
      return;
    }
    const gc = target.globalCell;
    if (gc !== undefined) {
      const assignedValue = temporary(assigned, true);
      const slowHit = nestedStatements(() => {
        check(
          temporary(
            call(
              "setGlobalBinding",
              [
                member(gc.start, "global", target),
                text(gc.name, target),
                assignedValue,
                { ...at(target), kind: "boolean", value: strict },
              ],
              target,
            ),
          ),
          target,
        );
      });
      const hitBranch = nestedStatements(() => {
        const directGlobal =
          !dynamicBindings &&
          (entryKind === "script" ||
            entryKind === "indirect-eval" ||
            entryKind === "module");
        const live = temporary(
          directGlobal
            ? call(
                "cachedDirectGlobalIdentifierCell",
                [{ ...gc.cache }],
                target,
              )
            : call(
                "cachedGlobalIdentifierCell",
                [{ ...gc.start }, { ...gc.cache }],
                target,
              ),
        );
        statements.push({
          ...at(target),
          kind: "if",
          test: scalarBinary(
            "&&",
            scalarBinary("!==", live, id("undefined", target), target),
            scalarBinary(
              "&&",
              member(live, "writable", target),
              scalarBinary(
                "===",
                scalarBinary(
                  "&",
                  member(
                    member(
                      member(gc.start, "global", target),
                      "object",
                      target,
                    ),
                    "internalFlags",
                    target,
                  ),
                  { ...at(target), kind: "number", value: 4, raw: "4" },
                  target,
                ),
                { ...at(target), kind: "number", value: 0, raw: "0" },
                target,
              ),
              target,
            ),
            target,
          ),
          consequent: {
            ...at(target),
            kind: "expression",
            expression: {
              ...at(target),
              kind: "assignment",
              target: member(live, "value", target),
              value: assignedValue,
            },
          },
          alternate: block(slowHit, target),
        });
      });
      const missBranch = nestedStatements(() => {
        statements.push({
          ...at(target),
          kind: "if",
          test: scalarBinary(
            "!==",
            target.base,
            id("undefined", target),
            target,
          ),
          consequent: block(
            nestedStatements(() => {
              checkedRuntimeCompletion(
                "putBindingReference",
                [target.base, assignedValue],
                target,
              );
            }),
            target,
          ),
          alternate: undefined,
        });
      });
      statements.push({
        ...at(target),
        kind: "if",
        test: scalarBinary("!==", gc.cell, id("undefined", target), target),
        consequent: block(hitBranch, target),
        alternate: block(missBranch, target),
      });
      return;
    }
    const property = target.property;
    const superReceiver = target.superReceiver;
    const privateKey = target.privateName;
    if (privateKey !== undefined) {
      expression(
        runtimeCall(
          "setPrivateObjectValueOrThrow",
          [
            target.base,
            privateKey,
            assigned,
            member(id("$global"), "hooks", target),
            id("$errors"),
          ],
          target,
        ),
      );
      return;
    }
    if (property === undefined) {
      write(target.base, assigned, target);
      return;
    }
    if (
      superReceiver === undefined &&
      property.kind !== "string" &&
      !compactResults
    ) {
      writeElement(
        target.base,
        property,
        temporary(assigned, true),
        target,
        target.hoistedTypedArray,
      );
      return;
    }
    const key = referenceKey(target, property, target, false);
    const args: Expression[] = [target.base, key, assigned];
    if (superReceiver !== undefined) args.push(superReceiver);
    args.push(
      { ...at(target), kind: "boolean", value: strict },
      member(id("$global"), "hooks", target),
      id("$errors"),
    );
    if (
      superReceiver === undefined &&
      key.kind === "string" &&
      !compactResults
    ) {
      const sgRef = target.shapeGroup;
      if (sgRef !== undefined && sgRef.writable) {
        const sg = sgRef.group;
        const val = temporary(assigned, true);
        if (sg.narrowed === true) {
          statements.push({
            ...at(target),
            kind: "expression",
            expression: runtimeCall(
              "writeInlineSlot",
              [
                id(sg.objVar, target),
                groupedSlotIndexExpr(sg, sgRef.keyIndex, target),
                val,
              ],
              target,
            ),
          });
          return;
        }
        const cache = propertyCache(key.value, target, false, true);
        const slow = nestedStatements(() => {
          statements.push({
            ...at(target),
            kind: "expression",
            expression: runtimeCall(
              "writeCachedObjectValueProperty",
              [
                target.base,
                key,
                val,
                { ...at(target), kind: "boolean", value: strict },
                member(id("$global"), "hooks", target),
                id("$errors"),
                cache,
              ],
              target,
            ),
          });
        });
        statements.push({
          ...at(target),
          kind: "if",
          test: scalarBinary(
            "!==",
            id(sg.objVar, target),
            id("undefined", target),
            target,
          ),
          consequent: {
            ...at(target),
            kind: "expression",
            expression: runtimeCall(
              "writeInlineSlot",
              [
                id(sg.objVar, target),
                groupedSlotIndexExpr(sg, sgRef.keyIndex, target),
                val,
              ],
              target,
            ),
          },
          alternate: block(slow, target),
        });
        return;
      }
      const cache = propertyCache(key.value, target, false, true);
      const value = temporary(assigned, true);
      args[2] = value;
      args.push(cache);
      // The site's store cache (IR property-store natively): a cached
      // writable property or transition; otherwise the runtime write,
      // which refills the site.
      statements.push({
        ...at(target),
        kind: "if",
        test: runtimeCall(
          "cachedPropertyStore",
          [target.base, value, cache],
          target,
        ),
        consequent: { ...at(target), kind: "block", statements: [] },
        alternate: {
          ...at(target),
          kind: "expression",
          expression: runtimeCall(
            "writeCachedObjectValueProperty",
            args,
            target,
          ),
        },
      });
      return;
    }
    checkedRuntimeCompletion(
      superReceiver === undefined
        ? "setObjectValueProperty"
        : "setObjectValuePropertyWithReceiver",
      args,
      target,
    );
  }

  function deleteAssignment(
    target: AssignmentReference,
    span: Span,
  ): Expression {
    if (target.superReceiver !== undefined) {
      check(text("reference", span), span, "Unsupported reference to 'super'");
      return { ...at(span), kind: "boolean", value: true };
    }
    const property = target.property;
    if (property === undefined) throw "SCRIPT_DELETE_PROPERTY_INVARIANT";
    const key = checkedOperatorValue(
      "objectPropertyKey",
      [target.base, property],
      span,
    );
    return checkedRuntimeValue(
      "deleteObjectValueProperty",
      [
        target.base,
        key,
        { ...at(span), kind: "boolean", value: strict },
        member(id("$global"), "object", span),
      ],
      span,
    );
  }
  function callTarget(
    input: Expression,
    checkMethod: boolean = false,
  ): {
    value: Expression;
    receiver: Expression;
    contract: Expression | undefined;
  } {
    let node = input;
    while (node.kind === "group") node = node.expression;
    if (isOptionalChain(node)) {
      const evaluated = optionalChainValue(node, false);
      return {
        value: evaluated.value,
        receiver: evaluated.receiver,
        contract: undefined,
      };
    }
    if (node.kind === "identifier") {
      // Declarative, module and global records have no base object; reading
      // the callee before its arguments preserves evaluation order.
      if (identifierCalleesUnbased || localSlot(node) !== undefined)
        return {
          value: identifierValue(node.name, node),
          receiver: id("undefined", node),
          contract: undefined,
        };
      const resolved = reference(node.name, node);
      return {
        value: read(resolved, node),
        receiver: temporary(call("getBindingThisValue", [resolved], node)),
        contract: undefined,
      };
    }
    if (node.kind === "member" || node.kind === "index") {
      // For `obj.m.apply(...)` / `obj.m.call(...)`, `obj.m` is a method lookup
      // so probe its inherited entries directly rather than own entries first.
      if (
        !checkMethod &&
        node.kind === "member" &&
        !node.optional &&
        !node.private &&
        (node.property === "apply" || node.property === "call")
      ) {
        const forwardingReceiver = ungroup(node.object);
        if (
          forwardingReceiver.kind === "member" &&
          !forwardingReceiver.optional &&
          !forwardingReceiver.private &&
          forwardingReceiver.object.kind !== "super"
        ) {
          const receiverBase = temporary(
            value(forwardingReceiver.object),
            true,
          );
          const targetMethod = readProperty(
            receiverBase,
            text(forwardingReceiver.property, forwardingReceiver),
            forwardingReceiver,
            true,
          );
          return {
            value: readProperty(
              targetMethod,
              text(node.property, node),
              node,
              true,
            ),
            receiver: targetMethod,
            contract: undefined,
          };
        }
      }
      const reference = captureAssignment(node);
      const property = reference.property;
      if (checkMethod && property !== undefined) {
        usesPrimitiveContracts = true;
        const key = referenceKey(reference, property, node, false);
        const superReceiver = reference.superReceiver;
        const args: Expression[] = [reference.base, key];
        if (superReceiver !== undefined) args.push(superReceiver);
        args.push(member(id("$global"), "hooks", node), id("$errors"));
        const callable = temporary(
          checkedRuntimeValue(
            superReceiver === undefined
              ? "getObjectValueProperty"
              : "getObjectValuePropertyWithReceiver",
            args,
            node,
          ),
          true,
        );
        const methodContract = temporary(
          runtimeCall(
            "findClassMethodContract",
            [reference.base, key, id("$errors")],
            node,
          ),
        );
        return {
          value: callable,
          receiver: superReceiver ?? reference.base,
          contract: methodContract,
        };
      }
      return {
        value: readAssignment(reference, true),
        receiver: reference.superReceiver ?? reference.base,
        contract: undefined,
      };
    }
    return {
      value: value(node),
      receiver: id("undefined", node),
      contract: undefined,
    };
  }
  function invokeEvalCandidate(
    callee: Expression,
    callReceiver: Expression,
    args: readonly Expression[],
    span: Span,
  ): Expression {
    usesDirectEval = true;
    const list = argumentList(args, span);
    let privateEnvironment = inheritedPrivate;
    for (const privateScope of privateScopes) {
      if (privateScope === undefined) throw "PRIVATE_SCOPE_INVARIANT";
      for (const [description, name] of privateScope.names) {
        if (description === undefined || name === undefined)
          throw "PRIVATE_NAME_INVARIANT";
        privateEnvironment = temporary(
          object(["name", "outer"], [name, privateEnvironment], span),
          false,
          false,
          named("DirectEvalPrivateName"),
        );
      }
    }
    const flags =
      (strict ? directEvalStrict : 0) |
      (inFunction ? directEvalInFunction : 0) |
      (home !== undefined ? directEvalInMethod : 0) |
      (derivedContext !== undefined ? directEvalInDerivedConstructor : 0) |
      (privateInherited || privateEnvironment !== inheritedPrivate
        ? directEvalInPrivateEnvironment
        : 0) |
      (inClassFieldInitializer ? directEvalInClassFieldInitializer : 0);
    let site: Expression = id("undefined");
    {
      let catches: Expression = strict ? id("undefined") : inheritedCatches;
      if (!strict)
        for (const record of catchRecords) {
          if (record === undefined) throw "DIRECT_EVAL_CATCH_INVARIANT";
          catches = temporary(
            object(["record", "outer"], [record, catches], span),
            false,
            false,
            {
              ...generated,
              kind: "named",
              name: "DirectEvalCatch",
              arguments: instantiation("DirectEvalCatch"),
            },
          );
        }
      site = temporary(
        object(
          [
            "scriptOrModule",
            "lexical",
            "variables",
            "catches",
            "thisValue",
            "newTarget",
            "home",
            "derived",
            "activeFunction",
            "privateEnvironment",
          ],
          [
            scriptIdentity(),
            scope,
            variableScope,
            catches,
            derivedContext === undefined ? receiver : id("undefined"),
            newTarget,
            home ?? id("undefined"),
            derivedContext ?? id("undefined"),
            activeConstructor ?? id("undefined"),
            privateEnvironment,
          ],
          span,
        ),
        false,
        false,
        named("DirectEvalSite"),
      );
    }
    const candidate = (tail: boolean): Expression => {
      const result = temporary(
        runtimeCall(
          tail ? "callEvalTailCandidate" : "callEvalCandidate",
          [
            callee,
            callReceiver,
            list,
            member(id("$global"), "object", span),
            id("$errors"),
            { ...at(span), kind: "number", value: flags, raw: String(flags) },
            site,
          ],
          span,
        ),
      );
      check(member(result, "error", span), span);
      return member(result, "value", span);
    };
    if (!isTailCall(span)) return candidate(false);
    // A native entry called with actual operands has no trampoline.
    const listName = nativeListName;
    if (listName === undefined) return candidate(true);
    return selectByInvocation(
      listName,
      (): Expression => candidate(true),
      (): Expression => candidate(false),
      span,
    );
  }
  /** The native script entry of an evaluated callee and the test that
   * selects it: an entry exists, the callee runs in the caller's execution
   * context and, to construct, it is an ordinary constructor. Functions
   * share the context record they were created in
   * (functionExecutionContext), so an identity check usually proves the
   * realm and Script or module match. */
  function scriptEntryGuard(
    target: Expression,
    construct: boolean,
    span: Span,
  ): {
    readonly entry: Expression;
    readonly accepts: Expression;
  } {
    const entry = temporary(
      runtimeCall(
        construct ? "resolveScriptConstructEntry" : "resolveScriptCallEntry",
        [target, id("$errors", span)],
        span,
      ),
    );
    const accepts: Expression = {
      ...at(span),
      kind: "binary",
      operator: "!==",
      left: entry,
      right: id("undefined", span),
    };
    return { entry, accepts };
  }
  /** `new` of an evaluated callee with evaluated actuals. An ordinary
   * constructor in the caller's context runs its native entry directly:
   * OrdinaryCreateFromConstructor, then the body with the new object as its
   * receiver and the callee as new.target; an object result replaces the
   * new object. Any other target takes the general [[Construct]]. */
  function constructNative(
    target: Expression,
    args: readonly Expression[],
    span: Span,
    evaluatedActuals?: readonly Expression[],
  ): Expression {
    usesNativeScriptCalls = true;
    const actuals =
      evaluatedActuals !== undefined
        ? evaluatedActuals
        : args.map((argument) => {
            if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
            return temporary(value(argument), true);
          });
    const { entry, accepts } = scriptEntryGuard(target, true, span);
    const result = uninitializedGeneralTemporary(span);
    const general = statements.length;
    if (actuals.length <= 2) usesRegisterConstruct = true;
    const fallbackValue: Expression =
      actuals.length <= 2
        ? runtimeCall(
            "constructRegisterObjectValue",
            [
              id("$errors", span),
              scalarNumber(actuals.length, span),
              target,
              actuals[0] ?? id("undefined", span),
              actuals[1] ?? id("undefined", span),
            ],
            span,
          )
        : checkedRuntimeValue(
            "constructObjectValue",
            [
              target,
              { ...at(span), kind: "array", elements: actuals },
              member(id("$global"), "object", span),
            ],
            span,
          );
    expression({
      ...at(span),
      kind: "assignment",
      target: result,
      value: fallbackValue,
    });
    const alternate: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(general),
    };
    const direct = statements.length;
    // An ordinary constructor's "prototype" is a non-configurable data
    // property: the site's cached read is its Get.
    const instance = temporary(
      runtimeCall(
        "createSourceInstance",
        [
          readProperty(target, text("prototype", span), span),
          id("$errors", span),
        ],
        span,
      ),
    );
    const operands: Expression[] = [
      target,
      instance,
      target,
      id("undefined", span),
    ];
    for (const actual of actuals) {
      if (actual === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      operands.push(actual);
    }
    const returned = temporary({
      ...at(span),
      kind: "call",
      scriptCall: true,
      callee: entry,
      arguments: operands,
    });
    expression({
      ...at(span),
      kind: "assignment",
      target: result,
      value: {
        ...at(span),
        kind: "conditional",
        test: negate(runtimeCall("isOrdinaryObject", [returned], span), span),
        consequent: instance,
        alternate: returned,
      },
    });
    statements.push({
      ...at(span),
      kind: "if",
      test: accepts,
      consequent: {
        ...at(span),
        kind: "block",
        statements: statements.splice(direct),
      },
      alternate,
    });
    return result;
  }
  function allocateScalarObjectSlot(
    info: ScalarObjectCandidateInfo,
    materializedVar: string,
    span: Span,
  ): ScalarObjectSlot {
    const fieldVars: string[] = [];
    for (let k = 0; k < info.keys.length; k++) {
      const fTemp = temporary(id("undefined", span), true, true);
      if (fTemp.kind !== "identifier") throw "SCALAR_OBJECT_FIELD_INVARIANT";
      fieldVars.push(fTemp.name);
    }
    const liveTemp = temporary(
      { ...at(span), kind: "boolean", value: false },
      false,
      true,
    );
    if (liveTemp.kind !== "identifier") throw "SCALAR_OBJECT_LIVE_INVARIANT";
    const cSite =
      info.ctor !== undefined
        ? constructSite(info.keys, span, info.ctor.ctor.slotIndex)
        : undefined;
    const lSite =
      info.ctor === undefined ? objectLiteralSite(info.keys, span) : undefined;
    let nestedFieldSlots: (ScalarObjectSink | undefined)[] | undefined =
      undefined;
    const infoNested = info.nestedCtors;
    if (infoNested !== undefined) {
      nestedFieldSlots = [];
      for (let k = 0; k < infoNested.length; k++) {
        const nc = infoNested[k];
        if (nc === undefined) {
          nestedFieldSlots.push(undefined);
          continue;
        }
        const nFields: string[] = [];
        for (let nk = 0; nk < nc.keys.length; nk++) {
          const nf = temporary(id("undefined", span), true, true);
          if (nf.kind !== "identifier") throw "SCALAR_OBJECT_FIELD_INVARIANT";
          nFields.push(nf.name);
        }
        const nSite = constructSite(nc.keys, span, nc.ctor.slotIndex);
        nestedFieldSlots.push({
          keys: nc.keys,
          fieldVars: nFields,
          constructSite: nSite,
        });
      }
    }
    const infoCtor = info.ctor;
    return {
      keys: info.keys,
      fieldVars,
      liveVar: liveTemp.name,
      materializedVar,
      constructSite: cSite,
      literalSite: lSite,
      ctorSlotIndex: infoCtor !== undefined ? infoCtor.ctor.slotIndex : -1,
      nestedFieldSlots,
    };
  }

  function scalarBindingOf(so: ScalarObjectSlot): ScalarObjectBinding {
    return {
      keys: so.keys,
      fieldVars: so.fieldVars,
      constructSite: so.constructSite,
      liveVar: so.liveVar,
      materializedVar: so.materializedVar,
    };
  }

  /** Lazily materialize a deferred scalar object into its `materializedVar`
   * (called only on cold fallback paths) and flip `liveVar` to false so all
   * subsequent accesses observe the materialized `OrdinaryObject`. */
  function emitMaterializeScalarObject(so: ScalarObjectSlot, span: Span): void {
    const matVar = so.materializedVar;
    const liveVar = so.liveVar;
    const cSite = so.constructSite;
    const lSite = so.literalSite;
    const fieldVars = so.fieldVars;
    const nestedSlots = so.nestedFieldSlots;
    const matStmts = nestedStatements(() => {
      if (cSite !== undefined) {
        const args: Expression[] = [cSite];
        for (let k = 0; k < fieldVars.length; k++) {
          const fv = fieldVars[k];
          const ns = nestedSlots !== undefined ? nestedSlots[k] : undefined;
          if (ns !== undefined) {
            const nArgs: Expression[] = [ns.constructSite];
            for (const nfv of ns.fieldVars) nArgs.push(id(nfv, span));
            nArgs.push({ ...at(span), kind: "boolean", value: false });
            const nInst = temporary(
              runtimeCall(
                `createConstructedObject${ns.fieldVars.length}`,
                nArgs,
                span,
              ),
            );
            args.push(nInst);
          } else if (fv !== undefined) {
            args.push(id(fv, span));
          }
        }
        args.push({ ...at(span), kind: "boolean", value: false });
        const inst = temporary(
          runtimeCall(`createConstructedObject${fieldVars.length}`, args, span),
        );
        statements.push(assignTo(matVar, inst, span));
      } else if (lSite !== undefined) {
        usesObjectLiterals = true;
        if (fieldVars.length <= 4) {
          const args: Expression[] = [
            member(id("$errors"), "objectPrototype", span),
            lSite,
          ];
          for (const fv of fieldVars) args.push(id(fv, span));
          if (fieldVars.length > 0)
            args.push(member(id("$global"), "hooks", span));
          const inst = temporary(
            runtimeCall(`createLiteralObject${fieldVars.length}`, args, span),
          );
          statements.push(assignTo(matVar, inst, span));
        } else {
          const elems: Expression[] = [];
          for (const fv of fieldVars) elems.push(id(fv, span));
          const inst = temporary(
            runtimeCall(
              "createLiteralObject",
              [
                member(id("$errors"), "objectPrototype", span),
                lSite,
                { ...at(span), kind: "array", elements: elems },
                member(id("$global"), "hooks", span),
              ],
              span,
            ),
          );
          statements.push(assignTo(matVar, inst, span));
        }
      }
      statements.push(
        assignTo(liveVar, { ...at(span), kind: "boolean", value: false }, span),
      );
    });
    statements.push({
      ...at(span),
      kind: "if",
      test: id(liveVar, span),
      consequent: block(matStmts, span),
      alternate: undefined,
    });
  }

  function resolveScalarExprCtor(
    expr: Expression,
  ): ResolvedScalarCtor | undefined {
    const plan = inlineCandidatePlan;
    if (plan === undefined) return undefined;
    let raw: Expression = expr;
    while (raw.kind === "group") raw = raw.expression;
    if (raw.kind === "new")
      return resolveUniqueNewConstructor(plan, raw, activeInlineSpans);
    if (raw.kind === "call" && !raw.optional) {
      if (raw.arguments.some((a) => a === undefined || a.kind === "spread"))
        return undefined;
      let c: Expression = raw.callee;
      while (c.kind === "group") c = c.expression;
      if (c.kind !== "member" || c.optional || c.private) return undefined;
      const list = selectMethodCandidates(
        plan,
        c,
        currentFunctionStart,
        raw.arguments.length,
      );
      if (list === undefined || list.length !== 1) return undefined;
      const single = list[0];
      if (
        single === undefined ||
        single.slotIndex < 0 ||
        activeInlineSpans.has(single.spanStart)
      )
        return undefined;
      return analyzeScalarReturnConstructor(plan, single, activeInlineSpans);
    }
    return undefined;
  }

  function emitScalarNewIntoSlot(
    newNode: Expression,
    so: ScalarObjectSlot,
    isReassign: boolean = false,
  ): boolean {
    const newExpr = newNode;
    const plan = inlineCandidatePlan;
    const cSite = so.constructSite;
    if (
      newExpr.kind !== "new" ||
      plan === undefined ||
      cSite === undefined ||
      currentScalarInlineCount >= maxScalarInlineSitesPerFunction ||
      currentScalarInlineNodes >= maxScalarInlineNodesPreCheck ||
      newExpr.arguments.some((a) => a === undefined || a.kind === "spread")
    )
      return false;
    let newCallee: Expression = newExpr.callee;
    while (newCallee.kind === "group") newCallee = newCallee.expression;
    const directCtors =
      newCallee.kind === "identifier"
        ? plan.ctorByIdentifier.get(newCallee.name)
        : undefined;
    const fwKey =
      newCallee.kind === "member" && !newCallee.optional && !newCallee.private
        ? newCallee.property
        : newCallee.kind === "identifier"
          ? newCallee.name
          : undefined;
    const fwCtors =
      fwKey !== undefined ? plan.forwardingInitsByName.get(fwKey) : undefined;
    if (
      (directCtors === undefined || directCtors.length === 0) &&
      (fwCtors === undefined || fwCtors.length === 0)
    )
      return false;
    const target = temporary(value(newExpr.callee), true);
    const actuals = newExpr.arguments.map((argument) => {
      if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      return temporary(value(argument), true);
    });
    const inlResName = "$inlNew" + serial++;
    const inlDoneName = "$inlNewDone" + serial++;
    let sinkFieldVars: readonly string[] = so.fieldVars;
    if (isReassign) {
      const freshFields: string[] = [];
      for (let k = 0; k < so.fieldVars.length; k++) {
        const fTemp = temporary(id("undefined", newExpr), true, true);
        if (fTemp.kind !== "identifier") throw "SCALAR_OBJECT_FIELD_INVARIANT";
        freshFields.push(fTemp.name);
      }
      sinkFieldVars = freshFields;
    }
    const sink: ScalarObjectSink = {
      keys: so.keys,
      fieldVars: sinkFieldVars,
      constructSite: cSite,
      nestedFieldSinks: isReassign ? undefined : so.nestedFieldSlots,
    };
    const inlStmts = emitInlineConstructCandidates(
      plan,
      directCtors,
      fwCtors,
      target,
      actuals,
      inlResName,
      inlDoneName,
      newExpr,
      0,
      activeInlineSpans,
      makeInlineEmitterContext(),
      undefined,
      sink,
    );
    const emittedNodes =
      inlStmts !== undefined && inlStmts.length > 0
        ? countInlineAstNodes(inlStmts)
        : 0;
    if (
      inlStmts === undefined ||
      inlStmts.length === 0 ||
      emittedNodes > maxInlineConstructNodesPerSite ||
      currentScalarInlineNodes + emittedNodes > maxScalarInlineTotalNodes
    ) {
      const slow = constructNative(target, newExpr.arguments, newExpr, actuals);
      statements.push(assignTo(so.materializedVar, slow, newExpr));
      statements.push(
        assignTo(
          so.liveVar,
          { ...at(newExpr), kind: "boolean", value: false },
          newExpr,
        ),
      );
      return true;
    }
    currentScalarInlineCount++;
    currentScalarInlineNodes += emittedNodes;
    statements.push({
      ...at(newExpr),
      kind: "variable",
      mode: "let",
      exported: false,
      declarations: [
        {
          ...at(newExpr),
          name: inlDoneName,
          type: named("boolean"),
          initializer: { ...at(newExpr), kind: "boolean", value: false },
        },
      ],
    });
    for (const s of inlStmts) statements.push(s);
    const fallbackStart = statements.length;
    const slow = constructNative(target, newExpr.arguments, newExpr, actuals);
    statements.push(assignTo(so.materializedVar, slow, newExpr));
    statements.push(
      assignTo(
        so.liveVar,
        { ...at(newExpr), kind: "boolean", value: false },
        newExpr,
      ),
    );
    const fallbackBlock: BlockStatement = {
      ...at(newExpr),
      kind: "block",
      statements: statements.splice(fallbackStart),
    };
    const commitStmts: Statement[] = [];
    if (isReassign) {
      for (let k = 0; k < so.fieldVars.length; k++) {
        const dst = so.fieldVars[k];
        const src = sinkFieldVars[k];
        if (dst !== undefined && src !== undefined)
          commitStmts.push(assignTo(dst, id(src, newExpr), newExpr));
      }
    }
    commitStmts.push(
      assignTo(
        so.liveVar,
        { ...at(newExpr), kind: "boolean", value: true },
        newExpr,
      ),
    );
    const singleCommit = commitStmts.length === 1 ? commitStmts[0] : undefined;
    statements.push({
      ...at(newExpr),
      kind: "if",
      test: id(inlDoneName, newExpr),
      consequent:
        singleCommit !== undefined ? singleCommit : block(commitStmts, newExpr),
      alternate: fallbackBlock,
    });
    return true;
  }

  function trySinkScalarExpr(
    rawExpr: Expression,
    plan: InlineCandidatePlan,
    forbiddenOwnKey: string | undefined,
  ): ScalarObjectSlot | undefined {
    if (rawExpr.kind !== "call" && rawExpr.kind !== "new") return undefined;
    const resolved = resolveScalarExprCtor(rawExpr);
    if (
      resolved === undefined ||
      (forbiddenOwnKey !== undefined && resolved.keys.includes(forbiddenOwnKey))
    )
      return undefined;
    const matTemp = temporary(id("undefined", rawExpr), true, true);
    if (matTemp.kind !== "identifier") return undefined;
    const tempSlot = allocateScalarObjectSlot(
      { keys: resolved.keys, ctor: resolved, isVar: false },
      matTemp.name,
      rawExpr,
    );
    let emitted = false;
    if (rawExpr.kind === "new") {
      emitted = emitScalarNewIntoSlot(rawExpr, tempSlot);
    } else {
      let subTarget: Expression = rawExpr.callee;
      while (subTarget.kind === "group") subTarget = subTarget.expression;
      const subCands =
        subTarget.kind === "member" && !subTarget.optional && !subTarget.private
          ? selectMethodCandidates(
              plan,
              subTarget,
              currentFunctionStart,
              rawExpr.arguments.length,
            )
          : undefined;
      if (subCands !== undefined && subCands.length === 1) {
        emitted =
          emitScalarInlineCall(rawExpr, subTarget, subCands, tempSlot) !==
          undefined;
      }
    }
    return emitted ? tempSlot : undefined;
  }

  /** Lower a call expression when either its receiver, one or more arguments,
   * or its destination (`targetSlot`) is a deferred scalar object. Preserves
   * exact left-to-right ECMAScript evaluation order and lazily materializes
   * any live scalar operands on cold fallback. */
  function emitScalarInlineCall(
    callNode: Expression,
    target: Expression,
    candidates: readonly InlineCandidate[],
    targetSlot: ScalarObjectSlot | undefined,
    isReassign: boolean = false,
  ): Expression | undefined {
    const callExpr = callNode;
    const targetExpr = target;
    const targetSpan: Span = target;
    const plan = inlineCandidatePlan;
    if (
      callExpr.kind !== "call" ||
      plan === undefined ||
      currentScalarInlineCount >= maxScalarInlineSitesPerFunction ||
      currentScalarInlineNodes >= maxScalarInlineNodesPreCheck
    )
      return undefined;

    // 1. Evaluate receiver and callee in exact source order.
    let recvScalarSlot: ScalarObjectSlot | undefined = undefined;
    let receiverExpr: Expression;
    let calleeExpr: Expression;
    if (
      targetExpr.kind === "member" &&
      !targetExpr.optional &&
      !targetExpr.private
    ) {
      let rawRecv: Expression = targetExpr.object;
      while (rawRecv.kind === "group") rawRecv = rawRecv.expression;
      const propName = targetExpr.property;
      let recvEscapesPure = false;
      let recvEscapesMut = false;
      for (const sc of candidates) {
        if (sc === undefined) {
          recvEscapesPure = true;
          recvEscapesMut = true;
          break;
        }
        if (candidateEscapesReceiver(plan, sc, false)) recvEscapesPure = true;
        if (candidateEscapesReceiver(plan, sc, true)) recvEscapesMut = true;
      }
      if (!recvEscapesMut && rawRecv.kind === "identifier") {
        const rb = localBindingReferences.get(rawRecv.start);
        const so = rb !== undefined ? scalarObjectSlots.get(rb) : undefined;
        if (
          so !== undefined &&
          so.constructSite !== undefined &&
          !so.keys.includes(propName)
        ) {
          recvScalarSlot = so;
        }
      } else if (!recvEscapesPure) {
        recvScalarSlot = trySinkScalarExpr(rawRecv, plan, propName);
      }

      const recvSo = recvScalarSlot;
      const recvSite = recvSo !== undefined ? recvSo.constructSite : undefined;
      if (recvSo !== undefined && recvSite !== undefined) {
        const so = recvSo;
        const cSite = recvSite;
        const fnTemp = temporary(id("undefined", targetSpan), true, true);
        if (fnTemp.kind !== "identifier") throw "SCALAR_METHOD_FN_INVARIANT";
        const cache = propertyCache(propName, targetSpan, true, false);
        const cShape = temporary(member(cSite, "constructShape", targetSpan));
        const cached = scalarBinary(
          "&&",
          scalarBinary("!==", cShape, id("undefined", targetSpan), targetSpan),
          scalarBinary(
            "&&",
            scalarBinary(
              "===",
              cShape,
              member(cache, "inheritedShape", targetSpan),
              targetSpan,
            ),
            scalarBinary(
              "&&",
              scalarBinary(
                "===",
                member(
                  member(cache, "inheritedEpochs", targetSpan),
                  "propertyEpochTick",
                  targetSpan,
                ),
                member(cache, "inheritedEpoch", targetSpan),
                targetSpan,
              ),
              scalarBinary(
                "===",
                member(cache, "inheritedSlot", targetSpan),
                scalarNumber(0, targetSpan),
                targetSpan,
              ),
              targetSpan,
            ),
            targetSpan,
          ),
          targetSpan,
        );
        // A miss fills the cache from the constructed shape: materializing the
        // object for the lookup would leave it on the heap for good.
        const fastOk = scalarBinary(
          "&&",
          id(so.liveVar, targetSpan),
          scalarBinary(
            "||",
            cached,
            call(
              "warmConstructedMethod",
              [cSite, text(propName, targetSpan), id("$errors"), cache],
              targetSpan,
            ),
            targetSpan,
          ),
          targetSpan,
        );
        const slowStmts = nestedStatements(() => {
          emitMaterializeScalarObject(so, targetSpan);
          statements.push(
            assignTo(
              fnTemp.name,
              readProperty(
                id(so.materializedVar, targetSpan),
                text(propName, targetSpan),
                targetSpan,
                true,
              ),
              targetSpan,
            ),
          );
        });
        statements.push({
          ...at(targetSpan),
          kind: "if",
          test: fastOk,
          consequent: assignTo(
            fnTemp.name,
            member(cache, "inheritedValue", targetSpan),
            targetSpan,
          ),
          alternate: block(slowStmts, targetSpan),
        });
        calleeExpr = id(fnTemp.name, targetSpan);
        receiverExpr = id(so.materializedVar, targetSpan);
      } else {
        const evaluated = callTarget(callExpr.callee, checkMethodCalls);
        calleeExpr = temporary(evaluated.value, true);
        receiverExpr = evaluated.receiver;
      }
    } else {
      const evaluated = callTarget(callExpr.callee, checkMethodCalls);
      calleeExpr = temporary(evaluated.value, true);
      receiverExpr = evaluated.receiver;
    }

    // 2. Evaluate arguments left-to-right, capturing scalar object slots and
    // sinking nested scalar-returning calls/constructors into temporary slots.
    const actuals: Expression[] = [];
    const argSlots: (ScalarObjectSlot | undefined)[] = [];
    const argBindings: (ScalarObjectBinding | undefined)[] = [];
    let anyArgScalar = false;
    for (let ai = 0; ai < callExpr.arguments.length; ai++) {
      const argument = callExpr.arguments[ai];
      if (argument === undefined || argument.kind === "spread")
        throw "SCRIPT_ARGUMENT_INVARIANT";
      let paramSafe = true;
      for (const sc of candidates) {
        if (sc === undefined || candidateEscapesParam(plan, sc, ai)) {
          paramSafe = false;
          break;
        }
      }
      let rawArg: Expression = argument;
      while (rawArg.kind === "group") rawArg = rawArg.expression;
      if (paramSafe && rawArg.kind === "identifier") {
        const ab = localBindingReferences.get(rawArg.start);
        const so = ab !== undefined ? scalarObjectSlots.get(ab) : undefined;
        if (so !== undefined) {
          argSlots.push(so);
          argBindings.push(scalarBindingOf(so));
          actuals.push(id(so.materializedVar, argument));
          anyArgScalar = true;
          continue;
        }
      }
      if (paramSafe) {
        const sunkArg = trySinkScalarExpr(rawArg, plan, undefined);
        if (sunkArg !== undefined) {
          argSlots.push(sunkArg);
          argBindings.push(scalarBindingOf(sunkArg));
          actuals.push(id(sunkArg.materializedVar, argument));
          anyArgScalar = true;
          continue;
        }
      }
      argSlots.push(undefined);
      argBindings.push(undefined);
      actuals.push(temporary(value(argument), true));
    }

    // 3. Emit inlined fast path (with optional scalarOut) and cold fallback.
    const inlResName = "$inlRes" + serial++;
    const inlDoneName = "$inlDone" + serial++;
    const outSlot = targetSlot;
    const outSite = outSlot !== undefined ? outSlot.constructSite : undefined;
    let sinkFieldVars: readonly string[] | undefined =
      outSlot !== undefined ? outSlot.fieldVars : undefined;
    if (outSlot !== undefined && outSite !== undefined && isReassign) {
      const freshFields: string[] = [];
      for (let k = 0; k < outSlot.fieldVars.length; k++) {
        const fTemp = temporary(id("undefined", callExpr), true, true);
        if (fTemp.kind !== "identifier") throw "SCALAR_OBJECT_FIELD_INVARIANT";
        freshFields.push(fTemp.name);
      }
      sinkFieldVars = freshFields;
    }
    const sink: ScalarObjectSink | undefined =
      outSlot !== undefined &&
      outSite !== undefined &&
      sinkFieldVars !== undefined
        ? {
            keys: outSlot.keys,
            fieldVars: sinkFieldVars,
            constructSite: outSite,
          }
        : undefined;
    const targetIsThisMember =
      targetExpr.kind === "member" &&
      !targetExpr.optional &&
      targetExpr.object.kind === "this";
    const inlStmts = emitInlineCandidates(
      plan,
      candidates,
      calleeExpr,
      receiverExpr,
      actuals,
      inlResName,
      inlDoneName,
      callExpr,
      0,
      activeInlineSpans,
      makeInlineEmitterContext(),
      false,
      undefined,
      undefined,
      undefined,
      recvScalarSlot !== undefined ||
        (targetIsThisMember &&
          receiverIsOrdinary &&
          derivedContext === undefined),
      recvScalarSlot !== undefined
        ? scalarBindingOf(recvScalarSlot)
        : undefined,
      anyArgScalar ? argBindings : undefined,
      sink,
    );
    const emittedNodes =
      inlStmts !== undefined && inlStmts.length > 0
        ? countInlineAstNodes(inlStmts)
        : 0;
    const siteNodeLimit =
      candidates.length === 1
        ? maxScalarInlineCallNodesPerSite
        : maxInlineCallNodesPerSite;
    function emitMaterializeOperandsOnce(): void {
      const seen = new Set<string>();
      const recv = recvScalarSlot;
      if (recv !== undefined) {
        seen.add(recv.liveVar);
        emitMaterializeScalarObject(recv, callExpr);
      }
      for (const aSlot of argSlots) {
        if (aSlot !== undefined && !seen.has(aSlot.liveVar)) {
          seen.add(aSlot.liveVar);
          emitMaterializeScalarObject(aSlot, callExpr);
        }
      }
    }
    if (
      inlStmts === undefined ||
      inlStmts.length === 0 ||
      emittedNodes > siteNodeLimit ||
      currentScalarInlineNodes + emittedNodes > maxScalarInlineTotalNodes
    ) {
      emitMaterializeOperandsOnce();
      const slowIntrinsic = invokeIntrinsic(
        targetExpr,
        calleeExpr,
        receiverExpr,
        callExpr.arguments,
        callExpr,
        actuals,
      );
      const slow =
        slowIntrinsic !== undefined
          ? slowIntrinsic
          : invoke(
              calleeExpr,
              receiverExpr,
              callExpr.arguments,
              callExpr,
              actuals,
            );
      if (outSlot !== undefined) {
        statements.push(assignTo(outSlot.materializedVar, slow, callExpr));
        statements.push(
          assignTo(
            outSlot.liveVar,
            { ...at(callExpr), kind: "boolean", value: false },
            callExpr,
          ),
        );
        return id(outSlot.materializedVar, callExpr);
      }
      return slow;
    }

    currentScalarInlineCount++;
    currentScalarInlineNodes += emittedNodes;
    if (outSlot === undefined) {
      statements.push({
        ...at(callExpr),
        kind: "variable",
        mode: "let",
        exported: false,
        declarations: [
          {
            ...at(callExpr),
            name: inlResName,
            type: named("unknown"),
            initializer: id("undefined", callExpr),
          },
        ],
      });
    }
    statements.push({
      ...at(callExpr),
      kind: "variable",
      mode: "let",
      exported: false,
      declarations: [
        {
          ...at(callExpr),
          name: inlDoneName,
          type: named("boolean"),
          initializer: { ...at(callExpr), kind: "boolean", value: false },
        },
      ],
    });
    for (const s of inlStmts) statements.push(s);

    const fallbackStart = statements.length;
    emitMaterializeOperandsOnce();
    const slowIntrinsic = invokeIntrinsic(
      targetExpr,
      calleeExpr,
      receiverExpr,
      callExpr.arguments,
      callExpr,
      actuals,
    );
    const slow =
      slowIntrinsic !== undefined
        ? slowIntrinsic
        : invoke(
            calleeExpr,
            receiverExpr,
            callExpr.arguments,
            callExpr,
            actuals,
          );
    if (outSlot !== undefined) {
      statements.push(assignTo(outSlot.materializedVar, slow, callExpr));
      statements.push(
        assignTo(
          outSlot.liveVar,
          { ...at(callExpr), kind: "boolean", value: false },
          callExpr,
        ),
      );
    } else {
      expression({
        ...at(callExpr),
        kind: "assignment",
        target: id(inlResName, callExpr),
        value: slow,
      });
    }
    const fallbackBlock: BlockStatement = {
      ...at(callExpr),
      kind: "block",
      statements: statements.splice(fallbackStart),
    };
    if (outSlot !== undefined) {
      const commitStmts: Statement[] = [];
      if (isReassign && sinkFieldVars !== undefined) {
        for (let k = 0; k < outSlot.fieldVars.length; k++) {
          const dst = outSlot.fieldVars[k];
          const src = sinkFieldVars[k];
          if (dst !== undefined && src !== undefined)
            commitStmts.push(assignTo(dst, id(src, callExpr), callExpr));
        }
      }
      commitStmts.push(
        assignTo(
          outSlot.liveVar,
          { ...at(callExpr), kind: "boolean", value: true },
          callExpr,
        ),
      );
      const singleCommit =
        commitStmts.length === 1 ? commitStmts[0] : undefined;
      statements.push({
        ...at(callExpr),
        kind: "if",
        test: id(inlDoneName, callExpr),
        consequent:
          singleCommit !== undefined
            ? singleCommit
            : block(commitStmts, callExpr),
        alternate: fallbackBlock,
      });
      return id(outSlot.materializedVar, callExpr);
    }
    statements.push({
      ...at(callExpr),
      kind: "if",
      test: negate(id(inlDoneName, callExpr), callExpr),
      consequent: fallbackBlock,
      alternate: undefined,
    });
    return id(inlResName, callExpr);
  }

  /** Shared callbacks for inline method and constructor emitters. */
  function makeInlineEmitterContext(): InlineEmitterContext {
    return {
      htmlDDAObjects,
      markExcludesHTMLDDA: (): void => {
        excludesHTMLDDAObjects = true;
      },
      freshName: (prefix: string): string => prefix + serial++,
      slotField: (index: number, s: Span): Expression =>
        slotField("$fc", index, s),
      sharedPropertyCache: (
        name: string,
        s: Span,
        method: boolean,
        isStore: boolean,
      ): Expression => propertyCache(name, s, method, isStore),
      sharedObjectLiteralSite: (keys: readonly string[], s: Span): Expression =>
        objectLiteralSite(keys, s),
      sharedConstructSite: (
        keys: readonly string[],
        s: Span,
        candidateSlot: number,
      ): Expression => constructSite(keys, s, candidateSlot),
      sharedShapeGroupCache: (
        keys: readonly string[],
        writtenMask: number,
        s: Span,
      ): Expression => shapeGroupCache(keys, writtenMask, s),
      sharedMethodDispatchSite: (s: Span): Expression => methodDispatchSite(s),
      sharedCallDispatchSite: (s: Span): Expression => callDispatchSite(s),
      lookupWatchedConstant:
        watchedGlobalConstants === undefined
          ? undefined
          : (expr: Expression) => {
              const inner = ungroup(expr);
              if (inner.kind === "identifier") {
                const v = lookupWatchedVar(inner.name, inner);
                if (v !== undefined) {
                  return {
                    expr: watchedLiteralExpr(v, inner),
                    isNumber: v.kind === "number",
                    rootName: inner.name,
                  };
                }
              }
              if (
                inner.kind === "member" &&
                !inner.optional &&
                !inner.private
              ) {
                const obj = ungroup(inner.object);
                if (obj.kind === "identifier") {
                  const v = lookupWatchedMember(
                    obj.name,
                    obj,
                    inner.property,
                    inner,
                  );
                  if (v !== undefined) {
                    return {
                      expr: watchedLiteralExpr(v, inner),
                      isNumber: v.kind === "number",
                      rootName: obj.name,
                    };
                  }
                }
              }
              return undefined;
            },
      watchedConstValid:
        watchedGlobalConstants === undefined
          ? undefined
          : (s: Span): Expression => watchedConstValid(s),
      watchedConstInvalid:
        watchedGlobalConstants === undefined
          ? undefined
          : (s: Span): Expression => watchedConstInvalid(s),
      isFreeIdentifierShadowed: (_name: string): boolean => false,
      emitFreeIdentifier: (
        out: Statement[],
        name: string,
        s: Span,
        bailLabel: string | undefined,
        strictMode: boolean = false,
        dirtyFlagName?: string,
      ): Expression | undefined => {
        const fixedBinding = fixedCellReferences.get(s.start);
        if (fixedBinding !== undefined) {
          const fixedIndex = fixedCellIndices.get(fixedBinding);
          if (fixedIndex === undefined) return undefined;
          const cellName = "$ifc" + serial++;
          const valName = "$ifv" + serial++;
          out.push({
            ...at(s),
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...at(s),
                name: cellName,
                type: undefined,
                initializer: slotField("$fixedCells", fixedIndex, s),
              },
            ],
          });
          out.push({
            ...at(s),
            kind: "variable",
            mode: "let",
            exported: false,
            declarations: [
              {
                ...at(s),
                name: valName,
                type: named("unknown"),
                initializer: id("undefined", s),
              },
            ],
          });
          const cellId = id(cellName, s);
          const fixedMiss: Statement =
            bailLabel !== undefined
              ? { ...at(s), kind: "break", label: bailLabel }
              : {
                  ...at(s),
                  kind: "throw",
                  expression: {
                    ...at(s),
                    kind: "call",
                    callee: id("createRuntimeError", s),
                    arguments: [
                      id("$errors"),
                      text("reference", s),
                      text(
                        "Cannot access '" + name + "' before initialization",
                        s,
                      ),
                    ],
                    typeArguments: [],
                  },
                };
          out.push({
            ...at(s),
            kind: "if",
            test: {
              ...at(s),
              kind: "binary",
              operator: "&&",
              left: scalarBinary("!==", cellId, id("undefined", s), s),
              right: member(cellId, "initialized", s),
            },
            consequent: {
              ...at(s),
              kind: "expression",
              expression: {
                ...at(s),
                kind: "assignment",
                target: id(valName, s),
                value: member(cellId, "value", s),
              },
            },
            alternate: fixedMiss,
          });
          return id(valName, s);
        }
        const gKey = String(s.start) + ":" + String(s.end);
        if (globalIdentifierSites.has(gKey) && !dynamicBindings) {
          const watchedVar = watchedGlobalConstants?.vars.get(name);
          if (watchedVar !== undefined && bailLabel !== undefined) {
            out.push({
              ...at(s),
              kind: "if",
              test: watchedConstInvalid(s),
              consequent: { ...at(s), kind: "break", label: bailLabel },
              alternate: undefined,
            });
            return watchedLiteralExpr(watchedVar.value, s);
          }
          const cacheKey = "name:" + name;
          let gIndex = globalIdentifierCaches.get(cacheKey);
          if (gIndex === undefined) {
            gIndex = globalCacheInitializers.length;
            globalIdentifierCaches.set(cacheKey, gIndex);
            globalCacheInitializers.push(
              call("createGlobalIdentifierCache", [], generated),
            );
          }
          const directGlobal =
            entryKind === "script" ||
            entryKind === "indirect-eval" ||
            entryKind === "module";
          const root =
            entryKind === "module" ? id("$globalScope") : id("$scope");
          const cellName = "$igc" + serial++;
          const valName = "$igv" + serial++;
          out.push({
            ...at(s),
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...at(s),
                name: cellName,
                type: undefined,
                initializer: directGlobal
                  ? call(
                      "cachedDirectGlobalIdentifierCell",
                      [slotField("$gc", gIndex, s)],
                      s,
                    )
                  : call(
                      "cachedGlobalIdentifierCell",
                      [root, slotField("$gc", gIndex, s)],
                      s,
                    ),
              },
            ],
          });
          out.push({
            ...at(s),
            kind: "variable",
            mode: "let",
            exported: false,
            declarations: [
              {
                ...at(s),
                name: valName,
                type: named("unknown"),
                initializer: id("undefined", s),
              },
            ],
          });
          const globalFallback = assignTo(
            valName,
            call(
              "getIdentifierValue",
              [
                root,
                text(name, s),
                { ...at(s), kind: "boolean", value: strictMode },
                id("$errors", s),
                { ...at(s), kind: "boolean", value: false },
                slotField("$gc", gIndex, s),
              ],
              s,
            ),
            s,
          );
          const globalMiss: Statement =
            bailLabel !== undefined
              ? { ...at(s), kind: "break", label: bailLabel }
              : dirtyFlagName !== undefined
                ? {
                    ...at(s),
                    kind: "block",
                    statements: [
                      assignTo(
                        dirtyFlagName,
                        { ...at(s), kind: "boolean", value: false },
                        s,
                      ),
                      globalFallback,
                    ],
                  }
                : globalFallback;
          out.push({
            ...at(s),
            kind: "if",
            test: scalarBinary("!==", id(cellName, s), id("undefined", s), s),
            consequent: {
              ...at(s),
              kind: "expression",
              expression: {
                ...at(s),
                kind: "assignment",
                target: id(valName, s),
                value: member(id(cellName, s), "value", s),
              },
            },
            alternate: globalMiss,
          });
          return id(valName, s);
        }
        return undefined;
      },
      emitGlobalChain: (
        out: Statement[],
        rootName: string,
        rootSpan: Span,
        props: readonly string[],
        s: Span,
        bailLabel: string | undefined,
        strictMode: boolean = false,
        dirtyFlagName?: string,
      ): Expression | undefined => {
        const chainKey = globalChainAllowed(rootName, rootSpan, props);
        if (chainKey === undefined) return undefined;
        if (props.length === 1 && bailLabel !== undefined) {
          const prop0 = props[0];
          const watchedProp =
            prop0 === undefined
              ? undefined
              : lookupWatchedMember(rootName, rootSpan, prop0, s);
          if (watchedProp !== undefined) {
            out.push({
              ...at(s),
              kind: "if",
              test: watchedConstInvalid(s),
              consequent: { ...at(s), kind: "break", label: bailLabel },
              alternate: undefined,
            });
            return watchedLiteralExpr(watchedProp, s);
          }
        }
        const siteName = "$igcs" + serial++;
        const valName = "$igcv" + serial++;
        out.push({
          ...at(s),
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [
            {
              ...at(s),
              name: siteName,
              type: undefined,
              initializer: globalChainCache(chainKey, s),
            },
          ],
        });
        out.push({
          ...at(s),
          kind: "variable",
          mode: bailLabel === undefined ? "let" : "const",
          exported: false,
          declarations: [
            {
              ...at(s),
              name: valName,
              type: named("unknown"),
              initializer: runtimeCall(
                "cachedGlobalChain",
                [id(siteName, s)],
                s,
              ),
            },
          ],
        });
        let chainMiss: Statement;
        if (bailLabel !== undefined) {
          chainMiss = { ...at(s), kind: "break", label: bailLabel };
        } else {
          const keyExprs: Expression[] = [];
          for (const prop of props) keyExprs.push(text(prop, s));
          const rootScope =
            entryKind === "module" ? id("$globalScope") : id("$scope");
          const chainFallback = assignTo(
            valName,
            call(
              "resolveGlobalChain",
              [
                rootScope,
                text(rootName, s),
                { ...at(s), kind: "array", elements: keyExprs },
                { ...at(s), kind: "boolean", value: strictMode },
                id("$errors", s),
                id(siteName, s),
              ],
              s,
            ),
            s,
          );
          chainMiss =
            dirtyFlagName !== undefined
              ? {
                  ...at(s),
                  kind: "block",
                  statements: [
                    assignTo(
                      dirtyFlagName,
                      { ...at(s), kind: "boolean", value: false },
                      s,
                    ),
                    chainFallback,
                  ],
                }
              : chainFallback;
        }
        out.push({
          ...at(s),
          kind: "if",
          test: runtimeCall(
            "absentGlobalChainValue",
            [id(valName, s), id(siteName, s)],
            s,
          ),
          consequent: chainMiss,
          alternate: undefined,
        });
        return id(valName, s);
      },
      emitFallbackCall: (
        out: Statement[],
        callee: Expression,
        receiver: Expression,
        evaluatedArgs: readonly Expression[],
        s: Span,
      ): Expression => {
        let result: Expression = id("undefined", s);
        const emitted = nestedStatements(() => {
          result = invoke(
            callee,
            receiver,
            evaluatedArgs,
            s,
            evaluatedArgs,
            false,
          );
        });
        for (const st of emitted) out.push(st);
        return result;
      },
      emitCallDispatch: (
        out: Statement[],
        receiver: Expression,
        propName: string,
        emitArgs: (argOut: Statement[]) => readonly Expression[] | undefined,
        s: Span,
        onMiss?: (missOut: Statement[]) => void,
      ): Expression | undefined => {
        let result: Expression | undefined = undefined;
        const emitted = nestedStatements(() => {
          result = emitCallDispatchCore(
            receiver,
            propName,
            emitArgs,
            s,
            onMiss,
          );
        });
        if (result === undefined) return undefined;
        for (const st of emitted) out.push(st);
        return result;
      },
      emitFallbackConstruct: (
        out: Statement[],
        target: Expression,
        evaluatedArgs: readonly Expression[],
        s: Span,
      ): Expression => {
        let result: Expression = id("undefined", s);
        const emitted = nestedStatements(() => {
          result = constructNative(target, evaluatedArgs, s, evaluatedArgs);
        });
        for (const st of emitted) out.push(st);
        return result;
      },
      markElementAccess: (): void => {
        usesElementAccess = true;
      },
      markObjectLiterals: (): void => {
        usesObjectLiterals = true;
      },
      markSmallArrays: (): void => {
        usesSmallArrays = true;
      },
      markIntrinsicField: (_field: string): void => {
        usesIntrinsicCalls = true;
      },
      markFallbackFlags: (flags: number): void => {
        if ((flags & 1) !== 0) usesIndexedWrites = true;
        if ((flags & 2) !== 0) usesRelationalFallback = true;
        if ((flags & 4) !== 0) usesUnaryFallback = true;
        if ((flags & 8) !== 0) usesLooseEqualityFallback = true;
      },
    };
  }
  /** `f.apply(thisArg, arguments)` in a forwarding entry. When `apply` is
   * the intrinsic and `f` a native entry in the caller's context, the call
   * passes the arguments object's elements (mapped parameters' current
   * values, then the remaining actuals) as actual operands, one call per
   * count up to the register actuals, without creating the object. Any
   * other case creates it and calls `apply` as written. In tail position
   * the general call keeps the trampoline's bounded stack. */
  function invokeForwardedApply(
    apply: Expression,
    receiver: Expression,
    args: readonly Expression[],
    forwarding: ArgumentsForwarding,
    span: Span,
  ): Expression {
    const target = temporary(receiver, true);
    const first = args[0],
      second = args[1];
    if (first === undefined || second === undefined)
      throw "FORWARDING_OPERAND_INVARIANT";
    const thisArg = temporary(value(first), true);
    const result = temporary(id("undefined", span), true, true);
    const general = (): BlockStatement => {
      const begin = statements.length;
      forwarding.materialize();
      expression({
        ...at(span),
        kind: "assignment",
        target: result,
        value: invokeList(
          apply,
          target,
          { ...at(span), kind: "array", elements: [thisArg, value(second)] },
          span,
        ),
      });
      return {
        ...at(span),
        kind: "block",
        statements: statements.splice(begin),
      };
    };
    if (isTailCall(span) || !nativeScriptCalls || compactResults) {
      const block = general();
      for (const statement of block.statements) {
        if (statement === undefined) throw "FORWARDING_STATEMENT_INVARIANT";
        statements.push(statement);
      }
      return result;
    }
    usesNativeScriptCalls = true;
    const { entry, accepts } = scriptEntryGuard(target, false, span);
    const count = temporary(forwarding.count());
    const forwardedValue = (index: number): Expression => {
      const parameter = forwarding.mapped[index];
      return parameter === undefined
        ? forwarding.actual(index)
        : identifierValue(parameter, span);
    };
    // Counts above the register actuals take the general call.
    let chain: Statement = general();
    for (let size: number = scriptRegisterActuals; size >= 0; size--) {
      const begin = statements.length;
      const operands: Expression[] = [
        target,
        thisArg,
        id("undefined", span),
        id("undefined", span),
      ];
      for (let index = 0; index < size; index++)
        operands.push(temporary(forwardedValue(index), true));
      expression({
        ...at(span),
        kind: "assignment",
        target: result,
        value: {
          ...at(span),
          kind: "call",
          scriptCall: true,
          callee: entry,
          arguments: operands,
        },
      });
      chain = {
        ...at(span),
        kind: "if",
        test: {
          ...at(span),
          kind: "binary",
          operator: "===",
          left: count,
          right: scalarNumber(size, span),
        },
        consequent: {
          ...at(span),
          kind: "block",
          statements: statements.splice(begin),
        },
        alternate: chain,
      };
    }
    statements.push({
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "&&",
        left: {
          ...at(span),
          kind: "binary",
          operator: "===",
          left: apply,
          right: member(id("$errors", span), "functionApply", span),
        },
        right: accepts,
      },
      consequent: chain,
      alternate: general(),
    });
    return result;
  }
  /** A direct call of `f.call(thisArg, ...args)` when the callee is the
   * realm's %Function.prototype.call%. Avoids the builtin wrapper and
   * argument-slice allocation; any other callee takes the ordinary call with
   * the same evaluated operands. */
  function invokeForwardedCall(
    callMethod: Expression,
    receiver: Expression,
    args: readonly Expression[],
    span: Span,
  ): Expression {
    usesNativeScriptCalls = true;
    const target = temporary(receiver, true);
    const actuals = args.map((argument) => {
      if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      return temporary(value(argument), true);
    });
    const { entry, accepts } = scriptEntryGuard(target, false, span);
    const result = uninitializedGeneralTemporary(span);
    const start = statements.length;
    const thisArg = actuals[0] ?? id("undefined", span);
    expression({
      ...at(span),
      kind: "assignment",
      target: result,
      value: invokeCrossContext(target, thisArg, actuals.slice(1), span),
    });
    const crossContext = statements.splice(start);
    expression({
      ...at(span),
      kind: "assignment",
      target: result,
      value: invoke(callMethod, target, args, span, actuals),
    });
    const general = statements.splice(start);
    const operands: Expression[] = [
      target,
      thisArg,
      id("undefined", span),
      id("undefined", span),
    ];
    for (let index = 1; index < actuals.length; index++) {
      const actual = actuals[index];
      if (actual === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      operands.push(actual);
    }
    const direct: Statement = {
      ...at(span),
      kind: "expression",
      expression: {
        ...at(span),
        kind: "assignment",
        target: result,
        value: {
          ...at(span),
          kind: "call",
          scriptCall: true,
          callee: entry,
          arguments: operands,
        },
      },
    };
    statements.push({
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "===",
        left: callMethod,
        right: member(id("$errors", span), "functionCall", span),
      },
      consequent: {
        ...at(span),
        kind: "block",
        statements: [
          {
            ...at(span),
            kind: "if",
            test: accepts,
            consequent: direct,
            alternate: { ...at(span), kind: "block", statements: crossContext },
          },
        ],
      },
      alternate: { ...at(span), kind: "block", statements: general },
    });
    return result;
  }
  /** A tail call in a native entry's body. Called with actual operands, a
   * native callee in the caller's context replaces this entry's frame (a
   * proper tail call); any other case takes invokeList's tail call. An
   * entry called with a list always requests from its trampoline, so frames
   * left by ordinary fallback calls never alternate with jumps. */
  function invokeNativeTail(
    callee: Expression,
    receiver: Expression,
    args: readonly Expression[],
    listName: string,
    span: Span,
    evaluated: readonly Expression[] | undefined = undefined,
  ): Expression {
    usesNativeScriptCalls = true;
    const target = temporary(callee, true);
    const thisValue = temporary(receiver, true);
    const actuals = args.map((argument, index) => {
      if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      if (evaluated === undefined) return temporary(value(argument), true);
      const known = evaluated[index];
      if (known === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      return known;
    });
    const { entry, accepts } = scriptEntryGuard(target, false, span);
    const operands: Expression[] = [
      target,
      thisValue,
      id("undefined", span),
      id("undefined", span),
    ];
    for (const actual of actuals) {
      if (actual === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      operands.push(actual);
    }
    statements.push({
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "&&",
        left: {
          ...at(span),
          kind: "binary",
          operator: "===",
          left: id(listName, span),
          right: id("undefined", span),
        },
        right: accepts,
      },
      consequent: {
        ...at(span),
        kind: "return",
        expression: {
          ...at(span),
          kind: "call",
          scriptCall: true,
          scriptTail: true,
          callee: entry,
          arguments: operands,
        },
      },
      alternate: undefined,
    });
    // A list invocation requests the call from its trampoline.
    return selectByInvocation(
      listName,
      (): Expression => invokePrepared(target, thisValue, actuals, span),
      (): Expression => invokeCrossContext(target, thisValue, actuals, span),
      span,
    );
  }
  /** The call of an evaluated callee without a native entry in the caller's
   * context: through the module's `$crossCall<count>` helper, which enters
   * another module's or Script's native entry in that callee's own context,
   * or with an argument list past the positional actuals. */
  function invokeCrossContext(
    target: Expression,
    thisValue: Expression,
    actuals: readonly Expression[],
    span: Span,
  ): Expression {
    if (actuals.length > wideRegisterActuals)
      return checkedRuntimeValue(
        "callObjectValue",
        [
          target,
          thisValue,
          { ...at(span), kind: "array", elements: actuals },
          member(id("$global"), "object", span),
        ],
        span,
      );
    const wide = actuals.length > 2;
    if (wide) usesWideRegisterCalls = true;
    else usesRegisterCalls = true;
    const width = wide ? wideRegisterActuals : 2;
    const operands: Expression[] = [
      id("$errors", span),
      scalarNumber(actuals.length, span),
      target,
      thisValue,
    ];
    for (let index = 0; index < width; index++)
      operands.push(actuals[index] ?? id("undefined", span));
    return runtimeCall(
      wide ? "callWideRegisterObjectValue" : "callRegisterObjectValue",
      operands,
      span,
    );
  }
  /** `evaluated`, when given, holds `args` already evaluated in order (no
   * spread), as an inline builtin call's fallback passes them. */
  function invoke(
    callee: Expression,
    receiver: Expression,
    args: readonly Expression[],
    span: Span,
    evaluated: readonly Expression[] | undefined = undefined,
    allowTailCall: boolean = true,
  ): Expression {
    const argumentValue = (argument: Expression, index: number): Expression => {
      if (evaluated === undefined) return temporary(value(argument), true);
      const known = evaluated[index];
      if (known === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      return known;
    };
    const tail = allowTailCall && isTailCall(span);
    const listName = nativeListName;
    if (
      nativeScriptCalls &&
      !compactResults &&
      listName !== undefined &&
      tail &&
      args.length <= scriptRegisterActuals &&
      !args.some((argument) => argument?.kind === "spread")
    )
      return invokeNativeTail(
        callee,
        receiver,
        args,
        listName,
        span,
        evaluated,
      );
    if (
      nativeScriptCalls &&
      !compactResults &&
      !tail &&
      !args.some((argument) => argument?.kind === "spread")
    ) {
      usesNativeScriptCalls = true;
      const target = temporary(callee, true);
      const thisValue = temporary(receiver, true);
      const actuals = args.map((argument, index) => {
        if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
        return argumentValue(argument, index);
      });
      const { entry, accepts } = scriptEntryGuard(target, false, span);
      const result = uninitializedGeneralTemporary(span);
      const start = statements.length;
      expression({
        ...at(span),
        kind: "assignment",
        target: result,
        value: invokeCrossContext(target, thisValue, actuals, span),
      });
      const alternate: BlockStatement = {
        ...at(span),
        kind: "block",
        statements: statements.splice(start),
      };
      const operands: Expression[] = [
        target,
        thisValue,
        id("undefined", span),
        id("undefined", span),
      ];
      for (const actual of actuals) {
        if (actual === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
        operands.push(actual);
      }
      statements.push({
        ...at(span),
        kind: "if",
        test: accepts,
        consequent: {
          ...at(span),
          kind: "expression",
          expression: {
            ...at(span),
            kind: "assignment",
            target: result,
            value: {
              ...at(span),
              kind: "call",
              scriptCall: true,
              callee: entry,
              arguments: operands,
            },
          },
        },
        alternate,
      });
      return result;
    }
    if (
      !compactResults &&
      !isTailCall(span) &&
      args.length <= wideRegisterActuals &&
      !args.some((argument) => argument?.kind === "spread")
    ) {
      const wide = args.length > 2;
      if (wide) usesWideRegisterCalls = true;
      else usesRegisterCalls = true;
      const operands: Expression[] = [
        id("$errors"),
        scalarNumber(args.length, span),
        callee,
        receiver,
      ];
      for (let index = 0; index < args.length; index++) {
        const argument = args[index];
        if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
        operands.push(argumentValue(argument, index));
      }
      const width = wide ? wideRegisterActuals : 2;
      while (operands.length < 4 + width) operands.push(id("undefined", span));
      return temporary(
        runtimeCall(
          wide ? "callWideRegisterObjectValue" : "callRegisterObjectValue",
          operands,
          span,
        ),
        true,
      );
    }
    if (evaluated !== undefined)
      return invokePrepared(callee, receiver, evaluated, span);
    return invokeList(callee, receiver, argumentList(args, span), span);
  }
  function invokeNumericLeaf(
    leaf: NumericLeaf,
    callee: Expression,
    receiver: Expression,
    args: readonly Expression[],
    span: Span,
  ): Expression | undefined {
    if (
      args.length !== leaf.arity ||
      args.some((arg) => arg === undefined || arg.kind === "spread")
    )
      return undefined;
    let guard: Expression | undefined = leaf.mutable
      ? {
          ...at(span),
          kind: "binary",
          operator: "===",
          left: callee,
          right: leaf.witness,
        }
      : undefined;
    const evaluated: Expression[] = [];
    for (const arg of args) {
      if (arg === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      const operand = temporary(value(arg), true);
      evaluated.push(operand);
      const type = numberOperand(operand, arg);
      guard =
        guard === undefined
          ? type
          : {
              ...at(arg),
              kind: "binary",
              operator: "&&",
              left: guard,
              right: type,
            };
    }
    const direct: Expression = {
      ...at(span),
      kind: "call",
      callee: leaf.implementation,
      arguments: evaluated,
    };
    if (guard === undefined) return temporary(direct, true);
    const result = temporary(id("undefined", span), true, true);
    const start = statements.length;
    const fallback = invokePrepared(callee, receiver, evaluated, span);
    expression({
      ...at(span),
      kind: "assignment",
      target: result,
      value: fallback,
    });
    const alternate: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(start),
    };
    const store: Expression = {
      ...at(span),
      kind: "assignment",
      target: result,
      value: direct,
    };
    statements.push({
      ...at(span),
      kind: "if",
      test: guard,
      consequent: { ...at(span), kind: "expression", expression: store },
      alternate,
    });
    return result;
  }
  /** A call of a builtin performed inline (see js-runtime
   * intrinsic-functions.ts): when the callee is the realm's own function and
   * the evaluated operands have the inline form's types, the typed operation
   * the builtin itself performs; otherwise the ordinary call with the same
   * operands. The callee's syntax only selects which builtin to compare with;
   * the identity compare decides. In tail position the ordinary call stays a
   * tail call (as for invokeNumericLeaf). */
  function isIntrinsicMemberName(name: string, argCount: number): boolean {
    if (
      name === "abs" ||
      name === "ceil" ||
      name === "floor" ||
      name === "trunc" ||
      name === "round" ||
      name === "sign" ||
      name === "sqrt" ||
      name === "clz32" ||
      name === "imul" ||
      name === "charCodeAt" ||
      name === "charAt" ||
      name === "get" ||
      name === "set" ||
      name === "has"
    )
      return true;
    if ((name === "min" || name === "max") && argCount >= 1 && argCount <= 4)
      return true;
    if (name === "pow" && argCount === 2) return true;
    if (name === "push" && argCount === 1) return true;
    if (name === "pop" && argCount === 0) return true;
    if (name === "add" && (argCount === 1 || argCount === 3)) return true;
    if (name === "load" && argCount === 2) return true;
    if (name === "store" && argCount === 3) return true;
    if (name === "emit" && (argCount === 2 || argCount === 3)) return true;
    return false;
  }

  /** Shape-keyed dispatch for a member call `recvExpr.prop(args...)`:
   * Part 2A uses a 4-entry epoch-guarded `MethodDispatchSite` to dispatch
   * inlined candidates directly by receiver shape without `PropertyCache` or
   * closure identity checks; Part 2B uses a 4-entry `CallDispatchSite` for
   * non-inlined script method calls to bypass both `cachedInheritedPropertyValue`
   * and `resolveScriptCallEntry`. */
  function emitShapeDispatchedMemberCall(
    callNode: Expression & { readonly kind: "call" },
    target: Expression & { readonly kind: "member" },
    resultIsBoolean: boolean,
  ): Expression | undefined {
    const propName = target.property;
    const rawRecv = ungroup(target.object);
    if (rawRecv.kind === "super") return undefined;
    // Skip static global-root member chains (`Flog.RayTracer.Vector.prototype.subtract`,
    // `Strength.weakestOf`, `Math.pow`) because `callTarget` resolves them in one
    // `GlobalChainCache` epoch check and `.prototype.m` is an own property on prototype.
    {
      let cur: Expression = target;
      const props: string[] = [];
      while (cur.kind === "member" && !cur.optional && !cur.private) {
        props.push(cur.property);
        cur = ungroup(cur.object);
      }
      if (
        cur.kind === "identifier" &&
        props.length > 0 &&
        globalChainAllowed(cur.name, cur, props.slice().reverse()) !== undefined
      )
        return undefined;
      if (
        rawRecv.kind === "member" &&
        !rawRecv.optional &&
        !rawRecv.private &&
        rawRecv.property === "prototype"
      )
        return undefined;
    }
    // Check if Part 2A (inlined MethodDispatchSite) applies.
    // Only use MethodDispatchSite for polymorphic sites (`selected.length >= 2`)
    // on non-`this` receivers: monomorphic sites and loop-invariant `this.m()`
    // calls are already hoisted out of loops by IR `property-cache.ts`.
    let candidates: readonly InlineCandidate[] | undefined = undefined;
    if (
      inlineCandidatePlan !== undefined &&
      currentInlineCount < maxInlineSitesPerFunction &&
      currentInlineNodes < maxInlineNodesPreCheck
    ) {
      const selected = selectMethodCandidates(
        inlineCandidatePlan,
        target,
        currentFunctionStart,
        callNode.arguments.length,
      );
      if (
        selected !== undefined &&
        selected.length >= 2 &&
        rawRecv.kind === "identifier" &&
        (enclosingLoopAssigned === undefined ||
          enclosingLoopAssigned.has(
            localBindingReferences.get(rawRecv.start) ?? -1,
          ))
      ) {
        let totalSourceNodes = 0;
        for (const sc of selected) {
          if (sc !== undefined) totalSourceNodes += sc.nodeCount;
        }
        if (totalSourceNodes <= 200) {
          candidates = selected;
        }
      } else if (selected !== undefined && selected.length > 0) {
        let totalSourceNodes = 0;
        for (const sc of selected) {
          if (sc !== undefined) totalSourceNodes += sc.nodeCount;
        }
        // Only defer to inline method lowering when the candidates plausibly fit;
        // oversized polymorphic calls (e.g. Sphere/Plane.intersect) fall through
        // directly to CallDispatchSite.
        if (totalSourceNodes <= 200) return undefined;
      }
    }
    if (resultIsBoolean && candidates === undefined) return undefined;
    // Monomorphic `this.m()` non-inlined calls (e.g. `this.testIntersection`,
    // `this.rayTrace`) are faster on `cachedInheritedPropertyValue` +
    // `resolveScriptCallEntry` (and loop-hoisted by IR `property-cache.ts`)
    // than through a 4-entry `CallDispatchSite`.
    if (candidates === undefined && rawRecv.kind === "this") return undefined;

    // 1. Evaluate receiver ONCE in exact ECMAScript order.
    const recv = temporary(valueAsMemberBase(target.object), true);

    // 2A. Try shape-keyed inlined method dispatch (`MethodDispatchSite`).
    if (candidates !== undefined && inlineCandidatePlan !== undefined) {
      const mdiName = "$mdi" + serial++;
      const calleeName = "$mdc" + serial++;
      const argNames: string[] = [];
      const argExprs: Expression[] = [];
      for (const arg of callNode.arguments) {
        if (arg === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
        const aName = "$t" + serial++;
        argNames.push(aName);
        argExprs.push(id(aName, arg));
      }
      const inlResName = "$inlRes" + serial++;
      const inlDoneName = "$inlDone" + serial++;
      const emittedSlots: number[] = [];
      const emittedExtraMethods: (readonly {
        readonly prop: string;
        readonly slotIndex: number;
      }[])[] = [];
      const emittedExactKeys: (
        | { readonly keys: readonly string[]; readonly writtenMask: number }
        | undefined
      )[] = [];
      const mdoName = "$mdo" + serial++;
      const inlStmts = emitInlineCandidates(
        inlineCandidatePlan,
        candidates,
        id(calleeName, callNode),
        recv,
        argExprs,
        inlResName,
        inlDoneName,
        callNode,
        0,
        activeInlineSpans,
        makeInlineEmitterContext(),
        false,
        undefined,
        undefined,
        undefined,
        rawRecv.kind === "this" &&
          receiverIsOrdinary &&
          derivedContext === undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        undefined,
        false,
        resultIsBoolean,
        id(mdiName, callNode),
        emittedSlots,
        emittedExtraMethods,
        emittedExactKeys,
        mdoName,
      );
      const emittedNodes =
        inlStmts !== undefined && inlStmts.length > 0
          ? countInlineAstNodes(inlStmts)
          : 0;
      const siteNodeLimit =
        candidates.length === 1
          ? maxMonomorphicInlineCallNodesPerSite
          : maxInlineCallNodesPerSite;
      if (
        inlStmts !== undefined &&
        inlStmts.length > 0 &&
        emittedSlots.length > 0 &&
        emittedNodes <= siteNodeLimit &&
        currentInlineNodes + emittedNodes <= maxInlineCallTotalNodes
      ) {
        currentInlineCount++;
        currentInlineNodes += emittedNodes;
        const mdSite = methodDispatchSite(callNode);
        statements.push({
          ...at(callNode),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            {
              ...at(callNode),
              name: mdiName,
              type: named("number"),
              initializer: runtimeCall(
                "probeMethodDispatch",
                [recv, mdSite],
                callNode,
              ),
            },
          ],
        });
        statements.push({
          ...at(callNode),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            {
              ...at(callNode),
              name: calleeName,
              type: named("unknown"),
              initializer: id("undefined", callNode),
            },
          ],
        });
        const missStmts = nestedStatements(() => {
          statements.push(
            assignTo(
              calleeName,
              readProperty(recv, text(propName, target), target, true),
              callNode,
            ),
          );
          const cvName = "$mcv" + serial++;
          statements.push({
            ...at(callNode),
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...at(callNode),
                name: cvName,
                type: undefined,
                initializer: runtimeCall(
                  "objectReferenceOrUndefined",
                  [id(calleeName, callNode)],
                  callNode,
                ),
              },
            ],
          });
          let matchChain: Statement | undefined = undefined;
          const canWarm = scalarBinary(
            "&&",
            scalarBinary(
              "<",
              member({ ...mdSite }, "dispatchMisses", callNode),
              scalarNumber(16, callNode),
              callNode,
            ),
            scalarBinary(
              "||",
              scalarBinary(
                "===",
                member({ ...mdSite }, "dispatchShape3", callNode),
                id("undefined", callNode),
                callNode,
              ),
              scalarBinary(
                "!==",
                member({ ...mdSite }, "dispatchEpoch", callNode),
                member(
                  member({ ...mdSite }, "dispatchEpochRef", callNode),
                  "propertyEpochTick",
                  callNode,
                ),
                callNode,
              ),
              callNode,
            ),
            callNode,
          );
          for (let k = emittedSlots.length - 1; k >= 0; k--) {
            const slotIdx = emittedSlots[k];
            if (slotIdx === undefined) continue;
            const extra = emittedExtraMethods[k] ?? [];
            const exactSpec = emittedExactKeys[k];
            const warmArgs: Expression[] = [
              recv,
              text(propName, callNode),
              id(calleeName, callNode),
              scalarNumber(k, callNode),
              { ...mdSite },
            ];
            if (extra.length > 0 || exactSpec !== undefined) {
              if (extra.length > 0) {
                const propElems: Expression[] = [];
                const calleeElems: Expression[] = [];
                for (const ex of extra) {
                  propElems.push(text(ex.prop, callNode));
                  calleeElems.push(slotField("$fc", ex.slotIndex, callNode));
                }
                warmArgs.push({
                  ...at(callNode),
                  kind: "array",
                  elements: propElems,
                });
                warmArgs.push({
                  ...at(callNode),
                  kind: "array",
                  elements: calleeElems,
                });
              } else {
                warmArgs.push(id("undefined", callNode));
                warmArgs.push(id("undefined", callNode));
              }
              if (exactSpec !== undefined) {
                const keyElems: Expression[] = [];
                for (const ek of exactSpec.keys) {
                  keyElems.push(text(ek, callNode));
                }
                warmArgs.push({
                  ...at(callNode),
                  kind: "array",
                  elements: keyElems,
                });
                warmArgs.push(scalarNumber(exactSpec.writtenMask, callNode));
              }
            }
            const warmCallExpr = runtimeCall(
              "warmMethodDispatch",
              warmArgs,
              callNode,
            );
            // When the candidate relies on shape-verified nested `this.m()`
            // calls (`extra.length > 0`) or exact inline slot layout
            // (`exactSpec !== undefined`), only enter the inlined body on a
            // miss when `warmMethodDispatch` verified every invariant.
            const hitAction: Statement =
              extra.length > 0 || exactSpec !== undefined
                ? {
                    ...at(callNode),
                    kind: "if",
                    test: scalarBinary(
                      "&&",
                      { ...canWarm },
                      warmCallExpr,
                      callNode,
                    ),
                    consequent: assignTo(
                      mdiName,
                      scalarNumber(k, callNode),
                      callNode,
                    ),
                    alternate: undefined,
                  }
                : block(
                    [
                      {
                        ...at(callNode),
                        kind: "if",
                        test: runtimeCall("isOrdinaryObject", [recv], callNode),
                        consequent: block(
                          [
                            assignTo(
                              mdiName,
                              scalarNumber(k, callNode),
                              callNode,
                            ),
                            {
                              ...at(callNode),
                              kind: "if",
                              test: { ...canWarm },
                              consequent: {
                                ...at(callNode),
                                kind: "expression",
                                expression: warmCallExpr,
                              },
                              alternate: undefined,
                            },
                          ],
                          callNode,
                        ),
                        alternate: undefined,
                      },
                    ],
                    callNode,
                  );
            matchChain = {
              ...at(callNode),
              kind: "if",
              test: scalarBinary(
                "===",
                id(cvName, callNode),
                slotField("$fc", slotIdx, callNode),
                callNode,
              ),
              consequent: hitAction,
              alternate: matchChain,
            };
          }
          if (matchChain !== undefined) {
            statements.push({
              ...at(callNode),
              kind: "if",
              test: scalarBinary(
                "!==",
                id(cvName, callNode),
                id("undefined", callNode),
                callNode,
              ),
              consequent: matchChain,
              alternate: undefined,
            });
          }
        });
        statements.push({
          ...at(callNode),
          kind: "if",
          test: scalarBinary(
            ">=",
            id(mdiName, callNode),
            scalarNumber(0, callNode),
            callNode,
          ),
          consequent: { ...at(callNode), kind: "block", statements: [] },
          alternate: block(missStmts, callNode),
        });
        // Evaluate actuals left-to-right AFTER callee resolution.
        for (let ai = 0; ai < callNode.arguments.length; ai++) {
          const arg = callNode.arguments[ai];
          const aName = argNames[ai];
          if (arg === undefined || aName === undefined)
            throw "SCRIPT_ARGUMENT_INVARIANT";
          const evalVal = value(arg);
          statements.push({
            ...at(arg),
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...at(arg),
                name: aName,
                type: named("unknown"),
                initializer: evalVal,
              },
            ],
          });
        }
        const inlResInit: Expression = resultIsBoolean
          ? { ...at(callNode), kind: "boolean", value: false }
          : id("undefined", callNode);
        statements.push({
          ...at(callNode),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            {
              ...at(callNode),
              name: inlResName,
              type: resultIsBoolean ? named("boolean") : named("unknown"),
              initializer: inlResInit,
            },
          ],
        });
        statements.push({
          ...at(callNode),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            {
              ...at(callNode),
              name: inlDoneName,
              type: named("boolean"),
              initializer: { ...at(callNode), kind: "boolean", value: false },
            },
          ],
        });
        let hasExactKeys = false;
        for (const e of emittedExactKeys) {
          if (e !== undefined) {
            hasExactKeys = true;
            break;
          }
        }
        if (hasExactKeys) {
          const mdoRawName = "$mdor" + serial++;
          statements.push({
            ...at(callNode),
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...at(callNode),
                name: mdoRawName,
                type: undefined,
                initializer: runtimeCall("viewTypeofObject", [recv], callNode),
              },
            ],
          });
          const mdoBody: Statement[] = [
            {
              ...at(callNode),
              kind: "variable",
              mode: "const",
              exported: false,
              declarations: [
                {
                  ...at(callNode),
                  name: mdoName,
                  type: undefined,
                  initializer: id(mdoRawName, callNode),
                },
              ],
            },
          ];
          for (const s of inlStmts) mdoBody.push(s);
          statements.push({
            ...at(callNode),
            kind: "if",
            test: scalarBinary(
              "!==",
              id(mdoRawName, callNode),
              id("undefined", callNode),
              callNode,
            ),
            consequent: block(mdoBody, callNode),
            alternate: undefined,
          });
        } else {
          for (const s of inlStmts) statements.push(s);
        }
        const fallbackStart = statements.length;
        // If the hot shape path matched ($mdi >= 0) and then a transactional
        // candidate bailed out, reconstruct `$mdc` from `$fc.sK` before invoke.
        let restoreCallee: Statement | undefined = undefined;
        for (let k = emittedSlots.length - 1; k >= 0; k--) {
          const slotIdx = emittedSlots[k];
          if (slotIdx === undefined) continue;
          restoreCallee = {
            ...at(callNode),
            kind: "if",
            test: scalarBinary(
              "===",
              id(mdiName, callNode),
              scalarNumber(k, callNode),
              callNode,
            ),
            consequent: assignTo(
              calleeName,
              slotField("$fc", slotIdx, callNode),
              callNode,
            ),
            alternate: restoreCallee,
          };
        }
        if (restoreCallee !== undefined) {
          statements.push({
            ...at(callNode),
            kind: "if",
            test: scalarBinary(
              "===",
              id(calleeName, callNode),
              id("undefined", callNode),
              callNode,
            ),
            consequent: restoreCallee,
            alternate: undefined,
          });
        }
        const slowIntrinsic = invokeIntrinsic(
          target,
          id(calleeName, callNode),
          recv,
          callNode.arguments,
          callNode,
          argExprs,
        );
        const slow =
          slowIntrinsic !== undefined
            ? slowIntrinsic
            : invoke(
                id(calleeName, callNode),
                recv,
                callNode.arguments,
                callNode,
                argExprs,
              );
        const slowVal: Expression = resultIsBoolean
          ? truthy(temporary(slow, true), callNode)
          : slow;
        expression({
          ...at(callNode),
          kind: "assignment",
          target: id(inlResName, callNode),
          value: slowVal,
        });
        const fallbackBlock: BlockStatement = {
          ...at(callNode),
          kind: "block",
          statements: statements.splice(fallbackStart),
        };
        statements.push({
          ...at(callNode),
          kind: "if",
          test: id(inlDoneName, callNode),
          consequent: { ...at(callNode), kind: "block", statements: [] },
          alternate: fallbackBlock,
        });
        return id(inlResName, callNode);
      }
      if (resultIsBoolean) {
        // Inlined boolean call exceeded budget; run normal call on already-evaluated recv.
        const callee = temporary(
          readProperty(recv, text(propName, target), target, true),
          true,
        );
        const actuals = callNode.arguments.map((argument) => {
          if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
          return temporary(value(argument), true);
        });
        const missedIntrinsic = invokeIntrinsic(
          target,
          callee,
          recv,
          callNode.arguments,
          callNode,
          actuals,
        );
        const slow =
          missedIntrinsic !== undefined
            ? missedIntrinsic
            : invoke(callee, recv, callNode.arguments, callNode, actuals);
        return truthy(temporary(slow, true), callNode);
      }
    }

    // 2B. Non-inlined member call: use 4-entry `CallDispatchSite` unless it is
    // a recognized builtin intrinsic name (`Math.*`, `arr.push`, `map.get`, ...).
    if (isIntrinsicMemberName(propName, callNode.arguments.length)) {
      const callee = temporary(
        readProperty(recv, text(propName, target), target, true),
        true,
      );
      const intrinsic = invokeIntrinsic(
        target,
        callee,
        recv,
        callNode.arguments,
        callNode,
      );
      if (intrinsic !== undefined) return intrinsic;
      return invoke(callee, recv, callNode.arguments, callNode);
    }

    const dispatched = emitCallDispatchCore(
      recv,
      propName,
      (_argOut: Statement[]) =>
        callNode.arguments.map((argument) => {
          if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
          return temporary(value(argument), true);
        }),
      callNode,
    );
    if (dispatched !== undefined) return dispatched;
    const fallbackCallee = temporary(
      readProperty(recv, text(propName, target), target, true),
      true,
    );
    return invoke(fallbackCallee, recv, callNode.arguments, callNode);
  }

  function emitCallDispatchCore(
    recv: Expression,
    propName: string,
    emitArgs: (argOut: Statement[]) => readonly Expression[] | undefined,
    callSpan: Span,
    onMiss?: (missOut: Statement[]) => void,
  ): Expression | undefined {
    const cdSite = callDispatchSite(callSpan);
    const cdiName = "$cdi" + serial++;
    const cdcName = "$cdc" + serial++;
    const cdeName = "$cde" + serial++;
    statements.push({
      ...at(callSpan),
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          ...at(callSpan),
          name: cdiName,
          type: named("number"),
          initializer: runtimeCall(
            "probeCallDispatch",
            [recv, cdSite],
            callSpan,
          ),
        },
      ],
    });
    statements.push({
      ...at(callSpan),
      kind: "variable",
      mode: "let",
      exported: false,
      declarations: [
        {
          ...at(callSpan),
          name: cdcName,
          type: named("unknown"),
          initializer: id("undefined", callSpan),
        },
      ],
    });
    statements.push({
      ...at(callSpan),
      kind: "variable",
      mode: "let",
      exported: false,
      declarations: [
        {
          ...at(callSpan),
          name: cdeName,
          type: undefined,
          initializer: member({ ...cdSite }, "callEntry0", callSpan),
        },
      ],
    });
    const cdMissStmts = nestedStatements(() => {
      statements.push(
        assignTo(
          cdcName,
          readProperty(recv, text(propName, callSpan), callSpan, true),
          callSpan,
        ),
      );
      const canWarm = scalarBinary(
        "&&",
        scalarBinary(
          "<",
          member({ ...cdSite }, "dispatchMisses", callSpan),
          scalarNumber(16, callSpan),
          callSpan,
        ),
        scalarBinary(
          "||",
          scalarBinary(
            "===",
            member({ ...cdSite }, "dispatchShape3", callSpan),
            id("undefined", callSpan),
            callSpan,
          ),
          scalarBinary(
            "!==",
            member({ ...cdSite }, "dispatchEpoch", callSpan),
            member(
              member({ ...cdSite }, "dispatchEpochRef", callSpan),
              "propertyEpochTick",
              callSpan,
            ),
            callSpan,
          ),
          callSpan,
        ),
        callSpan,
      );
      statements.push({
        ...at(callSpan),
        kind: "if",
        test: canWarm,
        consequent: assignTo(
          cdeName,
          runtimeCall(
            "warmCallDispatch",
            [
              recv,
              text(propName, callSpan),
              id(cdcName, callSpan),
              id("$errors", callSpan),
              { ...cdSite },
            ],
            callSpan,
          ),
          callSpan,
        ),
        alternate: assignTo(
          cdeName,
          runtimeCall(
            "resolveScriptCallEntry",
            [id(cdcName, callSpan), id("$errors", callSpan)],
            callSpan,
          ),
          callSpan,
        ),
      });
      if (onMiss !== undefined) onMiss(statements);
    });
    statements.push({
      ...at(callSpan),
      kind: "if",
      test: scalarBinary(
        ">=",
        id(cdiName, callSpan),
        scalarNumber(0, callSpan),
        callSpan,
      ),
      consequent: block(
        [
          assignTo(
            cdcName,
            runtimeCall(
              "readCallCallee",
              [{ ...cdSite }, id(cdiName, callSpan)],
              callSpan,
            ),
            callSpan,
          ),
          assignTo(
            cdeName,
            runtimeCall(
              "readCallEntry",
              [{ ...cdSite }, id(cdiName, callSpan)],
              callSpan,
            ),
            callSpan,
          ),
        ],
        callSpan,
      ),
      alternate: block(cdMissStmts, callSpan),
    });
    // Evaluate actuals left-to-right AFTER callee resolution.
    const argStmts: Statement[] = [];
    const actuals = emitArgs(argStmts);
    if (actuals === undefined) return undefined;
    for (const st of argStmts) statements.push(st);
    const result = uninitializedGeneralTemporary(callSpan);
    const slowStart = statements.length;
    const slowVal = invokeCrossContext(
      id(cdcName, callSpan),
      recv,
      actuals,
      callSpan,
    );
    expression({
      ...at(callSpan),
      kind: "assignment",
      target: result,
      value: slowVal,
    });
    const alternate: BlockStatement = {
      ...at(callSpan),
      kind: "block",
      statements: statements.splice(slowStart),
    };
    let elseBranch: Statement = alternate;
    if (actuals.length <= wideRegisterActuals) {
      const wide = actuals.length > 2;
      const width = wide ? wideRegisterActuals : 2;
      const cdInvName = "$cdinv" + serial++;
      const regArgs: Expression[] = [
        id(cdcName, callSpan),
        recv,
        id("undefined", callSpan),
        scalarNumber(actuals.length, callSpan),
      ];
      for (let i = 0; i < width; i++)
        regArgs.push(actuals[i] ?? id("undefined", callSpan));
      elseBranch = block(
        [
          {
            ...at(callSpan),
            kind: "if",
            test: scalarBinary(
              ">=",
              id(cdiName, callSpan),
              scalarNumber(0, callSpan),
              callSpan,
            ),
            consequent: block(
              [
                {
                  ...at(callSpan),
                  kind: "variable",
                  mode: "const",
                  exported: false,
                  declarations: [
                    {
                      ...at(callSpan),
                      name: cdInvName,
                      type: undefined,
                      initializer: runtimeCall(
                        wide ? "readCallWideInvoke" : "readCallInvoke",
                        [{ ...cdSite }, id(cdiName, callSpan)],
                        callSpan,
                      ),
                    },
                  ],
                },
                {
                  ...at(callSpan),
                  kind: "if",
                  test: scalarBinary(
                    "!==",
                    id(cdInvName, callSpan),
                    id("undefined", callSpan),
                    callSpan,
                  ),
                  consequent: {
                    ...at(callSpan),
                    kind: "expression",
                    expression: {
                      ...at(callSpan),
                      kind: "assignment",
                      target: result,
                      value: {
                        ...at(callSpan),
                        kind: "call",
                        callee: id(cdInvName, callSpan),
                        arguments: regArgs,
                      },
                    },
                  },
                  alternate,
                },
              ],
              callSpan,
            ),
            alternate,
          },
        ],
        callSpan,
      );
    }
    const operands: Expression[] = [
      id(cdcName, callSpan),
      recv,
      id("undefined", callSpan),
      id("undefined", callSpan),
    ];
    for (const actual of actuals) {
      if (actual === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      operands.push(actual);
    }
    statements.push({
      ...at(callSpan),
      kind: "if",
      test: scalarBinary(
        "!==",
        id(cdeName, callSpan),
        id("undefined", callSpan),
        callSpan,
      ),
      consequent: {
        ...at(callSpan),
        kind: "expression",
        expression: {
          ...at(callSpan),
          kind: "assignment",
          target: result,
          value: {
            ...at(callSpan),
            kind: "call",
            scriptCall: true,
            callee: id(cdeName, callSpan),
            arguments: operands,
          },
        },
      },
      alternate: elseBranch,
    });
    return result;
  }

  function invokeIntrinsic(
    target: Expression,
    callee: Expression,
    receiver: Expression,
    args: readonly Expression[],
    span: Span,
    preEvaluated?: readonly Expression[],
  ): Expression | undefined {
    if (
      compactResults ||
      args.some((arg) => arg === undefined || arg.kind === "spread")
    )
      return undefined;
    let name: string;
    if (target.kind === "identifier") name = target.name;
    else if (target.kind === "member" && !target.private && !target.optional)
      name = target.property;
    else return undefined;
    const count = args.length;
    let field: string | undefined = undefined;
    let shape:
      | "math"
      | "number"
      | "string"
      | "map"
      | "set"
      | "has"
      | "push"
      | "pop"
      | "atomics-add"
      | "atomics-load"
      | "atomics-store"
      | "emit1"
      | "emit3"
      | undefined = undefined;
    let arity = 1;
    if (target.kind === "identifier") {
      if (name === "Number") {
        field = "number";
        shape = "number";
      }
    } else if (name === "abs") {
      field = "mathAbs";
      shape = "math";
    } else if (name === "ceil") {
      field = "mathCeil";
      shape = "math";
    } else if (name === "floor") {
      field = "mathFloor";
      shape = "math";
    } else if (name === "trunc") {
      field = "mathTrunc";
      shape = "math";
    } else if (name === "round") {
      field = "mathRound";
      shape = "math";
    } else if (name === "sign") {
      field = "mathSign";
      shape = "math";
    } else if (name === "sqrt") {
      field = "mathSqrt";
      shape = "math";
    } else if (name === "clz32") {
      field = "mathClz32";
      shape = "math";
    } else if (name === "min" || name === "max") {
      field = name === "min" ? "mathMin" : "mathMax";
      shape = "math";
      arity = count >= 1 && count <= 4 ? count : 0;
    } else if (name === "imul") {
      field = "mathImul";
      shape = "math";
      arity = 2;
    } else if (name === "pow" && count === 2) {
      field = "mathPow";
      shape = "math";
      arity = 2;
    } else if (name === "charCodeAt" || name === "charAt") {
      field = name === "charAt" ? "stringCharAt" : "stringCharCodeAt";
      shape = "string";
    } else if (name === "get") {
      field = "mapGet";
      shape = "map";
    } else if (name === "set") {
      field = "mapSet";
      shape = "map";
      arity = 2;
    } else if (name === "has") shape = "has";
    // push appends every argument; the inline form takes exactly one.
    else if (name === "push" && count === 1) shape = "push";
    else if (name === "pop" && count === 0) {
      shape = "pop";
      arity = 0;
    } else if (name === "add" && count === 3) {
      field = "atomicsAdd";
      shape = "atomics-add";
      arity = 3;
    } else if (name === "add" && count === 1) {
      field = "setAdd";
      shape = "set";
    } else if (name === "load" && count === 2) {
      field = "atomicsLoad";
      shape = "atomics-load";
      arity = 2;
    } else if (name === "store" && count === 3) {
      field = "atomicsStore";
      shape = "atomics-store";
      arity = 3;
    } else if (name === "emit" && count === 2) {
      field = "eventEmitterEmit";
      shape = "emit1";
      arity = 2;
    } else if (name === "emit" && count === 3) {
      field = "eventEmitterEmit";
      shape = "emit3";
      arity = 3;
    }
    if (
      shape === undefined ||
      (shape !== "pop" && arity === 0) ||
      count < arity
    )
      return undefined;
    usesIntrinsicCalls = true;
    const evaluated: Expression[] = [];
    if (preEvaluated !== undefined) {
      for (const item of preEvaluated) {
        if (item === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
        evaluated.push(item);
      }
    } else {
      for (const arg of args) {
        if (arg === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
        evaluated.push(temporary(value(arg), true));
      }
    }
    const intrinsics =
      loopIntrinsics !== undefined
        ? copyIdentifier(loopIntrinsics, span)
        : member(id("$errors"), "intrinsicFunctions", span);
    const and = (left: Expression, right: Expression): Expression =>
      scalarBinary("&&", left, right, span);
    // Compare the general callee directly against the realm's intrinsic
    // reference: `target` is already an OrdinaryObject | undefined, so a tag-5
    // pointer match avoids viewTypeofObject's descriptor check. A realm that
    // never installed the builtin leaves its field undefined, which must miss.
    const calleeValue =
      callee.kind === "identifier" ? callee : temporary(callee, true);
    const is = (property: string): Expression => {
      const hoisted = loopIntrinsicFields.get(property);
      const target =
        hoisted !== undefined
          ? copyIdentifier(hoisted, span)
          : temporary(member(intrinsics, property, span));
      return and(
        scalarBinary("!==", target, id("undefined", span), span),
        scalarBinary("===", copyIdentifier(calleeValue, span), target, span),
      );
    };
    const operand = (index: number): Expression => {
      const found = evaluated[index];
      if (found === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      return found;
    };
    const numbers = (test: Expression, through: number): Expression => {
      for (let index = 0; index < through; index++)
        test = and(test, numberOperand(operand(index), span));
      return test;
    };
    const base =
      receiver.kind === "identifier" ? receiver : temporary(receiver, true);
    let test: Expression;
    let inline: Expression | undefined = undefined;
    let effect: Expression | undefined = undefined;
    let consequentFn: ((resultName: string) => void) | undefined = undefined;
    if (shape === "math") {
      if (field === undefined) throw "intrinsic field invariant";
      test = numbers(is(field), arity);
      const operands: Expression[] = [];
      for (let index = 0; index < arity; index++)
        operands.push(copyIdentifier(operand(index), span));
      inline =
        name === "pow"
          ? runtimeCall("numberPower", operands, span)
          : {
              ...at(span),
              kind: "call",
              callee: member(id("Math", span), name, span),
              arguments: operands,
            };
    } else if (shape === "push") {
      // A packed append's new length, or -1 for the ordinary call.
      // Try the zero-capture inlineable fast path first, falling back to
      // scriptArrayPush for capacity growth, epoch validation, or non-numbers.
      const length = temporary(scalarNumber(-1, span), false, true);
      if (length.kind !== "identifier") throw "push temporary invariant";
      statements.push({
        ...at(span),
        kind: "if",
        test: is("arrayPush"),
        consequent: block(
          nestedStatements(() => {
            const fast = temporary(
              runtimeCall(
                "scriptArrayPushFast",
                [
                  runtimeCall(
                    "viewTypeofObject",
                    [copyIdentifier(base, span)],
                    span,
                  ),
                  copyIdentifier(operand(0), span),
                  id("$errors"),
                ],
                span,
              ),
            );
            statements.push(
              assignTo(
                length.name,
                scalarBranch(
                  scalarBinary(">=", fast, scalarNumber(0, span), span),
                  copyIdentifier(fast, span),
                  runtimeCall(
                    "scriptArrayPush",
                    [
                      copyIdentifier(base, span),
                      copyIdentifier(operand(0), span),
                      id("$errors"),
                    ],
                    span,
                  ),
                  span,
                ),
                span,
              ),
            );
          }),
          span,
        ),
        alternate: undefined,
      });
      test = scalarBinary(
        ">=",
        copyIdentifier(length, span),
        scalarNumber(0, span),
        span,
      );
      inline = copyIdentifier(length, span);
    } else if (shape === "pop") {
      // A dense packed pop's value, or the private miss sentinel for the
      // ordinary call.
      const miss = member(id("$errors"), "arrayPopMiss", span);
      const popped = temporary(
        scalarBranch(
          is("arrayPop"),
          runtimeCall(
            "scriptArrayPop",
            [copyIdentifier(base, span), id("$errors")],
            span,
          ),
          miss,
          span,
        ),
        true,
      );
      test = scalarBinary(
        "!==",
        popped,
        member(id("$errors"), "arrayPopMiss", span),
        span,
      );
      inline = copyIdentifier(popped, span);
    } else if (shape === "number") {
      test = numbers(is("number"), 1);
      inline = copyIdentifier(operand(0), span);
    } else if (
      shape === "atomics-add" ||
      shape === "atomics-load" ||
      shape === "atomics-store"
    ) {
      if (field === undefined) throw "intrinsic field invariant";
      let hoistedView: Expression | undefined = undefined;
      const firstArg = args[0];
      if (firstArg !== undefined && firstArg.kind === "identifier") {
        const binding = localBindingReferences.get(firstArg.start);
        if (binding !== undefined) {
          const slot = localSlots.get(binding);
          if (slot !== undefined && slot.kind === "identifier")
            hoistedView = loopAtomicsViews.get(slot.name);
        }
      }
      if (hoistedView !== undefined) {
        const idx = operand(1);
        const viewReady = and(
          is(field),
          scalarBinary(
            "!==",
            copyIdentifier(hoistedView, span),
            id("undefined", span),
            span,
          ),
        );
        const idxReady = and(
          numberOperand(idx, span),
          and(
            scalarBinary(
              "===",
              scalarBinary(
                "|",
                copyIdentifier(idx, span),
                scalarNumber(0, span),
                span,
              ),
              copyIdentifier(idx, span),
              span,
            ),
            and(
              scalarBinary(
                ">=",
                copyIdentifier(idx, span),
                scalarNumber(0, span),
                span,
              ),
              scalarBinary(
                "<",
                copyIdentifier(idx, span),
                member(copyIdentifier(hoistedView, span), "length", span),
                span,
              ),
            ),
          ),
        );
        if (shape === "atomics-load") {
          test = and(viewReady, idxReady);
          inline = scalarBinary(
            "|",
            {
              ...at(span),
              kind: "call",
              callee: member(id("Atomics", span), "load", span),
              arguments: [
                copyIdentifier(hoistedView, span),
                scalarBinary(
                  "|",
                  copyIdentifier(idx, span),
                  scalarNumber(0, span),
                  span,
                ),
              ],
            },
            scalarNumber(0, span),
            span,
          );
        } else if (shape === "atomics-add") {
          const val = operand(2);
          test = and(and(viewReady, idxReady), numberOperand(val, span));
          inline = scalarBinary(
            "|",
            {
              ...at(span),
              kind: "call",
              callee: member(id("Atomics", span), "add", span),
              arguments: [
                copyIdentifier(hoistedView, span),
                scalarBinary(
                  "|",
                  copyIdentifier(idx, span),
                  scalarNumber(0, span),
                  span,
                ),
                scalarBinary(
                  ">>>",
                  copyIdentifier(val, span),
                  scalarNumber(0, span),
                  span,
                ),
              ],
            },
            scalarNumber(0, span),
            span,
          );
        } else {
          const val = operand(2);
          test = and(
            and(viewReady, idxReady),
            and(
              numberOperand(val, span),
              scalarBinary(
                "===",
                scalarBinary(
                  "|",
                  copyIdentifier(val, span),
                  scalarNumber(0, span),
                  span,
                ),
                copyIdentifier(val, span),
                span,
              ),
            ),
          );
          inline = scalarBinary(
            "|",
            {
              ...at(span),
              kind: "call",
              callee: member(id("Atomics", span), "store", span),
              arguments: [
                copyIdentifier(hoistedView, span),
                scalarBinary(
                  "|",
                  copyIdentifier(idx, span),
                  scalarNumber(0, span),
                  span,
                ),
                scalarBinary(
                  ">>>",
                  copyIdentifier(val, span),
                  scalarNumber(0, span),
                  span,
                ),
              ],
            },
            scalarNumber(0, span),
            span,
          );
        }
      } else {
        const helper =
          shape === "atomics-add"
            ? "scriptAtomicsAddFast"
            : shape === "atomics-load"
              ? "scriptAtomicsLoadFast"
              : "scriptAtomicsStoreFast";
        const argsList =
          shape === "atomics-load"
            ? [
                copyIdentifier(operand(0), span),
                copyIdentifier(operand(1), span),
                id("$errors"),
              ]
            : [
                copyIdentifier(operand(0), span),
                copyIdentifier(operand(1), span),
                copyIdentifier(operand(2), span),
                id("$errors"),
              ];
        const guard =
          shape === "atomics-load"
            ? and(is(field), numberOperand(operand(1), span))
            : and(
                is(field),
                and(
                  numberOperand(operand(1), span),
                  numberOperand(operand(2), span),
                ),
              );
        const fast = temporary(
          scalarBranch(
            guard,
            runtimeCall(helper, argsList, span),
            scalarNumber(4294967296, span),
            span,
          ),
        );
        test = scalarBinary(
          "!==",
          copyIdentifier(fast, span),
          scalarNumber(4294967296, span),
          span,
        );
        inline = copyIdentifier(fast, span);
      }
    } else if (shape === "string") {
      if (field === undefined) throw "intrinsic field invariant";
      test = numbers(and(is(field), categoryOperand(base, "string", span)), 1);
      if (name === "charCodeAt") {
        // For in-range indices (0 <= idx < 2^31), `idx | 0` matches
        // ToIntegerOrInfinity(idx) and lets codegen emit inline UTF-16 ldrh.
        const idx = operand(0);
        inline = scalarBranch(
          and(
            scalarBinary(
              ">=",
              copyIdentifier(idx, span),
              scalarNumber(0, span),
              span,
            ),
            scalarBinary(
              "<",
              copyIdentifier(idx, span),
              scalarNumber(2147483648, span),
              span,
            ),
          ),
          {
            ...at(span),
            kind: "call",
            callee: member(copyIdentifier(base, span), name, span),
            arguments: [
              scalarBinary(
                "|",
                copyIdentifier(idx, span),
                scalarNumber(0, span),
                span,
              ),
            ],
          },
          {
            ...at(span),
            kind: "call",
            callee: member(copyIdentifier(base, span), name, span),
            arguments: [copyIdentifier(idx, span)],
          },
          span,
        );
      } else {
        inline = {
          ...at(span),
          kind: "call",
          callee: member(copyIdentifier(base, span), name, span),
          arguments: [copyIdentifier(operand(0), span)],
        };
      }
    } else if (shape === "emit1" || shape === "emit3") {
      const cacheField = shape === "emit1" ? "emit1Cache" : "emit3Cache";
      const cache = temporary(
        scalarBranch(
          is("eventEmitterEmit"),
          member(intrinsics, cacheField, span),
          id("undefined", span),
          span,
        ),
      );
      test = and(
        scalarBinary("!==", cache, id("undefined", span), span),
        and(
          scalarBinary(
            "===",
            copyIdentifier(base, span),
            member(copyIdentifier(cache, span), "receiver", span),
            span,
          ),
          and(
            scalarBinary(
              "===",
              copyIdentifier(operand(0), span),
              member(copyIdentifier(cache, span), "name", span),
              span,
            ),
            scalarBinary(
              "===",
              member(
                loopAgent !== undefined
                  ? copyIdentifier(loopAgent, span)
                  : member(id("$errors"), "agent", span),
                "activeContext",
                span,
              ),
              member(copyIdentifier(cache, span), "context", span),
              span,
            ),
          ),
        ),
      );
      consequentFn = (resultName) => {
        if (shape === "emit1") {
          statements.push({
            ...at(span),
            kind: "expression",
            expression: {
              ...at(span),
              kind: "call",
              scriptCall: true,
              callee: member(copyIdentifier(cache, span), "scriptInvoke", span),
              arguments: [
                member(copyIdentifier(cache, span), "slot", span),
                copyIdentifier(base, span),
                id("undefined", span),
                id("undefined", span),
                copyIdentifier(operand(1), span),
              ],
            },
          });
        } else {
          for (let li = 0; li < 3; li++) {
            statements.push({
              ...at(span),
              kind: "expression",
              expression: {
                ...at(span),
                kind: "call",
                scriptCall: true,
                callee: member(
                  copyIdentifier(cache, span),
                  "script" + String(li),
                  span,
                ),
                arguments: [
                  member(copyIdentifier(cache, span), "fn" + String(li), span),
                  copyIdentifier(base, span),
                  id("undefined", span),
                  id("undefined", span),
                  copyIdentifier(operand(1), span),
                  copyIdentifier(operand(2), span),
                ],
              },
            });
          }
        }
        statements.push(
          assignTo(
            resultName,
            { ...at(span), kind: "boolean", value: true },
            span,
          ),
        );
      };
    } else {
      // A collection method: the receiver's storage when the callee is the
      // builtin and the receiver has that storage. When the enclosing loop
      // preheader already hoisted the loop-invariant receiver's internal map/set
      // storage (which is immutable once created), read it directly.
      let hoistedCollection:
        | {
            readonly mapData: Expression | undefined;
            readonly setData: Expression | undefined;
          }
        | undefined =
        base.kind === "identifier" ? loopCollections.get(base.name) : undefined;
      if (hoistedCollection === undefined && target.kind === "member") {
        const targetObject = target.object;
        if (targetObject.kind === "identifier") {
          const binding = localBindingReferences.get(targetObject.start);
          if (binding !== undefined) {
            const slot = localSlots.get(binding);
            if (slot !== undefined && slot.kind === "identifier")
              hoistedCollection = loopCollections.get(slot.name);
          }
        }
      }
      let dataExpr: Expression;
      let useFastCollection = false;
      if (shape === "has") {
        const isMap = temporary(is("mapHas"));
        const isSet = temporary(
          scalarBranch(
            isMap,
            { ...at(span), kind: "boolean", value: false },
            is("setHas"),
            span,
          ),
        );
        const hoistedMap =
          hoistedCollection !== undefined
            ? hoistedCollection.mapData
            : undefined;
        const hoistedSet =
          hoistedCollection !== undefined
            ? hoistedCollection.setData
            : undefined;
        if (hoistedMap !== undefined && hoistedSet !== undefined) {
          useFastCollection = true;
          dataExpr = scalarBranch(
            isMap,
            copyIdentifier(hoistedMap, span),
            scalarBranch(
              isSet,
              copyIdentifier(hoistedSet, span),
              id("undefined", span),
              span,
            ),
            span,
          );
        } else {
          const view = runtimeCall("viewTypeofObject", [base], span);
          const slots = temporary(
            scalarBranch(
              scalarBinary("||", isMap, isSet, span),
              optionalMember(
                optionalMember(view, "internalRareSlots", span),
                "internalExoticSlots",
                span,
              ),
              id("undefined", span),
              span,
            ),
          );
          dataExpr = scalarBranch(
            isMap,
            optionalMember(slots, "internalMapData", span),
            optionalMember(slots, "internalSetData", span),
            span,
          );
        }
      } else {
        const hoistedSlot =
          hoistedCollection === undefined
            ? undefined
            : shape === "set"
              ? hoistedCollection.setData
              : hoistedCollection.mapData;
        if (hoistedSlot !== undefined) {
          useFastCollection = true;
          dataExpr = scalarBranch(
            is(field ?? ""),
            copyIdentifier(hoistedSlot, span),
            id("undefined", span),
            span,
          );
        } else {
          const view = runtimeCall("viewTypeofObject", [base], span);
          dataExpr = scalarBranch(
            is(field ?? ""),
            optionalMember(
              optionalMember(
                optionalMember(view, "internalRareSlots", span),
                "internalExoticSlots",
                span,
              ),
              shape === "set" ? "internalSetData" : "internalMapData",
              span,
            ),
            id("undefined", span),
            span,
          );
        }
      }
      const data = temporary(dataExpr);
      test = scalarBinary("!==", data, id("undefined", span), span);
      const operation =
        shape === "has"
          ? "scriptMapHas"
          : shape === "set"
            ? "scriptSetAdd"
            : name === "get"
              ? "scriptMapGet"
              : "scriptMapSet";
      const operands: Expression[] = [copyIdentifier(data, span)];
      for (let index = 0; index < arity; index++)
        operands.push(copyIdentifier(operand(index), span));
      const copyOperands = (): Expression[] =>
        operands.map((arg) => copyIdentifier(arg, span));
      if (useFastCollection && operation === "scriptMapHas") {
        consequentFn = (resultName) => {
          const fast = temporary(
            scalarBranch(
              numberOperand(operand(0), span),
              runtimeCall("scriptMapHasFast", operands, span),
              scalarNumber(-1, span),
              span,
            ),
          );
          statements.push(
            assignTo(
              resultName,
              scalarBranch(
                scalarBinary(">=", fast, scalarNumber(0, span), span),
                scalarBinary(
                  "===",
                  copyIdentifier(fast, span),
                  scalarNumber(1, span),
                  span,
                ),
                runtimeCall("scriptMapHas", copyOperands(), span),
                span,
              ),
              span,
            ),
          );
        };
      } else if (useFastCollection && operation === "scriptMapGet") {
        consequentFn = (resultName) => {
          const fast = temporary(
            scalarBranch(
              numberOperand(operand(0), span),
              runtimeCall("scriptMapGetFast", operands, span),
              id("undefined", span),
              span,
            ),
          );
          statements.push(
            assignTo(
              resultName,
              scalarBranch(
                scalarBinary("!==", fast, id("undefined", span), span),
                copyIdentifier(fast, span),
                runtimeCall("scriptMapGet", copyOperands(), span),
                span,
              ),
              span,
            ),
          );
        };
      } else if (useFastCollection && operation === "scriptMapSet") {
        effect = scalarBranch(
          and(
            and(
              numberOperand(operand(0), span),
              numberOperand(operand(1), span),
            ),
            runtimeCall("scriptMapSetFast", operands, span),
          ),
          { ...at(span), kind: "boolean", value: false },
          runtimeCall("scriptMapSet", copyOperands(), span),
          span,
        );
        inline = copyIdentifier(base, span);
      } else if (useFastCollection && operation === "scriptSetAdd") {
        effect = scalarBranch(
          and(
            numberOperand(operand(0), span),
            runtimeCall("scriptSetAddFast", operands, span),
          ),
          id("undefined", span),
          runtimeCall("scriptSetAdd", copyOperands(), span),
          span,
        );
        inline = copyIdentifier(base, span);
      } else if (operation === "scriptMapHas" || operation === "scriptMapGet") {
        inline = runtimeCall(operation, operands, span);
      } else {
        effect = runtimeCall(operation, operands, span);
        inline = copyIdentifier(base, span);
      }
    }
    const result = temporary(id("undefined", span), true, true);
    if (result.kind !== "identifier") throw "intrinsic temporary invariant";
    const fallback = nestedStatements(() =>
      statements.push(
        assignTo(
          result.name,
          invoke(callee, base, args, span, evaluated),
          span,
        ),
      ),
    );
    const emitConsequent = consequentFn;
    let consequent: Statement[];
    if (emitConsequent !== undefined) {
      consequent = nestedStatements(() => emitConsequent(result.name));
    } else {
      if (inline === undefined) throw "intrinsic inline invariant";
      consequent = [];
      if (effect !== undefined) {
        consequent.push({
          ...at(span),
          kind: "expression",
          expression: effect,
        });
      }
      consequent.push(assignTo(result.name, inline, span));
    }
    statements.push({
      ...at(span),
      kind: "if",
      test,
      consequent: block(consequent, span),
      alternate: block(fallback, span),
    });
    return result;
  }
  function argumentList(args: readonly Expression[], span: Span): Expression {
    if (!args.some((argument) => argument?.kind === "spread")) {
      const elements: Expression[] = [];
      for (const argument of args) {
        if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
        elements.push(temporary(value(argument), true));
      }
      return { ...at(span), kind: "array", elements };
    }
    const list = temporary(
      { ...at(span), kind: "array", elements: [] },
      false,
      false,
      { ...at(span), kind: "array", element: named("unknown") },
    );
    for (const argument of args) {
      if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
      if (argument.kind === "spread") {
        expression(
          runtimeCall(
            "appendScriptArguments",
            [
              list,
              temporary(value(argument.value), true),
              id("$errors"),
              member(id("$global"), "hooks", argument),
            ],
            argument,
          ),
        );
      } else {
        const initialized = temporary(value(argument), true);
        expression({
          ...at(argument),
          kind: "call",
          callee: member(list, "push", argument),
          arguments: [initialized],
        });
      }
    }
    return list;
  }
  /** In a native entry's body, a value computed by `listed` when the entry
   * was called with a materialized list, else by `actual`. */
  function selectByInvocation(
    listName: string,
    listed: () => Expression,
    actual: () => Expression,
    span: Span,
  ): Expression {
    const result = temporary(id("undefined", span), true, true);
    const branch = (compute: () => Expression): BlockStatement => {
      const start = statements.length;
      expression({
        ...at(span),
        kind: "assignment",
        target: result,
        value: compute(),
      });
      return {
        ...at(span),
        kind: "block",
        statements: statements.splice(start),
      };
    };
    const consequent = branch(listed);
    const alternate = branch(actual);
    statements.push({
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "!==",
        left: id(listName, span),
        right: id("undefined", span),
      },
      consequent,
      alternate,
    });
    return result;
  }
  function invokePrepared(
    callee: Expression,
    receiver: Expression,
    arguments_: readonly Expression[],
    span: Span,
  ): Expression {
    return invokeList(
      callee,
      receiver,
      { ...at(span), kind: "array", elements: arguments_ },
      span,
    );
  }
  function isTailCall(span: Span): boolean {
    return tailEnds.get(span.start) === span.end;
  }
  function invokeList(
    callee: Expression,
    receiver: Expression,
    arguments_: Expression,
    span: Span,
  ): Expression {
    if (isTailCall(span)) {
      const request = (): Expression => {
        const result = temporary(
          runtimeCall(
            "requestSourceTailCall",
            [
              callee,
              receiver,
              arguments_,
              member(id("$global"), "object", span),
              id("$errors"),
            ],
            span,
          ),
        );
        check(member(result, "error", span), span);
        return member(result, "value", span);
      };
      // In a native entry's body only a list invocation has a trampoline
      // to request from; one with actual operands calls ordinarily (the
      // callee's own tail calls then trampoline in its list entry).
      const listName = nativeListName;
      if (listName === undefined) return request();
      return selectByInvocation(
        listName,
        request,
        (): Expression => {
          if (arguments_.kind === "array") {
            const elements = arguments_.elements;
            let simple = elements.length <= 2;
            if (simple) {
              for (const element of elements) {
                if (element === undefined || element.kind === "spread") {
                  simple = false;
                  break;
                }
              }
            }
            if (simple) {
              usesRegisterCalls = true;
              const first: Expression = elements[0] ?? id("undefined", span);
              const second: Expression = elements[1] ?? id("undefined", span);
              return runtimeCall(
                "callRegisterObjectValue",
                [
                  id("$errors", span),
                  scalarNumber(elements.length, span),
                  callee,
                  receiver,
                  first,
                  second,
                ],
                span,
              );
            }
          }
          return checkedRuntimeValue(
            "callObjectValue",
            [
              callee,
              receiver,
              arguments_,
              member(id("$global"), "object", span),
            ],
            span,
          );
        },
        span,
      );
    }
    return checkedRuntimeValue(
      "callObjectValue",
      [callee, receiver, arguments_, member(id("$global"), "object", span)],
      span,
    );
  }
  function optionalChainValue(
    node: Expression,
    deleting: boolean,
  ): { value: Expression; receiver: Expression } {
    const result = temporary(
      deleting
        ? { ...at(node), kind: "boolean", value: true }
        : id("undefined", node),
      true,
      true,
    );
    const resultReceiver = temporary(id("undefined", node), true, true);
    const steps: Expression[] = [];
    let base = node;
    while (
      base.kind === "member" ||
      base.kind === "index" ||
      base.kind === "call"
    ) {
      if (base.kind === "call") {
        if (base.callee.kind === "super") break;
        steps.push(base);
        base = base.callee;
      } else {
        if (base.object.kind === "super") break;
        steps.push(base);
        base = base.object;
      }
    }
    const initial = callTarget(base);
    let current = initial.value,
      receiver = initial.receiver;
    let reference: AssignmentReference | undefined;
    const guards: { start: number; base: Expression; span: Span }[] = [];
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (step === undefined) throw "CHAIN_STEP_INVARIANT";
      if (reference !== undefined) {
        current = readAssignment(reference, step.kind === "call");
        receiver = reference.superReceiver ?? reference.base;
      }
      const previous = temporary(current, true);
      if (
        (step.kind === "call" ||
          step.kind === "member" ||
          step.kind === "index") &&
        step.optional
      )
        guards.push({ start: statements.length, base: previous, span: step });
      if (step.kind === "call") {
        current = isDirectEvalCandidate(step)
          ? invokeEvalCandidate(previous, receiver, step.arguments, step)
          : invoke(previous, receiver, step.arguments, step);
        receiver = id("undefined", step);
        reference = undefined;
      } else {
        reference = propertyReference(previous, step);
        current = id("undefined", step);
      }
    }
    const finalValue: Expression =
      reference === undefined
        ? deleting
          ? { ...at(node), kind: "boolean", value: true }
          : current
        : deleting
          ? deleteAssignment(reference, node)
          : readAssignment(reference);
    expression({
      ...at(node),
      kind: "assignment",
      target: result,
      value: finalValue,
    });
    if (!deleting && reference !== undefined) {
      const finalReceiver: Expression =
        reference.superReceiver ?? reference.base;
      expression({
        ...at(node),
        kind: "assignment",
        target: resultReceiver,
        value: finalReceiver,
      });
    }
    for (let i = guards.length - 1; i >= 0; i--) {
      const guard = guards[i];
      if (guard === undefined) throw "CHAIN_GUARD_INVARIANT";
      const consequent: BlockStatement = {
        ...at(guard.span),
        kind: "block",
        statements: statements.splice(guard.start),
      };
      statements.push({
        ...at(guard.span),
        kind: "if",
        test: {
          ...at(guard.span),
          kind: "unary",
          operator: "!",
          operand: logicalTest("??", guard.base, guard.span),
        },
        consequent,
        alternate: undefined,
      });
    }
    return { value: result, receiver: resultReceiver };
  }

  /** Runtime-compiled entries call the operation's fused `OrThrow` helper,
   * which completes the result as `check` does and returns the value. */
  function fusedResultCall(
    name: string,
    args: readonly Expression[],
    span: Span,
  ): Expression | undefined {
    const realm = compactResults ? fusedResultRealm(name) : undefined;
    if (realm === undefined) return undefined;
    const arguments_: Expression[] = realm === 2 ? [id("$errors")] : [];
    for (const argument of args) {
      if (argument === undefined) throw "FUSED_RESULT_ARGUMENT_INVARIANT";
      arguments_.push(argument);
    }
    if (realm === 1) arguments_.push(id("$errors"));
    return runtimeCall(name + "OrThrow", arguments_, span);
  }
  function checkedRuntimeValue(
    name: string,
    args: readonly Expression[],
    span: Span,
  ): Expression {
    const fused = fusedResultCall(name, args, span);
    if (fused !== undefined) {
      const r = temporary(fused);
      return r;
    }
    const result = temporary(runtimeCall(name, args, span));
    check(member(result, "error", span), span);
    return member(result, "value", span);
  }
  /** An operation whose result is only an error kind. */
  function checkedRuntimeCompletion(
    name: string,
    args: readonly Expression[],
    span: Span,
  ): void {
    const fused = fusedResultCall(name, args, span);
    if (fused !== undefined) expression(fused);
    else check(temporary(runtimeCall(name, args, span)), span);
  }
  function checkedOperatorValue(
    name: string,
    args: readonly Expression[],
    span: Span,
  ): Expression {
    const arguments_ = args.slice();
    arguments_.push(member(id("$global"), "hooks", span));
    arguments_.push(id("$errors"));
    return checkedRuntimeValue(name, arguments_, span);
  }
  function arithmeticOperator(operator: string): boolean {
    return [
      "+",
      "-",
      "*",
      "**",
      "/",
      "%",
      "&",
      "|",
      "^",
      "<<",
      ">>",
      ">>>",
    ].includes(operator);
  }
  function scalarBinary(
    operator: string,
    left: Expression,
    right: Expression,
    span: Span,
  ): Expression {
    return { ...at(span), kind: "binary", operator, left, right };
  }
  function scalarBranch(
    test: Expression,
    consequent: Expression,
    alternate: Expression,
    span: Span,
  ): Expression {
    return { ...at(span), kind: "conditional", test, consequent, alternate };
  }
  function categoryOperand(
    value: Expression,
    category: string,
    span: Span,
  ): Expression {
    const tested: Expression = {
      ...at(span),
      kind: "unary",
      operator: "typeof",
      operand: value,
      generalTag: category === "object" ? true : undefined,
    };
    return scalarBinary("===", tested, text(category, span), span);
  }
  function numberOperand(value: Expression, span: Span): Expression {
    return categoryOperand(value, "number", span);
  }
  function scalarNumber(value: number, span: Span): Expression {
    return { ...at(span), kind: "number", value, raw: "" + value };
  }
  function nullOperand(value: Expression, span: Span): Expression {
    return scalarBinary("===", value, { ...at(span), kind: "null" }, span);
  }
  function undefinedOperand(value: Expression, span: Span): Expression {
    return scalarBinary("===", value, id("undefined", span), span);
  }
  function ungroup(node: Expression): Expression {
    let inner = node;
    while (inner.kind === "group") inner = inner.expression;
    return inner;
  }
  function isNullishLiteral(expression: Expression): boolean {
    const node = ungroup(expression);
    return (
      node.kind === "null" ||
      (node.kind === "unary" && node.operator === "void") ||
      (node.kind === "identifier" && undefinedReads.has(node.start))
    );
  }
  function isNullishOperand(subject: Expression, span: Span): Expression {
    return scalarBinary(
      "||",
      nullOperand(subject, span),
      undefinedOperand(subject, span),
      span,
    );
  }
  function nonNullishMatchesNullish(
    subject: Expression,
    span: Span,
  ): Expression {
    if (!htmlDDAObjects) {
      excludesHTMLDDAObjects = true;
      return { ...at(span), kind: "boolean", value: false };
    }
    usesNullishEquality = true;
    return scalarBinary(
      "&&",
      categoryOperand(subject, "object", span),
      objectRuntime("scriptIsHTMLDDA", [subject], span),
      span,
    );
  }
  function nullishEquality(subject: Expression, span: Span): Expression {
    const nullish = isNullishOperand(subject, span);
    if (!htmlDDAObjects) {
      excludesHTMLDDAObjects = true;
      return nullish;
    }
    return scalarBranch(
      nullish,
      { ...at(span), kind: "boolean", value: true },
      nonNullishMatchesNullish(subject, span),
      span,
    );
  }
  function negate(value: Expression, span: Span): Expression {
    return { ...at(span), kind: "unary", operator: "!", operand: value };
  }
  function looseEquality(
    left: Expression,
    right: Expression,
    span: Span,
  ): Expression {
    usesLooseEqualityFallback = true;
    return runtimeCall(
      "looselyEqualOrThrow",
      [left, right, member(id("$global"), "hooks", span), id("$errors")],
      span,
    );
  }
  function literalComparison(
    node: Expression & { readonly kind: "binary" },
  ): Expression | undefined {
    const equal = node.operator === "===" || node.operator === "==";
    const strict = node.operator === "===" || node.operator === "!==";
    const left = ungroup(node.left),
      right = ungroup(node.right);
    if (strict) {
      const literal = left.kind === "string" ? left : right;
      const tested = literal === left ? right : left;
      if (
        literal.kind === "string" &&
        tested.kind === "unary" &&
        tested.operator === "typeof" &&
        (literal.value === "number" ||
          literal.value === "boolean" ||
          literal.value === "string")
      ) {
        const operand = ungroup(tested.operand);
        const subject =
          operand.kind === "identifier"
            ? identifierValue(operand.name, operand, true)
            : value(operand);
        const matches = categoryOperand(subject, literal.value, node);
        return equal ? matches : negate(matches, node);
      }
    }
    const leftLiteral = isNullishLiteral(left);
    const rightLiteral = isNullishLiteral(right);
    if (leftLiteral || rightLiteral) {
      // Evaluating void still evaluates its operand in source order.
      const first = left.kind === "null" ? left : temporary(value(left), true);
      const second =
        right.kind === "null" ? right : temporary(value(right), true);
      const subject = leftLiteral ? second : first;
      const literal = leftLiteral ? left : right;
      const matches = strict
        ? literal.kind === "null"
          ? nullOperand(subject, node)
          : undefinedOperand(subject, node)
        : nullishEquality(subject, node);
      return equal ? matches : negate(matches, node);
    }
    if (strict) return undefined;
    const leftUndefined =
      left.kind === "identifier" && left.name === "undefined";
    const rightUndefined =
      right.kind === "identifier" && right.name === "undefined";
    if (!leftUndefined && !rightUndefined) return undefined;
    const first = temporary(value(left), true);
    const second = temporary(value(right), true);
    const matches = scalarBranch(
      undefinedOperand(leftUndefined ? first : second, node),
      nullishEquality(leftUndefined ? second : first, node),
      looseEquality(first, second, node),
      node,
    );
    return equal ? matches : negate(matches, node);
  }
  function bothNumbers(
    left: Expression,
    right: Expression,
    span: Span,
  ): Expression {
    return scalarBinary(
      "&&",
      numberOperand(left, span),
      numberOperand(right, span),
      span,
    );
  }
  function immediateNumberOperand(value: Expression, span: Span): Expression {
    return scalarBinary(
      "||",
      scalarBinary(
        "||",
        categoryOperand(value, "boolean", span),
        nullOperand(value, span),
        span,
      ),
      undefinedOperand(value, span),
      span,
    );
  }
  function primitiveNumberOperand(value: Expression, span: Span): Expression {
    return scalarBinary(
      "||",
      numberOperand(value, span),
      immediateNumberOperand(value, span),
      span,
    );
  }
  /** These primitive categories have no observable ToNumber effects. */
  function primitiveNumber(value: Expression, span: Span): Expression {
    const zero = scalarNumber(0, span);
    return scalarBranch(
      numberOperand(value, span),
      value,
      scalarBranch(
        categoryOperand(value, "boolean", span),
        scalarBranch(value, scalarNumber(1, span), zero, span),
        scalarBranch(nullOperand(value, span), zero, id("NaN", span), span),
        span,
      ),
      span,
    );
  }
  function truthy(value: Expression, span: Span): Expression {
    const fallback = objectRuntime("scriptBoolean", [value], span);
    if (compactResults) return fallback;
    const falsy: Expression = { ...at(span), kind: "boolean", value: false };
    let nonNullish = fallback;
    if (!htmlDDAObjects) {
      excludesHTMLDDAObjects = true;
      nonNullish = scalarBranch(
        runtimeCall("isOrdinaryObject", [value], span),
        { ...at(span), kind: "boolean", value: true },
        fallback,
        span,
      );
    }
    return scalarBranch(
      categoryOperand(value, "boolean", span),
      value,
      scalarBranch(
        numberOperand(value, span),
        scalarBinary(
          "&&",
          scalarBinary("!==", value, scalarNumber(0, span), span),
          scalarBinary("===", value, value, span),
          span,
        ),
        scalarBranch(
          scalarBinary(
            "||",
            nullOperand(value, span),
            undefinedOperand(value, span),
            span,
          ),
          falsy,
          nonNullish,
          span,
        ),
        span,
      ),
      span,
    );
  }
  function conditionValue(input: Expression, span: Span): Expression {
    const node = ungroup(input);
    if (
      !compactResults &&
      (node.kind === "boolean" ||
        (node.kind === "unary" && node.operator === "!") ||
        (node.kind === "binary" &&
          [
            "==",
            "!=",
            "===",
            "!==",
            "<",
            "<=",
            ">",
            ">=",
            "in",
            "instanceof",
          ].includes(node.operator)))
    )
      return value(node);
    if (
      !compactResults &&
      node.kind === "call" &&
      !node.optional &&
      inlineCandidatePlan !== undefined &&
      scalarObjectSlots.size === 0 &&
      !checkMethodCalls &&
      argumentsForwarding === undefined &&
      !isTailCall(node) &&
      currentInlineCount < maxInlineSitesPerFunction &&
      currentInlineNodes < maxInlineNodesPreCheck &&
      !node.arguments.some((argument) => argument?.kind === "spread")
    ) {
      const target = ungroup(node.callee);
      const isCallForward =
        nativeScriptCalls &&
        target.kind === "member" &&
        !target.private &&
        !target.optional &&
        target.property === "call";
      const targetBinding =
        target.kind === "identifier"
          ? localBindingReferences.get(target.start)
          : undefined;
      const isNumericLeaf =
        targetBinding !== undefined && numericLeaves.has(targetBinding);
      if (!isCallForward && !isNumericLeaf && !isDirectEvalCandidate(node)) {
        if (
          nativeScriptCalls &&
          !compactResults &&
          target.kind === "member" &&
          !target.optional &&
          !target.private &&
          ungroup(target.object).kind !== "super"
        ) {
          const dispatchedBool = emitShapeDispatchedMemberCall(
            node,
            target,
            true,
          );
          if (dispatchedBool !== undefined) return dispatchedBool;
        }
        const candidates = selectMethodCandidates(
          inlineCandidatePlan,
          target,
          currentFunctionStart,
          node.arguments.length,
        );
        if (
          candidates !== undefined &&
          candidates.length > 0 &&
          candidatesAlwaysReturnBoolean(candidates)
        ) {
          const evaluated = callTarget(node.callee, checkMethodCalls);
          const callee = temporary(evaluated.value, true);
          const actuals = node.arguments.map((argument) => {
            if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
            return temporary(value(argument), true);
          });
          const inlResName = "$inlRes" + serial++;
          const inlDoneName = "$inlDone" + serial++;
          const inlStmts = emitInlineCandidates(
            inlineCandidatePlan,
            candidates,
            callee,
            evaluated.receiver,
            actuals,
            inlResName,
            inlDoneName,
            node,
            0,
            activeInlineSpans,
            makeInlineEmitterContext(),
            false,
            undefined,
            undefined,
            undefined,
            target.kind === "member" &&
              !target.optional &&
              target.object.kind === "this" &&
              receiverIsOrdinary &&
              derivedContext === undefined,
            undefined,
            undefined,
            undefined,
            false,
            undefined,
            undefined,
            false,
            true,
          );
          const emittedNodes =
            inlStmts !== undefined && inlStmts.length > 0
              ? countInlineAstNodes(inlStmts)
              : 0;
          const siteNodeLimit =
            candidates.length === 1
              ? maxMonomorphicInlineCallNodesPerSite
              : maxInlineCallNodesPerSite;
          if (
            inlStmts !== undefined &&
            inlStmts.length > 0 &&
            emittedNodes <= siteNodeLimit &&
            currentInlineNodes + emittedNodes <= maxInlineCallTotalNodes
          ) {
            currentInlineCount++;
            currentInlineNodes += emittedNodes;
            statements.push({
              ...at(node),
              kind: "variable",
              mode: "let",
              exported: false,
              declarations: [
                {
                  ...at(node),
                  name: inlResName,
                  type: named("boolean"),
                  initializer: { ...at(node), kind: "boolean", value: false },
                },
              ],
            });
            statements.push({
              ...at(node),
              kind: "variable",
              mode: "let",
              exported: false,
              declarations: [
                {
                  ...at(node),
                  name: inlDoneName,
                  type: named("boolean"),
                  initializer: { ...at(node), kind: "boolean", value: false },
                },
              ],
            });
            for (const s of inlStmts) statements.push(s);
            const fallbackStart = statements.length;
            const slowIntrinsic = invokeIntrinsic(
              target,
              callee,
              evaluated.receiver,
              node.arguments,
              node,
              actuals,
            );
            const slow =
              slowIntrinsic !== undefined
                ? slowIntrinsic
                : invoke(
                    callee,
                    evaluated.receiver,
                    node.arguments,
                    node,
                    actuals,
                  );
            expression({
              ...at(node),
              kind: "assignment",
              target: id(inlResName, node),
              value: truthy(temporary(slow, true), span),
            });
            const fallbackBlock: BlockStatement = {
              ...at(node),
              kind: "block",
              statements: statements.splice(fallbackStart),
            };
            statements.push({
              ...at(node),
              kind: "if",
              test: negate(id(inlDoneName, node), node),
              consequent: fallbackBlock,
              alternate: undefined,
            });
            return id(inlResName, node);
          }
          const missedIntrinsic = invokeIntrinsic(
            target,
            callee,
            evaluated.receiver,
            node.arguments,
            node,
            actuals,
          );
          const missedVal =
            missedIntrinsic !== undefined
              ? missedIntrinsic
              : invoke(
                  callee,
                  evaluated.receiver,
                  node.arguments,
                  node,
                  actuals,
                );
          return truthy(temporary(missedVal, true), span);
        }
      }
    }
    return truthy(temporary(value(input), true), span);
  }
  function strictEqual(
    left: Expression,
    right: Expression,
    span: Span,
  ): Expression {
    const fallback = runtimeCall("scriptStrictEqual", [left, right], span);
    if (compactResults) return fallback;
    const different: Expression = {
      ...at(span),
      kind: "boolean",
      value: false,
    };
    const matched = scalarBinary("===", left, right, span);
    return scalarBranch(
      numberOperand(left, span),
      scalarBranch(numberOperand(right, span), matched, different, span),
      scalarBranch(
        categoryOperand(left, "boolean", span),
        scalarBranch(
          categoryOperand(right, "boolean", span),
          matched,
          different,
          span,
        ),
        scalarBranch(
          nullOperand(left, span),
          nullOperand(right, span),
          scalarBranch(
            undefinedOperand(left, span),
            undefinedOperand(right, span),
            fallback,
            span,
          ),
          span,
        ),
        span,
      ),
      span,
    );
  }
  /** Already evaluated primitive pairs can bypass ToPrimitive and overload
   * dispatch. String concatenation still uses the backend's string storage. */
  function directFixedCell(
    target: AssignmentReference,
  ): Expression | undefined {
    const fixedBinding = target.fixedBinding;
    if (fixedBinding === undefined) return undefined;
    const binding = boundBindings[fixedBinding];
    if (
      binding === undefined ||
      binding.kind === "import" ||
      !binding.mutable ||
      hasBindingContract(target)
    )
      return undefined;
    return target.base;
  }
  function binaryOperation(
    operator: string,
    left: Expression,
    right: Expression,
    span: Span,
    directCell?: Expression,
  ): Expression {
    const args = [text(operator, span), left, right];
    if (compactResults)
      return checkedOperatorValue("binaryObjectValueOperation", args, span);
    if (operator === "**") {
      usesRelationalFallback = true;
      return temporary(
        runtimeCall(
          "binaryObjectValueOperationOrThrow",
          [
            text(operator, span),
            left,
            right,
            member(id("$global"), "hooks", span),
            id("$errors"),
          ],
          span,
        ),
      );
    }
    if (
      operator === "<" ||
      operator === "<=" ||
      operator === ">" ||
      operator === ">="
    ) {
      usesRelationalFallback = true;
      const immediatePair = scalarBinary(
        "&&",
        primitiveNumberOperand(left, span),
        primitiveNumberOperand(right, span),
        span,
      );
      const fallback = scalarBinary(
        "===",
        runtimeCall(
          "binaryObjectValueOperationOrThrow",
          [
            text(operator, span),
            left,
            right,
            member(id("$global"), "hooks", span),
            id("$errors"),
          ],
          span,
        ),
        { ...at(span), kind: "boolean", value: true },
        span,
      );
      return scalarBranch(
        bothNumbers(left, right, span),
        scalarBinary(operator, left, right, span),
        scalarBranch(
          immediatePair,
          scalarBinary(
            operator,
            primitiveNumber(left, span),
            primitiveNumber(right, span),
            span,
          ),
          fallback,
          span,
        ),
        span,
      );
    }
    const result = temporary(id("undefined", span), true, true);
    function assigned(value: Expression, isNumber: boolean = false): Statement {
      if (directCell === undefined)
        return {
          ...at(span),
          kind: "expression",
          expression: {
            ...at(span),
            kind: "assignment",
            target: result,
            value,
          },
        };
      const cell = directCell;
      return {
        ...at(span),
        kind: "block",
        statements: nestedStatements(() => {
          const v = temporary(
            value,
            !isNumber,
            false,
            isNumber ? named("number") : undefined,
          );
          storeSlot(member(cell, "value", span), v, span);
          storeSlot(result, v, span);
        }),
      };
    }
    const start = statements.length;
    usesRelationalFallback = true;
    const general = temporary(
      runtimeCall(
        "binaryObjectValueOperationOrThrow",
        [
          text(operator, span),
          left,
          right,
          member(id("$global"), "hooks", span),
          id("$errors"),
        ],
        span,
      ),
    );
    if (directCell !== undefined)
      storeSlot(member(directCell, "value", span), general, span);
    statements.push({
      ...at(span),
      kind: "expression",
      expression: {
        ...at(span),
        kind: "assignment",
        target: result,
        value: general,
      },
    });
    const slow: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(start),
    };
    const primitive: Statement = {
      ...at(span),
      kind: "if",
      test: scalarBinary(
        "&&",
        primitiveNumberOperand(left, span),
        primitiveNumberOperand(right, span),
        span,
      ),
      consequent: assigned(
        scalarBinary(
          operator,
          primitiveNumber(left, span),
          primitiveNumber(right, span),
          span,
        ),
        true,
      ),
      alternate: slow,
    };
    const nonNumeric: Statement =
      operator === "+"
        ? {
            ...at(span),
            kind: "if",
            test: scalarBinary(
              "&&",
              categoryOperand(left, "string", span),
              categoryOperand(right, "string", span),
              span,
            ),
            consequent: assigned(scalarBinary("+", left, right, span)),
            alternate: primitive,
          }
        : primitive;
    statements.push({
      ...at(span),
      kind: "if",
      test: scalarBinary(
        "&&",
        numberOperand(left, span),
        numberOperand(right, span),
        span,
      ),
      consequent: assigned(scalarBinary(operator, left, right, span), true),
      alternate: nonNumeric,
    });
    return result;
  }
  function unaryOperation(
    operator: string,
    operand: Expression,
    span: Span,
  ): Expression {
    const args = [text(operator, span), operand];
    if (compactResults)
      return checkedOperatorValue("unaryObjectValueOperation", args, span);
    const result = temporary(id("undefined", span), true, true);
    const start = statements.length;
    usesUnaryFallback = true;
    const fallback = temporary(
      runtimeCall(
        "unaryObjectValueOperationOrThrow",
        [
          text(operator, span),
          operand,
          member(id("$global"), "hooks", span),
          id("$errors"),
        ],
        span,
      ),
    );
    storeSlot(result, fallback, span);
    const alternate: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(start),
    };
    const numeric: Expression = {
      ...at(span),
      kind: "unary",
      operator,
      operand: primitiveNumber(operand, span),
    };
    statements.push({
      ...at(span),
      kind: "if",
      test: primitiveNumberOperand(operand, span),
      consequent: {
        ...at(span),
        kind: "expression",
        expression: {
          ...at(span),
          kind: "assignment",
          target: result,
          value: numeric,
        },
      },
      alternate,
    });
    return result;
  }
  function updateAssignment(
    target: AssignmentReference,
    previous: Expression,
    node: Expression & { readonly kind: "update" },
  ): Expression {
    function genericUpdate(): Expression {
      const result = temporary(
        runtimeCall(
          "updateObjectValue",
          [
            text(node.operator, node),
            previous,
            member(id("$global"), "hooks", node),
            id("$errors"),
          ],
          node,
        ),
      );
      check(member(result, "error", node), node);
      return result;
    }
    if (compactResults) {
      const result = genericUpdate();
      const assigned = temporary(member(result, "value", node), true);
      writeAssignment(target, assigned, true);
      return node.prefix ? assigned : member(result, "previous", node);
    }
    const directCell = directFixedCell(target);
    const assigned = temporary(id("undefined", node), true, true);
    const old = node.prefix
      ? undefined
      : temporary(id("undefined", node), true, true);
    const start = statements.length;
    const generic = genericUpdate();
    const slowValue = temporary(member(generic, "value", node), true);
    if (directCell !== undefined)
      storeSlot(member(directCell, "value", node), slowValue, node);
    storeSlot(assigned, slowValue, node);
    if (old !== undefined)
      storeSlot(old, member(generic, "previous", node), node);
    const slow: BlockStatement = {
      ...at(node),
      kind: "block",
      statements: statements.splice(start),
    };
    function updateNumber(numeric: Expression): BlockStatement {
      const value = temporary(numeric, false, false, named("number"));
      const next = temporary(
        scalarBinary(
          "+",
          value,
          scalarNumber(node.operator === "++" ? 1 : -1, node),
          node,
        ),
        false,
        false,
        named("number"),
      );
      if (directCell !== undefined)
        storeSlot(member(directCell, "value", node), next, node);
      storeSlot(assigned, next, node);
      if (old !== undefined) storeSlot(old, value, node);
      return {
        ...at(node),
        kind: "block",
        statements: statements.splice(start),
      };
    }
    const numeric = updateNumber(previous);
    const converted = updateNumber(primitiveNumber(previous, node));
    statements.push({
      ...at(node),
      kind: "if",
      test: numberOperand(previous, node),
      consequent: numeric,
      alternate: {
        ...at(node),
        kind: "if",
        test: immediateNumberOperand(previous, node),
        consequent: converted,
        alternate: slow,
      },
    });
    if (directCell === undefined) writeAssignment(target, assigned, true);
    return old ?? assigned;
  }
  function logicalTest(
    operator: string,
    result: Expression,
    span: Span,
  ): Expression {
    if (operator === "&&") return truthy(result, span);
    if (operator === "||")
      return {
        ...at(span),
        kind: "unary",
        operator: "!",
        operand: truthy(result, span),
      };
    const isNull: Expression = {
      ...at(span),
      kind: "binary",
      operator: "===",
      left: result,
      right: { ...at(span), kind: "null" },
    };
    const isUndefined: Expression = {
      ...at(span),
      kind: "binary",
      operator: "===",
      left: result,
      right: id("undefined", span),
    };
    return {
      ...at(span),
      kind: "binary",
      operator: "||",
      left: isNull,
      right: isUndefined,
    };
  }
  function finish(
    error: Expression,
    result: Expression,
    span: Span,
  ): Expression {
    return {
      ...at(span),
      kind: "call",
      callee: id("finishScriptExecution"),
      arguments: [id("$errors"), error, result],
      typeArguments: [],
    };
  }
  function retainedSource(span: Span): Expression {
    return sourceText === undefined
      ? id("undefined", span)
      : text(sourceText.slice(span.start, span.end), span);
  }
  function retainSource(fn: Expression, span: Span): Expression {
    return sourceText === undefined
      ? fn
      : runtimeCall("retainFunctionSource", [fn, retainedSource(span)], span);
  }
  /** The first executable contracts use the built-in primitive categories. */
  function contract(type: TypeNode | undefined): number {
    if (!checkContracts || type === undefined) return 0;
    return resolvePrimitiveContractMask(type, typeEnv, activeTypeParameters);
  }
  /** The primitive categories a parameter's declared type accepts, or 0. */
  function parameterContractMask(parameter: Parameter): number {
    if (parameter.kind === "pattern-parameter" || parameter.rest) return 0;
    const mask = contract(parameter.type);
    return mask !== 0 && parameter.optional
      ? mask | primitiveContractBit("undefined")
      : mask;
  }
  /** The declared type of a named parameter, including the undefined an
   * optional one accepts. */
  function parameterContractType(parameter: Parameter): TypeNode | undefined {
    if (parameter.kind === "pattern-parameter") return undefined;
    const type = parameter.type;
    if (type === undefined || !parameter.optional) return type;
    return {
      kind: "union",
      members: [
        type,
        {
          kind: "named",
          name: "undefined",
          start: type.start,
          end: type.end,
        },
      ],
      start: type.start,
      end: type.end,
    };
  }
  /** Whether binding `parameter` checks its argument. */
  function hasParameterContract(parameter: Parameter): boolean {
    return (
      parameterContractMask(parameter) !== 0 ||
      buildValueContractSchema(
        parameterContractType(parameter),
        parameter,
        false,
      ) !== undefined
    );
  }
  /** An argument (or the default that replaced it) checked against the
   * parameter's declared type. The elements of a rest parameter with a
   * primitive element type were checked in the argument list. */
  function parameterValue(
    incoming: Expression,
    parameter: Parameter,
  ): Expression {
    const mask = parameterContractMask(parameter);
    if (mask !== 0) return checkedContract(incoming, mask, parameter);
    const type = parameterContractType(parameter);
    if (
      type === undefined ||
      (parameter.kind !== "pattern-parameter" &&
        parameter.rest &&
        type.kind === "array" &&
        contract(type.element) !== 0)
    )
      return incoming;
    return recordContract(incoming, type, parameter, false) ?? incoming;
  }
  function buildValueContractSchema(
    annotation: TypeNode | undefined,
    span: Span,
    markUsed: boolean = true,
  ): Expression | undefined {
    if (!checkContracts || annotation === undefined) return undefined;
    const rootAnnotation: TypeNode = annotation;
    function index(value: number): Expression {
      return { ...at(span), kind: "number", value, raw: String(value) };
    }
    function flag(value: boolean): Expression {
      return { ...at(span), kind: "boolean", value };
    }
    function array(elements: readonly Expression[]): Expression {
      return { ...at(span), kind: "array", elements };
    }
    let keyUncacheable = false;
    function typeKey(node: TypeNode, depth: number = 0): string {
      if (depth > 12) {
        keyUncacheable = true;
        return "?";
      }
      switch (node.kind) {
        case "group":
          return typeKey(node.type, depth + 1);
        case "named": {
          const args = node.arguments;
          if (args === undefined || args.length === 0) {
            if (
              activeTypeParameters.has(node.name) ||
              node.name === "any" ||
              node.name === "unknown" ||
              node.name === "void"
            )
              return "N:unknown";
          }
          let canonicalName = node.name;
          if (contractPool !== undefined) {
            const owned = typeOwners.get(node.name);
            if (owned !== undefined) {
              canonicalName = owned;
            } else if (
              (isStructuralErrorClass(node.name) ||
                isIntrinsicContractClass(node.name) ||
                isBuiltinContractClass(node.name)) &&
              (containsWith ||
                dynamicBindings ||
                declaredBindingNames.has(node.name))
            ) {
              canonicalName = (moduleId ?? "") + "$dyn#" + node.name;
            }
          }
          if (args === undefined || args.length === 0)
            return "N:" + canonicalName;
          const parts: string[] = [];
          for (const a of args) {
            if (a !== undefined) parts.push(typeKey(a, depth + 1));
          }
          return "N:" + canonicalName + "<" + parts.join(",") + ">";
        }
        case "literal": {
          const v = node.value;
          return typeof v === "string"
            ? "L:s:" + String(v.length) + ":" + v
            : typeof v === "number"
              ? "L:n:" + String(v)
              : v
                ? "L:b:1"
                : "L:b:0";
        }
        case "array":
          return (
            (node.readonly ? "RA:" : "A:") + typeKey(node.element, depth + 1)
          );
        case "tuple": {
          const parts: string[] = [];
          for (const e of node.elements) {
            if (e !== undefined) parts.push(typeKey(e, depth + 1));
          }
          return (node.readonly ? "RT:[" : "T:[") + parts.join(",") + "]";
        }
        case "union":
        case "intersection": {
          const parts: string[] = [];
          for (const m of node.members) {
            if (m !== undefined) parts.push(typeKey(m, depth + 1));
          }
          return (
            (node.kind === "union" ? "U:(" : "I:(") + parts.join("|") + ")"
          );
        }
        case "object": {
          const parts: string[] = [];
          for (const p of node.properties) {
            if (p === undefined || p.computed) continue;
            parts.push(
              (p.readonly ? "r" : "") +
                (p.optional ? "?" : "!") +
                String(p.name.length) +
                ":" +
                p.name +
                "=" +
                typeKey(p.type, depth + 1),
            );
          }
          if (node.indexSignatures !== undefined) {
            for (const idx of node.indexSignatures) {
              if (idx === undefined) continue;
              parts.push(
                (idx.readonly ? "ri[" : "i[") +
                  typeKey(idx.keyType, depth + 1) +
                  "]=" +
                  typeKey(idx.valueType, depth + 1),
              );
            }
          }
          if (node.call !== undefined)
            parts.push("c:" + typeKey(node.call, depth + 1));
          if (node.construct !== undefined) parts.push("n:1");
          return "O:{" + parts.join(";") + "}";
        }
        case "type-operator":
          return "OP:" + node.operator + ":" + typeKey(node.type, depth + 1);
        case "indexed-access":
          return (
            "IX:" +
            typeKey(node.object, depth + 1) +
            "[" +
            typeKey(node.index, depth + 1) +
            "]"
          );
        case "function":
          return "FN:" + typeKey(node.returnType, depth + 1);
        case "type-predicate":
          return node.asserts === true ? "TP:a" : "TP:b";
        default:
          keyUncacheable = true;
          return "K:" + node.kind + "@?";
      }
    }
    let retryLocal = false;
    function buildIntoTable(useShared: boolean):
      | {
          readonly first: number;
          readonly types: Expression[];
          readonly shared: boolean;
        }
      | undefined {
      const types: Expression[] = useShared ? sharedContractRules : [];
      const ruleKinds: string[] = useShared ? sharedContractRuleKinds : [];
      const unionMembers: Map<number, number[]> = useShared
        ? sharedContractUnionMembers
        : new Map<number, number[]>();
      const seenKeys: Map<string, number> = useShared
        ? sharedContractRuleKeys
        : new Map<string, number>();
      const seenNodes = new Map<TypeNode, number>();
      let localUnknownId = -1;
      const addedKeys: string[] = [];
      const addedUnions: number[] = [];
      const addedNodes: TypeNode[] = [];
      const outerSavedLen = types.length;
      const outerSavedUnknownId = useShared
        ? contractPool !== undefined
          ? contractPool.unknownId
          : sharedContractUnknownId
        : localUnknownId;
      let usesLocalScope = false;
      const resolvingAliases = new Set<string>();

      function getUnknownId(): number {
        if (!useShared) return localUnknownId;
        return contractPool !== undefined
          ? contractPool.unknownId
          : sharedContractUnknownId;
      }
      function setUnknownId(value: number): void {
        if (!useShared) {
          localUnknownId = value;
        } else if (contractPool !== undefined) {
          contractPool.unknownId = value;
        } else {
          sharedContractUnknownId = value;
        }
      }
      function rollbackTo(
        savedLen: number,
        savedKeysLen: number,
        savedUnionsLen: number,
        savedNodesLen: number,
        savedUnknownId: number,
      ): void {
        types.length = savedLen;
        ruleKinds.length = savedLen;
        setUnknownId(savedUnknownId);
        while (addedKeys.length > savedKeysLen) {
          const k = addedKeys.pop();
          if (k !== undefined) seenKeys.delete(k);
        }
        while (addedUnions.length > savedUnionsLen) {
          const u = addedUnions.pop();
          if (u !== undefined) unionMembers.delete(u);
        }
        while (addedNodes.length > savedNodesLen) {
          const n = addedNodes.pop();
          if (n !== undefined) seenNodes.delete(n);
        }
      }
      function classTargetArrow(name: string): Expression {
        usesLocalScope = true;
        const activeClass = currentClassConstructor;
        const body: Expression =
          activeClass !== undefined && activeClass.name === name
            ? { ...activeClass.expr }
            : call(
                "getIdentifierValue",
                [
                  id("$scope", span),
                  text(name, span),
                  flag(true),
                  id("$errors", span),
                  flag(true),
                ],
                span,
              );
        return {
          ...at(span),
          kind: "arrow",
          parameters: [],
          returnType: named("unknown"),
          body,
        };
      }
      function unknownRuleIndex(): number {
        const existing = seenKeys.get("N:unknown");
        if (existing !== undefined) return existing;
        const cached = getUnknownId();
        if (cached >= 0) return cached;
        const id_ = types.length;
        setUnknownId(id_);
        seenKeys.set("N:unknown", id_);
        addedKeys.push("N:unknown");
        ruleKinds.push("unknown");
        types.push(object(["kind"], [text("unknown", span)], span));
        return id_;
      }
      function buildObjectRule(
        shape: ResolvedObjectShape,
        depth: number,
      ): { readonly kind: string; readonly expr: Expression } | undefined {
        const callSig = shape.call;
        if (
          callSig !== undefined &&
          shape.construct === undefined &&
          shape.properties.length === 0 &&
          shape.indexSignatures.length === 0
        ) {
          let resultId = -1;
          if (callSig.kind === "function") {
            const res = rule(callSig.returnType, depth + 1);
            if (res !== undefined && ruleKinds[res] !== "unknown")
              resultId = res;
          }
          return {
            kind: "function",
            expr:
              resultId >= 0
                ? object(
                    ["kind", "result"],
                    [text("function", span), index(resultId)],
                    span,
                  )
                : object(["kind"], [text("function", span)], span),
          };
        }
        const fields: Expression[] = [];
        for (const field of shape.properties) {
          if (field === undefined || field.computed) continue;
          let fieldType = rule(field.type, depth + 1);
          if (fieldType === undefined) fieldType = unknownRuleIndex();
          fields.push(
            object(
              ["name", "value", "required", "readonly"],
              [
                text(field.name, span),
                index(fieldType),
                flag(!field.optional),
                flag(field.readonly),
              ],
              span,
            ),
          );
        }
        let stringIndexId = -1;
        let readonlyStringIndex = false;
        let numberIndexId = -1;
        let readonlyNumberIndex = false;
        for (const idx of shape.indexSignatures) {
          if (idx === undefined) continue;
          let kt = idx.keyType;
          while (kt.kind === "group") kt = kt.type;
          if (
            kt.kind === "named" &&
            kt.name === "string" &&
            stringIndexId < 0
          ) {
            const valId = rule(idx.valueType, depth + 1);
            if (valId !== undefined) {
              stringIndexId = valId;
              readonlyStringIndex = idx.readonly;
            }
          } else if (
            kt.kind === "named" &&
            kt.name === "number" &&
            numberIndexId < 0
          ) {
            const valId = rule(idx.valueType, depth + 1);
            if (valId !== undefined) {
              numberIndexId = valId;
              readonlyNumberIndex = idx.readonly;
            }
          }
        }
        let callResultId = -1;
        if (callSig !== undefined && callSig.kind === "function") {
          const res = rule(callSig.returnType, depth + 1);
          if (res !== undefined && ruleKinds[res] !== "unknown")
            callResultId = res;
        }
        const keys: string[] = [
          "kind",
          "stringIndex",
          "readonlyIndex",
          "fields",
        ];
        const vals: Expression[] = [
          text("object", span),
          index(stringIndexId),
          flag(readonlyStringIndex),
          array(fields),
        ];
        if (numberIndexId >= 0) {
          keys.push("numberIndex", "readonlyNumberIndex");
          vals.push(index(numberIndexId), flag(readonlyNumberIndex));
        }
        if (shape.call !== undefined) {
          keys.push("callable");
          vals.push(flag(true));
          if (callResultId >= 0) {
            keys.push("callResult");
            vals.push(index(callResultId));
          }
        }
        if (shape.construct !== undefined) {
          keys.push("constructible");
          vals.push(flag(true));
        }
        if (shape.implicitIndex) {
          keys.push("implicitIndex");
          vals.push(flag(true));
        }
        return {
          kind: "object",
          expr: object(keys, vals, span),
        };
      }
      function emitInto(id_: number, type: TypeNode, depth: number): boolean {
        if (depth > 24) return false;
        if (type.kind === "group") return emitInto(id_, type.type, depth + 1);
        if (type.kind === "type-predicate") {
          const kind = type.asserts === true ? "unknown" : "boolean";
          ruleKinds[id_] = kind;
          types[id_] = object(["kind"], [text(kind, span)], span);
          return true;
        }
        if (type.kind === "this-type") {
          const activeClass = currentClassConstructor;
          if (activeClass === undefined) return false;
          ruleKinds[id_] = "instance";
          types[id_] = object(
            ["kind", "target"],
            [text("instance", span), classTargetArrow(activeClass.name)],
            span,
          );
          return true;
        }
        if (type.kind === "function") {
          let resultId = -1;
          const res = rule(type.returnType, depth + 1);
          if (res !== undefined && ruleKinds[res] !== "unknown") resultId = res;
          ruleKinds[id_] = "function";
          types[id_] =
            resultId >= 0
              ? object(
                  ["kind", "result"],
                  [text("function", span), index(resultId)],
                  span,
                )
              : object(["kind"], [text("function", span)], span);
          return true;
        }
        if (type.kind === "literal") {
          const literal = type.value;
          ruleKinds[id_] = "literal";
          types[id_] = object(
            ["kind", "value"],
            [
              text("literal", span),
              typeof literal === "string"
                ? text(literal, span)
                : typeof literal === "number"
                  ? index(literal)
                  : flag(literal),
            ],
            span,
          );
          return true;
        }
        if (type.kind === "array") {
          const element = rule(type.element, depth + 1);
          if (element === undefined) return false;
          ruleKinds[id_] = "array-elements";
          types[id_] = object(
            ["kind", "element", "readonly"],
            [
              text("array-elements", span),
              index(element),
              flag(type.readonly === true),
            ],
            span,
          );
          return true;
        }
        if (type.kind === "tuple") {
          if (type.variadic === true) return false;
          const elements: Expression[] = [];
          for (const el of type.elements) {
            if (el === undefined) return false;
            const elemId = rule(el, depth + 1);
            if (elemId === undefined) return false;
            elements.push(index(elemId));
          }
          ruleKinds[id_] = "tuple";
          types[id_] = object(
            ["kind", "elements", "readonly"],
            [
              text("tuple", span),
              array(elements),
              flag(type.readonly === true),
            ],
            span,
          );
          return true;
        }
        if (type.kind === "union") {
          const memberIds: number[] = [];
          const memberSeen = new Set<number>();
          for (const part of type.members) {
            if (part === undefined) return false;
            const memberId = rule(part, depth + 1);
            if (memberId === undefined) return false;
            if (ruleKinds[memberId] === "unknown") {
              ruleKinds[id_] = "unknown";
              types[id_] = object(["kind"], [text("unknown", span)], span);
              return true;
            }
            const nested =
              memberId !== id_ ? unionMembers.get(memberId) : undefined;
            if (nested !== undefined) {
              for (const sub of nested) {
                if (sub !== undefined && !memberSeen.has(sub)) {
                  memberSeen.add(sub);
                  memberIds.push(sub);
                }
              }
            } else if (!memberSeen.has(memberId)) {
              memberSeen.add(memberId);
              memberIds.push(memberId);
            }
          }
          unionMembers.set(id_, memberIds);
          addedUnions.push(id_);
          const members: Expression[] = [];
          for (const memberId of memberIds) members.push(index(memberId));
          ruleKinds[id_] = "union";
          types[id_] = object(
            ["kind", "members"],
            [text("union", span), array(members)],
            span,
          );
          return true;
        }
        if (type.kind === "object" || type.kind === "intersection") {
          const shape = resolveObjectShape(type, typeEnv);
          if (shape === undefined) return false;
          const built = buildObjectRule(shape, depth);
          if (built === undefined) return false;
          ruleKinds[id_] = built.kind;
          types[id_] = built.expr;
          return true;
        }
        if (type.kind === "indexed-access") {
          let indexNode = type.index;
          while (indexNode.kind === "group") indexNode = indexNode.type;
          if (indexNode.kind === "literal") {
            const indexVal = indexNode.value;
            if (typeof indexVal === "string") {
              const shape = resolveObjectShape(type.object, typeEnv);
              if (shape !== undefined) {
                for (const prop of shape.properties) {
                  if (prop !== undefined && prop.name === indexVal) {
                    const target: TypeNode =
                      prop.optional === true
                        ? {
                            kind: "union",
                            members: [
                              prop.type,
                              {
                                kind: "named",
                                name: "undefined",
                                start: type.start,
                                end: type.end,
                              },
                            ],
                            start: type.start,
                            end: type.end,
                          }
                        : prop.type;
                    return emitInto(id_, target, depth + 1);
                  }
                }
              }
            }
          }
          return false;
        }
        if (type.kind === "type-operator" && type.operator === "keyof") {
          const shape = resolveObjectShape(type.type, typeEnv);
          if (
            shape !== undefined &&
            shape.indexSignatures.length === 0 &&
            shape.properties.length > 0
          ) {
            const members: Expression[] = [];
            for (const prop of shape.properties) {
              if (prop === undefined || prop.computed) return false;
              const litId = rule(
                {
                  kind: "literal",
                  value: prop.name,
                  start: type.start,
                  end: type.end,
                },
                depth + 1,
              );
              if (litId === undefined) return false;
              members.push(index(litId));
            }
            ruleKinds[id_] = "union";
            types[id_] = object(
              ["kind", "members"],
              [text("union", span), array(members)],
              span,
            );
            return true;
          }
          return false;
        }
        if (type.kind !== "named") return false;
        if (activeTypeParameters.has(type.name)) {
          ruleKinds[id_] = "unknown";
          types[id_] = object(["kind"], [text("unknown", span)], span);
          return true;
        }
        const argCount = type.arguments?.length ?? 0;
        if (argCount === 0) {
          if (
            type.name === "any" ||
            type.name === "unknown" ||
            type.name === "void"
          ) {
            ruleKinds[id_] = "unknown";
            types[id_] = object(["kind"], [text("unknown", span)], span);
            return true;
          }
          if (
            type.name === "number" ||
            type.name === "string" ||
            type.name === "boolean" ||
            type.name === "undefined" ||
            type.name === "null" ||
            type.name === "bigint" ||
            type.name === "symbol" ||
            type.name === "never"
          ) {
            ruleKinds[id_] = type.name;
            types[id_] = object(["kind"], [text(type.name, span)], span);
            return true;
          }
          if (type.name === "object") {
            ruleKinds[id_] = "non-primitive";
            types[id_] = object(["kind"], [text("non-primitive", span)], span);
            return true;
          }
          if (type.name === "Function") {
            ruleKinds[id_] = "function";
            types[id_] = object(["kind"], [text("function", span)], span);
            return true;
          }
        }
        if (
          (type.name === "Array" || type.name === "ReadonlyArray") &&
          argCount === 1
        ) {
          const elemArg = type.arguments?.[0];
          if (elemArg === undefined) return false;
          const element = rule(elemArg, depth + 1);
          if (element === undefined) return false;
          ruleKinds[id_] = "array-elements";
          types[id_] = object(
            ["kind", "element", "readonly"],
            [
              text("array-elements", span),
              index(element),
              flag(type.name === "ReadonlyArray"),
            ],
            span,
          );
          return true;
        }
        if (
          (type.name === "Map" || type.name === "ReadonlyMap") &&
          argCount === 2
        ) {
          const keyArg = type.arguments?.[0];
          const valueArg = type.arguments?.[1];
          if (keyArg === undefined || valueArg === undefined) return false;
          const keyId = rule(keyArg, depth + 1);
          if (keyId === undefined) return false;
          const valueId = rule(valueArg, depth + 1);
          if (valueId === undefined) return false;
          ruleKinds[id_] = "map";
          types[id_] = object(
            ["kind", "key", "value", "readonly"],
            [
              text("map", span),
              index(keyId),
              index(valueId),
              flag(type.name === "ReadonlyMap"),
            ],
            span,
          );
          return true;
        }
        if (
          (type.name === "Set" || type.name === "ReadonlySet") &&
          argCount === 1
        ) {
          const elemArg = type.arguments?.[0];
          if (elemArg === undefined) return false;
          const elemId = rule(elemArg, depth + 1);
          if (elemId === undefined) return false;
          ruleKinds[id_] = "set";
          types[id_] = object(
            ["kind", "element", "readonly"],
            [
              text("set", span),
              index(elemId),
              flag(type.name === "ReadonlySet"),
            ],
            span,
          );
          return true;
        }
        if (type.name === "Readonly" && argCount === 1) {
          const inner = type.arguments?.[0];
          if (inner !== undefined) {
            let unwrapped = inner;
            while (unwrapped.kind === "group") unwrapped = unwrapped.type;
            if (unwrapped.kind === "array")
              return emitInto(id_, { ...unwrapped, readonly: true }, depth + 1);
            if (unwrapped.kind === "tuple")
              return emitInto(id_, { ...unwrapped, readonly: true }, depth + 1);
          }
        }
        if (type.name === "NonNullable" && argCount === 1) {
          const inner = type.arguments?.[0];
          if (inner === undefined) return false;
          let unwrapped = inner;
          while (unwrapped.kind === "group") unwrapped = unwrapped.type;
          if (unwrapped.kind === "union") {
            const kept: TypeNode[] = [];
            for (const m of unwrapped.members) {
              if (m === undefined) continue;
              let u = m;
              while (u.kind === "group") u = u.type;
              if (
                u.kind === "named" &&
                (u.arguments?.length ?? 0) === 0 &&
                (u.name === "null" || u.name === "undefined")
              )
                continue;
              kept.push(m);
            }
            if (kept.length === 0) {
              ruleKinds[id_] = "never";
              types[id_] = object(["kind"], [text("never", span)], span);
              return true;
            }
            const single = kept[0];
            if (kept.length === 1 && single !== undefined)
              return emitInto(id_, single, depth + 1);
            return emitInto(id_, { ...unwrapped, members: kept }, depth + 1);
          }
          return emitInto(id_, unwrapped, depth + 1);
        }
        if (
          type.name === "Record" ||
          type.name === "Readonly" ||
          type.name === "Partial" ||
          type.name === "Required" ||
          type.name === "Pick" ||
          type.name === "Omit"
        ) {
          const shape = resolveObjectShape(type, typeEnv);
          if (shape === undefined) return false;
          const built = buildObjectRule(shape, depth);
          if (built === undefined) return false;
          ruleKinds[id_] = built.kind;
          types[id_] = built.expr;
          return true;
        }
        const alias = typeEnv.aliases.get(type.name);
        if (alias !== undefined) {
          let target = alias.type;
          if (alias.typeParameters.length !== 0) {
            const subst = buildSubstitution(
              alias.typeParameters,
              type.arguments,
            );
            if (subst === undefined) return false;
            target = substituteTypeNode(target, subst);
          } else if (argCount !== 0) {
            return false;
          }
          return emitInto(id_, target, depth + 1);
        }
        const iface = typeEnv.interfaces.get(type.name);
        if (iface !== undefined) {
          const shape = resolveObjectShape(type, typeEnv);
          if (shape === undefined) return false;
          const built = buildObjectRule(shape, depth);
          if (built === undefined) return false;
          ruleKinds[id_] = built.kind;
          types[id_] = built.expr;
          return true;
        }
        if (typeEnv.classDefinitions.has(type.name)) {
          const classShape = resolveClassObjectShape(
            type.name,
            type.arguments,
            typeEnv,
          );
          if (classShape !== undefined) {
            const built = buildObjectRule(classShape, depth);
            if (built !== undefined) {
              ruleKinds[id_] = built.kind;
              types[id_] = built.expr;
              return true;
            }
          }
        }
        if (
          isStructuralErrorClass(type.name) &&
          !typeEnv.classes.has(type.name) &&
          !containsWith &&
          !dynamicBindings &&
          !declaredBindingNames.has(type.name)
        ) {
          const errorShape = resolveIntrinsicErrorShape(type.name, type);
          if (errorShape !== undefined) {
            const built = buildObjectRule(errorShape, depth);
            if (built !== undefined) {
              ruleKinds[id_] = built.kind;
              types[id_] = built.expr;
              return true;
            }
          }
        }
        if (
          isIntrinsicContractClass(type.name) &&
          !typeEnv.classes.has(type.name) &&
          !containsWith &&
          !dynamicBindings &&
          !declaredBindingNames.has(type.name)
        ) {
          ruleKinds[id_] = "builtin-instance";
          types[id_] = object(
            ["kind", "name"],
            [text("builtin-instance", span), text(type.name, span)],
            span,
          );
          return true;
        }
        if (
          typeEnv.classes.has(type.name) ||
          isBuiltinContractClass(type.name)
        ) {
          ruleKinds[id_] = "instance";
          types[id_] = object(
            ["kind", "target"],
            [text("instance", span), classTargetArrow(type.name)],
            span,
          );
          return true;
        }
        return false;
      }
      function rule(type: TypeNode, depth: number = 0): number | undefined {
        if (depth > 24) return undefined;
        if (type.kind === "group") return rule(type.type, depth + 1);
        keyUncacheable = false;
        const key = typeKey(type, 0);
        if (!keyUncacheable) {
          const existing = seenKeys.get(key);
          if (existing !== undefined) return existing;
          // Forward non-recursive aliases to their underlying named type so
          // local shorthands like `type ObjectRecord = OrdinaryObject<...>`
          // reuse the target type's rule instead of duplicating its fields.
          if (type.kind === "named" && !resolvingAliases.has(key)) {
            const alias = typeEnv.aliases.get(type.name);
            if (alias !== undefined) {
              let target: TypeNode | undefined = alias.type;
              if (alias.typeParameters.length !== 0) {
                const subst = buildSubstitution(
                  alias.typeParameters,
                  type.arguments,
                );
                target =
                  subst === undefined
                    ? undefined
                    : substituteTypeNode(alias.type, subst);
              } else if ((type.arguments?.length ?? 0) !== 0) {
                target = undefined;
              }
              if (target !== undefined) {
                let unwrapped: TypeNode = target;
                while (unwrapped.kind === "group") unwrapped = unwrapped.type;
                if (
                  unwrapped.kind === "named" &&
                  unwrapped.name !== type.name
                ) {
                  resolvingAliases.add(key);
                  const forwarded = rule(unwrapped, depth + 1);
                  resolvingAliases.delete(key);
                  if (forwarded !== undefined) {
                    seenKeys.set(key, forwarded);
                    addedKeys.push(key);
                    return forwarded;
                  }
                }
              }
            }
          }
          const savedLen = types.length;
          const savedKeysLen = addedKeys.length;
          const savedUnionsLen = addedUnions.length;
          const savedNodesLen = addedNodes.length;
          const savedUnknownId = getUnknownId();
          const id_ = types.length;
          seenKeys.set(key, id_);
          addedKeys.push(key);
          ruleKinds.push("pending");
          types.push(object(["kind"], [text("unknown", span)], span));
          if (!emitInto(id_, type, depth)) {
            rollbackTo(
              savedLen,
              savedKeysLen,
              savedUnionsLen,
              savedNodesLen,
              savedUnknownId,
            );
            return undefined;
          }
          return id_;
        }
        const known = seenNodes.get(type);
        if (known !== undefined) return known;
        const savedLen = types.length;
        const savedKeysLen = addedKeys.length;
        const savedUnionsLen = addedUnions.length;
        const savedNodesLen = addedNodes.length;
        const savedUnknownId = getUnknownId();
        const id_ = types.length;
        seenNodes.set(type, id_);
        addedNodes.push(type);
        ruleKinds.push("pending");
        types.push(object(["kind"], [text("unknown", span)], span));
        if (!emitInto(id_, type, depth)) {
          rollbackTo(
            savedLen,
            savedKeysLen,
            savedUnionsLen,
            savedNodesLen,
            savedUnknownId,
          );
          return undefined;
        }
        return id_;
      }
      const first = rule(rootAnnotation, 0);
      if (first === undefined || ruleKinds[first] === "unknown") {
        if (useShared) rollbackTo(outerSavedLen, 0, 0, 0, outerSavedUnknownId);
        return undefined;
      }
      if (useShared && usesLocalScope) {
        rollbackTo(outerSavedLen, 0, 0, 0, outerSavedUnknownId);
        retryLocal = true;
        return undefined;
      }
      return { first, types, shared: useShared };
    }
    keyUncacheable = false;
    let shadowedTypeParam = false;
    if (activeTypeParameters.size > 0) {
      for (const tp of activeTypeParameters) {
        if (
          typeEnv.aliases.has(tp) ||
          typeEnv.interfaces.has(tp) ||
          typeEnv.classes.has(tp) ||
          isIntrinsicContractClass(tp) ||
          isBuiltinContractClass(tp)
        ) {
          shadowedTypeParam = true;
          break;
        }
      }
    }
    const rawCacheKey =
      markUsed && !shadowedTypeParam ? typeKey(rootAnnotation) : undefined;
    const cacheKey =
      rawCacheKey !== undefined && !keyUncacheable ? rawCacheKey : undefined;
    if (cacheKey !== undefined) {
      const cached = hoistedSchemas.get(cacheKey);
      if (cached !== undefined) {
        usesPrimitiveContracts = true;
        return id(cached, span);
      }
    }
    retryLocal = false;
    let built =
      markUsed && cacheKey !== undefined
        ? buildIntoTable(true)
        : buildIntoTable(false);
    if (retryLocal) built = buildIntoTable(false);
    if (built === undefined) return undefined;
    if (markUsed) usesPrimitiveContracts = true;
    if (built.shared && cacheKey !== undefined) {
      if (contractPool !== undefined) usesProgramContractPool = true;
      const schemaName = "$cs" + String(hoistedSchemaStatements.length);
      hoistedSchemas.set(cacheKey, schemaName);
      hoistedSchemaStatements.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: schemaName,
            type: named("ObjectShapeContract"),
            initializer: object(
              ["types", "root"],
              [id("$ct", span), index(built.first)],
              span,
            ),
          },
        ],
      });
      return id(schemaName, span);
    }
    return object(
      ["types", "root"],
      [array(built.types), index(built.first)],
      span,
    );
  }
  function recordContract(
    value: Expression,
    annotation: TypeNode | undefined,
    span: Span,
    enroll: boolean = true,
    enrollReadonly: boolean = true,
  ): Expression | undefined {
    const schema = buildValueContractSchema(annotation, span, true);
    if (schema === undefined) return undefined;
    const args: Expression[] = [
      value,
      schema,
      id("$errors"),
      { ...at(span), kind: "boolean", value: enroll },
    ];
    if (enroll && !enrollReadonly) {
      args.push({ ...at(span), kind: "boolean", value: false });
    }
    return runtimeCall("projectPropertyContract", args, span);
  }
  function contractValue(mask: number, span: Span): Expression {
    usesPrimitiveContracts = true;
    return { ...at(span), kind: "number", value: mask, raw: String(mask) };
  }
  function checkedContract(
    value: Expression,
    mask: number,
    span: Span,
  ): Expression {
    return runtimeCall(
      "checkPrimitiveContract",
      [id("$errors"), value, contractValue(mask, span)],
      span,
    );
  }
  function attachBindingContract(
    recordExpr: Expression,
    name: string,
    declaration: number,
    span: Span,
  ): void {
    if (!checkContracts || directEvalOwners.length === 0) return;
    const mask = bindingContracts.get(declaration);
    const recordAnnotation =
      mask === undefined ? bindingRecordContracts.get(declaration) : undefined;
    if (mask === undefined && recordAnnotation === undefined) return;
    const parameter = "$v" + serial++;
    const paramRef: Expression = {
      ...at(span),
      kind: "identifier",
      name: parameter,
    };
    const checked =
      mask !== undefined
        ? checkedContract(paramRef, mask, span)
        : recordContract(paramRef, recordAnnotation, span);
    if (checked === undefined) return;
    const guard: Expression = {
      ...at(span),
      kind: "arrow",
      parameters: [{ ...at(span), name: parameter, type: named("unknown") }],
      returnType: named("unknown"),
      body: checked,
    };
    expression(
      call("setBindingContract", [recordExpr, text(name, span), guard], span),
    );
  }
  /** The name of a getter or setter function: its key after "get" or "set". */
  function accessorFunctionName(
    kind: "get" | "set",
    key: Expression,
    span: Span,
  ): Expression {
    return {
      ...at(span),
      kind: "binary",
      operator: "+",
      left: text(kind + " ", span),
      right: runtimeCall("propertyFunctionName", [key], span),
    };
  }
  function callable(
    parameters: readonly Parameter[],
    body: Expression | BlockStatement,
    arrow: boolean,
    span: Span,
    options: CallableOptions = {},
  ): Expression {
    const addedTypeParams: string[] = [];
    for (const tp of options.typeParameters ?? []) {
      if (tp !== undefined && !activeTypeParameters.has(tp.name)) {
        activeTypeParameters.add(tp.name);
        addedTypeParams.push(tp.name);
      }
    }
    const derived = options.derived ?? false;
    const generator = options.generator ?? false;
    const isAsync = options.async ?? false;
    const isSuspended = generator || isAsync;
    const resultContract = isSuspended ? 0 : contract(options.resultType);
    const resultSchema =
      !isSuspended && resultContract === 0
        ? buildValueContractSchema(options.resultType, span, true)
        : undefined;
    const declaresResult = resultContract !== 0 || resultSchema !== undefined;
    // Constructors, field initializers, static blocks and dynamic function
    // carriers cannot declare a result.
    if (
      declaresResult &&
      (derived || (options.raw ?? false) || (options.packed ?? false))
    )
      throw "SCRIPT_RESULT_TYPE_INVARIANT";
    const outerResultCheck = activeResultCheck;
    activeResultCheck = !declaresResult
      ? undefined
      : (result, at): Expression =>
          resultContract !== 0
            ? checkedContract(result, resultContract, at)
            : (recordContract(result, options.resultType, at, false) ?? result);
    const outerSuspensionInput = suspensionInput;
    const outerAsyncGeneratorBody = asyncGeneratorBody;
    const outerDisposalScope = disposalScope;
    const outerAnnexVariableRecord = annexVariableRecord;
    annexVariableRecord = undefined;
    disposalScope = undefined;
    const asyncGenerator = generator && (options.async ?? false);
    asyncGeneratorBody = asyncGenerator;
    const annotation = options.resultType;
    const suspendedArguments =
      annotation?.kind === "named" &&
      annotation.name ===
        (generator
          ? asyncGenerator
            ? "AsyncGenerator"
            : "Generator"
          : "Promise")
        ? annotation.arguments
        : undefined;
    const outerYieldContract = yieldContract;
    yieldContract = generator ? contract(suspendedArguments?.[0]) : 0;
    const completionContract = contract(
      suspendedArguments?.[generator ? 1 : 0],
    );
    const resumeContract = generator ? contract(suspendedArguments?.[2]) : 0;
    function exprMaySuspend(expr: Expression | undefined): boolean {
      if (expr === undefined) return false;
      switch (expr.kind) {
        case "await":
        case "yield":
          return true;
        case "identifier":
        case "number":
        case "string":
        case "boolean":
        case "null":
        case "bigint":
        case "regexp":
        case "this":
        case "super":
        case "new-target":
        case "import-meta":
        case "arrow":
        case "function-expression":
        case "elision":
          return false;
        case "binary":
          return exprMaySuspend(expr.left) || exprMaySuspend(expr.right);
        case "assignment":
          return exprMaySuspend(expr.target) || exprMaySuspend(expr.value);
        case "unary":
          return exprMaySuspend(expr.operand);
        case "update":
          return exprMaySuspend(expr.target);
        case "group":
          return exprMaySuspend(expr.expression);
        case "spread":
          return exprMaySuspend(expr.value);
        case "conditional":
          return (
            exprMaySuspend(expr.test) ||
            exprMaySuspend(expr.consequent) ||
            exprMaySuspend(expr.alternate)
          );
        case "call":
        case "new":
          if (exprMaySuspend(expr.callee)) return true;
          for (const arg of expr.arguments)
            if (exprMaySuspend(arg)) return true;
          return false;
        case "member":
          return exprMaySuspend(expr.object);
        case "index":
          return exprMaySuspend(expr.object) || exprMaySuspend(expr.index);
        case "array":
          for (const el of expr.elements) if (exprMaySuspend(el)) return true;
          return false;
        case "object":
          for (const prop of expr.properties) {
            if (prop === undefined) continue;
            if (prop.kind === "spread") {
              if (exprMaySuspend(prop.value)) return true;
            } else {
              if (
                prop.keyExpression !== undefined &&
                exprMaySuspend(prop.keyExpression)
              )
                return true;
              if (exprMaySuspend(prop.value)) return true;
            }
          }
          return false;
        default:
          return true;
      }
    }
    function stmtMaySuspend(stmt: Statement | undefined): boolean {
      if (stmt === undefined) return false;
      switch (stmt.kind) {
        case "empty":
        case "break":
        case "continue":
        case "debugger":
        case "function":
          return false;
        case "return":
          return exprMaySuspend(stmt.expression);
        case "throw":
          return exprMaySuspend(stmt.expression);
        case "expression":
          return exprMaySuspend(stmt.expression);
        case "block":
          for (const child of stmt.statements)
            if (stmtMaySuspend(child)) return true;
          return false;
        case "variable":
          if (stmt.disposal === "async") return true;
          for (const decl of stmt.declarations)
            if (decl !== undefined && exprMaySuspend(decl.initializer))
              return true;
          return false;
        case "if":
          return (
            exprMaySuspend(stmt.test) ||
            stmtMaySuspend(stmt.consequent) ||
            stmtMaySuspend(stmt.alternate)
          );
        case "while":
        case "do-while":
          return exprMaySuspend(stmt.test) || stmtMaySuspend(stmt.body);
        case "for":
          return (
            stmtMaySuspend(stmt.initializer) ||
            exprMaySuspend(stmt.test) ||
            exprMaySuspend(stmt.update) ||
            stmtMaySuspend(stmt.body)
          );
        case "try":
          return (
            stmtMaySuspend(stmt.body) ||
            stmtMaySuspend(stmt.handler?.body) ||
            stmtMaySuspend(stmt.finalizer)
          );
        default:
          return true;
      }
    }
    const raw = options.raw ?? false;
    const directAsync =
      !generator &&
      isAsync &&
      !raw &&
      completionContract === 0 &&
      !(body.kind === "block" ? stmtMaySuspend(body) : exprMaySuspend(body));
    if (directAsync || (isAsync && !generator)) usesDirectAsync = true;
    const suspending = generator || (isAsync && !directAsync);
    const inputName = "$resumeValue" + serial++;
    const kindName = "$resumeKind" + serial++;
    suspensionInput = suspending ? inputName : undefined;
    const method = options.method ?? false,
      inferredName = options.inferredName,
      codeStrict = options.codeStrict ?? strict,
      functionName = options.functionName,
      homeObject = options.homeObject;
    const outerTailEnds = tailEnds;
    const outerInlineCount = currentInlineCount;
    const outerInlineNodes = currentInlineNodes;
    const outerScalarInlineCount = currentScalarInlineCount;
    const outerScalarInlineNodes = currentScalarInlineNodes;
    const outerFunctionStart = currentFunctionStart;
    currentInlineCount = 0;
    currentInlineNodes = 0;
    currentScalarInlineCount = 0;
    currentScalarInlineNodes = 0;
    currentFunctionStart = span.start;
    const addedInlineSpan = !activeInlineSpans.has(span.start);
    if (addedInlineSpan) activeInlineSpans.add(span.start);
    const localTailEnds = new Map<number, number>();
    if (
      !raw &&
      !isSuspended &&
      resultContract === 0 &&
      resultSchema === undefined &&
      !options.baseConstructor
    )
      for (const candidate of collectTailCalls(body, { strict: codeStrict })) {
        if (candidate === undefined) throw "TAIL_POSITION_CALL_INVARIANT";
        if (numericCallAt(candidate) === undefined)
          localTailEnds.set(candidate.start, candidate.end);
      }
    const tailEnabled = localTailEnds.size !== 0;
    if (tailEnabled) usesTailCalls = true;
    tailEnds = localTailEnds;
    const numericLoopBody =
      !compactResults &&
      !raw &&
      !isSuspended &&
      !tailEnabled &&
      !derived &&
      !options.packed &&
      !options.classFieldInitializer &&
      !options.baseConstructor &&
      options.resultType === undefined
        ? numericLoopImplementation(parameters, body, span)
        : undefined;
    const selfDeclarationName = options.selfDeclarationName;
    const numericRecursive =
      numericLoopBody === undefined &&
      selfDeclarationName !== undefined &&
      !compactResults &&
      !raw &&
      !isSuspended &&
      !tailEnabled &&
      !derived &&
      !options.packed &&
      !options.classFieldInitializer &&
      !options.baseConstructor &&
      options.resultType === undefined &&
      withDepth === 0 &&
      !functionHasDirectEval
        ? numericRecursiveImplementation(
            parameters,
            body,
            span,
            selfDeclarationName,
          )
        : undefined;
    const numericImplementation =
      numericLoopBody !== undefined
        ? temporary(numericLoopBody)
        : numericRecursive?.callee;
    const numericRecursiveSelfBinding = numericRecursive?.selfBinding;
    const hasArguments = !arrow && observesArguments(span);
    const hasRest = parameters.some((parameter) => parameter?.rest);
    const nativeEntry =
      nativeScriptCalls &&
      !compactResults &&
      !raw &&
      !derived &&
      !isSuspended &&
      !options.packed;
    const forwardingSites =
      nativeEntry && hasArguments && !arrow && body.kind === "block"
        ? argumentsForwardingSites(parameters, body)
        : undefined;
    const materializesArguments =
      nativeEntry &&
      ((hasArguments && forwardingSites === undefined) || hasRest);
    const nativeName =
      nativeEntry && !options.baseConstructor
        ? temporary(
            runtimeCall(
              "propertyFunctionName",
              [functionName ?? text("", span)],
              span,
            ),
          )
        : undefined;
    if (nativeEntry) usesNativeScriptCalls = true;
    const wideRegister = !directAsync && codeStrict && parameters.length > 2;
    const register =
      !nativeEntry &&
      !compactResults &&
      !raw &&
      !suspending &&
      !options.packed &&
      !tailEnabled &&
      !hasArguments &&
      numericImplementation === undefined &&
      parameters.length <= (wideRegister ? 6 : 2) &&
      !hasRest;
    const registerCount = register ? "$count" + serial++ : "",
      registerFirst = register ? "$first" + serial++ : "",
      registerSecond = register ? "$second" + serial++ : "";
    const registerArguments = [registerFirst, registerSecond];
    if (register) {
      if (wideRegister) {
        usesWideRegisterCalls = true;
        for (let index = 2; index < 6; index++)
          registerArguments.push("$arg" + serial++);
      } else usesRegisterCalls = true;
    }
    // Capture the environment at function creation, even when a loop advances
    // its current environment through a mutable generated variable.
    const capturedScope = temporary(scope);
    const start = statements.length;
    const outerScope = scope,
      outerLexical = lexical,
      outerReceiver = receiver,
      outerReceiverIsOrdinary = receiverIsOrdinary,
      outerActiveShapeGroups = activeShapeGroups,
      outerThisShapeGroup = thisShapeGroup,
      outerBindingShapeGroups = bindingShapeGroups,
      outerEnclosingLoopAssigned = enclosingLoopAssigned,
      outerFunctionHoistedCaches = functionHoistedCaches;
    activeShapeGroups = [];
    thisShapeGroup = undefined;
    bindingShapeGroups = new Map<number, ActiveShapeGroup>();
    enclosingLoopAssigned = undefined;
    functionHoistedCaches =
      !suspending && !compactResults ? new Map<number, string>() : undefined;
    const outerVariableScope = variableScope,
      outerCatchRecords = catchRecords,
      outerInheritedCatches = inheritedCatches;
    catchRecords = [];
    inheritedCatches = id("undefined");
    let evalBody = false,
      evalParameters = false;
    for (const site of directEvalOwners) {
      if (site === undefined) throw "DIRECT_EVAL_OWNER_INVARIANT";
      const owner = site.owner;
      if (
        owner === undefined ||
        owner.start !== span.start ||
        owner.end !== span.end
      )
        continue;
      if (site.parameters) evalParameters = true;
      else evalBody = true;
    }
    const outerStrict = strict;
    const outerHome = home;
    const outerInFunction = inFunction;
    const outerTryDepth = tryDepth;
    const outerWithDepth = withDepth;
    const outerFunctionHasDirectEval = functionHasDirectEval;
    const outerFieldInitializer = inClassFieldInitializer;
    if (!arrow)
      inClassFieldInitializer = options.classFieldInitializer ?? false;
    if (!arrow) inFunction = true;
    tryDepth = 0;
    withDepth = 0;
    functionHasDirectEval = evalBody || evalParameters;
    const outerNewTarget = newTarget;
    const outerDerivedContext = derivedContext,
      outerConstructor = activeConstructor;
    if (!arrow) home = homeObject;
    strict = codeStrict;
    functionDepth++;
    const outerLoopIntrinsics = loopIntrinsics;
    const outerLoopAgent = loopAgent;
    const outerLoopIntrinsicFields = loopIntrinsicFields;
    const outerLoopCollections = loopCollections;
    const outerLoopAtomicsViews = loopAtomicsViews;
    const outerLoopTypedArrayViews = loopTypedArrayViews;
    const outerLoopConstFixedCells = loopConstFixedCells;
    loopIntrinsics = undefined;
    loopAgent = undefined;
    loopIntrinsicFields = new Map<string, Expression>();
    loopCollections = new Map<
      string,
      {
        readonly mapData: Expression | undefined;
        readonly setData: Expression | undefined;
      }
    >();
    loopAtomicsViews = new Map<string, Expression>();
    loopTypedArrayViews = new Map<
      string,
      {
        readonly f64: Expression;
        readonly u8: Expression;
        readonly i32: Expression;
      }
    >();
    loopConstFixedCells = new Map<
      number,
      {
        readonly initialized: Expression;
        readonly value: Expression;
      }
    >();
    const receiverName = "$receiver" + serial++,
      argsName = "$args" + serial++,
      calleeName = "$callee" + serial++,
      newTargetName = "$newTarget" + serial++,
      incomingArguments = materializesArguments
        ? "$incoming" + serial++
        : argsName;
    const outerNativeListName = nativeListName;
    nativeListName = nativeEntry ? incomingArguments : undefined;
    const outerArgumentsForwarding = argumentsForwarding;
    argumentsForwarding = undefined;
    const list: TypeNode = {
      ...at(span),
      kind: "array",
      readonly: true,
      element: named("unknown"),
    };
    function hasList(): Expression {
      return {
        ...at(span),
        kind: "binary",
        operator: "!==",
        left: id(incomingArguments, span),
        right: id("undefined", span),
      };
    }
    function noList(): Expression {
      return {
        ...at(span),
        kind: "binary",
        operator: "===",
        left: id(incomingArguments, span),
        right: id("undefined", span),
      };
    }
    function nativeArgument(index: Expression, site: Span): Expression {
      return {
        ...at(site),
        kind: "call",
        scriptArgument: "index",
        callee: id("sourceArgument", site),
        arguments: [index],
      };
    }
    function nativeArgumentCount(site: Span): Expression {
      return {
        ...at(site),
        kind: "call",
        scriptArgument: "count",
        callee: id("sourceArgumentCount", site),
        arguments: [],
      };
    }
    function argumentAt(index: Expression, site: Span): Expression {
      const fromList: Expression = {
        ...at(site),
        kind: "index",
        object: id(argsName, site),
        index,
      };
      return nativeEntry && !materializesArguments
        ? {
            ...at(site),
            kind: "conditional",
            test: noList(),
            consequent: nativeArgument(index, site),
            alternate: fromList,
          }
        : fromList;
    }
    /** Declare `target` and assign it this entry's argument list: its
     * materialized list, or one collected from its actual operands. */
    function materializeList(target: string): void {
      statements.push({
        ...at(span),
        kind: "variable",
        mode: "let",
        exported: false,
        declarations: [
          { ...at(span), name: target, type: list, initializer: undefined },
        ],
      });
      const begin = statements.length;
      const actual = temporary(
        { ...at(span), kind: "array", elements: [] },
        false,
        false,
        { ...at(span), kind: "array", element: named("unknown") },
      );
      const count = temporary(nativeArgumentCount(span));
      const index = temporary(scalarNumber(0, span), false, true);
      const loopStart = statements.length;
      expression({
        ...at(span),
        kind: "call",
        callee: member(actual, "push", span),
        arguments: [nativeArgument(index, span)],
      });
      expression({
        ...at(span),
        kind: "assignment",
        target: index,
        value: {
          ...at(span),
          kind: "binary",
          operator: "+",
          left: index,
          right: scalarNumber(1, span),
        },
      });
      const collectActuals: BlockStatement = {
        ...at(span),
        kind: "block",
        statements: statements.splice(loopStart),
      };
      statements.push({
        ...at(span),
        kind: "while",
        test: {
          ...at(span),
          kind: "binary",
          operator: "<",
          left: index,
          right: count,
        },
        body: collectActuals,
      });
      expression({
        ...at(span),
        kind: "assignment",
        target: id(target, span),
        value: actual,
      });
      const collect: BlockStatement = {
        ...at(span),
        kind: "block",
        statements: statements.splice(begin),
      };
      statements.push({
        ...at(span),
        kind: "if",
        test: hasList(),
        consequent: {
          ...at(span),
          kind: "expression",
          expression: {
            ...at(span),
            kind: "assignment",
            target: id(target, span),
            value: id(incomingArguments, span),
          },
        },
        alternate: collect,
      });
    }
    if (materializesArguments) materializeList(argsName);
    /** Extract `count` positional arguments under a single
     * `incomingArguments === undefined` branch so native script calls read
     * all register/stack actuals straight-line without per-parameter branches. */
    function extractNativeArguments(count: number): Expression[] {
      const targets: Expression[] = [];
      for (let i = 0; i < count; i++)
        targets.push(uninitializedGeneralTemporary(span));
      const nativeReads: Statement[] = [];
      const listReads: Statement[] = [];
      for (let i = 0; i < count; i++) {
        const target = targets[i];
        if (target === undefined) throw "SCRIPT_PARAMETER_INVARIANT";
        const offset = scalarNumber(i, span);
        nativeReads.push({
          ...at(span),
          kind: "expression",
          expression: {
            ...at(span),
            kind: "assignment",
            target: { ...target },
            value: nativeArgument(offset, span),
          },
        });
        listReads.push({
          ...at(span),
          kind: "expression",
          expression: {
            ...at(span),
            kind: "assignment",
            target: { ...target },
            value: {
              ...at(span),
              kind: "index",
              object: id(argsName, span),
              index: offset,
            },
          },
        });
      }
      statements.push({
        ...at(span),
        kind: "if",
        test: noList(),
        consequent: { ...at(span), kind: "block", statements: nativeReads },
        alternate: { ...at(span), kind: "block", statements: listReads },
      });
      return targets;
    }
    let preExtractedArguments: Expression[] | undefined = undefined;
    if (numericImplementation !== undefined) {
      if (
        nativeEntry &&
        !materializesArguments &&
        !register &&
        parameters.length > 0 &&
        !parameters.some((p) => p?.rest)
      ) {
        // Fast path for native script calls with all-number actuals: a single
        // `incomingArguments === undefined` check followed by nested short-circuit
        // `typeof arg === "number"` checks, avoiding deferred temporaries and
        // per-parameter boolean slots on the hot path.
        const operands: Expression[] = [];
        const names: string[] = [];
        for (let i = 0; i < parameters.length; i++) {
          const name = "$value" + serial++;
          immutableTemporaries.add(name);
          generalTemporaries.add(name);
          names.push(name);
          operands.push(id(name, span));
        }
        let branch: Statement = {
          ...at(span),
          kind: "return",
          expression: {
            ...at(span),
            kind: "call",
            callee: numericImplementation,
            arguments: operands,
          },
        };
        if (numericRecursiveSelfBinding !== undefined) {
          const selfCellIndex = fixedCellIndices.get(
            numericRecursiveSelfBinding,
          );
          if (selfCellIndex === undefined)
            throw "NUMERIC_RECURSIVE_CELL_INVARIANT";
          const selfCellName = "$selfCell" + serial++;
          branch = {
            ...at(span),
            kind: "block",
            statements: [
              {
                ...at(span),
                kind: "variable",
                mode: "const",
                exported: false,
                declarations: [
                  {
                    ...at(span),
                    name: selfCellName,
                    type: undefined,
                    initializer: slotField("$fixedCells", selfCellIndex, span),
                  },
                ],
              },
              {
                ...at(span),
                kind: "if",
                test: scalarBinary(
                  "&&",
                  scalarBinary(
                    "!==",
                    id(selfCellName, span),
                    id("undefined", span),
                    span,
                  ),
                  scalarBinary(
                    "&&",
                    member(id(selfCellName, span), "initialized", span),
                    scalarBinary(
                      "===",
                      member(id(selfCellName, span), "value", span),
                      id(calleeName, span),
                      span,
                    ),
                    span,
                  ),
                  span,
                ),
                consequent: branch,
                alternate: undefined,
              },
            ],
          };
        }
        for (let i = parameters.length - 1; i >= 0; i--) {
          const name = names[i];
          const arg = operands[i];
          if (name === undefined || arg === undefined)
            throw "SCRIPT_NUMERIC_PARAMETERS_INVARIANT";
          branch = {
            ...at(span),
            kind: "block",
            statements: [
              {
                ...at(span),
                kind: "variable",
                mode: "const",
                exported: false,
                declarations: [
                  {
                    ...at(span),
                    name,
                    type: named("unknown"),
                    initializer: nativeArgument(scalarNumber(i, span), span),
                  },
                ],
              },
              {
                ...at(span),
                kind: "if",
                test: numberOperand(arg, span),
                consequent: branch,
                alternate: undefined,
              },
            ],
          };
        }
        statements.push({
          ...at(span),
          kind: "if",
          test: noList(),
          consequent: branch,
          alternate: undefined,
        });
      } else {
        const operands: Expression[] = [];
        let guard: Expression | undefined;
        for (let i = 0; i < parameters.length; i++) {
          const argument = temporary(
            argumentAt(scalarNumber(i, span), span),
            true,
          );
          operands.push(argument);
          const test = numberOperand(argument, span);
          guard =
            guard === undefined
              ? test
              : {
                  ...at(span),
                  kind: "binary",
                  operator: "&&",
                  left: guard,
                  right: test,
                };
        }
        if (guard === undefined) throw "SCRIPT_NUMERIC_PARAMETERS_INVARIANT";
        let returnStmt: Statement = {
          ...at(span),
          kind: "return",
          expression: {
            ...at(span),
            kind: "call",
            callee: numericImplementation,
            arguments: operands,
          },
        };
        if (numericRecursiveSelfBinding !== undefined) {
          const selfCellIndex = fixedCellIndices.get(
            numericRecursiveSelfBinding,
          );
          if (selfCellIndex === undefined)
            throw "NUMERIC_RECURSIVE_CELL_INVARIANT";
          const selfCellName = "$selfCell" + serial++;
          returnStmt = {
            ...at(span),
            kind: "block",
            statements: [
              {
                ...at(span),
                kind: "variable",
                mode: "const",
                exported: false,
                declarations: [
                  {
                    ...at(span),
                    name: selfCellName,
                    type: undefined,
                    initializer: slotField("$fixedCells", selfCellIndex, span),
                  },
                ],
              },
              {
                ...at(span),
                kind: "if",
                test: scalarBinary(
                  "&&",
                  scalarBinary(
                    "!==",
                    id(selfCellName, span),
                    id("undefined", span),
                    span,
                  ),
                  scalarBinary(
                    "&&",
                    member(id(selfCellName, span), "initialized", span),
                    scalarBinary(
                      "===",
                      member(id(selfCellName, span), "value", span),
                      id(calleeName, span),
                      span,
                    ),
                    span,
                  ),
                  span,
                ),
                consequent: returnStmt,
                alternate: undefined,
              },
            ],
          };
        }
        statements.push({
          ...at(span),
          kind: "if",
          test: guard,
          consequent: returnStmt,
          alternate: undefined,
        });
      }
    } else if (
      nativeEntry &&
      !materializesArguments &&
      !register &&
      !raw &&
      !suspending &&
      !derived &&
      !options.packed &&
      !options.classFieldInitializer &&
      !options.baseConstructor &&
      options.resultType === undefined &&
      parameters.length > 0 &&
      !hasRest
    ) {
      // Inline pure-arithmetic return specialization for native script entries:
      // checks `incomingArguments === undefined` once, narrows each actual via
      // nested `typeof arg === "number"` checks, and evaluates the expression
      // inline with zero closure/call/activation overhead.
      const names: string[] = [];
      const operands: Expression[] = [];
      for (let i = 0; i < parameters.length; i++) {
        const name = "$value" + serial++;
        names.push(name);
        operands.push(id(name, span));
      }
      const inlined = inlineNumericReturn(parameters, body, names);
      if (inlined !== undefined) {
        for (const name of names) {
          immutableTemporaries.add(name);
          generalTemporaries.add(name);
        }
        let branch: Statement = {
          ...at(span),
          kind: "return",
          expression: inlined,
        };
        for (let i = parameters.length - 1; i >= 0; i--) {
          const name = names[i];
          const arg = operands[i];
          if (name === undefined || arg === undefined)
            throw "SCRIPT_NUMERIC_PARAMETERS_INVARIANT";
          branch = {
            ...at(span),
            kind: "block",
            statements: [
              {
                ...at(span),
                kind: "variable",
                mode: "const",
                exported: false,
                declarations: [
                  {
                    ...at(span),
                    name,
                    type: named("unknown"),
                    initializer: nativeArgument(scalarNumber(i, span), span),
                  },
                ],
              },
              {
                ...at(span),
                kind: "if",
                test: numberOperand(arg, span),
                consequent: branch,
                alternate: undefined,
              },
            ],
          };
        }
        statements.push({
          ...at(span),
          kind: "if",
          test: noList(),
          consequent: branch,
          alternate: undefined,
        });
      }
    }
    const packedName = options.packed ? "$packed" + serial++ : undefined;
    if (packedName !== undefined) {
      const packed = id(packedName, span);
      const input = (
        name: string,
        initializer: Expression,
        type: TypeNode,
      ): void => {
        statements.push({
          ...at(span),
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [{ ...at(span), name, type, initializer }],
        });
      };
      input(
        calleeName,
        {
          ...at(span),
          kind: "index",
          object: packed,
          index: { ...at(span), kind: "number", value: 0, raw: "0" },
        },
        named("unknown"),
      );
      input(
        newTargetName,
        {
          ...at(span),
          kind: "index",
          object: packed,
          index: { ...at(span), kind: "number", value: 1, raw: "1" },
        },
        named("unknown"),
      );
      input(
        argsName,
        { ...at(span), kind: "array", elements: [] },
        {
          ...at(span),
          kind: "array",
          element: named("unknown"),
          readonly: false,
        },
      );
      const index = temporary(
        { ...at(span), kind: "number", value: 2, raw: "2" },
        false,
        true,
      );
      const loopStart = statements.length;
      expression({
        ...at(span),
        kind: "call",
        callee: member(id(argsName, span), "push", span),
        arguments: [{ ...at(span), kind: "index", object: packed, index }],
        typeArguments: [],
      });
      expression({
        ...at(span),
        kind: "assignment",
        target: index,
        value: {
          ...at(span),
          kind: "binary",
          operator: "+",
          left: index,
          right: { ...at(span), kind: "number", value: 1, raw: "1" },
        },
      });
      const loopBody: BlockStatement = {
        ...at(span),
        kind: "block",
        statements: statements.splice(loopStart),
      };
      statements.push({
        ...at(span),
        kind: "while",
        test: {
          ...at(span),
          kind: "binary",
          operator: "<",
          left: index,
          right: member(packed, "length", span),
        },
        body: loopBody,
      });
    }
    if (!arrow) {
      derivedContext = derived ? id(receiverName, span) : undefined;
      activeConstructor = derived ? id(calleeName, span) : undefined;
      newTarget = generator
        ? id("undefined")
        : derived
          ? member(
              member(id(receiverName, span), "newTarget", span),
              "value",
              span,
            )
          : !raw || options.baseConstructor
            ? id(newTargetName, span)
            : id("undefined", span);
    }
    const functionDeclarations = collectScriptDeclarations({
      ...at(body),
      imports: [],
      statements: body.kind === "block" ? body.statements : [],
    });
    const lexicalSlots =
      !raw && body.kind === "block" ? reserveLexicalSlots(body.statements) : [];
    const retainedLexicals =
      lexicalSlots.length === 0
        ? functionDeclarations.lexical
        : functionDeclarations.lexical.filter(
            (declaration) =>
              declaration !== undefined &&
              frameLexicalBinding(declaration) === undefined,
          );
    const hoistedSlots: number[] = [];
    const hoistedNames = new Set<string>();
    if (
      !raw &&
      !options.packed &&
      !hasArguments &&
      !parameters.some(
        (parameter) =>
          parameter !== undefined && parameterHasExpressions(parameter),
      )
    )
      for (const binding of functionVariables.get(span.end) ?? []) {
        if (binding === undefined) throw "SCRIPT_VARIABLE_SLOT_INVARIANT";
        const variable = boundBindings[binding];
        if (variable === undefined) throw "SCRIPT_VARIABLE_SLOT_INVARIANT";
        hoistedSlots.push(binding);
        hoistedNames.add(variable.name);
        const hoistedSlot = temporary(
          id("undefined", variable.node),
          true,
          true,
        );
        localSlots.set(binding, hoistedSlot);
        const objCand = scalarObjectCandidates.get(binding);
        if (
          objCand !== undefined &&
          objCand.isVar &&
          hoistedSlot.kind === "identifier"
        ) {
          scalarObjectSlots.set(
            binding,
            allocateScalarObjectSlot(objCand, hoistedSlot.name, variable.node),
          );
        }
      }
    // Mapped arguments, dynamic lookup and var aliases need the shared
    // parameter record. Other formals have slots, including the bindings
    // observed by defaults that run before the parameter list finishes.
    const directParameters =
      !raw &&
      !options.packed &&
      !hasArguments &&
      parameters.every(
        (parameter) =>
          parameter !== undefined &&
          parameterIdentifiers(parameter).every(
            (identifier) =>
              identifier !== undefined &&
              localBindingDeclarations.has(identifier.start) &&
              !functionDeclarations.variables.includes(identifier.name) &&
              !annexCopies.some(
                (copy) =>
                  copy !== undefined &&
                  copy.owner?.start === span.start &&
                  copy.owner?.end === span.end &&
                  copy.name === identifier.name,
              ),
          ),
      );
    const directSimpleParameters =
      directParameters &&
      parameters.every(
        (parameter) => parameter !== undefined && isSimpleParameter(parameter),
      );
    // Sloppy functions that never read their receiver skip
    // OrdinaryCallBindThis's conversion: wrapping a primitive receiver has no
    // other effect, and only `this`, `super` or a direct eval could see it.
    // AOT and runtime-compiled entries share the rule.
    const unobservedReceiver =
      !suspending &&
      !derived &&
      !raw &&
      !options.packed &&
      !evalBody &&
      !evalParameters &&
      !receiverObservers.has(span.end) &&
      // argumentsOwners also attributes every direct eval (any depth of
      // arrows, parameters or body) to the receiver-owning function: a
      // second, conservative guard; extra `arguments` uses only keep it.
      !observesArguments(span);
    if (!arrow) {
      if (strict || unobservedReceiver) {
        receiver = id(receiverName, span);
        receiverIsOrdinary = false;
      } else {
        // An ordinary object receiver is its own ToObject; nullish receivers
        // bind to the realm's global thisValue; only primitives box via the
        // cold sloppyCallReceiver helper. Mutate receiverName directly on the
        // slow branch so the fast path needs no extra copy or stack slot.
        const rawReceiver = id(receiverName, span);
        const slow = nestedStatements(() => {
          expression({
            ...at(span),
            kind: "assignment",
            target: { ...rawReceiver },
            value: checkedRuntimeValue(
              "sloppyCallReceiver",
              [
                { ...rawReceiver },
                member(id("$global"), "thisValue", span),
                member(id("$global"), "hooks", span),
                id("$errors"),
              ],
              span,
            ),
          });
        });
        statements.push({
          ...at(span),
          kind: "if",
          test: negate(
            runtimeCall("isOrdinaryObject", [{ ...rawReceiver }], span),
            span,
          ),
          consequent: {
            ...at(span),
            kind: "if",
            test: scalarBinary(
              "||",
              nullOperand({ ...rawReceiver }, span),
              undefinedOperand({ ...rawReceiver }, span),
              span,
            ),
            consequent: {
              ...at(span),
              kind: "expression",
              expression: {
                ...at(span),
                kind: "assignment",
                target: { ...rawReceiver },
                value: member(id("$global"), "thisValue", span),
              },
            },
            alternate: block(slow, span),
          },
          alternate: undefined,
        });
        receiver = rawReceiver;
        receiverIsOrdinary = true;
      }
    }

    const parameterEval =
      !strict &&
      evalParameters &&
      parameters.some((p) => p !== undefined && parameterHasExpressions(p));
    let parameterParent = capturedScope;
    if (parameterEval) {
      const variables = temporary(
        call("createDeclarativeEnvironment", [id("undefined")], span),
      );
      parameterParent = temporary(
        call("createDeclarativeScope", [capturedScope, variables], span),
      );
    }
    // A function with no parameters, declarations, annex B copies, arguments
    // object or direct eval binds nothing in its own environments, so
    // identifier resolution and every closure it creates see the captured
    // scope unchanged; AOT and runtime-compiled entries skip creating them.
    // A zero-parameter forwarding entry only needs a declarative scope if its
    // cold fallback materializes `arguments`, so it allocates the scope lazily.
    const noDeclarations =
      !raw &&
      !options.packed &&
      !suspending &&
      !derived &&
      !options.classFieldInitializer &&
      !evalBody &&
      !evalParameters &&
      functionDeclarations.variables.every((name) => hoistedNames.has(name)) &&
      functionDeclarations.functions.every(
        (declaration) =>
          declaration !== undefined && hoistedNames.has(declaration.name),
      ) &&
      retainedLexicals.length === 0 &&
      !annexCopies.some((copy) => {
        const owner = copy.owner;
        return (
          owner !== undefined &&
          owner.start === span.start &&
          owner.end === span.end &&
          !hoistedNames.has(copy.name)
        );
      });
    const bindsNothing =
      noDeclarations &&
      (parameters.length === 0 || directParameters) &&
      !hasArguments;
    const lazyForwardingScope =
      noDeclarations &&
      parameters.length === 0 &&
      hasArguments &&
      forwardingSites !== undefined;
    const noEagerScope = bindsNothing || lazyForwardingScope;
    const parameterRecord = noEagerScope
      ? id("undefined")
      : temporary(
          call("createDeclarativeEnvironment", [id("undefined")], span),
        );
    scope = lazyForwardingScope
      ? temporary(capturedScope, false, true)
      : bindsNothing
        ? capturedScope
        : temporary(
            call(
              "createDeclarativeScope",
              [parameterParent, parameterRecord],
              span,
            ),
          );
    lexical = parameterRecord;
    variableScope = parameterEval ? parameterParent : scope;
    let separate = false;
    let simple = true;
    const created = new Set<string>(),
      initializedParameters = new Set<string>();
    const parameterNames: Expression[] = [];
    const parameterSlots: number[] = [];
    function registerParameterContract(parameter: Parameter): void {
      if (
        !checkContracts ||
        parameter.kind === "pattern-parameter" ||
        parameter.rest
      )
        return;
      const mask = parameterContractMask(parameter);
      if (mask !== 0) bindingContracts.set(parameter.start, mask);
      else {
        const type = parameterContractType(parameter);
        if (type !== undefined)
          bindingRecordContracts.set(parameter.start, type);
      }
    }
    for (const parameter of parameters) {
      if (parameter === undefined) throw "SCRIPT_PARAMETER_INVARIANT";
      if (directParameters) {
        // Later writes check the declared type; an unwritten parameter is
        // checked once, on entry.
        if (
          writtenSlots.has(localBindingDeclarations.get(parameter.start) ?? -1)
        )
          registerParameterContract(parameter);
        if (!directSimpleParameters)
          for (const identifier of parameterIdentifiers(parameter)) {
            if (identifier === undefined)
              throw "SCRIPT_PARAMETER_SLOT_INVARIANT";
            const binding = localBindingDeclarations.get(identifier.start);
            if (binding === undefined) throw "SCRIPT_PARAMETER_SLOT_INVARIANT";
            reserveLexicalSlot(binding, identifier, true);
            parameterSlots.push(binding);
          }
        if (parameterHasExpressions(parameter)) separate = true;
        continue;
      }
      registerParameterContract(parameter);
      for (const identifier of parameterIdentifiers(parameter)) {
        if (identifier === undefined)
          throw "SCRIPT_PARAMETER_IDENTIFIER_INVARIANT";
        parameterNames.push(text(identifier.name, identifier));
        if (!created.has(identifier.name)) {
          created.add(identifier.name);
          expression(
            call(
              "createMutableBinding",
              [
                parameterRecord,
                text(identifier.name, identifier),
                { ...at(identifier), kind: "boolean", value: false },
              ],
              identifier,
            ),
          );
        }
      }
      if (!isSimpleParameter(parameter)) simple = false;
      if (parameterHasExpressions(parameter)) separate = true;
    }
    if (hasArguments) {
      const argumentPlan = object(
        [
          "arrow",
          "strict",
          "simple",
          "parameterExpressions",
          "parameters",
          "functions",
          "lexical",
        ],
        [
          { ...at(span), kind: "boolean", value: false },
          { ...at(span), kind: "boolean", value: strict },
          { ...at(span), kind: "boolean", value: simple },
          { ...at(span), kind: "boolean", value: separate },
          {
            ...at(span),
            kind: "array",
            elements: parameterNames,
          },
          {
            ...at(span),
            kind: "array",
            elements: functionDeclarations.functions.map((f) =>
              text(f.name, f),
            ),
          },
          {
            ...at(span),
            kind: "array",
            elements: functionDeclarations.lexical.map((d) => text(d.name, d)),
          },
        ],
        span,
      );
      const instantiate = (
        listName: string,
        record: Expression = parameterRecord,
      ): void => {
        expression(
          runtimeCall(
            "instantiateScriptArguments",
            [
              record,
              id(listName, span),
              raw ? id("undefined") : id(calleeName, span),
              argumentPlan,
              id("$errors"),
              member(id("$global"), "hooks", span),
            ],
            span,
          ),
        );
      };
      if (forwardingSites === undefined) instantiate(argsName);
      else {
        // Forwarding calls read the actuals directly; any other use of the
        // object creates it first, once per invocation.
        const ready = "$argumentsReady" + serial++;
        statements.push({
          ...at(span),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            {
              ...at(span),
              name: ready,
              type: named("boolean"),
              initializer: { ...at(span), kind: "boolean", value: false },
            },
          ],
        });
        const mapped: string[] = [];
        if (!strict && simple)
          for (const parameter of parameters) {
            if (
              parameter === undefined ||
              parameter.kind === "pattern-parameter"
            )
              throw "FORWARDING_PARAMETER_INVARIANT";
            mapped.push(parameter.name);
          }
        argumentsForwarding = {
          sites: forwardingSites,
          count: (): Expression => ({
            ...at(span),
            kind: "conditional",
            test: hasList(),
            consequent: member(id(incomingArguments, span), "length", span),
            alternate: nativeArgumentCount(span),
          }),
          actual: (index: number): Expression =>
            argumentAt(scalarNumber(index, span), span),
          mapped,
          materialize: (): void => {
            const begin = statements.length;
            expression({
              ...at(span),
              kind: "assignment",
              target: id(ready, span),
              value: { ...at(span), kind: "boolean", value: true },
            });
            const lazy = "$arguments" + serial++;
            materializeList(lazy);
            if (lazyForwardingScope) {
              const lazyRecord = temporary(
                call("createDeclarativeEnvironment", [id("undefined")], span),
              );
              expression({
                ...at(span),
                kind: "assignment",
                target: { ...scope },
                value: call(
                  "createDeclarativeScope",
                  [{ ...capturedScope }, lazyRecord],
                  span,
                ),
              });
              instantiate(lazy, lazyRecord);
            } else instantiate(lazy);
            const body: BlockStatement = {
              ...at(span),
              kind: "block",
              statements: statements.splice(begin),
            };
            statements.push({
              ...at(span),
              kind: "if",
              test: {
                ...at(span),
                kind: "unary",
                operator: "!",
                operand: id(ready, span),
              },
              consequent: body,
              alternate: undefined,
            });
          },
        };
      }
    }
    if (
      preExtractedArguments === undefined &&
      nativeEntry &&
      !materializesArguments &&
      !register &&
      directSimpleParameters &&
      parameters.length >= 2
    )
      preExtractedArguments = extractNativeArguments(parameters.length);
    for (let i = 0; i < parameters.length; i++) {
      const parameter = parameters[i];
      if (parameter === undefined) throw "SCRIPT_PARAMETER_INVARIANT";
      const offset: Expression = {
        ...at(parameter),
        kind: "number",
        value: i,
        raw: "" + i,
      };
      const annotation = parameter.type;
      if (parameter.rest && annotation !== undefined) {
        const mask =
          annotation.kind === "array" ? contract(annotation.element) : 0;
        if (mask !== 0)
          expression(
            runtimeCall(
              "checkPrimitiveRestArguments",
              [
                id("$errors"),
                id(argsName, parameter),
                offset,
                contractValue(mask, parameter),
              ],
              parameter,
            ),
          );
        else if (parameter.kind !== "pattern-parameter")
          bindingRecordContracts.set(parameter.start, annotation);
      }
      const preExtracted = preExtractedArguments?.[i];
      const argumentValue: Expression = register
        ? id(
            registerArguments[i] ?? fail(parameter, "Missing positional slot"),
            parameter,
          )
        : parameter.rest
          ? runtimeCall(
              "createArrayFromList",
              [
                id(argsName, parameter),
                offset,
                member(id("$errors"), "arrayPrototype", parameter),
                id("$errors"),
                member(id("$global"), "hooks", parameter),
              ],
              parameter,
            )
          : preExtracted !== undefined
            ? { ...preExtracted }
            : argumentAt(offset, parameter);
      const binding = directSimpleParameters
        ? localBindingDeclarations.get(parameter.start)
        : undefined;
      if (
        directSimpleParameters &&
        preExtracted !== undefined &&
        binding !== undefined &&
        !capturedBindings.has(binding) &&
        !hasParameterContract(parameter)
      ) {
        // Bind uncaptured pre-extracted parameters directly without copying
        // into a second temporary slot.
        localSlots.set(binding, preExtracted);
        parameterSlots.push(binding);
        continue;
      }
      const argument = temporary(
        argumentValue,
        true,
        false,
        undefined,
        binding !== undefined && !writtenSlots.has(binding)
          ? "value"
          : undefined,
      );
      if (directSimpleParameters) {
        if (binding === undefined) throw "SCRIPT_PARAMETER_SLOT_INVARIANT";
        const checkedArgument = hasParameterContract(parameter)
          ? temporary(parameterValue(argument, parameter), true)
          : argument;
        localSlots.set(
          binding,
          writtenSlots.has(binding)
            ? temporary(checkedArgument, true, true)
            : checkedArgument,
        );
        parameterSlots.push(binding);
        continue;
      }
      const initializer = parameter.initializer;
      let initialized = argument;
      if (initializer !== undefined) {
        initialized = temporary(argument, true, true);
        const consequent = branchValue(
          initialized,
          initializer,
          parameter.kind === "pattern-parameter"
            ? undefined
            : text(parameter.name, parameter),
        );
        statements.push({
          ...at(parameter),
          kind: "if",
          test: {
            ...at(parameter),
            kind: "binary",
            operator: "===",
            left: argument,
            right: id("undefined"),
          },
          consequent,
          alternate: undefined,
        });
      }
      if (directParameters) {
        if (parameter.kind === "pattern-parameter")
          initializePattern(parameter.pattern, initialized, "let", false);
        else {
          initialized = parameterValue(initialized, parameter);
          if (!initializeLexicalSlot(initialized, parameter))
            throw "SCRIPT_PARAMETER_SLOT_INVARIANT";
        }
        for (const identifier of parameterIdentifiers(parameter)) {
          if (identifier === undefined) throw "SCRIPT_PARAMETER_SLOT_INVARIANT";
          const cell = frameLexicalBinding(identifier);
          if (cell === undefined) throw "SCRIPT_PARAMETER_SLOT_INVARIANT";
          finalizeLexicalSlot(cell);
        }
        continue;
      }
      if (parameter.kind === "pattern-parameter") {
        initializePattern(parameter.pattern, initialized, "let", false);
        continue;
      }
      const mask = bindingContracts.get(parameter.start);
      if (mask !== undefined)
        initialized = checkedContract(initialized, mask, parameter);
      else {
        const paramSchemaType = bindingRecordContracts.get(parameter.start);
        if (paramSchemaType !== undefined)
          initialized =
            recordContract(initialized, paramSchemaType, parameter, false) ??
            initialized;
      }
      if (initializedParameters.has(parameter.name)) {
        write(reference(parameter.name, parameter), initialized, parameter);
      } else {
        initializedParameters.add(parameter.name);
        expression(
          call(
            "initializeBinding",
            [parameterRecord, text(parameter.name, parameter), initialized],
            parameter,
          ),
        );
        attachBindingContract(
          parameterRecord,
          parameter.name,
          parameter.start,
          parameter,
        );
      }
    }
    // Statement completions are local to this invocation, not the enclosing Script.
    statements.push({
      ...at(span),
      kind: "variable",
      mode: "let",
      exported: false,
      declarations: [
        {
          ...at(span),
          name: "$completion",
          type: named("unknown"),
          initializer: id("undefined"),
        },
      ],
    });
    let executionStart = statements.length;
    if (body.kind === "block") {
      const bodyStatements = body.statements;
      const plan = functionDeclarations;
      const variables: Expression[] = plan.variables
        .filter((name) => !hoistedNames.has(name))
        .map((name) => text(name, body));
      for (const copy of annexCopies) {
        if (copy === undefined) throw "SCRIPT_ANNEX_COPY_INVARIANT";
        const owner = copy.owner;
        if (
          owner !== undefined &&
          owner.start === span.start &&
          owner.end === span.end &&
          copy.name !== "arguments" &&
          !hoistedNames.has(copy.name)
        )
          variables.push(text(copy.name, copy.node));
      }
      for (const declaration of plan.functions) {
        if (declaration === undefined) throw "SCRIPT_FUNCTION_INVARIANT";
        if (!hoistedNames.has(declaration.name))
          variables.push(text(declaration.name, declaration));
      }
      const lexicalDeclarations = !strict && evalBody ? [] : retainedLexicals;
      // Without declarations or a separate var environment, the body shares
      // the parameter scope; skip allocating a plan on every invocation.
      const declares =
        (separate && !noEagerScope) ||
        variables.length > 0 ||
        lexicalDeclarations.length > 0;
      const bodyPlan = (): Expression =>
        object(
          ["separate", "variables", "functions", "lexical"],
          [
            { ...at(body), kind: "boolean", value: separate },
            { ...at(body), kind: "array", elements: variables },
            { ...at(body), kind: "array", elements: [] },
            {
              ...at(body),
              kind: "array",
              elements: lexicalDeclarations.map((d) =>
                object(
                  ["name", "constant"],
                  [
                    text(d.name, d),
                    { ...at(d), kind: "boolean", value: d.constant },
                  ],
                  d,
                ),
              ),
            },
          ],
          body,
        );
      if (!lazyForwardingScope)
        scope = temporary(
          declares
            ? call("instantiateFunctionBody", [scope, bodyPlan()], body)
            : { ...scope, ...at(body) },
        );
      variableScope = scope;
      // This operation always establishes a declarative body scope. Bodies
      // that bind nothing never read it (and may share an object scope).
      lexical = member(scope, "declarative", body);
      const rawRecord = noEagerScope ? id("undefined") : temporary(lexical);
      let record = rawRecord;
      if (!noEagerScope) {
        statements.push({
          ...at(body),
          kind: "if",
          test: {
            ...at(body),
            kind: "binary",
            operator: "===",
            left: rawRecord,
            right: id("undefined"),
          },
          consequent: {
            ...at(body),
            kind: "throw",
            expression: text("SCRIPT_BODY_ENVIRONMENT_INVARIANT"),
          },
          alternate: undefined,
        });
        // Bind a narrowed const for suspending bodies so continuation and
        // flattened state-machine closures capture the non-optional
        // DeclarativeEnvironmentRecord type rather than the unnarrowed union.
        if (suspending) record = temporary(rawRecord);
      }
      lexical = record;
      annexVariableRecord = record;
      if (!strict && evalBody) {
        lexical = temporary(
          call("createDeclarativeEnvironment", [id("undefined")], body),
        );
        scope = temporary(
          call("createDeclarativeScope", [scope, lexical], body),
        );
        for (const declaration of plan.lexical) {
          if (declaration === undefined)
            throw "SCRIPT_LEXICAL_DECLARATION_INVARIANT";
          expression(
            call(
              declaration.constant
                ? "createImmutableBinding"
                : "createMutableBinding",
              [
                lexical,
                text(declaration.name, declaration),
                {
                  ...at(declaration),
                  kind: "boolean",
                  value: declaration.constant,
                },
              ],
              declaration,
            ),
          );
        }
      }
      const initialized = new Set<string>();
      for (let i = plan.functions.length - 1; i >= 0; i--) {
        const declaration = plan.functions[i];
        if (declaration === undefined) throw "SCRIPT_FUNCTION_INVARIANT";
        if (initialized.has(declaration.name)) continue;
        initialized.add(declaration.name);
        const functionBody = declaration.body;
        if (functionBody.kind !== "block")
          fail(functionBody, "Script function body must be a block");
        const fn = callable(
          declaration.parameters,
          functionBody,
          false,
          declaration,
          {
            generator: declaration.generator,
            resultType: declaration.returnType,
            typeParameters: declaration.typeParameters,
            async: declaration.async,
            codeStrict: declaration.strict ?? strict,
            functionName: text(declaration.name, declaration),
          },
        );
        writeAssignment(
          declareVariableTarget(declaration.name, declaration),
          fn,
        );
      }
      executionStart = statements.length;
      const resources = beginResources(bodyStatements, body);
      const canWholeBodyExact =
        nativeScriptCalls &&
        !compactResults &&
        !dynamicBindings &&
        !checkContracts &&
        !checkMethodCalls &&
        !suspending &&
        !raw &&
        !evalBody &&
        derivedContext === undefined &&
        resources === undefined &&
        lexicalSlots.length === 0 &&
        inlineCandidatePlan !== undefined;
      let wholeBodyPlan: WholeBodyExactPlan | undefined = undefined;
      if (canWholeBodyExact && inlineCandidatePlan !== undefined) {
        const thisExactKeys = inlineCandidatePlan.methodOwnerKeysBySpan.get(
          span.start,
        );
        const simpleParamBindings = new Set<number>();
        for (const b of parameterSlots) {
          if (!writtenSlots.has(b)) simpleParamBindings.add(b);
        }
        if (thisExactKeys !== undefined || simpleParamBindings.size > 0) {
          wholeBodyPlan = analyzeWholeBodyExactObjects(
            bodyStatements,
            thisExactKeys,
            simpleParamBindings,
            localBindingReferences,
            inlineCandidatePlan.uniqueCtorKeysByKeySet,
            inlineCandidatePlan.uniqueCtorKeysByKeySubset,
          );
        }
      }
      if (wholeBodyPlan !== undefined) {
        const planObjs = wholeBodyPlan.objects;
        const planNumParams = wholeBodyPlan.numericParamBindings;
        function emitGuardedObj(
          idx: number,
          built: {
            readonly spec: WholeBodyExactObjectSpec;
            readonly targetExpr: Expression;
            readonly siteExpr: Expression;
            readonly refObjVar: string;
          }[],
        ): void {
          if (idx >= planObjs.length) {
            let numericGuard: Expression | undefined = undefined;
            for (const entry of built) {
              for (const ni of entry.spec.numericKeyIndices) {
                const checkExpr = categoryOperand(
                  runtimeCall(
                    "readInlineSlot",
                    [id(entry.refObjVar, body), scalarNumber(ni, body)],
                    body,
                  ),
                  "number",
                  body,
                );
                numericGuard =
                  numericGuard === undefined
                    ? checkExpr
                    : scalarBinary("&&", numericGuard, checkExpr, body);
              }
            }
            for (const npb of planNumParams) {
              const pSlot = localSlots.get(npb);
              if (pSlot === undefined) continue;
              const checkExpr = categoryOperand(
                { ...pSlot, ...at(body) },
                "number",
                body,
              );
              numericGuard =
                numericGuard === undefined
                  ? checkExpr
                  : scalarBinary("&&", numericGuard, checkExpr, body);
            }
            const runFast = (): void => {
              const savedGroups = activeShapeGroups;
              const savedThisGroup = thisShapeGroup;
              const savedBindingGroups = bindingShapeGroups;
              const nextGroups: ActiveShapeGroup[] = [];
              let nextThisGroup: ActiveShapeGroup | undefined = undefined;
              const nextBindingGroups = new Map<number, ActiveShapeGroup>();
              for (const entry of built) {
                const sg: ActiveShapeGroup = {
                  keys: entry.spec.keys,
                  writtenMask: entry.spec.writtenMask,
                  targetExpr: entry.targetExpr,
                  siteExpr: entry.siteExpr,
                  objVar: entry.refObjVar,
                  slotsVar: "",
                  shapeVar: "",
                  isLocal: false,
                  exactOrder: true,
                  narrowed: true,
                };
                nextGroups.push(sg);
                if (entry.spec.bindingId < 0) nextThisGroup = sg;
                else nextBindingGroups.set(entry.spec.bindingId, sg);
              }
              activeShapeGroups = nextGroups;
              thisShapeGroup = nextThisGroup;
              bindingShapeGroups = nextBindingGroups;
              for (const child of bodyStatements) {
                if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
                statement(child);
              }
              statements.push({
                ...at(body),
                kind: "return",
                expression: id("undefined"),
              });
              activeShapeGroups = savedGroups;
              thisShapeGroup = savedThisGroup;
              bindingShapeGroups = savedBindingGroups;
            };
            if (numericGuard !== undefined) {
              statements.push({
                ...at(body),
                kind: "if",
                test: numericGuard,
                consequent: block(nestedStatements(runFast), body),
                alternate: undefined,
              });
            } else {
              runFast();
            }
            return;
          }
          const spec = planObjs[idx];
          if (spec === undefined) return;
          const targetExpr =
            spec.bindingId < 0 ? receiver : localSlots.get(spec.bindingId);
          if (targetExpr === undefined) return;
          const siteExpr = shapeGroupCache(
            spec.keys,
            spec.writtenMask | 0x100,
            body,
          );
          const rawObjVar = "$fgo" + serial++;
          const refObjVar = "$fgr" + serial++;
          statements.push({
            ...at(body),
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...at(body),
                name: rawObjVar,
                type: undefined,
                initializer: runtimeCall(
                  "matchObjectShape",
                  [
                    { ...targetExpr },
                    member({ ...siteExpr }, "groupShape0", body),
                  ],
                  body,
                ),
              },
            ],
          });
          const innerStmts = nestedStatements(() => {
            statements.push({
              ...at(body),
              kind: "variable",
              mode: "const",
              exported: false,
              declarations: [
                {
                  ...at(body),
                  name: refObjVar,
                  type: undefined,
                  initializer: id(rawObjVar, body),
                },
              ],
            });
            const nextBuilt = built.slice();
            nextBuilt.push({ spec, targetExpr, siteExpr, refObjVar });
            emitGuardedObj(idx + 1, nextBuilt);
          });
          statements.push({
            ...at(body),
            kind: "if",
            test: scalarBinary(
              "!==",
              id(rawObjVar, body),
              id("undefined", body),
              body,
            ),
            consequent: block(innerStmts, body),
            alternate: {
              ...at(body),
              kind: "if",
              test: scalarBinary(
                "<",
                member({ ...siteExpr }, "groupMisses", body),
                scalarNumber(16, body),
                body,
              ),
              consequent: {
                ...at(body),
                kind: "expression",
                expression: runtimeCall(
                  "warmShapeGroup",
                  [{ ...targetExpr }, { ...siteExpr }],
                  body,
                ),
              },
              alternate: undefined,
            },
          });
        }
        emitGuardedObj(0, []);
      }
      const savedFallbackInlineCount = currentInlineCount;
      const savedFallbackScalarInlineCount = currentScalarInlineCount;
      if (wholeBodyPlan !== undefined) {
        currentInlineCount = maxInlineSitesPerFunction;
        currentScalarInlineCount = maxScalarInlineSitesPerFunction;
      }
      const initializedSlots: number[] = [];
      for (const child of bodyStatements) {
        if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
        statement(child);
        if (!raw && !suspending) localizeInitialized(child, initializedSlots);
      }
      if (wholeBodyPlan !== undefined) {
        currentInlineCount = savedFallbackInlineCount;
        currentScalarInlineCount = savedFallbackScalarInlineCount;
      }
      releaseLocalSlots(initializedSlots);
      releaseLocalSlots(lexicalSlots);
      statements.push({
        ...at(body),
        kind: "return",
        expression:
          activeResultCheck !== undefined && (resultContract & 1) === 0
            ? activeResultCheck(id("undefined"), body)
            : id("undefined"),
      });
      finishResources(resources, body);
    } else {
      const result = value(body, inferredName);
      statements.push({
        ...at(body),
        kind: "return",
        expression:
          activeResultCheck !== undefined
            ? activeResultCheck(result, body)
            : result,
      });
    }
    releaseLocalSlots(parameterSlots);
    releaseLocalSlots(hoistedSlots);
    const asyncCell = suspending && !generator && !asyncGenerator;
    if (suspending) {
      const executionBody: BlockStatement = {
        ...at(body),
        kind: "block",
        statements: statements.splice(executionStart),
      };
      const resumeName = "$resume" + serial++;
      const initial = generatorContinuation(
        executionBody,
        resumeName,
        kindName,
        inputName,
        (result) =>
          !generator
            ? result
            : runtimeCall(
                "createIteratorResult",
                [
                  result,
                  { ...at(body), kind: "boolean", value: false },
                  id("$errors"),
                  member(id("$global"), "hooks", body),
                ],
                body,
              ),
        (value, following) => {
          const delegateArguments: Expression[] = [
            runtimeCall(
              asyncGenerator ? "getScriptAsyncIterator" : "getScriptIterator",
              [value, id("$errors"), member(id("$global"), "hooks", body)],
              body,
            ),
            following,
          ];
          if (yieldContract !== 0) {
            delegateArguments.push(id("$errors"));
            delegateArguments.push(contractValue(yieldContract, body));
          }
          return runtimeCall(
            asyncGenerator
              ? "createAsyncDelegatingContinuation"
              : "createDelegatingContinuation",
            delegateArguments,
            body,
          );
        },
        (node) =>
          fail(
            node,
            "generator suspension lowering for structured control flow is not implemented",
          ),
        asyncGenerator,
        asyncCell,
      );
      if (asyncCell) {
        const cellType: TypeNode = {
          ...at(body),
          kind: "object",
          properties: [
            {
              ...at(body),
              name: "step",
              readonly: false,
              optional: false,
              type: {
                ...at(body),
                kind: "named",
                name: "GeneratorStep",
                arguments: instantiation("GeneratorStep"),
              },
            },
          ],
        };
        statements.push({
          ...at(body),
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [
            {
              ...at(body),
              name: resumeName,
              type: cellType,
              initializer: {
                ...at(body),
                kind: "object",
                properties: [
                  {
                    ...at(body),
                    name: "step",
                    value: initial,
                    shorthand: false,
                  },
                ],
              },
            },
          ],
        });
        statements.push({
          ...at(body),
          kind: "return",
          expression: id(resumeName, body),
        });
      } else {
        statements.push({
          ...at(body),
          kind: "variable",
          mode: "let",
          exported: false,
          declarations: [
            {
              ...at(body),
              name: resumeName,
              type: {
                ...at(body),
                kind: "named",
                name: asyncGenerator ? "AsyncGeneratorStep" : "GeneratorStep",
                arguments: instantiation(
                  asyncGenerator ? "AsyncGeneratorStep" : "GeneratorStep",
                ),
              },
              initializer: initial,
            },
          ],
        });
        const continuation: Expression = {
          ...at(body),
          kind: "arrow",
          parameters: [
            { ...at(body), name: kindName, type: named("GeneratorResumeKind") },
            { ...at(body), name: inputName, type: named("unknown") },
          ],
          returnType: {
            ...at(body),
            kind: "named",
            name: asyncGenerator ? "AsyncGeneratorOutcome" : "GeneratorOutcome",
            arguments: instantiation(
              asyncGenerator ? "AsyncGeneratorOutcome" : "GeneratorOutcome",
            ),
          },
          body: {
            ...at(body),
            kind: "call",
            callee: id(
              asyncGenerator ? "runAsyncGeneratorSteps" : "runGeneratorSteps",
            ),
            arguments: [
              object(
                ["kind", "next", "inputKind", "value"],
                [
                  text("transfer", body),
                  id(resumeName),
                  id(kindName),
                  id(inputName),
                ],
                body,
              ),
            ],
            typeArguments: instantiation(
              asyncGenerator ? "runAsyncGeneratorSteps" : "runGeneratorSteps",
            ),
          },
        };
        statements.push({
          ...at(body),
          kind: "return",
          expression: continuation,
        });
      }
    }
    const splicedStmts = statements.splice(start);
    let bodyStmts: Statement[] = splicedStmts;
    const hoistedCaches = functionHoistedCaches;
    if (hoistedCaches !== undefined && hoistedCaches.size > 0) {
      const cacheDecls: Statement[] = [];
      for (const [cacheIndex, localName] of hoistedCaches) {
        cacheDecls.push({
          ...at(span),
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [
            {
              ...at(span),
              name: localName,
              type: undefined,
              initializer: slotField("$pc", cacheIndex, span),
            },
          ],
        });
      }
      for (const stmt of splicedStmts) {
        if (stmt !== undefined) cacheDecls.push(stmt);
      }
      bodyStmts = cacheDecls;
    }
    const callbackBody: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: bodyStmts,
    };
    scope = outerScope;
    lexical = outerLexical;
    receiver = outerReceiver;
    receiverIsOrdinary = outerReceiverIsOrdinary;
    activeShapeGroups = outerActiveShapeGroups;
    thisShapeGroup = outerThisShapeGroup;
    bindingShapeGroups = outerBindingShapeGroups;
    enclosingLoopAssigned = outerEnclosingLoopAssigned;
    functionHoistedCaches = outerFunctionHoistedCaches;
    variableScope = outerVariableScope;
    catchRecords = outerCatchRecords;
    inheritedCatches = outerInheritedCatches;
    home = outerHome;
    inFunction = outerInFunction;
    tryDepth = outerTryDepth;
    withDepth = outerWithDepth;
    functionHasDirectEval = outerFunctionHasDirectEval;
    inClassFieldInitializer = outerFieldInitializer;
    derivedContext = outerDerivedContext;
    activeConstructor = outerConstructor;
    newTarget = outerNewTarget;
    strict = outerStrict;
    tailEnds = outerTailEnds;
    currentInlineCount = outerInlineCount;
    currentInlineNodes = outerInlineNodes;
    currentScalarInlineCount = outerScalarInlineCount;
    currentScalarInlineNodes = outerScalarInlineNodes;
    currentFunctionStart = outerFunctionStart;
    if (addedInlineSpan) activeInlineSpans.delete(span.start);
    for (const tp of addedTypeParams) activeTypeParameters.delete(tp);
    nativeListName = outerNativeListName;
    argumentsForwarding = outerArgumentsForwarding;
    loopIntrinsics = outerLoopIntrinsics;
    loopAgent = outerLoopAgent;
    loopIntrinsicFields = outerLoopIntrinsicFields;
    loopCollections = outerLoopCollections;
    loopAtomicsViews = outerLoopAtomicsViews;
    loopTypedArrayViews = outerLoopTypedArrayViews;
    loopConstFixedCells = outerLoopConstFixedCells;
    functionDepth--;
    suspensionInput = outerSuspensionInput;
    asyncGeneratorBody = outerAsyncGeneratorBody;
    yieldContract = outerYieldContract;
    activeResultCheck = outerResultCheck;
    disposalScope = outerDisposalScope;
    annexVariableRecord = outerAnnexVariableRecord;
    const callbackParameters: Parameter[] = [
      {
        ...at(span),
        name: receiverName,
        type: derived
          ? {
              ...at(span),
              kind: "named",
              name: "DerivedConstruction",
              arguments: instantiation("DerivedConstruction"),
            }
          : named("unknown"),
      },
      {
        ...at(span),
        name: packedName ?? argsName,
        type: {
          ...at(span),
          kind: "array",
          element: named("unknown"),
          readonly: true,
        },
      },
    ];
    if (!raw || derived)
      callbackParameters.push({
        ...at(span),
        name:
          packedName === undefined ? calleeName : "$ignoredCallee" + serial++,
        type: derived
          ? {
              ...at(span),
              kind: "named",
              name: "OrdinaryObject",
              arguments: instantiation("OrdinaryObject"),
            }
          : named("unknown"),
      });
    if ((!raw || options.baseConstructor) && !generator)
      callbackParameters.push({
        ...at(span),
        name:
          packedName === undefined
            ? newTargetName
            : "$ignoredTarget" + serial++,
        type: named("unknown"),
      });
    const callbackReturnType: TypeNode = asyncGenerator
      ? {
          ...at(span),
          kind: "named",
          name: "AsyncGeneratorContinuation",
          arguments: instantiation("AsyncGeneratorContinuation"),
        }
      : asyncCell
        ? {
            ...at(span),
            kind: "object",
            properties: [
              {
                ...at(span),
                name: "step",
                readonly: false,
                optional: false,
                type: {
                  ...at(span),
                  kind: "named",
                  name: "GeneratorStep",
                  arguments: instantiation("GeneratorStep"),
                },
              },
            ],
          }
        : named(suspending ? "GeneratorContinuation" : "unknown");
    const callback: Expression = {
      ...at(span),
      kind: "arrow",
      parameters: callbackParameters,
      returnType: callbackReturnType,
      body: callbackBody,
    };
    if (register) {
      callbackParameters.length = 0;
      for (const name of [calleeName, receiverName, newTargetName])
        callbackParameters.push({ ...at(span), name, type: named("unknown") });
      callbackParameters.push({
        ...at(span),
        name: registerCount,
        type: named("number"),
      });
      for (const name of registerArguments) {
        if (name === undefined) throw "SCRIPT_REGISTER_ARGUMENT_INVARIANT";
        callbackParameters.push({ ...at(span), name, type: named("unknown") });
      }
    }
    if (raw) return callback;
    const retainedSpan: Span =
      options.sourceStart === undefined
        ? span
        : { start: options.sourceStart, end: span.end };
    const length = options.packed ? 0 : expectedArgumentCount(parameters);
    if (generator || options.async) {
      const suspensionArguments: Expression[] = [
        callback,
        id("$errors"),
        member(id("$global"), "hooks", span),
        runtimeCall(
          "propertyFunctionName",
          [functionName ?? text("", span)],
          span,
        ),
        { ...at(span), kind: "number", value: length, raw: "" + length },
        homeObject ?? id("undefined"),
      ];
      if (completionContract !== 0 || resumeContract !== 0) {
        suspensionArguments.push(contractValue(completionContract, span));
        if (generator)
          suspensionArguments.push(contractValue(resumeContract, span));
      } else if (
        directAsync &&
        register &&
        nativeScriptCalls &&
        !compactResults
      ) {
        usesNativeScriptCalls = true;
        const asyncList = "$al" + serial++;
        const asyncErr = "$ae" + serial++;
        const optionalList: TypeNode = {
          ...at(span),
          kind: "union",
          members: [list, named("undefined")],
        };
        const listIsUndefined = scalarBinary(
          "===",
          id(asyncList, span),
          id("undefined", span),
          span,
        );
        function hasFinallyClause(stmt: Statement): boolean {
          switch (stmt.kind) {
            case "block":
              return stmt.statements.some(
                (item) => item !== undefined && hasFinallyClause(item),
              );
            case "if":
              return (
                hasFinallyClause(stmt.consequent) ||
                (stmt.alternate !== undefined &&
                  hasFinallyClause(stmt.alternate))
              );
            case "while":
            case "do-while":
            case "for":
            case "for-of":
            case "for-in":
            case "for-of-assignment":
            case "for-in-assignment":
            case "with":
            case "label":
              return hasFinallyClause(stmt.body);
            case "switch":
              return stmt.clauses.some(
                (entry) =>
                  entry !== undefined &&
                  entry.statements.some(
                    (item) => item !== undefined && hasFinallyClause(item),
                  ),
              );
            case "try":
              return (
                stmt.finalizer !== undefined ||
                hasFinallyClause(stmt.body) ||
                (stmt.handler !== undefined &&
                  hasFinallyClause(stmt.handler.body))
              );
            default:
              return false;
          }
        }
        function wrapBlock(block: BlockStatement): BlockStatement {
          const next: Statement[] = [];
          for (const item of block.statements) {
            if (item !== undefined) next.push(wrapReturns(item));
          }
          return {
            ...at(block),
            kind: "block",
            statements: next,
          };
        }
        function wrapReturns(stmt: Statement): Statement {
          switch (stmt.kind) {
            case "return":
              return {
                ...at(stmt),
                kind: "return",
                expression: runtimeCall(
                  "resolveDirectAsyncResult",
                  [
                    id("$errors", stmt),
                    member(id("$global"), "hooks", stmt),
                    stmt.expression ?? id("undefined", stmt),
                  ],
                  stmt,
                ),
              };
            case "block":
              return wrapBlock(stmt);
            case "if":
              return {
                ...at(stmt),
                kind: "if",
                test: stmt.test,
                consequent: wrapReturns(stmt.consequent),
                alternate:
                  stmt.alternate === undefined
                    ? undefined
                    : wrapReturns(stmt.alternate),
              };
            case "while":
              return {
                ...at(stmt),
                kind: "while",
                test: stmt.test,
                body: wrapReturns(stmt.body),
              };
            case "do-while":
              return {
                ...at(stmt),
                kind: "do-while",
                test: stmt.test,
                body: wrapReturns(stmt.body),
              };
            case "for":
              return {
                ...at(stmt),
                kind: "for",
                initializer: stmt.initializer,
                test: stmt.test,
                update: stmt.update,
                body: wrapReturns(stmt.body),
              };
            case "for-of":
              return {
                ...at(stmt),
                kind: "for-of",
                await: stmt.await,
                disposal: stmt.disposal,
                mode: stmt.mode,
                binding: stmt.binding,
                iterable: stmt.iterable,
                body: wrapReturns(stmt.body),
              };
            case "for-in":
              return {
                ...at(stmt),
                kind: "for-in",
                await: stmt.await,
                disposal: stmt.disposal,
                mode: stmt.mode,
                binding: stmt.binding,
                iterable: stmt.iterable,
                body: wrapReturns(stmt.body),
              };
            case "for-of-assignment":
              return {
                ...at(stmt),
                kind: "for-of-assignment",
                await: stmt.await,
                target: stmt.target,
                iterable: stmt.iterable,
                body: wrapReturns(stmt.body),
              };
            case "for-in-assignment":
              return {
                ...at(stmt),
                kind: "for-in-assignment",
                await: stmt.await,
                target: stmt.target,
                iterable: stmt.iterable,
                body: wrapReturns(stmt.body),
              };
            case "with":
              return {
                ...at(stmt),
                kind: "with",
                object: stmt.object,
                body: wrapReturns(stmt.body),
              };
            case "label":
              return {
                ...at(stmt),
                kind: "label",
                name: stmt.name,
                body: wrapReturns(stmt.body),
              };
            case "switch": {
              const clauses = stmt.clauses.map((entry) => {
                if (entry === undefined) return entry;
                const next: Statement[] = [];
                for (const item of entry.statements) {
                  if (item !== undefined) next.push(wrapReturns(item));
                }
                return {
                  ...at(entry),
                  test: entry.test,
                  statements: next,
                };
              });
              return {
                ...at(stmt),
                kind: "switch",
                expression: stmt.expression,
                clauses,
              };
            }
            case "try": {
              const handler = stmt.handler;
              return {
                ...at(stmt),
                kind: "try",
                body: wrapBlock(stmt.body),
                handler:
                  handler === undefined
                    ? undefined
                    : {
                        ...at(handler),
                        binding: handler.binding,
                        body: wrapBlock(handler.body),
                      },
                finalizer: undefined,
              };
            }
            default:
              return stmt;
          }
        }
        const asyncCatchBody: BlockStatement = {
          ...at(span),
          kind: "block",
          statements: [
            {
              ...at(span),
              kind: "return",
              expression: runtimeCall(
                "rejectDirectAsyncError",
                [
                  id("$errors", span),
                  member(id("$global"), "hooks", span),
                  id(asyncErr, span),
                ],
                span,
              ),
            },
          ],
        };
        const asyncHandler: CatchClause = {
          ...at(span),
          binding: {
            ...at(span),
            name: asyncErr,
            type: undefined,
            initializer: undefined,
          },
          body: asyncCatchBody,
        };
        if (!hasFinallyClause(callbackBody)) {
          const entryStatements: Statement[] = [];
          for (let i = 0; i < parameters.length; i++) {
            const regName = registerArguments[i];
            if (regName === undefined)
              throw "SCRIPT_REGISTER_ARGUMENT_INVARIANT";
            entryStatements.push({
              ...at(span),
              kind: "variable",
              mode: "const",
              exported: false,
              declarations: [
                {
                  ...at(span),
                  name: regName,
                  type: named("unknown"),
                  initializer: {
                    ...at(span),
                    kind: "conditional",
                    test: listIsUndefined,
                    consequent: nativeArgument(scalarNumber(i, span), span),
                    alternate: {
                      ...at(span),
                      kind: "index",
                      object: id(asyncList, span),
                      index: scalarNumber(i, span),
                    },
                  },
                },
              ],
            });
          }
          const wrappedStatements: Statement[] = [];
          for (const stmt of callbackBody.statements) {
            if (stmt !== undefined) wrappedStatements.push(wrapReturns(stmt));
          }
          wrappedStatements.push({
            ...at(span),
            kind: "return",
            expression: runtimeCall(
              "resolveDirectAsyncResult",
              [
                id("$errors", span),
                member(id("$global"), "hooks", span),
                id("undefined", span),
              ],
              span,
            ),
          });
          const tryBody: BlockStatement = {
            ...at(span),
            kind: "block",
            statements: wrappedStatements,
          };
          entryStatements.push({
            ...at(span),
            kind: "try",
            body: tryBody,
            handler: asyncHandler,
            finalizer: undefined,
          });
          const asyncEntryBody: BlockStatement = {
            ...at(span),
            kind: "block",
            statements: entryStatements,
          };
          const asyncEntry: Expression = {
            ...at(span),
            kind: "arrow",
            scriptEntry: true,
            noLegacyArguments: true,
            parameters: [
              { ...at(span), name: calleeName, type: named("unknown") },
              { ...at(span), name: receiverName, type: named("unknown") },
              { ...at(span), name: newTargetName, type: named("unknown") },
              { ...at(span), name: asyncList, type: optionalList },
            ],
            returnType: named("unknown"),
            body: asyncEntryBody,
          };
          suspensionArguments[0] = id("undefined", span);
          suspensionArguments.push(temporary(asyncEntry));
        } else {
          const bodyRef = temporary(callback);
          const asyncCallee = "$ac" + serial++;
          const asyncRecv = "$ar" + serial++;
          const asyncNewTarget = "$ant" + serial++;
          const asyncCount = "$an" + serial++;
          const asyncRes = "$av" + serial++;
          const countExpr: Expression = {
            ...at(span),
            kind: "conditional",
            test: listIsUndefined,
            consequent: nativeArgumentCount(span),
            alternate: member(id(asyncList, span), "length", span),
          };
          const argExpr = (idx: number): Expression => ({
            ...at(span),
            kind: "conditional",
            test: listIsUndefined,
            consequent: {
              ...at(span),
              kind: "conditional",
              test: scalarBinary(
                ">",
                id(asyncCount, span),
                scalarNumber(idx, span),
                span,
              ),
              consequent: nativeArgument(scalarNumber(idx, span), span),
              alternate: id("undefined", span),
            },
            alternate: {
              ...at(span),
              kind: "index",
              object: id(asyncList, span),
              index: scalarNumber(idx, span),
            },
          });
          const asyncTryBody: BlockStatement = {
            ...at(span),
            kind: "block",
            statements: [
              {
                ...at(span),
                kind: "expression",
                expression: {
                  ...at(span),
                  kind: "assignment",
                  target: id(asyncRes, span),
                  value: {
                    ...at(span),
                    kind: "call",
                    callee: bodyRef,
                    arguments: [
                      id(asyncCallee, span),
                      id(asyncRecv, span),
                      id("undefined", span),
                      id(asyncCount, span),
                      argExpr(0),
                      argExpr(1),
                    ],
                  },
                },
              },
            ],
          };
          const asyncEntryBody: BlockStatement = {
            ...at(span),
            kind: "block",
            statements: [
              {
                ...at(span),
                kind: "variable",
                mode: "const",
                exported: false,
                declarations: [
                  {
                    ...at(span),
                    name: asyncCount,
                    type: named("number"),
                    initializer: countExpr,
                  },
                ],
              },
              {
                ...at(span),
                kind: "variable",
                mode: "let",
                exported: false,
                declarations: [
                  {
                    ...at(span),
                    name: asyncRes,
                    type: named("unknown"),
                    initializer: id("undefined", span),
                  },
                ],
              },
              {
                ...at(span),
                kind: "try",
                body: asyncTryBody,
                handler: asyncHandler,
                finalizer: undefined,
              },
              {
                ...at(span),
                kind: "return",
                expression: runtimeCall(
                  "resolveDirectAsyncResult",
                  [
                    id("$errors", span),
                    member(id("$global"), "hooks", span),
                    id(asyncRes, span),
                  ],
                  span,
                ),
              },
            ],
          };
          const asyncEntry: Expression = {
            ...at(span),
            kind: "arrow",
            scriptEntry: true,
            noLegacyArguments: true,
            parameters: [
              { ...at(span), name: asyncCallee, type: named("unknown") },
              { ...at(span), name: asyncRecv, type: named("unknown") },
              { ...at(span), name: asyncNewTarget, type: named("unknown") },
              { ...at(span), name: asyncList, type: optionalList },
            ],
            returnType: named("unknown"),
            body: asyncEntryBody,
          };
          suspensionArguments[0] = bodyRef;
          suspensionArguments.push(temporary(asyncEntry));
        }
      }
      const createdAsync = retainSource(
        runtimeCall(
          asyncGenerator
            ? "createSourceAsyncGeneratorFunction"
            : generator
              ? "createSourceGeneratorFunction"
              : directAsync
                ? register
                  ? "createRegisterSourceAsyncFunction"
                  : "createSourceAsyncFunction"
                : "createSourceAsyncCellFunction",
          suspensionArguments,
          span,
        ),
        retainedSpan,
      );
      if (directAsync && !compactResults) {
        const directCand =
          directAsyncBySpan.get(span.start) ??
          (options.sourceStart !== undefined
            ? directAsyncBySpan.get(options.sourceStart)
            : undefined);
        if (directCand !== undefined) {
          const fnTemp = temporary(createdAsync, true);
          expression({
            ...at(span),
            kind: "assignment",
            target: id(directCand.slotName, span),
            value: fnTemp,
          });
          return fnTemp;
        }
      }
      return createdAsync;
    }
    const canConstruct = !arrow && !method && !options.packed;
    const constructible: Expression = {
      ...at(span),
      kind: "boolean",
      value: canConstruct,
    };
    const callerPolicyName = options.packed
      ? "none"
      : codeStrict
        ? "opaque"
        : canConstruct
          ? "legacy"
          : "visible";
    const callerPolicy = text(callerPolicyName, span);
    if (nativeEntry) {
      const optionalList: TypeNode = {
        ...at(span),
        kind: "union",
        members: [list, named("undefined")],
      };
      const args = [calleeName, receiverName, newTargetName, incomingArguments];
      const begin = statements.length;
      if (options.baseConstructor) {
        // Class constructors throw TypeError when invoked without `new`
        // before parameter defaults or body statements run.
        statements.push({
          ...at(span),
          kind: "if",
          test: {
            ...at(span),
            kind: "binary",
            operator: "===",
            left: id(newTargetName, span),
            right: id("undefined", span),
          },
          consequent: {
            ...at(span),
            kind: "throw",
            expression: runtimeCall(
              "createRuntimeError",
              [id("$errors", span), text("type", span)],
              span,
            ),
          },
          alternate: undefined,
        });
      }
      // Called with actual operands, the entry links an activation record
      // into its frame (codegen), which names its callee for stack traces
      // and caller reflection. Called with a list, the source function's
      // heap bookkeeping describes it (sourceFunction).
      statements.push(callbackBody);
      const nativeParameters: Parameter[] = [];
      for (const name of args) {
        if (name === undefined) throw "SCRIPT_NATIVE_HEADER_INVARIANT";
        nativeParameters.push({
          ...at(span),
          name,
          type: name === incomingArguments ? optionalList : named("unknown"),
        });
      }
      const noLegacyArguments: true | undefined =
        callerPolicyName !== "legacy" ? true : undefined;
      const nativeArrow: Expression = {
        ...at(span),
        kind: "arrow",
        scriptEntry: true,
        ...(noLegacyArguments === true ? { noLegacyArguments } : {}),
        parameters: nativeParameters,
        returnType: named("unknown"),
        body: {
          ...at(span),
          kind: "block",
          statements: statements.splice(begin),
        },
      };
      let nativeBody: Expression;
      if (
        functionDepth > 0 &&
        !compactResults &&
        canHoistNativeBody(nativeArrow)
      ) {
        const hoistedName = "$hb" + String(hoistedNativeBodies.length);
        hoistedNativeBodies.push({
          ...generated,
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [
            {
              ...generated,
              name: hoistedName,
              type: undefined,
              initializer: nativeArrow,
            },
          ],
        });
        nativeBody = id(hoistedName, span);
      } else {
        nativeBody = temporary(nativeArrow);
      }
      if (options.baseConstructor) {
        const classBridgeParameters: Parameter[] = [
          { ...at(span), name: receiverName, type: named("unknown") },
          { ...at(span), name: argsName, type: list },
          { ...at(span), name: newTargetName, type: named("unknown") },
        ];
        const classBridge: Expression = {
          ...at(span),
          kind: "arrow",
          parameters: classBridgeParameters,
          returnType: named("unknown"),
          body: {
            ...at(span),
            kind: "call",
            scriptCall: true,
            callee: nativeBody,
            arguments: [
              id("undefined", span),
              id(receiverName, span),
              id(newTargetName, span),
              id(argsName, span),
            ],
          },
        };
        const onEntry = options.onNativeClassEntry;
        if (onEntry !== undefined) onEntry(nativeBody);
        return classBridge;
      }
      if (nativeName === undefined) throw "SCRIPT_NATIVE_NAME_INVARIANT";
      const omitBridge =
        !canConstruct &&
        callerPolicyName !== "legacy" &&
        (!tailEnabled || homeObject === undefined);
      let bridge: Expression;
      if (omitBridge) {
        bridge = id("undefined", span);
      } else {
        const bridgeParameters: Parameter[] = [];
        const bridgeArguments: Expression[] = [];
        for (const name of [
          receiverName,
          argsName,
          calleeName,
          newTargetName,
        ]) {
          if (name === undefined) throw "SCRIPT_NATIVE_BRIDGE_INVARIANT";
          bridgeParameters.push({
            ...at(span),
            name,
            type: name === argsName ? list : named("unknown"),
          });
        }
        for (const name of [
          calleeName,
          receiverName,
          newTargetName,
          argsName,
        ]) {
          if (name === undefined) throw "SCRIPT_NATIVE_BRIDGE_INVARIANT";
          bridgeArguments.push(id(name, span));
        }
        bridge = {
          ...at(span),
          kind: "arrow",
          parameters: bridgeParameters,
          returnType: named("unknown"),
          body: {
            ...at(span),
            kind: "call",
            scriptCall: true,
            callee: nativeBody,
            arguments: bridgeArguments,
          },
        };
      }
      const ignoresSecondArg =
        arrow &&
        parameters.length <= 1 &&
        !parameters.some((p) => p !== undefined && p.rest);
      const nativeArgs: Expression[] = [
        bridge,
        nativeBody,
        { ...at(span), kind: "boolean", value: tailEnabled },
        constructible,
        id("$errors"),
        member(id("$global"), "hooks", span),
        nativeName,
        scalarNumber(length, span),
        homeObject ?? id("undefined"),
        callerPolicy,
      ];
      if (ignoresSecondArg)
        nativeArgs.push({ ...at(span), kind: "boolean", value: true });
      let createdNative = retainSource(
        runtimeCall("createNativeSourceFunction", nativeArgs, span),
        retainedSpan,
      );
      if (
        !arrow &&
        !method &&
        !suspending &&
        body.kind === "block" &&
        isForwardingInitializeConstructor(parameters, body)
      ) {
        createdNative = runtimeCall(
          "markForwardingConstructor",
          [createdNative, scalarNumber(1, span)],
          span,
        );
      }
      const inlineCand = inlineCandidatePlan?.bySpan.get(span.start);
      const inlineCtor = inlineCandidatePlan?.ctorBySpan.get(span.start);
      const inlineSlot =
        inlineCand !== undefined && inlineCand.slotIndex >= 0
          ? inlineCand.slotIndex
          : inlineCtor !== undefined && inlineCtor.slotIndex >= 0
            ? inlineCtor.slotIndex
            : -1;
      if (inlineSlot >= 0) {
        const fnTemp = temporary(createdNative, false);
        expression({
          ...at(span),
          kind: "assignment",
          target: slotField("$fc", inlineSlot, span),
          value: fnTemp,
        });
        return fnTemp;
      }
      return createdNative;
    }
    // One call names, creates and retains the source of each function.
    if (compactResults && sourceText !== undefined && !tailEnabled)
      return runtimeCall(
        "createRetainedSourceFunction",
        [
          callback,
          constructible,
          id("$errors"),
          member(id("$global"), "hooks", span),
          functionName ?? text("", span),
          { ...at(span), kind: "number", value: length, raw: "" + length },
          homeObject ?? id("undefined"),
          callerPolicy,
          retainedSource(retainedSpan),
        ],
        span,
      );
    const functionArguments: Expression[] = [
      callback,
      constructible,
      id("$errors"),
      member(id("$global"), "hooks", span),
      runtimeCall(
        "propertyFunctionName",
        [functionName ?? text("", span)],
        span,
      ),
      { ...at(span), kind: "number", value: length, raw: "" + length },
      homeObject ?? id("undefined"),
      callerPolicy,
    ];
    return retainSource(
      {
        ...at(span),
        kind: "call",
        callee: id(
          tailEnabled
            ? "createTailSourceFunction"
            : register
              ? wideRegister
                ? "createWideRegisterSourceFunction"
                : "createRegisterSourceFunction"
              : "createSourceFunction",
        ),
        arguments: functionArguments,
        typeArguments: [],
      },
      retainedSpan,
    );
  }
  function classValue(
    node: ClassDefinition,
    inferredName: Expression | undefined,
  ): Expression {
    const addedClassTypeParams: string[] = [];
    for (const tp of node.typeParameters ?? []) {
      if (tp !== undefined && !activeTypeParameters.has(tp.name)) {
        activeTypeParameters.add(tp.name);
        addedClassTypeParams.push(tp.name);
      }
    }
    const outerClassConstructor = currentClassConstructor;
    const decorated =
      (node.decorators?.length ?? 0) !== 0 ||
      node.elements.some(
        (element) =>
          element.kind !== "static-block" &&
          (element.decorators?.length ?? 0) !== 0,
      );
    if (decorated) usesDecorators = true;
    function decoratorList(
      decorators: readonly Expression[] | undefined,
      span: Span,
    ): Expression {
      const list = typedList("ClassDecorator", span);
      for (const decorator of decorators ?? []) {
        if (decorator === undefined) throw "CLASS_DECORATOR_INVARIANT";
        const target = callTarget(decorator);
        const evaluated = temporary(target.value, true);
        expression({
          ...at(span),
          kind: "call",
          callee: member(list, "push", span),
          arguments: [
            object(["value", "receiver"], [evaluated, target.receiver], span),
          ],
          typeArguments: [],
        });
      }
      return list;
    }
    const classDecorators = decorated
      ? decoratorList(node.decorators, node)
      : id("undefined");
    const decorationState = decorated
      ? temporary(runtimeCall("createClassDecorationState", [], node))
      : id("undefined");
    const outerScope = scope,
      outerLexical = lexical,
      outerStrict = strict;
    strict = true;
    const className = node.name;
    const classBinding = selfBindings.get(node);
    let record: Expression | undefined;
    if (classBinding !== undefined)
      reserveLexicalSlot(classBinding, node, true);
    else if (dynamicBindings || className !== undefined) {
      const classRecord = temporary(
        call("createDeclarativeEnvironment", [id("undefined")], node),
      );
      record = classRecord;
      scope = temporary(
        call("createDeclarativeScope", [outerScope, classRecord], node),
      );
      lexical = classRecord;
      if (className !== undefined)
        expression(
          call(
            "createImmutableBinding",
            [
              classRecord,
              text(className, node),
              { ...at(node), kind: "boolean", value: true },
            ],
            node,
          ),
        );
    }
    function initializeClassName(value: Expression): void {
      if (classBinding !== undefined)
        initializeKnownLexical(classBinding, value, node);
      else if (className !== undefined) {
        const classRecord = record;
        if (classRecord === undefined) throw "SCRIPT_CLASS_BINDING_INVARIANT";
        expression(
          call(
            "initializeBinding",
            [classRecord, text(className, node), value],
            node,
          ),
        );
      }
    }
    const heritage =
      node.heritage === undefined
        ? undefined
        : temporary(
            runtimeCall(
              "classHeritage",
              [
                temporary(value(node.heritage), true),
                id("$errors"),
                member(id("$global"), "hooks", node),
              ],
              node,
            ),
          );
    const privateNames = new Map<string, Expression>();
    for (const element of node.elements) {
      if (element === undefined) throw "CLASS_ELEMENT_INVARIANT";
      if (
        element.kind === "static-block" ||
        element.ambient !== undefined ||
        !element.private
      )
        continue;
      const key = element.key;
      if (key.kind !== "string") throw "PRIVATE_NAME_INVARIANT";
      if (!privateNames.has(key.value))
        privateNames.set(
          key.value,
          temporary(
            runtimeCall("createPrivateName", [text(key.value, key)], key),
          ),
        );
    }
    privateScopes.push({ names: privateNames });
    const instanceFields = typedList("ClassField", node);
    const instancePrivate = typedList("ClassPrivateMethod", node);
    const staticPrivate = typedList("ClassPrivateMethod", node);
    const privateMethods: PrivateMethodDefinition[] = [];
    const privateAccessors = new Map<string, PrivateMethodDefinition>();
    const staticSteps: Expression[] = [];
    const decoratedSteps: {
      readonly plan: Expression;
      readonly group: number;
      readonly span: Span;
    }[] = [];
    function decorationPlan(
      element: ClassElement,
      key: Expression,
      decorators: Expression,
      target: Expression,
      method: Expression,
      get: Expression,
      set: Expression,
    ): Expression {
      if (element.kind === "static-block")
        throw "CLASS_DECORATOR_ELEMENT_INVARIANT";
      const privateKey = element.key;
      const kind =
        element.kind === "get"
          ? "getter"
          : element.kind === "set"
            ? "setter"
            : element.kind === "field" && element.accessor
              ? "accessor"
              : element.kind;
      const field = temporary(
        object(
          ["initializers", "extraInitializers"],
          [
            { ...at(element), kind: "array", elements: [] },
            { ...at(element), kind: "array", elements: [] },
          ],
          element,
        ),
        false,
        false,
        named("ClassFieldDecoration"),
      );
      const plan = temporary(
        object(
          [
            "target",
            "name",
            "privateName",
            "kind",
            "static",
            "decorators",
            "field",
            "value",
            "get",
            "set",
          ],
          [
            target,
            key,
            element.private && privateKey.kind === "string"
              ? privateName(privateKey.value, element)
              : id("undefined"),
            text(kind, element),
            { ...at(element), kind: "boolean", value: element.static },
            decorators,
            field,
            method,
            get,
            set,
          ],
          element,
        ),
        false,
        false,
        named("ClassElementDecoration"),
      );
      decoratedSteps.push({
        plan,
        group:
          element.kind === "field" && !element.accessor
            ? element.static
              ? 2
              : 3
            : element.static
              ? 0
              : 1,
        span: element,
      });
      return plan;
    }
    function privateDefinition(
      element: ClassElement,
      method: Expression,
      get: Expression,
      set: Expression,
    ): void {
      if (element.kind === "static-block")
        throw "CLASS_DECORATOR_ELEMENT_INVARIANT";
      const key = element.key;
      if (key.kind !== "string") throw "PRIVATE_NAME_INVARIANT";
      if (element.kind === "method" || element.kind === "field") {
        privateMethods.push({
          ...at(element),
          name: privateName(key.value, element),
          static: element.static,
          kind: element.kind === "field" ? "accessor" : "method",
          value: method,
          get,
          set,
        });
      } else {
        let pair = privateAccessors.get(key.value);
        if (pair === undefined) {
          pair = {
            ...at(element),
            name: privateName(key.value, element),
            static: element.static,
            kind: "accessor",
            value: id("undefined"),
            get: id("undefined"),
            set: id("undefined"),
          };
          privateAccessors.set(key.value, pair);
          privateMethods.push(pair);
        }
        if (element.kind === "get") pair.get = method;
        else pair.set = method;
      }
    }
    /** The function object of a method, getter or setter. */
    function classMethod(
      element: ClassElement,
      key: Expression,
      home: Expression,
    ): Expression {
      if (element.kind === "static-block" || element.kind === "field")
        throw "CLASS_METHOD_ELEMENT_INVARIANT";
      const elementBody = element.body;
      if (elementBody === undefined) throw "CLASS_METHOD_BODY_INVARIANT";
      return temporary(
        callable(element.parameters, elementBody, false, element, {
          sourceStart: element.sourceStart,
          generator: element.generator,
          async: element.async,
          resultType: element.returnType,
          typeParameters: element.typeParameters,
          method: true,
          codeStrict: true,
          functionName:
            element.kind === "method"
              ? key
              : accessorFunctionName(element.kind, key, element),
          homeObject: home,
        }),
      );
    }
    let constructor: ClassElement | undefined;
    for (const element of node.elements) {
      if (element === undefined) throw "CLASS_ELEMENT_INVARIANT";
      if (element.kind === "static-block" || element.ambient !== undefined)
        continue;
      const key = element.key;
      if (
        element.kind === "method" &&
        !element.static &&
        !element.computed &&
        key.kind === "string" &&
        key.value === "constructor"
      )
        constructor = element;
    }
    // Prepare the definition-time home before constructor callback creation.
    // The same object is published as C.prototype by createBaseClass.
    const prototype = temporary(
      call(
        "createObject",
        [
          heritage === undefined
            ? member(id("$errors"), "objectPrototype", node)
            : member(heritage, "prototypeParent", node),
        ],
        node,
      ),
    );
    let hasInstanceElements = false;
    if (heritage === undefined && !decorated) {
      if (constructor !== undefined && constructor.kind === "method") {
        for (const param of constructor.parameters) {
          if (
            param !== undefined &&
            param.kind !== "pattern-parameter" &&
            param.parameterProperty !== undefined
          ) {
            hasInstanceElements = true;
            break;
          }
        }
      }
      if (!hasInstanceElements) {
        for (const element of node.elements) {
          if (
            element === undefined ||
            element.kind === "static-block" ||
            element.ambient !== undefined ||
            element.static
          )
            continue;
          if (element.kind === "field" || element.private) {
            hasInstanceElements = true;
            break;
          }
        }
      }
    }
    const canUseNativeBaseClassEntry =
      nativeScriptCalls &&
      !compactResults &&
      heritage === undefined &&
      !decorated &&
      !hasInstanceElements;
    let body: Expression = id("undefined", node),
      length = 0;
    let nativeClassEntry: Expression | undefined = undefined;
    if (constructor !== undefined && constructor.kind === "method") {
      const ctorBody = constructor.body;
      if (ctorBody !== undefined) {
        body = callable(constructor.parameters, ctorBody, false, constructor, {
          raw: !canUseNativeBaseClassEntry,
          codeStrict: true,
          homeObject: prototype,
          derived: heritage !== undefined,
          baseConstructor: heritage === undefined,
          onNativeClassEntry: canUseNativeBaseClassEntry
            ? (entry: Expression): void => {
                nativeClassEntry = entry;
              }
            : undefined,
        });
        length = expectedArgumentCount(constructor.parameters);
      }
    } else if (canUseNativeBaseClassEntry) {
      usesNativeScriptCalls = true;
      const emptyCallee = "$callee" + serial++,
        emptyReceiver = "$receiver" + serial++,
        emptyTarget = "$newTarget" + serial++,
        emptyArgs = "$args" + serial++;
      const emptyOptionalList: TypeNode = {
        ...at(node),
        kind: "union",
        members: [
          {
            ...at(node),
            kind: "array",
            readonly: true,
            element: named("unknown"),
          },
          named("undefined"),
        ],
      };
      nativeClassEntry = temporary({
        ...at(node),
        kind: "arrow",
        scriptEntry: true,
        noLegacyArguments: true,
        parameters: [
          { ...at(node), name: emptyCallee, type: named("unknown") },
          { ...at(node), name: emptyReceiver, type: named("unknown") },
          { ...at(node), name: emptyTarget, type: named("unknown") },
          { ...at(node), name: emptyArgs, type: emptyOptionalList },
        ],
        returnType: named("unknown"),
        body: {
          ...at(node),
          kind: "block",
          statements: [
            {
              ...at(node),
              kind: "if",
              test: {
                ...at(node),
                kind: "binary",
                operator: "===",
                left: id(emptyTarget, node),
                right: id("undefined", node),
              },
              consequent: {
                ...at(node),
                kind: "throw",
                expression: runtimeCall(
                  "createRuntimeError",
                  [id("$errors", node), text("type", node)],
                  node,
                ),
              },
              alternate: undefined,
            },
            { ...at(node), kind: "return", expression: id("undefined", node) },
          ],
        },
      });
    }
    const constructorArgs: Expression[] = [
      className === undefined
        ? runtimeCall(
            "propertyFunctionName",
            [inferredName ?? text("", node)],
            node,
          )
        : text(className, node),
      { ...at(node), kind: "number", value: length, raw: "" + length },
      body,
      instanceFields,
      id("$errors"),
      member(id("$global"), "hooks", node),
    ];
    if (heritage !== undefined)
      constructorArgs.push(member(heritage, "constructorParent", node));
    constructorArgs.push(prototype, instancePrivate);
    const resolvedNativeClassEntry = nativeClassEntry;
    if (decorated)
      constructorArgs.push(
        member(decorationState, "instanceInitializers", node),
      );
    else if (resolvedNativeClassEntry !== undefined) {
      constructorArgs.push(id("undefined", node), resolvedNativeClassEntry);
    }
    const classSource: Span =
      node.sourceStart === undefined
        ? node
        : { start: node.sourceStart, end: node.end };
    const result = temporary(
      retainSource(
        runtimeCall(
          heritage === undefined ? "createBaseClass" : "createDerivedClass",
          constructorArgs,
          node,
        ),
        classSource,
      ),
    );
    const staticReceiver = decorated ? temporary(result, false, true) : result;
    if (className !== undefined)
      currentClassConstructor = { name: className, expr: result };
    const staticReadonlyFields: Expression[] = [];
    if (constructor !== undefined && constructor.kind === "method") {
      for (const param of constructor.parameters) {
        if (param === undefined || param.kind === "pattern-parameter") continue;
        const propName = param.parameterProperty;
        if (propName === undefined) continue;
        const noopInit: Expression = {
          ...at(param),
          kind: "arrow",
          parameters: [
            { ...at(param), name: "$r", type: named("unknown") },
            {
              ...at(param),
              name: "$a",
              type: {
                ...at(param),
                kind: "array",
                element: named("unknown"),
                readonly: true,
              },
            },
          ],
          returnType: named("unknown"),
          body: id("undefined", param),
        };
        const pNames = ["name", "initialize", "deferred"];
        const pValues: Expression[] = [
          text(propName, param),
          noopInit,
          { ...at(param), kind: "boolean", value: true },
        ];
        if (checkContracts) {
          const paramContract = contract(param.type);
          const paramSchema =
            paramContract === 0
              ? buildValueContractSchema(param.type, param, true)
              : undefined;
          if (paramContract !== 0) {
            pNames.push("contract");
            pValues.push(contractValue(paramContract, param));
          } else if (paramSchema !== undefined) {
            pNames.push("schema");
            pValues.push(paramSchema);
          }
          if (
            (paramContract !== 0 || paramSchema !== undefined) &&
            param.optional === true
          ) {
            pNames.push("optional");
            pValues.push({ ...at(param), kind: "boolean", value: true });
          }
          if (param.parameterReadonly === true) {
            usesPrimitiveContracts = true;
            pNames.push("readonly");
            pValues.push({ ...at(param), kind: "boolean", value: true });
          }
        }
        expression({
          ...at(param),
          kind: "call",
          callee: member(instanceFields, "push", param),
          arguments: [object(pNames, pValues, param)],
          typeArguments: [],
        });
      }
    }
    for (const element of node.elements) {
      if (element === undefined) throw "CLASS_ELEMENT_INVARIANT";
      if (element === constructor) continue;
      if (element.kind === "static-block") {
        const initialize = temporary(
          callable([], element.body, false, element, {
            raw: true,
            method: true,
            codeStrict: true,
            homeObject: result,
          }),
        );
        staticSteps.push({
          ...at(element),
          kind: "call",
          callee: initialize,
          arguments: [
            staticReceiver,
            { ...at(element), kind: "array", elements: [] },
          ],
          typeArguments: [],
        });
        continue;
      }
      if (element.ambient !== undefined) continue;
      const elementDecorators = decorated
        ? decoratorList(element.decorators, element)
        : id("undefined");
      const key = temporary(
        checkedOperatorValue(
          "objectPropertyKey",
          [result, temporary(value(element.key), true)],
          element,
        ),
      );
      if (element.kind !== "field") {
        const home = element.static ? result : prototype;
        const method = classMethod(element, key, home);
        if (!decorated) {
          if (element.private)
            privateDefinition(
              element,
              method,
              id("undefined"),
              id("undefined"),
            );
          else {
            const definition: Expression[] = [home, key];
            if (element.kind !== "method")
              definition.push({
                ...at(element),
                kind: "boolean",
                value: element.kind === "set",
              });
            definition.push(
              method,
              id("$errors"),
              member(id("$global"), "hooks", element),
            );
            expression(
              runtimeCall(
                element.kind === "method"
                  ? "defineClassMethodValue"
                  : "defineClassAccessorValue",
                definition,
                element,
              ),
            );
          }
          continue;
        }
        const plan = decorationPlan(
          element,
          key,
          elementDecorators,
          home,
          method,
          id("undefined"),
          id("undefined"),
        );
        if (
          checkContracts &&
          element.kind === "method" &&
          !element.private &&
          (element.decorators?.length ?? 0) !== 0
        ) {
          const parameters: Expression[] = [];
          let rest = 0;
          for (const parameter of element.parameters) {
            if (parameter === undefined) throw "SCRIPT_PARAMETER_INVARIANT";
            const annotation = parameter.type;
            if (parameter.rest) {
              if (annotation?.kind === "array")
                rest = contract(annotation.element);
              continue;
            }
            let mask = contract(annotation);
            if (
              mask !== 0 &&
              (parameter.optional || parameter.initializer !== undefined)
            )
              mask |= primitiveContractBit("undefined");
            parameters.push(contractValue(mask, parameter));
          }
          expression(
            runtimeCall(
              "attachClassMethodContract",
              [
                home,
                key,
                object(
                  ["parameters", "rest", "result"],
                  [
                    { ...at(element), kind: "array", elements: parameters },
                    contractValue(rest, element),
                    contractValue(contract(element.returnType), element),
                  ],
                  element,
                ),
                id("$errors"),
              ],
              element,
            ),
          );
        }
        if (element.private)
          privateDefinition(
            element,
            member(plan, "value", element),
            id("undefined"),
            id("undefined"),
          );
        continue;
      }
      const implementation = callable(
        [],
        element.initializer ?? id("undefined"),
        false,
        element,
        {
          method: true,
          raw: true,
          inferredName: key,
          codeStrict: true,
          homeObject: element.static ? result : prototype,
          classFieldInitializer: true,
        },
      );
      let accessorGet: Expression = id("undefined"),
        accessorSet: Expression = id("undefined");
      const fieldNames: string[] = ["name", "initialize"];
      const fieldValues: Expression[] = [key, implementation];
      const fieldContract = contract(element.type);
      const fieldSchema =
        fieldContract === 0
          ? buildValueContractSchema(element.type, element, true)
          : undefined;
      if (fieldContract !== 0) {
        fieldNames.push("contract");
        fieldValues.push(contractValue(fieldContract, element));
      } else if (fieldSchema !== undefined) {
        fieldNames.push("schema");
        fieldValues.push(fieldSchema);
      }
      if (element.initializer === undefined) {
        fieldNames.push("deferred");
        fieldValues.push({ ...at(element), kind: "boolean", value: true });
      }
      if (
        (fieldContract !== 0 || fieldSchema !== undefined) &&
        element.optional === true
      ) {
        fieldNames.push("optional");
        fieldValues.push({ ...at(element), kind: "boolean", value: true });
      }
      if (checkContracts && element.readonly === true) {
        usesPrimitiveContracts = true;
        fieldNames.push("readonly");
        fieldValues.push({ ...at(element), kind: "boolean", value: true });
      }
      if (element.accessor) {
        usesAutoAccessors = true;
        const storage = temporary(
          runtimeCall("createPrivateName", [text("", element)], element),
        );
        const privateKey = element.key;
        if (element.private && privateKey.kind !== "string")
          throw "PRIVATE_NAME_INVARIANT";
        const prepared = temporary(
          runtimeCall(
            "prepareClassAutoAccessor",
            [
              element.static ? result : prototype,
              key,
              storage,
              element.private && privateKey.kind === "string"
                ? privateName(privateKey.value, element)
                : id("undefined"),
              id("$errors"),
              member(id("$global"), "hooks", element),
            ],
            element,
          ),
          false,
          false,
          decorated ? undefined : named("ClassPrivateMethod"),
        );
        accessorGet = member(prepared, "get", element);
        accessorSet = member(prepared, "set", element);
        if (element.private && !decorated)
          expression({
            ...at(element),
            kind: "call",
            callee: member(
              element.static ? staticPrivate : instancePrivate,
              "push",
              element,
            ),
            arguments: [prepared],
            typeArguments: [],
          });
        fieldNames.push("privateName");
        fieldValues.push(storage);
      } else if (element.private) {
        const privateKey = element.key;
        if (privateKey.kind !== "string") throw "PRIVATE_NAME_INVARIANT";
        fieldNames.push("privateName");
        fieldValues.push(privateName(privateKey.value, element));
      }
      if (decorated) {
        const plan = decorationPlan(
          element,
          key,
          elementDecorators,
          element.static ? result : prototype,
          id("undefined"),
          accessorGet,
          accessorSet,
        );
        fieldNames.push("decoration");
        fieldValues.push(member(plan, "field", element));
        if (element.private && element.accessor)
          privateDefinition(
            element,
            id("undefined"),
            member(plan, "get", element),
            member(plan, "set", element),
          );
      }
      const field = object(fieldNames, fieldValues, element);
      if (element.static) {
        const prepared = temporary(field, false, false, named("ClassField"));
        if (checkContracts && element.readonly === true && !element.private)
          staticReadonlyFields.push(prepared);
        staticSteps.push(
          runtimeCall(
            "initializeClassFields",
            [
              staticReceiver,
              { ...at(element), kind: "array", elements: [prepared] },
              id("$errors"),
              member(id("$global"), "hooks", element),
            ],
            element,
          ),
        );
      } else {
        expression({
          ...at(element),
          kind: "call",
          callee: member(instanceFields, "push", element),
          arguments: [field],
          typeArguments: [],
        });
      }
    }
    for (let group = 0; group < 4; group++) {
      for (const step of decoratedSteps) {
        if (step === undefined) throw "CLASS_DECORATOR_STEP_INVARIANT";
        if (step.group === group)
          expression(
            runtimeCall(
              "decorateClassElement",
              [
                step.plan,
                decorationState,
                id("$errors"),
                member(id("$global"), "hooks", step.span),
              ],
              step.span,
            ),
          );
      }
    }
    for (const method of privateMethods) {
      if (method === undefined) throw "PRIVATE_METHOD_INVARIANT";
      const definition =
        method.kind === "method"
          ? object(
              ["name", "kind", "value"],
              [method.name, text("method", method), method.value],
              method,
            )
          : object(
              ["name", "kind", "get", "set"],
              [method.name, text("accessor", method), method.get, method.set],
              method,
            );
      expression({
        ...at(method),
        kind: "call",
        callee: member(
          method.static ? staticPrivate : instancePrivate,
          "push",
          method,
        ),
        arguments: [definition],
        typeArguments: [],
      });
    }
    if (!decorated) initializeClassName(result);
    const inlineClassCtor =
      !decorated && heritage === undefined
        ? inlineCandidatePlan?.ctorBySpan.get(node.start)
        : undefined;
    if (inlineClassCtor !== undefined && inlineClassCtor.slotIndex >= 0) {
      expression({
        ...at(node),
        kind: "assignment",
        target: slotField("$fc", inlineClassCtor.slotIndex, node),
        value: result,
      });
    }
    expression(
      runtimeCall(
        "initializeClassPrivateMethods",
        [result, staticPrivate, id("$errors")],
        node,
      ),
    );
    if (decorated) {
      const replacement = runtimeCall(
        "decorateClass",
        [
          result,
          classDecorators,
          decorationState,
          constructorArgs[0] ?? text("", node),
          id("$errors"),
          member(id("$global"), "hooks", node),
        ],
        node,
      );
      expression({
        ...at(node),
        kind: "assignment",
        target: staticReceiver,
        value: replacement,
      });
    }
    if (decorated) initializeClassName(staticReceiver);
    if (decorated)
      expression(
        runtimeCall(
          "runClassInitializers",
          [
            member(decorationState, "staticInitializers", node),
            staticReceiver,
            id("$errors"),
          ],
          node,
        ),
      );
    for (const step of staticSteps) {
      if (step === undefined) throw "CLASS_STATIC_STEP_INVARIANT";
      expression(step);
    }
    if (staticReadonlyFields.length !== 0) {
      expression(
        runtimeCall(
          "freezeReadonlyClassFields",
          [
            staticReceiver,
            { ...at(node), kind: "array", elements: staticReadonlyFields },
            id("$errors"),
          ],
          node,
        ),
      );
    }
    if (decorated)
      expression(
        runtimeCall(
          "runClassInitializers",
          [
            member(decorationState, "classInitializers", node),
            staticReceiver,
            id("$errors"),
          ],
          node,
        ),
      );
    privateScopes.pop();
    if (classBinding !== undefined) releaseLocalSlots([classBinding]);
    scope = outerScope;
    lexical = outerLexical;
    strict = outerStrict;
    currentClassConstructor = outerClassConstructor;
    for (const tp of addedClassTypeParams) activeTypeParameters.delete(tp);
    return staticReceiver;
  }
  function value(
    node: Expression,
    inferredName: Expression | undefined = undefined,
  ): Expression {
    if (isOptionalChain(node)) return optionalChainValue(node, false).value;
    switch (node.kind) {
      case "class-expression":
        return classValue(node.definition, inferredName);
      case "regexp":
        usesRegExpLiterals = true;
        return runtimeCall(
          "createRegExpLiteral",
          [
            text(node.pattern, node),
            text(node.flags, node),
            id("$errors"),
            member(id("$global"), "hooks", node),
          ],
          node,
        );
      case "bigint":
        return runtimeCall(
          "createBigIntLiteral",
          [text(node.value, node)],
          node,
        );
      case "number":
      case "string":
      case "boolean":
      case "null":
        return node;
      case "private-in":
        return temporary(
          runtimeCall(
            "hasPrivateObjectValueOrThrow",
            [
              temporary(value(node.object), true),
              privateName(node.name, node),
              id("$errors"),
            ],
            node,
          ),
          true,
        );
      case "new-target":
        return newTarget;
      case "super":
        return fail(node, "Script super reference lowering is not implemented");
      case "this":
        return thisValue(node);
      case "tagged-template": {
        const target = callTarget(node.tag);
        const callee = temporary(target.value, true);
        const name = "$templateSite" + serial++;
        const template = node.template;
        templateSites.push({
          ...at(node),
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [
            {
              ...at(node),
              name,
              type: named("TemplateSite"),
              initializer: object(
                ["cooked", "raw"],
                [
                  {
                    ...at(template),
                    kind: "array",
                    elements: template.parts.map((part) =>
                      part === undefined
                        ? id("undefined", template)
                        : text(part, template),
                    ),
                  },
                  {
                    ...at(template),
                    kind: "array",
                    elements: template.raw.map((part) => text(part, template)),
                  },
                ],
                template,
              ),
            },
          ],
        });
        const arguments_: Expression[] = [
          temporary(
            runtimeCall(
              "getTemplateObject",
              [
                id(name, node),
                id("$errors"),
                member(id("$global"), "hooks", node),
              ],
              node,
            ),
            true,
          ),
        ];
        for (const substitution of template.substitutions) {
          if (substitution === undefined)
            throw "TEMPLATE_SUBSTITUTION_INVARIANT";
          arguments_.push(temporary(value(substitution), true));
        }
        return invokePrepared(callee, target.receiver, arguments_, node);
      }
      case "template-expression": {
        const first = node.parts[0];
        if (
          first === undefined ||
          node.parts.length !== node.substitutions.length + 1
        )
          throw "TEMPLATE_PARTS_INVARIANT";
        let result: Expression = text(first, node);
        for (let i = 0; i < node.substitutions.length; i++) {
          const substitution = node.substitutions[i],
            tail = node.parts[i + 1];
          if (substitution === undefined || tail === undefined)
            throw "TEMPLATE_SUBSTITUTION_INVARIANT";
          const converted = checkedOperatorValue(
            "stringValue",
            [temporary(value(substitution), true)],
            substitution,
          );
          result = temporary({
            ...at(node),
            kind: "binary",
            operator: "+",
            left: {
              ...at(node),
              kind: "binary",
              operator: "+",
              left: result,
              right: converted,
            },
            right: text(tail, node),
          });
        }
        return result;
      }
      case "array": {
        if (node.elements.length === 0) {
          usesSmallArrays = true;
          return temporary(
            runtimeCall("createArray0", [id("$errors", node)], node),
          );
        }
        let dense = true;
        for (const element of node.elements)
          if (element.kind === "spread" || element.kind === "elision")
            dense = false;
        if (dense) {
          // Without spreads or holes the literal is CreateArrayFromList of its
          // element values. They are evaluated in order first; creating the
          // array observes nothing, so creating it after them is equivalent.
          const values: Expression[] = [];
          for (const element of node.elements) {
            if (element.kind === "spread" || element.kind === "elision")
              throw "SCRIPT_ARRAY_ELEMENT_INVARIANT";
            values.push(temporary(value(element), true));
          }
          if (values.length <= 4) {
            usesSmallArrays = true;
            const args: Expression[] = [];
            for (const item of values) args.push(item);
            args.push(id("$errors", node));
            return temporary(
              runtimeCall(`createArray${values.length}`, args, node),
            );
          }
          return temporary(
            runtimeCall(
              "createArrayFromList",
              [
                { ...at(node), kind: "array", elements: values },
                { ...at(node), kind: "number", value: 0, raw: "0" },
                member(id("$errors"), "arrayPrototype", node),
                id("$errors"),
                member(id("$global"), "hooks", node),
              ],
              node,
            ),
          );
        }
        // Track the next index across spreads and elisions, then finalize trailing holes.
        const result = temporary(
          call(
            "createArrayObject",
            [
              {
                ...at(node),
                kind: "number",
                value: 0,
                raw: "0",
              },
              member(id("$errors"), "arrayPrototype", node),
              member(id("$errors"), "arrayHooks", node),
              member(id("$global"), "hooks", node),
            ],
            node,
          ),
        );
        let nextIndex: Expression = {
          ...at(node),
          kind: "number",
          value: 0,
          raw: "0",
        };
        for (let index = 0; index < node.elements.length; index++) {
          const element = node.elements[index];
          if (element === undefined) throw "SCRIPT_ARRAY_ELEMENT_INVARIANT";
          if (element.kind === "spread") {
            nextIndex = temporary(
              runtimeCall(
                "appendScriptArraySpread",
                [
                  result,
                  nextIndex,
                  temporary(value(element.value), true),
                  id("$errors"),
                  member(id("$global"), "hooks", element),
                ],
                element,
              ),
            );
            continue;
          }
          const currentIndex = nextIndex;
          nextIndex = temporary({
            ...at(element),
            kind: "binary",
            operator: "+",
            left: currentIndex,
            right: { ...at(element), kind: "number", value: 1, raw: "1" },
          });
          if (element.kind === "elision") continue;
          const initialized = temporary(value(element), true);
          expression(
            call(
              "createDataProperty",
              [
                result,
                {
                  ...at(element),
                  kind: "call",
                  callee: id("String", element),
                  arguments: [currentIndex],
                },
                initialized,
                member(id("$global"), "hooks", element),
              ],
              element,
            ),
          );
        }
        expression(
          runtimeCall(
            "finishScriptArray",
            [
              result,
              nextIndex,
              id("$errors"),
              member(id("$global"), "hooks", node),
            ],
            node,
          ),
        );
        return result;
      }
      case "object": {
        // Only `key: value` definitions with static keys: their values
        // cannot observe the object (no methods, accessors, spreads or
        // computed keys), so evaluating them before creating it is
        // equivalent, and the site can remember the shape they reach.
        const literalKeys: string[] = [];
        let staticData = node.properties.length !== 0;
        for (const property of node.properties) {
          if (property === undefined) throw "SCRIPT_PROPERTY_INVARIANT";
          if (property.kind === "spread") {
            staticData = false;
            continue;
          }
          if (
            property.keyExpression !== undefined ||
            property.computed === true ||
            property.accessor !== undefined ||
            property.prototypeSetter === true ||
            property.method === true
          )
            staticData = false;
          else literalKeys.push(property.name);
        }
        if (staticData) {
          usesObjectLiterals = true;
          const values: Expression[] = [];
          for (const property of node.properties) {
            if (property === undefined || property.kind === "spread")
              throw "SCRIPT_PROPERTY_INVARIANT";
            values.push(
              temporary(
                value(property.value, text(property.name, property)),
                true,
              ),
            );
          }
          if (values.length <= 4) {
            const args: Expression[] = [
              member(id("$errors"), "objectPrototype", node),
              objectLiteralSite(literalKeys, node),
            ];
            for (const item of values) args.push(item);
            args.push(member(id("$global"), "hooks", node));
            return temporary(
              runtimeCall(`createLiteralObject${values.length}`, args, node),
            );
          }
          return temporary(
            runtimeCall(
              "createLiteralObject",
              [
                member(id("$errors"), "objectPrototype", node),
                objectLiteralSite(literalKeys, node),
                { ...at(node), kind: "array", elements: values },
                member(id("$global"), "hooks", node),
              ],
              node,
            ),
          );
        }
        if (node.properties.length === 0) {
          usesObjectLiterals = true;
          return temporary(
            runtimeCall(
              "createLiteralObject0",
              [
                member(id("$errors"), "objectPrototype", node),
                objectLiteralSite([], node),
              ],
              node,
            ),
          );
        }
        const result = temporary(
          call(
            "createObject",
            [member(id("$errors"), "objectPrototype", node)],
            node,
          ),
        );
        for (const property of node.properties) {
          if (property === undefined) throw "SCRIPT_PROPERTY_INVARIANT";
          if (property.kind === "spread") {
            expression(
              runtimeCall(
                "copyObjectProperties",
                [
                  result,
                  temporary(value(property.value), true),
                  { ...at(property), kind: "array", elements: [] },
                  member(id("$global"), "hooks", property),
                  id("$errors"),
                ],
                property,
              ),
            );
            continue;
          }
          const propertyName =
            property.keyExpression === undefined
              ? text(property.name, property)
              : temporary(
                  checkedOperatorValue(
                    "objectPropertyKey",
                    [result, temporary(value(property.keyExpression), true)],
                    property,
                  ),
                );
          const propertyValue = property.value;
          const accessor = property.accessor;
          if (property.prototypeSetter === true) {
            expression(
              runtimeCall(
                "setObjectLiteralPrototype",
                [result, temporary(value(propertyValue), true)],
                property,
              ),
            );
            continue;
          }
          const initialized = temporary(
            property.method && propertyValue.kind === "function-expression"
              ? callable(
                  propertyValue.parameters,
                  propertyValue.body,
                  false,
                  propertyValue,
                  {
                    generator: propertyValue.generator,
                    async: propertyValue.async,
                    resultType: propertyValue.returnType,
                    typeParameters: propertyValue.typeParameters,
                    method: true,
                    codeStrict: propertyValue.strict ?? strict,
                    functionName:
                      accessor === undefined
                        ? propertyName
                        : accessorFunctionName(
                            accessor,
                            propertyName,
                            property,
                          ),
                    homeObject: result,
                  },
                )
              : value(propertyValue, propertyName),
            true,
          );
          // The fresh literal has not escaped; its configurable definitions cannot fail.
          if (accessor !== undefined) {
            expression(
              call(
                "createAccessorProperty",
                [
                  result,
                  propertyName,
                  initialized,
                  {
                    ...at(property),
                    kind: "boolean",
                    value: accessor === "set",
                  },
                  member(id("$global"), "hooks", property),
                ],
                property,
              ),
            );
            continue;
          }
          expression(
            call(
              "createDataProperty",
              [
                result,
                propertyName,
                initialized,
                member(id("$global"), "hooks", property),
              ],
              property,
            ),
          );
        }
        return result;
      }
      case "function-expression": {
        const selfName = node.name;
        if (selfName === undefined)
          return callable(node.parameters, node.body, false, node, {
            generator: node.generator,
            resultType: node.returnType,
            typeParameters: node.typeParameters,
            async: node.async,
            codeStrict: node.strict ?? strict,
            functionName: inferredName,
          });
        const outerScope = scope;
        const selfBinding = selfBindings.get(node);
        let record: Expression | undefined;
        if (selfBinding !== undefined) {
          reserveLexicalSlot(selfBinding, node, false);
          sloppySelfBindings.add(selfBinding);
        } else {
          const selfRecord = temporary(
            call("createDeclarativeEnvironment", [id("undefined")], node),
          );
          record = selfRecord;
          expression(
            call(
              "createImmutableBinding",
              [
                selfRecord,
                text(selfName, node),
                { ...at(node), kind: "boolean", value: false },
              ],
              node,
            ),
          );
          scope = temporary(
            call("createDeclarativeScope", [outerScope, selfRecord], node),
          );
        }
        const fn = temporary(
          callable(node.parameters, node.body, false, node, {
            generator: node.generator,
            resultType: node.returnType,
            typeParameters: node.typeParameters,
            async: node.async,
            codeStrict: node.strict ?? strict,
            functionName: text(selfName, node),
          }),
          true,
        );
        if (selfBinding !== undefined) {
          initializeKnownLexical(selfBinding, fn, node);
          releaseLocalSlots([selfBinding]);
          sloppySelfBindings.delete(selfBinding);
        } else {
          if (record === undefined) throw "SCRIPT_FUNCTION_SELF_INVARIANT";
          expression(
            call("initializeBinding", [record, text(selfName, node), fn], node),
          );
        }
        scope = outerScope;
        return fn;
      }
      case "arrow":
        return callable(node.parameters, node.body, true, node, {
          resultType: node.returnType,
          typeParameters: node.typeParameters,
          async: node.async,
          codeStrict: node.strict ?? strict,
          functionName: inferredName,
        });
      case "group":
        return value(node.expression, inferredName);
      case "member":
      case "index": {
        if (
          node.kind === "member" &&
          !node.optional &&
          !node.private &&
          node.object.kind === "identifier"
        ) {
          const objBinding = localBindingReferences.get(node.object.start);
          const so =
            objBinding !== undefined
              ? scalarObjectSlots.get(objBinding)
              : undefined;
          if (so !== undefined) {
            const fieldIdx = so.keys.indexOf(node.property);
            const fv = fieldIdx >= 0 ? so.fieldVars[fieldIdx] : undefined;
            if (fv !== undefined) {
              const resTemp = temporary(id("undefined", node), true, true);
              if (resTemp.kind !== "identifier")
                throw "SCALAR_OBJECT_READ_INVARIANT";
              const readNode = node;
              const slowStmts = nestedStatements(() => {
                statements.push(
                  assignTo(
                    resTemp.name,
                    readAssignment(captureAssignment(readNode)),
                    readNode,
                  ),
                );
              });
              statements.push({
                ...at(node),
                kind: "if",
                test: id(so.liveVar, node),
                consequent: assignTo(resTemp.name, id(fv, node), node),
                alternate: block(slowStmts, node),
              });
              return id(resTemp.name, node);
            }
          }
        }
        if (
          node.kind === "member" &&
          !node.optional &&
          !node.private &&
          node.property === "length" &&
          node.object.kind === "identifier"
        ) {
          const arrBinding = localBindingReferences.get(node.object.start);
          const elems =
            arrBinding !== undefined
              ? scalarArraySlots.get(arrBinding)
              : undefined;
          if (elems !== undefined) return scalarNumber(elems.length, node);
        } else if (
          node.kind === "index" &&
          !node.optional &&
          node.object.kind === "identifier"
        ) {
          const arrBinding = localBindingReferences.get(node.object.start);
          const elems =
            arrBinding !== undefined
              ? scalarArraySlots.get(arrBinding)
              : undefined;
          if (elems !== undefined) {
            const idxVal = temporary(value(node.index), true);
            const res = temporary(id("undefined", node), true, true);
            if (res.kind !== "identifier")
              throw "SCALAR_ARRAY_RESULT_INVARIANT";
            const hit = temporary(
              { ...at(node), kind: "boolean", value: false },
              false,
              true,
            );
            if (hit.kind !== "identifier") throw "SCALAR_ARRAY_HIT_INVARIANT";
            let selectChain: Statement | undefined = undefined;
            for (let i = elems.length - 1; i >= 0; i--) {
              const el = elems[i];
              if (el === undefined) continue;
              selectChain = {
                ...at(node),
                kind: "if",
                test: scalarBinary("===", idxVal, scalarNumber(i, node), node),
                consequent: block(
                  [
                    assignTo(res.name, copyIdentifier(el, node), node),
                    assignTo(
                      hit.name,
                      { ...at(node), kind: "boolean", value: true },
                      node,
                    ),
                  ],
                  node,
                ),
                alternate: selectChain,
              };
            }
            if (selectChain !== undefined) {
              statements.push({
                ...at(node),
                kind: "if",
                test: numberOperand(idxVal, node),
                consequent: block([selectChain], node),
                alternate: undefined,
              });
            }
            const indexSpan: Span = node;
            const fallbackStmts = nestedStatements(() => {
              usesSmallArrays = true;
              const args: Expression[] = [];
              for (const el of elems) {
                if (el !== undefined) args.push(copyIdentifier(el, indexSpan));
              }
              args.push(id("$errors", indexSpan));
              const mat = temporary(
                runtimeCall(`createArray${elems.length}`, args, indexSpan),
              );
              statements.push(
                assignTo(
                  res.name,
                  propertyValue(mat, idxVal, indexSpan),
                  indexSpan,
                ),
              );
            });
            statements.push({
              ...at(node),
              kind: "if",
              test: {
                ...at(node),
                kind: "unary",
                operator: "!",
                operand: copyIdentifier(hit, node),
              },
              consequent: block(fallbackStmts, node),
              alternate: undefined,
            });
            return id(res.name, node);
          }
        }
        if (
          node.kind === "member" &&
          !node.optional &&
          !node.private &&
          functionDepth > 0 &&
          !dynamicBindings &&
          !compactResults &&
          (entryKind === "script" || entryKind === "module")
        ) {
          const revProps: string[] = [node.property];
          let baseExpr: Expression = node.object;
          while (
            baseExpr.kind === "member" &&
            !baseExpr.optional &&
            !baseExpr.private &&
            revProps.length < 4
          ) {
            revProps.push(baseExpr.property);
            baseExpr = baseExpr.object;
          }
          if (baseExpr.kind === "identifier" && baseExpr.name !== "undefined") {
            const props: string[] = [];
            for (let i = revProps.length - 1; i >= 0; i--) {
              const p = revProps[i];
              if (p !== undefined) props.push(p);
            }
            const chainKey = globalChainAllowed(baseExpr.name, baseExpr, props);
            if (chainKey !== undefined) {
              const prop0 = props[0];
              const watchedMember =
                props.length === 1 && prop0 !== undefined
                  ? lookupWatchedMember(baseExpr.name, baseExpr, prop0, node)
                  : undefined;
              if (watchedMember !== undefined) {
                const baseName = baseExpr.name;
                const s: Span = node;
                const resName = "$wcm" + serial++;
                statements.push({
                  ...at(s),
                  kind: "variable",
                  mode: "let",
                  exported: false,
                  declarations: [
                    {
                      ...at(s),
                      name: resName,
                      type: named("unknown"),
                      initializer: id("undefined", s),
                    },
                  ],
                });
                const fastStmts = nestedStatements(() => {
                  statements.push(
                    assignTo(resName, watchedLiteralExpr(watchedMember, s), s),
                  );
                });
                const slowStmts = nestedStatements(() => {
                  const site = temporary(globalChainCache(chainKey, s));
                  const slowResName = "$gcv" + serial++;
                  statements.push({
                    ...at(s),
                    kind: "variable",
                    mode: "let",
                    exported: false,
                    declarations: [
                      {
                        ...at(s),
                        name: slowResName,
                        type: named("unknown"),
                        initializer: runtimeCall(
                          "cachedGlobalChain",
                          [copyIdentifier(site, s)],
                          s,
                        ),
                      },
                    ],
                  });
                  const keyExprs: Expression[] = [];
                  for (const prop of props) keyExprs.push(text(prop, s));
                  const rootScope =
                    entryKind === "module" ? id("$globalScope") : id("$scope");
                  statements.push({
                    ...at(s),
                    kind: "if",
                    test: runtimeCall(
                      "absentGlobalChainValue",
                      [id(slowResName, s), copyIdentifier(site, s)],
                      s,
                    ),
                    consequent: assignTo(
                      slowResName,
                      call(
                        "resolveGlobalChain",
                        [
                          rootScope,
                          text(baseName, s),
                          { ...at(s), kind: "array", elements: keyExprs },
                          { ...at(s), kind: "boolean", value: strict },
                          id("$errors", s),
                          copyIdentifier(site, s),
                        ],
                        s,
                      ),
                      s,
                    ),
                    alternate: undefined,
                  });
                  statements.push(assignTo(resName, id(slowResName, s), s));
                });
                statements.push({
                  ...at(s),
                  kind: "if",
                  test: watchedConstValid(s),
                  consequent: block(fastStmts, s),
                  alternate: block(slowStmts, s),
                });
                return id(resName, s);
              }
              const site = temporary(globalChainCache(chainKey, node));
              const resName = "$gcv" + serial++;
              statements.push({
                ...at(node),
                kind: "variable",
                mode: "let",
                exported: false,
                declarations: [
                  {
                    ...at(node),
                    name: resName,
                    type: named("unknown"),
                    initializer: runtimeCall(
                      "cachedGlobalChain",
                      [copyIdentifier(site, node)],
                      node,
                    ),
                  },
                ],
              });
              const keyExprs: Expression[] = [];
              for (const prop of props) keyExprs.push(text(prop, node));
              const rootScope =
                entryKind === "module" ? id("$globalScope") : id("$scope");
              statements.push({
                ...at(node),
                kind: "if",
                test: runtimeCall(
                  "absentGlobalChainValue",
                  [id(resName, node), copyIdentifier(site, node)],
                  node,
                ),
                consequent: assignTo(
                  resName,
                  call(
                    "resolveGlobalChain",
                    [
                      rootScope,
                      text(baseExpr.name, node),
                      { ...at(node), kind: "array", elements: keyExprs },
                      { ...at(node), kind: "boolean", value: strict },
                      id("$errors", node),
                      copyIdentifier(site, node),
                    ],
                    node,
                  ),
                  node,
                ),
                alternate: undefined,
              });
              return id(resName, node);
            }
          }
        }
        return readAssignment(captureAssignment(node));
      }
      case "new": {
        const target = temporary(value(node.callee), true);
        if (
          nativeScriptCalls &&
          !compactResults &&
          !node.arguments.some((argument) => argument?.kind === "spread")
        ) {
          let newCallee = node.callee;
          while (newCallee.kind === "group") newCallee = newCallee.expression;
          if (
            newCallee.kind === "identifier" &&
            newCallee.name === "Array" &&
            node.arguments.length === 0
          ) {
            usesSmallArrays = true;
            const intrinsics =
              loopIntrinsics !== undefined
                ? copyIdentifier(loopIntrinsics, node)
                : member(id("$errors"), "intrinsicFunctions", node);
            const hoisted = loopIntrinsicFields.get("array");
            const arrayCtor =
              hoisted !== undefined
                ? copyIdentifier(hoisted, node)
                : temporary(member(intrinsics, "array", node));
            const fastRes = "$newArr" + serial++;
            statements.push({
              ...at(node),
              kind: "variable",
              mode: "let",
              exported: false,
              declarations: [
                {
                  ...at(node),
                  name: fastRes,
                  type: named("unknown"),
                  initializer: id("undefined", node),
                },
              ],
            });
            const fallbackStart = statements.length;
            const slow = constructNative(target, node.arguments, node);
            expression({
              ...at(node),
              kind: "assignment",
              target: id(fastRes, node),
              value: slow,
            });
            const fallbackBlock: BlockStatement = {
              ...at(node),
              kind: "block",
              statements: statements.splice(fallbackStart),
            };
            statements.push({
              ...at(node),
              kind: "if",
              test: scalarBinary(
                "&&",
                scalarBinary("!==", arrayCtor, id("undefined", node), node),
                scalarBinary("===", target, arrayCtor, node),
                node,
              ),
              consequent: {
                ...at(node),
                kind: "expression",
                expression: {
                  ...at(node),
                  kind: "assignment",
                  target: id(fastRes, node),
                  value: runtimeCall(
                    "createArray0",
                    [id("$errors", node)],
                    node,
                  ),
                },
              },
              alternate: fallbackBlock,
            });
            return id(fastRes, node);
          }
          if (
            inlineCandidatePlan !== undefined &&
            currentInlineCount < maxInlineSitesPerFunction &&
            currentInlineNodes < maxInlineNodesPreCheck
          ) {
            const directCtors =
              newCallee.kind === "identifier"
                ? inlineCandidatePlan.ctorByIdentifier.get(newCallee.name)
                : undefined;
            const fwKey =
              newCallee.kind === "member" &&
              !newCallee.optional &&
              !newCallee.private
                ? newCallee.property
                : newCallee.kind === "identifier"
                  ? newCallee.name
                  : undefined;
            const fwCtors =
              fwKey !== undefined
                ? inlineCandidatePlan.forwardingInitsByName.get(fwKey)
                : undefined;
            if (
              (directCtors !== undefined && directCtors.length > 0) ||
              (fwCtors !== undefined && fwCtors.length > 0)
            ) {
              const actuals = node.arguments.map((argument) => {
                if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
                return temporary(value(argument), true);
              });
              const inlResName = "$inlNew" + serial++;
              const inlDoneName = "$inlNewDone" + serial++;
              const inlStmts = emitInlineConstructCandidates(
                inlineCandidatePlan,
                directCtors,
                fwCtors,
                target,
                actuals,
                inlResName,
                inlDoneName,
                node,
                0,
                activeInlineSpans,
                makeInlineEmitterContext(),
              );
              const emittedNodes =
                inlStmts !== undefined && inlStmts.length > 0
                  ? countInlineAstNodes(inlStmts)
                  : 0;
              if (
                inlStmts !== undefined &&
                inlStmts.length > 0 &&
                emittedNodes <= maxInlineConstructNodesPerSite &&
                currentInlineNodes + emittedNodes <=
                  maxInlineConstructTotalNodes
              ) {
                currentInlineCount++;
                currentInlineNodes += emittedNodes;
                statements.push({
                  ...at(node),
                  kind: "variable",
                  mode: "let",
                  exported: false,
                  declarations: [
                    {
                      ...at(node),
                      name: inlResName,
                      type: named("unknown"),
                      initializer: id("undefined", node),
                    },
                  ],
                });
                statements.push({
                  ...at(node),
                  kind: "variable",
                  mode: "let",
                  exported: false,
                  declarations: [
                    {
                      ...at(node),
                      name: inlDoneName,
                      type: named("boolean"),
                      initializer: {
                        ...at(node),
                        kind: "boolean",
                        value: false,
                      },
                    },
                  ],
                });
                for (const s of inlStmts) statements.push(s);
                const fallbackStart = statements.length;
                const slow = constructNative(
                  target,
                  node.arguments,
                  node,
                  actuals,
                );
                expression({
                  ...at(node),
                  kind: "assignment",
                  target: id(inlResName, node),
                  value: slow,
                });
                const fallbackBlock: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: statements.splice(fallbackStart),
                };
                statements.push({
                  ...at(node),
                  kind: "if",
                  test: negate(id(inlDoneName, node), node),
                  consequent: fallbackBlock,
                  alternate: undefined,
                });
                return id(inlResName, node);
              }
              return constructNative(target, node.arguments, node, actuals);
            }
          }
          return constructNative(target, node.arguments, node);
        }
        const args = argumentList(node.arguments, node);
        return checkedRuntimeValue(
          "constructObjectValue",
          [target, args, member(id("$global"), "object", node)],
          node,
        );
      }
      case "call": {
        const numeric = numericCallAt(node);
        if (numeric !== undefined) {
          const checked: Expression[] = [];
          for (const argument of node.arguments) {
            if (argument === undefined) throw "numeric argument invariant";
            const evaluated = temporary(value(argument), true);
            checked.push({
              ...at(argument),
              kind: "satisfies",
              assertion: "as",
              type: named("number"),
              expression: evaluated,
            });
          }
          return runtimeCall(numeric.target, checked, node);
        }
        let target = node.callee;
        while (target.kind === "group") target = target.expression;
        if (target.kind === "super") {
          const context = derivedContext,
            constructor = activeConstructor;
          if (context === undefined || constructor === undefined)
            fail(node, "super call requires a derived constructor context");
          const base = temporary(call("objectPrototype", [constructor], node));
          const args = argumentList(node.arguments, node);
          const result = temporary(
            call(
              "constructSuper",
              [context, base, args, id("undefined")],
              node,
            ),
          );
          check(member(result, "error", node), node);
          return member(result, "value", node);
        }
        if (
          !compactResults &&
          !node.optional &&
          !isTailCall(node) &&
          target.kind === "member" &&
          !target.optional &&
          !target.private &&
          target.property === "then" &&
          node.arguments.length === 1
        ) {
          const arg0 = node.arguments[0];
          if (
            arg0 !== undefined &&
            arg0.kind === "arrow" &&
            !arg0.async &&
            arg0.returnType === undefined &&
            arg0.parameters.length <= 2
          ) {
            const argBody = arg0.body;
            if (argBody.kind !== "block") {
              const paramSet = new Set<string>();
              let paramsOk = true;
              for (const p of arg0.parameters) {
                if (
                  p === undefined ||
                  p.kind === "pattern-parameter" ||
                  p.rest ||
                  p.initializer !== undefined ||
                  p.type !== undefined
                ) {
                  paramsOk = false;
                  break;
                }
                paramSet.add(p.name);
              }
              if (paramsOk && isPureDirectAsyncExpr(argBody, paramSet)) {
                usesRegisterCalls = true;
                const recv = temporary(value(target.object), true);
                const method = temporary(
                  readProperty(recv, text("then", target), target, true),
                  true,
                );
                const cacheName = "$ht" + serial++;
                hoistedNativeBodies.push({
                  ...generated,
                  kind: "variable",
                  mode: "let",
                  exported: false,
                  declarations: [
                    {
                      ...generated,
                      name: cacheName,
                      type: named("unknown"),
                      initializer: id("undefined", generated),
                    },
                  ],
                });
                const resultSlot = uninitializedGeneralTemporary(node);
                const initStart = statements.length;
                const createdFast = temporary(value(arg0), true);
                statements.push({
                  ...at(node),
                  kind: "expression",
                  expression: {
                    ...at(node),
                    kind: "assignment",
                    target: id(cacheName, node),
                    value: createdFast,
                  },
                });
                const initBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: statements.splice(initStart),
                };
                const fastBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "if",
                      test: scalarBinary(
                        "===",
                        id(cacheName, node),
                        id("undefined", node),
                        node,
                      ),
                      consequent: initBody,
                      alternate: undefined,
                    },
                    {
                      ...at(node),
                      kind: "expression",
                      expression: {
                        ...at(node),
                        kind: "assignment",
                        target: resultSlot,
                        value: runtimeCall(
                          "performIntrinsicPromiseThen1",
                          [id("$errors", node), recv, id(cacheName, node)],
                          node,
                        ),
                      },
                    },
                  ],
                };
                const slowStart = statements.length;
                const createdSlow = temporary(value(arg0), true);
                statements.push({
                  ...at(node),
                  kind: "expression",
                  expression: {
                    ...at(node),
                    kind: "assignment",
                    target: resultSlot,
                    value: runtimeCall(
                      "callRegisterObjectValue",
                      [
                        id("$errors", node),
                        scalarNumber(1, node),
                        method,
                        recv,
                        createdSlow,
                        id("undefined", node),
                      ],
                      node,
                    ),
                  },
                });
                const slowBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: statements.splice(slowStart),
                };
                statements.push({
                  ...at(node),
                  kind: "if",
                  test: scalarBinary(
                    "===",
                    method,
                    member(id("$errors"), "promiseThen", node),
                    node,
                  ),
                  consequent: fastBody,
                  alternate: slowBody,
                });
                return resultSlot;
              }
            }
          }
        }
        if (
          inlineCandidatePlan !== undefined &&
          nativeScriptCalls &&
          !compactResults &&
          !checkMethodCalls &&
          !isTailCall(node) &&
          currentScalarInlineCount < maxScalarInlineSitesPerFunction &&
          currentScalarInlineNodes < maxScalarInlineNodesPreCheck &&
          !node.arguments.some(
            (argument) => argument === undefined || argument.kind === "spread",
          )
        ) {
          const scalarCandidates = selectMethodCandidates(
            inlineCandidatePlan,
            target,
            currentFunctionStart,
            node.arguments.length,
          );
          if (scalarCandidates !== undefined && scalarCandidates.length > 0) {
            let hasScalarOperand = false;
            let receiverCtorSlot = -1;
            if (
              target.kind === "member" &&
              !target.optional &&
              !target.private
            ) {
              let rawRecv: Expression = target.object;
              while (rawRecv.kind === "group") rawRecv = rawRecv.expression;
              if (rawRecv.kind === "identifier") {
                const rb = localBindingReferences.get(rawRecv.start);
                const so =
                  rb !== undefined ? scalarObjectSlots.get(rb) : undefined;
                if (
                  so !== undefined &&
                  so.constructSite !== undefined &&
                  !so.keys.includes(target.property)
                ) {
                  hasScalarOperand = true;
                  receiverCtorSlot = so.ctorSlotIndex;
                }
              } else if (rawRecv.kind === "call" || rawRecv.kind === "new") {
                const resolvedRecv = resolveScalarExprCtor(rawRecv);
                if (
                  resolvedRecv !== undefined &&
                  !resolvedRecv.keys.includes(target.property)
                ) {
                  hasScalarOperand = true;
                  receiverCtorSlot = resolvedRecv.ctor.slotIndex;
                }
              }
            }
            if (!hasScalarOperand) {
              for (let ai = 0; ai < node.arguments.length; ai++) {
                const arg = node.arguments[ai];
                if (arg === undefined || arg.kind === "spread") continue;
                let rawArg: Expression = arg;
                while (rawArg.kind === "group") rawArg = rawArg.expression;
                if (rawArg.kind === "identifier") {
                  const ab = localBindingReferences.get(rawArg.start);
                  if (ab !== undefined && scalarObjectSlots.has(ab)) {
                    hasScalarOperand = true;
                    break;
                  }
                } else if (rawArg.kind === "call" || rawArg.kind === "new") {
                  if (resolveScalarExprCtor(rawArg) !== undefined) {
                    hasScalarOperand = true;
                    break;
                  }
                }
              }
            }
            if (hasScalarOperand) {
              const scalarCallRes = emitScalarInlineCall(
                node,
                target,
                scalarCallCandidates(
                  inlineCandidatePlan,
                  scalarCandidates,
                  receiverCtorSlot,
                  functionDepth > 0 && discardedCalls.has(node.end),
                ),
                undefined,
              );
              if (scalarCallRes !== undefined) return scalarCallRes;
            }
          }
        }
        const secondMemberArg = node.arguments[1];
        const forwardsArguments =
          argumentsForwarding !== undefined &&
          secondMemberArg !== undefined &&
          secondMemberArg.kind === "identifier" &&
          argumentsForwarding.sites.has(secondMemberArg.start);
        const dispatchTarget: Expression = target;
        if (
          nativeScriptCalls &&
          !compactResults &&
          !checkMethodCalls &&
          !isTailCall(node) &&
          dispatchTarget.kind === "member" &&
          !dispatchTarget.private &&
          !dispatchTarget.optional &&
          dispatchTarget.property !== "call" &&
          ungroup(dispatchTarget.object).kind !== "super" &&
          !node.arguments.some((argument) => argument?.kind === "spread") &&
          !forwardsArguments
        ) {
          const dispatched = emitShapeDispatchedMemberCall(
            node,
            dispatchTarget,
            false,
          );
          if (dispatched !== undefined) return dispatched;
        }
        const evaluated = callTarget(node.callee, checkMethodCalls);
        const callee = temporary(evaluated.value, true);
        const methodContract = evaluated.contract;
        if (methodContract !== undefined)
          return checkedRuntimeValue(
            "callWithClassMethodContract",
            [
              callee,
              evaluated.receiver,
              argumentList(node.arguments, node),
              methodContract,
              id("$errors"),
            ],
            node,
          );
        const forwarding = argumentsForwarding;
        const forwarded = node.arguments[1];
        if (
          forwarding !== undefined &&
          forwarded !== undefined &&
          forwarded.kind === "identifier" &&
          forwarding.sites.has(forwarded.start)
        )
          return invokeForwardedApply(
            callee,
            evaluated.receiver,
            node.arguments,
            forwarding,
            node,
          );
        if (
          nativeScriptCalls &&
          !compactResults &&
          !isTailCall(node) &&
          target.kind === "member" &&
          !target.private &&
          !target.optional &&
          target.property === "call" &&
          !node.arguments.some((argument) => argument?.kind === "spread")
        )
          return invokeForwardedCall(
            callee,
            evaluated.receiver,
            node.arguments,
            node,
          );
        if (isDirectEvalCandidate(node))
          return invokeEvalCandidate(
            callee,
            evaluated.receiver,
            node.arguments,
            node,
          );
        const binding =
          target.kind === "identifier"
            ? localBindingReferences.get(target.start)
            : undefined;
        const leaf =
          binding === undefined ? undefined : numericLeaves.get(binding);
        if (leaf !== undefined) {
          const direct = invokeNumericLeaf(
            leaf,
            callee,
            evaluated.receiver,
            node.arguments,
            node,
          );
          if (direct !== undefined) return direct;
        }
        if (
          inlineCandidatePlan !== undefined &&
          !isTailCall(node) &&
          currentInlineCount < maxInlineSitesPerFunction &&
          currentInlineNodes < maxInlineNodesPreCheck &&
          !node.arguments.some((argument) => argument?.kind === "spread")
        ) {
          const candidates = selectMethodCandidates(
            inlineCandidatePlan,
            target,
            currentFunctionStart,
            node.arguments.length,
          );
          if (candidates !== undefined && candidates.length > 0) {
            const actuals = node.arguments.map((argument) => {
              if (argument === undefined) throw "SCRIPT_ARGUMENT_INVARIANT";
              return temporary(value(argument), true);
            });
            const inlResName = "$inlRes" + serial++;
            const inlDoneName = "$inlDone" + serial++;
            const inlStmts = emitInlineCandidates(
              inlineCandidatePlan,
              candidates,
              callee,
              evaluated.receiver,
              actuals,
              inlResName,
              inlDoneName,
              node,
              0,
              activeInlineSpans,
              makeInlineEmitterContext(),
              false,
              undefined,
              undefined,
              undefined,
              target.kind === "member" &&
                !target.optional &&
                target.object.kind === "this" &&
                receiverIsOrdinary &&
                derivedContext === undefined,
            );
            const emittedNodes =
              inlStmts !== undefined && inlStmts.length > 0
                ? countInlineAstNodes(inlStmts)
                : 0;
            const siteNodeLimit =
              candidates.length === 1
                ? maxMonomorphicInlineCallNodesPerSite
                : maxInlineCallNodesPerSite;
            if (
              inlStmts !== undefined &&
              inlStmts.length > 0 &&
              emittedNodes <= siteNodeLimit &&
              currentInlineNodes + emittedNodes <= maxInlineCallTotalNodes
            ) {
              currentInlineCount++;
              currentInlineNodes += emittedNodes;
              statements.push({
                ...at(node),
                kind: "variable",
                mode: "let",
                exported: false,
                declarations: [
                  {
                    ...at(node),
                    name: inlResName,
                    type: named("unknown"),
                    initializer: id("undefined", node),
                  },
                ],
              });
              statements.push({
                ...at(node),
                kind: "variable",
                mode: "let",
                exported: false,
                declarations: [
                  {
                    ...at(node),
                    name: inlDoneName,
                    type: named("boolean"),
                    initializer: { ...at(node), kind: "boolean", value: false },
                  },
                ],
              });
              for (const s of inlStmts) statements.push(s);
              const fallbackStart = statements.length;
              const slowIntrinsic = invokeIntrinsic(
                target,
                callee,
                evaluated.receiver,
                node.arguments,
                node,
                actuals,
              );
              const slow =
                slowIntrinsic !== undefined
                  ? slowIntrinsic
                  : invoke(
                      callee,
                      evaluated.receiver,
                      node.arguments,
                      node,
                      actuals,
                    );
              expression({
                ...at(node),
                kind: "assignment",
                target: id(inlResName, node),
                value: slow,
              });
              const fallbackBlock: BlockStatement = {
                ...at(node),
                kind: "block",
                statements: statements.splice(fallbackStart),
              };
              statements.push({
                ...at(node),
                kind: "if",
                test: negate(id(inlDoneName, node), node),
                consequent: fallbackBlock,
                alternate: undefined,
              });
              return id(inlResName, node);
            }
            const missedIntrinsic = invokeIntrinsic(
              target,
              callee,
              evaluated.receiver,
              node.arguments,
              node,
              actuals,
            );
            if (missedIntrinsic !== undefined) return missedIntrinsic;
            return invoke(
              callee,
              evaluated.receiver,
              node.arguments,
              node,
              actuals,
            );
          }
        }
        const intrinsic = invokeIntrinsic(
          target,
          callee,
          evaluated.receiver,
          node.arguments,
          node,
        );
        if (intrinsic !== undefined) return intrinsic;
        return invoke(callee, evaluated.receiver, node.arguments, node);
      }
      case "conditional": {
        const test = conditionValue(node.test, node);
        const result = temporary(id("undefined", node), true, true);
        const consequent = branchValue(result, node.consequent);
        const alternate = branchValue(result, node.alternate);
        statements.push({
          ...at(node),
          kind: "if",
          test,
          consequent,
          alternate,
        });
        return result;
      }
      case "unary": {
        if (node.operator === "delete") {
          let operand = node.operand;
          while (operand.kind === "group") operand = operand.expression;
          if (operand.kind === "identifier") {
            if (localSlot(operand) !== undefined)
              return { ...at(node), kind: "boolean", value: false };
            return call(
              "deleteBindingReference",
              [reference(operand.name, operand)],
              node,
            );
          }
          if (isOptionalChain(operand))
            return optionalChainValue(operand, true).value;
          if (operand.kind === "member" || operand.kind === "index")
            return deleteAssignment(captureAssignment(operand), node);
          expression(value(operand));
          return { ...at(node), kind: "boolean", value: true };
        }
        if (
          node.operator === "+" ||
          node.operator === "-" ||
          node.operator === "~"
        ) {
          const operand = temporary(value(node.operand), true);
          return unaryOperation(node.operator, operand, node);
        }
        if (node.operator === "!")
          return {
            ...at(node),
            kind: "unary",
            operator: "!",
            operand: conditionValue(node.operand, node),
          };
        if (node.operator === "typeof") {
          let operand = node.operand;
          while (operand.kind === "group") operand = operand.expression;
          let evaluated: Expression;
          if (operand.kind === "identifier") {
            evaluated = identifierValue(operand.name, operand, true);
          } else evaluated = value(operand);
          return objectRuntime(
            "objectValueTypeof",
            [temporary(evaluated, true)],
            node,
          );
        }
        if (node.operator !== "void")
          return fail(
            node,
            "Script unary operator is not implemented: " + node.operator,
          );
        expression(value(node.operand));
        return id("undefined", node);
      }
      case "binary": {
        if (
          !compactResults &&
          (node.operator === "==" ||
            node.operator === "!=" ||
            node.operator === "===" ||
            node.operator === "!==")
        ) {
          const comparison = literalComparison(node);
          if (comparison !== undefined) return comparison;
        }
        if (
          node.operator === "&&" ||
          node.operator === "||" ||
          node.operator === "??"
        ) {
          const result = temporary(value(node.left), true, true);
          const test = logicalTest(node.operator, result, node);
          const consequent = branchValue(result, node.right);
          statements.push({
            ...at(node),
            kind: "if",
            test,
            consequent,
            alternate: undefined,
          });
          return result;
        }
        if (node.operator === ",") {
          expression(value(node.left));
          return value(node.right);
        }
        if (
          node.operator === "instanceof" ||
          node.operator === "in" ||
          node.operator === "==" ||
          node.operator === "!="
        ) {
          const watchedRight =
            !compactResults &&
            (node.operator === "==" || node.operator === "!=")
              ? lookupWatchedExpr(node.right)
              : undefined;
          if (watchedRight !== undefined && watchedRight.kind === "number") {
            const binOp = node.operator;
            const binRight = node.right;
            const s: Span = node;
            const left = temporary(value(node.left), true);
            const litRight = watchedLiteralExpr(watchedRight, binRight);
            const resName = "$wcb" + serial++;
            statements.push({
              ...at(node),
              kind: "variable",
              mode: "let",
              exported: false,
              declarations: [
                {
                  ...at(node),
                  name: resName,
                  type: named("boolean"),
                  initializer: { ...at(node), kind: "boolean", value: false },
                },
              ],
            });
            const fastStmts = nestedStatements(() => {
              const fastMatch = scalarBranch(
                numberOperand(left, s),
                scalarBinary("===", left, litRight, s),
                scalarBranch(
                  isNullishOperand(left, s),
                  { ...at(s), kind: "boolean", value: false },
                  looseEquality(left, litRight, s),
                  s,
                ),
                s,
              );
              statements.push(
                assignTo(
                  resName,
                  binOp === "==" ? fastMatch : negate(fastMatch, s),
                  s,
                ),
              );
            });
            const slowStmts = nestedStatements(() => {
              const prevSup = suppressWatchedConstStart;
              suppressWatchedConstStart = ungroup(binRight).start;
              const right = temporary(value(binRight), true);
              suppressWatchedConstStart = prevSup;
              const slowMatch = scalarBranch(
                bothNumbers(left, right, s),
                scalarBinary("===", left, right, s),
                scalarBranch(
                  scalarBinary(
                    "&&",
                    runtimeCall("isOrdinaryObject", [left], s),
                    runtimeCall("isOrdinaryObject", [right], s),
                    s,
                  ),
                  scalarBinary("===", left, right, s),
                  scalarBranch(
                    isNullishOperand(left, s),
                    nullishEquality(right, s),
                    scalarBranch(
                      isNullishOperand(right, s),
                      nonNullishMatchesNullish(left, s),
                      looseEquality(left, right, s),
                      s,
                    ),
                    s,
                  ),
                  s,
                ),
                s,
              );
              statements.push(
                assignTo(
                  resName,
                  binOp === "==" ? slowMatch : negate(slowMatch, s),
                  s,
                ),
              );
            });
            statements.push({
              ...at(node),
              kind: "if",
              test: watchedConstValid(node),
              consequent: block(fastStmts, node),
              alternate: block(slowStmts, node),
            });
            return id(resName, node);
          }
          const left = temporary(value(node.left), true);
          const right = temporary(value(node.right), true);
          if (
            !compactResults &&
            (node.operator === "==" || node.operator === "!=")
          ) {
            const matches = scalarBranch(
              bothNumbers(left, right, node),
              scalarBinary("===", left, right, node),
              scalarBranch(
                scalarBinary(
                  "&&",
                  runtimeCall("isOrdinaryObject", [left], node),
                  runtimeCall("isOrdinaryObject", [right], node),
                  node,
                ),
                scalarBinary("===", left, right, node),
                scalarBranch(
                  isNullishOperand(left, node),
                  nullishEquality(right, node),
                  scalarBranch(
                    isNullishOperand(right, node),
                    nonNullishMatchesNullish(left, node),
                    looseEquality(left, right, node),
                    node,
                  ),
                  node,
                ),
                node,
              ),
              node,
            );
            return node.operator === "==" ? matches : negate(matches, node);
          }
          const result = temporary(
            objectRuntime(
              node.operator === "==" || node.operator === "!="
                ? "looselyEqual"
                : node.operator === "in"
                  ? "objectValueHasProperty"
                  : "instanceOfValue",
              [left, right, member(id("$global"), "hooks", node)],
              node,
            ),
          );
          check(member(result, "error", node), node);
          if (node.operator === "!=")
            return {
              ...at(node),
              kind: "unary",
              operator: "!",
              operand: member(result, "value", node),
            };
          return member(result, "value", node);
        }
        if (
          arithmeticOperator(node.operator) ||
          ["<", ">", "<=", ">="].includes(node.operator)
        ) {
          const watchedRight = !compactResults
            ? lookupWatchedExpr(node.right)
            : undefined;
          if (watchedRight !== undefined && watchedRight.kind === "number") {
            const binOp = node.operator;
            const binRight = node.right;
            const s: Span = node;
            const left = temporary(value(node.left), true);
            const litRight = watchedLiteralExpr(watchedRight, binRight);
            const isRel =
              binOp === "<" ||
              binOp === "<=" ||
              binOp === ">" ||
              binOp === ">=";
            const resName = "$wca" + serial++;
            statements.push({
              ...at(node),
              kind: "variable",
              mode: "let",
              exported: false,
              declarations: [
                {
                  ...at(node),
                  name: resName,
                  type: isRel ? named("boolean") : named("unknown"),
                  initializer: isRel
                    ? { ...at(node), kind: "boolean", value: false }
                    : id("undefined", node),
                },
              ],
            });
            const fastStmts = nestedStatements(() => {
              statements.push(
                assignTo(resName, binaryOperation(binOp, left, litRight, s), s),
              );
            });
            const slowStmts = nestedStatements(() => {
              const prevSup = suppressWatchedConstStart;
              suppressWatchedConstStart = ungroup(binRight).start;
              const right = temporary(value(binRight), true);
              suppressWatchedConstStart = prevSup;
              statements.push(
                assignTo(resName, binaryOperation(binOp, left, right, s), s),
              );
            });
            statements.push({
              ...at(node),
              kind: "if",
              test: watchedConstValid(node),
              consequent: block(fastStmts, node),
              alternate: block(slowStmts, node),
            });
            return id(resName, node);
          }
          const left = temporary(value(node.left), true);
          const right = temporary(value(node.right), true);
          return binaryOperation(node.operator, left, right, node);
        }
        if (node.operator !== "===" && node.operator !== "!==")
          return fail(
            node,
            "Script binary operator is not implemented: " + node.operator,
          );
        const watchedStrictRight = !compactResults
          ? lookupWatchedExpr(node.right)
          : undefined;
        if (watchedStrictRight !== undefined) {
          const binOp = node.operator;
          const binRight = node.right;
          const s: Span = node;
          const isWatchedNum = watchedStrictRight.kind === "number";
          const left = temporary(value(node.left), true);
          const litRight = watchedLiteralExpr(watchedStrictRight, binRight);
          const resName = "$wcs" + serial++;
          statements.push({
            ...at(node),
            kind: "variable",
            mode: "let",
            exported: false,
            declarations: [
              {
                ...at(node),
                name: resName,
                type: named("boolean"),
                initializer: { ...at(node), kind: "boolean", value: false },
              },
            ],
          });
          const fastStmts = nestedStatements(() => {
            // `strictEqual` emits `left === right` across statically disjoint
            // primitive categories, so non-number watched literals (especially
            // strings) must retain an `unknown` general temporary.
            const eqExpr = isWatchedNum
              ? scalarBinary("===", left, litRight, s)
              : strictEqual(left, temporary(litRight, true), s);
            statements.push(
              assignTo(
                resName,
                binOp === "===" ? eqExpr : negate(eqExpr, s),
                s,
              ),
            );
          });
          const slowStmts = nestedStatements(() => {
            const prevSup = suppressWatchedConstStart;
            suppressWatchedConstStart = ungroup(binRight).start;
            const right = temporary(value(binRight), true);
            suppressWatchedConstStart = prevSup;
            const eqExpr = strictEqual(left, right, s);
            statements.push(
              assignTo(
                resName,
                binOp === "===" ? eqExpr : negate(eqExpr, s),
                s,
              ),
            );
          });
          statements.push({
            ...at(node),
            kind: "if",
            test: watchedConstValid(node),
            consequent: block(fastStmts, node),
            alternate: block(slowStmts, node),
          });
          return id(resName, node);
        }
        // Capture operands before later effects and retain general encodings:
        // JavaScript permits comparisons of statically disjoint categories.
        const left = temporary(value(node.left), true);
        const right = temporary(value(node.right), true);
        const equal = strictEqual(left, right, node);
        return node.operator === "==="
          ? equal
          : { ...at(node), kind: "unary", operator: "!", operand: equal };
      }
      case "identifier": {
        return identifierValue(node.name, node);
      }
      case "assignment": {
        if (node.target.kind === "object" || node.target.kind === "array") {
          const assigned = temporary(value(node.value), true);
          assignPattern(node.target, assigned);
          return assigned;
        }
        const assignTarget = node.target;
        if (
          assignTarget.kind === "member" &&
          !assignTarget.optional &&
          !assignTarget.private
        ) {
          const assignObj = assignTarget.object;
          if (assignObj.kind === "identifier") {
            const objBinding = localBindingReferences.get(assignObj.start);
            const so =
              objBinding !== undefined
                ? scalarObjectSlots.get(objBinding)
                : undefined;
            if (so !== undefined) {
              const fieldIdx = so.keys.indexOf(assignTarget.property);
              const fv = fieldIdx >= 0 ? so.fieldVars[fieldIdx] : undefined;
              if (fv !== undefined) {
                const assigned = temporary(
                  value(node.value, assignmentName(assignTarget)),
                  true,
                );
                const slowStmts = nestedStatements(() => {
                  writeAssignment(captureAssignment(assignTarget), assigned);
                });
                statements.push({
                  ...at(node),
                  kind: "if",
                  test: id(so.liveVar, node),
                  consequent: assignTo(fv, assigned, node),
                  alternate: block(slowStmts, node),
                });
                return assigned;
              }
            }
          }
        }
        const target = captureAssignment(node.target);
        const watchedAssign =
          target.property !== undefined &&
          target.superReceiver === undefined &&
          target.privateName === undefined &&
          !compactResults
            ? lookupWatchedExpr(node.value)
            : undefined;
        if (watchedAssign !== undefined) {
          const assignVal = node.value;
          const assignName = assignmentName(assignTarget);
          const s: Span = node;
          const lit = watchedLiteralExpr(watchedAssign, assignVal);
          const resName = "$wcw" + serial++;
          statements.push({
            ...at(node),
            kind: "variable",
            mode: "let",
            exported: false,
            declarations: [
              {
                ...at(node),
                name: resName,
                type: named("unknown"),
                initializer: id("undefined", node),
              },
            ],
          });
          const fastStmts = nestedStatements(() => {
            writeAssignment(target, lit);
            statements.push(assignTo(resName, lit, s));
          });
          const slowStmts = nestedStatements(() => {
            const prevSup = suppressWatchedConstStart;
            suppressWatchedConstStart = ungroup(assignVal).start;
            const dyn = temporary(value(assignVal, assignName), true);
            suppressWatchedConstStart = prevSup;
            writeAssignment(target, dyn);
            statements.push(assignTo(resName, dyn, s));
          });
          statements.push({
            ...at(node),
            kind: "if",
            test: watchedConstValid(node),
            consequent: block(fastStmts, node),
            alternate: block(slowStmts, node),
          });
          return id(resName, node);
        }
        const assigned = temporary(
          value(node.value, assignmentName(node.target)),
          true,
        );
        writeAssignment(target, assigned);
        return assigned;
      }
      case "compound": {
        const operator = node.operator;
        if (
          !arithmeticOperator(operator) &&
          operator !== "&&" &&
          operator !== "||" &&
          operator !== "??"
        )
          fail(
            node,
            "Script compound operator is not implemented: " + operator,
          );
        const target = captureAssignment(node.target, true);
        const previous = temporary(readAssignment(target), true);
        if (operator === "&&" || operator === "||" || operator === "??") {
          const result = temporary(previous, true, true);
          const test = logicalTest(operator, previous, node);
          const start = statements.length;
          const assigned = temporary(
            value(node.value, assignmentName(node.target)),
            true,
          );
          writeAssignment(target, assigned, true);
          expression({
            ...at(node),
            kind: "assignment",
            target: result,
            value: assigned,
          });
          const consequent: BlockStatement = {
            ...at(node),
            kind: "block",
            statements: statements.splice(start),
          };
          statements.push({
            ...at(node),
            kind: "if",
            test,
            consequent,
            alternate: undefined,
          });
          return result;
        }
        const right = temporary(value(node.value), true);
        const directCell =
          !compactResults && operator !== "**"
            ? directFixedCell(target)
            : undefined;
        if (directCell !== undefined)
          return binaryOperation(operator, previous, right, node, directCell);
        const assigned = temporary(
          binaryOperation(operator, previous, right, node),
          true,
        );
        writeAssignment(target, assigned, true);
        return assigned;
      }
      case "update": {
        const target = captureAssignment(node.target, true);
        const previous = temporary(readAssignment(target), true);
        return updateAssignment(target, previous, node);
      }
      case "await":
      case "yield": {
        if (
          entryKind === "module" &&
          functionDepth === 0 &&
          node.kind === "await"
        )
          moduleSuspends = true;
        const input = suspensionInput;
        if (input === undefined)
          return fail(node, "suspension requires a native continuation");
        if (node.kind === "await") {
          let operand = node.expression;
          let count = 1;
          for (;;) {
            while (operand.kind === "group") operand = operand.expression;
            if (operand.kind !== "await") break;
            count++;
            operand = operand.expression;
          }
          if (count > 1) return awaitChain(operand, count, node);
          if (
            !compactResults &&
            operand.kind === "call" &&
            !operand.optional &&
            operand.arguments.length <= 1
          ) {
            const callee = operand.callee;
            if (
              callee.kind === "member" &&
              !callee.optional &&
              !callee.private &&
              callee.property === "resolve"
            ) {
              const calleeObj = callee.object;
              const firstArg = operand.arguments[0];
              if (
                calleeObj.kind === "identifier" &&
                calleeObj.name === "Promise" &&
                (firstArg === undefined || firstArg.kind !== "spread")
              ) {
                usesDirectAsync = true;
                const recv = temporary(value(calleeObj), true);
                const method = temporary(
                  readProperty(recv, text("resolve", callee), callee, true),
                  true,
                );
                const argVal =
                  firstArg !== undefined
                    ? temporary(value(firstArg), true)
                    : id("undefined", operand);
                const awaitedResult = uninitializedGeneralTemporary(node);
                const fastBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "expression",
                      expression: {
                        ...at(node),
                        kind: "assignment",
                        target: awaitedResult,
                        value: argVal,
                      },
                    },
                  ],
                };
                const slowBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "expression",
                      expression: {
                        ...at(node),
                        kind: "assignment",
                        target: awaitedResult,
                        value: runtimeCall(
                          "callRegisterObjectValue",
                          [
                            id("$errors", operand),
                            scalarNumber(
                              firstArg !== undefined ? 1 : 0,
                              operand,
                            ),
                            method,
                            recv,
                            argVal,
                            id("undefined", operand),
                          ],
                          operand,
                        ),
                      },
                    },
                  ],
                };
                statements.push({
                  ...at(node),
                  kind: "if",
                  test: runtimeCall(
                    "isCleanPromiseIntrinsic",
                    [id("$errors", operand), recv, method],
                    operand,
                  ),
                  consequent: fastBody,
                  alternate: slowBody,
                });
                return awaitLoweredValue(awaitedResult, node);
              }
            }
          }
          if (
            !compactResults &&
            operand.kind === "new" &&
            operand.arguments.length === 1
          ) {
            const newCallee = operand.callee;
            const exec = operand.arguments[0];
            if (
              newCallee.kind === "identifier" &&
              newCallee.name === "Promise" &&
              exec !== undefined &&
              exec.kind === "arrow" &&
              !exec.async &&
              exec.returnType === undefined &&
              exec.parameters.length === 1
            ) {
              const execBody = exec.body;
              const param = exec.parameters[0];
              if (
                execBody.kind === "call" &&
                !execBody.optional &&
                execBody.arguments.length <= 1 &&
                param !== undefined &&
                param.kind !== "pattern-parameter" &&
                !param.rest &&
                param.initializer === undefined &&
                param.type === undefined
              ) {
                const bodyCallee = execBody.callee;
                const resolveArg = execBody.arguments[0];
                if (
                  bodyCallee.kind === "identifier" &&
                  bodyCallee.name === param.name &&
                  (resolveArg === undefined ||
                    (resolveArg.kind !== "spread" &&
                      isSimpleArrowResolveArg(resolveArg, param.name)))
                ) {
                  usesDirectAsync = true;
                  usesRegisterConstruct = true;
                  const ctor = temporary(value(newCallee), true);
                  const awaitedResult = uninitializedGeneralTemporary(node);
                  const fastStart = statements.length;
                  const valExpr =
                    resolveArg !== undefined
                      ? temporary(value(resolveArg), true)
                      : id("undefined", operand);
                  const primTest: Expression = scalarBinary(
                    "||",
                    scalarBinary(
                      "===",
                      {
                        ...at(node),
                        kind: "unary",
                        operator: "typeof",
                        operand: valExpr,
                      },
                      text("number", node),
                      node,
                    ),
                    scalarBinary(
                      "||",
                      scalarBinary("===", valExpr, id("undefined", node), node),
                      scalarBinary(
                        "||",
                        scalarBinary(
                          "===",
                          valExpr,
                          { ...at(node), kind: "null" },
                          node,
                        ),
                        scalarBinary(
                          "||",
                          scalarBinary(
                            "===",
                            {
                              ...at(node),
                              kind: "unary",
                              operator: "typeof",
                              operand: valExpr,
                            },
                            text("string", node),
                            node,
                          ),
                          scalarBinary(
                            "===",
                            {
                              ...at(node),
                              kind: "unary",
                              operator: "typeof",
                              operand: valExpr,
                            },
                            text("boolean", node),
                            node,
                          ),
                          node,
                        ),
                        node,
                      ),
                      node,
                    ),
                    node,
                  );
                  const primBody: BlockStatement = {
                    ...at(node),
                    kind: "block",
                    statements: [
                      {
                        ...at(node),
                        kind: "expression",
                        expression: {
                          ...at(node),
                          kind: "assignment",
                          target: awaitedResult,
                          value: valExpr,
                        },
                      },
                    ],
                  };
                  const objBody: BlockStatement = {
                    ...at(node),
                    kind: "block",
                    statements: [
                      {
                        ...at(node),
                        kind: "expression",
                        expression: {
                          ...at(node),
                          kind: "assignment",
                          target: awaitedResult,
                          value: runtimeCall(
                            "resolveDirectAsyncResult",
                            [
                              id("$errors", node),
                              member(id("$global"), "hooks", node),
                              valExpr,
                            ],
                            node,
                          ),
                        },
                      },
                    ],
                  };
                  statements.push({
                    ...at(node),
                    kind: "if",
                    test: primTest,
                    consequent: primBody,
                    alternate: objBody,
                  });
                  const tryBody: BlockStatement = {
                    ...at(node),
                    kind: "block",
                    statements: statements.splice(fastStart),
                  };
                  const errName = "$npe" + serial++;
                  const catchBody: BlockStatement = {
                    ...at(node),
                    kind: "block",
                    statements: [
                      {
                        ...at(node),
                        kind: "expression",
                        expression: {
                          ...at(node),
                          kind: "assignment",
                          target: awaitedResult,
                          value: runtimeCall(
                            "rejectDirectAsyncError",
                            [
                              id("$errors", node),
                              member(id("$global"), "hooks", node),
                              id(errName, node),
                            ],
                            node,
                          ),
                        },
                      },
                    ],
                  };
                  const fastBody: BlockStatement = {
                    ...at(node),
                    kind: "block",
                    statements: [
                      {
                        ...at(node),
                        kind: "try",
                        body: tryBody,
                        handler: {
                          ...at(node),
                          binding: {
                            ...at(node),
                            name: errName,
                            type: undefined,
                            initializer: undefined,
                          },
                          body: catchBody,
                        },
                        finalizer: undefined,
                      },
                    ],
                  };
                  const slowStart = statements.length;
                  const execVal = temporary(value(exec), true);
                  statements.push({
                    ...at(node),
                    kind: "expression",
                    expression: {
                      ...at(node),
                      kind: "assignment",
                      target: awaitedResult,
                      value: runtimeCall(
                        "constructRegisterObjectValue",
                        [
                          id("$errors", operand),
                          scalarNumber(1, operand),
                          ctor,
                          execVal,
                          id("undefined", operand),
                        ],
                        operand,
                      ),
                    },
                  });
                  const slowBody: BlockStatement = {
                    ...at(node),
                    kind: "block",
                    statements: statements.splice(slowStart),
                  };
                  statements.push({
                    ...at(node),
                    kind: "if",
                    test: runtimeCall(
                      "isCleanPromiseIntrinsic",
                      [id("$errors", operand), ctor, id("undefined", operand)],
                      operand,
                    ),
                    consequent: fastBody,
                    alternate: slowBody,
                  });
                  return awaitLoweredValue(awaitedResult, node);
                }
              }
            }
          }
          if (
            !compactResults &&
            operand.kind === "call" &&
            !operand.optional &&
            operand.arguments.length <= 2
          ) {
            const callCallee = operand.callee;
            if (callCallee.kind === "identifier") {
              const directCand = directAsyncByName.get(callCallee.name);
              const arg0Node = operand.arguments[0];
              const arg1Node = operand.arguments[1];
              if (
                directCand !== undefined &&
                (arg0Node === undefined || arg0Node.kind !== "spread") &&
                (arg1Node === undefined || arg1Node.kind !== "spread")
              ) {
                usesDirectAsync = true;
                const calleeVal = temporary(value(callCallee), true);
                const arg0Val =
                  arg0Node !== undefined
                    ? temporary(value(arg0Node), true)
                    : id("undefined", operand);
                const arg1Val =
                  arg1Node !== undefined
                    ? temporary(value(arg1Node), true)
                    : id("undefined", operand);
                const paramMap = new Map<string, Expression>();
                const p0 = directCand.parameters[0];
                const p1 = directCand.parameters[1];
                if (p0 !== undefined) paramMap.set(p0, arg0Val);
                if (p1 !== undefined) paramMap.set(p1, arg1Val);
                function lowerPureExpr(e: Expression): Expression {
                  switch (e.kind) {
                    case "number":
                    case "string":
                    case "boolean":
                    case "null":
                      return value(e);
                    case "identifier":
                      return paramMap.get(e.name) ?? id("undefined", e);
                    case "group":
                      return lowerPureExpr(e.expression);
                    case "unary": {
                      const opVal = temporary(lowerPureExpr(e.operand), true);
                      return unaryOperation(e.operator, opVal, e);
                    }
                    case "binary": {
                      const leftVal = temporary(lowerPureExpr(e.left), true);
                      const rightVal = temporary(lowerPureExpr(e.right), true);
                      return binaryOperation(e.operator, leftVal, rightVal, e);
                    }
                    default:
                      return id("undefined", e);
                  }
                }
                const awaitedResult = uninitializedGeneralTemporary(node);
                const fastStart = statements.length;
                const valExpr = temporary(lowerPureExpr(directCand.expr), true);
                const primTest: Expression = scalarBinary(
                  "||",
                  scalarBinary(
                    "===",
                    {
                      ...at(node),
                      kind: "unary",
                      operator: "typeof",
                      operand: valExpr,
                    },
                    text("number", node),
                    node,
                  ),
                  scalarBinary(
                    "||",
                    scalarBinary("===", valExpr, id("undefined", node), node),
                    scalarBinary(
                      "||",
                      scalarBinary(
                        "===",
                        valExpr,
                        { ...at(node), kind: "null" },
                        node,
                      ),
                      scalarBinary(
                        "||",
                        scalarBinary(
                          "===",
                          {
                            ...at(node),
                            kind: "unary",
                            operator: "typeof",
                            operand: valExpr,
                          },
                          text("string", node),
                          node,
                        ),
                        scalarBinary(
                          "===",
                          {
                            ...at(node),
                            kind: "unary",
                            operator: "typeof",
                            operand: valExpr,
                          },
                          text("boolean", node),
                          node,
                        ),
                        node,
                      ),
                      node,
                    ),
                    node,
                  ),
                  node,
                );
                const primBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "expression",
                      expression: {
                        ...at(node),
                        kind: "assignment",
                        target: awaitedResult,
                        value: valExpr,
                      },
                    },
                  ],
                };
                const objBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "expression",
                      expression: {
                        ...at(node),
                        kind: "assignment",
                        target: awaitedResult,
                        value: runtimeCall(
                          "resolveDirectAsyncResult",
                          [
                            id("$errors", node),
                            member(id("$global"), "hooks", node),
                            valExpr,
                          ],
                          node,
                        ),
                      },
                    },
                  ],
                };
                statements.push({
                  ...at(node),
                  kind: "if",
                  test: primTest,
                  consequent: primBody,
                  alternate: objBody,
                });
                const tryBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: statements.splice(fastStart),
                };
                const errName = "$dae" + serial++;
                const catchBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "expression",
                      expression: {
                        ...at(node),
                        kind: "assignment",
                        target: awaitedResult,
                        value: runtimeCall(
                          "rejectDirectAsyncError",
                          [
                            id("$errors", node),
                            member(id("$global"), "hooks", node),
                            id(errName, node),
                          ],
                          node,
                        ),
                      },
                    },
                  ],
                };
                const fastBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "try",
                      body: tryBody,
                      handler: {
                        ...at(node),
                        binding: {
                          ...at(node),
                          name: errName,
                          type: undefined,
                          initializer: undefined,
                        },
                        body: catchBody,
                      },
                      finalizer: undefined,
                    },
                  ],
                };
                const slowBody: BlockStatement = {
                  ...at(node),
                  kind: "block",
                  statements: [
                    {
                      ...at(node),
                      kind: "expression",
                      expression: {
                        ...at(node),
                        kind: "assignment",
                        target: awaitedResult,
                        value: runtimeCall(
                          "callRegisterObjectValue",
                          [
                            id("$errors", operand),
                            scalarNumber(operand.arguments.length, operand),
                            calleeVal,
                            id("undefined", operand),
                            arg0Val,
                            arg1Val,
                          ],
                          operand,
                        ),
                      },
                    },
                  ],
                };
                statements.push({
                  ...at(node),
                  kind: "if",
                  test: scalarBinary(
                    "&&",
                    scalarBinary(
                      "===",
                      calleeVal,
                      id(directCand.slotName, operand),
                      operand,
                    ),
                    runtimeCall(
                      "isCleanPromiseIntrinsic",
                      [
                        id("$errors", operand),
                        member(id("$errors"), "promiseConstructor", operand),
                        id("undefined", operand),
                      ],
                      operand,
                    ),
                    operand,
                  ),
                  consequent: fastBody,
                  alternate: slowBody,
                });
                return awaitLoweredValue(awaitedResult, node);
              }
            }
          }
        }
        const operand =
          node.expression === undefined
            ? id("undefined")
            : temporary(value(node.expression), true);
        if (node.kind === "await") return awaitLoweredValue(operand, node);
        let yielded =
          asyncGeneratorBody && !node.delegate
            ? awaitLoweredValue(operand, node)
            : operand;
        if (!node.delegate && yieldContract !== 0)
          yielded = temporary(
            checkedContract(yielded, yieldContract, node),
            true,
          );
        statements.push({
          ...at(node),
          kind: "expression",
          expression: {
            ...at(node),
            kind: "yield",
            expression: yielded,
            delegate: node.delegate,
          },
        });
        return temporary(id(input, node), true);
      }
      case "import-call": {
        const specifier = temporary(value(node.specifier), true);
        const options =
          node.options === undefined
            ? id("undefined", node)
            : temporary(value(node.options), true);
        usesImportCall = true;
        const arguments_: Expression[] = [
          specifier,
          options,
          member(id("$global"), "hooks", node),
          id("$errors"),
        ];
        const phase = node.phase;
        if (phase === "source") arguments_.push(text("source", node));
        else if (phase === "defer") arguments_.push(text("defer", node));
        return temporary(
          runtimeCall("evaluateImportCall", arguments_, node),
          true,
        );
      }
      case "import-meta": {
        if (entryKind !== "module") throw "IMPORT_META_GOAL_INVARIANT";
        usesImportMeta = true;
        return temporary(
          runtimeCall("getActiveImportMeta", [id("$errors")], node),
          true,
        );
      }
      default:
        return fail(
          node,
          "Script expression lowering is not implemented: " + node.kind,
        );
    }
  }
  function beginResources(
    children: readonly Statement[],
    span: Span,
  ): ScriptResourceScope | undefined {
    const resources = children.filter(
      (child) => child.kind === "variable" && child.disposal !== undefined,
    );
    if (resources.length === 0) return undefined;
    const asynchronous = resources.some(
      (child) => child.kind === "variable" && child.disposal === "async",
    );
    if (asynchronous && entryKind === "module" && functionDepth === 0)
      moduleSuspends = true;
    if (asynchronous && suspensionInput === undefined)
      fail(span, "async resource disposal requires a native continuation");
    usesDisposal = true;
    usesAsyncDisposal = usesAsyncDisposal || asynchronous;
    const outer = disposalScope,
      resource = temporary(runtimeCall("createLexicalDisposalStack", [], span));
    const failed = temporary(
        { ...at(span), kind: "boolean", value: false },
        false,
        true,
      ),
      thrown = temporary(id("undefined"), true, true);
    disposalScope = resource;
    return {
      outer,
      asynchronous,
      resource,
      failed,
      thrown,
      position: statements.length,
    };
  }
  function finishResources(
    context: ScriptResourceScope | undefined,
    span: Span,
  ): void {
    if (context === undefined) return;
    const body: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(context.position),
    };
    const caught = "$resourceError" + serial++;
    const failure = "$resourceFailure" + serial++;
    usesEngineAborts = true;
    const handler: CatchClause = {
      ...at(span),
      binding: {
        ...at(span),
        name: caught,
        type: undefined,
        initializer: undefined,
      },
      body: {
        ...at(span),
        kind: "block",
        statements: [
          // Engine aborts are not disposal errors; they propagate unwrapped.
          // A stack overflow becomes the RangeError being disposed.
          // Catch parameters are immutable on the managed surface.
          {
            ...at(span),
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...at(span),
                name: failure,
                type: named("unknown"),
                initializer: runtimeCall(
                  "rejectEngineAbort",
                  [id("$errors", span), id(caught, span)],
                  span,
                ),
              },
            ],
          },
          {
            ...at(span),
            kind: "expression",
            expression: {
              ...at(span),
              kind: "assignment",
              target: context.failed,
              value: { ...at(span), kind: "boolean", value: true },
            },
          },
          {
            ...at(span),
            kind: "expression",
            expression: {
              ...at(span),
              kind: "assignment",
              target: context.thrown,
              value: id(failure, span),
            },
          },
        ],
      },
    };
    const start = statements.length;
    const cleanup = runtimeCall(
      context.asynchronous
        ? "disposeAsyncLexicalResources"
        : "disposeLexicalResources",
      [
        context.resource,
        context.failed,
        context.thrown,
        id("$errors"),
        member(id("$global"), "hooks", span),
      ],
      span,
    );
    if (context.asynchronous) {
      const completion = temporary(cleanup);
      const branch = statements.length;
      awaitLoweredValue(member(completion, "value", span), span);
      const consequent: BlockStatement = {
        ...at(span),
        kind: "block",
        statements: statements.splice(branch),
      };
      statements.push({
        ...at(span),
        kind: "if",
        test: member(completion, "suspended", span),
        consequent,
        alternate: undefined,
      });
    } else expression(cleanup);
    const finalizer: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(start),
    };
    statements.push({ ...at(span), kind: "try", body, handler, finalizer });
    disposalScope = context.outer;
  }
  function ifBranchStatement(node: Statement): BlockStatement {
    return branchStatement(
      node.kind === "function" && !strict
        ? { ...at(node), kind: "block", statements: [node] }
        : node,
    );
  }
  function branchStatement(node: Statement): BlockStatement {
    const start = statements.length;
    statement(node);
    return { ...at(node), kind: "block", statements: statements.splice(start) };
  }
  function declaredFunction(
    declaration: Statement & { readonly kind: "function" },
  ): Expression {
    const body = declaration.body;
    if (body.kind !== "block")
      fail(body, "Script function body must be a block");
    return callable(declaration.parameters, body, false, declaration, {
      sourceStart: declaration.sourceStart,
      resultType: declaration.returnType,
      typeParameters: declaration.typeParameters,
      generator: declaration.generator,
      async: declaration.async,
      codeStrict: declaration.strict ?? strict,
      functionName: text(declaration.name, declaration),
      selfDeclarationName: declaration.name,
    });
  }
  function moduleDefaultFunction(
    declaration: ModuleDefaultFunction,
  ): Expression {
    const node = declaration.value;
    return callable(node.parameters, node.body, false, node, {
      generator: node.generator,
      resultType: node.returnType,
      typeParameters: node.typeParameters,
      async: node.async,
      codeStrict: node.strict ?? true,
      functionName: text(
        declaration.name === "*default*" ? "default" : declaration.name,
        node,
      ),
    });
  }
  /** Whether a statement list has LexicallyScopedDeclarations (let, const,
   * using, class or block-level function declarations). */
  function blockFunctionSlot(declaration: Span): number | undefined {
    const binding = blockFunctions.get(declaration);
    return binding === undefined || !frameLexicals.has(binding)
      ? undefined
      : binding;
  }
  function declaresLexically(children: readonly Statement[]): boolean {
    for (const child of children) {
      if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
      const declaration = statementFunctionDeclaration(child) ?? child;
      if (
        (declaration.kind === "class" &&
          frameLexicalBinding(declaration) === undefined) ||
        (declaration.kind === "function" &&
          blockFunctionSlot(declaration) === undefined)
      )
        return true;
      if (declaration.kind === "variable" && declaration.mode !== "var")
        for (const binding of declaration.declarations) {
          if (binding === undefined) throw "SCRIPT_DECLARATION_INVARIANT";
          for (const identifier of bindingIdentifiers(binding)) {
            if (identifier === undefined) throw "SCRIPT_BINDING_INVARIANT";
            if (frameLexicalBinding(identifier) === undefined) return true;
          }
        }
    }
    return false;
  }
  function lexicalBindings(
    children: readonly Statement[],
    record: Expression,
  ): void {
    const declarations = children.map(
      (child) => statementFunctionDeclaration(child) ?? child,
    );
    const functions = new Map<
      string,
      Statement & { readonly kind: "function" }
    >();
    for (const child of declarations) {
      if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
      if (child.kind === "function") functions.set(child.name, child);
    }
    const created = new Set<string>();
    // Instantiate all lexical names before executing any statement, retaining
    // TDZ even when a later declaration shadows an initialized outer binding.
    for (const child of declarations) {
      if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
      if (child.kind === "class" || child.kind === "function") {
        if (child.kind === "class" && frameLexicalBinding(child) !== undefined)
          continue;
        if (created.has(child.name)) continue;
        created.add(child.name);
        const fn = functions.get(child.name);
        if (fn !== undefined && blockFunctionSlot(fn) !== undefined) continue;
        expression(
          call(
            "createMutableBinding",
            [
              record,
              text(child.name, child),
              { ...at(child), kind: "boolean", value: false },
            ],
            child,
          ),
        );
        continue;
      }
      if (child.kind !== "variable" || child.mode === "var") continue;
      for (const binding of child.declarations) {
        if (binding === undefined) throw "SCRIPT_DECLARATION_INVARIANT";
        for (const declaration of bindingIdentifiers(binding)) {
          if (declaration === undefined) throw "SCRIPT_BINDING_INVARIANT";
          if (frameLexicalBinding(declaration) !== undefined) continue;
          expression(
            call(
              child.mode === "const"
                ? "createImmutableBinding"
                : "createMutableBinding",
              [
                record,
                text(declaration.name, declaration),
                {
                  ...at(declaration),
                  kind: "boolean",
                  value: child.mode === "const",
                },
              ],
              declaration,
            ),
          );
        }
      }
    }
    // Function objects capture the completed block environment. All names must
    // exist before any function is initialized, including later lexical bindings.
    for (const child of declarations) {
      if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
      if (child.kind === "function" && functions.get(child.name) === child) {
        const binding = blockFunctionSlot(child);
        const fn = declaredFunction(child);
        if (binding === undefined)
          expression(
            call(
              "initializeBinding",
              [record, text(child.name, child), fn],
              child,
            ),
          );
        else initializeKnownLexical(binding, fn, child);
      }
    }
  }
  function iterationContext(
    slots: readonly number[],
    span: Span,
  ):
    | {
        readonly record: Expression;
        readonly type: TypeNode;
        readonly bindings: readonly number[];
        readonly fields: readonly string[];
      }
    | undefined {
    const bindings: number[] = [],
      fields: string[] = [],
      values: Expression[] = [];
    for (const binding of slots) {
      if (binding === undefined) throw "SCRIPT_LOOP_BINDING_INVARIANT";
      if (!capturedBindings.has(binding) || !writtenSlots.has(binding))
        continue;
      const value = localSlots.get(binding);
      if (value === undefined) throw "SCRIPT_LOOP_BINDING_INVARIANT";
      fields.push("value" + bindings.length);
      bindings.push(binding);
      values.push(value);
    }
    if (bindings.length === 0) return undefined;
    const type: TypeNode = {
      ...at(span),
      kind: "object",
      properties: fields.map((name) => ({
        ...at(span),
        name,
        readonly: false,
        type: named("unknown"),
      })),
    };
    return {
      record: temporary(object(fields, values, span), false, true, type),
      type,
      bindings,
      fields,
    };
  }
  function loopTest(test: Expression): void {
    const tested = conditionValue(test, test);
    statements.push({
      ...at(test),
      kind: "if",
      test: {
        ...at(test),
        kind: "unary",
        operator: "!",
        operand: tested,
      },
      consequent: { ...at(test), kind: "break" },
      alternate: undefined,
    });
  }
  function patternDefault(
    incoming: Expression,
    initializer: Expression | undefined,
    name: Expression | undefined,
    span: Span,
  ): Expression {
    if (initializer === undefined) return incoming;
    const initialized = temporary(incoming, true, true);
    const consequent = branchValue(initialized, initializer, name);
    statements.push({
      ...at(span),
      kind: "if",
      test: {
        ...at(span),
        kind: "binary",
        operator: "===",
        left: initialized,
        right: id("undefined", span),
      },
      consequent,
      alternate: undefined,
    });
    return initialized;
  }
  function patternProperty(
    source: Expression,
    key: Expression,
    span: Span,
  ): Expression {
    return temporary(
      checkedRuntimeValue(
        "getObjectValueProperty",
        [source, key, member(id("$global"), "hooks", span), id("$errors")],
        span,
      ),
      true,
    );
  }
  function patternRest(
    source: Expression,
    excluded: readonly Expression[],
    span: Span,
  ): Expression {
    const rest = temporary(
      call(
        "createObject",
        [member(id("$errors"), "objectPrototype", span)],
        span,
      ),
    );
    expression(
      runtimeCall(
        "copyObjectProperties",
        [
          rest,
          source,
          { ...at(span), kind: "array", elements: excluded },
          member(id("$global"), "hooks", span),
          id("$errors"),
        ],
        span,
      ),
    );
    return rest;
  }
  function assignPattern(target: Expression, incoming: Expression): void {
    if (target.kind === "array") {
      const iterator = temporary(
        runtimeCall(
          "getScriptIterator",
          [incoming, id("$errors"), member(id("$global"), "hooks", target)],
          target,
        ),
      );
      const start = statements.length;
      for (const element of target.elements) {
        if (element === undefined) throw "SCRIPT_ARRAY_PATTERN_INVARIANT";
        if (element.kind === "elision") {
          expression(runtimeCall("skipScriptIterator", [iterator], element));
          continue;
        }
        const destination =
          element.kind === "spread"
            ? element.value
            : element.kind === "assignment"
              ? element.target
              : element;
        const reference =
          destination.kind === "object" || destination.kind === "array"
            ? undefined
            : captureAssignment(destination);
        let item: Expression;
        if (element.kind === "spread") {
          item = temporary(
            runtimeCall(
              "collectScriptIterator",
              [
                iterator,
                id("$errors"),
                member(id("$global"), "hooks", element),
              ],
              element,
            ),
          );
        } else {
          const step = temporary(
            runtimeCall("stepScriptIterator", [iterator], element),
          );
          item = member(step, "value", element);
        }
        const initialized = patternDefault(
          item,
          element.kind === "assignment" ? element.value : undefined,
          assignmentName(destination),
          element,
        );
        if (reference === undefined) assignPattern(destination, initialized);
        else writeAssignment(reference, initialized);
      }
      const body: BlockStatement = {
        ...at(target),
        kind: "block",
        statements: statements.splice(start),
      };
      statements.push(withIteratorCleanup(iterator, body, target));
      return;
    }

    if (target.kind !== "object") {
      writeAssignment(captureAssignment(target), incoming);
      return;
    }
    expression(
      runtimeCall("requireObjectCoercible", [incoming, id("$errors")], target),
    );
    const excluded: Expression[] = [];
    for (const property of target.properties) {
      if (property === undefined) throw "SCRIPT_ASSIGNMENT_PATTERN_INVARIANT";
      if (property.kind === "spread") {
        const reference = captureAssignment(property.value);
        writeAssignment(reference, patternRest(incoming, excluded, property));
        continue;
      }
      const key =
        property.keyExpression === undefined
          ? text(property.name, property)
          : temporary(
              checkedOperatorValue(
                "objectPropertyKey",
                [incoming, temporary(value(property.keyExpression), true)],
                property,
              ),
            );
      excluded.push(key);
      const element = property.value;
      const destination =
        element.kind === "assignment" ? element.target : element;
      const initializer =
        element.kind === "assignment" ? element.value : undefined;
      // Capture references before GetV; nested patterns begin after the read/default.
      const reference =
        destination.kind === "object" || destination.kind === "array"
          ? undefined
          : captureAssignment(destination);
      const item = patternProperty(incoming, key, property);
      const initialized = patternDefault(
        item,
        initializer,
        assignmentName(destination),
        element,
      );
      if (reference === undefined) assignPattern(destination, initialized);
      else writeAssignment(reference, initialized);
    }
  }
  function initializePattern(
    binding: VariableBinding,
    incoming: Expression,
    mode: "let" | "const" | "var",
    useDefault: boolean,
    capturedReference: AssignmentReference | undefined = undefined,
  ): void {
    if (binding.kind === "array-binding") {
      const initialized = patternDefault(
        incoming,
        useDefault ? binding.initializer : undefined,
        undefined,
        binding,
      );
      const iterator = temporary(
        runtimeCall(
          "getScriptIterator",
          [initialized, id("$errors"), member(id("$global"), "hooks", binding)],
          binding,
        ),
      );
      const start = statements.length;
      for (const element of binding.elements) {
        if (element === undefined) {
          expression(runtimeCall("skipScriptIterator", [iterator], binding));
        } else {
          const target = patternReference(element, mode);
          const step = temporary(
            runtimeCall("stepScriptIterator", [iterator], element),
          );
          initializePattern(
            element,
            member(step, "value", element),
            mode,
            true,
            target,
          );
        }
      }
      const rest = binding.rest;
      if (rest !== undefined) {
        const target = patternReference(rest, mode);
        const remaining = temporary(
          runtimeCall(
            "collectScriptIterator",
            [iterator, id("$errors"), member(id("$global"), "hooks", rest)],
            rest,
          ),
        );
        initializePattern(rest, remaining, mode, false, target);
      }
      const body: BlockStatement = {
        ...at(binding),
        kind: "block",
        statements: statements.splice(start),
      };
      statements.push(withIteratorCleanup(iterator, body, binding));
      return;
    }
    const target =
      binding.kind !== "object-binding" && mode === "var"
        ? (capturedReference ?? declareVariableTarget(binding.name, binding))
        : undefined;
    const initialized = patternDefault(
      incoming,
      useDefault ? binding.initializer : undefined,
      binding.kind === "object-binding"
        ? undefined
        : text(binding.name, binding),
      binding,
    );
    if (binding.kind !== "object-binding") {
      if (mode === "var") {
        if (target === undefined) throw "SCRIPT_PATTERN_REFERENCE_INVARIANT";
        writeAssignment(target, initialized);
      } else {
        const checked = bindingWriteValue(initialized, binding);
        if (!initializeLexicalSlot(checked, binding))
          expression(
            call(
              "initializeBinding",
              [lexical, text(binding.name, binding), checked],
              binding,
            ),
          );
      }
      return;
    }
    expression(
      runtimeCall(
        "requireObjectCoercible",
        [initialized, id("$errors")],
        binding,
      ),
    );
    const excluded: Expression[] = [];
    for (const property of binding.properties) {
      if (property === undefined) throw "SCRIPT_PATTERN_PROPERTY_INVARIANT";
      const key =
        property.keyExpression === undefined
          ? text(property.name, property)
          : temporary(
              checkedOperatorValue(
                "objectPropertyKey",
                [initialized, temporary(value(property.keyExpression), true)],
                property,
              ),
            );
      excluded.push(key);
      // Resolve simple var destinations before GetV or their default initializer.
      const target = patternReference(property.binding, mode);
      const item = patternProperty(initialized, key, property);
      initializePattern(property.binding, item, mode, true, target);
    }
    const restBinding = binding.rest;
    if (restBinding !== undefined) {
      const target = patternReference(restBinding, mode);
      const rest = patternRest(initialized, excluded, binding);
      initializePattern(restBinding, rest, mode, false, target);
    }
  }

  function patternReference(
    binding: VariableBinding,
    mode: "let" | "const" | "var",
  ): AssignmentReference | undefined {
    return mode === "var" &&
      binding.kind !== "object-binding" &&
      binding.kind !== "array-binding"
      ? declareVariableTarget(binding.name, binding)
      : undefined;
  }

  function awaitLoweredValue(operand: Expression, span: Span): Expression {
    const input = suspensionInput;
    if (input === undefined)
      return fail(span, "await requires a native continuation");
    const marker: Expression = asyncGeneratorBody
      ? { ...at(span), kind: "await", expression: operand }
      : { ...at(span), kind: "yield", expression: operand, delegate: false };
    statements.push({ ...at(span), kind: "expression", expression: marker });
    return temporary(id(input, span), true);
  }
  /** Each await still suspends independently. Reusing one continuation loop
   * keeps nested await expressions from expanding the generated syntax depth. */
  function awaitChain(
    operand: Expression,
    count: number,
    span: Span,
  ): Expression {
    const held = temporary(value(operand), true, true);
    const remaining = temporary(
      { ...at(span), kind: "number", value: count, raw: String(count) },
      false,
      true,
      named("number"),
    );
    const start = statements.length;
    const resumed = awaitLoweredValue(held, span);
    expression({
      ...at(span),
      kind: "assignment",
      target: held,
      value: resumed,
    });
    expression({
      ...at(span),
      kind: "assignment",
      target: remaining,
      value: {
        ...at(span),
        kind: "binary",
        operator: "-",
        left: remaining,
        right: { ...at(span), kind: "number", value: 1, raw: "1" },
      },
    });
    const body: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(start),
    };
    statements.push({
      ...at(span),
      kind: "while",
      test: {
        ...at(span),
        kind: "binary",
        operator: ">",
        left: remaining,
        right: { ...at(span), kind: "number", value: 0, raw: "0" },
      },
      body,
    });
    return held;
  }
  function asyncIteratorCloseBlock(
    iterator: Expression,
    span: Span,
  ): BlockStatement {
    const start = statements.length;
    const close = temporary(
      runtimeCall("beginScriptAsyncIteratorClose", [iterator], span),
    );
    const branch = statements.length;
    const result = awaitLoweredValue(member(close, "value", span), span);
    statements.push({
      ...at(span),
      kind: "expression",
      expression: runtimeCall(
        "finishScriptAsyncIteratorClose",
        [iterator, result],
        span,
      ),
    });
    const consequent: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: statements.splice(branch),
    };
    statements.push({
      ...at(span),
      kind: "if",
      test: member(close, "needed", span),
      consequent,
      alternate: undefined,
    });
    return { ...at(span), kind: "block", statements: statements.splice(start) };
  }
  function closeIteratorStatement(
    iterator: Expression,
    throwing: boolean,
    span: Span,
  ): Statement {
    return {
      ...at(span),
      kind: "expression",
      expression: runtimeCall(
        "closeScriptIterator",
        [iterator, { ...at(span), kind: "boolean", value: throwing }],
        span,
      ),
    };
  }
  function withIteratorCleanup(
    iterator: Expression,
    body: BlockStatement,
    span: Span,
    asynchronous: boolean = false,
  ): Statement {
    const caught = "$iteratorError" + serial++;
    let closeOnThrow: Statement = closeIteratorStatement(iterator, true, span);
    if (asynchronous) {
      const ignored: CatchClause = {
        ...at(span),
        binding: undefined,
        body: { ...at(span), kind: "block", statements: [] },
      };
      closeOnThrow = {
        ...at(span),
        kind: "try",
        body: asyncIteratorCloseBlock(iterator, span),
        handler: ignored,
        finalizer: undefined,
      };
    }
    const caughtBody: BlockStatement = {
      ...at(span),
      kind: "block",
      statements: [
        closeOnThrow,
        { ...at(span), kind: "throw", expression: id(caught, span) },
      ],
    };
    const handler: CatchClause = {
      ...at(span),
      binding: {
        ...at(span),
        name: caught,
        type: undefined,
        initializer: undefined,
      },
      body: caughtBody,
    };
    const finalizer: BlockStatement = asynchronous
      ? asyncIteratorCloseBlock(iterator, span)
      : {
          ...at(span),
          kind: "block",
          statements: [closeIteratorStatement(iterator, false, span)],
        };
    return {
      ...at(span),
      kind: "try",
      body,
      handler,
      finalizer,
    };
  }
  function labelled(node: Statement, names: readonly string[]): Statement {
    let result = node;
    for (let i = names.length - 1; i >= 0; i--) {
      const name = names[i];
      if (name === undefined) throw "SCRIPT_LABEL_INVARIANT";
      result = { ...at(node), kind: "label", name, body: result };
    }
    return result;
  }
  function statement(input: Statement, labels: readonly string[] = []): void {
    // Helper closures capture this node; keep its discriminated view immutable
    // so native checking can retain variant facts across helper calls.
    const node = input;
    if (entryKind === "module") {
      if (node.kind === "import" || node.kind === "export") return;
      if (node.kind === "export-default") {
        const value_ = node.value;
        if (node.declaration && value_.kind === "function-expression") return;
        const name =
          node.declaration && value_.kind === "class-expression"
            ? (value_.definition.name ?? "*default*")
            : "*default*";
        const initialized =
          node.declaration && value_.kind === "class-expression"
            ? classValue(
                value_.definition,
                text(value_.definition.name ?? "default", node),
              )
            : value(value_, text("default", node));
        expression(
          call(
            "initializeBinding",
            [lexical, text(name, node), initialized],
            node,
          ),
        );
        return;
      }
    }
    if (node.kind === "label") {
      const nested = labels.slice();
      nested.push(node.name);
      statement(node.body, nested);
      return;
    }
    if (
      labels.length !== 0 &&
      ![
        "for",
        "while",
        "do-while",
        "for-of",
        "for-in",
        "for-of-assignment",
        "for-in-assignment",
      ].includes(node.kind)
    ) {
      statements.push(labelled(branchStatement(node), labels));
      return;
    }
    if (node.kind === "with") {
      const outerScope = scope;
      const object = temporary(value(node.object), true);
      scope = temporary(
        runtimeCall(
          "createWithScope",
          [outerScope, object, id("$errors")],
          node,
        ),
        false,
        true,
      );
      resetCompletion(node);
      withDepth++;
      statement(node.body);
      withDepth--;
      scope = outerScope;
      return;
    }
    if (
      node.kind === "for-of" ||
      node.kind === "for-in" ||
      node.kind === "for-in-assignment" ||
      node.kind === "for-of-assignment"
    ) {
      const asynchronous = node.await ?? false;
      if (asynchronous && entryKind === "module" && functionDepth === 0)
        moduleSuspends = true;
      let binding: VariableBinding | undefined;
      if (node.kind === "for-in" || node.kind === "for-of") {
        binding = node.binding;
      }
      const outerScope = scope,
        outerLexical = lexical;
      let declaration: Statement | undefined;
      if (
        (node.kind === "for-in" || node.kind === "for-of") &&
        binding !== undefined
      )
        declaration = {
          ...at(binding),
          kind: "variable",
          mode: node.mode,
          disposal: node.disposal,
          declarations:
            binding.kind === "array-binding"
              ? bindingIdentifiers(binding)
              : [binding],
          exported: false,
        };
      function iterationLexical(declaration: Statement): number[] {
        const slots = reserveLexicalSlots([declaration]);
        if (declaresLexically([declaration])) {
          lexical = temporary(
            call("createDeclarativeEnvironment", [id("undefined")], node),
          );
          scope = temporary(
            call("createDeclarativeScope", [outerScope, lexical], node),
          );
          lexicalBindings([declaration], lexical);
        }
        return slots;
      }
      const tdzSlots =
        (node.kind === "for-in" || node.kind === "for-of") &&
        node.mode !== "var" &&
        declaration !== undefined
          ? iterationLexical(declaration)
          : [];
      // Annex B var initializers execute once, before evaluating the RHS,
      // including when enumeration produces no keys.
      if (
        node.kind === "for-in" &&
        node.mode === "var" &&
        binding?.initializer !== undefined &&
        declaration !== undefined
      )
        statement(declaration);
      const source = temporary(value(node.iterable), true);
      releaseLocalSlots(tdzSlots);
      scope = outerScope;
      lexical = outerLexical;
      let iterator: Expression;
      if (node.kind === "for-of" || node.kind === "for-of-assignment") {
        iterator = temporary(
          runtimeCall(
            asynchronous ? "getScriptAsyncIterator" : "getScriptIterator",
            [source, id("$errors"), member(id("$global"), "hooks", node)],
            node,
          ),
        );
      } else {
        const prepared = temporary(
          runtimeCall(
            "enumerateObjectValue",
            [source, member(id("$global"), "hooks", node), id("$errors")],
            node,
          ),
        );
        check(member(prepared, "error", node), node);
        iterator = temporary(member(prepared, "value", node));
      }
      resetCompletion(node);
      const start = statements.length;
      let key: Expression;
      let exhausted: Expression;
      if (node.kind === "for-of" || node.kind === "for-of-assignment") {
        const step = asynchronous
          ? temporary(
              runtimeCall(
                "finishScriptAsyncIteratorStep",
                [
                  iterator,
                  awaitLoweredValue(
                    runtimeCall("nextScriptAsyncIterator", [iterator], node),
                    node,
                  ),
                ],
                node,
              ),
            )
          : temporary(runtimeCall("stepScriptIterator", [iterator], node));
        key = member(step, "value", node);
        exhausted = member(step, "done", node);
      } else {
        key = temporary(call("nextEnumerableProperty", [iterator], node));
        exhausted = {
          ...at(node),
          kind: "binary",
          operator: "===",
          left: key,
          right: id("undefined"),
        };
      }
      statements.push({
        ...at(node),
        kind: "if",
        test: exhausted,
        consequent: { ...at(node), kind: "break" },
        alternate: undefined,
      });
      // Each iteration owns its resources. The enclosing iterator cleanup runs
      // after this scope unwinds, including on break and registration failure.
      const resources = beginResources(
        declaration === undefined ? [] : [declaration],
        node,
      );
      if (resources !== undefined) {
        key = temporary(
          runtimeCall(
            declaration?.kind === "variable" && declaration.disposal === "async"
              ? "registerAsyncLexicalDisposable"
              : "registerLexicalDisposable",
            [
              resources.resource,
              key,
              id("$errors"),
              member(id("$global"), "hooks", node),
            ],
            node,
          ),
          true,
        );
      }
      let iterationSlots: number[] = [];
      if (
        node.kind === "for-in-assignment" ||
        node.kind === "for-of-assignment"
      )
        assignPattern(node.target, key);
      else if (
        (node.kind === "for-in" || node.kind === "for-of") &&
        node.mode === "var" &&
        binding !== undefined
      )
        initializePattern(binding, key, "var", false);
      else if (
        (node.kind === "for-in" || node.kind === "for-of") &&
        binding !== undefined &&
        declaration !== undefined
      ) {
        iterationSlots = iterationLexical(declaration);
        initializePattern(binding, key, node.mode, false);
        for (const slot of iterationSlots) {
          if (slot === undefined) throw "SCRIPT_ITERATION_BINDING_INVARIANT";
          finalizeLexicalSlot(slot);
        }
      } else throw "SCRIPT_ITERATION_BINDING_INVARIANT";
      statement(node.body);
      finishResources(resources, node);
      releaseLocalSlots(iterationSlots);
      const body: BlockStatement = {
        ...at(node),
        kind: "block",
        statements: statements.splice(start),
      };
      const loop: Statement = {
        ...at(node),
        kind: "while",
        test: { ...at(node), kind: "boolean", value: true },
        body,
      };
      if (node.kind === "for-of" || node.kind === "for-of-assignment") {
        const loopBody: BlockStatement = {
          ...at(node),
          kind: "block",
          statements: [labelled(loop, labels)],
        };
        statements.push(
          withIteratorCleanup(iterator, loopBody, node, asynchronous),
        );
      } else statements.push(labelled(loop, labels));
      scope = outerScope;
      lexical = outerLexical;
      return;
    }
    if (node.kind === "class") {
      const record = lexical;
      const constructed = classValue(node.definition, text(node.name, node));
      if (!initializeLexicalSlot(constructed, node))
        expression(
          call(
            "initializeBinding",
            [record, text(node.name, node), constructed],
            node,
          ),
        );
      return;
    }
    if (
      node.kind === "for" ||
      node.kind === "while" ||
      node.kind === "do-while"
    ) {
      const outerScope = scope,
        outerLexical = lexical,
        outerLoopAssigned = enclosingLoopAssigned;
      enclosingLoopAssigned = collectLoopAssignedBindings(
        node,
        localBindingReferences,
        localBindingDeclarations,
      );
      const initializer = node.kind === "for" ? node.initializer : undefined;
      const iterationNames: string[] = [];
      const initializedSlots: number[] = [];
      let resources: ScriptResourceScope | undefined;
      if (initializer !== undefined) {
        if (initializer.kind === "variable" && initializer.mode !== "var") {
          const copy =
            initializer.mode === "let" &&
            copyLoopEnvironments.has(node.start) &&
            (initializer.disposal !== undefined ||
              initializer.declarations.some(
                (declaration) =>
                  declaration === undefined ||
                  declaration.kind === "object-binding" ||
                  declaration.kind === "array-binding" ||
                  declaration.type !== undefined ||
                  !localBindingDeclarations.has(declaration.start) ||
                  bindingContracts.has(declaration.start) ||
                  bindingRecordContracts.has(declaration.start),
              ));
          if (!copy)
            for (const binding of reserveLexicalSlots([initializer])) {
              if (binding === undefined) throw "SCRIPT_BINDING_INVARIANT";
              initializedSlots.push(binding);
            }
          if (declaresLexically([initializer])) {
            lexical = temporary(
              call("createDeclarativeEnvironment", [id("undefined")], node),
              false,
              true,
            );
            scope = temporary(
              call("createDeclarativeScope", [outerScope, lexical], node),
              false,
              true,
            );
            lexicalBindings([initializer], lexical);
          }
          if (copy) {
            for (const binding of initializer.declarations) {
              if (binding === undefined) throw "SCRIPT_BINDING_INVARIANT";
              for (const identifier of bindingIdentifiers(binding)) {
                if (identifier === undefined) throw "SCRIPT_BINDING_INVARIANT";
                iterationNames.push(identifier.name);
              }
            }
          }
        }
        resources = beginResources([initializer], node);
        statement(initializer);
        if (iterationNames.length === 0)
          localizeInitialized(initializer, initializedSlots);
      }
      // The initializer's cells remain distinct from the first body turn.
      // Each iteration captures its own fixed record, while the carried
      // pointer is updated before the increment, including after continue.
      const fixed = iterationContext(initializedSlots, node);
      resetCompletion(node);
      const specContext: NumericLoopSpecContext | undefined =
        node.kind === "for" &&
        !suppressingNumericLoopSpec &&
        !compactResults &&
        functionDepth > 0 &&
        tryDepth === 0 &&
        withDepth === 0 &&
        !functionHasDirectEval &&
        labels.length === 0 &&
        fixed === undefined &&
        iterationNames.length === 0 &&
        resources === undefined
          ? {
              freshName: (prefix) => prefix + serial++,
              resolveLocalSlot: (span, forWrite) => {
                const binding = localBindingReferences.get(span.start);
                if (binding === undefined || slotInitialization.has(binding))
                  return undefined;
                const boundEntry = boundBindings[binding];
                if (boundEntry === undefined) return undefined;
                if (
                  bindingContracts.has(boundEntry.node.start) ||
                  bindingRecordContracts.has(boundEntry.node.start)
                )
                  return undefined;
                const slot = localSlot(span, forWrite);
                if (slot === undefined) return undefined;
                return { binding, slot };
              },
              resolveVarDeclarationSlot: (span) => {
                const binding = variableDeclarationBindings.get(span.start);
                if (binding === undefined || slotInitialization.has(binding))
                  return undefined;
                const boundEntry = boundBindings[binding];
                if (boundEntry === undefined) return undefined;
                if (
                  bindingContracts.has(boundEntry.node.start) ||
                  bindingRecordContracts.has(boundEntry.node.start)
                )
                  return undefined;
                const slot = localSlots.get(binding);
                if (slot === undefined) return undefined;
                return { binding, slot };
              },
              resolveCapturedReadOnlyBinding: (span) =>
                capturedFunctionReadBindings.get(span.start),
              evaluateGeneralIdentifier: (identNode) =>
                temporary(value(identNode), true),
              viewObjectValueCall: (target, span) =>
                runtimeCall(
                  "viewObjectValue",
                  [target, member(id("$errors"), "objectPrototype", span)],
                  span,
                ),
              fastFloat64ViewCall: (target, span) => {
                usesIntrinsicCalls = true;
                return runtimeCall(
                  "scriptFastFloat64View",
                  [target, id("$errors")],
                  span,
                );
              },
              fastUint8ViewCall: (target, span) => {
                usesIntrinsicCalls = true;
                return runtimeCall(
                  "scriptFastUint8View",
                  [target, id("$errors")],
                  span,
                );
              },
              isLoopInitBinding: (binding) =>
                initializedSlots.includes(binding),
              readFloat64ElementCall: (array, index, span) =>
                runtimeCall("readFloat64Element", [array, index], span),
              writeFloat64ElementCall: (array, index, val, span) =>
                runtimeCall("writeFloat64Element", [array, index, val], span),
              addHelperFunction: (fn) => {
                specLoopHelpers.push(fn);
              },
              lowerGeneralLoopTail: (innerFor, outerUpdate) => {
                const prev = suppressingNumericLoopSpec;
                suppressingNumericLoopSpec = true;
                const tailStart = statements.length;
                statement({ ...innerFor, initializer: undefined });
                if (outerUpdate !== undefined) expression(value(outerUpdate));
                suppressingNumericLoopSpec = prev;
                return statements.splice(tailStart);
              },
              markElementAccess: () => {
                usesElementAccess = true;
              },
            }
          : undefined;
      const specialized =
        specContext !== undefined && node.kind === "for"
          ? (specializeNumericForLoop(node, specContext) ??
            specializeUint8ForLoop(node, specContext))
          : undefined;
      if (specialized !== undefined) {
        for (const stmt of specialized.statements) statements.push(stmt);
      }
      const prevSuppressGeneralBody = suppressingNumericLoopSpec;
      if (specialized !== undefined && specialized.nested)
        suppressingNumericLoopSpec = true;
      const generalLoopStart = statements.length;
      function hasContinueTargetingLoop(
        stmt: Statement,
        insideInnerLoop: boolean,
      ): boolean {
        switch (stmt.kind) {
          case "continue":
            return stmt.label === undefined
              ? !insideInnerLoop
              : labels.includes(stmt.label);
          case "block":
            for (const item of stmt.statements)
              if (
                item !== undefined &&
                hasContinueTargetingLoop(item, insideInnerLoop)
              )
                return true;
            return false;
          case "if":
            return (
              hasContinueTargetingLoop(stmt.consequent, insideInnerLoop) ||
              (stmt.alternate !== undefined &&
                hasContinueTargetingLoop(stmt.alternate, insideInnerLoop))
            );
          case "try":
            return (
              hasContinueTargetingLoop(stmt.body, insideInnerLoop) ||
              (stmt.handler !== undefined &&
                hasContinueTargetingLoop(stmt.handler.body, insideInnerLoop)) ||
              (stmt.finalizer !== undefined &&
                hasContinueTargetingLoop(stmt.finalizer, insideInnerLoop))
            );
          case "switch":
            for (const clause of stmt.clauses) {
              if (clause === undefined) continue;
              for (const item of clause.statements)
                if (
                  item !== undefined &&
                  hasContinueTargetingLoop(item, insideInnerLoop)
                )
                  return true;
            }
            return false;
          case "with":
          case "label":
            return hasContinueTargetingLoop(stmt.body, insideInnerLoop);
          case "for":
          case "while":
          case "do-while":
          case "for-of":
          case "for-in":
          case "for-of-assignment":
          case "for-in-assignment":
            return hasContinueTargetingLoop(stmt.body, true);
          case "expression":
          case "variable":
          case "empty":
          case "debugger":
          case "break":
          case "return":
          case "throw":
          case "function":
          case "class":
          case "interface":
          case "type-alias":
          case "namespace":
          case "import-equals":
          case "import":
          case "export":
          case "export-default":
            return false;
        }
        return true;
      }
      const directLoop =
        fixed === undefined &&
        iterationNames.length === 0 &&
        (node.kind === "while" ||
          (node.kind === "for" && !hasContinueTargetingLoop(node.body, false)));
      const outerLoopIntrinsics = loopIntrinsics;
      const outerLoopAgent = loopAgent;
      const outerLoopIntrinsicFields = loopIntrinsicFields;
      const outerLoopCollections = loopCollections;
      const outerLoopAtomicsViews = loopAtomicsViews;
      const outerLoopTypedArrayViews = loopTypedArrayViews;
      const outerLoopConstFixedCells = loopConstFixedCells;
      if (
        functionDepth > 0 &&
        withDepth === 0 &&
        !functionHasDirectEval &&
        !compactResults &&
        fixed === undefined &&
        iterationNames.length === 0
      ) {
        const neededIntrinsicFields = new Set<string>();
        const neededConstFixedCells = new Set<number>();
        let bailCollections = false;
        let hasLoopEffect = false;
        const writtenBindings = new Set<number>();
        const collectionUses = new Map<
          number,
          { needMap: boolean; needSet: boolean }
        >();
        const atomicsUses = new Set<number>();
        const indexedUses = new Set<number>();
        function scanExpr(expr: Expression | undefined): void {
          if (expr === undefined) return;
          switch (expr.kind) {
            case "function-expression":
            case "arrow":
            case "class-expression":
              return;
            case "identifier": {
              if (suspensionInput === undefined) {
                const fixedBinding = fixedCellReferences.get(expr.start);
                if (fixedBinding !== undefined) {
                  const binding = boundBindings[fixedBinding];
                  if (
                    binding !== undefined &&
                    binding.kind === "const" &&
                    !binding.mutable &&
                    fixedCellIndices.has(fixedBinding) &&
                    !loopConstFixedCells.has(fixedBinding)
                  )
                    neededConstFixedCells.add(fixedBinding);
                }
              }
              return;
            }
            case "call": {
              hasLoopEffect = true;
              const callee = expr.callee;
              if (callee.kind === "identifier" && callee.name === "Number") {
                neededIntrinsicFields.add("number");
              } else if (
                callee.kind === "member" &&
                !callee.private &&
                !callee.optional
              ) {
                const prop = callee.property;
                if (prop === "abs") neededIntrinsicFields.add("mathAbs");
                else if (prop === "ceil") neededIntrinsicFields.add("mathCeil");
                else if (prop === "floor")
                  neededIntrinsicFields.add("mathFloor");
                else if (prop === "trunc")
                  neededIntrinsicFields.add("mathTrunc");
                else if (prop === "round")
                  neededIntrinsicFields.add("mathRound");
                else if (prop === "sign") neededIntrinsicFields.add("mathSign");
                else if (prop === "sqrt") neededIntrinsicFields.add("mathSqrt");
                else if (prop === "clz32")
                  neededIntrinsicFields.add("mathClz32");
                else if (prop === "min") neededIntrinsicFields.add("mathMin");
                else if (prop === "max") neededIntrinsicFields.add("mathMax");
                else if (prop === "imul") neededIntrinsicFields.add("mathImul");
                else if (prop === "pow") neededIntrinsicFields.add("mathPow");
                else if (prop === "charCodeAt")
                  neededIntrinsicFields.add("stringCharCodeAt");
                else if (prop === "charAt")
                  neededIntrinsicFields.add("stringCharAt");
                else if (prop === "push")
                  neededIntrinsicFields.add("arrayPush");
                else if (prop === "pop") neededIntrinsicFields.add("arrayPop");
                else if (prop === "get") neededIntrinsicFields.add("mapGet");
                else if (prop === "set") neededIntrinsicFields.add("mapSet");
                else if (prop === "has") {
                  neededIntrinsicFields.add("mapHas");
                  neededIntrinsicFields.add("setHas");
                } else if (prop === "add") {
                  if (expr.arguments.length === 3) {
                    neededIntrinsicFields.add("atomicsAdd");
                    const firstArg = expr.arguments[0];
                    if (
                      firstArg !== undefined &&
                      firstArg.kind === "identifier"
                    ) {
                      const binding = localBindingReferences.get(
                        firstArg.start,
                      );
                      if (
                        binding !== undefined &&
                        !slotInitialization.has(binding)
                      )
                        atomicsUses.add(binding);
                    }
                  } else neededIntrinsicFields.add("setAdd");
                } else if (prop === "load" && expr.arguments.length === 2) {
                  neededIntrinsicFields.add("atomicsLoad");
                  const firstArg = expr.arguments[0];
                  if (
                    firstArg !== undefined &&
                    firstArg.kind === "identifier"
                  ) {
                    const binding = localBindingReferences.get(firstArg.start);
                    if (
                      binding !== undefined &&
                      !slotInitialization.has(binding)
                    )
                      atomicsUses.add(binding);
                  }
                } else if (prop === "store" && expr.arguments.length === 3) {
                  neededIntrinsicFields.add("atomicsStore");
                  const firstArg = expr.arguments[0];
                  if (
                    firstArg !== undefined &&
                    firstArg.kind === "identifier"
                  ) {
                    const binding = localBindingReferences.get(firstArg.start);
                    if (
                      binding !== undefined &&
                      !slotInitialization.has(binding)
                    )
                      atomicsUses.add(binding);
                  }
                } else if (
                  prop === "emit" &&
                  (expr.arguments.length === 2 || expr.arguments.length === 3)
                ) {
                  neededIntrinsicFields.add("eventEmitterEmit");
                }
                const calleeObject = callee.object;
                if (
                  (prop === "get" ||
                    prop === "set" ||
                    prop === "has" ||
                    prop === "add") &&
                  calleeObject.kind === "identifier"
                ) {
                  const binding = localBindingReferences.get(
                    calleeObject.start,
                  );
                  if (
                    binding !== undefined &&
                    !slotInitialization.has(binding)
                  ) {
                    const slot = localSlots.get(binding);
                    if (slot !== undefined && slot.kind === "identifier") {
                      let use = collectionUses.get(binding);
                      if (use === undefined) {
                        use = { needMap: false, needSet: false };
                        collectionUses.set(binding, use);
                      }
                      if (prop === "get" || prop === "set" || prop === "has")
                        use.needMap = true;
                      if (prop === "add" || prop === "has") use.needSet = true;
                    }
                  }
                }
              }
              scanExpr(callee);
              for (const arg of expr.arguments) scanExpr(arg);
              return;
            }
            case "assignment":
            case "compound": {
              let target = expr.target;
              while (target.kind === "group" || target.kind === "satisfies")
                target = target.expression;
              if (target.kind === "identifier") {
                const binding = localBindingReferences.get(target.start);
                if (binding !== undefined) writtenBindings.add(binding);
              } else if (target.kind !== "member" && target.kind !== "index") {
                bailCollections = true;
              } else {
                scanExpr(target);
              }
              scanExpr(expr.value);
              return;
            }
            case "update": {
              let target = expr.target;
              while (target.kind === "group" || target.kind === "satisfies")
                target = target.expression;
              if (target.kind === "identifier") {
                const binding = localBindingReferences.get(target.start);
                if (binding !== undefined) writtenBindings.add(binding);
              } else {
                scanExpr(target);
              }
              return;
            }
            case "group":
            case "satisfies":
            case "await":
            case "yield":
              hasLoopEffect = true;
              scanExpr(expr.expression);
              return;
            case "unary":
              scanExpr(expr.operand);
              return;
            case "spread":
              scanExpr(expr.value);
              return;
            case "binary":
              scanExpr(expr.left);
              scanExpr(expr.right);
              return;
            case "conditional":
              scanExpr(expr.test);
              scanExpr(expr.consequent);
              scanExpr(expr.alternate);
              return;
            case "member":
              hasLoopEffect = true;
              scanExpr(expr.object);
              return;
            case "index": {
              if (expr.object.kind === "identifier") {
                const binding = localBindingReferences.get(expr.object.start);
                if (binding !== undefined) indexedUses.add(binding);
              }
              scanExpr(expr.object);
              scanExpr(expr.index);
              return;
            }
            case "new": {
              hasLoopEffect = true;
              const callee = expr.callee;
              if (
                callee.kind === "identifier" &&
                callee.name === "Array" &&
                expr.arguments.length === 0
              )
                neededIntrinsicFields.add("array");
              scanExpr(expr.callee);
              for (const arg of expr.arguments) scanExpr(arg);
              return;
            }
            case "array":
              for (const item of expr.elements)
                if (item !== undefined) scanExpr(item);
              return;
            case "object":
              for (const prop of expr.properties) {
                if (prop === undefined) continue;
                if (prop.kind === "spread") scanExpr(prop.value);
                else {
                  if (prop.keyExpression !== undefined)
                    scanExpr(prop.keyExpression);
                  scanExpr(prop.value);
                }
              }
              return;
            case "template-expression":
              for (const item of expr.substitutions) scanExpr(item);
              return;
            case "tagged-template":
              hasLoopEffect = true;
              scanExpr(expr.tag);
              for (const item of expr.template.substitutions) scanExpr(item);
              return;
            case "private-in":
              scanExpr(expr.object);
              return;
            case "import-call":
              hasLoopEffect = true;
              scanExpr(expr.specifier);
              scanExpr(expr.options);
              return;
            default:
              return;
          }
        }
        function scanStmt(stmt: Statement | undefined): void {
          if (stmt === undefined) return;
          switch (stmt.kind) {
            case "function":
            case "class":
              return;
            case "block":
              for (const child of stmt.statements) scanStmt(child);
              return;
            case "expression":
              scanExpr(stmt.expression);
              return;
            case "variable":
              for (const decl of stmt.declarations) {
                if (decl === undefined) continue;
                const binding = variableDeclarationBindings.get(decl.start);
                if (binding !== undefined) writtenBindings.add(binding);
                if (decl.initializer !== undefined) scanExpr(decl.initializer);
              }
              return;
            case "if":
              scanExpr(stmt.test);
              scanStmt(stmt.consequent);
              scanStmt(stmt.alternate);
              return;
            case "for": {
              const init = stmt.initializer;
              if (init !== undefined) {
                if (init.kind === "variable") scanStmt(init);
                else if (init.kind === "expression") scanExpr(init.expression);
                else bailCollections = true;
              }
              scanExpr(stmt.test);
              scanExpr(stmt.update);
              scanStmt(stmt.body);
              return;
            }
            case "while":
            case "do-while":
              scanExpr(stmt.test);
              scanStmt(stmt.body);
              return;
            case "switch":
              scanExpr(stmt.expression);
              for (const clause of stmt.clauses) {
                if (clause === undefined) continue;
                scanExpr(clause.test);
                for (const child of clause.statements) scanStmt(child);
              }
              return;
            case "try": {
              scanStmt(stmt.body);
              const handler = stmt.handler;
              if (handler !== undefined) scanStmt(handler.body);
              scanStmt(stmt.finalizer);
              return;
            }
            case "with":
              bailCollections = true;
              return;
            case "label":
              scanStmt(stmt.body);
              return;
            case "return":
            case "throw":
              scanExpr(stmt.expression);
              return;
            case "for-of":
            case "for-in":
            case "for-of-assignment":
            case "for-in-assignment":
              bailCollections = true;
              scanStmt(stmt.body);
              return;
            default:
              return;
          }
        }
        if (node.kind === "for") {
          scanExpr(node.test);
          scanExpr(node.update);
        } else {
          scanExpr(node.test);
        }
        scanStmt(node.body);
        if (neededIntrinsicFields.size > 0) {
          let intrinsicsRef = loopIntrinsics;
          if (intrinsicsRef === undefined) {
            intrinsicsRef = temporary(
              member(id("$errors"), "intrinsicFunctions", node),
            );
            loopIntrinsics = intrinsicsRef;
          }
          let nextFields: Map<string, Expression> | undefined;
          let addedFields = 0;
          for (const fieldName of neededIntrinsicFields) {
            if (addedFields >= 6) break;
            if (loopIntrinsicFields.has(fieldName)) continue;
            const fieldTemp = temporary(
              member(copyIdentifier(intrinsicsRef, node), fieldName, node),
            );
            if (nextFields === undefined) {
              nextFields = new Map<string, Expression>();
              for (const [k, v] of loopIntrinsicFields) nextFields.set(k, v);
            }
            nextFields.set(fieldName, fieldTemp);
            addedFields++;
          }
          if (nextFields !== undefined) loopIntrinsicFields = nextFields;
          if (
            neededIntrinsicFields.has("eventEmitterEmit") &&
            loopAgent === undefined
          ) {
            loopAgent = temporary(member(id("$errors"), "agent", node));
          }
        }
        if (neededConstFixedCells.size > 0) {
          let nextCells:
            | Map<
                number,
                {
                  readonly initialized: Expression;
                  readonly value: Expression;
                }
              >
            | undefined;
          let addedCells = 0;
          for (const fixedBinding of neededConstFixedCells) {
            if (addedCells >= 4) break;
            if (loopConstFixedCells.has(fixedBinding)) continue;
            const cell = fixedCell(fixedBinding, node);
            const initialized = temporary(member(cell, "initialized", node));
            const value = temporary(member(cell, "value", node), true);
            if (nextCells === undefined) {
              nextCells = new Map<
                number,
                {
                  readonly initialized: Expression;
                  readonly value: Expression;
                }
              >();
              for (const [k, v] of loopConstFixedCells) nextCells.set(k, v);
            }
            nextCells.set(fixedBinding, { initialized, value });
            addedCells++;
          }
          if (nextCells !== undefined) loopConstFixedCells = nextCells;
        }
        if (!bailCollections && collectionUses.size > 0) {
          let nextCollections:
            | Map<
                string,
                {
                  readonly mapData: Expression | undefined;
                  readonly setData: Expression | undefined;
                }
              >
            | undefined;
          let addedCount = 0;
          for (const [binding, need] of collectionUses) {
            if (addedCount >= 4) break;
            if (writtenBindings.has(binding)) continue;
            const slot = localSlots.get(binding);
            if (slot === undefined || slot.kind !== "identifier") continue;
            const existing = loopCollections.get(slot.name);
            const existingMap =
              existing !== undefined ? existing.mapData : undefined;
            const existingSet =
              existing !== undefined ? existing.setData : undefined;
            const needMap = need.needMap && existingMap === undefined;
            const needSet = need.needSet && existingSet === undefined;
            if (!needMap && !needSet) continue;
            const slotsTemp = temporary(
              optionalMember(
                optionalMember(
                  runtimeCall(
                    "viewTypeofObject",
                    [copyIdentifier(slot, node)],
                    node,
                  ),
                  "internalRareSlots",
                  node,
                ),
                "internalExoticSlots",
                node,
              ),
            );
            const mapTemp = needMap
              ? temporary(
                  optionalMember(
                    copyIdentifier(slotsTemp, node),
                    "internalMapData",
                    node,
                  ),
                )
              : undefined;
            const setTemp = needSet
              ? temporary(
                  optionalMember(
                    copyIdentifier(slotsTemp, node),
                    "internalSetData",
                    node,
                  ),
                )
              : undefined;
            if (nextCollections === undefined) {
              nextCollections = new Map<
                string,
                {
                  readonly mapData: Expression | undefined;
                  readonly setData: Expression | undefined;
                }
              >();
              for (const [k, v] of loopCollections) nextCollections.set(k, v);
            }
            const mergedMap = mapTemp !== undefined ? mapTemp : existingMap;
            const mergedSet = setTemp !== undefined ? setTemp : existingSet;
            nextCollections.set(slot.name, {
              mapData: mergedMap,
              setData: mergedSet,
            });
            addedCount++;
          }
          if (nextCollections !== undefined) loopCollections = nextCollections;
        }
        if (!bailCollections && atomicsUses.size > 0) {
          let nextViews: Map<string, Expression> | undefined;
          let addedViews = 0;
          for (const binding of atomicsUses) {
            if (addedViews >= 4) break;
            if (writtenBindings.has(binding)) continue;
            const slot = localSlots.get(binding);
            if (slot === undefined || slot.kind !== "identifier") continue;
            if (loopAtomicsViews.has(slot.name)) continue;
            usesIntrinsicCalls = true;
            const viewTemp = temporary(
              runtimeCall(
                "scriptAtomicsInt32View",
                [copyIdentifier(slot, node), id("$errors")],
                node,
              ),
            );
            if (nextViews === undefined) {
              nextViews = new Map<string, Expression>();
              for (const [k, v] of loopAtomicsViews) nextViews.set(k, v);
            }
            nextViews.set(slot.name, viewTemp);
            addedViews++;
          }
          if (nextViews !== undefined) loopAtomicsViews = nextViews;
        }
        if (!bailCollections && !hasLoopEffect && indexedUses.size > 0) {
          let nextTypedViews:
            | Map<
                string,
                {
                  readonly f64: Expression;
                  readonly u8: Expression;
                  readonly i32: Expression;
                }
              >
            | undefined;
          let addedTyped = 0;
          for (const binding of indexedUses) {
            if (addedTyped >= 4) break;
            if (writtenBindings.has(binding)) continue;
            const slot = localSlots.get(binding);
            if (slot === undefined || slot.kind !== "identifier") continue;
            if (loopTypedArrayViews.has(slot.name)) continue;
            usesIntrinsicCalls = true;
            const f64Temp = temporary(
              runtimeCall(
                "scriptFastFloat64View",
                [copyIdentifier(slot, node), id("$errors")],
                node,
              ),
            );
            const u8Temp = temporary(
              runtimeCall(
                "scriptFastUint8View",
                [copyIdentifier(slot, node), id("$errors")],
                node,
              ),
            );
            const i32Temp = temporary(
              runtimeCall(
                "scriptFastInt32View",
                [copyIdentifier(slot, node), id("$errors")],
                node,
              ),
            );
            if (nextTypedViews === undefined) {
              nextTypedViews = new Map<
                string,
                {
                  readonly f64: Expression;
                  readonly u8: Expression;
                  readonly i32: Expression;
                }
              >();
              for (const [k, v] of loopTypedArrayViews)
                nextTypedViews.set(k, v);
            }
            nextTypedViews.set(slot.name, {
              f64: f64Temp,
              u8: u8Temp,
              i32: i32Temp,
            });
            addedTyped++;
          }
          if (nextTypedViews !== undefined)
            loopTypedArrayViews = nextTypedViews;
        }
      }
      const first = directLoop
        ? undefined
        : temporary({ ...at(node), kind: "boolean", value: true }, false, true);
      const start = statements.length;
      if (fixed !== undefined) {
        const record = fixed.record;
        const next = temporary(
          object(
            fixed.fields,
            fixed.fields.map((field) => member(record, field, node)),
            node,
          ),
          false,
          false,
          fixed.type,
        );
        storeSlot(record, next, node);
        for (let i = 0; i < fixed.bindings.length; i++) {
          const binding = fixed.bindings[i],
            field = fixed.fields[i];
          if (binding === undefined || field === undefined)
            throw "SCRIPT_LOOP_BINDING_INVARIANT";
          localSlots.set(binding, member(next, field, node));
        }
      }
      if (iterationNames.length !== 0) {
        const next = temporary(
          call("createDeclarativeEnvironment", [id("undefined")], node),
        );
        for (const name of iterationNames) {
          if (name === undefined) throw "SCRIPT_BINDING_INVARIANT";
          expression(
            call(
              "createMutableBinding",
              [
                next,
                text(name, node),
                { ...at(node), kind: "boolean", value: false },
              ],
              node,
            ),
          );
          const previous = temporary(
            call("getBindingValue", [lexical, text(name, node)], node),
          );
          check(member(previous, "error", node), node);
          expression(
            call(
              "initializeBinding",
              [next, text(name, node), member(previous, "value", node)],
              node,
            ),
          );
        }
        expression({
          ...at(node),
          kind: "assignment",
          target: lexical,
          value: next,
        });
        expression({
          ...at(node),
          kind: "assignment",
          target: scope,
          value: call("createDeclarativeScope", [outerScope, next], node),
        });
      }
      if (first !== undefined) {
        // Put the increment (and do-while test) at the next loop entry. Native
        // continue, including one unwinding finally, then reaches it naturally.
        const laterStart = statements.length;
        if (node.kind === "for") {
          const update = node.update;
          if (update !== undefined) expression(value(update));
        } else if (node.kind === "do-while") {
          loopTest(node.test);
        }
        const later: BlockStatement = {
          ...at(node),
          kind: "block",
          statements: statements.splice(laterStart),
        };
        statements.push({
          ...at(node),
          kind: "if",
          test: { ...at(node), kind: "unary", operator: "!", operand: first },
          consequent: later,
          alternate: undefined,
        });
        expression({
          ...at(node),
          kind: "assignment",
          target: first,
          value: { ...at(node), kind: "boolean", value: false },
        });
      }
      if (node.kind !== "do-while") {
        const test = node.test;
        if (test !== undefined) loopTest(test);
      }
      statement(node.body);
      if (first === undefined && node.kind === "for") {
        const update = node.update;
        if (update !== undefined) expression(value(update));
      }
      suppressingNumericLoopSpec = prevSuppressGeneralBody;
      loopIntrinsics = outerLoopIntrinsics;
      loopAgent = outerLoopAgent;
      loopIntrinsicFields = outerLoopIntrinsicFields;
      loopCollections = outerLoopCollections;
      loopAtomicsViews = outerLoopAtomicsViews;
      loopTypedArrayViews = outerLoopTypedArrayViews;
      loopConstFixedCells = outerLoopConstFixedCells;
      const body: BlockStatement = {
        ...at(node),
        kind: "block",
        statements: statements.splice(start),
      };
      statements.push(
        labelled(
          {
            ...at(node),
            kind: "while",
            test: { ...at(node), kind: "boolean", value: true },
            body,
          },
          labels,
        ),
      );
      if (specialized !== undefined) {
        const generalLoopStatements = statements.splice(generalLoopStart);
        statements.push({
          ...at(node),
          kind: "if",
          test: {
            ...at(node),
            kind: "unary",
            operator: "!",
            operand: specialized.doneFlag,
          },
          consequent: {
            ...at(node),
            kind: "block",
            statements: generalLoopStatements,
          },
          alternate: undefined,
        });
      }
      finishResources(resources, node);
      releaseLocalSlots(initializedSlots);
      scope = outerScope;
      lexical = outerLexical;
      enclosingLoopAssigned = outerLoopAssigned;
      return;
    }
    if (node.kind === "block") {
      const start = statements.length;
      const outerScope = scope,
        outerLexical = lexical;
      const blockSlots = reserveLexicalSlots(node.statements);
      // Without lexically scoped declarations, BlockDeclarationInstantiation
      // binds nothing, so the block environment is unobservable: resolution
      // and a direct eval's own environment chain past an empty one
      // identically. Skip it (2^21 empty blocks are ~1 KB of code each).
      const recordNeeded = declaresLexically(node.statements);
      if (recordNeeded) {
        const record = temporary(
          call("createDeclarativeEnvironment", [id("undefined")], node),
        );
        scope = temporary(
          call("createDeclarativeScope", [outerScope, record], node),
        );
        lexical = record;
      }
      if (recordNeeded || blockSlots.length !== 0)
        lexicalBindings(node.statements, lexical);
      const resources = beginResources(node.statements, node);
      for (const child of node.statements) {
        if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
        statement(child);
        localizeInitialized(child, blockSlots);
      }
      finishResources(resources, node);
      releaseLocalSlots(blockSlots);
      scope = outerScope;
      lexical = outerLexical;
      const body = statements.splice(start);
      // A block that lowers to nothing (no environment, no statements) leaves
      // no statement: its completion is empty, which never updates the
      // enclosing value, and labels or branches collect an empty body.
      if (body.length !== 0)
        statements.push({ ...at(node), kind: "block", statements: body });
      return;
    }
    if (node.kind === "switch") {
      // The discriminant is evaluated outside the shared CaseBlock environment.
      const discriminant = temporary(value(node.expression), true);
      const outerScope = scope,
        outerLexical = lexical;
      const children: Statement[] = [];
      for (const clause of node.clauses) {
        if (clause === undefined) throw "SCRIPT_CLAUSE_INVARIANT";
        for (const child of clause.statements) {
          if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
          children.push(child);
        }
      }
      for (const child of children) {
        if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
        if (child.kind === "variable" && child.disposal !== undefined)
          fail(child, "resource disposal in switch clauses is not implemented");
      }
      const slots = reserveLexicalSlots(children);
      if (declaresLexically(children)) {
        lexical = temporary(
          call("createDeclarativeEnvironment", [id("undefined")], node),
        );
        scope = temporary(
          call("createDeclarativeScope", [outerScope, lexical], node),
        );
      }
      lexicalBindings(children, lexical);
      resetCompletion(node);
      const noMatch: Expression = {
        ...at(node),
        kind: "number",
        value: -1,
        raw: "-1",
      };
      const selected = temporary(noMatch, false, true);
      let fallback = -1;
      for (let i = 0; i < node.clauses.length; i++) {
        const clause = node.clauses[i];
        if (clause === undefined) throw "SCRIPT_CLAUSE_INVARIANT";
        const test = clause.test;
        if (test === undefined) {
          fallback = i;
          continue;
        }
        const start = statements.length;
        const tested = temporary(value(test), true);
        const index: Expression = {
          ...at(clause),
          kind: "number",
          value: i,
          raw: "" + i,
        };
        const setSelected: Statement = {
          ...at(clause),
          kind: "expression",
          expression: {
            ...at(clause),
            kind: "assignment",
            target: selected,
            value: index,
          },
        };
        statements.push({
          ...at(clause),
          kind: "if",
          test: runtimeCall(
            "scriptStrictEqual",
            [discriminant, tested],
            clause,
          ),
          consequent: setSelected,
          alternate: undefined,
        });
        const testing: BlockStatement = {
          ...at(clause),
          kind: "block",
          statements: statements.splice(start),
        };
        statements.push({
          ...at(clause),
          kind: "if",
          test: {
            ...at(clause),
            kind: "binary",
            operator: "===",
            left: selected,
            right: noMatch,
          },
          consequent: testing,
          alternate: undefined,
        });
      }
      if (fallback !== -1) {
        const index: Expression = {
          ...at(node),
          kind: "number",
          value: fallback,
          raw: "" + fallback,
        };
        const assign: Expression = {
          ...at(node),
          kind: "assignment",
          target: selected,
          value: index,
        };
        statements.push({
          ...at(node),
          kind: "if",
          test: {
            ...at(node),
            kind: "binary",
            operator: "===",
            left: selected,
            right: noMatch,
          },
          consequent: { ...at(node), kind: "expression", expression: assign },
          alternate: undefined,
        });
      }
      const clauses: SwitchClause[] = [];
      for (let i = 0; i < node.clauses.length; i++) {
        const clause = node.clauses[i];
        if (clause === undefined) throw "SCRIPT_CLAUSE_INVARIANT";
        const start = statements.length;
        for (const child of clause.statements) {
          if (child === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
          statement(child);
        }
        const index: Expression = {
          ...at(clause),
          kind: "number",
          value: i,
          raw: "" + i,
        };
        clauses.push({
          ...at(clause),
          test: index,
          statements: statements.splice(start),
        });
      }
      statements.push({
        ...at(node),
        kind: "switch",
        expression: selected,
        clauses,
      });
      releaseLocalSlots(slots);
      scope = outerScope;
      lexical = outerLexical;
      return;
    }
    if (node.kind === "break" || node.kind === "continue") {
      statements.push({
        ...at(node),
        kind: node.kind,
        label: node.label,
      });
      return;
    }
    if (node.kind === "try") {
      resetCompletion(node);
      tryDepth++;
      const body = branchStatement(node.body);
      tryDepth--;
      let handler: CatchClause | undefined;
      if (node.handler !== undefined) {
        const clause = node.handler;
        const caught = "$caught" + serial++;
        const start = statements.length;
        const outerScope = scope;
        const outerLexical = lexical;
        const outerCatchRecords = catchRecords;
        catchRecords = catchRecords.slice();
        // Engine aborts (heap exhaustion) propagate without running the
        // handler; a stack overflow is caught as a RangeError.
        // Catch parameters are immutable on the managed surface, so the
        // converted value gets its own binding.
        usesEngineAborts = true;
        const converted = temporary(
          runtimeCall(
            "rejectEngineAbort",
            [id("$errors", clause), id(caught, clause)],
            clause,
          ),
          true,
        );
        resetCompletion(clause);
        const catchSlots: number[] = [];
        if (clause.binding !== undefined) {
          const binding = clause.binding;
          reservePatternSlots(binding, catchSlots);
          const names = bindingIdentifiers(binding).filter(
            (identifier) =>
              identifier !== undefined &&
              frameLexicalBinding(identifier) === undefined,
          );
          if (names.length !== 0) {
            const record = temporary(
              call("createDeclarativeEnvironment", [id("undefined")], clause),
            );
            scope = temporary(
              call("createDeclarativeScope", [outerScope, record], clause),
            );
            lexical = record;
            catchRecords.push(record);
            for (const identifier of names) {
              if (identifier === undefined)
                throw "SCRIPT_CATCH_BINDING_INVARIANT";
              expression(
                call(
                  "createMutableBinding",
                  [
                    record,
                    text(identifier.name, identifier),
                    { ...at(identifier), kind: "boolean", value: false },
                  ],
                  identifier,
                ),
              );
            }
          }
          initializePattern(binding, converted, "let", false);
          for (const slot of catchSlots) {
            if (slot === undefined) throw "SCRIPT_CATCH_BINDING_INVARIANT";
            finalizeLexicalSlot(slot);
          }
        }
        statement(clause.body);
        releaseLocalSlots(catchSlots);
        scope = outerScope;
        lexical = outerLexical;
        catchRecords = outerCatchRecords;
        const caughtBody: BlockStatement = {
          ...at(clause),
          kind: "block",
          statements: statements.splice(start),
        };
        handler = {
          ...at(clause),
          binding: {
            ...at(clause),
            name: caught,
            type: undefined,
            initializer: undefined,
          },
          body: caughtBody,
        };
      }
      let finalizer: BlockStatement | undefined;
      const sourceFinalizer = node.finalizer;
      if (sourceFinalizer !== undefined) {
        const start = statements.length;
        // The Finally completion F starts empty: an abrupt F carries only its
        // own statement-list value (UpdateEmpty(F, undefined)), while a
        // normal F restores the Block/Catch completion C below.
        const saved = temporary(id("$completion", node), true);
        resetCompletion(sourceFinalizer);
        statement(sourceFinalizer);
        resetCompletion(node, saved);
        finalizer = {
          ...at(sourceFinalizer),
          kind: "block",
          statements: statements.splice(start),
        };
      }
      statements.push({ ...at(node), kind: "try", body, handler, finalizer });
      return;
    }
    if (node.kind === "if") {
      const test = conditionValue(node.test, node);
      // IfStatement applies UpdateEmpty(undefined), so an empty selected arm
      // must not retain a preceding statement-list completion value.
      expression({
        ...at(node),
        kind: "assignment",
        target: id("$completion"),
        value: id("undefined"),
      });
      const consequent = ifBranchStatement(node.consequent);
      const alternative = node.alternate;
      const alternate =
        alternative === undefined ? undefined : ifBranchStatement(alternative);
      statements.push({ ...at(node), kind: "if", test, consequent, alternate });
      return;
    }
    if (node.kind === "function") {
      const annexCopy = annexCopies.find(
        (copy) => copy !== undefined && copy.node === node,
      );
      if (annexCopy !== undefined) {
        const start = statements.length;
        const blockBinding = blockFunctionSlot(node);
        let initialized =
          blockBinding === undefined ? undefined : localSlots.get(blockBinding);
        if (initialized === undefined) {
          const result = temporary(
            call("getBindingValue", [lexical, text(node.name, node)], node),
          );
          check(member(result, "error", node), node);
          initialized = member(result, "value", node);
        }
        const functionValue = initialized;
        const owner = annexCopy.owner;
        if (owner !== undefined)
          for (const binding of functionVariables.get(owner.end) ?? []) {
            if (binding === undefined) throw "SCRIPT_VARIABLE_SLOT_INVARIANT";
            const slot = localSlots.get(binding);
            if (
              boundBindings[binding]?.name !== node.name ||
              slot === undefined
            )
              continue;
            storeSlot(slot, functionValue, node);
            return;
          }
        const record = annexVariableRecord;
        const copy = (target: Expression | undefined): Expression =>
          target === undefined
            ? call(
                "setGlobalBinding",
                [
                  id("$global"),
                  text(node.name, node),
                  functionValue,
                  { ...at(node), kind: "boolean", value: false },
                ],
                node,
              )
            : call(
                "setMutableBinding",
                [
                  target,
                  text(node.name, node),
                  functionValue,
                  { ...at(node), kind: "boolean", value: false },
                ],
                node,
              );
        if (record === undefined && entryKind === "direct-eval") {
          // B.3.2.3 copies into the eval caller's VariableEnvironment: the
          // enclosing function's record, or the global object at top level.
          const variables = temporary(
            member(member(id("$site"), "variables", node), "declarative", node),
          );
          const local = statements.length;
          check(temporary(copy(variables)), node);
          const declarative: BlockStatement = {
            ...at(node),
            kind: "block",
            statements: statements.splice(local),
          };
          check(temporary(copy(undefined)), node);
          const global: BlockStatement = {
            ...at(node),
            kind: "block",
            statements: statements.splice(local),
          };
          statements.push({
            ...at(node),
            kind: "if",
            test: {
              ...at(node),
              kind: "binary",
              operator: "!==",
              left: variables,
              right: id("undefined", node),
            },
            consequent: declarative,
            alternate: global,
          });
        } else check(temporary(copy(record)), node);
        if (record === undefined) {
          const admission = annexAdmissions.get(node.name);
          if (admission === undefined) throw "SCRIPT_ANNEX_ADMISSION_INVARIANT";
          const consequent: BlockStatement = {
            ...at(node),
            kind: "block",
            statements: statements.splice(start),
          };
          statements.push({
            ...at(node),
            kind: "if",
            test: member(admission, "admitted", node),
            consequent,
            alternate: undefined,
          });
        }
      }
      return;
    }
    if (node.kind === "return") {
      if (functionDepth === 0) fail(node, "return outside function");
      const operand = node.expression;
      const rawReturned =
        operand === undefined
          ? id("undefined", node)
          : asyncGeneratorBody
            ? value({ ...at(node), kind: "await", expression: operand })
            : value(operand);
      const returned =
        activeResultCheck !== undefined
          ? activeResultCheck(rawReturned, node)
          : rawReturned;
      statements.push({ ...at(node), kind: "return", expression: returned });
      return;
    }
    if (node.kind === "throw") {
      const thrown = value(node.expression);
      statements.push({ ...at(node), kind: "throw", expression: thrown });
      return;
    }
    // No source-level debugging facility is enabled in this execution profile.
    if (node.kind === "empty" || node.kind === "debugger") return;
    if (node.kind === "expression") {
      if (
        functionDepth > 0 &&
        withDepth === 0 &&
        !functionHasDirectEval &&
        inlineCandidatePlan !== undefined &&
        nativeScriptCalls &&
        !compactResults
      ) {
        const rawStmtExpr = unwrapObjGroupExpr(node.expression);
        if (
          rawStmtExpr.kind === "assignment" &&
          rawStmtExpr.target.kind === "identifier"
        ) {
          const assignBinding = localBindingReferences.get(
            rawStmtExpr.target.start,
          );
          const so =
            assignBinding !== undefined
              ? scalarObjectSlots.get(assignBinding)
              : undefined;
          if (
            assignBinding !== undefined &&
            so !== undefined &&
            so.constructSite !== undefined &&
            so.ctorSlotIndex >= 0 &&
            boundBindings[assignBinding]?.kind !== "const" &&
            !slotInitialization.has(assignBinding)
          ) {
            const rawRhs = unwrapObjGroupExpr(rawStmtExpr.value);
            const rhsCtor = resolveScalarExprCtor(rawRhs);
            if (
              rhsCtor !== undefined &&
              rhsCtor.ctor.slotIndex === so.ctorSlotIndex &&
              scalarKeysMatch(rhsCtor.keys, so.keys)
            ) {
              if (rawRhs.kind === "new") {
                if (emitScalarNewIntoSlot(rawRhs, so, true)) return;
              } else if (
                rawRhs.kind === "call" &&
                !rawRhs.optional &&
                !rawRhs.arguments.some(
                  (a) => a === undefined || a.kind === "spread",
                )
              ) {
                let cTarget: Expression = rawRhs.callee;
                while (cTarget.kind === "group") cTarget = cTarget.expression;
                const cList =
                  cTarget.kind === "member" &&
                  !cTarget.optional &&
                  !cTarget.private
                    ? selectMethodCandidates(
                        inlineCandidatePlan,
                        cTarget,
                        currentFunctionStart,
                        rawRhs.arguments.length,
                      )
                    : undefined;
                if (
                  cList !== undefined &&
                  cList.length === 1 &&
                  emitScalarInlineCall(rawRhs, cTarget, cList, so, true) !==
                    undefined
                ) {
                  return;
                }
              }
            }
          }
        }
      }
      expression({
        ...at(node),
        kind: "assignment",
        target: id("$completion"),
        value: value(node.expression),
      });
    } else if (node.kind === "variable") {
      if (node.disposal !== undefined && disposalScope === undefined)
        fail(node, "resource declaration has no supported disposal scope");
      for (const declaration of node.declarations) {
        if (declaration === undefined) throw "SCRIPT_DECLARATION_INVARIANT";
        const initializer = declaration.initializer;
        if (
          declaration.kind === "object-binding" ||
          declaration.kind === "array-binding"
        ) {
          if (initializer === undefined)
            throw "SCRIPT_PATTERN_INITIALIZER_INVARIANT";
          initializePattern(
            declaration,
            temporary(value(initializer), true),
            node.mode,
            false,
          );
          continue;
        }
        if (node.mode === "var") {
          if (initializer !== undefined) {
            if (
              withDepth === 0 &&
              !functionHasDirectEval &&
              deadScalarCopyDecls.has(declaration.start)
            ) {
              const rawInit = unwrapObjGroupExpr(initializer);
              const srcBinding =
                rawInit.kind === "identifier"
                  ? localBindingReferences.get(rawInit.start)
                  : undefined;
              if (
                srcBinding !== undefined &&
                scalarObjectSlots.has(srcBinding)
              ) {
                if (slotInitialization.has(srcBinding))
                  checkSlotInitialized(rawInit);
                continue;
              }
            }
            const varBinding = localBindingDeclarations.get(declaration.start);
            const so =
              varBinding !== undefined &&
              withDepth === 0 &&
              !functionHasDirectEval
                ? scalarObjectSlots.get(varBinding)
                : undefined;
            if (so !== undefined) {
              let rawInit: Expression = initializer;
              while (rawInit.kind === "group") rawInit = rawInit.expression;
              let initializedScalar = false;
              if (rawInit.kind === "object" && so.literalSite !== undefined) {
                const evalVals: Expression[] = [];
                for (const prop of rawInit.properties) {
                  if (prop === undefined || prop.kind === "spread")
                    throw "SCALAR_OBJECT_LITERAL_INVARIANT";
                  evalVals.push(
                    temporary(value(prop.value, text(prop.name, prop)), true),
                  );
                }
                for (let k = 0; k < evalVals.length; k++) {
                  const fv = so.fieldVars[k];
                  const ev = evalVals[k];
                  if (fv !== undefined && ev !== undefined)
                    statements.push(assignTo(fv, ev, declaration));
                }
                statements.push(
                  assignTo(
                    so.liveVar,
                    { ...at(declaration), kind: "boolean", value: true },
                    declaration,
                  ),
                );
                initializedScalar = true;
              } else if (
                rawInit.kind === "new" &&
                so.constructSite !== undefined
              ) {
                initializedScalar = emitScalarNewIntoSlot(rawInit, so);
              } else if (
                rawInit.kind === "call" &&
                !rawInit.optional &&
                so.constructSite !== undefined &&
                inlineCandidatePlan !== undefined &&
                !rawInit.arguments.some(
                  (a) => a === undefined || a.kind === "spread",
                )
              ) {
                let cTarget: Expression = rawInit.callee;
                while (cTarget.kind === "group") cTarget = cTarget.expression;
                const cList =
                  cTarget.kind === "member" &&
                  !cTarget.optional &&
                  !cTarget.private
                    ? selectMethodCandidates(
                        inlineCandidatePlan,
                        cTarget,
                        currentFunctionStart,
                        rawInit.arguments.length,
                      )
                    : undefined;
                if (cList !== undefined && cList.length === 1) {
                  initializedScalar =
                    emitScalarInlineCall(rawInit, cTarget, cList, so) !==
                    undefined;
                }
              }
              if (initializedScalar) continue;
              const fallbackVal = value(
                initializer,
                text(declaration.name, declaration),
              );
              statements.push(
                assignTo(so.materializedVar, fallbackVal, declaration),
              );
              statements.push(
                assignTo(
                  so.liveVar,
                  { ...at(declaration), kind: "boolean", value: false },
                  declaration,
                ),
              );
              continue;
            }
            const target = declareVariableTarget(declaration.name, declaration);
            writeAssignment(
              target,
              value(initializer, text(declaration.name, declaration)),
            );
          }
        } else {
          if (
            node.disposal === undefined &&
            withDepth === 0 &&
            !functionHasDirectEval &&
            initializer !== undefined &&
            deadScalarCopyDecls.has(declaration.start)
          ) {
            const rawInit = unwrapObjGroupExpr(initializer);
            const srcBinding =
              rawInit.kind === "identifier"
                ? localBindingReferences.get(rawInit.start)
                : undefined;
            const deadBinding = localBindingDeclarations.get(declaration.start);
            if (
              srcBinding !== undefined &&
              scalarObjectSlots.has(srcBinding) &&
              deadBinding !== undefined &&
              frameLexicals.has(deadBinding)
            ) {
              if (slotInitialization.has(srcBinding))
                checkSlotInitialized(rawInit);
              const initFlag = slotInitialization.get(deadBinding);
              if (initFlag !== undefined)
                expression({
                  ...at(declaration),
                  kind: "assignment",
                  target: initFlag,
                  value: { ...at(declaration), kind: "boolean", value: true },
                });
              continue;
            }
          }
          if (
            node.disposal === undefined &&
            withDepth === 0 &&
            !functionHasDirectEval &&
            initializer !== undefined
          ) {
            const objBinding = localBindingDeclarations.get(declaration.start);
            const objCand =
              objBinding !== undefined && frameLexicals.has(objBinding)
                ? scalarObjectCandidates.get(objBinding)
                : undefined;
            const matExpr =
              objBinding !== undefined ? localSlots.get(objBinding) : undefined;
            if (
              objBinding !== undefined &&
              objCand !== undefined &&
              !objCand.isVar &&
              matExpr !== undefined &&
              matExpr.kind === "identifier"
            ) {
              const so = allocateScalarObjectSlot(
                objCand,
                matExpr.name,
                declaration,
              );
              let rawInit: Expression = initializer;
              while (rawInit.kind === "group") rawInit = rawInit.expression;
              let initializedScalar = false;
              if (rawInit.kind === "object" && so.literalSite !== undefined) {
                const evalVals: Expression[] = [];
                for (const prop of rawInit.properties) {
                  if (prop === undefined || prop.kind === "spread")
                    throw "SCALAR_OBJECT_LITERAL_INVARIANT";
                  evalVals.push(
                    temporary(value(prop.value, text(prop.name, prop)), true),
                  );
                }
                for (let k = 0; k < evalVals.length; k++) {
                  const fv = so.fieldVars[k];
                  const ev = evalVals[k];
                  if (fv !== undefined && ev !== undefined)
                    statements.push(assignTo(fv, ev, declaration));
                }
                statements.push(
                  assignTo(
                    so.liveVar,
                    { ...at(declaration), kind: "boolean", value: true },
                    declaration,
                  ),
                );
                initializedScalar = true;
              } else if (
                rawInit.kind === "new" &&
                so.constructSite !== undefined
              ) {
                initializedScalar = emitScalarNewIntoSlot(rawInit, so);
              } else if (
                rawInit.kind === "call" &&
                !rawInit.optional &&
                so.constructSite !== undefined &&
                inlineCandidatePlan !== undefined &&
                !rawInit.arguments.some(
                  (a) => a === undefined || a.kind === "spread",
                )
              ) {
                let cTarget: Expression = rawInit.callee;
                while (cTarget.kind === "group") cTarget = cTarget.expression;
                const cList =
                  cTarget.kind === "member" &&
                  !cTarget.optional &&
                  !cTarget.private
                    ? selectMethodCandidates(
                        inlineCandidatePlan,
                        cTarget,
                        currentFunctionStart,
                        rawInit.arguments.length,
                      )
                    : undefined;
                if (cList !== undefined && cList.length === 1) {
                  initializedScalar =
                    emitScalarInlineCall(rawInit, cTarget, cList, so) !==
                    undefined;
                }
              }
              if (initializedScalar) {
                scalarObjectSlots.set(objBinding, so);
                const initFlag = slotInitialization.get(objBinding);
                if (initFlag !== undefined)
                  expression({
                    ...at(declaration),
                    kind: "assignment",
                    target: initFlag,
                    value: { ...at(declaration), kind: "boolean", value: true },
                  });
                continue;
              }
            }
          }
          if (
            node.mode === "const" &&
            node.disposal === undefined &&
            withDepth === 0 &&
            !functionHasDirectEval &&
            initializer !== undefined &&
            initializer.kind === "array"
          ) {
            const arrBinding = localBindingDeclarations.get(declaration.start);
            if (
              arrBinding !== undefined &&
              scalarArrayCandidates.has(arrBinding) &&
              frameLexicals.has(arrBinding)
            ) {
              const elemTemps: Expression[] = [];
              for (const el of initializer.elements) {
                if (
                  el === undefined ||
                  el.kind === "spread" ||
                  el.kind === "elision"
                )
                  throw "SCALAR_ARRAY_ELEMENT_INVARIANT";
                elemTemps.push(temporary(value(el), true));
              }
              scalarArraySlots.set(arrBinding, elemTemps);
              initializeKnownLexical(arrBinding, id("undefined"), declaration);
              continue;
            }
          }
          let initialized =
            initializer === undefined
              ? id("undefined")
              : value(initializer, text(declaration.name, declaration));
          if (initializer !== undefined) {
            initialized = bindingWriteValue(
              initialized,
              declaration,
              isFreshBindingAllocation(initializer),
            );
          }
          if (node.disposal !== undefined) {
            const resource = disposalScope;
            if (resource === undefined) throw "SCRIPT_RESOURCE_SCOPE_INVARIANT";
            initialized = runtimeCall(
              node.disposal === "async"
                ? "registerAsyncLexicalDisposable"
                : "registerLexicalDisposable",
              [
                resource,
                initialized,
                id("$errors"),
                member(id("$global"), "hooks", declaration),
              ],
              declaration,
            );
          }
          if (!initializeLexicalSlot(initialized, declaration)) {
            expression(
              call(
                "initializeBinding",
                [lexical, text(declaration.name, declaration), initialized],
                declaration,
              ),
            );
            if (node.mode === "let")
              attachBindingContract(
                lexical,
                declaration.name,
                declaration.start,
                declaration,
              );
          }
        }
      }
    } else
      fail(node, "Script statement lowering is not implemented: " + node.kind);
  }
  try {
    if (entryKind === "indirect-eval" || entryKind === "direct-eval")
      statements.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: "$evalLexical",
            type: undefined,
            initializer: call(
              "createDeclarativeEnvironment",
              [id("undefined")],
              generated,
            ),
          },
        ],
      });
    if (entryKind !== "module") {
      // A constant: closures may capture it without a per-function copy.
      immutableTemporaries.add("$scope");
      statements.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: "$scope",
            type: undefined,
            initializer:
              entryKind !== "indirect-eval" && entryKind !== "direct-eval"
                ? call("createGlobalScope", [id("$global")], generated)
                : call(
                    "createDeclarativeScope",
                    [
                      entryKind === "direct-eval"
                        ? member(id("$site"), "lexical")
                        : call("createGlobalScope", [id("$global")], generated),
                      id("$evalLexical"),
                    ],
                    generated,
                  ),
          },
        ],
      });
    }
    const externalNames = bound.value.externalPrivateNames ?? [];
    for (const name of externalNames) {
      if (!privateInherited || name === undefined)
        throw "DIRECT_EVAL_PRIVATE_INVARIANT";
      const resolved = temporary(
        call(
          "resolveDirectEvalPrivateName",
          [inheritedPrivate, text(name)],
          generated,
        ),
      );
      statements.push({
        ...generated,
        kind: "if",
        test: {
          ...generated,
          kind: "binary",
          operator: "===",
          left: resolved,
          right: id("undefined"),
        },
        consequent: {
          ...generated,
          kind: "throw",
          expression: call(
            "createRuntimeError",
            [
              id("$errors"),
              text("syntax"),
              text(
                "Private field '" +
                  name +
                  "' must be declared in an enclosing class",
                generated,
              ),
            ],
            generated,
          ),
        },
        alternate: undefined,
      });
      externalPrivate.set(name, resolved);
    }
    if (entryKind === "dynamic-function") {
      const node = script.statements[0];
      if (script.statements.length !== 1 || node === undefined)
        return fail(script, "dynamic body requires one function expression");
      if (node.kind !== "expression")
        return fail(node, "dynamic body requires a function expression");
      const fn = node.expression;
      if (fn.kind !== "function-expression")
        return fail(fn, "dynamic body requires a function expression");
      const carrier = callable(fn.parameters, fn.body, false, fn, {
        packed: true,
        generator: fn.generator,
        async: fn.async,
        codeStrict: fn.strict ?? false,
      });
      statements.push({
        ...generated,
        kind: "return",
        expression: finish(text("none"), carrier, generated),
      });
    } else {
      if (moduleDeclarations !== undefined) {
        const start = statements.length;
        let defaultFunction = moduleDeclarations.defaultFunction;
        for (const declaration of declarations.functions) {
          if (declaration === undefined) throw "MODULE_FUNCTION_INVARIANT";
          if (
            defaultFunction !== undefined &&
            defaultFunction.value.start < declaration.start
          ) {
            moduleFunctionNames.push(defaultFunction.name);
            moduleFunctions.push(moduleDefaultFunction(defaultFunction));
            defaultFunction = undefined;
          }
          moduleFunctionNames.push(declaration.name);
          moduleFunctions.push(declaredFunction(declaration));
        }
        if (defaultFunction !== undefined) {
          moduleFunctionNames.push(defaultFunction.name);
          moduleFunctions.push(moduleDefaultFunction(defaultFunction));
        }
        for (const initialized of statements.splice(start)) {
          if (initialized === undefined) throw "MODULE_FUNCTION_INVARIANT";
          moduleInstantiation.push(initialized);
        }
      } else {
        for (const group of fixedCellTable()) {
          if (group === undefined) throw "FIXED_BINDING_CELL_INVARIANT";
          statements.push(group);
        }
        const annexDeclarations: Expression[] = [];
        for (const copy of annexCopies) {
          if (copy === undefined) throw "SCRIPT_ANNEX_COPY_INVARIANT";
          if (copy.owner !== undefined || annexAdmissions.has(copy.name))
            continue;
          const admission = temporary(
            object(
              ["name", "admitted"],
              [
                text(copy.name, copy.node),
                { ...at(copy.node), kind: "boolean", value: false },
              ],
              copy.node,
            ),
            false,
            false,
            named("AnnexGlobalFunction"),
          );
          annexAdmissions.set(copy.name, admission);
          annexDeclarations.push(admission);
        }
        const plan = object(
          ["lexical", "variables", "functions", "annexFunctions"],
          [
            {
              ...generated,
              kind: "array",
              elements: declarations.lexical.map((d) =>
                object(
                  ["name", "constant"],
                  [
                    text(d.name, d),
                    { ...at(d), kind: "boolean", value: d.constant },
                  ],
                  d,
                ),
              ),
            },
            {
              ...generated,
              kind: "array",
              elements: declarations.variables.map((name) => text(name)),
            },
            {
              ...generated,
              kind: "array",
              elements: declarations.functions.map((declaration) => {
                const fn = declaredFunction(declaration);
                const factory: Expression = {
                  ...at(declaration),
                  kind: "arrow",
                  parameters: [],
                  returnType: named("unknown"),
                  body: fn,
                };
                return object(
                  ["name", "instantiate"],
                  [text(declaration.name, declaration), factory],
                  declaration,
                );
              }),
            },
            {
              ...generated,
              kind: "array",
              elements: annexDeclarations,
            },
          ],
          generated,
        );
        check(
          temporary(
            entryKind === "script"
              ? call(
                  "instantiateGlobalDeclarations",
                  [id("$global"), plan],
                  generated,
                )
              : entryKind === "direct-eval"
                ? call(
                    "instantiateDirectEvalDeclarations",
                    [
                      id("$scope"),
                      variableScope,
                      member(id("$site"), "catches"),
                      plan,
                      { ...generated, kind: "boolean", value: scriptStrict },
                    ],
                    generated,
                  )
                : call(
                    "instantiateEvalDeclarations",
                    [
                      id("$global"),
                      id("$evalLexical"),
                      plan,
                      { ...generated, kind: "boolean", value: scriptStrict },
                    ],
                    generated,
                  ),
          ),
          generated,
        );
        for (const slot of loadFixedCells(lexical)) {
          if (slot === undefined) throw "FIXED_BINDING_CELL_INVARIANT";
          statements.push(slot);
        }
      }
      statements.push({
        ...generated,
        kind: "variable",
        mode: "let",
        exported: false,
        declarations: [
          {
            ...generated,
            name: "$completion",
            type: named("unknown"),
            initializer: id("undefined"),
          },
        ],
      });
      const resources = beginResources(script.statements, script);
      for (
        let stmtIndex = 0;
        stmtIndex < script.statements.length;
        stmtIndex++
      ) {
        const node = script.statements[stmtIndex];
        if (node === undefined) throw "SCRIPT_STATEMENT_INVARIANT";
        statement(node);
        if (
          watchedGlobalConstants !== undefined &&
          stmtIndex === watchedGlobalConstants.armAfterStatementIndex
        ) {
          emitWatchGlobalConstants(watchedGlobalConstants);
        }
      }
      if (entryKind === "module") finishResources(resources, script);
      statements.push({
        ...generated,
        kind: "return",
        expression:
          entryKind === "module" && moduleSuspends
            ? id("undefined")
            : finish(text("none"), id("$completion"), generated),
      });
      if (entryKind !== "module") finishResources(resources, script);
    }
    if (entryKind === "module" && moduleSuspends) {
      const resumeName = "$moduleResume",
        kindName = "$moduleKind",
        inputName = "$moduleInput";
      const initial = generatorContinuation(
        { ...at(script), kind: "block", statements: statements.slice() },
        resumeName,
        kindName,
        inputName,
        (result) => result,
        (_value, _following) =>
          fail(script, "module yield delegation is invalid"),
        (node) =>
          fail(
            node,
            "module suspension lowering for structured control flow is not implemented",
          ),
      );
      moduleContinuation = {
        ...at(script),
        kind: "block",
        statements: [
          {
            ...generated,
            kind: "variable",
            mode: "let",
            exported: false,
            declarations: [
              {
                ...generated,
                name: resumeName,
                type: {
                  ...generated,
                  kind: "named",
                  name: "GeneratorStep",
                  arguments: instantiation("GeneratorStep"),
                },
                initializer: initial,
              },
            ],
          },
          {
            ...generated,
            kind: "return",
            expression: {
              ...generated,
              kind: "arrow",
              parameters: [
                {
                  ...generated,
                  name: kindName,
                  type: named("GeneratorResumeKind"),
                },
                { ...generated, name: inputName, type: named("unknown") },
              ],
              returnType: {
                ...generated,
                kind: "named",
                name: "GeneratorOutcome",
                arguments: instantiation("GeneratorOutcome"),
              },
              body: runtimeCall(
                "runGeneratorSteps",
                [
                  object(
                    ["kind", "next", "inputKind", "value"],
                    [
                      text("transfer"),
                      id(resumeName),
                      id(kindName),
                      id(inputName),
                    ],
                    generated,
                  ),
                ],
                generated,
              ),
            },
          },
        ],
      };
    }
  } catch (caught) {
    if (caught !== abort) throw caught;
  }
  if (error !== undefined) return { ok: false, error };
  const runtimeImports = scriptRuntimeImports(
    generated,
    usesDisposal,
    usesAsyncDisposal,
    usesDirectEval,
    entryKind === "dynamic-function" ? "function" : entryKind,
    annexAdmissions.size !== 0,
    usesImportCall,
    usesImportMeta,
    usesTailCalls,
    moduleSuspends,
    false,
    compactResults,
    usesAutoAccessors,
    usesDecorators,
    false,
    usesEngineAborts,
    compactResults,
    compactResults,
    usesPrimitiveContracts,
    fixedCellNames.length !== 0,
    usesRegisterCalls,
    propertyCacheInitializers.length !== 0,
    usesWideRegisterCalls,
    usesNativeScriptCalls,
    usesIndexedWrites,
    usesNullishEquality,
    usesRelationalFallback,
    usesLooseEqualityFallback,
    excludesHTMLDDAObjects,
    usesElementAccess,
    usesIntrinsicCalls,
    usesObjectLiterals || objectLiteralSiteInitializers.length !== 0,
    usesSmallArrays,
    usesUnaryFallback,
    globalChainInitializers.length !== 0,
    entryKind !== "module" || usesRegExpLiterals,
    usesDirectAsync,
    usesRegisterConstruct,
  );
  const imports: ImportDeclaration[] = [];
  for (const imp of runtimeImports) if (imp !== undefined) imports.push(imp);
  if (usesProgramContractPool && contractPool !== undefined) {
    imports.push({
      ...generated,
      specifier: contractPool.moduleId,
      specifierSpan: generated,
      typeOnly: false,
      bindings: [
        {
          imported: "$ct",
          local: "$ct",
          namespace: false,
          typeOnly: false,
        },
      ],
    });
  }
  const output: Statement[] = imports.map((declaration): Statement => ({
    ...generated,
    kind: "import",
    declaration,
  }));
  // Inline checks above assumed no [[IsHTMLDDA]] objects: the Script or
  // module holds its host to that before any of its code runs.
  const htmlDDAExclusion: Statement[] = excludesHTMLDDAObjects
    ? [
        {
          ...generated,
          kind: "expression",
          expression: call("excludeHTMLDDAObjects", [], generated),
        },
      ]
    : [];
  const execution: BlockStatement = {
    ...at(script),
    kind: "block",
    statements,
  };
  const body: BlockStatement = {
    ...at(script),
    kind: "block",
    statements: [
      {
        ...at(script),
        kind: "try",
        body: execution,
        handler: {
          ...generated,
          binding: {
            ...generated,
            name: "$thrown",
            type: undefined,
            initializer: undefined,
          },
          body: {
            ...generated,
            kind: "block",
            statements: [
              {
                ...generated,
                kind: "return",
                expression: finish(text("throw"), id("$thrown"), generated),
              },
            ],
          },
        },
        finalizer: undefined,
      },
    ],
  };
  if (entryKind === "module") {
    if (
      moduleShape === undefined ||
      !moduleShape.ok ||
      moduleDeclarations === undefined
    )
      throw "MODULE_LOWERING_INVARIANT";
    const shape = moduleShape.value;
    function array(elements: readonly Expression[]): Expression {
      return { ...generated, kind: "array", elements };
    }
    const shapeLiteral = object(
      [
        "requests",
        "imports",
        "localExports",
        "indirectExports",
        "starExports",
        "hasTopLevelAwait",
      ],
      [
        array(
          shape.requests.map((request) => {
            const names: string[] = ["specifier", "attributes"];
            const values: Expression[] = [
              text(request.specifier),
              array(
                request.attributes.map((attribute) =>
                  object(
                    ["key", "value"],
                    [text(attribute.key), text(attribute.value)],
                    generated,
                  ),
                ),
              ),
            ];
            const phase = request.phase;
            if (phase !== undefined) {
              names.push("phase");
              values.push(text(phase));
            }
            return object(names, values, generated);
          }),
        ),
        array(
          shape.imports.map((entry) =>
            object(
              ["request", "importName", "localName"],
              [
                {
                  ...generated,
                  kind: "number",
                  value: entry.request,
                  raw: "" + entry.request,
                },
                entry.importName === undefined
                  ? id("undefined")
                  : text(entry.importName),
                text(entry.localName),
              ],
              generated,
            ),
          ),
        ),
        array(
          shape.localExports.map((entry) =>
            object(
              ["exportName", "localName"],
              [text(entry.exportName), text(entry.localName)],
              generated,
            ),
          ),
        ),
        array(
          shape.indirectExports.map((entry) =>
            object(
              ["exportName", "request", "importName"],
              [
                text(entry.exportName),
                {
                  ...generated,
                  kind: "number",
                  value: entry.request,
                  raw: "" + entry.request,
                },
                entry.importName === undefined
                  ? id("undefined")
                  : text(entry.importName),
              ],
              generated,
            ),
          ),
        ),
        array(
          shape.starExports.map((request) => ({
            ...generated,
            kind: "number",
            value: request,
            raw: "" + request,
          })),
        ),
        { ...generated, kind: "boolean", value: moduleSuspends },
      ],
      generated,
    );
    const declarationsLiteral = object(
      ["variables", "lexical", "functions"],
      [
        array(declarations.variables.map((name) => text(name))),
        array(
          declarations.lexical.map((entry) =>
            object(
              ["name", "constant"],
              [
                text(entry.name),
                { ...generated, kind: "boolean", value: entry.constant },
              ],
              generated,
            ),
          ),
        ),
        array(moduleFunctionNames.map((name) => text(name))),
      ],
      generated,
    );
    const parameters: readonly Parameter[] = [
      {
        ...generated,
        name: "$scope",
        type: {
          ...generated,
          kind: "named",
          name: "EnvironmentScope",
          arguments: instantiation("EnvironmentScope"),
        },
      },
      {
        ...generated,
        name: "$environment",
        type: {
          ...generated,
          kind: "named",
          name: "DeclarativeEnvironment",
          arguments: instantiation("DeclarativeEnvironment"),
        },
      },
    ];
    moduleInstantiation.push({
      ...generated,
      kind: "return",
      expression: array(moduleFunctions),
    });
    const initializeStatements = loadFixedCells(id("$environment"));
    appendStatements(initializeStatements, moduleInstantiation);
    const initialize: Expression = {
      ...generated,
      kind: "arrow",
      parameters,
      returnType: {
        ...generated,
        kind: "array",
        element: named("unknown"),
        readonly: true,
      },
      body: {
        ...generated,
        kind: "block",
        statements: initializeStatements,
      },
    };
    const execute: Expression = {
      ...generated,
      kind: "arrow",
      parameters,
      returnType: named(
        moduleSuspends ? "GeneratorContinuation" : "ScriptCompletionRecord",
      ),
      body: moduleContinuation ?? body,
    };
    const factoryStatements: Statement[] = [];
    appendStatements(factoryStatements, htmlDDAExclusion);
    if (
      (globalCacheInitializers.length !== 0 ||
        globalChainInitializers.length !== 0) &&
      !dynamicBindings
    ) {
      immutableTemporaries.add("$globalScope");
      factoryStatements.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: "$globalScope",
            type: undefined,
            initializer: call("createGlobalScope", [id("$global")], generated),
          },
        ],
      });
    }
    appendStatements(factoryStatements, globalCacheDeclarations());
    appendStatements(factoryStatements, fixedCellTable());
    // Each Module Record owns its parsed template sites even when the host
    // reuses a compiled factory for equal source text at different specifiers.
    for (const site of templateSites)
      if (site !== undefined) factoryStatements.push(site);
    if (contractPool === undefined && sharedContractRules.length > 0) {
      factoryStatements.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name: "$ct",
            type: {
              ...generated,
              kind: "array",
              element: named("PropertyValueRule"),
            },
            initializer: {
              ...generated,
              kind: "array",
              elements: sharedContractRules,
            },
          },
        ],
      });
    }
    for (const schemaStmt of hoistedSchemaStatements)
      if (schemaStmt !== undefined) factoryStatements.push(schemaStmt);
    for (const bodyStmt of hoistedNativeBodies)
      if (bodyStmt !== undefined) factoryStatements.push(bodyStmt);
    factoryStatements.push({
      ...generated,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          ...generated,
          name: "$moduleShape",
          type: named("SourceModuleShape"),
          initializer: shapeLiteral,
        },
      ],
    });
    factoryStatements.push({
      ...generated,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          ...generated,
          name: "$moduleDeclarations",
          type: named("SourceModuleDeclarations"),
          initializer: declarationsLiteral,
        },
      ],
    });
    factoryStatements.push({
      ...generated,
      kind: "return",
      expression: call(
        moduleSuspends
          ? "createLoweredAsyncSourceModule"
          : "createLoweredSourceModule",
        [
          id("$global"),
          id("$errors"),
          id("$hostDefined"),
          id("$moduleShape"),
          id("$moduleDeclarations"),
          initialize,
          execute,
        ],
        generated,
      ),
    });
    const factoryBody: BlockStatement = {
      ...at(script),
      kind: "block",
      statements: factoryStatements,
    };
    output.push({
      ...generated,
      kind: "function",
      name: "create",
      exported: true,
      parameters: [
        {
          ...generated,
          name: "$global",
          type: {
            ...generated,
            kind: "named",
            name: "GlobalEnvironment",
            arguments: instantiation("GlobalEnvironment"),
          },
        },
        { ...generated, name: "$errors", type: named("ErrorRealm") },
        { ...generated, name: "$hostDefined", type: named("unknown") },
      ],
      returnType: named("ModuleRecord"),
      body: factoryBody,
    });
    for (const helper of specLoopHelpers) {
      if (helper !== undefined) output.push(helper);
    }
    // The two callbacks have independent lexical parameters. Materialize fresh
    // syntax per occurrence before identity-based binding and import renaming.
    const moduleOutput: Module = { ...at(script), imports, statements: output };
    return finishOutput(moduleOutput, "module");
  }
  for (const site of templateSites) {
    if (site !== undefined) output.push(site);
  }
  if (contractPool === undefined && sharedContractRules.length > 0) {
    output.push({
      ...generated,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          ...generated,
          name: "$ct",
          type: {
            ...generated,
            kind: "array",
            element: named("PropertyValueRule"),
          },
          initializer: {
            ...generated,
            kind: "array",
            elements: sharedContractRules,
          },
        },
      ],
    });
  }
  for (const schemaStmt of hoistedSchemaStatements) {
    if (schemaStmt !== undefined) output.push(schemaStmt);
  }
  for (const helper of specLoopHelpers) {
    if (helper !== undefined) output.push(helper);
  }
  const contextArguments = instantiation("runScriptContext");
  const resultType = contextArguments[0];
  if (contextArguments.length !== 1 || resultType === undefined)
    throw "SCRIPT_CONTEXT_TYPE_INVARIANT";
  // The host creates a fresh Script record per parse. The entry is never a
  // value, so managed compilation can prove it as an internal direct callee.
  const sitePrologue: Statement[] = [];
  if (entryKind === "direct-eval") {
    sitePrologue.push({
      ...generated,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          ...generated,
          name: "$site",
          type: undefined,
          initializer: call(
            "viewDirectEvalSite",
            [member(id("$script"), "hostDefined")],
            generated,
          ),
        },
      ],
    });
    sitePrologue.push({
      ...generated,
      kind: "if",
      test: {
        ...generated,
        kind: "binary",
        operator: "===",
        left: id("$site"),
        right: id("undefined"),
      },
      consequent: {
        ...generated,
        kind: "return",
        expression: finish(text("unsupported"), id("undefined"), generated),
      },
      alternate: undefined,
    });
  }
  if (entryKind === "direct-eval") {
    const fields: string[] = [];
    if (privateInherited) fields.push("privateEnvironment");
    if ((directFlags & directEvalInMethod) !== 0) fields.push("home");
    if ((directFlags & directEvalInDerivedConstructor) !== 0) {
      fields.push("derived");
      fields.push("activeFunction");
    }
    for (const field of fields) {
      if (field === undefined) throw "DIRECT_EVAL_CAPABILITY_INVARIANT";
      const name = "$" + field;
      sitePrologue.push({
        ...generated,
        kind: "variable",
        mode: "const",
        exported: false,
        declarations: [
          {
            ...generated,
            name,
            type: undefined,
            initializer: member(id("$site"), field),
          },
        ],
      });
      sitePrologue.push({
        ...generated,
        kind: "if",
        test: {
          ...generated,
          kind: "binary",
          operator: "===",
          left: id(name),
          right: id("undefined"),
        },
        consequent: {
          ...generated,
          kind: "return",
          expression: finish(text("unsupported"), id("undefined"), generated),
        },
        alternate: undefined,
      });
    }
  }
  const caches = globalCacheDeclarations();
  let contextArrowBody = body;
  if (!compactResults && caches.length !== 0) {
    appendStatements(caches, body.statements);
    contextArrowBody = { ...body, statements: caches };
  }
  const contextualStatements: Statement[] = [];
  appendStatements(contextualStatements, htmlDDAExclusion);
  contextualStatements.push({
    ...generated,
    kind: "variable",
    mode: "const",
    exported: false,
    declarations: [
      {
        ...generated,
        name: "$errors",
        type: named("ErrorRealm"),
        initializer: member(id("$script"), "realm", generated),
      },
    ],
  });
  for (const site of sitePrologue) {
    if (site === undefined) throw "SCRIPT_SITE_PROLOGUE_INVARIANT";
    contextualStatements.push(site);
  }
  for (const bodyStmt of hoistedNativeBodies) {
    if (bodyStmt !== undefined) contextualStatements.push(bodyStmt);
  }
  if (compactResults)
    for (const cache of caches) {
      if (cache === undefined) throw "GLOBAL_CACHE_DECLARATION_INVARIANT";
      contextualStatements.push(cache);
    }
  const scriptContext = object(
    ["realm", "scriptOrModule"],
    [id("$errors"), scriptIdentity()],
    generated,
  );
  if (compactResults) {
    // Runtime-compiled entries run their body inline, between the two halves
    // of runScriptContext. Inside the context arrow every runtime helper and
    // execute-level binding was a guarded closure capture read per use.
    contextualStatements.push(hoistedEntryField(generated, "hooks"));
    contextualStatements.push(hoistedEntryField(generated, "object"));
    contextualStatements.push(hoistedEntryField(generated, "lexical"));
    contextualStatements.push(hoistedEntryField(generated, "thisValue"));
    for (const field of realmEntryFields) {
      if (field === undefined) throw "SCRIPT_ENTRY_FIELD_INVARIANT";
      contextualStatements.push(hoistedEntryField(generated, field, "$errors"));
    }
    contextualStatements.push({
      ...generated,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [
        {
          ...generated,
          name: "$context",
          type: undefined,
          initializer: call(
            "enterScriptContext",
            [id("$agent"), scriptContext],
            generated,
          ),
        },
      ],
    });
    contextualStatements.push({
      ...generated,
      kind: "try",
      body: forwardSingleUseTemporaries(localizeEntryFields(body), (name) =>
        immutableTemporaries.has(name),
      ),
      handler: undefined,
      finalizer: {
        ...generated,
        kind: "block",
        statements: [
          {
            ...generated,
            kind: "expression",
            expression: call(
              "leaveScriptContext",
              [id("$agent"), id("$context")],
              generated,
            ),
          },
        ],
      },
    });
  } else
    contextualStatements.push({
      ...generated,
      kind: "return",
      expression: {
        ...generated,
        kind: "call",
        callee: id("runScriptContext"),
        typeArguments: contextArguments,
        arguments: [
          member(id("$errors"), "agent", generated),
          scriptContext,
          {
            ...generated,
            kind: "arrow",
            parameters: [],
            returnType: resultType,
            body: contextArrowBody,
          },
        ],
      },
    });
  const contextualBody: BlockStatement = {
    ...at(script),
    kind: "block",
    statements: contextualStatements,
  };
  output.push({
    ...generated,
    kind: "function",
    name: "execute",
    exported: true,
    parameters: [
      {
        ...generated,
        name: "$global",
        type: {
          ...generated,
          kind: "named",
          name: "GlobalEnvironment",
          arguments: instantiation("GlobalEnvironment"),
        },
      },
      { ...generated, name: "$script", type: named("ScriptRecord") },
    ],
    returnType: resultType,
    body: contextualBody,
  });
  return finishOutput({ ...at(script), imports, statements: output }, "Script");
}

/** Collect static member-chain prefixes (`A.B`, `A.B.C`) mutated inside any
 * function body or loop so `GlobalChainCache` avoids caching dynamically
 * mutated globals (while still caching top-level initialized namespaces like
 * `Flog.RayTracer.Vector`, `Direction.FORWARD`, and `Strength.REQUIRED`). */
function collectMutatedGlobalChains(
  statements: readonly Statement[],
): Set<string> {
  const mutated = new Set<string>();
  const stmtStack: Statement[] = [];
  const stmtActive: boolean[] = [];
  const exprStack: Expression[] = [];
  const exprActive: boolean[] = [];

  function pushStmt(s: Statement | undefined, active: boolean): void {
    if (s === undefined) return;
    stmtStack.push(s);
    stmtActive.push(active);
  }
  function pushExpr(e: Expression | undefined, active: boolean): void {
    if (e === undefined) return;
    exprStack.push(e);
    exprActive.push(active);
  }
  function recordChainTarget(target: Expression): void {
    let cur = target;
    while (cur.kind === "group") cur = cur.expression;
    if (cur.kind !== "member" || cur.optional || cur.private) return;
    const revProps: string[] = [cur.property];
    let base: Expression = cur.object;
    while (
      base.kind === "member" &&
      !base.optional &&
      !base.private &&
      revProps.length < 4
    ) {
      revProps.push(base.property);
      base = base.object;
    }
    if (base.kind !== "identifier") return;
    let prefix = base.name;
    for (let i = revProps.length - 1; i >= 0; i--) {
      const p = revProps[i];
      if (p === undefined) break;
      prefix = prefix + "." + p;
      mutated.add(prefix);
    }
  }

  for (const s of statements) pushStmt(s, false);

  while (stmtStack.length > 0 || exprStack.length > 0) {
    while (stmtStack.length > 0) {
      const stmt = stmtStack.pop();
      const active = stmtActive.pop() === true;
      if (stmt === undefined) continue;
      switch (stmt.kind) {
        case "block":
          for (const inner of stmt.statements) pushStmt(inner, active);
          break;
        case "expression":
          pushExpr(stmt.expression, active);
          break;
        case "return":
          pushExpr(stmt.expression, active);
          break;
        case "throw":
          pushExpr(stmt.expression, active);
          break;
        case "variable":
          for (const d of stmt.declarations)
            if (d !== undefined) pushExpr(d.initializer, active);
          break;
        case "if":
          pushExpr(stmt.test, active);
          pushStmt(stmt.consequent, active);
          pushStmt(stmt.alternate, active);
          break;
        case "while":
        case "do-while":
          pushExpr(stmt.test, true);
          pushStmt(stmt.body, true);
          break;
        case "for": {
          const init = stmt.initializer;
          if (init !== undefined) {
            if (init.kind === "variable") {
              for (const d of init.declarations)
                if (d !== undefined) pushExpr(d.initializer, active);
            } else if (init.kind === "expression")
              pushExpr(init.expression, active);
            else pushStmt(init, active);
          }
          pushExpr(stmt.test, true);
          pushExpr(stmt.update, true);
          pushStmt(stmt.body, true);
          break;
        }
        case "for-of":
        case "for-in":
          pushExpr(stmt.iterable, active);
          pushStmt(stmt.body, true);
          break;
        case "switch":
          pushExpr(stmt.expression, active);
          for (const c of stmt.clauses) {
            if (c === undefined) continue;
            pushExpr(c.test, active);
            for (const inner of c.statements) pushStmt(inner, active);
          }
          break;
        case "try": {
          pushStmt(stmt.body, active);
          const handler = stmt.handler;
          if (handler !== undefined) pushStmt(handler.body, active);
          pushStmt(stmt.finalizer, active);
          break;
        }
        case "label":
          pushStmt(stmt.body, active);
          break;
        case "with":
          pushExpr(stmt.object, active);
          pushStmt(stmt.body, active);
          break;
        case "function":
          pushStmt(stmt.body, true);
          break;
        case "class":
          pushExpr(stmt.definition.heritage, active);
          for (const m of stmt.definition.elements) {
            if (m === undefined) continue;
            if (m.kind === "static-block") pushStmt(m.body, active);
            else if (m.kind === "method") {
              const mBody = m.body;
              if (mBody !== undefined) pushStmt(mBody, true);
            } else if (m.kind === "field") pushExpr(m.initializer, true);
          }
          break;
        default:
          break;
      }
    }
    while (exprStack.length > 0) {
      const expr = exprStack.pop();
      const active = exprActive.pop() === true;
      if (expr === undefined) continue;
      switch (expr.kind) {
        case "group":
          pushExpr(expr.expression, active);
          break;
        case "await":
          pushExpr(expr.expression, active);
          break;
        case "yield":
          pushExpr(expr.expression, active);
          break;
        case "unary":
          if (active && expr.operator === "delete")
            recordChainTarget(expr.operand);
          pushExpr(expr.operand, active);
          break;
        case "update":
          if (active) recordChainTarget(expr.target);
          pushExpr(expr.target, active);
          break;
        case "assignment":
        case "compound":
          if (active) recordChainTarget(expr.target);
          pushExpr(expr.target, active);
          pushExpr(expr.value, active);
          break;
        case "binary":
          pushExpr(expr.left, active);
          pushExpr(expr.right, active);
          break;
        case "conditional":
          pushExpr(expr.test, active);
          pushExpr(expr.consequent, active);
          pushExpr(expr.alternate, active);
          break;
        case "member":
          pushExpr(expr.object, active);
          break;
        case "index":
          pushExpr(expr.object, active);
          pushExpr(expr.index, active);
          break;
        case "call":
        case "new":
          pushExpr(expr.callee, active);
          for (const arg of expr.arguments)
            if (arg !== undefined)
              pushExpr(arg.kind === "spread" ? arg.value : arg, active);
          break;
        case "array":
          for (const el of expr.elements)
            if (el !== undefined && el.kind !== "elision")
              pushExpr(el.kind === "spread" ? el.value : el, active);
          break;
        case "object":
          for (const prop of expr.properties) {
            if (prop === undefined) continue;
            if (prop.kind === "spread") pushExpr(prop.value, active);
            else {
              pushExpr(prop.keyExpression, active);
              pushExpr(prop.value, active);
            }
          }
          break;
        case "template-expression":
          for (const sub of expr.substitutions) pushExpr(sub, active);
          break;
        case "tagged-template":
          pushExpr(expr.tag, active);
          for (const sub of expr.template.substitutions) pushExpr(sub, active);
          break;
        case "private-in":
          pushExpr(expr.object, active);
          break;
        case "function-expression":
          pushStmt(expr.body, true);
          break;
        case "arrow": {
          const body = expr.body;
          if (body.kind === "block") pushStmt(body, true);
          else pushExpr(body, true);
          break;
        }
        case "class-expression":
          pushExpr(expr.definition.heritage, active);
          for (const m of expr.definition.elements) {
            if (m === undefined) continue;
            if (m.kind === "static-block") pushStmt(m.body, active);
            else if (m.kind === "method") {
              const mBody = m.body;
              if (mBody !== undefined) pushStmt(mBody, true);
            } else if (m.kind === "field") pushExpr(m.initializer, true);
          }
          break;
        default:
          break;
      }
    }
  }
  return mutated;
}

type WatchedConstantValue =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "null" };

interface WatchedVarConstant {
  readonly kind: "var";
  readonly name: string;
  readonly value: WatchedConstantValue;
}

interface WatchedNamespacePropConstant {
  readonly kind: "namespace-prop";
  readonly name: string;
  readonly property: string;
  readonly value: WatchedConstantValue;
}

type WatchedConstantEntry = WatchedVarConstant | WatchedNamespacePropConstant;

interface WatchedGlobalConstantPlan {
  readonly vars: ReadonlyMap<string, WatchedVarConstant>;
  readonly namespaceProps: ReadonlyMap<string, WatchedNamespacePropConstant>;
  readonly entries: readonly WatchedConstantEntry[];
  readonly armAfterStatementIndex: number;
}

function unwrapWatchedGroup(expr: Expression): Expression {
  let cur = expr;
  while (cur.kind === "group") cur = cur.expression;
  return cur;
}

function evalStaticWatchedPrimitive(
  expr: Expression,
  known: ReadonlyMap<string, WatchedConstantValue>,
): WatchedConstantValue | undefined {
  const inner = unwrapWatchedGroup(expr);
  switch (inner.kind) {
    case "number": {
      const v = inner.value;
      if (!Number.isFinite(v) || (v === 0 && 1 / v < 0)) return undefined;
      return { kind: "number", value: v };
    }
    case "boolean":
      return { kind: "boolean", value: inner.value };
    case "string":
      if (inner.value.length > 64) return undefined;
      return { kind: "string", value: inner.value };
    case "null":
      return { kind: "null" };
    case "identifier":
      return known.get(inner.name);
    case "member": {
      if (inner.optional || inner.private) return undefined;
      const obj = unwrapWatchedGroup(inner.object);
      if (obj.kind !== "identifier") return undefined;
      return known.get(obj.name + "." + inner.property);
    }
    case "unary": {
      const arg = evalStaticWatchedPrimitive(inner.operand, known);
      if (arg === undefined) return undefined;
      if (inner.operator === "!") {
        const truthy =
          arg.kind === "boolean"
            ? arg.value
            : arg.kind === "number"
              ? arg.value !== 0
              : arg.kind === "string"
                ? arg.value.length > 0
                : false;
        return { kind: "boolean", value: !truthy };
      }
      if (arg.kind !== "number") return undefined;
      if (inner.operator === "-") {
        const v = -arg.value;
        if (!Number.isFinite(v) || (v === 0 && 1 / v < 0)) return undefined;
        return { kind: "number", value: v };
      }
      if (inner.operator === "+") return arg;
      if (inner.operator === "~") {
        const v = ~arg.value;
        if (v === 0 && 1 / v < 0) return undefined;
        return { kind: "number", value: v };
      }
      return undefined;
    }
    case "binary": {
      const left = evalStaticWatchedPrimitive(inner.left, known);
      const right = evalStaticWatchedPrimitive(inner.right, known);
      if (
        left === undefined ||
        right === undefined ||
        left.kind !== "number" ||
        right.kind !== "number"
      )
        return undefined;
      const a = left.value;
      const b = right.value;
      let v: number;
      switch (inner.operator) {
        case "|":
          v = a | b;
          break;
        case "&":
          v = a & b;
          break;
        case "^":
          v = a ^ b;
          break;
        case "<<":
          v = a << b;
          break;
        case ">>":
          v = a >> b;
          break;
        case ">>>":
          v = a >>> b;
          break;
        case "+":
          v = a + b;
          break;
        case "-":
          v = a - b;
          break;
        case "*":
          v = a * b;
          break;
        case "/":
          if (b === 0) return undefined;
          v = a / b;
          break;
        default:
          return undefined;
      }
      if (!Number.isFinite(v) || (v === 0 && 1 / v < 0)) return undefined;
      return { kind: "number", value: v };
    }
    default:
      return undefined;
  }
}

function collectWatchedGlobalConstants(
  statements: readonly Statement[],
): WatchedGlobalConstantPlan | undefined {
  const mutatedIdents = new Set<string>();
  const mutatedMembers = new Set<string>();
  const topDeclCounts = new Map<string, number>();
  const topMemberAssignCounts = new Map<string, number>();
  let hasDynamicScope = false;

  const stmtStack: Statement[] = [];
  const stmtDepth: number[] = [];
  const exprStack: Expression[] = [];
  const exprDepth: number[] = [];

  function pushStmt(s: Statement | undefined, depth: number): void {
    if (s === undefined) return;
    stmtStack.push(s);
    stmtDepth.push(depth);
  }
  function pushExpr(e: Expression | undefined, depth: number): void {
    if (e === undefined) return;
    exprStack.push(e);
    exprDepth.push(depth);
  }
  function staticMemberTargetKey(target: Expression): string | undefined {
    const inner = unwrapWatchedGroup(target);
    if (inner.kind !== "member" || inner.optional || inner.private)
      return undefined;
    const obj = unwrapWatchedGroup(inner.object);
    if (obj.kind !== "identifier") return undefined;
    return obj.name + "." + inner.property;
  }
  function markPatternTargets(target: Expression | undefined): void {
    if (target === undefined) return;
    const stack: Expression[] = [target];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === undefined) continue;
      const inner = unwrapWatchedGroup(cur);
      if (inner.kind === "identifier") {
        mutatedIdents.add(inner.name);
      } else if (inner.kind === "member") {
        const mk = staticMemberTargetKey(inner);
        if (mk !== undefined) mutatedMembers.add(mk);
      } else if (inner.kind === "array") {
        for (const el of inner.elements) {
          if (el === undefined || el.kind === "elision") continue;
          stack.push(el.kind === "spread" ? el.value : el);
        }
      } else if (inner.kind === "object") {
        for (const p of inner.properties) {
          if (p === undefined) continue;
          stack.push(p.value);
        }
      } else if (inner.kind === "assignment") {
        stack.push(inner.target);
      }
    }
  }
  function markBindingTargets(
    binding: VariableBinding,
    isTopLevelVar: boolean,
  ): void {
    if (binding.kind === "object-binding") {
      for (const p of binding.properties) {
        if (p !== undefined) markBindingTargets(p.binding, false);
      }
      if (binding.rest !== undefined) mutatedIdents.add(binding.rest.name);
      return;
    }
    if (binding.kind === "array-binding") {
      for (const el of binding.elements) {
        if (el !== undefined) markBindingTargets(el, false);
      }
      if (binding.rest !== undefined) markBindingTargets(binding.rest, false);
      return;
    }
    if (isTopLevelVar) {
      topDeclCounts.set(
        binding.name,
        (topDeclCounts.get(binding.name) ?? 0) + 1,
      );
    } else {
      mutatedIdents.add(binding.name);
    }
  }

  for (let i = 0; i < statements.length; i++) {
    const s = statements[i];
    if (s !== undefined) pushStmt(s, 0);
  }

  while (stmtStack.length > 0 || exprStack.length > 0) {
    while (stmtStack.length > 0) {
      const stmt = stmtStack.pop();
      const depth = stmtDepth.pop() ?? 1;
      if (stmt === undefined) continue;
      switch (stmt.kind) {
        case "with":
          hasDynamicScope = true;
          return undefined;
        case "block":
          for (const inner of stmt.statements) pushStmt(inner, depth + 1);
          break;
        case "expression":
          pushExpr(stmt.expression, depth);
          break;
        case "return":
        case "throw":
          pushExpr(stmt.expression, depth + 1);
          break;
        case "variable": {
          const isTopVar = depth === 0 && stmt.mode === "var";
          for (const d of stmt.declarations) {
            if (d === undefined) continue;
            markBindingTargets(d, isTopVar);
            pushExpr(d.initializer, depth + 1);
          }
          break;
        }
        case "if":
          pushExpr(stmt.test, depth + 1);
          pushStmt(stmt.consequent, depth + 1);
          pushStmt(stmt.alternate, depth + 1);
          break;
        case "while":
        case "do-while":
          pushExpr(stmt.test, depth + 1);
          pushStmt(stmt.body, depth + 1);
          break;
        case "for":
          pushStmt(stmt.initializer, depth + 1);
          pushExpr(stmt.test, depth + 1);
          pushExpr(stmt.update, depth + 1);
          pushStmt(stmt.body, depth + 1);
          break;
        case "for-in":
        case "for-of":
          markBindingTargets(stmt.binding, false);
          pushExpr(stmt.iterable, depth + 1);
          pushStmt(stmt.body, depth + 1);
          break;
        case "for-in-assignment":
        case "for-of-assignment":
          markPatternTargets(stmt.target);
          pushExpr(stmt.iterable, depth + 1);
          pushStmt(stmt.body, depth + 1);
          break;
        case "switch":
          pushExpr(stmt.expression, depth + 1);
          for (const c of stmt.clauses) {
            if (c === undefined) continue;
            pushExpr(c.test, depth + 1);
            for (const s of c.statements) pushStmt(s, depth + 1);
          }
          break;
        case "try": {
          pushStmt(stmt.body, depth + 1);
          const handler = stmt.handler;
          if (handler !== undefined) {
            const catchBinding = handler.binding;
            if (catchBinding !== undefined)
              markBindingTargets(catchBinding, false);
            pushStmt(handler.body, depth + 1);
          }
          pushStmt(stmt.finalizer, depth + 1);
          break;
        }
        case "label":
          pushStmt(stmt.body, depth + 1);
          break;
        case "function":
          if (stmt.name !== undefined) mutatedIdents.add(stmt.name);
          pushStmt(stmt.body, depth + 1);
          break;
        case "class":
          if (stmt.name !== undefined) mutatedIdents.add(stmt.name);
          pushExpr(stmt.definition.heritage, depth + 1);
          for (const m of stmt.definition.elements) {
            if (m === undefined) continue;
            if (m.kind === "static-block") pushStmt(m.body, depth + 1);
            else if (m.kind === "method") pushStmt(m.body, depth + 1);
            else if (m.kind === "field") pushExpr(m.initializer, depth + 1);
          }
          break;
        default:
          break;
      }
    }
    while (exprStack.length > 0) {
      const expr = exprStack.pop();
      const depth = exprDepth.pop() ?? 1;
      if (expr === undefined) continue;
      switch (expr.kind) {
        case "group":
          pushExpr(expr.expression, depth);
          break;
        case "assignment": {
          const mk =
            depth === 0 ? staticMemberTargetKey(expr.target) : undefined;
          if (mk !== undefined) {
            topMemberAssignCounts.set(
              mk,
              (topMemberAssignCounts.get(mk) ?? 0) + 1,
            );
          } else {
            markPatternTargets(expr.target);
          }
          pushExpr(expr.target, depth + 1);
          pushExpr(expr.value, depth + 1);
          break;
        }
        case "compound":
          markPatternTargets(expr.target);
          pushExpr(expr.target, depth + 1);
          pushExpr(expr.value, depth + 1);
          break;
        case "update":
          markPatternTargets(expr.target);
          pushExpr(expr.target, depth + 1);
          break;
        case "unary":
          if (expr.operator === "delete") {
            const op = unwrapWatchedGroup(expr.operand);
            if (op.kind === "identifier") mutatedIdents.add(op.name);
            else {
              const mk = staticMemberTargetKey(op);
              if (mk !== undefined) mutatedMembers.add(mk);
            }
          }
          pushExpr(expr.operand, depth + 1);
          break;
        case "binary":
          pushExpr(expr.left, depth + 1);
          pushExpr(expr.right, depth + 1);
          break;
        case "conditional":
          pushExpr(expr.test, depth + 1);
          pushExpr(expr.consequent, depth + 1);
          pushExpr(expr.alternate, depth + 1);
          break;
        case "member":
          pushExpr(expr.object, depth + 1);
          break;
        case "index":
          pushExpr(expr.object, depth + 1);
          pushExpr(expr.index, depth + 1);
          break;
        case "call": {
          const callee = unwrapWatchedGroup(expr.callee);
          if (callee.kind === "identifier" && callee.name === "eval") {
            hasDynamicScope = true;
            return undefined;
          }
          pushExpr(expr.callee, depth + 1);
          for (const arg of expr.arguments)
            if (arg !== undefined)
              pushExpr(arg.kind === "spread" ? arg.value : arg, depth + 1);
          break;
        }
        case "new":
          pushExpr(expr.callee, depth + 1);
          for (const arg of expr.arguments)
            if (arg !== undefined)
              pushExpr(arg.kind === "spread" ? arg.value : arg, depth + 1);
          break;
        case "array":
          for (const el of expr.elements)
            if (el !== undefined && el.kind !== "elision")
              pushExpr(el.kind === "spread" ? el.value : el, depth + 1);
          break;
        case "object":
          for (const prop of expr.properties) {
            if (prop === undefined) continue;
            if (prop.kind === "spread") pushExpr(prop.value, depth + 1);
            else {
              pushExpr(prop.keyExpression, depth + 1);
              pushExpr(prop.value, depth + 1);
            }
          }
          break;
        case "template-expression":
          for (const sub of expr.substitutions) pushExpr(sub, depth + 1);
          break;
        case "tagged-template":
          pushExpr(expr.tag, depth + 1);
          for (const sub of expr.template.substitutions)
            pushExpr(sub, depth + 1);
          break;
        case "private-in":
          pushExpr(expr.object, depth + 1);
          break;
        case "function-expression":
          pushStmt(expr.body, depth + 1);
          break;
        case "arrow": {
          const body = expr.body;
          if (body.kind === "block") pushStmt(body, depth + 1);
          else pushExpr(body, depth + 1);
          break;
        }
        case "class-expression":
          pushExpr(expr.definition.heritage, depth + 1);
          for (const m of expr.definition.elements) {
            if (m === undefined) continue;
            if (m.kind === "static-block") pushStmt(m.body, depth + 1);
            else if (m.kind === "method") pushStmt(m.body, depth + 1);
            else if (m.kind === "field") pushExpr(m.initializer, depth + 1);
          }
          break;
        default:
          break;
      }
    }
  }
  if (hasDynamicScope) return undefined;

  const vars = new Map<string, WatchedVarConstant>();
  const namespaceProps = new Map<string, WatchedNamespacePropConstant>();
  const entries: WatchedConstantEntry[] = [];
  const knownPrimitives = new Map<string, WatchedConstantValue>();
  const watchedNamespaces = new Set<string>();
  const objectCtorSafe =
    !mutatedIdents.has("Object") && (topDeclCounts.get("Object") ?? 0) === 0;
  let armAfterStatementIndex = -1;

  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i];
    if (stmt === undefined) continue;
    if (stmt.kind === "variable" && stmt.mode === "var") {
      for (const decl of stmt.declarations) {
        if (
          decl === undefined ||
          decl.kind === "object-binding" ||
          decl.kind === "array-binding"
        )
          continue;
        const name = decl.name;
        const init = decl.initializer;
        if (
          init === undefined ||
          (topDeclCounts.get(name) ?? 0) !== 1 ||
          mutatedIdents.has(name) ||
          name === "undefined" ||
          name === "NaN" ||
          name === "Infinity" ||
          name === "eval" ||
          name === "arguments"
        )
          continue;
        const prim = evalStaticWatchedPrimitive(init, knownPrimitives);
        if (prim !== undefined) {
          const entry: WatchedVarConstant = { kind: "var", name, value: prim };
          vars.set(name, entry);
          knownPrimitives.set(name, prim);
          entries.push(entry);
          armAfterStatementIndex = i;
          continue;
        }
        const unwrappedInit = unwrapWatchedGroup(init);
        if (
          objectCtorSafe &&
          unwrappedInit.kind === "new" &&
          unwrappedInit.arguments.length === 0
        ) {
          const callee = unwrapWatchedGroup(unwrappedInit.callee);
          if (callee.kind === "identifier" && callee.name === "Object") {
            watchedNamespaces.add(name);
            continue;
          }
        }
        if (unwrappedInit.kind === "object") {
          let hasUnsupportedProp = false;
          const seenKeys = new Set<string>();
          const dupKeys = new Set<string>();
          for (const prop of unwrappedInit.properties) {
            if (prop === undefined) continue;
            if (prop.kind === "spread") {
              hasUnsupportedProp = true;
              break;
            }
            if (
              prop.prototypeSetter === true ||
              prop.name === "__proto__" ||
              prop.computed === true ||
              prop.keyExpression !== undefined
            ) {
              hasUnsupportedProp = true;
              break;
            }
            if (seenKeys.has(prop.name)) dupKeys.add(prop.name);
            seenKeys.add(prop.name);
          }
          if (!hasUnsupportedProp) {
            watchedNamespaces.add(name);
            for (const prop of unwrappedInit.properties) {
              if (
                prop === undefined ||
                prop.kind === "spread" ||
                prop.accessor !== undefined ||
                prop.method === true ||
                dupKeys.has(prop.name)
              )
                continue;
              const key = name + "." + prop.name;
              if (
                mutatedMembers.has(key) ||
                (topMemberAssignCounts.get(key) ?? 0) !== 0
              )
                continue;
              const propPrim = evalStaticWatchedPrimitive(
                prop.value,
                knownPrimitives,
              );
              if (propPrim !== undefined) {
                const entry: WatchedNamespacePropConstant = {
                  kind: "namespace-prop",
                  name,
                  property: prop.name,
                  value: propPrim,
                };
                namespaceProps.set(key, entry);
                knownPrimitives.set(key, propPrim);
                entries.push(entry);
                armAfterStatementIndex = i;
              }
            }
          }
        }
      }
    } else if (stmt.kind === "expression") {
      const expr = unwrapWatchedGroup(stmt.expression);
      if (expr.kind === "assignment") {
        const target = unwrapWatchedGroup(expr.target);
        if (target.kind === "member" && !target.optional && !target.private) {
          const obj = unwrapWatchedGroup(target.object);
          if (
            obj.kind === "identifier" &&
            watchedNamespaces.has(obj.name) &&
            target.property !== "__proto__"
          ) {
            const key = obj.name + "." + target.property;
            if (
              !mutatedMembers.has(key) &&
              (topMemberAssignCounts.get(key) ?? 0) === 1 &&
              !namespaceProps.has(key)
            ) {
              const prim = evalStaticWatchedPrimitive(
                expr.value,
                knownPrimitives,
              );
              if (prim !== undefined) {
                const entry: WatchedNamespacePropConstant = {
                  kind: "namespace-prop",
                  name: obj.name,
                  property: target.property,
                  value: prim,
                };
                namespaceProps.set(key, entry);
                knownPrimitives.set(key, prim);
                entries.push(entry);
                armAfterStatementIndex = i;
              }
            }
          }
        }
      }
    }
  }
  if (entries.length === 0 || armAfterStatementIndex < 0) return undefined;
  return { vars, namespaceProps, entries, armAfterStatementIndex };
}
