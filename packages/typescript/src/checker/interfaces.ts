import {
  typeParameterCount,
  syntaxHash,
  syntaxKey,
  syntaxKeyMatches,
} from "../syntax/index.ts";
import {
  createKeyIndex,
  hashString,
  type ReadonlyKeyIndex,
  createStringIndex,
} from "@tint/foundation/collections/key-index";
import type {
  Module,
  Statement,
  Expression,
  Span,
  TypeNode,
  TypeParameter,
  PropertySignature,
  IndexSignature,
  ClassDefinition,
  ClassElement,
  Parameter,
  VariableBinding,
} from "../syntax/index.ts";
import {
  realmLibrary,
  type RealmLibraryConstructor,
} from "../binding/realm-library.ts";
import {
  openRealmGlobal,
  openRealmGlobals,
} from "../binding/open-realm-globals.ts";
import type { CViewRegistry } from "./c-views.ts";
import {
  createTypeSystem,
  type Type,
  type TypeSystem,
  type Property,
  type StringIndex,
  unsupportedDynamicContract,
  isNativeTypedArrayKind,
  type DynamicPayloadRejection,
} from "../types/index.ts";
/** Typed arrays without a native representation (currently none; every
 * ECMAScript typed-array kind has a native representation). */
export const realmOnlyTypedArrays: readonly string[] = [];
export function withRealmGlobals(globals: readonly string[]): string[] {
  const result = globals.slice();
  for (const entry of realmLibrary) {
    if (entry === undefined) throw "realm library constructor invariant";
    if (!result.includes(entry.name)) result.push(entry.name);
  }
  for (const entry of openRealmGlobals) {
    if (entry === undefined) throw "open realm global invariant";
    if (!result.includes(entry.name)) result.push(entry.name);
  }
  return result;
}
/** Realm constructors that have an instance representation in the typed checker. */
export function realmConstructorInstance(name: string): string | undefined {
  switch (name) {
    case "Error":
    case "TypeError":
    case "RangeError":
    case "ArrayBuffer":
    case "SharedArrayBuffer":
    case "DataView":
      return name;
    default:
      return isNativeTypedArrayKind(name) || realmOnlyTypedArrays.includes(name)
        ? name
        : undefined;
  }
}

export function realmArrayInstance(name: string, brand: number): Type {
  return {
    kind: "object",
    realmTypedArray: name,
    properties: [{ name: "@@toStringTag", type: brand, readonly: true }],
  };
}
/** Keep library-backed values in the general carrier. String members are
 * resolved from the library at their use site, without creating a record. */
export function realmLibraryType(
  entry: RealmLibraryConstructor,
  constructor: boolean,
): Type {
  const name = constructor ? entry.constructorType : entry.instanceName;
  return {
    kind: "object",
    realmLibrary: entry.name,
    realmConstructor: constructor,
    properties: [{ name: "\0" + name, type: 0, readonly: true }],
  };
}

export interface InterfaceTypes {
  readonly names: ReadonlyKeyIndex<string, number>;
  readonly types: readonly Type[];
  readonly system: TypeSystem;
  readonly annotations: ReadonlyKeyIndex<TypeNode, number>;
  readonly classes: readonly ClassContract[];
}
export interface ClassPrivateMember {
  /** Source private name including '#', e.g. "#count". */
  readonly name: string;
  readonly kind: "field" | "method" | "accessor";
  readonly static: boolean;
  /** Value type for fields and accessors, or method signature for methods. */
  readonly type: number;
  readonly readonly: boolean;
  /** Accessors: getter and/or setter function types (undefined if absent). */
  readonly getter?: number | undefined;
  readonly setter?: number | undefined;
  /** Declaring element (getter if present, else setter for accessors). */
  readonly node: ClassElement;
}
export interface ClassAbstractMember {
  readonly name: string;
  readonly kind: "field" | "method" | "get" | "set";
  readonly owner: string;
  readonly node: ClassElement;
}
export interface ClassContract {
  readonly definition: ClassDefinition;
  readonly arguments: readonly number[];
  readonly instance: number;
  readonly constructor: number;
  readonly prototype: number;
  readonly members: readonly ClassMemberContract[];
  /** Private members declared directly on this class (never part of the public
   * structural instance/prototype/constructor properties). */
  readonly privateMembers?: readonly ClassPrivateMember[];
  /** True for `abstract class` declarations/expressions (TS2511 prevents direct `new`). */
  readonly abstract?: boolean | undefined;
  /** Unimplemented abstract members required of concrete subclasses (TS2515). */
  readonly abstractMembers?: readonly ClassAbstractMember[] | undefined;
  /** The base class's instance type (C2: single inheritance from a typed
   * class). The instance type lists the base's properties first, so a
   * derived layout is a prefix extension; prototype and constructor types
   * hold only the class's own members. */
  readonly base?: number | undefined;
}
/** The hidden prototype (or constructor) property holding an accessor's
 * getter or setter closure. Source names cannot spell it as an identifier. */
export function classAccessorSlot(kind: "get" | "set", name: string): string {
  return "@@" + kind + ":" + name;
}
/** Hidden record slot for a class's private field or method (scoped by declaring class). */
export function classPrivateSlot(classId: number, name: string): string {
  return "@@priv:" + String(classId) + ":" + name;
}
/** Hidden record slot for a class's private getter or setter closure. */
export function classPrivateAccessorSlot(
  classId: number,
  kind: "get" | "set",
  name: string,
): string {
  return "@@priv:" + String(classId) + ":" + kind + ":" + name;
}
/** Hidden instance brand cell proving a class's private methods/accessors were installed. */
export function classPrivateBrandSlot(classId: number): string {
  return "@@priv-brand:" + String(classId);
}
export interface ClassMemberContract {
  readonly node: ClassElement;
  readonly type: number;
  readonly receiver: number;
}
type TypeDeclaration = Statement & {
  readonly kind: "interface" | "type-alias" | "class";
};
function declarationParameters(
  node: TypeDeclaration,
): readonly TypeParameter[] {
  return node.kind === "class"
    ? node.definition.typeParameters
    : (node.typeParameters ?? []);
}
export interface InterfaceError extends Span {
  readonly code:
    | "UNSUPPORTED"
    | "UNKNOWN_TYPE"
    | "DUPLICATE_TYPE"
    | "INVALID_TYPE"
    | "LIMIT";
  readonly message: string;
  readonly preventsFallback?: boolean;
  readonly fallback?: InterfaceFallback;
}
export interface InterfaceFallback {
  readonly capability:
    | "class-decorators"
    | "class-heritage"
    | "class-static-block"
    | "class-private-layout"
    | "class-computed-member"
    | "class-generic-method"
    | "class-auto-accessor"
    | "class-field-inference"
    | "class-method-inference"
    | "class-accessor-contract"
    | "class-type-only-member"
    | "class-implements"
    | "class-initialization"
    | "index-key-layout"
    | "intersection-layout"
    | "indexed-access-layout"
    | "tuple-layout"
    | "tuple-rest"
    | "template-call"
    | "generic-contract"
    | "qualified-type-name"
    | "type-query"
    | "import-type"
    | "type-operator"
    | "this-type"
    | "mapped-type"
    | "type-predicate"
    | "unmodelled-type"
    | "type-limit"
    | "conditional-type"
    | "infer-type"
    | "template-literal-type"
    | "bigint-literal-type"
    | "abstract-constructor-type"
    | "accessor-signature"
    | DynamicPayloadRejection["capability"];
  readonly ownerKind: "class" | "module";
  readonly owner: Span;
}
export type InterfaceResult =
  | { readonly ok: true; readonly value: InterfaceTypes }
  | { readonly ok: false; readonly error: InterfaceError };
/** Phase-two state of one resolution: every non-generic declared type
 * resolved in registration order, before requested annotations,
 * canonicalization and the type system. A later module whose type
 * declarations have the same syntax key restores it instead of resolving
 * them again. Parallel arrays keep the snapshot plain data. */
interface InterfaceSnapshot {
  readonly key: string;
  readonly types: readonly Type[];
  readonly nameKeys: readonly string[];
  readonly nameValues: readonly number[];
  readonly instanceKeys: readonly string[];
  readonly instanceValues: readonly number[];
  readonly redirectIndexes: readonly number[];
  readonly redirectValues: readonly number[];
}
/** Caller-owned reuse of declared-type resolution across modules that share
 * their type declarations (a compiler's eval entries share the image
 * surface). Up to `cachedSnapshots` snapshots, most recent first: one
 * preparation resolves the entry program at several stages of collection
 * helper specialization, so each stage needs its own entry to survive the
 * next entry. Modules with class declarations always resolve afresh. */
export interface InterfaceResolutionCache {
  readonly snapshots: InterfaceSnapshot[];
  hits: number;
  misses: number;
}
const cachedSnapshots = 4;
export function createInterfaceResolutionCache(): InterfaceResolutionCache {
  return { snapshots: [], hits: 0, misses: 0 };
}
/** Resolves declaration contracts; executable bodies and initializers are
 * not checked. `views` makes `View<R>` (a binding record R) a C view type. */
export function resolveInterfaceTypes(
  module: Module,
  requested: readonly TypeNode[] = [],
  cache?: InterfaceResolutionCache,
  views?: CViewRegistry,
): InterfaceResult {
  const annotations = createKeyIndex<TypeNode, number>(syntaxHash);
  const types: Type[] = [
    { kind: "number" },
    { kind: "boolean" },
    { kind: "undefined" },
    { kind: "string" },
    { kind: "Uint32Array" },
    { kind: "void" },
    { kind: "Uint8Array" },
    { kind: "Uint16Array" },
    { kind: "Float64Array" },
    { kind: "null" },
    { kind: "ArrayBuffer" },
    { kind: "TypeError" },
    { kind: "RangeError" },
    { kind: "bigint" },
    { kind: "Error" },
    { kind: "Int8Array" },
    { kind: "Uint8ClampedArray" },
    { kind: "Int16Array" },
    { kind: "Float16Array" },
    { kind: "Int32Array" },
    { kind: "Float32Array" },
    { kind: "BigInt64Array" },
    { kind: "BigUint64Array" },
    { kind: "SharedArrayBuffer" },
    { kind: "DataView" },
  ];
  const literals = createKeyIndex<string | number | boolean, number>(
    (value) => {
      if (typeof value === "string") return hashString(value);
      if (typeof value === "number") return value >>> 0;
      return value ? 1 : 0;
    },
  );
  const primitiveCount = types.length;
  const names = createStringIndex<number>();
  for (let index = 0; index < types.length; index++) {
    const type = types[index];
    if (type === undefined) throw "primitive type invariant";
    names.set(type.kind, index);
  }
  const declarations = createStringIndex<number>(),
    classes: ClassContract[] = [],
    redirects: number[] = [],
    pending = new Set<number>(),
    heritage: { derived: number; base: number; node: Span }[] = [],
    classBases: {
      pairs: readonly { derived: number; base: number }[];
      owner: Span;
    }[] = [],
    implementations: {
      instance: number;
      target: number;
      node: Span;
      owner: Span;
    }[] = [],
    constraints: {
      argument: number;
      bound: number;
      name: string;
      node: Span;
    }[] = [],
    indexedContracts: { type: number; node: Span }[] = [],
    abort = {};
  let error: InterfaceError | undefined,
    depth = 0;
  function fail(
    node: Span,
    code: InterfaceError["code"],
    message: string,
    fallback?: InterfaceFallback,
    preventsFallback?: boolean,
  ): never {
    const diagnostic: InterfaceError =
      fallback !== undefined
        ? preventsFallback === true
          ? {
              start: node.start,
              end: node.end,
              code,
              message,
              fallback,
              preventsFallback: true,
            }
          : { start: node.start, end: node.end, code, message, fallback }
        : preventsFallback === true
          ? {
              start: node.start,
              end: node.end,
              code,
              message,
              preventsFallback: true,
            }
          : { start: node.start, end: node.end, code, message };
    error = diagnostic;
    throw abort;
  }
  function unsupportedContract(
    node: Span,
    capability: InterfaceFallback["capability"],
    message: string,
  ): never {
    return fail(node, "UNSUPPORTED", message, {
      capability,
      ownerKind: "module",
      owner: { start: node.start, end: node.end },
    });
  }
  function add(t: Type, node: Span): number {
    const id = types.length;
    types.push(t);
    if (t.kind === "literal" && !literals.has(t.value))
      literals.set(t.value, id);
    return id;
  }
  // Map and Set references were interned by scanning the whole table per
  // reference. The index catches up with appended types (restores append
  // too) before each lookup and keeps the first id per key, the id the scan
  // returned; only placeholder objects are ever replaced in place.
  const collections = createStringIndex<number>();
  let collectionsIndexed = 0;
  function collectionKey(type: Type): string | undefined {
    if (type.kind === "map")
      return "m" + type.key + "," + type.value + (type.readonly ? "r" : "w");
    if (type.kind === "set")
      return "s" + type.element + (type.readonly ? "r" : "w");
    return undefined;
  }
  function knownCollection(key: string): number {
    while (collectionsIndexed < types.length) {
      const type = types[collectionsIndexed];
      if (type !== undefined) {
        const typeKey = collectionKey(type);
        if (typeKey !== undefined && !collections.has(typeKey))
          collections.set(typeKey, collectionsIndexed);
      }
      collectionsIndexed++;
    }
    return collections.get(key) ?? -1;
  }
  // Type declarations by index: the module's statements, then classes
  // declared directly in the body of a non-generic module-level function,
  // where only module types are in scope. Module instances move top-level
  // classes into their initializer; a body class whose name is not otherwise
  // declared resolves like a module class (scoped resolution of other local
  // classes is not implemented).
  const declarationStatements: Statement[] = [];
  for (const node of module.statements) {
    if (node === undefined) throw "missing module statement";
    declarationStatements.push(node);
  }
  for (const node of module.statements) {
    if (
      node === undefined ||
      node.kind !== "function" ||
      typeParameterCount(node.typeParameters) !== 0
    )
      continue;
    const body = node.body;
    if (body === undefined || body.kind !== "block") continue;
    for (const statement of body.statements)
      if (statement !== undefined && statement.kind === "class")
        declarationStatements.push(statement);
  }
  const classExpressions: (Expression & {
    readonly kind: "class-expression";
  })[] = [];
  const classExpressionAliases = createStringIndex<ClassDefinition>();
  const seenClassExpressions = createKeyIndex<ClassDefinition, boolean>(
    syntaxHash,
  );
  function collectClassExpressionsInBinding(binding: VariableBinding): void {
    if (binding.initializer !== undefined)
      collectClassExpressionsInExpression(binding.initializer);
    if (binding.kind === "object-binding") {
      for (const prop of binding.properties) {
        if (prop === undefined) throw "binding property invariant";
        if (prop.keyExpression !== undefined)
          collectClassExpressionsInExpression(prop.keyExpression);
        collectClassExpressionsInBinding(prop.binding);
      }
      if (binding.rest !== undefined)
        collectClassExpressionsInBinding(binding.rest);
    } else if (binding.kind === "array-binding") {
      for (const el of binding.elements)
        if (el !== undefined) collectClassExpressionsInBinding(el);
      if (binding.rest !== undefined)
        collectClassExpressionsInBinding(binding.rest);
    }
  }
  function collectClassExpressionsInExpression(
    node: Expression | undefined,
  ): void {
    if (node === undefined) return;
    switch (node.kind) {
      case "class-expression": {
        if (!seenClassExpressions.has(node.definition)) {
          seenClassExpressions.set(node.definition, true);
          classExpressions.push(node);
        }
        collectClassExpressionsInExpression(node.definition.heritage);
        for (const el of node.definition.elements) {
          if (el === undefined) throw "class element invariant";
          if (el.kind === "static-block")
            collectClassExpressionsInStatement(el.body);
          else if (el.kind === "field") {
            if (el.computed) collectClassExpressionsInExpression(el.key);
            collectClassExpressionsInExpression(el.initializer);
          } else {
            if (el.computed) collectClassExpressionsInExpression(el.key);
            if (typeParameterCount(el.typeParameters) === 0) {
              for (const p of el.parameters)
                if (p !== undefined)
                  collectClassExpressionsInExpression(p.initializer);
              const elBody = el.body;
              if (elBody !== undefined)
                collectClassExpressionsInStatement(elBody);
            }
          }
        }
        return;
      }
      case "group":
      case "satisfies":
        collectClassExpressionsInExpression(node.expression);
        return;
      case "unary":
        collectClassExpressionsInExpression(node.operand);
        return;
      case "binary":
        collectClassExpressionsInExpression(node.left);
        collectClassExpressionsInExpression(node.right);
        return;
      case "conditional":
        collectClassExpressionsInExpression(node.test);
        collectClassExpressionsInExpression(node.consequent);
        collectClassExpressionsInExpression(node.alternate);
        return;
      case "assignment":
      case "compound":
        collectClassExpressionsInExpression(node.target);
        collectClassExpressionsInExpression(node.value);
        return;
      case "update":
        collectClassExpressionsInExpression(node.target);
        return;
      case "call":
      case "new":
        collectClassExpressionsInExpression(node.callee);
        for (const arg of node.arguments)
          collectClassExpressionsInExpression(arg);
        return;
      case "member":
        collectClassExpressionsInExpression(node.object);
        return;
      case "index":
        collectClassExpressionsInExpression(node.object);
        collectClassExpressionsInExpression(node.index);
        return;
      case "private-in":
        collectClassExpressionsInExpression(node.object);
        return;
      case "array":
        for (const el of node.elements) collectClassExpressionsInExpression(el);
        return;
      case "object":
        for (const prop of node.properties) {
          if (prop === undefined) throw "object property invariant";
          if (prop.kind !== "spread")
            collectClassExpressionsInExpression(prop.keyExpression);
          collectClassExpressionsInExpression(prop.value);
        }
        return;
      case "spread":
        collectClassExpressionsInExpression(node.value);
        return;
      case "template-expression":
        for (const sub of node.substitutions)
          collectClassExpressionsInExpression(sub);
        return;
      case "tagged-template":
        collectClassExpressionsInExpression(node.tag);
        collectClassExpressionsInExpression(node.template);
        return;
      case "arrow": {
        if (typeParameterCount(node.typeParameters) !== 0) return;
        for (const p of node.parameters)
          if (p !== undefined)
            collectClassExpressionsInExpression(p.initializer);
        const body = node.body;
        if (body.kind === "block") collectClassExpressionsInStatement(body);
        else collectClassExpressionsInExpression(body);
        return;
      }
      case "function-expression":
        if (typeParameterCount(node.typeParameters) !== 0) return;
        for (const p of node.parameters)
          if (p !== undefined)
            collectClassExpressionsInExpression(p.initializer);
        collectClassExpressionsInStatement(node.body);
        return;
      default:
        return;
    }
  }
  function collectClassExpressionsInStatement(
    node: Statement | undefined,
  ): void {
    if (node === undefined) return;
    switch (node.kind) {
      case "block":
        for (const s of node.statements) collectClassExpressionsInStatement(s);
        return;
      case "expression":
        collectClassExpressionsInExpression(node.expression);
        return;
      case "variable":
        for (const d of node.declarations) {
          if (d === undefined) throw "variable declaration invariant";
          if (
            node.mode === "const" &&
            d.kind !== "object-binding" &&
            d.kind !== "array-binding" &&
            d.initializer !== undefined
          ) {
            let init = d.initializer;
            while (init.kind === "group") init = init.expression;
            if (
              init.kind === "class-expression" &&
              !classExpressionAliases.has(d.name)
            )
              classExpressionAliases.set(d.name, init.definition);
          }
          collectClassExpressionsInBinding(d);
        }
        return;
      case "return":
        collectClassExpressionsInExpression(node.expression);
        return;
      case "throw":
        collectClassExpressionsInExpression(node.expression);
        return;
      case "if":
        collectClassExpressionsInExpression(node.test);
        collectClassExpressionsInStatement(node.consequent);
        collectClassExpressionsInStatement(node.alternate);
        return;
      case "while":
      case "do-while":
        collectClassExpressionsInExpression(node.test);
        collectClassExpressionsInStatement(node.body);
        return;
      case "for":
        collectClassExpressionsInStatement(node.initializer);
        collectClassExpressionsInExpression(node.test);
        collectClassExpressionsInExpression(node.update);
        collectClassExpressionsInStatement(node.body);
        return;
      case "for-of":
      case "for-in":
        collectClassExpressionsInBinding(node.binding);
        collectClassExpressionsInExpression(node.iterable);
        collectClassExpressionsInStatement(node.body);
        return;
      case "for-of-assignment":
      case "for-in-assignment":
        collectClassExpressionsInExpression(node.target);
        collectClassExpressionsInExpression(node.iterable);
        collectClassExpressionsInStatement(node.body);
        return;
      case "switch":
        collectClassExpressionsInExpression(node.expression);
        for (const c of node.clauses) {
          if (c === undefined) throw "switch clause invariant";
          collectClassExpressionsInExpression(c.test);
          for (const s of c.statements) collectClassExpressionsInStatement(s);
        }
        return;
      case "try":
        collectClassExpressionsInStatement(node.body);
        if (node.handler !== undefined)
          collectClassExpressionsInStatement(node.handler.body);
        collectClassExpressionsInStatement(node.finalizer);
        return;
      case "label":
        collectClassExpressionsInStatement(node.body);
        return;
      case "function":
        if (typeParameterCount(node.typeParameters) !== 0) return;
        for (const p of node.parameters)
          if (p !== undefined)
            collectClassExpressionsInExpression(p.initializer);
        collectClassExpressionsInStatement(node.body);
        return;
      case "class":
        if (typeParameterCount(node.definition.typeParameters) !== 0) return;
        collectClassExpressionsInExpression(node.definition.heritage);
        for (const el of node.definition.elements) {
          if (el === undefined) throw "class element invariant";
          if (el.kind === "static-block")
            collectClassExpressionsInStatement(el.body);
          else if (el.kind === "field") {
            if (el.computed) collectClassExpressionsInExpression(el.key);
            collectClassExpressionsInExpression(el.initializer);
          } else {
            if (el.computed) collectClassExpressionsInExpression(el.key);
            if (typeParameterCount(el.typeParameters) === 0) {
              for (const p of el.parameters)
                if (p !== undefined)
                  collectClassExpressionsInExpression(p.initializer);
              const elBody = el.body;
              if (elBody !== undefined)
                collectClassExpressionsInStatement(elBody);
            }
          }
        }
        return;
      default:
        return;
    }
  }
  for (const node of module.statements)
    collectClassExpressionsInStatement(node);
  const expressionContracts = createKeyIndex<ClassDefinition, ClassContract>(
    syntaxHash,
  );
  const resolvingExpressions = createKeyIndex<ClassDefinition, number>(
    syntaxHash,
  );
  // Inner name stack and span-scoped inner names for named class expressions:
  // visible only inside the class expression's own body (never leaks outside).
  const innerClassNames: {
    readonly name: string;
    readonly instance: number;
  }[] = [];
  const scopedClassNames: {
    readonly name: string;
    readonly instance: number;
    readonly start: number;
    readonly end: number;
  }[] = [];
  const instances = createStringIndex<number>();
  let parameters = createStringIndex<number>();
  let currentThisType: number | undefined = undefined;
  const scopedThisTypes: {
    readonly instance: number | undefined;
    readonly start: number;
    readonly end: number;
  }[] = [];
  const classThisElements = new Map<
    number,
    readonly { readonly name: string; readonly element: ClassElement }[]
  >();
  const interfaceThisProperties = new Map<
    number,
    readonly PropertySignature[]
  >();
  function typeContainsThis(node: TypeNode | undefined): boolean {
    if (node === undefined) return false;
    switch (node.kind) {
      case "this-type":
        return true;
      case "literal":
      case "bigint-literal":
        return false;
      case "named":
      case "qualified-name":
      case "type-query":
      case "import-type":
        return (
          node.arguments !== undefined && node.arguments.some(typeContainsThis)
        );
      case "group":
      case "type-operator":
        return typeContainsThis(node.type);
      case "array":
        return typeContainsThis(node.element);
      case "tuple":
        return node.elements.some(typeContainsThis);
      case "union":
      case "intersection":
        return node.members.some(typeContainsThis);
      case "indexed-access":
        return typeContainsThis(node.object) || typeContainsThis(node.index);
      case "template-literal":
        return node.types.some(typeContainsThis);
      case "conditional":
        return (
          typeContainsThis(node.check) ||
          typeContainsThis(node.extendsType) ||
          typeContainsThis(node.trueType) ||
          typeContainsThis(node.falseType)
        );
      case "infer":
        return typeContainsThis(node.constraint);
      case "mapped":
        return (
          typeContainsThis(node.constraint) ||
          typeContainsThis(node.nameType) ||
          typeContainsThis(node.type)
        );
      case "type-predicate":
        return node.parameter === "this" || typeContainsThis(node.type);
      case "object": {
        const idxSigs = node.indexSignatures;
        return (
          typeContainsThis(node.call) ||
          typeContainsThis(node.construct) ||
          (idxSigs !== undefined &&
            idxSigs.some(
              (idxSig) =>
                idxSig !== undefined &&
                (typeContainsThis(idxSig.keyType) ||
                  typeContainsThis(idxSig.valueType)),
            )) ||
          node.properties.some(
            (p) => p !== undefined && typeContainsThis(p.type),
          )
        );
      }
      case "function":
        return (
          typeContainsThis(node.returnType) ||
          typeContainsThis(node.receiver) ||
          typeContainsThis(node.instancePredicate) ||
          node.parameters.some(
            (p) => p !== undefined && typeContainsThis(p.type),
          )
        );
    }
  }
  function elementContainsThis(element: ClassElement): boolean {
    if (element.kind === "static-block") return false;
    if (element.kind === "field") return typeContainsThis(element.type);
    return (
      typeContainsThis(element.returnType) ||
      element.parameters.some(
        (p) => p !== undefined && typeContainsThis(p.type),
      )
    );
  }
  /** Whether a body class's statement or inner name is already declared. */
  function bodyClassCollides(node: TypeDeclaration): boolean {
    if (names.has(node.name) || declarations.has(node.name)) return true;
    if (node.kind !== "class") return false;
    const inner = node.definition.name;
    if (inner === undefined || inner === node.name) return false;
    return (inner !== "Error" && names.has(inner)) || declarations.has(inner);
  }
  function lookupDeclaration(name: string): TypeDeclaration | undefined {
    const index = declarations.get(name);
    if (index === undefined) return undefined;
    const node = declarationStatements[index];
    if (node === undefined) throw "type declaration invariant";
    if (
      node.kind === "interface" ||
      node.kind === "type-alias" ||
      node.kind === "class"
    )
      return node;
    throw "type declaration invariant";
  }
  /** `View<R>` for a binding record R: the nominal C view of R. */
  const viewTypes = createStringIndex<number>();
  function viewType(node: Span, args: readonly TypeNode[]): number {
    const record = args[0],
      registry = views;
    let key: string | undefined;
    if (
      registry !== undefined &&
      args.length === 1 &&
      record !== undefined &&
      record.kind === "named"
    ) {
      const nested = record.arguments;
      if (nested === undefined || nested.length === 0)
        key = registry.records.get(record.name);
    }
    if (key === undefined)
      fail(node, "INVALID_TYPE", "View takes one C binding record interface");
    const known = viewTypes.get(key);
    if (known !== undefined) return known;
    const id = add({ kind: "Uint8Array", view: key }, node);
    viewTypes.set(key, id);
    return id;
  }
  function defaultArguments(
    name: string,
    node: Span,
    formals: readonly TypeParameter[],
    args: readonly number[],
  ): readonly number[] {
    const supplied: number[] = [];
    const outer = parameters;
    parameters = createStringIndex<number>();
    try {
      for (const formal of formals) {
        if (formal === undefined) throw "type parameter invariant";
        parameters.set(formal.name, -2);
      }
      for (let i = 0; i < formals.length; i++) {
        const formal = formals[i];
        if (formal === undefined) throw "type parameter invariant";
        const explicit = args[i];
        const defaultType = formal.defaultType;
        let argument: number;
        if (explicit !== undefined) argument = explicit;
        else {
          if (defaultType === undefined)
            fail(
              node,
              "INVALID_TYPE",
              "incorrect type argument count for " + name,
            );
          argument = resolve(defaultType);
        }
        supplied.push(argument);
        parameters.set(formal.name, argument);
      }
      return supplied;
    } finally {
      parameters = outer;
    }
  }
  function named(
    name: string,
    node: Span,
    args: readonly number[] = [],
  ): number {
    if (args.length === 0) {
      for (let i = innerClassNames.length - 1; i >= 0; i--) {
        const entry = innerClassNames[i];
        if (entry !== undefined && entry.name === name) return entry.instance;
      }
      let best:
        | {
            readonly instance: number;
            readonly width: number;
          }
        | undefined;
      for (const entry of scopedClassNames) {
        if (
          entry !== undefined &&
          entry.name === name &&
          node.start >= entry.start &&
          node.end <= entry.end
        ) {
          const width = entry.end - entry.start;
          if (best === undefined || width < best.width)
            best = { instance: entry.instance, width };
        }
      }
      if (best !== undefined) return best.instance;
    }
    const parameter = parameters.get(name);
    if (parameter !== undefined) {
      if (parameter === -2)
        fail(
          node,
          "INVALID_TYPE",
          "type parameter default may only reference earlier parameters: " +
            name,
        );
      if (parameter < 0)
        fail(
          node,
          "INVALID_TYPE",
          "static member cannot reference class type parameter: " + name,
        );
      if (args.length !== 0)
        fail(node, "INVALID_TYPE", "type parameter does not accept arguments");
      return parameter;
    }
    if (!declarations.has(name) && !names.has(name)) {
      const entry = realmLibrary.find(
        (candidate) =>
          candidate !== undefined &&
          (candidate.constructorType === name ||
            candidate.instanceName === name),
      );
      if (
        entry !== undefined &&
        args.length === 0 &&
        (name === entry.constructorType ||
          realmConstructorInstance(entry.name) === undefined) &&
        (name === entry.constructorType ||
          (name !== "Array" && name !== "Map" && name !== "Set"))
      ) {
        const id = add(
          realmLibraryType(entry, name === entry.constructorType),
          node,
        );
        names.set(name, id);
        return id;
      }
      const open = openRealmGlobal(name);
      if (open !== undefined && open.typeName === true) {
        const id = add({ kind: "dynamic-result" }, node);
        names.set(name, id);
        return id;
      }
      if (name === "object") {
        const id = add({ kind: "dynamic-result", nonPrimitive: true }, node);
        names.set(name, id);
        return id;
      }
      if (name === "symbol") {
        const id = add({ kind: "dynamic-result", symbolPrimitive: true }, node);
        names.set(name, id);
        return id;
      }
      if (
        name === "ArrayBufferView" ||
        name === "WeakKey" ||
        name === "PropertyDescriptor"
      ) {
        return add({ kind: "dynamic-result" }, node);
      }
    }
    if (name === "ArrayBufferLike" && !declarations.has(name)) {
      if (args.length !== 0)
        fail(node, "INVALID_TYPE", "ArrayBufferLike takes no type arguments");
      const ab = names.get("ArrayBuffer"),
        sab = names.get("SharedArrayBuffer");
      if (ab === undefined || sab === undefined)
        throw "buffer primitive invariant";
      return add({ kind: "union", members: [ab, sab] }, node);
    }
    if (name === "DataView" && !declarations.has(name)) {
      if (args.length > 1)
        fail(
          node,
          "INVALID_TYPE",
          "DataView accepts at most one type argument",
        );
      const dv = names.get("DataView");
      if (dv === undefined) throw "DataView primitive invariant";
      return dv;
    }
    if (
      isNativeTypedArrayKind(name) &&
      !declarations.has(name) &&
      args.length === 1
    ) {
      const ta = names.get(name);
      if (ta === undefined) throw "typed-array primitive invariant";
      return ta;
    }
    if (
      (name === "Array" || name === "ReadonlyArray") &&
      !declarations.has(name)
    ) {
      const element = args[0];
      if (args.length !== 1 || element === undefined)
        fail(node, "INVALID_TYPE", "Array requires one element type");
      return add(
        { kind: "array", element, readonly: name === "ReadonlyArray" },
        node,
      );
    }
    if (
      (name === "Iterable" || name === "AsyncIterable") &&
      !declarations.has(name)
    ) {
      const element = args[0];
      if (args.length !== 1 || element === undefined)
        fail(node, "INVALID_TYPE", name + " requires one element type");
      return add(
        {
          kind: "object",
          properties: [],
          realmRecord: true,
          iteratorElement: element,
        },
        node,
      );
    }
    if (name === "Promise" && !declarations.has(name)) {
      const resolved = args[0];
      if (args.length !== 1 || resolved === undefined)
        fail(node, "INVALID_TYPE", "Promise requires one value type");
      return add(
        {
          kind: "object",
          realmLibrary: "Promise",
          realmConstructor: false,
          promiseValue: resolved,
          properties: [{ name: "\0Promise", type: 0, readonly: true }],
        },
        node,
      );
    }
    if (name === "PromiseLike" && !declarations.has(name)) {
      const resolved = args[0];
      if (args.length !== 1 || resolved === undefined)
        fail(node, "INVALID_TYPE", "PromiseLike requires one value type");
      return add(
        {
          kind: "object",
          properties: [],
          realmRecord: true,
          promiseValue: resolved,
        },
        node,
      );
    }
    if (name === "Awaited" && !declarations.has(name)) {
      const target = args[0];
      if (args.length !== 1 || target === undefined)
        fail(node, "INVALID_TYPE", "Awaited requires one type argument");
      function unwrap(id: number, depth: number): number {
        if (depth > 16) return id;
        const current = types[id];
        if (current === undefined) return id;
        if (current.kind === "object" && current.promiseValue !== undefined)
          return unwrap(current.promiseValue, depth + 1);
        if (current.kind === "union") {
          const members: number[] = [];
          for (const member of current.members) {
            if (member === undefined) continue;
            const unwrapped = unwrap(member, depth + 1);
            if (!members.includes(unwrapped)) members.push(unwrapped);
          }
          const first = members[0];
          if (members.length === 1 && first !== undefined) return first;
          return add({ kind: "union", members }, node);
        }
        return id;
      }
      return unwrap(target, 0);
    }
    if ((name === "Map" || name === "ReadonlyMap") && !declarations.has(name)) {
      const key = args[0],
        value = args[1];
      if (args.length !== 2 || key === undefined || value === undefined)
        fail(node, "INVALID_TYPE", "Map requires key and value types");
      const readonly = name === "ReadonlyMap";
      const known = knownCollection(
        "m" + key + "," + value + (readonly ? "r" : "w"),
      );
      return known >= 0
        ? known
        : add({ kind: "map", key, value, readonly }, node);
    }
    if ((name === "Set" || name === "ReadonlySet") && !declarations.has(name)) {
      const element = args[0];
      if (args.length !== 1 || element === undefined)
        fail(node, "INVALID_TYPE", "Set requires one element type");
      const readonly = name === "ReadonlySet";
      const known = knownCollection("s" + element + (readonly ? "r" : "w"));
      return known >= 0 ? known : add({ kind: "set", element, readonly }, node);
    }
    const declaration = lookupDeclaration(name);
    if (name === "Record" && declaration === undefined) {
      const key = args[0],
        value = args[1];
      if (args.length !== 2 || key === undefined || value === undefined)
        fail(node, "INVALID_TYPE", "Record requires key and value types");
      return recordType(key, value, node);
    }
    // Linked classes have distinct outer and inner names, but one instance type.
    if (declaration?.kind === "class") name = declaration.name;
    if (declaration === undefined) {
      if (args.length === 0) {
        const known = names.get(name);
        if (known !== undefined) return known;
        if (name === "unknown" || name === "never") {
          const id = add(
            name === "unknown" ? { kind: "unknown" } : { kind: "never" },
            node,
          );
          names.set(name, id);
          return id;
        }
        if (name === "$tint_dynamic") {
          const id = add({ kind: "dynamic-result" }, node);
          names.set(name, id);
          return id;
        }
        if (realmOnlyTypedArrays.includes(name)) {
          const brand = add({ kind: "literal", value: name }, node);
          const id = add(realmArrayInstance(name, brand), node);
          names.set(name, id);
          return id;
        }
        if (name === "TemplateStringsArray")
          unsupportedContract(
            node,
            "template-call",
            "template strings require the realm template-site object",
          );
        fail(node, "UNKNOWN_TYPE", "unknown type: " + name, {
          capability: "unmodelled-type",
          ownerKind: "module",
          owner: { start: node.start, end: node.end },
        });
      }
      if (
        names.has(name) ||
        name === "unknown" ||
        name === "never" ||
        realmOnlyTypedArrays.includes(name) ||
        name === "TemplateStringsArray"
      )
        fail(node, "INVALID_TYPE", "incorrect type argument count for " + name);
      fail(
        node,
        "UNKNOWN_TYPE",
        "unsupported library type " +
          name +
          (args.length === 1 ? "<T>" : "<...>"),
        {
          capability: "unmodelled-type",
          ownerKind: "module",
          owner: { start: node.start, end: node.end },
        },
      );
    }
    const formals = declarationParameters(declaration);
    const effectiveArgs =
      args.length < formals.length
        ? defaultArguments(name, node, formals, args)
        : args;
    if (effectiveArgs.length !== formals.length)
      fail(node, "INVALID_TYPE", "incorrect type argument count for " + name);
    const generic = formals.length > 0;
    let key = name + ":";
    for (let index = 0; index < effectiveArgs.length; index++) {
      const argument = effectiveArgs[index];
      if (argument === undefined) throw "type argument invariant";
      if (index > 0) key += ",";
      key += String(argument);
    }
    const known = generic ? instances.get(key) : names.get(name);
    if (known !== undefined) return known;
    const resolvedDeclaration = declaration;
    const reserved = add(
      { kind: "object", properties: [] },
      resolvedDeclaration,
    );
    if (generic) instances.set(key, reserved);
    else names.set(name, reserved);
    pending.add(reserved);
    const outer = parameters;
    const outerThis = currentThisType;
    parameters = createStringIndex<number>();
    currentThisType = undefined;
    for (let i = 0; i < formals.length; i++) {
      const formal = formals[i],
        argument = effectiveArgs[i];
      if (formal === undefined || argument === undefined)
        throw "type argument invariant";
      parameters.set(formal.name, argument);
    }
    let id: number;
    try {
      // Resolve the bounds with all arguments in scope. Defer assignability
      // until recursive objects and aliases have their final type IDs.
      for (let i = 0; i < formals.length; i++) {
        const formal = formals[i],
          argument = effectiveArgs[i];
        if (formal === undefined || argument === undefined)
          throw "type argument invariant";
        const constraint = formal.constraint;
        if (constraint !== undefined)
          constraints.push({
            argument,
            bound: resolve(constraint),
            name: formal.name,
            node,
          });
      }
      if (resolvedDeclaration.kind === "class") {
        id = classType(resolvedDeclaration.definition, reserved, effectiveArgs);
      } else if (resolvedDeclaration.kind === "type-alias") {
        id = resolve(resolvedDeclaration.type);
      } else {
        currentThisType = reserved;
        id = object(
          resolvedDeclaration.properties,
          resolvedDeclaration,
          resolvedDeclaration.bases,
          resolvedDeclaration.call,
          resolvedDeclaration.construct,
          resolvedDeclaration.indexSignatures,
          true,
          reserved,
        );
      }
    } finally {
      parameters = outer;
      currentThisType = outerThis;
    }
    if (id === reserved)
      fail(resolvedDeclaration, "INVALID_TYPE", "unproductive recursive alias");
    redirects[reserved] = id;
    pending.delete(reserved);
    if (generic) instances.set(key, id);
    else names.set(name, id);
    return id;
  }
  function classType(
    definition: ClassDefinition,
    instance: number,
    args: readonly number[],
  ): number {
    function unsupportedClass(
      node: Span,
      capability: InterfaceFallback["capability"],
      message: string,
    ): never {
      return fail(node, "UNSUPPORTED", message, {
        capability,
        ownerKind: "class",
        owner: { start: definition.start, end: definition.end },
      });
    }
    /** The widened primitive type of an unannotated field's literal
     * initializer. The slot stays open: this only selects its representation,
     * and the typed path declines any write it cannot prove to match. */
    function inferredFieldType(
      member: ClassElement & { readonly kind: "field" },
    ): number {
      let initializer = member.initializer;
      while (initializer?.kind === "group")
        initializer = initializer.expression;
      if (
        initializer?.kind === "unary" &&
        (initializer.operator === "+" || initializer.operator === "-") &&
        initializer.operand.kind === "number"
      )
        initializer = initializer.operand;
      const kind = initializer?.kind;
      const inferred =
        kind === "number" || kind === "string" || kind === "boolean"
          ? names.get(kind)
          : undefined;
      if (inferred === undefined || member.ambient !== undefined)
        unsupportedClass(
          member,
          "class-field-inference",
          "class field initializer does not have a supported inferred representation",
        );
      return inferred;
    }
    if (
      (definition.decorators?.length ?? 0) !== 0 ||
      definition.elements.some(
        (element) =>
          element.kind !== "static-block" &&
          (element.decorators?.length ?? 0) !== 0,
      )
    )
      unsupportedClass(
        definition,
        "class-decorators",
        "typed decorators require dynamic class replacement contracts",
      );
    const base =
      definition.heritage === undefined ? undefined : baseClass(definition);
    const typeOnly = definition.typeOnlyMembers?.[0];
    if (typeOnly !== undefined)
      unsupportedClass(
        typeOnly,
        "class-type-only-member",
        "class overload signatures, index signatures and optional methods are not typed yet",
      );
    for (const target of definition.implements ?? []) {
      if (target === undefined) throw "class implements invariant";
      implementations.push({
        instance,
        target: resolve(target),
        node: target,
        owner: definition,
      });
    }
    const constructor = add({ kind: "object", properties: [] }, definition);
    const prototype = add({ kind: "object", properties: [] }, definition);
    const constructorProperty: Property = {
      name: "constructor",
      type: constructor,
      readonly: false,
    };
    // An instance's structural contract must not acquire the class's static side
    // through constructor. The general inherited Function surface is separate.
    const fields: Property[] = [],
      // Base instance properties not yet overridden, by name.
      inherited = new Set<string>(),
      prototypeFields: Property[] = [constructorProperty],
      statics: Property[] = [
        { name: "prototype", type: prototype, readonly: true },
      ],
      members: ClassMemberContract[] = [],
      privateMembers: ClassPrivateMember[] = [],
      abstractMembers: ClassAbstractMember[] = [];
    // Accessor names with an own getter/setter (prefixed "static "
    // for the constructor side).
    const getters = new Set<string>(),
      setters = new Set<string>();
    let construct: number | undefined;
    // Base prototype methods/accessors and inherited statics, which own
    // members may override.
    const baseMethods = new Set<string>(),
      baseGetters = new Set<string>(),
      baseSetters = new Set<string>(),
      baseAccessors = new Set<string>(),
      inheritedStatics = new Set<string>(),
      baseStaticGetters = new Set<string>(),
      baseStaticSetters = new Set<string>(),
      baseStaticAccessors = new Set<string>();
    const className = definition.name ?? "";
    function fulfillAbstract(
      memberName: string,
      kind: "field" | "method" | "get" | "set",
    ): void {
      for (let i = abstractMembers.length - 1; i >= 0; i--) {
        const entry = abstractMembers[i];
        if (
          entry !== undefined &&
          entry.name === memberName &&
          entry.kind === kind
        ) {
          abstractMembers.splice(i, 1);
        }
      }
    }
    function recordAbstract(
      memberName: string,
      kind: "field" | "method" | "get" | "set",
      node: ClassElement,
    ): void {
      fulfillAbstract(memberName, kind);
      abstractMembers.push({
        name: memberName,
        kind,
        owner: className,
        node,
      });
    }
    if (base !== undefined) {
      if (base.abstractMembers !== undefined) {
        for (const am of base.abstractMembers) {
          if (am !== undefined) abstractMembers.push(am);
        }
      }
      const baseInstance = types[canonical(base.instance)],
        basePrototype = types[canonical(base.prototype)],
        baseConstructor = types[canonical(base.constructor)];
      if (
        baseInstance?.kind !== "object" ||
        basePrototype?.kind !== "object" ||
        baseConstructor?.kind !== "object"
      )
        throw "base class contract invariant";
      // Walk the full base chain for prototype/constructor accessor slots
      // (a middle base class only keeps its own slots on its prototype/constructor).
      let cursor: ClassContract | undefined = base;
      while (cursor !== undefined) {
        if (cursor.abstractMembers !== undefined) {
          for (const am of cursor.abstractMembers) {
            if (am === undefined) continue;
            if (am.kind === "method") baseMethods.add(am.name);
            else if (am.kind === "get") {
              baseGetters.add(am.name);
              baseAccessors.add(am.name);
            } else if (am.kind === "set") {
              baseSetters.add(am.name);
              baseAccessors.add(am.name);
            }
          }
        }
        const cursorProto = types[canonical(cursor.prototype)],
          cursorCtor = types[canonical(cursor.constructor)];
        if (cursorProto?.kind === "object") {
          for (const property of cursorProto.properties) {
            if (property === undefined) throw "base prototype invariant";
            if (property.name.startsWith("@@get:")) {
              const accName = property.name.slice(6);
              baseGetters.add(accName);
              baseAccessors.add(accName);
            } else if (property.name.startsWith("@@set:")) {
              const accName = property.name.slice(6);
              baseSetters.add(accName);
              baseAccessors.add(accName);
            } else if (property.name !== "constructor") {
              baseMethods.add(property.name);
            }
          }
        }
        if (cursorCtor?.kind === "object") {
          for (const property of cursorCtor.properties) {
            if (property === undefined) throw "base constructor invariant";
            if (property.name.startsWith("@@get:")) {
              const accName = property.name.slice(6);
              baseStaticGetters.add(accName);
              baseStaticAccessors.add(accName);
            } else if (property.name.startsWith("@@set:")) {
              const accName = property.name.slice(6);
              baseStaticSetters.add(accName);
              baseStaticAccessors.add(accName);
            }
          }
        }
        const nextBase: number | undefined = cursor.base;
        cursor =
          nextBase === undefined
            ? undefined
            : classes.find((c) => c !== undefined && c.instance === nextBase);
      }
      for (const property of baseConstructor.properties) {
        if (property === undefined) throw "base constructor invariant";
        if (property.name === "prototype" || property.name.startsWith("@@"))
          continue;
        let propType = property.type;
        const propFn = types[canonical(propType)];
        if (
          propFn?.kind === "function" &&
          propFn.receiver === base.constructor
        ) {
          propType = rebindReceiver(propType, constructor, definition);
        }
        statics.push({
          name: property.name,
          type: propType,
          readonly: property.readonly,
        });
        inheritedStatics.add(property.name);
      }
      for (const property of baseInstance.properties) {
        if (property === undefined) throw "base instance invariant";
        fields.push(property);
        inherited.add(property.name);
      }
    }
    // Under ES2022 useDefineForClassFields, constructor parameter properties
    // are defined before own declared fields (and after inherited base fields).
    let parameterPropertyIndex = fields.length;
    const ownThisElements: {
      readonly name: string;
      readonly element: ClassElement;
    }[] = [];
    if (base !== undefined) {
      const baseThis =
        classThisElements.get(canonical(base.instance)) ??
        classThisElements.get(base.instance);
      if (baseThis !== undefined && baseThis.length > 0) {
        const savedThis = currentThisType;
        currentThisType = instance;
        try {
          for (const entry of baseThis) {
            if (entry === undefined) continue;
            ownThisElements.push(entry);
            const el = entry.element;
            if (el.kind === "static-block") continue;
            let reResolved: number | undefined;
            if (el.kind === "field" && el.type !== undefined) {
              reResolved = resolve(el.type);
              if (el.optional === true && canonical(reResolved) !== 2)
                reResolved = add(
                  { kind: "union", members: [reResolved, 2] },
                  el,
                );
            } else if (el.kind === "method" && el.returnType !== undefined) {
              reResolved = methodSignature(
                signature(el.parameters, resolve(el.returnType), instance, el),
                el,
              );
            } else if (el.kind === "get" && el.returnType !== undefined) {
              reResolved = resolve(el.returnType);
            }
            if (reResolved !== undefined) {
              for (let idx = 0; idx < fields.length; idx++) {
                const existing = fields[idx];
                if (existing !== undefined && existing.name === entry.name) {
                  fields[idx] = { ...existing, type: reResolved };
                }
              }
            }
          }
        } finally {
          currentThisType = savedThis;
        }
      }
    }
    for (const member of definition.elements) {
      if (member === undefined) throw "class member invariant";
      if (member.kind === "static-block") {
        scopedThisTypes.push({
          instance: undefined,
          start: member.start,
          end: member.end,
        });
        members.push({
          node: member,
          type: signature([], 5, constructor, member),
          receiver: constructor,
        });
        continue;
      }
      scopedThisTypes.push({
        instance: member.static ? undefined : instance,
        start: member.start,
        end: member.end,
      });
      if (member.ambient === "abstract") {
        if (definition.abstract !== true)
          fail(
            member,
            "INVALID_TYPE",
            "Abstract members can only appear within an abstract class.",
            undefined,
            true,
          );
        if (member.static)
          fail(
            member,
            "INVALID_TYPE",
            "Static modifier cannot be used with abstract modifier.",
            undefined,
            true,
          );
        if (member.private)
          fail(
            member,
            "INVALID_TYPE",
            "Private identifiers cannot be abstract.",
            undefined,
            true,
          );
      } else if (member.ambient === "declare" && member.kind !== "field") {
        fail(
          member,
          "INVALID_TYPE",
          "'declare' modifier is only allowed on class fields.",
          undefined,
          true,
        );
      }
      if (member.private) {
        const key = member.key;
        if (member.computed || key.kind !== "string")
          unsupportedClass(
            member,
            "class-computed-member",
            "private class member requires a private identifier",
          );
        const name = key.value,
          isStatic = member.static;
        const receiver = isStatic ? constructor : instance;
        const outer = parameters;
        const outerMemberThis = currentThisType;
        currentThisType = isStatic ? undefined : instance;
        if (isStatic) {
          parameters = createStringIndex<number>();
          for (const parameter of definition.typeParameters) {
            if (parameter === undefined) throw "class parameter invariant";
            parameters.set(parameter.name, -1);
          }
        }
        try {
          if (
            member.kind !== "field" &&
            typeParameterCount(member.typeParameters)
          )
            unsupportedClass(
              member,
              "class-generic-method",
              "generic class methods require specialization",
            );
          if (member.kind === "field") {
            if (member.accessor)
              unsupportedClass(
                member,
                "class-auto-accessor",
                "typed auto-accessors require private storage and accessor lowering",
              );
            const annotation = member.type;
            let fieldType =
              annotation === undefined
                ? inferredFieldType(member)
                : resolve(annotation);
            if (member.optional === true && canonical(fieldType) !== 2)
              fieldType = add(
                { kind: "union", members: [fieldType, 2] },
                member,
              );
            privateMembers.push({
              name,
              kind: "field",
              static: isStatic,
              type: fieldType,
              readonly: member.readonly === true,
              node: member,
            });
            members.push({ node: member, type: fieldType, receiver });
          } else if (member.kind === "method") {
            const result = member.returnType;
            if (result === undefined)
              unsupportedClass(
                member,
                "class-method-inference",
                "class method return requires annotation until body inference is available",
              );
            const fnType = methodSignature(
              signature(member.parameters, resolve(result), receiver, member),
              member,
            );
            privateMembers.push({
              name,
              kind: "method",
              static: isStatic,
              type: fnType,
              readonly: true,
              node: member,
            });
            members.push({ node: member, type: fnType, receiver });
          } else {
            const getter = member.kind === "get";
            const annotation = getter
              ? member.returnType
              : member.parameters[0]?.type;
            if (annotation === undefined)
              unsupportedClass(
                member,
                "class-accessor-contract",
                "class accessors require a value type annotation",
              );
            const value = resolve(annotation);
            const fnType = getter
              ? signature([], value, receiver, member)
              : signature(member.parameters, 5, receiver, member);
            let existingIndex = -1;
            for (let i = 0; i < privateMembers.length; i++) {
              const entry = privateMembers[i];
              if (
                entry !== undefined &&
                entry.name === name &&
                entry.static === isStatic
              )
                existingIndex = i;
            }
            if (existingIndex >= 0) {
              const existing = privateMembers[existingIndex];
              if (
                existing === undefined ||
                existing.kind !== "accessor" ||
                (getter
                  ? existing.getter !== undefined
                  : existing.setter !== undefined)
              )
                fail(
                  member,
                  "INVALID_TYPE",
                  "duplicate private member: " + name,
                );
              if (canonical(existing.type) !== canonical(value))
                unsupportedClass(
                  member,
                  "class-accessor-contract",
                  "class getters and setters of different types are not typed yet",
                );
              privateMembers[existingIndex] = {
                name,
                kind: "accessor",
                static: isStatic,
                type: existing.type,
                readonly: false,
                getter: getter ? fnType : existing.getter,
                setter: getter ? existing.setter : fnType,
                node: getter ? member : existing.node,
              };
            } else {
              privateMembers.push({
                name,
                kind: "accessor",
                static: isStatic,
                type: value,
                readonly: getter,
                ...(getter ? { getter: fnType } : { setter: fnType }),
                node: member,
              });
            }
            members.push({ node: member, type: fnType, receiver });
          }
        } finally {
          parameters = outer;
          currentThisType = outerMemberThis;
        }
        continue;
      }
      const key = member.key;
      if (member.computed || (key.kind !== "string" && key.kind !== "number"))
        unsupportedClass(
          member,
          "class-computed-member",
          "computed class member contracts require key evaluation",
        );
      const name = key.kind === "string" ? key.value : String(key.value),
        isStatic = member.static;
      const receiver = isStatic ? constructor : instance;
      const properties = isStatic ? statics : fields;
      const outer = parameters;
      const outerMemberThis = currentThisType;
      currentThisType = isStatic ? undefined : instance;
      if (!isStatic && name !== "constructor") {
        for (let idx = ownThisElements.length - 1; idx >= 0; idx--) {
          if (ownThisElements[idx]?.name === name)
            ownThisElements.splice(idx, 1);
        }
        if (elementContainsThis(member))
          ownThisElements.push({ name, element: member });
      }
      if (isStatic) {
        parameters = createStringIndex<number>();
        // Keep forbidden class parameters visible rather than falling through to
        // an unrelated outer declaration with the same name. Type IDs are nonnegative.
        for (const parameter of definition.typeParameters) {
          if (parameter === undefined) throw "class parameter invariant";
          parameters.set(parameter.name, -1);
        }
      }
      let type: number;
      if (member.kind !== "field" && typeParameterCount(member.typeParameters))
        unsupportedClass(
          member,
          "class-generic-method",
          "generic class methods require specialization",
        );
      if (member.kind === "field") {
        if (member.accessor)
          unsupportedClass(
            member,
            "class-auto-accessor",
            "typed auto-accessors require private storage and accessor lowering",
          );
        const annotation = member.type;
        type =
          annotation === undefined
            ? inferredFieldType(member)
            : resolve(annotation);
        // `x?: T` is defined as undefined at construction: always present,
        // with a value that may be undefined.
        if (member.optional === true && canonical(type) !== 2)
          type = add({ kind: "union", members: [type, 2] }, member);
      } else if (member.kind === "method") {
        if (!isStatic && name === "constructor") {
          if (member.ambient !== undefined)
            fail(
              member,
              "INVALID_TYPE",
              "Constructor cannot be abstract or ambient.",
              undefined,
              true,
            );
          if (construct !== undefined)
            fail(member, "INVALID_TYPE", "duplicate class constructor");
          construct = signature(member.parameters, instance, undefined, member);
          for (const param of member.parameters) {
            if (param === undefined || param.kind === "pattern-parameter")
              continue;
            const propName = param.parameterProperty;
            if (propName === undefined) continue;
            const annotation = param.type;
            if (annotation === undefined)
              unsupportedClass(
                param,
                "class-field-inference",
                "class field requires annotation until initializer inference is available",
              );
            let fieldType = resolve(annotation);
            if (param.optional === true && canonical(fieldType) !== 2)
              fieldType = add(
                { kind: "union", members: [fieldType, 2] },
                param,
              );
            const fieldProp: Property = {
              name: propName,
              type: fieldType,
              readonly: param.parameterReadonly === true,
            };
            if (inherited.has(propName)) {
              if (baseAccessors.has(propName) || baseMethods.has(propName))
                unsupportedClass(
                  param,
                  "class-heritage",
                  "a typed class member must override a base member of the same kind: " +
                    propName,
                );
              for (const existing of fields)
                if (
                  existing !== undefined &&
                  existing.name === propName &&
                  canonical(existing.type) !== canonical(fieldType)
                )
                  unsupportedClass(
                    param,
                    "class-heritage",
                    "a typed class may redeclare a base field only with its type: " +
                      propName,
                  );
              inherited.delete(propName);
              for (let idx = 0; idx < fields.length; idx++)
                if (fields[idx]?.name === propName) fields[idx] = fieldProp;
            } else {
              if (fields.some((existing) => existing?.name === propName))
                fail(
                  param,
                  "INVALID_TYPE",
                  "duplicate class property: " + propName,
                );
              fields.splice(parameterPropertyIndex, 0, fieldProp);
              parameterPropertyIndex++;
            }
            fulfillAbstract(propName, "field");
          }
          members.push({ node: member, type: construct, receiver: instance });
          parameters = outer;
          currentThisType = outerMemberThis;
          continue;
        }
        const result = member.returnType;
        if (result === undefined)
          unsupportedClass(
            member,
            "class-method-inference",
            "class method return requires annotation until body inference is available",
          );
        type = methodSignature(
          signature(member.parameters, resolve(result), receiver, member),
          member,
        );
      } else {
        // An accessor pair is one property of the instance (or constructor),
        // whose getter and setter agree on its type, plus hidden slots on
        // the prototype (or constructor) holding the two closures.
        const getter = member.kind === "get";
        const annotation = getter
          ? member.returnType
          : member.parameters[0]?.type;
        if (annotation === undefined)
          unsupportedClass(
            member,
            "class-accessor-contract",
            "class accessors require a value type annotation",
          );
        const value = resolve(annotation);
        type = getter
          ? signature([], value, receiver, member)
          : signature(member.parameters, 5, receiver, member);
        parameters = outer;
        currentThisType = outerMemberThis;
        let index = -1;
        for (let position = 0; position < properties.length; position++)
          if (properties[position]?.name === name) index = position;
        const key = (isStatic ? "static " : "") + name,
          same = getter ? getters : setters,
          other = getter ? setters : getters,
          inheritedSet = isStatic ? inheritedStatics : inherited,
          baseAcc = isStatic ? baseStaticAccessors : baseAccessors;
        if (index >= 0) {
          const existing = properties[index];
          if (existing === undefined) throw "class accessor invariant";
          if (same.has(key))
            fail(member, "INVALID_TYPE", "duplicate class property: " + name);
          if (!other.has(key)) {
            if (!inheritedSet.has(name))
              fail(member, "INVALID_TYPE", "duplicate class property: " + name);
            if (!baseAcc.has(name))
              unsupportedClass(
                member,
                "class-heritage",
                "a typed class member must override a base member of the same kind: " +
                  name,
              );
          }
          if (canonical(existing.type) !== canonical(value))
            unsupportedClass(
              member,
              "class-accessor-contract",
              "class getters and setters of different types are not typed yet",
            );
          const hasSetter = !getter || setters.has(key);
          properties[index] = {
            name,
            type: existing.type,
            readonly: !hasSetter,
          };
        } else properties.push({ name, type: value, readonly: getter });
        same.add(key);
        if (member.ambient === "abstract") {
          recordAbstract(name, member.kind, member);
        } else {
          const slot: Property = {
            name: classAccessorSlot(getter ? "get" : "set", name),
            type,
            readonly: false,
          };
          if (isStatic) statics.push(slot);
          else prototypeFields.push(slot);
          members.push({ node: member, type, receiver });
          if (!isStatic) fulfillAbstract(name, member.kind);
        }
        continue;
      }
      parameters = outer;
      currentThisType = outerMemberThis;
      const property: Property = {
        name,
        type,
        readonly: member.kind === "field" && member.readonly === true,
      };
      if (!isStatic && inherited.has(name)) {
        // An override keeps the base's position (the derived layout is a
        // prefix extension); it must replace a member of the same kind.
        if (
          baseAccessors.has(name) ||
          (member.kind === "method") !== baseMethods.has(name)
        )
          unsupportedClass(
            member,
            "class-heritage",
            "a typed class member must override a base member of the same kind: " +
              name,
          );
        // A redeclared field keeps the base's storage, so it keeps its type.
        if (member.kind === "field")
          for (const field of fields)
            if (
              field !== undefined &&
              field.name === name &&
              canonical(field.type) !== canonical(type)
            )
              unsupportedClass(
                member,
                "class-heritage",
                "a typed class may redeclare a base field only with its type: " +
                  name,
              );
        inherited.delete(name);
        for (let index = 0; index < fields.length; index++)
          if (fields[index]?.name === name) fields[index] = property;
        if (member.ambient === "abstract") {
          recordAbstract(name, member.kind, member);
        } else {
          if (member.kind === "method") prototypeFields.push(property);
          members.push({ node: member, type, receiver });
          fulfillAbstract(name, member.kind);
        }
        continue;
      }
      if (isStatic && inheritedStatics.has(name)) {
        if (baseStaticAccessors.has(name))
          unsupportedClass(
            member,
            "class-heritage",
            "a typed class member must override a base member of the same kind: " +
              name,
          );
        inheritedStatics.delete(name);
        for (let index = 0; index < statics.length; index++)
          if (statics[index]?.name === name) statics[index] = property;
        members.push({ node: member, type, receiver });
        continue;
      }
      if (properties.some((property) => property.name === name))
        fail(member, "INVALID_TYPE", "duplicate class property: " + name);
      properties.push(property);
      if (member.ambient === "abstract") {
        recordAbstract(name, member.kind, member);
      } else {
        if (!isStatic && member.kind === "method")
          prototypeFields.push(property);
        members.push({ node: member, type, receiver });
        if (!isStatic) fulfillAbstract(name, member.kind);
      }
    }
    if (definition.abstract !== true && abstractMembers.length > 0) {
      const missing = abstractMembers[0];
      if (missing !== undefined)
        fail(
          definition,
          "INVALID_TYPE",
          "Non-abstract class '" +
            className +
            "' does not implement inherited abstract member '" +
            missing.name +
            "' from class '" +
            missing.owner +
            "'.",
          undefined,
          true,
        );
    }
    // An own accessor descriptor in ECMAScript shadows the entire base
    // descriptor rather than merging get/set across prototypes: an own setter
    // without an own getter makes reads yield undefined, and an own getter
    // without an own setter over a writable base accessor makes writes throw.
    for (const key of setters)
      if (!getters.has(key))
        unsupportedClass(
          definition,
          "class-accessor-contract",
          "class setters without a getter are not typed yet: " + key,
        );
    for (const key of getters) {
      const baseHasSetter = key.startsWith("static ")
        ? baseStaticSetters.has(key.slice(7))
        : baseSetters.has(key);
      if (baseHasSetter && !setters.has(key))
        unsupportedClass(
          definition,
          "class-accessor-contract",
          "partial override of a writable base accessor is not typed yet: " +
            key,
        );
    }
    if (construct === undefined)
      construct =
        base === undefined
          ? signature([], instance, undefined, definition)
          : inheritedConstruct(base, instance, definition);
    const hasStaticPrivate = privateMembers.some(
      (entry) => entry !== undefined && entry.static,
    );
    const hasInstancePrivate = privateMembers.some(
      (entry) => entry !== undefined && !entry.static,
    );
    const instancePrivateBrands: number[] = [];
    if (base !== undefined) {
      const baseInst = types[canonical(base.instance)];
      if (baseInst?.kind === "object" && baseInst.privateBrands !== undefined)
        for (const brand of baseInst.privateBrands)
          if (brand !== undefined) instancePrivateBrands.push(brand);
    }
    if (hasInstancePrivate) instancePrivateBrands.push(instance);
    const constructorPrivateBrands: number[] = [];
    if (base !== undefined) {
      const baseCtor = types[canonical(base.constructor)];
      if (baseCtor?.kind === "object" && baseCtor.privateBrands !== undefined)
        for (const brand of baseCtor.privateBrands)
          if (brand !== undefined) constructorPrivateBrands.push(brand);
    }
    if (hasStaticPrivate) constructorPrivateBrands.push(constructor);
    types[constructor] = {
      kind: "object",
      properties: statics,
      construct,
      ...(constructorPrivateBrands.length === 0
        ? {}
        : { privateBrands: constructorPrivateBrands }),
    };
    types[prototype] = { kind: "object", properties: prototypeFields };
    classes.push({
      definition,
      arguments: args,
      instance,
      constructor,
      prototype,
      members,
      ...(privateMembers.length === 0 ? {} : { privateMembers }),
      ...(definition.abstract === true ? { abstract: true } : {}),
      ...(abstractMembers.length === 0 ? {} : { abstractMembers }),
      base: base === undefined ? undefined : base.instance,
    });
    const id = add(
      {
        kind: "object",
        properties: fields,
        ...(instancePrivateBrands.length === 0
          ? {}
          : { privateBrands: instancePrivateBrands }),
      },
      definition,
    );
    if (ownThisElements.length !== 0) {
      classThisElements.set(id, ownThisElements);
      classThisElements.set(instance, ownThisElements);
    }
    if (base !== undefined) {
      // Overrides must relate to the members they replace (TypeScript's
      // TS2415/TS2416). Methods relate bivariantly, as method syntax does,
      // without their receivers (each requires its own class's instance).
      const baseInstance = types[canonical(base.instance)];
      if (baseInstance?.kind !== "object")
        throw "base class contract invariant";
      const pairs: { derived: number; base: number }[] = [];
      for (const inheritedProperty of baseInstance.properties) {
        if (inheritedProperty === undefined) throw "base instance invariant";
        for (const property of fields) {
          if (property === undefined) throw "class property invariant";
          if (
            property.name !== inheritedProperty.name ||
            property.type === inheritedProperty.type
          )
            continue;
          const method = baseMethods.has(property.name);
          pairs.push({
            derived: method
              ? receiverFree(property.type, definition)
              : property.type,
            base: method
              ? receiverFree(inheritedProperty.type, definition)
              : inheritedProperty.type,
          });
        }
      }
      classBases.push({ pairs, owner: definition });
    }
    return id;
  }
  /** Rebinds a function type's receiver (e.g., an inherited static method on a derived constructor). */
  function rebindReceiver(id: number, receiver: number, node: Span): number {
    const declared = types[canonical(id)];
    if (
      declared?.kind !== "function" ||
      declared.instancePredicate !== undefined
    )
      return id;
    const parameters = declared.parameters,
      result = declared.result,
      minimum = declared.minimumArguments,
      isMethod = declared.method === true;
    let copy: Type = isMethod
      ? { kind: "function", parameters, result, receiver, method: true }
      : { kind: "function", parameters, result, receiver };
    if (minimum !== undefined && declared.rest === true)
      copy = isMethod
        ? {
            kind: "function",
            parameters,
            minimumArguments: minimum,
            rest: true,
            result,
            receiver,
            method: true,
          }
        : {
            kind: "function",
            parameters,
            minimumArguments: minimum,
            rest: true,
            result,
            receiver,
          };
    else if (minimum !== undefined)
      copy = isMethod
        ? {
            kind: "function",
            parameters,
            minimumArguments: minimum,
            result,
            receiver,
            method: true,
          }
        : {
            kind: "function",
            parameters,
            minimumArguments: minimum,
            result,
            receiver,
          };
    else if (declared.rest === true)
      copy = isMethod
        ? {
            kind: "function",
            parameters,
            rest: true,
            result,
            receiver,
            method: true,
          }
        : {
            kind: "function",
            parameters,
            rest: true,
            result,
            receiver,
          };
    return add(copy, node);
  }
  /** A method type as method syntax relates it: without its receiver. */
  function receiverFree(id: number, node: Span): number {
    const declared = types[canonical(id)];
    if (
      declared?.kind !== "function" ||
      declared.instancePredicate !== undefined
    )
      return id;
    const parameters = declared.parameters,
      result = declared.result,
      minimum = declared.minimumArguments;
    let copy: Type = { kind: "function", parameters, result, method: true };
    if (minimum !== undefined && declared.rest === true)
      copy = {
        kind: "function",
        parameters,
        minimumArguments: minimum,
        rest: true,
        result,
        method: true,
      };
    else if (minimum !== undefined)
      copy = {
        kind: "function",
        parameters,
        minimumArguments: minimum,
        result,
        method: true,
      };
    else if (declared.rest === true)
      copy = { kind: "function", parameters, rest: true, result, method: true };
    return add(copy, node);
  }
  function resolveClassExpression(definition: ClassDefinition): ClassContract {
    const existing = expressionContracts.get(definition);
    if (existing !== undefined) return existing;
    if (typeParameterCount(definition.typeParameters) !== 0)
      fail(
        definition,
        "UNSUPPORTED",
        "generic class expressions require specialization",
        {
          capability: "generic-contract",
          ownerKind: "class",
          owner: { start: definition.start, end: definition.end },
        },
      );
    const active = resolvingExpressions.get(definition);
    if (active !== undefined)
      fail(
        definition,
        "UNSUPPORTED",
        "a class cannot extend itself or a class that extends it",
        {
          capability: "class-heritage",
          ownerKind: "class",
          owner: { start: definition.start, end: definition.end },
        },
      );
    const reserved = add({ kind: "object", properties: [] }, definition);
    resolvingExpressions.set(definition, reserved);
    pending.add(reserved);
    const innerName = definition.name;
    if (innerName !== undefined)
      innerClassNames.push({ name: innerName, instance: reserved });
    let id: number;
    try {
      id = classType(definition, reserved, []);
    } finally {
      if (innerName !== undefined) innerClassNames.pop();
      pending.delete(reserved);
    }
    redirects[reserved] = id;
    if (innerName !== undefined)
      scopedClassNames.push({
        name: innerName,
        instance: id,
        start: definition.start,
        end: definition.end,
      });
    const contract = classes.find((c) => c?.definition === definition);
    if (contract === undefined) throw "class expression contract invariant";
    expressionContracts.set(definition, contract);
    return contract;
  }
  /** The base class a class definition extends: a non-generic typed class
   * named by its heritage clause. */
  function baseClass(definition: ClassDefinition): ClassContract {
    let target = definition.heritage;
    while (target !== undefined && target.kind === "group")
      target = target.expression;
    const declaration =
      target !== undefined && target.kind === "identifier"
        ? lookupDeclaration(target.name)
        : undefined;
    const alias =
      declaration === undefined &&
      target !== undefined &&
      target.kind === "identifier"
        ? classExpressionAliases.get(target.name)
        : undefined;
    if (
      alias !== undefined &&
      alias.typeParameters.length === 0 &&
      definition.typeParameters.length === 0 &&
      (definition.heritageTypeArguments?.length ?? 0) === 0
    )
      return resolveClassExpression(alias);
    if (
      target === undefined ||
      target.kind !== "identifier" ||
      declaration?.kind !== "class" ||
      declaration.definition.typeParameters.length !== 0 ||
      definition.typeParameters.length !== 0 ||
      (definition.heritageTypeArguments?.length ?? 0) !== 0
    )
      return fail(
        definition,
        "UNSUPPORTED",
        "typed classes extend a non-generic typed class by name",
        {
          capability: "class-heritage",
          ownerKind: "class",
          owner: { start: definition.start, end: definition.end },
        },
      );
    const instance = canonical(named(target.name, target));
    for (const contract of classes) {
      if (contract === undefined) throw "class contract invariant";
      if (canonical(contract.instance) === instance) return contract;
    }
    return fail(
      definition,
      "UNSUPPORTED",
      "a class cannot extend itself or a class that extends it",
      {
        capability: "class-heritage",
        ownerKind: "class",
        owner: { start: definition.start, end: definition.end },
      },
    );
  }
  /** A derived class without a constructor constructs through its base's
   * signature (an implicit \`constructor(...args) { super(...args); }\`). */
  function inheritedConstruct(
    base: ClassContract,
    instance: number,
    node: Span,
  ): number {
    const constructorType = types[canonical(base.constructor)];
    const construct =
      constructorType?.kind === "object"
        ? constructorType.construct
        : undefined;
    const declared =
      construct === undefined ? undefined : types[canonical(construct)];
    if (declared?.kind !== "function") throw "base construct invariant";
    return add({ ...declared, result: instance }, node);
  }
  /** A method-syntax member's function type (see the function type's
   * `method`). */
  function methodSignature(id: number, node: Span): number {
    const declared = types[canonical(id)];
    if (declared?.kind !== "function" || declared.method === true) return id;
    return add({ ...declared, method: true }, node);
  }
  function signature(
    parameters: readonly Parameter[],
    result: number,
    receiver: number | undefined,
    node: Span,
    instancePredicate?: number,
  ): number {
    let minimumArguments = 0,
      seenOptional = false,
      rest = false;
    const parameterTypes = parameters.map((p, i): number => {
      const annotation = p.type;
      if (annotation === undefined)
        return fail(
          p,
          "INVALID_TYPE",
          "function type parameter requires annotation",
        );
      if (p.rest) {
        let target = annotation;
        while (target.kind === "group") target = target.type;
        if (target.kind === "tuple")
          unsupportedContract(
            target,
            "tuple-rest",
            "tuple-typed rest parameters are not implemented on the typed path",
          );
      }
      const value = resolve(annotation);
      if (p.rest) {
        const array = types[canonical(value)];
        if (array?.kind !== "array" || array.realmArray === true)
          fail(p, "INVALID_TYPE", "rest parameter requires an array type");
        rest = true;
        return value;
      }
      if (p.optional || p.initializer !== undefined) {
        if (p.optional) seenOptional = true;
        const absent = add({ kind: "undefined" }, p);
        return add({ kind: "union", members: [value, absent] }, p);
      }
      if (seenOptional)
        fail(
          p,
          "INVALID_TYPE",
          "required parameter cannot follow an optional parameter",
        );
      minimumArguments = i + 1;
      return value;
    });
    return add(
      {
        kind: "function",
        parameters: parameterTypes,
        minimumArguments,
        ...(rest ? { rest: true } : {}),
        result,
        ...(instancePredicate === undefined ? {} : { instancePredicate }),
        ...(receiver === undefined ? {} : { receiver }),
      },
      node,
    );
  }
  function indexedObject(type: Type, node: Span): number {
    const id = add(type, node);
    if (type.kind === "object") {
      const index = type.stringIndex;
      if (index !== undefined) {
        indexedContracts.push({ type: id, node });
        if (index.type !== 2)
          add({ kind: "union", members: [index.type, 2] }, node);
      }
    }
    return id;
  }
  function recordType(key: number, value: number, node: Span): number {
    const resolvedKey = types[canonical(key)];
    const properties: Property[] = [];
    if (resolvedKey?.kind === "string") {
      return indexedObject(
        {
          kind: "object",
          properties,
          stringIndex: { type: value, readonly: false, origin: "record" },
        },
        node,
      );
    }
    if (
      resolvedKey !== undefined &&
      resolvedKey.kind === "dynamic-result" &&
      resolvedKey.symbolPrimitive === true
    ) {
      return add({ kind: "dynamic-result", nonPrimitive: true }, node);
    }
    if (resolvedKey !== undefined && resolvedKey.kind === "union") {
      let hasSymbolOrString = false;
      let allPropertyKeys = true;
      for (const memberId of resolvedKey.members) {
        if (memberId === undefined) throw "Record key invariant";
        const member = types[canonical(memberId)];
        if (
          member !== undefined &&
          member.kind === "dynamic-result" &&
          member.symbolPrimitive === true
        ) {
          hasSymbolOrString = true;
        } else if (member !== undefined && member.kind === "string") {
          hasSymbolOrString = true;
        } else if (!(
          member !== undefined &&
          member.kind === "literal" &&
          typeof member.value === "string"
        )) {
          allPropertyKeys = false;
          break;
        }
      }
      if (hasSymbolOrString && allPropertyKeys)
        return add({ kind: "dynamic-result", nonPrimitive: true }, node);
    }
    const seen = new Set<string>();
    function collect(id: number): void {
      const member = types[canonical(id)];
      if (member?.kind === "never") return;
      if (member?.kind === "union") {
        for (const item of member.members) {
          if (item === undefined) throw "Record key invariant";
          collect(item);
        }
        return;
      }
      if (member?.kind !== "literal")
        unsupportedContract(
          node,
          "index-key-layout",
          "Record keys require string or finite string literal types",
        );
      const name = member.value;
      if (typeof name !== "string")
        unsupportedContract(
          node,
          "index-key-layout",
          "Record keys require string or finite string literal types",
        );
      if (seen.has(name)) return;
      seen.add(name);
      properties.push({ name, type: value, readonly: false });
    }
    collect(key);
    return add({ kind: "object", properties }, node);
  }
  function object(
    properties: readonly PropertySignature[],
    node: Span,
    bases: readonly TypeNode[] = [],
    callSyntax: TypeNode | undefined = undefined,
    constructSyntax: TypeNode | undefined = undefined,
    indexSyntaxes: readonly IndexSignature[] | undefined = undefined,
    interfaceDeclaration: boolean = false,
    interfaceThisType: number | undefined = undefined,
  ): number {
    const fields: Property[] = [],
      baseIds: number[] = [],
      own = new Set<string>(),
      accessorGetters = new Set<string>(),
      accessorSetters = new Set<string>(),
      thisProps: PropertySignature[] = [];
    let callSignature: number | undefined,
      constructSignature: number | undefined,
      stringIndex: StringIndex | undefined;
    for (const base of bases) {
      if (base === undefined) throw "missing interface base";
      const id = canonical(resolve(base)),
        type = types[id];
      if (pending.has(id))
        fail(base, "INVALID_TYPE", "cyclic interface inheritance");
      if (type?.kind !== "object")
        fail(
          base,
          "INVALID_TYPE",
          "interface base requires an object contract",
        );
      baseIds.push(id);
      if (callSignature === undefined) callSignature = type.call;
      if (constructSignature === undefined) constructSignature = type.construct;
      const inherited = type.stringIndex;
      const previous = stringIndex;
      if (inherited !== undefined) {
        if (
          previous !== undefined &&
          (canonical(previous.type) !== canonical(inherited.type) ||
            previous.readonly !== inherited.readonly)
        )
          fail(
            base,
            "INVALID_TYPE",
            "incompatible inherited string index signatures",
          );
        stringIndex = inherited;
      }
      const baseThis = interfaceThisProperties.get(id);
      for (const field of type.properties) {
        if (field === undefined) throw "missing inherited property";
        if (!fields.some((p) => p !== undefined && p.name === field.name)) {
          const polyProp =
            interfaceThisType !== undefined && baseThis !== undefined
              ? baseThis.find((p) => p !== undefined && p.name === field.name)
              : undefined;
          if (polyProp !== undefined) {
            thisProps.push(polyProp);
            const savedThis = currentThisType;
            currentThisType = interfaceThisType;
            try {
              fields.push({
                ...field,
                type:
                  polyProp.method === true
                    ? methodSignature(resolve(polyProp.type), polyProp)
                    : resolve(polyProp.type),
              });
            } finally {
              currentThisType = savedThis;
            }
          } else fields.push({ ...field });
        }
      }
    }
    for (const p of properties) {
      if (p === undefined) throw "missing property signature";
      if (p.accessor !== undefined) {
        const isGetter = p.accessor === "get";
        const same = isGetter ? accessorGetters : accessorSetters;
        const other = isGetter ? accessorSetters : accessorGetters;
        if (same.has(p.name) || (own.has(p.name) && !other.has(p.name)))
          fail(p, "INVALID_TYPE", "duplicate property: " + p.name);
        same.add(p.name);
        own.add(p.name);
        const resolvedType = resolve(p.type);
        const existingIndex = fields.findIndex(
          (f) => f !== undefined && f.name === p.name,
        );
        if (other.has(p.name) && existingIndex >= 0) {
          const existing = fields[existingIndex];
          if (existing === undefined) throw "accessor property invariant";
          if (canonical(existing.type) !== canonical(resolvedType))
            unsupportedContract(
              p,
              "accessor-signature",
              "object type getters and setters of different types are not typed yet",
            );
          fields[existingIndex] = { ...existing, readonly: false };
        } else {
          const field: Property = {
            name: p.hasInstanceSymbol === true ? "@@hasInstance" : p.name,
            ...(p.hasInstanceSymbol === true
              ? { hasInstanceSymbol: true }
              : {}),
            type: resolvedType,
            readonly: isGetter,
          };
          if (existingIndex < 0) fields.push(field);
          else fields[existingIndex] = field;
        }
        if (interfaceThisType !== undefined && typeContainsThis(p.type))
          thisProps.push(p);
        continue;
      }
      if (own.has(p.name))
        fail(p, "INVALID_TYPE", "duplicate property: " + p.name);
      own.add(p.name);
      if (interfaceThisType !== undefined) {
        for (let idx = thisProps.length - 1; idx >= 0; idx--) {
          if (thisProps[idx]?.name === p.name) thisProps.splice(idx, 1);
        }
        if (typeContainsThis(p.type)) thisProps.push(p);
      }
      const field: Property = {
          name: p.hasInstanceSymbol === true ? "@@hasInstance" : p.name,
          ...(p.hasInstanceSymbol === true ? { hasInstanceSymbol: true } : {}),
          type:
            p.method === true
              ? methodSignature(resolve(p.type), p)
              : resolve(p.type),
          readonly: p.readonly,
          ...(p.optional ? { optional: true } : {}),
        },
        index = fields.findIndex((f) => f !== undefined && f.name === p.name);
      // Keep the exact write contract separate from the read union. The finite
      // type graph must contain a contract capable of representing absence.
      if (p.optional && field.type !== 2)
        add({ kind: "union", members: [field.type, 2] }, p);
      if (index < 0) fields.push(field);
      else fields[index] = field;
    }
    for (const setterName of accessorSetters) {
      if (!accessorGetters.has(setterName))
        unsupportedContract(
          node,
          "accessor-signature",
          "setter-only signatures are not typed yet: " + setterName,
        );
    }
    if (callSyntax !== undefined) callSignature = resolve(callSyntax);
    if (constructSyntax !== undefined)
      constructSignature = resolve(constructSyntax);
    if (indexSyntaxes !== undefined && indexSyntaxes.length > 0) {
      if (indexSyntaxes.length > 1) {
        const extra = indexSyntaxes[1] ?? indexSyntaxes[0] ?? node;
        unsupportedContract(
          extra,
          "index-key-layout",
          "multiple index signatures are not implemented on the typed path",
        );
      }
      const signature = indexSyntaxes[0];
      if (signature !== undefined) {
        if (canonical(resolve(signature.keyType)) !== 3)
          unsupportedContract(
            signature,
            "index-key-layout",
            "only string index signatures are implemented",
          );
        stringIndex = {
          type: resolve(signature.valueType),
          readonly: signature.readonly,
          origin: "signature",
        };
      }
    }
    const index = stringIndex;
    const id = indexedObject(
      {
        kind: "object",
        properties: fields,
        ...(interfaceDeclaration ? { interfaceDeclaration: true } : {}),
        ...(index === undefined ? {} : { stringIndex: index }),
        ...(callSignature === undefined ? {} : { call: callSignature }),
        ...(constructSignature === undefined
          ? {}
          : { construct: constructSignature }),
      },
      node,
    );
    if (thisProps.length !== 0) interfaceThisProperties.set(id, thisProps);
    for (const base of baseIds) {
      if (base === undefined) throw "missing resolved base";
      heritage.push({ derived: id, base, node });
    }
    return id;
  }
  /** Expansion steps of the current intersection type expression: the
   * budget bounds one expression's distribution over unions, not the
   * program (a linked program checks every module's types at once). */
  let intersectionSteps = 0;
  function intersect(
    left: number,
    right: number,
    node: Span,
    level: number = 0,
  ): number {
    if (level === 0) intersectionSteps = 0;
    if (level >= 64 || ++intersectionSteps > 4096)
      fail(node, "LIMIT", "intersection expansion limit exceeded", {
        capability: "type-limit",
        ownerKind: "module",
        owner: { start: node.start, end: node.end },
      });
    left = canonical(left);
    right = canonical(right);
    if (pending.has(left) || pending.has(right))
      unsupportedContract(
        node,
        "intersection-layout",
        "recursive intersection operand is not yet resolved",
      );
    if (left === right) return left;
    const a = types[left],
      b = types[right];
    if (a?.kind === "union" || b?.kind === "union") {
      const members: number[] = [];
      const aa = a?.kind === "union" ? a.members : [left],
        bb = b?.kind === "union" ? b.members : [right];
      for (const x of aa)
        for (const y of bb) {
          if (x === undefined || y === undefined)
            throw "missing intersection operand";
          if (members.length >= 4096)
            fail(node, "LIMIT", "intersection expansion limit exceeded", {
              capability: "type-limit",
              ownerKind: "module",
              owner: { start: node.start, end: node.end },
            });
          const id = intersect(x, y, node, level + 1);
          if (types[id]?.kind !== "never" && !members.includes(id))
            members.push(id);
        }
      if (members.length === 0) return add({ kind: "never" }, node);
      const first = members[0];
      if (members.length === 1 && first !== undefined) return first;
      return add({ kind: "union", members }, node);
    }
    if (a?.kind === "unknown") return right;
    if (b?.kind === "unknown") return left;
    if (a?.kind === "never" || b?.kind === "never")
      return add({ kind: "never" }, node);
    if (a?.kind === "literal" && b?.kind === "literal")
      return a.value === b.value ? left : add({ kind: "never" }, node);
    if (a?.kind === "literal" && b?.kind === typeof a.value) return left;
    if (b?.kind === "literal" && a?.kind === typeof b.value) return right;
    if (a?.kind === "dynamic-result" || b?.kind === "dynamic-result")
      return add({ kind: "dynamic-result" }, node);
    if (
      ((a?.kind === "Error" ||
        a?.kind === "TypeError" ||
        a?.kind === "RangeError" ||
        a?.kind === "function") &&
        b?.kind === "object") ||
      ((b?.kind === "Error" ||
        b?.kind === "TypeError" ||
        b?.kind === "RangeError" ||
        b?.kind === "function") &&
        a?.kind === "object")
    )
      return add({ kind: "dynamic-result" }, node);
    if (a?.kind !== "object" || b?.kind !== "object")
      unsupportedContract(
        node,
        "intersection-layout",
        "intersection requires structural object operands",
      );
    const properties: Property[] = [];
    for (const p of a.properties) {
      if (p === undefined) throw "missing intersection property";
      properties.push({ ...p });
    }
    for (const field of b.properties) {
      if (field === undefined) throw "missing intersection property";
      const index = properties.findIndex(
          (p) => p !== undefined && p.name === field.name,
        ),
        existing = properties[index];
      if (existing === undefined) properties.push({ ...field });
      else {
        const fieldType = intersect(existing.type, field.type, node, level + 1);
        const optional = existing.optional === true && field.optional === true;
        if (!optional && types[fieldType]?.kind === "never") return fieldType;
        properties[index] = {
          ...existing,
          type: fieldType,
          readonly: existing.readonly && field.readonly,
          optional,
        };
      }
    }
    const leftCall = a.call,
      rightCall = b.call,
      leftConstruct = a.construct,
      rightConstruct = b.construct;
    if (
      (leftCall !== undefined &&
        rightCall !== undefined &&
        canonical(leftCall) !== canonical(rightCall)) ||
      (leftConstruct !== undefined &&
        rightConstruct !== undefined &&
        canonical(leftConstruct) !== canonical(rightConstruct))
    )
      unsupportedContract(
        node,
        "intersection-layout",
        "intersections with multiple signatures require overload support",
      );
    const callSignature = leftCall ?? rightCall,
      constructSignature = leftConstruct ?? rightConstruct;
    const aIndex = a.stringIndex,
      bIndex = b.stringIndex;
    const index: StringIndex | undefined =
      aIndex === undefined
        ? bIndex
        : bIndex === undefined
          ? aIndex
          : {
              type: intersect(aIndex.type, bIndex.type, node, level + 1),
              readonly: aIndex.readonly && bIndex.readonly,
              origin:
                aIndex.origin === "signature" || bIndex.origin === "signature"
                  ? "signature"
                  : "record",
            };
    return indexedObject(
      {
        kind: "object",
        properties,
        ...(index === undefined ? {} : { stringIndex: index }),
        ...(a.interfaceDeclaration === true || b.interfaceDeclaration === true
          ? { interfaceDeclaration: true }
          : {}),
        ...(callSignature === undefined ? {} : { call: callSignature }),
        ...(constructSignature === undefined
          ? {}
          : { construct: constructSignature }),
      },
      node,
    );
  }
  function indexed(
    objectId: number,
    indexId: number,
    node: Span,
    level: number = 0,
  ): number {
    if (level > 64)
      fail(node, "LIMIT", "indexed access nesting limit exceeded", {
        capability: "type-limit",
        ownerKind: "module",
        owner: { start: node.start, end: node.end },
      });
    objectId = canonical(objectId);
    indexId = canonical(indexId);
    if (pending.has(objectId) || pending.has(indexId))
      unsupportedContract(
        node,
        "indexed-access-layout",
        "recursive indexed access operand is not yet resolved",
      );
    const objectType = types[objectId],
      indexType = types[indexId];
    if (objectType?.kind === "union" || indexType?.kind === "union") {
      const members: number[] = [];
      const objects =
        objectType?.kind === "union" ? objectType.members : [objectId];
      const indices =
        indexType?.kind === "union" ? indexType.members : [indexId];
      for (const object of objects)
        for (const index of indices) {
          if (object === undefined || index === undefined)
            throw "missing indexed operand";
          const result = indexed(object, index, node, level + 1);
          if (!members.includes(result)) members.push(result);
        }
      const first = members[0];
      if (first === undefined)
        fail(node, "INVALID_TYPE", "empty indexed access union");
      return members.length === 1
        ? first
        : add({ kind: "union", members }, node);
    }
    if (
      objectType?.kind === "array" &&
      (indexType?.kind === "number" ||
        (indexType?.kind === "literal" && typeof indexType.value === "number"))
    ) {
      const tuple = objectType.tupleElements;
      if (tuple !== undefined && indexType.kind === "literal") {
        const key = indexType.value;
        if (typeof key === "number") {
          const position = tuple[key];
          if (position === undefined)
            fail(node, "INVALID_TYPE", "tuple position does not exist");
          return position;
        }
      }
      return objectType.element;
    }
    if (
      objectType?.kind === "object" &&
      indexType?.kind === "literal" &&
      (typeof indexType.value === "string" ||
        typeof indexType.value === "number")
    ) {
      const key = indexType.value;
      const propertyName: string =
        typeof key === "number"
          ? String(key)
          : typeof key === "string"
            ? key
            : fail(node, "INVALID_TYPE", "invalid property key");
      const property = objectType.properties.find(
        (p) => p !== undefined && p.name === propertyName,
      );
      if (property === undefined) {
        const index = objectType.stringIndex;
        if (index !== undefined) return index.type;
        fail(
          node,
          "INVALID_TYPE",
          "indexed access property does not exist: " + propertyName,
        );
      }
      return property.optional && canonical(property.type) !== 2
        ? add({ kind: "union", members: [property.type, 2] }, node)
        : property.type;
    }
    if (
      objectType?.kind === "object" &&
      (indexType?.kind === "string" || indexType?.kind === "number")
    ) {
      const index = objectType.stringIndex;
      if (index !== undefined) return index.type;
    }
    fail(
      node,
      "INVALID_TYPE",
      "indexed access requires a known object property or numeric array index",
    );
  }
  function resolve(node: TypeNode): number {
    if (++depth > 64)
      fail(node, "LIMIT", "type resolution nesting limit exceeded", {
        capability: "type-limit",
        ownerKind: "module",
        owner: { start: node.start, end: node.end },
      });
    try {
      switch (node.kind) {
        case "literal": {
          const value = node.value;
          const known = literals.get(value);
          return known !== undefined
            ? known
            : add({ kind: "literal", value: node.value }, node);
        }
        case "object":
          return object(
            node.properties,
            node,
            [],
            node.call,
            node.construct,
            node.indexSignatures,
          );
        case "named": {
          const args = node.arguments;
          if (views !== undefined && node.name === views.viewType)
            return viewType(node, args ?? []);
          return named(
            node.name,
            node,
            args === undefined ? undefined : args.map(resolve),
          );
        }
        case "group":
          return resolve(node.type);
        case "indexed-access":
          return indexed(resolve(node.object), resolve(node.index), node);
        case "tuple": {
          if (node.variadic === true)
            unsupportedContract(
              node,
              "tuple-layout",
              "variadic and optional tuple types are not implemented on the typed path",
            );
          const key = node.elements[0],
            value = node.elements[1];
          if (
            node.elements.length !== 2 ||
            key === undefined ||
            value === undefined ||
            canonical(resolve(key)) !== 3
          )
            unsupportedContract(
              node,
              "tuple-layout",
              "only [string, T] entry tuple types are implemented",
            );
          const valueType = resolve(value);
          const tupleElements: number[] = [3, valueType];
          const element =
            canonical(valueType) === 3
              ? 3
              : add({ kind: "union", members: tupleElements }, node);
          return add(
            {
              kind: "array",
              realmArray: true,
              tupleElements,
              element,
              readonly: node.readonly === true,
            },
            node,
          );
        }
        case "array": {
          const element = resolve(node.element);
          const entry = types[canonical(element)];
          return add(
            {
              kind: "array",
              element,
              readonly: node.readonly === true,
              ...(entry?.kind === "array" && entry.tupleElements !== undefined
                ? { realmArray: true }
                : {}),
            },
            node,
          );
        }
        case "intersection": {
          const first = node.members[0];
          if (first === undefined)
            fail(node, "INVALID_TYPE", "empty intersection");
          let id = resolve(first);
          for (let i = 1; i < node.members.length; i++) {
            const member = node.members[i];
            if (member === undefined) throw "intersection invariant";
            id = intersect(id, resolve(member), node);
          }
          return id;
        }
        case "union": {
          const unique = new Set<number>();
          for (const member of node.members) {
            if (member === undefined) throw "missing union member";
            unique.add(resolve(member));
          }
          const members = [...unique];
          const only = members[0];
          if (only === undefined)
            return fail(node, "INVALID_TYPE", "empty union");
          return members.length === 1
            ? only
            : add({ kind: "union", members }, node);
        }
        case "function":
          if (node.abstract === true)
            unsupportedContract(
              node,
              "abstract-constructor-type",
              "abstract constructor types are not implemented on the typed path",
            );
          if (typeParameterCount(node.typeParameters))
            unsupportedContract(
              node,
              "generic-contract",
              "generic signatures require specialization",
            );
          return signature(
            node.parameters,
            resolve(node.returnType),
            node.receiver === undefined ? undefined : resolve(node.receiver),
            node,
            node.instancePredicate === undefined
              ? undefined
              : resolve(node.instancePredicate),
          );
        case "qualified-name":
          return unsupportedContract(
            node,
            "qualified-type-name",
            "qualified type names are not implemented on the typed path",
          );
        case "type-query":
          return unsupportedContract(
            node,
            "type-query",
            "typeof type queries are not implemented on the typed path",
          );
        case "import-type":
          return unsupportedContract(
            node,
            "import-type",
            "import() types are not implemented on the typed path",
          );
        case "type-operator":
          return unsupportedContract(
            node,
            "type-operator",
            "type operator '" +
              node.operator +
              "' is not implemented on the typed path",
          );
        case "this-type":
          if (currentThisType === undefined)
            fail(
              node,
              "INVALID_TYPE",
              "A 'this' type is available only in a non-static member of a class or interface.",
              undefined,
              true,
            );
          return currentThisType;
        case "mapped":
          return unsupportedContract(
            node,
            "mapped-type",
            "mapped types are not implemented on the typed path",
          );
        case "type-predicate":
          return unsupportedContract(
            node,
            "type-predicate",
            "type predicate return types are not implemented on the typed path",
          );
        case "bigint-literal":
          return unsupportedContract(
            node,
            "bigint-literal-type",
            "bigint literal types are not implemented on the typed path",
          );
        case "template-literal":
          return unsupportedContract(
            node,
            "template-literal-type",
            "template literal types are not implemented on the typed path",
          );
        case "conditional":
          return unsupportedContract(
            node,
            "conditional-type",
            "conditional types are not implemented on the typed path",
          );
        case "infer":
          return unsupportedContract(
            node,
            "infer-type",
            "infer types are not implemented on the typed path",
          );
      }
      throw "unhandled type syntax";
    } finally {
      depth--;
    }
  }
  function capture(key: string): InterfaceSnapshot {
    const nameKeys: string[] = [],
      nameValues: number[] = [],
      instanceKeys: string[] = [],
      instanceValues: number[] = [],
      redirectIndexes: number[] = [],
      redirectValues: number[] = [];
    names.forEach((value, name) => {
      nameKeys.push(name);
      nameValues.push(value);
    });
    instances.forEach((value, name) => {
      instanceKeys.push(name);
      instanceValues.push(value);
    });
    for (let index = 0; index < redirects.length; index++) {
      const target = redirects[index];
      if (target === undefined) continue;
      redirectIndexes.push(index);
      redirectValues.push(target);
    }
    return {
      key,
      types: types.slice(),
      nameKeys,
      nameValues,
      instanceKeys,
      instanceValues,
      redirectIndexes,
      redirectValues,
    };
  }
  /** Rebuild exactly the state phase two leaves: the same type table and
   * indexes, with literal ids re-derived in table order as add() records. */
  function restore(snapshot: InterfaceSnapshot): void {
    if (types.length !== primitiveCount || redirects.length !== 0)
      throw "interface snapshot invariant";
    for (let index = primitiveCount; index < snapshot.types.length; index++) {
      const type = snapshot.types[index];
      if (type === undefined) throw "interface snapshot invariant";
      types.push(type);
      if (type.kind === "literal" && !literals.has(type.value))
        literals.set(type.value, index);
    }
    for (let index = 0; index < snapshot.nameKeys.length; index++) {
      const name = snapshot.nameKeys[index],
        value = snapshot.nameValues[index];
      if (name === undefined || value === undefined)
        throw "interface snapshot invariant";
      names.set(name, value);
    }
    for (let index = 0; index < snapshot.instanceKeys.length; index++) {
      const name = snapshot.instanceKeys[index],
        value = snapshot.instanceValues[index];
      if (name === undefined || value === undefined)
        throw "interface snapshot invariant";
      instances.set(name, value);
    }
    for (let index = 0; index < snapshot.redirectIndexes.length; index++) {
      const at = snapshot.redirectIndexes[index],
        value = snapshot.redirectValues[index];
      if (at === undefined || value === undefined)
        throw "interface snapshot invariant";
      redirects[at] = value;
    }
  }
  try {
    for (let index = 0; index < declarationStatements.length; index++) {
      const node = declarationStatements[index];
      if (node === undefined) throw "missing module statement";
      if (
        node.kind === "interface" ||
        node.kind === "type-alias" ||
        node.kind === "class"
      ) {
        // A body class colliding with another declaration stays unresolved
        // (the checker then reports it as an unsupported local class).
        if (index >= module.statements.length && bodyClassCollides(node))
          continue;
        if (
          (node.name !== "Error" && names.has(node.name)) ||
          declarations.has(node.name)
        )
          fail(
            node,
            "DUPLICATE_TYPE",
            "duplicate or reserved type name: " + node.name,
          );
        const seen = new Set<string>();
        let defaultSeen = false;
        for (const parameter of declarationParameters(node)) {
          if (parameter === undefined) throw "missing type parameter";
          if (seen.has(parameter.name))
            fail(
              parameter,
              "DUPLICATE_TYPE",
              "duplicate type parameter: " + parameter.name,
            );
          if (parameter.defaultType !== undefined) defaultSeen = true;
          else if (defaultSeen)
            fail(
              parameter,
              "INVALID_TYPE",
              "required type parameters cannot follow a default",
            );
          seen.add(parameter.name);
        }
        declarations.set(node.name, index);
        if (node.kind === "class") {
          const inner = node.definition.name;
          if (inner !== undefined && inner !== node.name) {
            if (
              (inner !== "Error" && names.has(inner)) ||
              declarations.has(inner)
            )
              fail(
                node,
                "DUPLICATE_TYPE",
                "duplicate inner class name: " + inner,
              );
            declarations.set(inner, index);
          }
        }
      }
    }
    // A local declaration can shadow the Error type. The constructor and
    // instanceof still resolve the native kind through the value namespace.
    if (declarations.has("Error")) names.delete("Error");
    // Bind the optional cache: the native subset narrows locals, not
    // parameters, before property access.
    // Views resolve through the registry, which the syntax key omits.
    const memo: InterfaceResolutionCache | undefined =
      views === undefined ? cache : undefined;
    // Only type aliases and interfaces are keyed: class contracts hold
    // their definition nodes, so modules with classes resolve afresh.
    const typeStatements: Statement[] = [];
    let classes = classExpressions.length > 0;
    for (const node of declarationStatements) {
      if (node === undefined) throw "missing module statement";
      if (node.kind === "class") classes = true;
      else if (node.kind === "interface" || node.kind === "type-alias")
        typeStatements.push(node);
    }
    const keyed: Module | undefined =
      memo === undefined || classes
        ? undefined
        : { ...module, imports: [], statements: typeStatements };
    let snapshot: InterfaceSnapshot | undefined,
      position = -1;
    if (memo !== undefined && keyed !== undefined)
      for (let index = 0; index < memo.snapshots.length; index++) {
        const candidate = memo.snapshots[index];
        if (candidate === undefined) throw "interface cache invariant";
        if (syntaxKeyMatches(keyed, candidate.key)) {
          snapshot = candidate;
          position = index;
          break;
        }
      }
    // A const binding keeps the narrowing for the native subset.
    const hit = snapshot;
    if (memo !== undefined && hit !== undefined) {
      restore(hit);
      // Move the hit to the front (most recently used first).
      for (let index = position; index > 0; index--) {
        const previous = memo.snapshots[index - 1];
        if (previous === undefined) throw "interface cache invariant";
        memo.snapshots[index] = previous;
      }
      memo.snapshots[0] = hit;
      memo.hits = memo.hits + 1;
    } else {
      declarations.forEach((_index, name) => {
        const node = lookupDeclaration(name);
        if (node === undefined) throw "type declaration invariant";
        if (declarationParameters(node).length === 0) named(name, node);
      });
      for (const expr of classExpressions) {
        if (expr === undefined) throw "class expression invariant";
        resolveClassExpression(expr.definition);
      }
      // Constraint and index contract checks carry use-site spans and must run for each module.
      if (
        memo !== undefined &&
        keyed !== undefined &&
        pending.size === 0 &&
        constraints.length === 0 &&
        indexedContracts.length === 0 &&
        interfaceThisProperties.size === 0
      ) {
        const captured = capture(syntaxKey(keyed));
        if (memo.snapshots.length < cachedSnapshots)
          memo.snapshots.push(captured);
        for (let index = memo.snapshots.length - 1; index > 0; index--) {
          const previous = memo.snapshots[index - 1];
          if (previous === undefined) throw "interface cache invariant";
          memo.snapshots[index] = previous;
        }
        memo.snapshots[0] = captured;
        memo.misses = memo.misses + 1;
      }
    }
    for (const node of requested) {
      if (node === undefined) throw "missing requested type";
      let matchedThis: number | undefined = undefined;
      let matchedWidth = Number.MAX_SAFE_INTEGER;
      for (const scopeEntry of scopedThisTypes) {
        if (
          scopeEntry !== undefined &&
          scopeEntry.start <= node.start &&
          node.end <= scopeEntry.end
        ) {
          const width = scopeEntry.end - scopeEntry.start;
          if (width <= matchedWidth) {
            matchedWidth = width;
            matchedThis = scopeEntry.instance;
          }
        }
      }
      const savedThis: number | undefined = currentThisType;
      currentThisType = matchedThis;
      try {
        annotations.set(node, resolve(node));
      } finally {
        currentThisType = savedThis;
      }
    }
  } catch (e) {
    if (e !== abort) throw e;
  }
  if (error !== undefined) return { ok: false, error };
  function canonical(id: number): number {
    let root = id,
      steps = 0,
      next = redirects[root];
    while (next !== undefined) {
      root = next;
      if (++steps > types.length) return -1;
      next = redirects[root];
    }
    // IDs are dense indexes. Compress successful paths without allocating a
    // visited set for every field, annotation and alias canonicalization.
    while (id !== root) {
      const previous = redirects[id];
      if (previous === undefined) throw "redirect invariant";
      redirects[id] = root;
      id = previous;
    }
    return root;
  }
  function canonicalMembers(members: readonly number[]): number[] {
    const unique = new Set<number>();
    for (const member of members) {
      if (member === undefined) throw "missing union member";
      unique.add(canonical(member));
    }
    return [...unique];
  }
  for (let i = 0; i < types.length; i++) {
    const id = canonical(i),
      t = types[id];
    if (t === undefined)
      return {
        ok: false,
        error: {
          start: module.start,
          end: module.end,
          code: "INVALID_TYPE",
          message: "unproductive recursive alias",
        },
      };
    types[i] =
      t.kind === "map"
        ? { ...t, key: canonical(t.key), value: canonical(t.value) }
        : t.kind === "array" || t.kind === "set"
          ? {
              ...t,
              element: canonical(t.element),
              ...(t.tupleElements === undefined
                ? {}
                : { tupleElements: t.tupleElements.map(canonical) }),
            }
          : t.kind === "object"
            ? {
                ...t,
                ...(t.call === undefined ? {} : { call: canonical(t.call) }),
                ...(t.construct === undefined
                  ? {}
                  : { construct: canonical(t.construct) }),
                ...(t.stringIndex === undefined
                  ? {}
                  : {
                      stringIndex: {
                        ...t.stringIndex,
                        type: canonical(t.stringIndex.type),
                      },
                    }),
                ...(t.privateBrands === undefined
                  ? {}
                  : { privateBrands: t.privateBrands.map(canonical) }),
                ...(t.promiseValue === undefined
                  ? {}
                  : { promiseValue: canonical(t.promiseValue) }),
                properties: t.properties.map((p) => ({
                  ...p,
                  type: canonical(p.type),
                })),
              }
            : t.kind === "function"
              ? {
                  ...t,
                  parameters: t.parameters.map(canonical),
                  result: canonical(t.result),
                  ...(t.instancePredicate === undefined
                    ? {}
                    : { instancePredicate: canonical(t.instancePredicate) }),
                  ...(t.receiver === undefined
                    ? {}
                    : { receiver: canonical(t.receiver) }),
                }
              : t.kind === "union"
                ? { ...t, members: canonicalMembers(t.members) }
                : t;
  }
  names.replaceValues((id, name) => canonical(id));
  annotations.replaceValues((id, node) => canonical(id));
  const system = createTypeSystem(types);
  if (!system.ok)
    return {
      ok: false,
      error: {
        start: module.start,
        end: module.end,
        code: system.error === "LIMIT" ? "LIMIT" : "INVALID_TYPE",
        message: "invalid resolved type table",
      },
    };
  function payloadError(type: number, node: Span): InterfaceError | undefined {
    const unsupported = unsupportedDynamicContract(types, type);
    return unsupported === undefined
      ? undefined
      : {
          start: node.start,
          end: node.end,
          code: "UNSUPPORTED",
          message: unsupported.message,
          fallback: {
            capability: unsupported.capability,
            ownerKind: "module",
            owner: { start: node.start, end: node.end },
          },
          preventsFallback: true,
        };
  }
  for (const entry of indexedContracts) {
    if (entry === undefined) throw "indexed contract invariant";
    const type = types[canonical(entry.type)];
    if (type?.kind !== "object") throw "indexed object invariant";
    const index = type.stringIndex;
    if (index === undefined) throw "string index invariant";
    const indexError = payloadError(index.type, entry.node);
    if (indexError !== undefined) return { ok: false, error: indexError };
    for (const p of type.properties) {
      if (p === undefined) throw "indexed field invariant";
      const fieldError = payloadError(p.type, entry.node);
      if (fieldError !== undefined) return { ok: false, error: fieldError };
      if (!system.value.assignable(p.type, index.type))
        return {
          ok: false,
          error: {
            start: entry.node.start,
            end: entry.node.end,
            code: "INVALID_TYPE",
            preventsFallback: true,
            message:
              "property " +
              p.name +
              " is incompatible with the string index signature",
          },
        };
    }
  }
  for (const constraint of constraints) {
    if (constraint === undefined) throw "missing type argument constraint";
    if (
      !system.value.assignable(
        canonical(constraint.argument),
        canonical(constraint.bound),
      )
    )
      return {
        ok: false,
        error: {
          start: constraint.node.start,
          end: constraint.node.end,
          code: "INVALID_TYPE",
          message:
            "type argument does not satisfy constraint for " + constraint.name,
        },
      };
  }
  // TypeScript requires the instance type to be assignable to every
  // `implements` type (TS2420). Methods relate here only through their
  // receivers, which is stricter than TypeScript, so a mismatch is not yet
  // reported as a type error: the class takes the general path.
  for (const implementation of implementations) {
    if (implementation === undefined) throw "class implements invariant";
    if (
      !system.value.assignable(
        canonical(implementation.instance),
        canonical(implementation.target),
      )
    )
      return {
        ok: false,
        error: {
          start: implementation.node.start,
          end: implementation.node.end,
          code: "UNSUPPORTED",
          message: "class implements clause is not proven",
          fallback: {
            capability: "class-implements",
            ownerKind: "class",
            owner: implementation.owner,
          },
        },
      };
  }
  // A derived instance must relate to its base instance (TypeScript's
  // TS2415); until override checks match tsc's, an unproven relation takes
  // the general path rather than failing.
  for (const derived of classBases) {
    if (derived === undefined) throw "class heritage invariant";
    let proven = true;
    for (const pair of derived.pairs) {
      if (pair === undefined) throw "class override invariant";
      if (
        !system.value.assignable(canonical(pair.derived), canonical(pair.base))
      )
        proven = false;
    }
    if (!proven)
      return {
        ok: false,
        error: {
          start: derived.owner.start,
          end: derived.owner.end,
          code: "UNSUPPORTED",
          message: "derived class contract is not proven against its base",
          fallback: {
            capability: "class-heritage",
            ownerKind: "class",
            owner: derived.owner,
          },
        },
      };
  }
  for (const h of heritage) {
    if (h === undefined) throw "missing heritage constraint";
    if (!system.value.assignable(canonical(h.derived), canonical(h.base)))
      return {
        ok: false,
        error: {
          start: h.node.start,
          end: h.node.end,
          code: "INVALID_TYPE",
          message: "incompatible inherited property contract",
        },
      };
  }
  return {
    ok: true,
    value: {
      names,
      types,
      system: system.value,
      annotations,
      classes: classes.map((contract): ClassContract => {
        const canonicalPrivates =
          contract.privateMembers === undefined
            ? undefined
            : contract.privateMembers.map((pm): ClassPrivateMember => {
                const entry: {
                  readonly name: string;
                  readonly static: boolean;
                  readonly kind: "field" | "method" | "accessor";
                  readonly readonly: boolean;
                  readonly type: number;
                  readonly node: ClassElement;
                  getter?: number;
                  setter?: number;
                } = {
                  name: pm.name,
                  static: pm.static,
                  kind: pm.kind,
                  readonly: pm.readonly,
                  type: canonical(pm.type),
                  node: pm.node,
                };
                const pmGetter = pm.getter,
                  pmSetter = pm.setter;
                if (pmGetter !== undefined) entry.getter = canonical(pmGetter);
                if (pmSetter !== undefined) entry.setter = canonical(pmSetter);
                return entry;
              });
        return {
          ...contract,
          instance: canonical(contract.instance),
          constructor: canonical(contract.constructor),
          prototype: canonical(contract.prototype),
          arguments: contract.arguments.map(canonical),
          base:
            contract.base === undefined ? undefined : canonical(contract.base),
          members: contract.members.map((member) => ({
            ...member,
            type: canonical(member.type),
            receiver: canonical(member.receiver),
          })),
          ...(canonicalPrivates === undefined
            ? {}
            : { privateMembers: canonicalPrivates }),
        };
      }),
    },
  };
}
