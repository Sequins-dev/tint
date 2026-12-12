import {
  rewriteModule,
  type ClassDefinition,
  type Expression,
  type Module,
  type Statement,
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
  { key: "AbortController", value: ["installWebEventIntrinsics"] },
  { key: "AbortSignal", value: ["installWebEventIntrinsics"] },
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

/** Keep installer requirements while letting each erased tree go after lowering. */
export function createGeneralIntrinsicPlan(): {
  readonly addModule: (module: Module) => void;
  readonly installers: () => readonly string[];
  readonly usesDate: () => boolean;
} {
  const needed = stringSet(core);
  let everything = false;
  let dateUsed = false;
  function add(name: string): void {
    needed.add(name);
  }
  function addAll(names: readonly string[]): void {
    for (const name of names) if (name !== undefined) add(name);
  }
  function classMembers(definition: ClassDefinition): void {
    for (const element of definition.elements) {
      if (element === undefined) throw "general intrinsics invariant";
      if (
        (element.kind === "method" ||
          element.kind === "get" ||
          element.kind === "set") &&
        element.ambient === undefined &&
        element.async === true
      )
        add("installPromiseIntrinsics");
    }
  }
  function addModule(module: Module): void {
    if (everything) return;
    for (const declaration of module.imports) {
      if (declaration === undefined) throw "general intrinsics invariant";
      if (isNodeVmSpecifier(declaration.specifier)) {
        everything = true;
        dateUsed = true;
        return;
      }
      if (isNodeWorkerThreadsSpecifier(declaration.specifier))
        add("installWebEventIntrinsics");
    }
    const bound = bindJavaScriptModule(module);
    if (!bound.ok) {
      everything = true;
      return;
    }
    for (const reference of bound.value.references) {
      if (reference === undefined) throw "general intrinsics invariant";
      const name = reference.global;
      if (name === undefined) continue;
      if (dynamicGlobals.has(name)) everything = true;
      if (name === "Date") dateUsed = true;
      const installers = byGlobal.get(name);
      if (installers !== undefined) addAll(installers);
      if (typedArrayGlobals.has(name)) {
        add("installArrayBufferIntrinsics");
        add("installTypedArrayIntrinsics");
      }
    }
    rewriteModule(module, {
      expression: (mapped: Expression, _original: Expression): Expression => {
        switch (mapped.kind) {
          case "regexp":
            add("installRegExpIntrinsics");
            break;
          case "await":
            add("installPromiseIntrinsics");
            break;
          case "import-call": {
            add("installPromiseIntrinsics");
            const specifier = mapped.specifier;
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
            if (mapped.async === true) add("installPromiseIntrinsics");
            break;
          case "member": {
            const installer = byMember.get(mapped.property);
            if (installer !== undefined) add(installer);
            break;
          }
          case "class-expression":
            classMembers(mapped.definition);
            break;
          default:
            break;
        }
        return mapped;
      },
      statement: (mapped: Statement, _original: Statement): Statement => {
        switch (mapped.kind) {
          case "export": {
            const source = mapped.declaration.source;
            if (source !== undefined && isNodeVmSpecifier(source.specifier)) {
              everything = true;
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
            if (mapped.async === true) add("installPromiseIntrinsics");
            break;
          case "class":
            classMembers(mapped.definition);
            break;
          case "for-of":
          case "for-of-assignment":
            if (mapped.await === true) add("installPromiseIntrinsics");
            if (mapped.kind === "for-of" && mapped.disposal === "sync")
              add("installDisposableStackIntrinsics");
            if (mapped.kind === "for-of" && mapped.disposal === "async") {
              add("installAsyncDisposableStackIntrinsics");
              add("installPromiseIntrinsics");
            }
            break;
          case "variable":
            if (mapped.disposal === "sync")
              add("installDisposableStackIntrinsics");
            if (mapped.disposal === "async") {
              add("installAsyncDisposableStackIntrinsics");
              add("installPromiseIntrinsics");
            }
            break;
          default:
            break;
        }
        return mapped;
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
  return { addModule, installers, usesDate };
}
