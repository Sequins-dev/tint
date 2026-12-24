import {
  literalPropertyName,
  visitModule,
  type ClassDefinition,
  type Expression,
  type Module,
  type Parameter,
  type Statement,
  type VariableBinding,
} from "@tint/typescript/syntax";
import { bindJavaScriptModule } from "@tint/typescript/binding";
import { stringListMap, stringMap, stringSet } from "./format-literal.ts";

/** The realm's intrinsic installers, in installation order. Each is an
 * `install*` export of the JavaScript runtime's objects module taking
 * `(global object, realm, hooks)`; the typed-array installer also takes the
 * byte order. */
export const intrinsicInstallers: readonly string[] = [
  "installErrorIntrinsics",
  "installDisposableStackIntrinsics",
  "installAsyncDisposableStackIntrinsics",
  "installArrayIntrinsics",
  "installArrayBufferIntrinsics",
  "installSharedArrayBufferIntrinsics",
  "installAtomicsIntrinsics",
  "installDataViewIntrinsics",
  "installTypedArrayIntrinsics",
  "installTextEncodingIntrinsics",
  "installWebEventIntrinsics",
  "installStructuredClone",
  "installURLIntrinsics",
  "installWebHeadersIntrinsics",
  "installObjectIntrinsics",
  "installFunctionIntrinsics",
  "installEvalIntrinsic",
  "installPrimitiveIntrinsics",
  "installIteratorConstructor",
  "installMapIntrinsics",
  "installSetIntrinsics",
  "installWeakCollectionIntrinsics",
  "installWeakRefIntrinsics",
  "installFinalizationRegistryIntrinsics",
  "installRegExpIntrinsics",
  "installSymbolIntrinsics",
  "installMathIntrinsics",
  "installProxyIntrinsics",
  "installReflectIntrinsics",
  "installPromiseIntrinsics",
];

/** Installed in every realm: objects of these kinds arise from ordinary
 * syntax and runtime operations (errors, arrays, functions, strings,
 * numbers, symbols, iterators) without naming a global. */
const core = [
  "installErrorIntrinsics",
  "installArrayIntrinsics",
  "installObjectIntrinsics",
  "installFunctionIntrinsics",
  "installPrimitiveIntrinsics",
  "installIteratorConstructor",
  "installSymbolIntrinsics",
];

/** Installers needed when a global name is referenced. */
const byGlobal: ReadonlyMap<string, readonly string[]> = stringListMap([
  { key: "Map", value: ["installMapIntrinsics"] },
  { key: "Set", value: ["installSetIntrinsics"] },
  { key: "WeakMap", value: ["installWeakCollectionIntrinsics"] },
  { key: "WeakSet", value: ["installWeakCollectionIntrinsics"] },
  { key: "WeakRef", value: ["installWeakRefIntrinsics"] },
  {
    key: "FinalizationRegistry",
    value: ["installFinalizationRegistryIntrinsics"],
  },
  { key: "RegExp", value: ["installRegExpIntrinsics"] },
  { key: "Math", value: ["installMathIntrinsics"] },
  { key: "Proxy", value: ["installProxyIntrinsics"] },
  { key: "Reflect", value: ["installReflectIntrinsics"] },
  { key: "Promise", value: ["installPromiseIntrinsics"] },
  { key: "DisposableStack", value: ["installDisposableStackIntrinsics"] },
  {
    key: "AsyncDisposableStack",
    value: [
      "installAsyncDisposableStackIntrinsics",
      "installPromiseIntrinsics",
    ],
  },
  { key: "ArrayBuffer", value: ["installArrayBufferIntrinsics"] },
  {
    key: "SharedArrayBuffer",
    value: [
      "installArrayBufferIntrinsics",
      "installSharedArrayBufferIntrinsics",
    ],
  },
  {
    key: "TextEncoder",
    value: ["installTypedArrayIntrinsics", "installTextEncodingIntrinsics"],
  },
  { key: "TextDecoder", value: ["installTextEncodingIntrinsics"] },
  { key: "Event", value: ["installWebEventIntrinsics"] },
  { key: "CustomEvent", value: ["installWebEventIntrinsics"] },
  { key: "MessageEvent", value: ["installWebEventIntrinsics"] },
  { key: "EventTarget", value: ["installWebEventIntrinsics"] },
  { key: "DOMException", value: ["installWebEventIntrinsics"] },
  { key: "atob", value: ["installWebEventIntrinsics"] },
  { key: "btoa", value: ["installWebEventIntrinsics"] },
  { key: "AbortController", value: ["installWebEventIntrinsics"] },
  { key: "AbortSignal", value: ["installWebEventIntrinsics"] },
  {
    key: "MessageChannel",
    value: [
      "installArrayBufferIntrinsics",
      "installTypedArrayIntrinsics",
      "installWebEventIntrinsics",
      "installMapIntrinsics",
      "installSetIntrinsics",
      "installWeakCollectionIntrinsics",
      "installRegExpIntrinsics",
      "installStructuredClone",
    ],
  },
  {
    key: "MessagePort",
    value: [
      "installArrayBufferIntrinsics",
      "installTypedArrayIntrinsics",
      "installWebEventIntrinsics",
      "installMapIntrinsics",
      "installSetIntrinsics",
      "installWeakCollectionIntrinsics",
      "installRegExpIntrinsics",
      "installStructuredClone",
    ],
  },
  {
    key: "BroadcastChannel",
    value: [
      "installArrayBufferIntrinsics",
      "installTypedArrayIntrinsics",
      "installWebEventIntrinsics",
      "installMapIntrinsics",
      "installSetIntrinsics",
      "installWeakCollectionIntrinsics",
      "installRegExpIntrinsics",
      "installStructuredClone",
    ],
  },
  {
    key: "structuredClone",
    value: [
      "installArrayBufferIntrinsics",
      "installTypedArrayIntrinsics",
      "installWebEventIntrinsics",
      "installMapIntrinsics",
      "installSetIntrinsics",
      "installRegExpIntrinsics",
      "installStructuredClone",
    ],
  },
  { key: "URL", value: ["installURLIntrinsics"] },
  { key: "URLSearchParams", value: ["installURLIntrinsics"] },
  { key: "Headers", value: ["installWebHeadersIntrinsics"] },
  { key: "Atomics", value: ["installAtomicsIntrinsics"] },
  {
    key: "DataView",
    value: ["installArrayBufferIntrinsics", "installDataViewIntrinsics"],
  },
]);
const typedArrayGlobals = stringSet([
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
]);
/** Globals through which code can reach any intrinsic or compile new code
 * that can: every installer is needed. */
const dynamicGlobals = stringSet(["globalThis", "eval", "Function"]);
/** Globals whose use can observe built-in prototypes or require full
 * locale/Intl/Temporal/reflection surfaces, disabling closed-world pruning. */
const openWorldGlobals = stringSet([
  "globalThis",
  "eval",
  "Function",
  "Reflect",
  "Proxy",
  "Intl",
  "Temporal",
]);
/** Static member names that can observe prototype existence, property
 * descriptors, or own-property lists on built-in objects/prototypes. */
const introspectionMembers = stringSet([
  "prototype",
  "__proto__",
  "getOwnPropertyNames",
  "getOwnPropertyDescriptors",
  "getOwnPropertyDescriptor",
  "getOwnPropertySymbols",
  "getPrototypeOf",
  "setPrototypeOf",
  "defineProperty",
  "defineProperties",
  "hasOwnProperty",
  "hasOwn",
  "propertyIsEnumerable",
  "keys",
  "values",
  "entries",
  "assign",
  "create",
  "freeze",
  "seal",
  "isFrozen",
  "isSealed",
  "preventExtensions",
  "isExtensible",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);
const uriGlobals = [
  "encodeURI",
  "decodeURI",
  "encodeURIComponent",
  "decodeURIComponent",
  "escape",
  "unescape",
];
const numberFormattingBasicMembers = [
  "toFixed",
  "toExponential",
  "toPrecision",
];
const stringRegExpMembers = [
  "split",
  "replace",
  "replaceAll",
  "match",
  "matchAll",
  "search",
];
const stringHTMLMembers = [
  "anchor",
  "big",
  "blink",
  "bold",
  "fixed",
  "fontcolor",
  "fontsize",
  "italics",
  "link",
  "small",
  "strike",
  "sub",
  "sup",
];
const arrayPrototypeCoreMembers = [
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "at",
  "slice",
  "fill",
  "copyWithin",
  "reverse",
  "indexOf",
  "lastIndexOf",
  "includes",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "every",
  "some",
  "forEach",
  "reduce",
  "reduceRight",
  "filter",
  "map",
  "toLocaleString",
];
const arrayCompositionMembers = ["concat", "flat", "flatMap"];
const arrayCopyingMembers = ["toReversed", "toSorted", "toSpliced", "with"];
const iteratorConsumerMembers = [
  "toArray",
  "forEach",
  "some",
  "every",
  "find",
  "reduce",
];
const iteratorSearchMembers = ["includes", "join"];
const iteratorHelperMembers = [
  "map",
  "filter",
  "flatMap",
  "take",
  "drop",
  "chunks",
  "windows",
  "concat",
  "zip",
  "zipKeyed",
];

function isNodeVmSpecifier(specifier: string): boolean {
  return specifier === "node:vm" || specifier === "vm";
}
function isNodeWorkerThreadsSpecifier(specifier: string): boolean {
  return specifier === "node:worker_threads" || specifier === "worker_threads";
}
/** Member names whose built-in implementations create objects of a kind
 * the program may not otherwise name: String.prototype.match/matchAll/
 * search create RegExps; Array.fromAsync and Atomics.waitAsync create
 * promises. */
const byMember: ReadonlyMap<string, string> = stringMap([
  { key: "match", value: "installRegExpIntrinsics" },
  { key: "matchAll", value: "installRegExpIntrinsics" },
  { key: "search", value: "installRegExpIntrinsics" },
  { key: "fromAsync", value: "installPromiseIntrinsics" },
  { key: "waitAsync", value: "installPromiseIntrinsics" },
]);

/** Member- and sub-installer-level plan for closed-world general programs.
 * When `closedWorld` is false, every sub-installer is enabled so open-world
 * programs keep full ECMAScript prototype and descriptor observability. */
export interface ClosedWorldIntrinsicPlan {
  readonly closedWorld: boolean;
  readonly date: boolean;
  readonly bigInt: boolean;
  readonly uri: boolean;
  readonly json: boolean;
  readonly jsonParse: boolean;
  readonly jsonStringify: boolean;
  readonly numberFormattingBasic: boolean;
  readonly numberLocaleString: boolean;
  readonly stringRegExp: boolean;
  readonly stringHTML: boolean;
  readonly stringBasicCasing: boolean;
  readonly stringLocaleCasing: boolean;
  readonly stringLocaleCompare: boolean;
  readonly stringNormalize: boolean;
  readonly arrayPrototypeCore: boolean;
  readonly arrayComposition: boolean;
  readonly arrayCopying: boolean;
  readonly arraySorting: boolean;
  readonly arraySyncFactories: boolean;
  readonly arrayFromAsync: boolean;
  readonly iteratorFrom: boolean;
  readonly iteratorConsumers: boolean;
  readonly iteratorSearch: boolean;
  readonly iteratorHelpers: boolean;
}

function hasAny(set: ReadonlySet<string>, names: readonly string[]): boolean {
  for (const name of names) {
    if (name !== undefined && set.has(name)) return true;
  }
  return false;
}

/** The intrinsic installers a general program needs, in installation order:
 * the core, plus installers for the globals the program names and the
 * object kinds its syntax creates. A name reaching arbitrary intrinsics
 * (`globalThis`, `eval`, `Function`) or a module the binder rejects selects
 * every installer. Objects of an uninstalled kind cannot arise: creating
 * one needs the global, the syntax or the member operation listed here. */
export function generalIntrinsics(
  modules: readonly Module[],
): readonly string[] {
  const plan = createGeneralIntrinsicPlan();
  for (const module of modules) {
    if (module === undefined) throw "general intrinsics invariant";
    plan.addModule(module);
  }
  return plan.installers();
}

/** Compute the closed-world sub-installer plan across a set of modules. */
export function closedWorldIntrinsics(
  modules: readonly Module[],
): ClosedWorldIntrinsicPlan {
  const plan = createGeneralIntrinsicPlan();
  for (const module of modules) {
    if (module === undefined) throw "general intrinsics invariant";
    plan.addModule(module);
  }
  return plan.closedWorldPlan();
}

/** Keep installer requirements while letting each erased tree go after lowering. */
export function createGeneralIntrinsicPlan(): {
  readonly addModule: (module: Module) => void;
  readonly installers: () => readonly string[];
  readonly usesDate: () => boolean;
  readonly closedWorldPlan: () => ClosedWorldIntrinsicPlan;
} {
  const needed = stringSet(core);
  const globalsUsed = new Set<string>();
  const membersUsed = new Set<string>();
  let everything = false;
  let closedWorld = true;
  let dateUsed = false;
  let hasBigIntLiteral = false;
  function add(name: string): void {
    needed.add(name);
  }
  function addAll(names: readonly string[]): void {
    for (const name of names) if (name !== undefined) add(name);
  }
  function recordMember(name: string): void {
    membersUsed.add(name);
    if (introspectionMembers.has(name)) closedWorld = false;
    const installer = byMember.get(name);
    if (installer !== undefined) add(installer);
  }
  function inspectBinding(binding: VariableBinding | undefined): void {
    if (binding === undefined) return;
    if (binding.kind === "object-binding") {
      if (binding.rest !== undefined) closedWorld = false;
      for (const property of binding.properties) {
        if (property === undefined) continue;
        if (property.computed === true) {
          const literal =
            property.keyExpression === undefined
              ? undefined
              : literalPropertyName(property.keyExpression);
          if (literal === undefined) closedWorld = false;
          else recordMember(literal);
        } else {
          recordMember(property.name);
        }
        inspectBinding(property.binding);
      }
      return;
    }
    if (binding.kind === "array-binding") {
      for (const element of binding.elements) inspectBinding(element);
      inspectBinding(binding.rest);
    }
  }
  function inspectParameters(parameters: readonly Parameter[]): void {
    for (const parameter of parameters) {
      if (parameter === undefined) continue;
      if (parameter.kind === "pattern-parameter")
        inspectBinding(parameter.pattern);
    }
  }
  function inspectAssignmentTarget(target: Expression): void {
    if (target.kind === "object") {
      for (const property of target.properties) {
        if (property === undefined) continue;
        if (property.kind === "spread") {
          closedWorld = false;
          continue;
        }
        if (property.computed === true) {
          const literal =
            property.keyExpression === undefined
              ? undefined
              : literalPropertyName(property.keyExpression);
          if (literal === undefined) closedWorld = false;
          else recordMember(literal);
        } else {
          recordMember(property.name);
        }
        inspectAssignmentTarget(property.value);
      }
      return;
    }
    if (target.kind === "array") {
      for (const element of target.elements)
        if (element !== undefined) inspectAssignmentTarget(element);
      return;
    }
    if (target.kind === "assignment") {
      inspectAssignmentTarget(target.target);
      return;
    }
    if (target.kind === "spread") {
      inspectAssignmentTarget(target.value);
      return;
    }
    if (target.kind === "group") {
      inspectAssignmentTarget(target.expression);
    }
  }
  function classMembers(definition: ClassDefinition): void {
    for (const element of definition.elements) {
      if (element === undefined) throw "general intrinsics invariant";
      if (
        (element.kind === "method" ||
          element.kind === "get" ||
          element.kind === "set") &&
        element.ambient === undefined
      ) {
        if (element.async === true) add("installPromiseIntrinsics");
        inspectParameters(element.parameters);
      }
    }
  }
  function addModule(module: Module): void {
    if (everything) return;
    for (const declaration of module.imports) {
      if (declaration === undefined) throw "general intrinsics invariant";
      if (isNodeVmSpecifier(declaration.specifier)) {
        everything = true;
        closedWorld = false;
        dateUsed = true;
        return;
      }
      if (isNodeWorkerThreadsSpecifier(declaration.specifier))
        add("installWebEventIntrinsics");
    }
    const bound = bindJavaScriptModule(module);
    if (!bound.ok) {
      everything = true;
      closedWorld = false;
      return;
    }
    for (const reference of bound.value.references) {
      if (reference === undefined) throw "general intrinsics invariant";
      const name = reference.global;
      if (name === undefined) continue;
      globalsUsed.add(name);
      if (dynamicGlobals.has(name)) {
        everything = true;
        closedWorld = false;
      }
      if (openWorldGlobals.has(name)) closedWorld = false;
      if (name === "Date") dateUsed = true;
      const installers = byGlobal.get(name);
      if (installers !== undefined) addAll(installers);
      if (typedArrayGlobals.has(name)) {
        add("installArrayBufferIntrinsics");
        add("installTypedArrayIntrinsics");
      }
    }
    visitModule(module, {
      expression: (node: Expression): void => {
        switch (node.kind) {
          case "bigint":
            hasBigIntLiteral = true;
            break;
          case "regexp":
            add("installRegExpIntrinsics");
            break;
          case "await":
            add("installPromiseIntrinsics");
            break;
          case "import-call": {
            closedWorld = false;
            add("installPromiseIntrinsics");
            const specifier = node.specifier;
            if (
              specifier.kind === "string" &&
              isNodeVmSpecifier(specifier.value)
            ) {
              everything = true;
              dateUsed = true;
            } else if (
              specifier.kind === "string" &&
              isNodeWorkerThreadsSpecifier(specifier.value)
            ) {
              add("installWebEventIntrinsics");
            }
            break;
          }
          case "arrow":
          case "function-expression":
            if (node.async === true) add("installPromiseIntrinsics");
            inspectParameters(node.parameters);
            break;
          case "member":
            recordMember(node.property);
            break;
          case "index": {
            const literal = literalPropertyName(node.index);
            if (literal !== undefined) recordMember(literal);
            else if (node.index.kind !== "number") closedWorld = false;
            break;
          }
          case "binary":
            if (node.operator === "in") {
              const literal = literalPropertyName(node.left);
              if (literal !== undefined) recordMember(literal);
              else closedWorld = false;
            }
            break;
          case "object":
            for (const property of node.properties) {
              if (property !== undefined && property.kind === "spread")
                closedWorld = false;
            }
            break;
          case "assignment":
            inspectAssignmentTarget(node.target);
            break;
          case "class-expression":
            classMembers(node.definition);
            break;
          default:
            break;
        }
      },
      statement: (node: Statement): void => {
        switch (node.kind) {
          case "export": {
            const source = node.declaration.source;
            if (source !== undefined && isNodeVmSpecifier(source.specifier)) {
              everything = true;
              closedWorld = false;
              dateUsed = true;
            } else if (
              source !== undefined &&
              isNodeWorkerThreadsSpecifier(source.specifier)
            ) {
              add("installWebEventIntrinsics");
            }
            break;
          }
          case "function":
            if (node.async === true) add("installPromiseIntrinsics");
            inspectParameters(node.parameters);
            break;
          case "class":
            classMembers(node.definition);
            break;
          case "with":
            closedWorld = false;
            break;
          case "for-in":
            closedWorld = false;
            inspectBinding(node.binding);
            break;
          case "for-in-assignment":
            closedWorld = false;
            inspectAssignmentTarget(node.target);
            break;
          case "for-of":
            if (node.await === true) add("installPromiseIntrinsics");
            if (node.disposal === "sync")
              add("installDisposableStackIntrinsics");
            if (node.disposal === "async") {
              add("installAsyncDisposableStackIntrinsics");
              add("installPromiseIntrinsics");
            }
            inspectBinding(node.binding);
            break;
          case "for-of-assignment":
            if (node.await === true) add("installPromiseIntrinsics");
            inspectAssignmentTarget(node.target);
            break;
          case "variable":
            if (node.disposal === "sync")
              add("installDisposableStackIntrinsics");
            if (node.disposal === "async") {
              add("installAsyncDisposableStackIntrinsics");
              add("installPromiseIntrinsics");
            }
            for (const declarator of node.declarations) {
              if (declarator !== undefined) inspectBinding(declarator);
            }
            break;
          case "try":
            if (node.handler !== undefined)
              inspectBinding(node.handler.binding);
            break;
          default:
            break;
        }
      },
    });
  }
  function installers(): readonly string[] {
    const result: string[] = [];
    for (const installer of intrinsicInstallers)
      if (installer !== undefined && (everything || needed.has(installer)))
        result.push(installer);
    return result;
  }
  function usesDate(): boolean {
    return everything || dateUsed;
  }
  function closedWorldPlan(): ClosedWorldIntrinsicPlan {
    if (!closedWorld || everything) {
      return {
        closedWorld: false,
        date: true,
        bigInt: true,
        uri: true,
        json: true,
        jsonParse: true,
        jsonStringify: true,
        numberFormattingBasic: true,
        numberLocaleString: true,
        stringRegExp: true,
        stringHTML: true,
        stringBasicCasing: true,
        stringLocaleCasing: true,
        stringLocaleCompare: true,
        stringNormalize: true,
        arrayPrototypeCore: true,
        arrayComposition: true,
        arrayCopying: true,
        arraySorting: true,
        arraySyncFactories: true,
        arrayFromAsync: true,
        iteratorFrom: true,
        iteratorConsumers: true,
        iteratorSearch: true,
        iteratorHelpers: true,
      };
    }
    const json = globalsUsed.has("JSON");
    return {
      closedWorld: true,
      date: dateUsed,
      bigInt:
        hasBigIntLiteral ||
        globalsUsed.has("BigInt") ||
        globalsUsed.has("BigInt64Array") ||
        globalsUsed.has("BigUint64Array"),
      uri: hasAny(globalsUsed, uriGlobals),
      json,
      jsonParse: json && membersUsed.has("parse"),
      jsonStringify: json && membersUsed.has("stringify"),
      numberFormattingBasic: hasAny(membersUsed, numberFormattingBasicMembers),
      numberLocaleString: membersUsed.has("toLocaleString"),
      stringRegExp: hasAny(membersUsed, stringRegExpMembers),
      stringHTML: hasAny(membersUsed, stringHTMLMembers),
      stringBasicCasing:
        membersUsed.has("toLowerCase") || membersUsed.has("toUpperCase"),
      stringLocaleCasing:
        membersUsed.has("toLocaleLowerCase") ||
        membersUsed.has("toLocaleUpperCase"),
      stringLocaleCompare: membersUsed.has("localeCompare"),
      stringNormalize: membersUsed.has("normalize"),
      arrayPrototypeCore: hasAny(membersUsed, arrayPrototypeCoreMembers),
      arrayComposition: hasAny(membersUsed, arrayCompositionMembers),
      arrayCopying: hasAny(membersUsed, arrayCopyingMembers),
      arraySorting: membersUsed.has("sort"),
      arraySyncFactories: membersUsed.has("from") || membersUsed.has("of"),
      arrayFromAsync: membersUsed.has("fromAsync"),
      iteratorFrom: membersUsed.has("from"),
      iteratorConsumers: hasAny(membersUsed, iteratorConsumerMembers),
      iteratorSearch: hasAny(membersUsed, iteratorSearchMembers),
      iteratorHelpers: hasAny(membersUsed, iteratorHelperMembers),
    };
  }
  return { addModule, installers, usesDate, closedWorldPlan };
}
