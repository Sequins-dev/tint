import { typeParameterCount, syntaxHash } from "@tint/typescript/syntax";
import {
  createKeyIndex,
  createStringIndex,
} from "@tint/foundation/collections/key-index";
import {
  rewriteModule,
  visitModule,
  type Module,
  type Statement,
  type Expression,
  type TypeNode,
  type TypeParameters,
  type Span,
  type BlockStatement,
} from "@tint/typescript/syntax";
import type {
  Binding as BoundBinding,
  BoundModule,
  FunctionBinding,
  Reference,
} from "@tint/typescript/binding";
type FunctionNode = Statement & { readonly kind: "function" };
export interface FunctionSpecialization {
  readonly source: FunctionNode;
  readonly arguments: readonly TypeNode[];
  readonly name: string;
}
export interface SpecializationOptions {
  readonly maxSpecializations?: number;
  readonly roots?: readonly {
    readonly function: number;
    readonly arguments: readonly TypeNode[];
  }[];
}
export type SpecializationCapability =
  | "generic-inference"
  | "indirect-generic-call"
  | "generic-function-value"
  | "generic-constraints";
export interface SpecializationError extends Span {
  readonly message: string;
  readonly fallback?: SpecializationFallback;
}
interface SpecializationFallback {
  readonly capability: SpecializationCapability;
  readonly owner: Span;
  readonly ownerKind: "module" | "function";
}
export type SpecializationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly module: Module;
        readonly specializations: readonly FunctionSpecialization[];
        readonly roots: readonly string[];
      };
    }
  | {
      readonly ok: false;
      readonly error: SpecializationError;
    };
/** Specialize explicit direct generic calls in a bound, import-free module. Rebind and check the output. */
export function specializeModule(
  module: Module,
  bound: BoundModule,
  options: SpecializationOptions = {},
): SpecializationResult {
  const maxSpecializations = options.maxSpecializations ?? 256;
  const rootNames: string[] = [];
  const abort = {},
    templates = new Map<number, FunctionNode>(),
    refs = createKeyIndex<Span, Reference>(syntaxHash),
    names = createStringIndex<number>();
  for (const ref of bound.references) {
    if (ref === undefined) throw "missing bound reference";
    refs.set(ref.node, ref);
    if (ref.global !== undefined) names.set(ref.global, 1);
  }
  for (const binding of bound.bindings) {
    if (binding === undefined) throw "missing binding";
    names.set(binding.name, 1);
  }
  const instances: FunctionSpecialization[] = [],
    keys = createStringIndex<string>(),
    generated: Statement[] = [];
  const templateScopes = createKeyIndex<
    FunctionNode,
    BlockStatement | undefined
  >(syntaxHash);
  const blockOrigins = createKeyIndex<BlockStatement, BlockStatement>(
    syntaxHash,
  );
  const localGenerated = createKeyIndex<BlockStatement, Statement[]>(
    syntaxHash,
  );
  let hasLocalGenerated = false;
  let failure: SpecializationError = { message: "", start: 0, end: 0 };
  function fail(node: Span, message: string): never {
    failure = { message, start: node.start, end: node.end };
    throw abort;
  }
  function unsupported(
    node: Span,
    message: string,
    capability: SpecializationCapability,
  ): never {
    let owner: Span | undefined;
    for (const frame of bound.functions)
      if (
        frame !== undefined &&
        frame.node.start <= node.start &&
        frame.node.end >= node.end &&
        (owner === undefined ||
          frame.node.end - frame.node.start < owner.end - owner.start)
      )
        owner = frame.node;
    const frame = owner ?? node;
    const location: Span = { start: frame.start, end: frame.end };
    const fallback: SpecializationFallback =
      owner === undefined
        ? { capability, owner: location, ownerKind: "module" }
        : { capability, owner: location, ownerKind: "function" };
    failure = { message, start: node.start, end: node.end, fallback };
    throw abort;
  }
  let keyDepth = 0;
  function key(t: TypeNode): string {
    if (++keyDepth > 256) fail(t, "generic type nesting limit exceeded");
    try {
      switch (t.kind) {
        case "named":
          return (
            "n" +
            (String(t.name.length) + ":" + t.name) +
            "[" +
            (t.arguments ?? []).map(key).join(",") +
            "]"
          );
        case "literal": {
          const value = t.value;
          const text =
            typeof value === "number"
              ? String(value)
              : typeof value === "boolean"
                ? String(value)
                : value;
          return "l" + typeof value + ":" + String(text.length) + ":" + text;
        }
        case "group":
          return key(t.type);
        case "indexed-access":
          return "i[" + key(t.object) + "," + key(t.index) + "]";
        case "tuple":
          return (
            (t.readonly ? "rt[" : "t[") + t.elements.map(key).join(",") + "]"
          );
        case "array":
          return (t.readonly ? "ra" : "a") + key(t.element);
        case "union":
        case "intersection":
          return t.kind + "[" + t.members.map(key).join(",") + "]";
        case "qualified-name":
        case "type-query":
          return (
            t.kind +
            "[" +
            t.parts.join(".") +
            "][" +
            (t.arguments ?? []).map(key).join(",") +
            "]"
          );
        case "import-type":
          return (
            "imp[" +
            (t.isTypeOf ? "typeof:" : "") +
            String(t.specifier.length) +
            ":" +
            t.specifier +
            ":" +
            (t.parts ?? []).join(".") +
            "][" +
            (t.arguments ?? []).map(key).join(",") +
            "]"
          );
        case "type-operator":
          return "op[" + t.operator + ":" + key(t.type) + "]";
        case "this-type":
          return "this";
        case "bigint-literal":
          return "bi[" + t.value + "]";
        case "template-literal":
          return (
            "tpl[" +
            t.parts.map((p) => String(p.length) + ":" + p).join(",") +
            "][" +
            t.types.map(key).join(",") +
            "]"
          );
        case "conditional":
          return (
            "cond[" +
            key(t.check) +
            ":" +
            key(t.extendsType) +
            "?" +
            key(t.trueType) +
            ":" +
            key(t.falseType) +
            "]"
          );
        case "infer":
          return (
            "infer[" +
            t.name +
            (t.constraint === undefined ? "" : ":" + key(t.constraint)) +
            "]"
          );
        case "mapped":
          return (
            "map[" +
            (t.readonly === undefined ? "" : t.readonly + ":") +
            t.parameter +
            ":" +
            key(t.constraint) +
            (t.nameType === undefined ? "" : ":as:" + key(t.nameType)) +
            (t.optional === undefined ? "" : ":opt:" + t.optional) +
            ":" +
            key(t.type) +
            "]"
          );
        case "type-predicate":
          return (
            "pred[" +
            (t.asserts ? "asserts:" : "") +
            t.parameter +
            (t.type === undefined ? "" : ":" + key(t.type)) +
            "]"
          );
        case "object": {
          const indices = t.indexSignatures;
          return (
            "o[" +
            (indices === undefined
              ? ""
              : indices
                  .map(
                    (index) =>
                      (index.readonly ? "ri:" : "i:") +
                      key(index.keyType) +
                      ":" +
                      key(index.valueType) +
                      ";",
                  )
                  .join("")) +
            (t.call === undefined ? "" : "call:" + key(t.call) + ";") +
            (t.construct === undefined
              ? ""
              : "construct:" + key(t.construct) + ";") +
            t.properties
              .map(
                (p) =>
                  String(p.name.length) +
                  ":" +
                  p.name +
                  ":" +
                  String(p.readonly) +
                  ":" +
                  (p.optional === undefined
                    ? "undefined"
                    : String(p.optional)) +
                  ":" +
                  key(p.type),
              )
              .join(",") +
            "]"
          );
        }
        case "function":
          if (typeParameterCount(t.typeParameters) !== 0)
            return fail(t, "generic signatures require specialization");
          return (
            "f" +
            (t.receiver === undefined ? "" : "this[" + key(t.receiver) + "]") +
            "[" +
            t.parameters
              .map(
                (p) =>
                  (p.optional ? "?" : "") +
                  (p.type === undefined
                    ? fail(p, "function type parameters require annotations")
                    : key(p.type)),
              )
              .join(",") +
            "]" +
            key(t.returnType)
          );
      }
    } finally {
      keyDepth--;
    }
  }
  function instantiate(
    id: number,
    args: readonly TypeNode[],
    node: Span,
  ): string {
    const template = templates.get(id);
    if (template === undefined)
      return unsupported(
        node,
        "type arguments require a direct generic function",
        "indirect-generic-call",
      );
    const parameters: TypeParameters | undefined = template.typeParameters;
    if (parameters === undefined) throw "specialization parameter invariant";
    if (args.length > parameters.length)
      return fail(node, "generic type argument count mismatch");
    const effectiveArgs: TypeNode[] = [];
    for (let i = 0; i < parameters.length; i++) {
      const parameter = parameters[i];
      if (parameter === undefined) throw "missing type parameter";
      const explicit = args[i];
      if (explicit !== undefined) {
        effectiveArgs.push(explicit);
      } else if (parameter.defaultType !== undefined) {
        effectiveArgs.push(parameter.defaultType);
      } else {
        return fail(node, "generic type argument count mismatch");
      }
    }
    const identity = String(id) + ":" + effectiveArgs.map(key).join(";");
    const existing = keys.get(identity);
    if (existing !== undefined) return existing;
    if (instances.length >= maxSpecializations)
      return fail(
        node,
        "generic specialization limit exceeded (" +
          String(maxSpecializations) +
          " instantiations; " +
          template.name +
          ")",
      );
    let name = "__tint_specialized_" + String(instances.length);
    while (names.has(name)) name += "_";
    names.set(name, 1);
    keys.set(identity, name);
    instances.push({ source: template, arguments: effectiveArgs, name });
    return name;
  }
  const annotatedBindings = new Map<number, TypeNode>();
  const functionReturnTypes = new Map<number, TypeNode>();
  const bindingByNode = createKeyIndex<Span, BoundBinding>(syntaxHash);
  for (const b of bound.bindings) {
    if (b !== undefined) bindingByNode.set(b.node, b);
  }
  visitModule(module, {
    statement: (node) => {
      if (node.kind === "function") {
        const b = bindingByNode.get(node);
        if (b !== undefined && node.returnType !== undefined)
          functionReturnTypes.set(b.id, node.returnType);
        for (const param of node.parameters) {
          if (param === undefined || param.kind === "pattern-parameter")
            continue;
          const pb = bindingByNode.get(param);
          if (pb !== undefined && param.type !== undefined)
            annotatedBindings.set(pb.id, param.type);
        }
      } else if (node.kind === "variable") {
        for (const decl of node.declarations) {
          if (
            decl === undefined ||
            decl.kind === "object-binding" ||
            decl.kind === "array-binding"
          )
            continue;
          const vb = bindingByNode.get(decl);
          if (vb !== undefined && decl.type !== undefined)
            annotatedBindings.set(vb.id, decl.type);
        }
      }
    },
  });
  function substituteTypeNode(
    node: TypeNode,
    substitutions: ReadonlyMap<string, TypeNode>,
  ): TypeNode {
    if (substitutions.size === 0) return node;
    if (node.kind === "named") {
      const replacement = substitutions.get(node.name);
      if (replacement !== undefined)
        return { ...replacement, start: node.start, end: node.end };
      if (node.arguments !== undefined && node.arguments.length > 0)
        return {
          ...node,
          arguments: node.arguments.map((arg) =>
            substituteTypeNode(arg, substitutions),
          ),
        };
      return node;
    }
    if (node.kind === "group")
      return { ...node, type: substituteTypeNode(node.type, substitutions) };
    if (node.kind === "array")
      return {
        ...node,
        element: substituteTypeNode(node.element, substitutions),
      };
    if (node.kind === "union")
      return {
        ...node,
        members: node.members.map((m) => substituteTypeNode(m, substitutions)),
      };
    if (node.kind === "intersection")
      return {
        ...node,
        members: node.members.map((m) => substituteTypeNode(m, substitutions)),
      };
    return node;
  }
  function inferExpressionType(
    originalArg: Expression,
    constrained: boolean,
    substitutions: ReadonlyMap<string, TypeNode>,
  ): TypeNode | undefined {
    let arg = originalArg;
    while (arg.kind === "group") arg = arg.expression;
    switch (arg.kind) {
      case "string":
        return constrained
          ? {
              kind: "literal",
              value: arg.value,
              start: arg.start,
              end: arg.end,
            }
          : { kind: "named", name: "string", start: arg.start, end: arg.end };
      case "number":
        return constrained
          ? {
              kind: "literal",
              value: arg.value,
              start: arg.start,
              end: arg.end,
            }
          : { kind: "named", name: "number", start: arg.start, end: arg.end };
      case "boolean":
        return constrained
          ? {
              kind: "literal",
              value: arg.value,
              start: arg.start,
              end: arg.end,
            }
          : { kind: "named", name: "boolean", start: arg.start, end: arg.end };
      case "null":
        return { kind: "named", name: "null", start: arg.start, end: arg.end };
      case "satisfies":
        return substituteTypeNode(arg.type, substitutions);
      case "new": {
        let ctor = arg.callee;
        while (ctor.kind === "group") ctor = ctor.expression;
        if (ctor.kind === "identifier") {
          const ref = refs.get(ctor);
          if (ref?.binding === undefined)
            return {
              kind: "named",
              name: ctor.name,
              start: arg.start,
              end: arg.end,
            };
        }
        return undefined;
      }
      case "identifier": {
        const ref = refs.get(arg);
        if (ref !== undefined && ref.binding !== undefined) {
          const declared = annotatedBindings.get(ref.binding);
          if (declared !== undefined)
            return substituteTypeNode(declared, substitutions);
        }
        return undefined;
      }
      case "call": {
        let fn = arg.callee;
        while (fn.kind === "group") fn = fn.expression;
        if (fn.kind === "identifier") {
          const ref = refs.get(fn);
          if (ref !== undefined && ref.binding !== undefined) {
            const ret = functionReturnTypes.get(ref.binding);
            if (ret !== undefined)
              return substituteTypeNode(ret, substitutions);
          }
        }
        return undefined;
      }
      default:
        return undefined;
    }
  }
  function matchParameterType(
    paramType: TypeNode,
    argType: TypeNode,
    paramNames: ReadonlySet<string>,
    inferred: Map<string, TypeNode>,
  ): void {
    let pt = paramType;
    while (pt.kind === "group") pt = pt.type;
    let at = argType;
    while (at.kind === "group") at = at.type;
    if (pt.kind === "named" && paramNames.has(pt.name)) {
      if (!inferred.has(pt.name)) inferred.set(pt.name, at);
      return;
    }
    if (pt.kind === "named" && at.kind === "named" && pt.name === at.name) {
      const ptArgs = pt.arguments,
        atArgs = at.arguments;
      if (
        ptArgs !== undefined &&
        atArgs !== undefined &&
        ptArgs.length === atArgs.length
      ) {
        for (let i = 0; i < ptArgs.length; i++) {
          const p = ptArgs[i],
            a = atArgs[i];
          if (p !== undefined && a !== undefined)
            matchParameterType(p, a, paramNames, inferred);
        }
      }
    } else if (pt.kind === "array" && at.kind === "array") {
      matchParameterType(pt.element, at.element, paramNames, inferred);
    }
  }
  function inferCallTypeArguments(
    template: FunctionNode,
    originalArgs: readonly Expression[],
    substitutions: ReadonlyMap<string, TypeNode>,
  ): readonly TypeNode[] | undefined {
    const typeParams: TypeParameters | undefined = template.typeParameters;
    if (typeParams === undefined) return undefined;
    if (typeParams.length === 0) return undefined;
    const paramNames = new Set<string>();
    const constrainedNames = new Set<string>();
    for (const tp of typeParams) {
      if (tp === undefined) continue;
      paramNames.add(tp.name);
      if (tp.constraint !== undefined) constrainedNames.add(tp.name);
    }
    const inferred = new Map<string, TypeNode>();
    for (let i = 0; i < template.parameters.length; i++) {
      const param = template.parameters[i];
      const arg = originalArgs[i];
      if (
        param === undefined ||
        arg === undefined ||
        param.kind === "pattern-parameter" ||
        param.rest === true ||
        arg.kind === "spread"
      )
        continue;
      const paramType = param.type;
      if (paramType === undefined) continue;
      const isDirectConstrained =
        paramType.kind === "named" && constrainedNames.has(paramType.name);
      const argType = inferExpressionType(
        arg,
        isDirectConstrained,
        substitutions,
      );
      if (argType !== undefined)
        matchParameterType(paramType, argType, paramNames, inferred);
    }
    const result: TypeNode[] = [];
    for (const tp of typeParams) {
      if (tp === undefined) return undefined;
      const found = inferred.get(tp.name) ?? tp.defaultType;
      if (found === undefined) return undefined;
      result.push(found);
    }
    return result;
  }
  function rewrite(
    statements: readonly Statement[],
    substitutions: ReadonlyMap<string, TypeNode>,
    root?: FunctionNode,
  ): readonly Statement[] {
    const allowed = createKeyIndex<Expression, number>(syntaxHash);
    // Mark the direct callee nodes before the postorder rewrite visits identifiers.
    visitModule(
      { ...module, statements },
      {
        descend: (node) =>
          node === root ||
          node.kind !== "function" ||
          !typeParameterCount(node.typeParameters),
        expression: (original) => {
          if (original.kind === "call") {
            let callee = original.callee;
            while (callee.kind === "group") callee = callee.expression;
            allowed.set(callee, 1);
          }
        },
      },
    );
    return rewriteModule(
      { ...module, statements },
      {
        descend: (node) =>
          node === root ||
          node.kind !== "function" ||
          !typeParameterCount(node.typeParameters),
        type: (mapped, _original) => {
          if (mapped.kind !== "named") return mapped;
          const replacement = substitutions.get(mapped.name);
          if (replacement === undefined) return mapped;
          if (mapped.arguments?.length)
            return fail(mapped, "type parameters cannot take type arguments");
          return { ...replacement, start: mapped.start, end: mapped.end };
        },
        statement: (mapped, original) => {
          if (
            original !== root &&
            original.kind === "function" &&
            typeParameterCount(original.typeParameters)
          )
            return { kind: "empty", start: original.start, end: original.end };
          if (
            substitutions.size &&
            (original.kind === "interface" || original.kind === "type-alias")
          )
            fail(
              original,
              "nested type declarations in generic functions are unsupported",
            );
          const result: Statement = { ...mapped };
          if (result.kind === "block" && original.kind === "block")
            blockOrigins.set(result, original);
          return result;
        },
        expression: (mapped, original) => {
          if (original.kind === "identifier") {
            const binding = refs.get(original)?.binding;
            if (
              binding !== undefined &&
              templates.has(binding) &&
              !allowed.has(original)
            )
              unsupported(
                original,
                "generic function values require specialization at a direct call",
                "generic-function-value",
              );
          }
          if (original.kind !== "call" || mapped.kind !== "call")
            return { ...mapped };
          let callee = original.callee;
          while (callee.kind === "group") callee = callee.expression;
          const binding =
            callee.kind === "identifier"
              ? refs.get(callee)?.binding
              : undefined;
          const template =
            binding === undefined ? undefined : templates.get(binding);
          if (template === undefined) {
            if (
              mapped.typeArguments?.length &&
              !(
                (callee.kind === "identifier" &&
                  callee.name === "Array" &&
                  binding === undefined) ||
                (callee.kind === "member" &&
                  (callee.property === "reduce" ||
                    callee.property === "reduceRight"))
              )
            )
              unsupported(
                original,
                "type arguments require a direct generic function",
                "indirect-generic-call",
              );
            return mapped;
          }
          let typeArguments = mapped.typeArguments;
          if (typeArguments === undefined || typeArguments.length === 0) {
            const inferred = inferCallTypeArguments(
              template,
              original.arguments,
              substitutions,
            );
            if (inferred === undefined)
              unsupported(
                original,
                "generic calls require explicit type arguments",
                "generic-inference",
              );
            typeArguments = inferred;
          }
          if (binding === undefined)
            fail(original, "specialization binding invariant");
          const name = instantiate(binding, typeArguments, original);
          return {
            ...mapped,
            typeArguments: [],
            callee: {
              kind: "identifier",
              name,
              start: original.callee.start,
              end: original.callee.end,
            },
          };
        },
      },
    ).statements;
  }
  try {
    if (module.imports.length)
      fail(module, "specialization requires resolved imports");
    if (!Number.isSafeInteger(maxSpecializations) || maxSpecializations < 0)
      fail(module, "invalid specialization limit");
    const functionBindingByNode = createKeyIndex<Span, BoundBinding>(
      syntaxHash,
    );
    for (const b of bound.bindings) {
      if (
        b !== undefined &&
        b.kind === "function" &&
        functionBindingByNode.get(b.node) === undefined
      )
        functionBindingByNode.set(b.node, b);
    }
    const functionById = new Map<number, FunctionBinding>();
    for (const f of bound.functions) {
      if (f !== undefined && !functionById.has(f.id)) functionById.set(f.id, f);
    }
    function register(
      nodes: readonly Statement[],
      scope: BlockStatement | undefined,
    ): void {
      for (const node of nodes) {
        if (node === undefined) throw "template statement invariant";
        if (node.kind !== "function") continue;
        const parameters: TypeParameters | undefined = node.typeParameters;
        if (parameters === undefined || parameters.length === 0) continue;
        const unique = new Set<string>();
        for (const parameter of parameters) {
          if (parameter === undefined) throw "missing type parameter";
          if (unique.has(parameter.name))
            fail(node, "duplicate type parameter");
          unique.add(parameter.name);
        }
        const binding = functionBindingByNode.get(node);
        if (binding === undefined)
          fail(node, "specialization binding graph mismatch");
        templates.set(binding.id, node);
        templateScopes.set(node, scope);
      }
    }
    register(module.statements, undefined);
    visitModule(module, {
      statement: (original) => {
        if (original.kind === "block") register(original.statements, original);
      },
    });
    for (const binding of bound.bindings) {
      if (binding === undefined) throw "missing binding";
      const template = templates.get(binding.id);
      if (template === undefined) continue;
      let owner = binding.owner;
      while (owner !== undefined) {
        const fn = bound.functions[owner];
        if (fn === undefined) fail(template, "specialization owner invariant");
        for (const [id, parentTemplate] of templates)
          if (parentTemplate === fn.node)
            fail(
              template,
              "nested generic functions inside generic functions require contextual specialization",
            );
        owner = fn.parent;
      }
    }
    for (const request of options.roots ?? []) {
      if (request === undefined) throw "missing specialization root";
      const fn = functionById.get(request.function);
      const binding =
        fn === undefined ? undefined : functionBindingByNode.get(fn.node);
      const template =
        binding === undefined ? undefined : templates.get(binding.id);
      if (
        binding === undefined ||
        template === undefined ||
        templateScopes.get(template) !== undefined
      )
        fail(
          module,
          "specialization root requires a top-level generic function",
        );
      rootNames.push(
        instantiate(binding.id, request.arguments, fn?.node ?? module),
      );
    }
    const statements = rewrite(
      module.statements.filter(
        (s) =>
          s !== undefined &&
          (s.kind !== "function" || !typeParameterCount(s.typeParameters)),
      ),
      new Map<string, TypeNode>(),
    );
    for (let i = 0; i < instances.length; i++) {
      const instance = instances[i];
      if (instance === undefined)
        fail(module, "specialization queue invariant");
      const parameters: TypeParameters | undefined =
        instance.source.typeParameters;
      if (parameters === undefined)
        fail(instance.source, "specialization parameter invariant");
      const substitutions = new Map<string, TypeNode>();
      for (let index = 0; index < parameters.length; index++) {
        const parameter = parameters[index],
          argument = instance.arguments[index];
        if (parameter === undefined || argument === undefined)
          fail(instance.source, "specialization argument invariant");
        substitutions.set(parameter.name, argument);
      }
      const rewritten = rewrite(
        [instance.source],
        substitutions,
        instance.source,
      )[0];
      if (rewritten?.kind !== "function")
        fail(instance.source, "specialization function invariant");
      const constraintChecks: Statement[] = [];
      for (let index = 0; index < parameters.length; index++) {
        const parameter = parameters[index],
          argument = instance.arguments[index];
        if (
          parameter === undefined ||
          argument === undefined ||
          parameter.constraint === undefined
        )
          continue;
        const boundConstraint = substituteTypeNode(
          parameter.constraint,
          substitutions,
        );
        const s = instance.source.start,
          e = instance.source.end;
        const paramName = "__tint_c_" + String(index);
        constraintChecks.push({
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [
            {
              kind: "binding",
              name: paramName,
              type: {
                kind: "function",
                parameters: [
                  {
                    kind: "binding",
                    name: "v",
                    type: argument,
                    optional: false,
                    rest: false,
                    start: s,
                    end: e,
                  },
                ],
                returnType: boundConstraint,
                start: s,
                end: e,
              },
              initializer: {
                kind: "arrow",
                async: false,
                parameters: [
                  {
                    kind: "binding",
                    name: "v",
                    type: argument,
                    optional: false,
                    rest: false,
                    start: s,
                    end: e,
                  },
                ],
                returnType: argument,
                body: { kind: "identifier", name: "v", start: s, end: e },
                start: s,
                end: e,
              },
              start: s,
              end: e,
            },
          ],
          start: s,
          end: e,
        });
      }
      let concreteBody = rewritten.body;
      if (constraintChecks.length > 0 && concreteBody.kind === "block") {
        const s = instance.source.start,
          e = instance.source.end;
        const guard: Statement = {
          kind: "if",
          test: { kind: "boolean", value: false, start: s, end: e },
          consequent: {
            kind: "block",
            statements: constraintChecks,
            start: s,
            end: e,
          },
          alternate: undefined,
          start: s,
          end: e,
        };
        const nextStatements: Statement[] = [guard];
        for (const stmt of concreteBody.statements)
          if (stmt !== undefined) nextStatements.push(stmt);
        concreteBody = { ...concreteBody, statements: nextStatements };
      }
      const concrete: FunctionNode = {
        ...rewritten,
        body: concreteBody,
        name: instance.name,
        exported: false,
        typeParameters: [],
      };
      const scope = templateScopes.get(instance.source);
      if (!templateScopes.has(instance.source))
        fail(instance.source, "template scope invariant");
      if (scope === undefined) generated.push(concrete);
      else {
        let declarations = localGenerated.get(scope);
        if (declarations === undefined) {
          declarations = [];
          localGenerated.set(scope, declarations);
        }
        hasLocalGenerated = true;
        declarations.push(concrete);
      }
    }
    const completedStatements: Statement[] = [];
    for (const statement of statements) {
      if (statement === undefined) throw "missing rewritten statement";
      completedStatements.push(statement);
    }
    for (const statement of generated) {
      if (statement === undefined) throw "missing generated statement";
      completedStatements.push(statement);
    }
    const completed = !hasLocalGenerated
      ? rewriteModule(
          { ...module, statements: completedStatements },
          { hashes: true },
        )
      : rewriteModule(
          { ...module, statements: completedStatements },
          {
            hashes: true,
            statement: (mapped, original) => {
              if (mapped.kind !== "block" || original.kind !== "block")
                return mapped;
              const scope = blockOrigins.get(original) ?? original;
              const declarations = localGenerated.get(scope);
              if (declarations === undefined) return mapped;
              const statements: Statement[] = [];
              for (const statement of mapped.statements) {
                if (statement === undefined) throw "missing block statement";
                if (statement.kind !== "empty") statements.push(statement);
              }
              for (const declaration of declarations) {
                if (declaration === undefined)
                  throw "missing generated declaration";
                statements.push(declaration);
              }
              return { ...mapped, statements };
            },
          },
        );
    return {
      ok: true,
      value: {
        // Local declarations are inserted by the postorder block callback above,
        // after that traversal has already assigned hashes to existing children.
        // Rehash only when local declarations were actually spliced in.
        module: !hasLocalGenerated
          ? completed
          : rewriteModule(completed, { hashes: true }),
        specializations: instances,
        roots: rootNames,
      },
    };
  } catch (error) {
    if (error === "syntax rewrite nesting limit exceeded")
      return {
        ok: false,
        error: {
          message: "syntax rewrite nesting limit exceeded",
          start: module.start,
          end: module.end,
        },
      };
    if (error !== abort) throw error;
    return { ok: false, error: failure };
  }
}
