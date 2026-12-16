import { primitiveContractBit } from "@tint/foundation/values/primitive-contract";
import type {
  Binding,
  ClassDefinition,
  ClassElement,
  Expression,
  IndexSignature,
  Module,
  Parameter,
  PropertySignature,
  Statement,
  TypeNode,
  TypeParameters,
  VariableBinding,
} from "@tint/typescript/syntax";

export interface ImportedTypeDeclaration {
  readonly local: string;
  readonly statement: Statement;
  readonly owner?: string;
}

export interface ContractAlias {
  readonly typeParameters: TypeParameters;
  readonly type: TypeNode;
}

export interface ContractInterface {
  readonly typeParameters: TypeParameters;
  readonly bases: TypeNode[];
  readonly properties: PropertySignature[];
  readonly indexSignatures: IndexSignature[];
  call: TypeNode | undefined;
  construct: TypeNode | undefined;
  readonly start: number;
  readonly end: number;
}

export interface ContractTypeEnvironment {
  readonly aliases: Map<string, ContractAlias>;
  readonly interfaces: Map<string, ContractInterface>;
  readonly classes: Set<string>;
  readonly classDefinitions: Map<string, ClassDefinition>;
}

export interface ResolvedObjectShape {
  readonly properties: readonly PropertySignature[];
  readonly indexSignatures: readonly IndexSignature[];
  readonly call: TypeNode | undefined;
  readonly construct: TypeNode | undefined;
  readonly implicitIndex: boolean;
}

export function isStructuralErrorClass(name: string): boolean {
  switch (name) {
    case "Error":
    case "TypeError":
    case "RangeError":
    case "ReferenceError":
    case "SyntaxError":
    case "URIError":
    case "EvalError":
    case "AggregateError":
      return true;
    default:
      return false;
  }
}

export function resolveIntrinsicErrorShape(
  name: string,
  span: { readonly start: number; readonly end: number },
): ResolvedObjectShape | undefined {
  if (!isStructuralErrorClass(name)) return undefined;
  const stringType: TypeNode = {
    kind: "named",
    name: "string",
    start: span.start,
    end: span.end,
  };
  const unknownType: TypeNode = {
    kind: "named",
    name: "unknown",
    start: span.start,
    end: span.end,
  };
  const properties: PropertySignature[] = [
    {
      name: "name",
      readonly: false,
      optional: false,
      type: stringType,
      start: span.start,
      end: span.end,
    },
    {
      name: "message",
      readonly: false,
      optional: false,
      type: stringType,
      start: span.start,
      end: span.end,
    },
    {
      name: "stack",
      readonly: false,
      optional: true,
      type: stringType,
      start: span.start,
      end: span.end,
    },
    {
      name: "cause",
      readonly: false,
      optional: true,
      type: unknownType,
      start: span.start,
      end: span.end,
    },
  ];
  if (name === "AggregateError") {
    properties.push({
      name: "errors",
      readonly: false,
      optional: false,
      type: {
        kind: "array",
        element: unknownType,
        start: span.start,
        end: span.end,
      },
      start: span.start,
      end: span.end,
    });
  }
  return {
    properties,
    indexSignatures: [],
    call: undefined,
    construct: undefined,
    implicitIndex: false,
  };
}

export function isIntrinsicContractClass(name: string): boolean {
  switch (name) {
    case "Date":
    case "RegExp":
    case "Error":
    case "TypeError":
    case "RangeError":
    case "ReferenceError":
    case "SyntaxError":
    case "URIError":
    case "EvalError":
    case "AggregateError":
    case "Promise":
    case "ArrayBuffer":
    case "SharedArrayBuffer":
    case "DataView":
    case "Int8Array":
    case "Uint8Array":
    case "Uint8ClampedArray":
    case "Int16Array":
    case "Uint16Array":
    case "Int32Array":
    case "Uint32Array":
    case "Float16Array":
    case "Float32Array":
    case "Float64Array":
    case "BigInt64Array":
    case "BigUint64Array":
    case "WeakMap":
    case "WeakSet":
    case "WeakRef":
    case "FinalizationRegistry":
      return true;
    default:
      return false;
  }
}

export function isBuiltinContractClass(name: string): boolean {
  if (isIntrinsicContractClass(name)) return true;
  switch (name) {
    case "URL":
    case "URLSearchParams":
    case "URLPattern":
    case "AbortController":
    case "AbortSignal":
    case "Event":
    case "EventTarget":
    case "DOMException":
    case "TextEncoder":
    case "TextDecoder":
    case "Headers":
    case "Request":
    case "Response":
    case "FormData":
    case "Blob":
    case "File":
    case "FileReader":
    case "ReadableStream":
    case "WritableStream":
    case "TransformStream":
      return true;
    default:
      return false;
  }
}

function bindingHasTypeAnnotation(binding: VariableBinding): boolean {
  if (binding.type !== undefined) return true;
  if (binding.kind === "object-binding") {
    for (const prop of binding.properties) {
      if (prop === undefined) continue;
      if (bindingHasTypeAnnotation(prop.binding)) return true;
      if (
        prop.keyExpression !== undefined &&
        expressionHasExplicitAnnotations(prop.keyExpression)
      )
        return true;
    }
    if (binding.rest !== undefined && bindingHasTypeAnnotation(binding.rest))
      return true;
    return (
      binding.initializer !== undefined &&
      expressionHasExplicitAnnotations(binding.initializer)
    );
  }
  if (binding.kind === "array-binding") {
    for (const elem of binding.elements) {
      if (elem !== undefined && bindingHasTypeAnnotation(elem)) return true;
    }
    if (binding.rest !== undefined && bindingHasTypeAnnotation(binding.rest))
      return true;
    return (
      binding.initializer !== undefined &&
      expressionHasExplicitAnnotations(binding.initializer)
    );
  }
  return (
    binding.initializer !== undefined &&
    expressionHasExplicitAnnotations(binding.initializer)
  );
}

function parametersHaveAnnotations(parameters: readonly Parameter[]): boolean {
  for (const param of parameters) {
    if (param === undefined) continue;
    if (param.type !== undefined) return true;
    if (param.kind === "pattern-parameter") {
      if (bindingHasTypeAnnotation(param.pattern)) return true;
    }
    if (
      param.initializer !== undefined &&
      expressionHasExplicitAnnotations(param.initializer)
    )
      return true;
  }
  return false;
}

function classHasExplicitAnnotations(definition: ClassDefinition): boolean {
  if (
    definition.heritage !== undefined &&
    expressionHasExplicitAnnotations(definition.heritage)
  )
    return true;
  for (const dec of definition.decorators ?? []) {
    if (dec !== undefined && expressionHasExplicitAnnotations(dec)) return true;
  }
  for (const element of definition.elements) {
    if (element === undefined) continue;
    if (element.kind === "static-block") {
      if (statementHasExplicitAnnotations(element.body)) return true;
      continue;
    }
    if (element.ambient !== undefined) continue;
    for (const dec of element.decorators ?? []) {
      if (dec !== undefined && expressionHasExplicitAnnotations(dec))
        return true;
    }
    if (element.computed && expressionHasExplicitAnnotations(element.key))
      return true;
    if (element.kind === "field") {
      if (element.type !== undefined || element.readonly === true) return true;
      if (
        element.initializer !== undefined &&
        expressionHasExplicitAnnotations(element.initializer)
      )
        return true;
    } else {
      if (element.returnType !== undefined) return true;
      if (parametersHaveAnnotations(element.parameters)) return true;
      if (
        element.body !== undefined &&
        statementHasExplicitAnnotations(element.body)
      )
        return true;
    }
  }
  return false;
}

function expressionHasExplicitAnnotations(expr: Expression): boolean {
  switch (expr.kind) {
    case "class-expression":
      return classHasExplicitAnnotations(expr.definition);
    case "arrow": {
      if (expr.returnType !== undefined) return true;
      if (parametersHaveAnnotations(expr.parameters)) return true;
      const body = expr.body;
      return body.kind === "block"
        ? statementHasExplicitAnnotations(body)
        : expressionHasExplicitAnnotations(body);
    }
    case "function-expression":
      if (expr.returnType !== undefined) return true;
      if (parametersHaveAnnotations(expr.parameters)) return true;
      return statementHasExplicitAnnotations(expr.body);
    case "array":
      for (const el of expr.elements) {
        if (el !== undefined && expressionHasExplicitAnnotations(el))
          return true;
      }
      return false;
    case "spread":
      return expressionHasExplicitAnnotations(expr.value);
    case "object":
      for (const prop of expr.properties) {
        if (prop === undefined) continue;
        if (prop.kind === "spread") {
          if (expressionHasExplicitAnnotations(prop.value)) return true;
        } else {
          if (
            prop.keyExpression !== undefined &&
            expressionHasExplicitAnnotations(prop.keyExpression)
          )
            return true;
          if (expressionHasExplicitAnnotations(prop.value)) return true;
        }
      }
      return false;
    case "new":
    case "call":
      if (expressionHasExplicitAnnotations(expr.callee)) return true;
      for (const arg of expr.arguments) {
        if (arg !== undefined && expressionHasExplicitAnnotations(arg))
          return true;
      }
      return false;
    case "member":
      return expressionHasExplicitAnnotations(expr.object);
    case "index":
      return (
        expressionHasExplicitAnnotations(expr.object) ||
        expressionHasExplicitAnnotations(expr.index)
      );
    case "unary":
      return expressionHasExplicitAnnotations(expr.operand);
    case "binary":
      return (
        expressionHasExplicitAnnotations(expr.left) ||
        expressionHasExplicitAnnotations(expr.right)
      );
    case "update":
      return expressionHasExplicitAnnotations(expr.target);
    case "compound":
    case "assignment":
      return (
        expressionHasExplicitAnnotations(expr.target) ||
        expressionHasExplicitAnnotations(expr.value)
      );
    case "conditional":
      return (
        expressionHasExplicitAnnotations(expr.test) ||
        expressionHasExplicitAnnotations(expr.consequent) ||
        expressionHasExplicitAnnotations(expr.alternate)
      );
    case "await":
    case "group":
    case "satisfies":
      return expressionHasExplicitAnnotations(expr.expression);
    case "yield":
      return (
        expr.expression !== undefined &&
        expressionHasExplicitAnnotations(expr.expression)
      );
    case "private-in":
      return expressionHasExplicitAnnotations(expr.object);
    case "template-expression":
      for (const sub of expr.substitutions) {
        if (sub !== undefined && expressionHasExplicitAnnotations(sub))
          return true;
      }
      return false;
    case "tagged-template":
      if (expressionHasExplicitAnnotations(expr.tag)) return true;
      for (const sub of expr.template.substitutions) {
        if (sub !== undefined && expressionHasExplicitAnnotations(sub))
          return true;
      }
      return false;
    case "import-call":
      return (
        expressionHasExplicitAnnotations(expr.specifier) ||
        (expr.options !== undefined &&
          expressionHasExplicitAnnotations(expr.options))
      );
    default:
      return false;
  }
}

function statementHasExplicitAnnotations(stmt: Statement): boolean {
  switch (stmt.kind) {
    case "variable":
      for (const decl of stmt.declarations) {
        if (decl !== undefined && bindingHasTypeAnnotation(decl)) return true;
      }
      return false;
    case "function":
      if (stmt.returnType !== undefined) return true;
      if (parametersHaveAnnotations(stmt.parameters)) return true;
      return statementHasExplicitAnnotations(stmt.body);
    case "class":
      return classHasExplicitAnnotations(stmt.definition);
    case "block":
      for (const child of stmt.statements) {
        if (child !== undefined && statementHasExplicitAnnotations(child))
          return true;
      }
      return false;
    case "expression":
      return expressionHasExplicitAnnotations(stmt.expression);
    case "return":
      return (
        stmt.expression !== undefined &&
        expressionHasExplicitAnnotations(stmt.expression)
      );
    case "throw":
      return expressionHasExplicitAnnotations(stmt.expression);
    case "if":
      return (
        expressionHasExplicitAnnotations(stmt.test) ||
        statementHasExplicitAnnotations(stmt.consequent) ||
        (stmt.alternate !== undefined &&
          statementHasExplicitAnnotations(stmt.alternate))
      );
    case "while":
    case "do-while":
      return (
        expressionHasExplicitAnnotations(stmt.test) ||
        statementHasExplicitAnnotations(stmt.body)
      );
    case "with":
      return (
        expressionHasExplicitAnnotations(stmt.object) ||
        statementHasExplicitAnnotations(stmt.body)
      );
    case "for":
      return (
        (stmt.initializer !== undefined &&
          statementHasExplicitAnnotations(stmt.initializer)) ||
        (stmt.test !== undefined &&
          expressionHasExplicitAnnotations(stmt.test)) ||
        (stmt.update !== undefined &&
          expressionHasExplicitAnnotations(stmt.update)) ||
        statementHasExplicitAnnotations(stmt.body)
      );
    case "for-in":
    case "for-of":
      return (
        bindingHasTypeAnnotation(stmt.binding) ||
        expressionHasExplicitAnnotations(stmt.iterable) ||
        statementHasExplicitAnnotations(stmt.body)
      );
    case "for-in-assignment":
    case "for-of-assignment":
      return (
        expressionHasExplicitAnnotations(stmt.target) ||
        expressionHasExplicitAnnotations(stmt.iterable) ||
        statementHasExplicitAnnotations(stmt.body)
      );
    case "switch":
      if (expressionHasExplicitAnnotations(stmt.expression)) return true;
      for (const clause of stmt.clauses) {
        if (clause === undefined) continue;
        if (
          clause.test !== undefined &&
          expressionHasExplicitAnnotations(clause.test)
        )
          return true;
        for (const s of clause.statements) {
          if (s !== undefined && statementHasExplicitAnnotations(s))
            return true;
        }
      }
      return false;
    case "try":
      if (statementHasExplicitAnnotations(stmt.body)) return true;
      if (
        stmt.handler !== undefined &&
        statementHasExplicitAnnotations(stmt.handler.body)
      )
        return true;
      return (
        stmt.finalizer !== undefined &&
        statementHasExplicitAnnotations(stmt.finalizer)
      );
    case "label":
      return statementHasExplicitAnnotations(stmt.body);
    case "export-default":
      return expressionHasExplicitAnnotations(stmt.value);
    default:
      return false;
  }
}

/** True when a module contains any explicit runtime-enforced type annotation
 * (on bindings, parameters, return types, or class fields). Pure untyped JS
 * modules return false so they keep untyped fast paths and direct eval. */
export function moduleHasExplicitAnnotations(module: Module): boolean {
  for (const statement of module.statements) {
    if (statement !== undefined && statementHasExplicitAnnotations(statement))
      return true;
  }
  return false;
}

function classHasAnnotatedDecoratedMethod(
  elements: readonly ClassElement[],
): boolean {
  for (const element of elements) {
    if (
      element === undefined ||
      element.kind !== "method" ||
      element.private ||
      element.ambient !== undefined ||
      (element.decorators?.length ?? 0) === 0
    )
      continue;
    if (element.returnType !== undefined) return true;
    if (parametersHaveAnnotations(element.parameters)) return true;
  }
  return false;
}

export function moduleHasAnnotatedDecoratedMethod(module: Module): boolean {
  for (const statement of module.statements) {
    if (
      statement !== undefined &&
      statement.kind === "class" &&
      classHasAnnotatedDecoratedMethod(statement.definition.elements)
    )
      return true;
  }
  return false;
}

function registerTypeDeclaration(
  env: ContractTypeEnvironment,
  name: string,
  statement: Statement,
): void {
  if (statement.kind === "type-alias") {
    env.aliases.set(name, {
      typeParameters: statement.typeParameters ?? [],
      type: statement.type,
    });
  } else if (statement.kind === "interface") {
    const existing = env.interfaces.get(name);
    if (existing !== undefined) {
      for (const base of statement.bases ?? []) {
        if (base !== undefined) existing.bases.push(base);
      }
      for (const prop of statement.properties) {
        if (prop !== undefined) existing.properties.push(prop);
      }
      for (const idx of statement.indexSignatures ?? []) {
        if (idx !== undefined) existing.indexSignatures.push(idx);
      }
      if (statement.call !== undefined) existing.call = statement.call;
      if (statement.construct !== undefined)
        existing.construct = statement.construct;
    } else {
      const bases: TypeNode[] = [];
      for (const base of statement.bases ?? []) {
        if (base !== undefined) bases.push(base);
      }
      const properties: PropertySignature[] = [];
      for (const prop of statement.properties) {
        if (prop !== undefined) properties.push(prop);
      }
      const indexSignatures: IndexSignature[] = [];
      for (const idx of statement.indexSignatures ?? []) {
        if (idx !== undefined) indexSignatures.push(idx);
      }
      env.interfaces.set(name, {
        typeParameters: statement.typeParameters ?? [],
        bases,
        properties,
        indexSignatures,
        call: statement.call,
        construct: statement.construct,
        start: statement.start,
        end: statement.end,
      });
    }
  } else if (statement.kind === "class") {
    env.classes.add(name);
    env.classDefinitions.set(name, statement.definition);
  }
}

export function buildContractTypeEnvironment(
  sourceTypes: Module | undefined,
  importedTypes?: readonly ImportedTypeDeclaration[],
  importedClasses?: readonly string[],
): ContractTypeEnvironment {
  const env: ContractTypeEnvironment = {
    aliases: new Map<string, ContractAlias>(),
    interfaces: new Map<string, ContractInterface>(),
    classes: new Set<string>(),
    classDefinitions: new Map<string, ClassDefinition>(),
  };
  if (importedTypes !== undefined) {
    for (const entry of importedTypes) {
      if (entry !== undefined)
        registerTypeDeclaration(env, entry.local, entry.statement);
    }
  }
  if (importedClasses !== undefined) {
    for (const name of importedClasses) {
      if (name !== undefined) env.classes.add(name);
    }
  }
  for (const statement of sourceTypes?.statements ?? []) {
    if (statement === undefined) continue;
    if (
      statement.kind === "type-alias" ||
      statement.kind === "interface" ||
      statement.kind === "class"
    )
      registerTypeDeclaration(env, statement.name, statement);
  }
  return env;
}

export function buildSubstitution(
  typeParameters: TypeParameters,
  typeArguments: readonly TypeNode[] | undefined,
): Map<string, TypeNode> | undefined {
  if (typeParameters.length === 0) return undefined;
  const subst = new Map<string, TypeNode>();
  for (let i = 0; i < typeParameters.length; i++) {
    const param = typeParameters[i];
    if (param === undefined) continue;
    const arg = typeArguments?.[i] ?? param.defaultType;
    if (arg === undefined) return undefined;
    subst.set(param.name, arg);
  }
  return subst;
}

export function substituteTypeNode(
  node: TypeNode,
  subst: ReadonlyMap<string, TypeNode>,
): TypeNode {
  if (subst.size === 0) return node;
  switch (node.kind) {
    case "named": {
      if ((node.arguments?.length ?? 0) === 0) {
        const replacement = subst.get(node.name);
        if (replacement !== undefined) return replacement;
        return node;
      }
      const nextArgs: TypeNode[] = [];
      for (const arg of node.arguments ?? []) {
        if (arg !== undefined) nextArgs.push(substituteTypeNode(arg, subst));
      }
      return { ...node, arguments: nextArgs };
    }
    case "group":
      return { ...node, type: substituteTypeNode(node.type, subst) };
    case "array":
      return { ...node, element: substituteTypeNode(node.element, subst) };
    case "tuple": {
      const elements: TypeNode[] = [];
      for (const el of node.elements) {
        if (el !== undefined) elements.push(substituteTypeNode(el, subst));
      }
      return { ...node, elements };
    }
    case "union":
    case "intersection": {
      const members: TypeNode[] = [];
      for (const member of node.members) {
        if (member !== undefined)
          members.push(substituteTypeNode(member, subst));
      }
      return { ...node, members };
    }
    case "object": {
      const properties: PropertySignature[] = [];
      for (const prop of node.properties) {
        if (prop !== undefined)
          properties.push({
            ...prop,
            type: substituteTypeNode(prop.type, subst),
          });
      }
      const idxs = node.indexSignatures;
      const indexSignatures: IndexSignature[] = [];
      if (idxs !== undefined) {
        for (const idx of idxs) {
          if (idx !== undefined) {
            indexSignatures.push({
              ...idx,
              keyType: substituteTypeNode(idx.keyType, subst),
              valueType: substituteTypeNode(idx.valueType, subst),
            });
          }
        }
      }
      return {
        ...node,
        properties,
        ...(indexSignatures.length === 0 ? {} : { indexSignatures }),
        ...(node.call === undefined
          ? {}
          : { call: substituteTypeNode(node.call, subst) }),
        ...(node.construct === undefined
          ? {}
          : { construct: substituteTypeNode(node.construct, subst) }),
      };
    }
    case "indexed-access":
      return {
        ...node,
        object: substituteTypeNode(node.object, subst),
        index: substituteTypeNode(node.index, subst),
      };
    case "type-operator":
      return { ...node, type: substituteTypeNode(node.type, subst) };
    default:
      return node;
  }
}

export function resolvePrimitiveContractMask(
  type: TypeNode | undefined,
  env: ContractTypeEnvironment,
  activeTypeParams?: ReadonlySet<string>,
  seen: Set<string> = new Set<string>(),
  depth: number = 0,
): number {
  if (type === undefined || depth > 16) return 0;
  if (type.kind === "group")
    return resolvePrimitiveContractMask(
      type.type,
      env,
      activeTypeParams,
      seen,
      depth + 1,
    );
  if (type.kind === "type-predicate")
    return type.asserts === true ? 0 : primitiveContractBit("boolean");
  if (type.kind === "named") {
    if (activeTypeParams?.has(type.name)) return 0;
    const argCount = type.arguments?.length ?? 0;
    if (argCount === 0) {
      const bit = primitiveContractBit(type.name);
      if (bit !== 0) return bit;
    }
    if (type.name === "NonNullable" && argCount === 1) {
      const inner = type.arguments?.[0];
      if (inner === undefined) return 0;
      const mask = resolvePrimitiveContractMask(
        inner,
        env,
        activeTypeParams,
        seen,
        depth + 1,
      );
      return (
        mask &
        ~(primitiveContractBit("null") | primitiveContractBit("undefined"))
      );
    }
    const alias = env.aliases.get(type.name);
    if (alias !== undefined) {
      const key = type.name + "#" + String(argCount);
      if (seen.has(key)) return 0;
      let target = alias.type;
      if (alias.typeParameters.length !== 0) {
        const subst = buildSubstitution(alias.typeParameters, type.arguments);
        if (subst === undefined) return 0;
        target = substituteTypeNode(target, subst);
      } else if (argCount !== 0) {
        return 0;
      }
      seen.add(key);
      const mask = resolvePrimitiveContractMask(
        target,
        env,
        activeTypeParams,
        seen,
        depth + 1,
      );
      seen.delete(key);
      return mask;
    }
    return 0;
  }
  if (type.kind !== "union") return 0;
  let mask = 0;
  for (const member of type.members) {
    const bit = resolvePrimitiveContractMask(
      member,
      env,
      activeTypeParams,
      seen,
      depth + 1,
    );
    if (bit === 0) return 0;
    mask |= bit;
  }
  return mask;
}

function collectStringLiterals(
  type: TypeNode,
  env: ContractTypeEnvironment,
  out: string[],
  depth: number = 0,
): boolean {
  if (depth > 16) return false;
  if (type.kind === "group")
    return collectStringLiterals(type.type, env, out, depth + 1);
  if (type.kind === "literal") {
    const val = type.value;
    if (typeof val !== "string") return false;
    out.push(val);
    return true;
  }
  if (type.kind === "union") {
    for (const member of type.members) {
      if (
        member === undefined ||
        !collectStringLiterals(member, env, out, depth + 1)
      )
        return false;
    }
    return out.length > 0;
  }
  if (type.kind === "named" && (type.arguments?.length ?? 0) === 0) {
    const alias = env.aliases.get(type.name);
    if (alias !== undefined && alias.typeParameters.length === 0)
      return collectStringLiterals(alias.type, env, out, depth + 1);
  }
  return false;
}

function mergeObjectShapes(
  shapes: readonly ResolvedObjectShape[],
  implicitIndexOverride?: boolean,
): ResolvedObjectShape | undefined {
  const byName = new Map<string, PropertySignature>();
  const order: string[] = [];
  const indexSignatures: IndexSignature[] = [];
  let call: TypeNode | undefined = undefined;
  let construct: TypeNode | undefined = undefined;
  let implicitIndex = true;
  for (const shape of shapes) {
    if (shape === undefined) continue;
    if (!shape.implicitIndex) implicitIndex = false;
    for (const prop of shape.properties) {
      if (prop === undefined) continue;
      if (!byName.has(prop.name)) order.push(prop.name);
      byName.set(prop.name, prop);
    }
    for (const idx of shape.indexSignatures) {
      if (idx !== undefined) indexSignatures.push(idx);
    }
    if (shape.call !== undefined) call = shape.call;
    if (shape.construct !== undefined) construct = shape.construct;
  }
  const properties: PropertySignature[] = [];
  for (const name of order) {
    const prop = byName.get(name);
    if (prop !== undefined) properties.push(prop);
  }
  return {
    properties,
    indexSignatures,
    call,
    construct,
    implicitIndex:
      implicitIndexOverride !== undefined
        ? implicitIndexOverride
        : implicitIndex,
  };
}

function classElementPropertyName(element: ClassElement): string | undefined {
  if (element.kind === "static-block" || element.computed) return undefined;
  const key = element.key;
  if (key.kind === "string") return key.value;
  if (key.kind === "identifier") return key.name;
  return undefined;
}

function unknownTypeNode(start: number, end: number): TypeNode {
  return {
    kind: "named",
    name: "unknown",
    start,
    end,
  };
}

export function resolveClassObjectShape(
  name: string,
  typeArguments: readonly TypeNode[] | undefined,
  env: ContractTypeEnvironment,
  seen: Set<string> = new Set<string>(),
  depth: number = 0,
): ResolvedObjectShape | undefined {
  if (depth > 16) return undefined;
  const def = env.classDefinitions.get(name);
  if (def === undefined) return undefined;
  const argCount = typeArguments?.length ?? 0;
  const key = "C:" + name + "#" + String(argCount);
  if (seen.has(key)) return undefined;
  let subst: Map<string, TypeNode> | undefined = undefined;
  if (def.typeParameters.length !== 0) {
    subst = buildSubstitution(def.typeParameters, typeArguments);
    if (subst === undefined) return undefined;
  } else if (argCount !== 0) {
    return undefined;
  }
  // Classes with private/protected/#private instance members are nominal in TypeScript.
  for (const element of def.elements) {
    if (element === undefined || element.kind === "static-block") continue;
    if (element.static) continue;
    if (
      element.private === true ||
      element.accessibility === "private" ||
      element.accessibility === "protected"
    )
      return undefined;
    if (
      element.kind === "method" &&
      classElementPropertyName(element) === "constructor"
    ) {
      for (const param of element.parameters) {
        if (
          param !== undefined &&
          param.kind !== "pattern-parameter" &&
          param.parameterProperty !== undefined &&
          (param.parameterAccessibility === "private" ||
            param.parameterAccessibility === "protected")
        )
          return undefined;
      }
    }
  }
  seen.add(key);
  const shapes: ResolvedObjectShape[] = [];
  const heritage = def.heritage;
  if (heritage !== undefined) {
    if (heritage.kind !== "identifier") {
      seen.delete(key);
      return undefined;
    }
    const baseName = heritage.name;
    let baseShape: ResolvedObjectShape | undefined = undefined;
    if (env.classDefinitions.has(baseName)) {
      let baseArgs: readonly TypeNode[] | undefined = def.heritageTypeArguments;
      if (baseArgs !== undefined && subst !== undefined) {
        const nextBaseArgs: TypeNode[] = [];
        for (const arg of baseArgs) {
          if (arg !== undefined)
            nextBaseArgs.push(substituteTypeNode(arg, subst));
        }
        baseArgs = nextBaseArgs;
      }
      baseShape = resolveClassObjectShape(
        baseName,
        baseArgs,
        env,
        seen,
        depth + 1,
      );
    } else if (isStructuralErrorClass(baseName)) {
      baseShape = resolveIntrinsicErrorShape(baseName, def);
    }
    if (baseShape === undefined) {
      seen.delete(key);
      return undefined;
    }
    shapes.push(baseShape);
  }
  const getterNames = new Set<string>();
  const setterNames = new Set<string>();
  for (const element of def.elements) {
    if (
      element === undefined ||
      element.kind === "static-block" ||
      element.static
    )
      continue;
    const propName = classElementPropertyName(element);
    if (propName === undefined) continue;
    if (element.kind === "get") getterNames.add(propName);
    else if (element.kind === "set") setterNames.add(propName);
  }
  const ownProps: PropertySignature[] = [];
  for (const element of def.elements) {
    if (
      element === undefined ||
      element.kind === "static-block" ||
      element.static
    )
      continue;
    const propName = classElementPropertyName(element);
    if (propName === undefined) continue;
    if (element.kind === "field") {
      const rawType =
        element.type ?? unknownTypeNode(element.start, element.end);
      ownProps.push({
        name: propName,
        readonly: element.readonly === true,
        optional: element.optional === true,
        type:
          subst === undefined ? rawType : substituteTypeNode(rawType, subst),
        start: element.start,
        end: element.end,
      });
    } else if (element.kind === "method") {
      if (propName === "constructor") {
        for (const param of element.parameters) {
          if (param === undefined || param.kind === "pattern-parameter")
            continue;
          const paramProp = param.parameterProperty;
          if (paramProp === undefined) continue;
          const rawType = param.type ?? unknownTypeNode(param.start, param.end);
          ownProps.push({
            name: paramProp,
            readonly: param.parameterReadonly === true,
            optional: param.optional === true,
            type:
              subst === undefined
                ? rawType
                : substituteTypeNode(rawType, subst),
            start: param.start,
            end: param.end,
          });
        }
      } else {
        const rawReturn =
          element.returnType ?? unknownTypeNode(element.start, element.end);
        const fnType: TypeNode = {
          kind: "function",
          parameters: element.parameters,
          returnType:
            subst === undefined
              ? rawReturn
              : substituteTypeNode(rawReturn, subst),
          start: element.start,
          end: element.end,
        };
        ownProps.push({
          name: propName,
          readonly: false,
          optional: false,
          method: true,
          type: fnType,
          start: element.start,
          end: element.end,
        });
      }
    } else if (element.kind === "get") {
      const rawType =
        element.returnType ?? unknownTypeNode(element.start, element.end);
      ownProps.push({
        name: propName,
        readonly: !setterNames.has(propName),
        optional: false,
        type:
          subst === undefined ? rawType : substituteTypeNode(rawType, subst),
        start: element.start,
        end: element.end,
      });
    } else if (element.kind === "set" && !getterNames.has(propName)) {
      const firstParam = element.parameters[0];
      const rawType =
        firstParam?.type ?? unknownTypeNode(element.start, element.end);
      ownProps.push({
        name: propName,
        readonly: false,
        optional: false,
        type:
          subst === undefined ? rawType : substituteTypeNode(rawType, subst),
        start: element.start,
        end: element.end,
      });
    }
  }
  shapes.push({
    properties: ownProps,
    indexSignatures: [],
    call: undefined,
    construct: undefined,
    implicitIndex: false,
  });
  seen.delete(key);
  return mergeObjectShapes(shapes, false);
}

export function resolveObjectShape(
  type: TypeNode,
  env: ContractTypeEnvironment,
  seen: Set<string> = new Set<string>(),
  depth: number = 0,
): ResolvedObjectShape | undefined {
  if (depth > 16) return undefined;
  if (type.kind === "group")
    return resolveObjectShape(type.type, env, seen, depth + 1);
  if (type.kind === "object") {
    return {
      properties: type.properties,
      indexSignatures: type.indexSignatures ?? [],
      call: type.call,
      construct: type.construct,
      implicitIndex: true,
    };
  }
  if (type.kind === "intersection") {
    const shapes: ResolvedObjectShape[] = [];
    for (const member of type.members) {
      if (member === undefined) return undefined;
      const shape = resolveObjectShape(member, env, seen, depth + 1);
      if (shape === undefined) return undefined;
      shapes.push(shape);
    }
    return shapes.length === 0 ? undefined : mergeObjectShapes(shapes);
  }
  if (type.kind !== "named") return undefined;
  const argCount = type.arguments?.length ?? 0;
  if (type.name === "Record" && argCount === 2) {
    const keyArg = type.arguments?.[0];
    const valueArg = type.arguments?.[1];
    if (keyArg === undefined || valueArg === undefined) return undefined;
    const unwrappedKey = keyArg.kind === "group" ? keyArg.type : keyArg;
    if (
      unwrappedKey.kind === "named" &&
      unwrappedKey.name === "string" &&
      (unwrappedKey.arguments?.length ?? 0) === 0
    ) {
      return {
        properties: [],
        indexSignatures: [
          {
            name: "key",
            keyType: unwrappedKey,
            valueType: valueArg,
            readonly: false,
            start: type.start,
            end: type.end,
          },
        ],
        call: undefined,
        construct: undefined,
        implicitIndex: false,
      };
    }
    const keys: string[] = [];
    if (collectStringLiterals(keyArg, env, keys)) {
      const properties: PropertySignature[] = [];
      for (const name of keys) {
        properties.push({
          name,
          readonly: false,
          optional: false,
          type: valueArg,
          start: type.start,
          end: type.end,
        });
      }
      return {
        properties,
        indexSignatures: [],
        call: undefined,
        construct: undefined,
        implicitIndex: true,
      };
    }
    return undefined;
  }
  if (
    (type.name === "Readonly" ||
      type.name === "Partial" ||
      type.name === "Required") &&
    argCount === 1
  ) {
    const inner = type.arguments?.[0];
    if (inner === undefined) return undefined;
    const shape = resolveObjectShape(inner, env, seen, depth + 1);
    if (shape === undefined) return undefined;
    const properties: PropertySignature[] = [];
    for (const prop of shape.properties) {
      if (prop === undefined) continue;
      properties.push({
        ...prop,
        readonly: type.name === "Readonly" ? true : prop.readonly,
        optional:
          type.name === "Partial"
            ? true
            : type.name === "Required"
              ? false
              : prop.optional === true,
      });
    }
    const indexSignatures: IndexSignature[] = [];
    for (const idx of shape.indexSignatures) {
      if (idx === undefined) continue;
      indexSignatures.push({
        ...idx,
        readonly: type.name === "Readonly" ? true : idx.readonly,
      });
    }
    return {
      properties,
      indexSignatures,
      call: shape.call,
      construct: shape.construct,
      implicitIndex: shape.implicitIndex,
    };
  }
  if ((type.name === "Pick" || type.name === "Omit") && argCount === 2) {
    const inner = type.arguments?.[0];
    const keyArg = type.arguments?.[1];
    if (inner === undefined || keyArg === undefined) return undefined;
    const shape = resolveObjectShape(inner, env, seen, depth + 1);
    if (shape === undefined) return undefined;
    const keys: string[] = [];
    if (!collectStringLiterals(keyArg, env, keys)) return undefined;
    const keySet = new Set<string>();
    for (const k of keys) {
      if (k !== undefined) keySet.add(k);
    }
    const properties: PropertySignature[] = [];
    for (const prop of shape.properties) {
      if (prop === undefined) continue;
      const keep =
        type.name === "Pick" ? keySet.has(prop.name) : !keySet.has(prop.name);
      if (keep) properties.push(prop);
    }
    return {
      properties,
      indexSignatures: type.name === "Pick" ? [] : shape.indexSignatures,
      call: undefined,
      construct: undefined,
      implicitIndex: true,
    };
  }
  const alias = env.aliases.get(type.name);
  if (alias !== undefined) {
    const key = "A:" + type.name + "#" + String(argCount);
    if (seen.has(key)) return undefined;
    let target = alias.type;
    if (alias.typeParameters.length !== 0) {
      const subst = buildSubstitution(alias.typeParameters, type.arguments);
      if (subst === undefined) return undefined;
      target = substituteTypeNode(target, subst);
    } else if (argCount !== 0) {
      return undefined;
    }
    seen.add(key);
    const result = resolveObjectShape(target, env, seen, depth + 1);
    seen.delete(key);
    return result;
  }
  const iface = env.interfaces.get(type.name);
  if (iface !== undefined) {
    const key = "I:" + type.name + "#" + String(argCount);
    if (seen.has(key)) return undefined;
    let subst: Map<string, TypeNode> | undefined = undefined;
    if (iface.typeParameters.length !== 0) {
      subst = buildSubstitution(iface.typeParameters, type.arguments);
      if (subst === undefined) return undefined;
    } else if (argCount !== 0) {
      return undefined;
    }
    seen.add(key);
    const shapes: ResolvedObjectShape[] = [];
    for (const base of iface.bases) {
      if (base === undefined) continue;
      const resolvedBase =
        subst === undefined ? base : substituteTypeNode(base, subst);
      const baseShape = resolveObjectShape(resolvedBase, env, seen, depth + 1);
      if (baseShape === undefined) {
        seen.delete(key);
        return undefined;
      }
      shapes.push(baseShape);
    }
    const ownProps: PropertySignature[] = [];
    for (const prop of iface.properties) {
      if (prop === undefined) continue;
      ownProps.push(
        subst === undefined
          ? prop
          : { ...prop, type: substituteTypeNode(prop.type, subst) },
      );
    }
    const ownIndices: IndexSignature[] = [];
    for (const ifaceIdx of iface.indexSignatures) {
      if (ifaceIdx === undefined) continue;
      ownIndices.push(
        subst === undefined
          ? ifaceIdx
          : {
              ...ifaceIdx,
              keyType: substituteTypeNode(ifaceIdx.keyType, subst),
              valueType: substituteTypeNode(ifaceIdx.valueType, subst),
            },
      );
    }
    const ifaceCall = iface.call;
    const ifaceConstruct = iface.construct;
    shapes.push({
      properties: ownProps,
      indexSignatures: ownIndices,
      call:
        ifaceCall === undefined || subst === undefined
          ? ifaceCall
          : substituteTypeNode(ifaceCall, subst),
      construct:
        ifaceConstruct === undefined || subst === undefined
          ? ifaceConstruct
          : substituteTypeNode(ifaceConstruct, subst),
      implicitIndex: false,
    });
    seen.delete(key);
    return mergeObjectShapes(shapes, false);
  }
  if (env.classDefinitions.has(type.name)) {
    return resolveClassObjectShape(
      type.name,
      type.arguments,
      env,
      seen,
      depth + 1,
    );
  }
  if (argCount === 0 && isStructuralErrorClass(type.name)) {
    return resolveIntrinsicErrorShape(type.name, type);
  }
  return undefined;
}

function unwrapTypeForPattern(
  type: TypeNode,
  env: ContractTypeEnvironment,
  depth: number = 0,
): TypeNode {
  if (depth > 16) return type;
  if (type.kind === "group")
    return unwrapTypeForPattern(type.type, env, depth + 1);
  if (type.kind === "named") {
    const argCount = type.arguments?.length ?? 0;
    if (type.name === "Readonly" && argCount === 1) {
      const inner = type.arguments?.[0];
      if (inner !== undefined) {
        const unwrapped = unwrapTypeForPattern(inner, env, depth + 1);
        if (unwrapped.kind === "array") return { ...unwrapped, readonly: true };
        if (unwrapped.kind === "tuple") return { ...unwrapped, readonly: true };
      }
    }
    const alias = env.aliases.get(type.name);
    if (alias !== undefined) {
      if (alias.typeParameters.length !== 0) {
        const subst = buildSubstitution(alias.typeParameters, type.arguments);
        if (subst !== undefined)
          return unwrapTypeForPattern(
            substituteTypeNode(alias.type, subst),
            env,
            depth + 1,
          );
      } else if (argCount === 0) {
        return unwrapTypeForPattern(alias.type, env, depth + 1);
      }
    }
  }
  return type;
}

function withUndefined(type: TypeNode): TypeNode {
  return {
    kind: "union",
    members: [
      type,
      { kind: "named", name: "undefined", start: type.start, end: type.end },
    ],
    start: type.start,
    end: type.end,
  };
}

export function derivePatternContracts(
  pattern: VariableBinding,
  type: TypeNode | undefined,
  env: ContractTypeEnvironment,
  onBinding: (binding: Binding, type: TypeNode) => void,
): void {
  if (type === undefined) return;
  if (pattern.kind !== "object-binding" && pattern.kind !== "array-binding") {
    onBinding(pattern, type);
    return;
  }
  const resolved = unwrapTypeForPattern(type, env);
  if (pattern.kind === "object-binding") {
    const shape = resolveObjectShape(resolved, env);
    if (shape === undefined) return;
    const consumed = new Set<string>();
    let hasComputed = false;
    for (const prop of pattern.properties) {
      if (prop === undefined) continue;
      if (prop.computed) {
        hasComputed = true;
        continue;
      }
      consumed.add(prop.name);
      let propType: TypeNode | undefined = undefined;
      let optional = false;
      for (const sig of shape.properties) {
        if (sig !== undefined && sig.name === prop.name) {
          propType = sig.type;
          optional = sig.optional === true;
          break;
        }
      }
      if (propType === undefined && shape.indexSignatures.length === 1) {
        const onlyIdx = shape.indexSignatures[0];
        if (onlyIdx !== undefined) {
          propType = onlyIdx.valueType;
          optional = true;
        }
      }
      if (propType === undefined) continue;
      const effective =
        optional && prop.binding.initializer === undefined
          ? withUndefined(propType)
          : propType;
      derivePatternContracts(prop.binding, effective, env, onBinding);
    }
    const objRest = pattern.rest;
    if (objRest !== undefined && !hasComputed) {
      const remaining: PropertySignature[] = [];
      for (const sig of shape.properties) {
        if (sig !== undefined && !consumed.has(sig.name)) remaining.push(sig);
      }
      const idxSigs = shape.indexSignatures;
      if (remaining.length > 0 || idxSigs.length > 0) {
        const restType: TypeNode = {
          kind: "object",
          properties: remaining,
          ...(idxSigs.length === 0 ? {} : { indexSignatures: idxSigs }),
          start: objRest.start,
          end: objRest.end,
        };
        onBinding(objRest, restType);
      }
    }
    return;
  }
  if (resolved.kind === "tuple") {
    if (resolved.variadic === true) return;
    for (let i = 0; i < pattern.elements.length; i++) {
      const elem = pattern.elements[i];
      if (elem === undefined) continue;
      const elemType = resolved.elements[i];
      if (elemType === undefined) continue;
      derivePatternContracts(elem, elemType, env, onBinding);
    }
    const tupleRest = pattern.rest;
    if (tupleRest !== undefined) {
      const restType: TypeNode = {
        kind: "tuple",
        elements: resolved.elements.slice(pattern.elements.length),
        start: tupleRest.start,
        end: tupleRest.end,
      };
      derivePatternContracts(tupleRest, restType, env, onBinding);
    }
    return;
  }
  let arrayElement: TypeNode | undefined = undefined;
  if (resolved.kind === "array") {
    arrayElement = resolved.element;
  } else if (
    resolved.kind === "named" &&
    (resolved.name === "Array" || resolved.name === "ReadonlyArray") &&
    (resolved.arguments?.length ?? 0) === 1
  ) {
    arrayElement = resolved.arguments?.[0];
  }
  if (arrayElement === undefined) return;
  for (const elem of pattern.elements) {
    if (elem === undefined) continue;
    const effective =
      elem.initializer === undefined
        ? withUndefined(arrayElement)
        : arrayElement;
    derivePatternContracts(elem, effective, env, onBinding);
  }
  const arrRest = pattern.rest;
  if (arrRest !== undefined) {
    const restType: TypeNode = {
      kind: "array",
      element: arrayElement,
      start: arrRest.start,
      end: arrRest.end,
    };
    derivePatternContracts(arrRest, restType, env, onBinding);
  }
}
