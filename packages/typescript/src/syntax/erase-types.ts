import type {
  ArrayBindingPattern,
  Binding,
  BlockStatement,
  ClassDefinition,
  ClassElement,
  ExportBinding,
  Expression,
  ImportBinding,
  ImportDeclaration,
  Module,
  ObjectBinding,
  ObjectProperty,
  Parameter,
  Span,
  Statement,
  SwitchClause,
  VariableBinding,
} from "./model.ts";
import { bindingIdentifiers } from "./bindings.ts";
import { rewriteModule, visitModule } from "./rewrite.ts";

function isInstantiatedNamespaceBody(
  statements: readonly Statement[],
  knownTypes: Set<string>,
): boolean {
  for (const statement of statements) {
    if (statement === undefined) throw "type erasure statement invariant";
    switch (statement.kind) {
      case "interface":
      case "type-alias":
      case "empty":
        break;
      case "namespace":
        if (isInstantiatedNamespaceBody(statement.body, knownTypes))
          return true;
        break;
      case "import-equals": {
        const root = statement.parts[0];
        if (root === undefined || !knownTypes.has(root)) return true;
        break;
      }
      default:
        return true;
    }
  }
  return false;
}

/** Top-level names a module declares only as types (interfaces, type aliases,
 * and non-instantiated namespaces without a value declaration of the same
 * name). Exports of these names have no runtime binding. */
export function typeOnlyDeclarations(module: Module): Set<string> {
  const types = new Set<string>(),
    values = new Set<string>();
  const emptyTypes = new Set<string>();
  for (const statement of module.statements) {
    if (statement === undefined) throw "type erasure statement invariant";
    switch (statement.kind) {
      case "interface":
      case "type-alias":
        types.add(statement.name);
        break;
      case "function":
      case "class":
        values.add(statement.name);
        break;
      case "variable":
        for (const declaration of statement.declarations) {
          if (declaration === undefined) throw "type erasure binding invariant";
          for (const identifier of bindingIdentifiers(declaration))
            if (identifier !== undefined) values.add(identifier.name);
        }
        break;
      case "namespace":
        if (isInstantiatedNamespaceBody(statement.body, emptyTypes))
          values.add(statement.name);
        else types.add(statement.name);
        break;
      case "import-equals":
        values.add(statement.local);
        break;
      case "import":
        if (statement.declaration.typeOnly) break;
        for (const binding of statement.declaration.bindings)
          if (binding !== undefined && !binding.typeOnly)
            values.add(binding.local);
        break;
      default:
        break;
    }
  }
  // Resolve import-equals and namespaces whose targets are purely type-only.
  let changed = true;
  while (changed) {
    changed = false;
    const onlyTypes = new Set<string>();
    for (const name of types) if (!values.has(name)) onlyTypes.add(name);
    for (const statement of module.statements) {
      if (statement === undefined) continue;
      if (statement.kind === "import-equals") {
        const root = statement.parts[0];
        if (
          root !== undefined &&
          onlyTypes.has(root) &&
          values.has(statement.local)
        ) {
          values.delete(statement.local);
          types.add(statement.local);
          changed = true;
        }
      } else if (statement.kind === "namespace") {
        if (
          values.has(statement.name) &&
          !isInstantiatedNamespaceBody(statement.body, onlyTypes)
        ) {
          values.delete(statement.name);
          types.add(statement.name);
          changed = true;
        }
      }
    }
  }
  const result = new Set<string>();
  for (const name of types) if (!values.has(name)) result.add(name);
  return result;
}

export interface TypeErasureOptions {
  /** True when the module that `specifier` resolves to exports `name` only
   * as a type. Unknown modules return false: the binding is kept. */
  readonly typeExport?: (specifier: string, name: string) => boolean;
}

function entityMemberExpression(
  parts: readonly string[],
  allocSpan: () => Span,
): Expression {
  const first = parts[0];
  if (first === undefined) throw "import-equals entity invariant";
  const rootSpan = allocSpan();
  let expr: Expression = {
    kind: "identifier",
    name: first,
    start: rootSpan.start,
    end: rootSpan.end,
  };
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined) throw "import-equals part invariant";
    const memberSpan = allocSpan();
    expr = {
      kind: "member",
      object: expr,
      property: part,
      start: memberSpan.start,
      end: memberSpan.end,
    };
  }
  return expr;
}

function bindingNamesOf(binding: VariableBinding, out: Set<string>): void {
  for (const id of bindingIdentifiers(binding))
    if (id !== undefined) out.add(id.name);
}

function parameterNamesOf(
  parameters: readonly Parameter[],
  out: Set<string>,
): void {
  for (const param of parameters) {
    if (param === undefined) continue;
    if (param.kind === "pattern-parameter") bindingNamesOf(param.pattern, out);
    else out.add(param.name);
  }
}

function collectBlockLexicalNames(
  statements: readonly Statement[],
  out: Set<string>,
): void {
  for (const stmt of statements) {
    if (stmt === undefined) continue;
    if (stmt.kind === "variable" && stmt.mode !== "var") {
      for (const decl of stmt.declarations)
        if (decl !== undefined) bindingNamesOf(decl, out);
    } else if (stmt.kind === "class" || stmt.kind === "function") {
      out.add(stmt.name);
    }
  }
}

function collectFunctionScopeNames(
  statements: readonly Statement[],
  out: Set<string>,
): void {
  for (const stmt of statements) {
    if (stmt === undefined) continue;
    switch (stmt.kind) {
      case "variable":
        for (const decl of stmt.declarations)
          if (decl !== undefined) bindingNamesOf(decl, out);
        break;
      case "function":
      case "class":
      case "namespace":
        out.add(stmt.name);
        break;
      case "import-equals":
        out.add(stmt.local);
        break;
      case "block":
        collectFunctionScopeNames(stmt.statements, out);
        break;
      case "if":
        collectFunctionScopeNames([stmt.consequent], out);
        if (stmt.alternate !== undefined)
          collectFunctionScopeNames([stmt.alternate], out);
        break;
      case "while":
      case "do-while":
      case "with":
      case "label":
        collectFunctionScopeNames([stmt.body], out);
        break;
      case "for":
        if (stmt.initializer !== undefined)
          collectFunctionScopeNames([stmt.initializer], out);
        collectFunctionScopeNames([stmt.body], out);
        break;
      case "for-in":
      case "for-of":
        if (stmt.mode === "var") bindingNamesOf(stmt.binding, out);
        collectFunctionScopeNames([stmt.body], out);
        break;
      case "try":
        collectFunctionScopeNames(stmt.body.statements, out);
        if (stmt.handler !== undefined)
          collectFunctionScopeNames(stmt.handler.body.statements, out);
        if (stmt.finalizer !== undefined)
          collectFunctionScopeNames(stmt.finalizer.statements, out);
        break;
      case "switch":
        for (const clause of stmt.clauses)
          if (clause !== undefined)
            collectFunctionScopeNames(clause.statements, out);
        break;
      default:
        break;
    }
  }
}

function collectVarNames(
  statements: readonly Statement[],
  out: Set<string>,
): void {
  for (const stmt of statements) {
    if (stmt === undefined) continue;
    switch (stmt.kind) {
      case "variable":
        if (stmt.mode === "var" && !stmt.exported) {
          for (const decl of stmt.declarations)
            if (decl !== undefined) bindingNamesOf(decl, out);
        }
        break;
      case "block":
        collectVarNames(stmt.statements, out);
        break;
      case "if":
        collectVarNames([stmt.consequent], out);
        if (stmt.alternate !== undefined)
          collectVarNames([stmt.alternate], out);
        break;
      case "while":
      case "do-while":
      case "with":
      case "label":
        collectVarNames([stmt.body], out);
        break;
      case "for":
        if (stmt.initializer !== undefined)
          collectVarNames([stmt.initializer], out);
        collectVarNames([stmt.body], out);
        break;
      case "for-in":
      case "for-of":
        if (stmt.mode === "var") bindingNamesOf(stmt.binding, out);
        collectVarNames([stmt.body], out);
        break;
      case "try":
        collectVarNames(stmt.body.statements, out);
        if (stmt.handler !== undefined)
          collectVarNames(stmt.handler.body.statements, out);
        if (stmt.finalizer !== undefined)
          collectVarNames(stmt.finalizer.statements, out);
        break;
      case "switch":
        for (const clause of stmt.clauses)
          if (clause !== undefined) collectVarNames(clause.statements, out);
        break;
      default:
        break;
    }
  }
}

interface NamespaceExportInfo {
  readonly members: Set<string>;
  readonly children: Map<string, NamespaceExportInfo>;
}

function isEnumIifeFor(stmt: Statement | undefined, name: string): boolean {
  if (stmt === undefined || stmt.kind !== "expression") return false;
  const call = stmt.expression;
  if (call.kind !== "call" || call.arguments.length !== 1) return false;
  const callee = call.callee;
  if (callee.kind !== "group") return false;
  const fn = callee.expression;
  if (fn.kind !== "function-expression" || fn.parameters.length !== 1)
    return false;
  const param = fn.parameters[0];
  if (
    param === undefined ||
    param.kind === "pattern-parameter" ||
    param.name !== name
  )
    return false;
  const arg = call.arguments[0];
  if (arg === undefined || arg.kind !== "binary" || arg.operator !== "||")
    return false;
  const left = arg.left;
  if (left.kind !== "identifier" || left.name !== name) return false;
  const right = arg.right;
  if (right.kind !== "group") return false;
  const assign = right.expression;
  if (assign.kind !== "assignment") return false;
  const target = assign.target;
  if (target.kind !== "identifier" || target.name !== name) return false;
  const value = assign.value;
  return value.kind === "object" && value.properties.length === 0;
}

function exportedEnumPairName(
  declStmt: Statement | undefined,
  nextStmt: Statement | undefined,
): string | undefined {
  if (
    declStmt === undefined ||
    declStmt.kind !== "variable" ||
    !declStmt.exported ||
    declStmt.declarations.length !== 1
  )
    return undefined;
  const decl = declStmt.declarations[0];
  if (
    decl === undefined ||
    decl.kind === "object-binding" ||
    decl.kind === "array-binding" ||
    decl.initializer !== undefined
  )
    return undefined;
  return isEnumIifeFor(nextStmt, decl.name) ? decl.name : undefined;
}

function rewriteEnumIifeForNamespace(
  stmt: Statement,
  nsName: string,
  enumName: string,
  allocSpan: () => Span,
): Statement {
  if (stmt.kind !== "expression") return stmt;
  const call = stmt.expression;
  if (call.kind !== "call") return stmt;
  const emptyObject: Expression = {
    kind: "object",
    properties: [],
    ...allocSpan(),
  };
  const leftProp: Expression = {
    kind: "member",
    object: { kind: "identifier", name: nsName, ...allocSpan() },
    property: enumName,
    ...allocSpan(),
  };
  const rightProp: Expression = {
    kind: "member",
    object: { kind: "identifier", name: nsName, ...allocSpan() },
    property: enumName,
    ...allocSpan(),
  };
  const propOrEmpty: Expression = {
    kind: "binary",
    operator: "||",
    left: leftProp,
    right: {
      kind: "group",
      expression: {
        kind: "assignment",
        target: rightProp,
        value: emptyObject,
        ...allocSpan(),
      },
      ...allocSpan(),
    },
    ...allocSpan(),
  };
  const boundArg: Expression = {
    kind: "assignment",
    target: { kind: "identifier", name: enumName, ...allocSpan() },
    value: propOrEmpty,
    ...allocSpan(),
  };
  const rewrittenCall: Expression = {
    ...call,
    arguments: [boundArg],
  };
  return {
    ...stmt,
    expression: rewrittenCall,
  };
}

function collectNamespaceExportInto(
  body: readonly Statement[],
  knownTypes: Set<string>,
  info: NamespaceExportInfo,
): void {
  for (const inner of body) {
    if (inner === undefined) continue;
    switch (inner.kind) {
      case "variable":
        if (inner.exported) {
          for (const decl of inner.declarations)
            if (decl !== undefined) bindingNamesOf(decl, info.members);
        }
        break;
      case "function":
      case "class":
        if (inner.exported) info.members.add(inner.name);
        break;
      case "import-equals":
        if (inner.exported) {
          const root = inner.parts[0];
          if (root === undefined || !knownTypes.has(root))
            info.members.add(inner.local);
        }
        break;
      case "namespace":
        if (
          inner.exported &&
          isInstantiatedNamespaceBody(inner.body, knownTypes)
        ) {
          info.members.add(inner.name);
          let child = info.children.get(inner.name);
          if (child === undefined) {
            child = {
              members: new Set<string>(),
              children: new Map<string, NamespaceExportInfo>(),
            };
            info.children.set(inner.name, child);
          }
          collectNamespaceExportInto(inner.body, knownTypes, child);
        }
        break;
      default:
        break;
    }
  }
}

function collectLocalNamespaceExports(
  statements: readonly Statement[],
  knownTypes: Set<string>,
): Map<string, NamespaceExportInfo> {
  const map = new Map<string, NamespaceExportInfo>();
  for (const stmt of statements) {
    if (stmt === undefined || stmt.kind !== "namespace") continue;
    if (!isInstantiatedNamespaceBody(stmt.body, knownTypes)) continue;
    let info = map.get(stmt.name);
    if (info === undefined) {
      info = {
        members: new Set<string>(),
        children: new Map<string, NamespaceExportInfo>(),
      };
      map.set(stmt.name, info);
    }
    collectNamespaceExportInto(stmt.body, knownTypes, info);
  }
  return map;
}

function collectNamespaceBodyDeclaredNames(
  body: readonly Statement[],
  out: Set<string>,
): void {
  for (const inner of body) {
    if (inner === undefined) continue;
    switch (inner.kind) {
      case "variable":
        for (const decl of inner.declarations)
          if (decl !== undefined) bindingNamesOf(decl, out);
        break;
      case "function":
      case "class":
      case "namespace":
        out.add(inner.name);
        break;
      case "import-equals":
        out.add(inner.local);
        break;
      default:
        break;
    }
  }
  collectVarNames(body, out);
}

function copyStringSet(source: Set<string>): Set<string> {
  const copy = new Set<string>();
  for (const name of source) copy.add(name);
  return copy;
}

function withAdded(base: Set<string>, extra: Set<string>): Set<string> {
  if (extra.size === 0) return base;
  const merged = copyStringSet(base);
  for (const name of extra) merged.add(name);
  return merged;
}

/** Rewrites unqualified references to exported namespace variables (`x` -> `N.x`)
 * while respecting inner scope shadowing. */
function rewriteNamespaceRefsInExpression(
  node: Expression,
  nsName: string,
  exportedVars: Set<string>,
  shadowed: Set<string>,
): Expression {
  switch (node.kind) {
    case "identifier":
      if (exportedVars.has(node.name) && !shadowed.has(node.name))
        return {
          kind: "member",
          object: {
            kind: "identifier",
            name: nsName,
            start: node.start,
            end: node.end,
          },
          property: node.name,
          start: node.start,
          end: node.end,
        };
      return node;
    case "bigint":
    case "regexp":
    case "number":
    case "string":
    case "boolean":
    case "elision":
    case "new-target":
    case "import-meta":
    case "super":
    case "this":
    case "null":
      return node;
    case "group":
    case "await":
      return {
        ...node,
        expression: rewriteNamespaceRefsInExpression(
          node.expression,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "yield":
      return {
        ...node,
        expression:
          node.expression === undefined
            ? undefined
            : rewriteNamespaceRefsInExpression(
                node.expression,
                nsName,
                exportedVars,
                shadowed,
              ),
      };
    case "spread":
      return {
        ...node,
        value: rewriteNamespaceRefsInExpression(
          node.value,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "unary":
      return {
        ...node,
        operand: rewriteNamespaceRefsInExpression(
          node.operand,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "binary":
      return {
        ...node,
        left: rewriteNamespaceRefsInExpression(
          node.left,
          nsName,
          exportedVars,
          shadowed,
        ),
        right: rewriteNamespaceRefsInExpression(
          node.right,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "assignment":
    case "compound":
      return {
        ...node,
        target: rewriteNamespaceRefsInExpression(
          node.target,
          nsName,
          exportedVars,
          shadowed,
        ),
        value: rewriteNamespaceRefsInExpression(
          node.value,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "update":
      return {
        ...node,
        target: rewriteNamespaceRefsInExpression(
          node.target,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "conditional":
      return {
        ...node,
        test: rewriteNamespaceRefsInExpression(
          node.test,
          nsName,
          exportedVars,
          shadowed,
        ),
        consequent: rewriteNamespaceRefsInExpression(
          node.consequent,
          nsName,
          exportedVars,
          shadowed,
        ),
        alternate: rewriteNamespaceRefsInExpression(
          node.alternate,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "member":
    case "private-in":
      return {
        ...node,
        object: rewriteNamespaceRefsInExpression(
          node.object,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "index":
      return {
        ...node,
        object: rewriteNamespaceRefsInExpression(
          node.object,
          nsName,
          exportedVars,
          shadowed,
        ),
        index: rewriteNamespaceRefsInExpression(
          node.index,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "call":
    case "new":
      return {
        ...node,
        callee: rewriteNamespaceRefsInExpression(
          node.callee,
          nsName,
          exportedVars,
          shadowed,
        ),
        arguments: node.arguments.map((arg) =>
          rewriteNamespaceRefsInExpression(arg, nsName, exportedVars, shadowed),
        ),
      };
    case "array":
      return {
        ...node,
        elements: node.elements.map((el) =>
          rewriteNamespaceRefsInExpression(el, nsName, exportedVars, shadowed),
        ),
      };
    case "object":
      return {
        ...node,
        properties: node.properties.map((prop): ObjectProperty => {
          if (prop.kind === "spread")
            return {
              ...prop,
              value: rewriteNamespaceRefsInExpression(
                prop.value,
                nsName,
                exportedVars,
                shadowed,
              ),
            };
          const mappedValue = rewriteNamespaceRefsInExpression(
            prop.value,
            nsName,
            exportedVars,
            shadowed,
          );
          return {
            ...prop,
            shorthand: prop.shorthand && mappedValue === prop.value,
            ...(prop.keyExpression === undefined
              ? {}
              : {
                  keyExpression: rewriteNamespaceRefsInExpression(
                    prop.keyExpression,
                    nsName,
                    exportedVars,
                    shadowed,
                  ),
                }),
            value: mappedValue,
          };
        }),
      };
    case "template-expression":
      return {
        ...node,
        substitutions: node.substitutions.map((s) =>
          rewriteNamespaceRefsInExpression(s, nsName, exportedVars, shadowed),
        ),
      };
    case "tagged-template":
      return {
        ...node,
        tag: rewriteNamespaceRefsInExpression(
          node.tag,
          nsName,
          exportedVars,
          shadowed,
        ),
        template: {
          ...node.template,
          substitutions: node.template.substitutions.map((s) =>
            rewriteNamespaceRefsInExpression(s, nsName, exportedVars, shadowed),
          ),
        },
      };
    case "import-call":
      return {
        ...node,
        specifier: rewriteNamespaceRefsInExpression(
          node.specifier,
          nsName,
          exportedVars,
          shadowed,
        ),
        options:
          node.options === undefined
            ? undefined
            : rewriteNamespaceRefsInExpression(
                node.options,
                nsName,
                exportedVars,
                shadowed,
              ),
      };
    case "satisfies":
      return {
        ...node,
        expression: rewriteNamespaceRefsInExpression(
          node.expression,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "arrow": {
      const inner = new Set<string>();
      parameterNamesOf(node.parameters, inner);
      const paramShadowed = withAdded(shadowed, inner);
      const mappedParams = rewriteNamespaceRefsInParameters(
        node.parameters,
        nsName,
        exportedVars,
        paramShadowed,
      );
      const arrowBody = node.body;
      if (arrowBody.kind === "block") {
        collectFunctionScopeNames(arrowBody.statements, inner);
        const bodyShadowed = withAdded(shadowed, inner);
        const mappedBody: BlockStatement = {
          ...arrowBody,
          statements: arrowBody.statements.map((s) =>
            rewriteNamespaceRefsInStatement(
              s,
              nsName,
              exportedVars,
              bodyShadowed,
              undefined,
            ),
          ),
        };
        return {
          ...node,
          parameters: mappedParams,
          body: mappedBody,
        };
      }
      return {
        ...node,
        parameters: mappedParams,
        body: rewriteNamespaceRefsInExpression(
          arrowBody,
          nsName,
          exportedVars,
          paramShadowed,
        ),
      };
    }
    case "function-expression": {
      const inner = new Set<string>();
      if (node.name !== undefined) inner.add(node.name);
      parameterNamesOf(node.parameters, inner);
      const paramShadowed = withAdded(shadowed, inner);
      const mappedParams = rewriteNamespaceRefsInParameters(
        node.parameters,
        nsName,
        exportedVars,
        paramShadowed,
      );
      collectFunctionScopeNames(node.body.statements, inner);
      const bodyShadowed = withAdded(shadowed, inner);
      return {
        ...node,
        parameters: mappedParams,
        body: {
          ...node.body,
          statements: node.body.statements.map((s) =>
            rewriteNamespaceRefsInStatement(
              s,
              nsName,
              exportedVars,
              bodyShadowed,
              undefined,
            ),
          ),
        },
      };
    }
    case "class-expression":
      return {
        ...node,
        definition: rewriteNamespaceRefsInClass(
          node.definition,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
  }
}

function rewriteNamespaceRefsInBinding(
  binding: VariableBinding,
  nsName: string,
  exportedVars: Set<string>,
  shadowed: Set<string>,
): VariableBinding {
  if (binding.kind === "array-binding")
    return {
      ...binding,
      elements: binding.elements.map((el) =>
        el === undefined
          ? undefined
          : rewriteNamespaceRefsInBinding(el, nsName, exportedVars, shadowed),
      ),
      ...(binding.rest === undefined
        ? {}
        : {
            rest: rewriteNamespaceRefsInBinding(
              binding.rest,
              nsName,
              exportedVars,
              shadowed,
            ),
          }),
      initializer:
        binding.initializer === undefined
          ? undefined
          : rewriteNamespaceRefsInExpression(
              binding.initializer,
              nsName,
              exportedVars,
              shadowed,
            ),
    };
  if (binding.kind === "object-binding")
    return {
      ...binding,
      properties: binding.properties.map((prop) => ({
        ...prop,
        ...(prop.keyExpression === undefined
          ? {}
          : {
              keyExpression: rewriteNamespaceRefsInExpression(
                prop.keyExpression,
                nsName,
                exportedVars,
                shadowed,
              ),
            }),
        binding: rewriteNamespaceRefsInBinding(
          prop.binding,
          nsName,
          exportedVars,
          shadowed,
        ),
      })),
      initializer:
        binding.initializer === undefined
          ? undefined
          : rewriteNamespaceRefsInExpression(
              binding.initializer,
              nsName,
              exportedVars,
              shadowed,
            ),
    };
  return {
    ...binding,
    initializer:
      binding.initializer === undefined
        ? undefined
        : rewriteNamespaceRefsInExpression(
            binding.initializer,
            nsName,
            exportedVars,
            shadowed,
          ),
  };
}

function rewriteNamespaceRefsInParameters(
  params: readonly Parameter[],
  nsName: string,
  exportedVars: Set<string>,
  shadowed: Set<string>,
): readonly Parameter[] {
  return params.map((param): Parameter => {
    const initializer =
      param.initializer === undefined
        ? undefined
        : rewriteNamespaceRefsInExpression(
            param.initializer,
            nsName,
            exportedVars,
            shadowed,
          );
    if (param.kind === "pattern-parameter") {
      const mapped = rewriteNamespaceRefsInBinding(
        param.pattern,
        nsName,
        exportedVars,
        shadowed,
      );
      if (mapped.kind !== "object-binding" && mapped.kind !== "array-binding")
        throw "parameter pattern invariant";
      return { ...param, pattern: mapped, initializer };
    }
    return { ...param, initializer };
  });
}

function rewriteNamespaceRefsInClass(
  def: ClassDefinition,
  nsName: string,
  exportedVars: Set<string>,
  shadowed: Set<string>,
): ClassDefinition {
  const inner = new Set<string>();
  if (def.name !== undefined) inner.add(def.name);
  const classShadowed = withAdded(shadowed, inner);
  return {
    ...def,
    ...(def.decorators === undefined
      ? {}
      : {
          decorators: def.decorators.map((d) =>
            rewriteNamespaceRefsInExpression(d, nsName, exportedVars, shadowed),
          ),
        }),
    heritage:
      def.heritage === undefined
        ? undefined
        : rewriteNamespaceRefsInExpression(
            def.heritage,
            nsName,
            exportedVars,
            shadowed,
          ),
    elements: def.elements.map((el): ClassElement => {
      if (el.kind === "static-block") {
        const blockNames = new Set<string>();
        collectFunctionScopeNames(el.body.statements, blockNames);
        const blockShadowed = withAdded(classShadowed, blockNames);
        return {
          ...el,
          body: {
            ...el.body,
            statements: el.body.statements.map((s) =>
              rewriteNamespaceRefsInStatement(
                s,
                nsName,
                exportedVars,
                blockShadowed,
                undefined,
              ),
            ),
          },
        };
      }
      const mappedKey = el.computed
        ? rewriteNamespaceRefsInExpression(
            el.key,
            nsName,
            exportedVars,
            classShadowed,
          )
        : el.key;
      const mappedDecorators =
        el.decorators === undefined
          ? undefined
          : el.decorators.map((d) =>
              rewriteNamespaceRefsInExpression(
                d,
                nsName,
                exportedVars,
                classShadowed,
              ),
            );
      if (el.kind === "field")
        return {
          ...el,
          key: mappedKey,
          ...(mappedDecorators === undefined
            ? {}
            : { decorators: mappedDecorators }),
          initializer:
            el.initializer === undefined
              ? undefined
              : rewriteNamespaceRefsInExpression(
                  el.initializer,
                  nsName,
                  exportedVars,
                  classShadowed,
                ),
        };
      const methodNames = new Set<string>();
      parameterNamesOf(el.parameters, methodNames);
      const paramShadowed = withAdded(classShadowed, methodNames);
      const mappedParams = rewriteNamespaceRefsInParameters(
        el.parameters,
        nsName,
        exportedVars,
        paramShadowed,
      );
      let mappedBody: BlockStatement | undefined = el.body;
      if (mappedBody !== undefined) {
        collectFunctionScopeNames(mappedBody.statements, methodNames);
        const bodyShadowed = withAdded(classShadowed, methodNames);
        mappedBody = {
          ...mappedBody,
          statements: mappedBody.statements.map((s) =>
            rewriteNamespaceRefsInStatement(
              s,
              nsName,
              exportedVars,
              bodyShadowed,
              undefined,
            ),
          ),
        };
      }
      return {
        ...el,
        key: mappedKey,
        ...(mappedDecorators === undefined
          ? {}
          : { decorators: mappedDecorators }),
        parameters: mappedParams,
        body: mappedBody,
      };
    }),
  };
}

function rewriteNamespaceRefsInStatement(
  node: Statement,
  nsName: string,
  exportedVars: Set<string>,
  shadowed: Set<string>,
  childNamespaces: Map<string, NamespaceExportInfo> | undefined,
): Statement {
  switch (node.kind) {
    case "block": {
      const local = new Set<string>();
      collectBlockLexicalNames(node.statements, local);
      const blockShadowed = withAdded(shadowed, local);
      return {
        ...node,
        statements: node.statements.map((s) =>
          rewriteNamespaceRefsInStatement(
            s,
            nsName,
            exportedVars,
            blockShadowed,
            undefined,
          ),
        ),
      };
    }
    case "variable":
      return {
        ...node,
        declarations: node.declarations.map((d) =>
          rewriteNamespaceRefsInBinding(d, nsName, exportedVars, shadowed),
        ),
      };
    case "function": {
      const inner = new Set<string>();
      parameterNamesOf(node.parameters, inner);
      const paramShadowed = withAdded(shadowed, inner);
      const mappedParams = rewriteNamespaceRefsInParameters(
        node.parameters,
        nsName,
        exportedVars,
        paramShadowed,
      );
      const fnBody = node.body;
      if (fnBody.kind === "block") {
        collectFunctionScopeNames(fnBody.statements, inner);
        const bodyShadowed = withAdded(shadowed, inner);
        const mappedBody: BlockStatement = {
          ...fnBody,
          statements: fnBody.statements.map((s) =>
            rewriteNamespaceRefsInStatement(
              s,
              nsName,
              exportedVars,
              bodyShadowed,
              undefined,
            ),
          ),
        };
        return {
          ...node,
          parameters: mappedParams,
          body: mappedBody,
        };
      }
      return {
        ...node,
        parameters: mappedParams,
        body: rewriteNamespaceRefsInStatement(
          fnBody,
          nsName,
          exportedVars,
          paramShadowed,
          undefined,
        ),
      };
    }
    case "class":
      return {
        ...node,
        definition: rewriteNamespaceRefsInClass(
          node.definition,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "expression":
    case "throw":
      return {
        ...node,
        expression: rewriteNamespaceRefsInExpression(
          node.expression,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    case "return":
      return {
        ...node,
        expression:
          node.expression === undefined
            ? undefined
            : rewriteNamespaceRefsInExpression(
                node.expression,
                nsName,
                exportedVars,
                shadowed,
              ),
      };
    case "if":
      return {
        ...node,
        test: rewriteNamespaceRefsInExpression(
          node.test,
          nsName,
          exportedVars,
          shadowed,
        ),
        consequent: rewriteNamespaceRefsInStatement(
          node.consequent,
          nsName,
          exportedVars,
          shadowed,
          undefined,
        ),
        alternate:
          node.alternate === undefined
            ? undefined
            : rewriteNamespaceRefsInStatement(
                node.alternate,
                nsName,
                exportedVars,
                shadowed,
                undefined,
              ),
      };
    case "while":
    case "do-while":
      return {
        ...node,
        test: rewriteNamespaceRefsInExpression(
          node.test,
          nsName,
          exportedVars,
          shadowed,
        ),
        body: rewriteNamespaceRefsInStatement(
          node.body,
          nsName,
          exportedVars,
          shadowed,
          undefined,
        ),
      };
    case "with":
      return {
        ...node,
        object: rewriteNamespaceRefsInExpression(
          node.object,
          nsName,
          exportedVars,
          shadowed,
        ),
        body: rewriteNamespaceRefsInStatement(
          node.body,
          nsName,
          exportedVars,
          shadowed,
          undefined,
        ),
      };
    case "label":
      return {
        ...node,
        body: rewriteNamespaceRefsInStatement(
          node.body,
          nsName,
          exportedVars,
          shadowed,
          undefined,
        ),
      };
    case "for": {
      const local = new Set<string>();
      const forInit = node.initializer;
      if (
        forInit !== undefined &&
        forInit.kind === "variable" &&
        forInit.mode !== "var"
      ) {
        for (const decl of forInit.declarations)
          if (decl !== undefined) bindingNamesOf(decl, local);
      }
      const loopShadowed = withAdded(shadowed, local);
      return {
        ...node,
        initializer:
          node.initializer === undefined
            ? undefined
            : rewriteNamespaceRefsInStatement(
                node.initializer,
                nsName,
                exportedVars,
                shadowed,
                undefined,
              ),
        test:
          node.test === undefined
            ? undefined
            : rewriteNamespaceRefsInExpression(
                node.test,
                nsName,
                exportedVars,
                loopShadowed,
              ),
        update:
          node.update === undefined
            ? undefined
            : rewriteNamespaceRefsInExpression(
                node.update,
                nsName,
                exportedVars,
                loopShadowed,
              ),
        body: rewriteNamespaceRefsInStatement(
          node.body,
          nsName,
          exportedVars,
          loopShadowed,
          undefined,
        ),
      };
    }
    case "for-in":
    case "for-of": {
      const local = new Set<string>();
      if (node.mode !== "var") bindingNamesOf(node.binding, local);
      const loopShadowed = withAdded(shadowed, local);
      return {
        ...node,
        binding: rewriteNamespaceRefsInBinding(
          node.binding,
          nsName,
          exportedVars,
          shadowed,
        ),
        iterable: rewriteNamespaceRefsInExpression(
          node.iterable,
          nsName,
          exportedVars,
          shadowed,
        ),
        body: rewriteNamespaceRefsInStatement(
          node.body,
          nsName,
          exportedVars,
          loopShadowed,
          undefined,
        ),
      };
    }
    case "for-in-assignment":
    case "for-of-assignment":
      return {
        ...node,
        target: rewriteNamespaceRefsInExpression(
          node.target,
          nsName,
          exportedVars,
          shadowed,
        ),
        iterable: rewriteNamespaceRefsInExpression(
          node.iterable,
          nsName,
          exportedVars,
          shadowed,
        ),
        body: rewriteNamespaceRefsInStatement(
          node.body,
          nsName,
          exportedVars,
          shadowed,
          undefined,
        ),
      };
    case "try": {
      const handler = node.handler;
      let mappedHandler = handler;
      if (handler !== undefined) {
        const local = new Set<string>();
        const handlerBinding = handler.binding;
        if (handlerBinding !== undefined) bindingNamesOf(handlerBinding, local);
        collectBlockLexicalNames(handler.body.statements, local);
        const catchShadowed = withAdded(shadowed, local);
        const handlerBody: BlockStatement = {
          ...handler.body,
          statements: handler.body.statements.map((s) =>
            rewriteNamespaceRefsInStatement(
              s,
              nsName,
              exportedVars,
              catchShadowed,
              undefined,
            ),
          ),
        };
        mappedHandler = {
          ...handler,
          binding:
            handlerBinding === undefined
              ? undefined
              : rewriteNamespaceRefsInBinding(
                  handlerBinding,
                  nsName,
                  exportedVars,
                  shadowed,
                ),
          body: handlerBody,
        };
      }
      const tryLocal = new Set<string>();
      collectBlockLexicalNames(node.body.statements, tryLocal);
      const tryShadowed = withAdded(shadowed, tryLocal);
      let mappedFinalizer: BlockStatement | undefined = node.finalizer;
      if (mappedFinalizer !== undefined) {
        const finLocal = new Set<string>();
        collectBlockLexicalNames(mappedFinalizer.statements, finLocal);
        const finShadowed = withAdded(shadowed, finLocal);
        const finalizerBlock: BlockStatement = {
          ...mappedFinalizer,
          statements: mappedFinalizer.statements.map((s) =>
            rewriteNamespaceRefsInStatement(
              s,
              nsName,
              exportedVars,
              finShadowed,
              undefined,
            ),
          ),
        };
        mappedFinalizer = finalizerBlock;
      }
      const tryBody: BlockStatement = {
        ...node.body,
        statements: node.body.statements.map((s) =>
          rewriteNamespaceRefsInStatement(
            s,
            nsName,
            exportedVars,
            tryShadowed,
            undefined,
          ),
        ),
      };
      return {
        ...node,
        body: tryBody,
        handler: mappedHandler,
        finalizer: mappedFinalizer,
      };
    }
    case "switch": {
      const local = new Set<string>();
      for (const clause of node.clauses)
        if (clause !== undefined)
          collectBlockLexicalNames(clause.statements, local);
      const switchShadowed = withAdded(shadowed, local);
      return {
        ...node,
        expression: rewriteNamespaceRefsInExpression(
          node.expression,
          nsName,
          exportedVars,
          shadowed,
        ),
        clauses: node.clauses.map((clause): SwitchClause => ({
          ...clause,
          test:
            clause.test === undefined
              ? undefined
              : rewriteNamespaceRefsInExpression(
                  clause.test,
                  nsName,
                  exportedVars,
                  switchShadowed,
                ),
          statements: clause.statements.map((s) =>
            rewriteNamespaceRefsInStatement(
              s,
              nsName,
              exportedVars,
              switchShadowed,
              undefined,
            ),
          ),
        })),
      };
    }
    case "namespace": {
      const nested = new Set<string>();
      nested.add(node.name);
      collectNamespaceBodyDeclaredNames(node.body, nested);
      const nestedInfo =
        node.exported && childNamespaces !== undefined
          ? childNamespaces.get(node.name)
          : undefined;
      if (nestedInfo !== undefined) {
        for (const member of nestedInfo.members) nested.add(member);
      }
      const nestedChildren =
        nestedInfo === undefined ? undefined : nestedInfo.children;
      const nestedShadowed = withAdded(shadowed, nested);
      return {
        ...node,
        body: node.body.map((s) =>
          rewriteNamespaceRefsInStatement(
            s,
            nsName,
            exportedVars,
            nestedShadowed,
            nestedChildren,
          ),
        ),
      };
    }
    case "import-equals": {
      const first = node.parts[0];
      if (
        first !== undefined &&
        exportedVars.has(first) &&
        !shadowed.has(first)
      ) {
        const nextParts: string[] = [nsName];
        for (const part of node.parts)
          if (part !== undefined) nextParts.push(part);
        return { ...node, parts: nextParts };
      }
      return node;
    }
    case "export-default":
      return {
        ...node,
        value: rewriteNamespaceRefsInExpression(
          node.value,
          nsName,
          exportedVars,
          shadowed,
        ),
      };
    default:
      return node;
  }
}

function renamePatternBindings(
  binding: VariableBinding,
  prefix: string,
  renames: {
    readonly original: string;
    readonly temp: string;
    readonly span: Span;
  }[],
): VariableBinding {
  if (binding.kind === "array-binding") {
    const rest =
      binding.rest === undefined
        ? undefined
        : renamePatternBindings(binding.rest, prefix, renames);
    return {
      ...binding,
      elements: binding.elements.map((el) =>
        el === undefined
          ? undefined
          : renamePatternBindings(el, prefix, renames),
      ),
      ...(rest === undefined ? {} : { rest }),
    };
  }
  if (binding.kind === "object-binding") {
    let rest: Binding | undefined;
    const bindingRest = binding.rest;
    if (bindingRest !== undefined) {
      const temp = prefix + bindingRest.name;
      renames.push({
        original: bindingRest.name,
        temp,
        span: { start: bindingRest.start, end: bindingRest.end },
      });
      rest = { ...bindingRest, name: temp };
    }
    return {
      ...binding,
      properties: binding.properties.map((prop) => ({
        ...prop,
        binding: renamePatternBindings(prop.binding, prefix, renames),
      })),
      rest,
    };
  }
  const temp = prefix + binding.name;
  renames.push({
    original: binding.name,
    temp,
    span: { start: binding.start, end: binding.end },
  });
  return { ...binding, name: temp };
}

function memberAssignStatement(
  objectName: string,
  property: string,
  value: Expression,
  allocSpan: () => Span,
): Statement {
  const objSpan = allocSpan();
  const memberSpan = allocSpan();
  const assignSpan = allocSpan();
  const stmtSpan = allocSpan();
  return {
    kind: "expression",
    expression: {
      kind: "assignment",
      target: {
        kind: "member",
        object: {
          kind: "identifier",
          name: objectName,
          start: objSpan.start,
          end: objSpan.end,
        },
        property,
        start: memberSpan.start,
        end: memberSpan.end,
      },
      value,
      start: assignSpan.start,
      end: assignSpan.end,
    },
    start: stmtSpan.start,
    end: stmtSpan.end,
  };
}

/** Erases TypeScript-only syntax with verbatim module semantics, leaving a
 * JavaScript module with the same runtime semantics as TypeScript's
 * `verbatimModuleSyntax` emit and ECMAScript module evaluation: interfaces and
 * type aliases are removed, `satisfies` keeps its operand, `import type` and
 * `export type` declarations are dropped, and individual type-only import or
 * export bindings (including bindings resolved as type-only exports via
 * `options.typeExport`) are elided while preserving non-`type` module requests
 * so imported modules still execute their side effects. Instantiated namespaces
 * and `import X = N.Y` aliases are lowered to tsc's runtime shape; non-
 * instantiated namespaces and type-only aliases are erased. Annotations, type
 * parameters and type arguments remain on the syntax; the general lowering
 * does not read them. */
export function eraseTypeSyntax(
  module: Module,
  options: TypeErasureOptions = {},
): Module {
  const localTypes = typeOnlyDeclarations(module),
    elided = new Set<string>(),
    keptImports = new Set<string>();
  const typeExport = options.typeExport;
  function typeImport(specifier: string, binding: ImportBinding): boolean {
    return (
      binding.typeOnly ||
      (!binding.namespace &&
        typeExport !== undefined &&
        typeExport(specifier, binding.imported))
    );
  }
  for (const statement of module.statements) {
    if (statement === undefined || statement.kind !== "import") continue;
    const declaration = statement.declaration;
    for (const binding of declaration.bindings) {
      if (binding === undefined) continue;
      if (declaration.typeOnly || typeImport(declaration.specifier, binding))
        elided.add(binding.local);
      else keptImports.add(binding.local);
    }
  }
  for (const name of keptImports) elided.delete(name);
  const allTypeOnly = copyStringSet(localTypes);
  for (const name of elided) allTypeOnly.add(name);

  // Value-referenced identifiers in the module (used to elide type-only
  // `import X = N.T` aliases that are never used as values).
  const valueRefs = new Set<string>();
  visitModule(module, {
    expression: (expr: Expression): void => {
      if (expr.kind === "identifier") valueRefs.add(expr.name);
    },
    statement: (stmt: Statement): void => {
      if (stmt.kind === "export" && !stmt.declaration.typeOnly) {
        const bindings = stmt.declaration.bindings;
        if (bindings !== undefined && stmt.declaration.source === undefined) {
          for (const b of bindings)
            if (b !== undefined && !b.typeOnly) valueRefs.add(b.local);
        }
      }
    },
  });
  // Propagate value references through chained `import X = Y.Z` aliases.
  let propChanged = true;
  while (propChanged) {
    propChanged = false;
    visitModule(module, {
      statement: (stmt: Statement): void => {
        if (stmt.kind !== "import-equals") return;
        const root = stmt.parts[0];
        if (root === undefined || allTypeOnly.has(root)) return;
        if (
          (stmt.exported || valueRefs.has(stmt.local)) &&
          !valueRefs.has(root)
        ) {
          valueRefs.add(root);
          propChanged = true;
        }
      },
    });
  }

  let hasNamespaceOrImportEquals = false;
  visitModule(module, {
    statement: (stmt: Statement): void => {
      if (stmt.kind === "namespace" || stmt.kind === "import-equals")
        hasNamespaceOrImportEquals = true;
    },
  });

  function eraseClass(definition: ClassDefinition): ClassDefinition {
    const hasAmbient = definition.elements.some(
      (element) =>
        element !== undefined &&
        element.kind !== "static-block" &&
        element.ambient !== undefined,
    );
    if (
      !hasAmbient &&
      definition.abstract !== true &&
      definition.typeOnlyMembers === undefined
    )
      return definition;
    const kept: ClassElement[] = [];
    for (const element of definition.elements) {
      if (element === undefined) throw "type erasure class invariant";
      if (element.kind === "static-block" || element.ambient === undefined)
        kept.push(element);
    }
    return {
      ...definition,
      abstract: undefined,
      typeOnlyMembers: undefined,
      elements: kept,
    };
  }

  const erased = rewriteModule(module, {
    expression: (mapped: Expression, _original: Expression): Expression => {
      if (mapped.kind === "satisfies") return mapped.expression;
      if (mapped.kind === "class-expression") {
        const definition = eraseClass(mapped.definition);
        return definition === mapped.definition
          ? mapped
          : { ...mapped, definition };
      }
      return mapped;
    },
    statement: (mapped: Statement, _original: Statement): Statement => {
      const empty: Statement = {
        kind: "empty",
        start: mapped.start,
        end: mapped.end,
      };
      switch (mapped.kind) {
        case "class": {
          const definition = eraseClass(mapped.definition);
          return definition === mapped.definition
            ? mapped
            : { ...mapped, definition };
        }
        case "function":
          return mapped.overloads === undefined
            ? mapped
            : { ...mapped, overloads: undefined };
        case "export-default":
          return mapped.overloads === undefined
            ? mapped
            : { ...mapped, overloads: undefined };
        case "interface":
        case "type-alias":
          return empty;
        case "import": {
          const declaration = mapped.declaration;
          if (declaration.typeOnly) return empty;
          if (declaration.bindings.length === 0) return mapped;
          const kept: ImportBinding[] = [];
          for (const binding of declaration.bindings) {
            if (binding === undefined) throw "type erasure import invariant";
            if (!typeImport(declaration.specifier, binding)) kept.push(binding);
          }
          if (kept.length === declaration.bindings.length) return mapped;
          return {
            ...mapped,
            declaration: { ...declaration, bindings: kept },
          };
        }
        case "export": {
          const declaration = mapped.declaration;
          if (declaration.typeOnly) return empty;
          const bindings = declaration.bindings;
          if (bindings === undefined) return mapped;
          const source = declaration.source;
          const kept: ExportBinding[] = [];
          for (const binding of bindings) {
            if (binding === undefined) throw "type erasure export invariant";
            const typeBinding =
              binding.typeOnly ||
              (source === undefined
                ? localTypes.has(binding.local) || elided.has(binding.local)
                : !binding.namespace &&
                  typeExport !== undefined &&
                  typeExport(source.specifier, binding.local));
            if (!typeBinding) kept.push(binding);
          }
          if (kept.length === bindings.length) return mapped;
          if (
            kept.length === 0 &&
            bindings.length !== 0 &&
            source === undefined
          )
            return empty;
          return {
            ...mapped,
            declaration: { ...declaration, bindings: kept },
          };
        }
        default:
          return mapped;
      }
    },
  });

  if (!hasNamespaceOrImportEquals) return erased;

  let tempCounter = 0;
  let nextSyntheticOffset = erased.end + 1;
  for (const s of erased.statements) {
    if (s !== undefined && s.end >= nextSyntheticOffset)
      nextSyntheticOffset = s.end + 1;
  }
  function allocSpan(): Span {
    const offset = nextSyntheticOffset++;
    return { start: offset, end: offset };
  }

  function lowerStatementList(
    statements: readonly Statement[],
    topLevel: boolean,
    containerName: string | undefined,
    knownTypes: Set<string>,
    inheritedNamespaces: Map<string, NamespaceExportInfo> | undefined,
  ): Statement[] {
    const localNamespaces = collectLocalNamespaceExports(
      statements,
      knownTypes,
    );
    const alreadyDeclared = new Set<string>();
    const alreadyExported = new Set<string>();
    const namespaceExported = new Set<string>();
    for (const stmt of statements) {
      if (stmt === undefined) continue;
      if (stmt.kind === "function" || stmt.kind === "class") {
        alreadyDeclared.add(stmt.name);
        if (stmt.exported) alreadyExported.add(stmt.name);
      } else if (stmt.kind === "variable") {
        for (const decl of stmt.declarations) {
          if (decl === undefined) continue;
          for (const id of bindingIdentifiers(decl))
            if (id !== undefined) {
              alreadyDeclared.add(id.name);
              if (stmt.exported) alreadyExported.add(id.name);
            }
        }
      } else if (stmt.kind === "import") {
        for (const b of stmt.declaration.bindings)
          if (b !== undefined) alreadyDeclared.add(b.local);
      } else if (stmt.kind === "namespace") {
        if (stmt.exported && isInstantiatedNamespaceBody(stmt.body, knownTypes))
          namespaceExported.add(stmt.name);
      }
    }

    const emittedVar = new Set<string>();
    const emittedExportBridge = new Set<string>();
    const result: Statement[] = [];

    for (const stmt of statements) {
      if (stmt === undefined) continue;

      if (stmt.kind === "import-equals") {
        const root = stmt.parts[0];
        const isTypeOnlyTarget = root !== undefined && knownTypes.has(root);
        const keepValue =
          !isTypeOnlyTarget && (stmt.exported || valueRefs.has(stmt.local));
        if (!keepValue) continue;
        const init = entityMemberExpression(stmt.parts, allocSpan);
        const declSpan = allocSpan();
        if (containerName !== undefined && stmt.exported) {
          result.push({
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                name: stmt.local,
                type: undefined,
                initializer: init,
                ...declSpan,
              },
            ],
            ...allocSpan(),
          });
          result.push(
            memberAssignStatement(
              containerName,
              stmt.local,
              { kind: "identifier", name: stmt.local, ...allocSpan() },
              allocSpan,
            ),
          );
        } else {
          result.push({
            kind: "variable",
            mode: "const",
            exported: containerName === undefined && topLevel && stmt.exported,
            declarations: [
              {
                name: stmt.local,
                type: undefined,
                initializer: init,
                ...declSpan,
              },
            ],
            ...allocSpan(),
          });
        }
        continue;
      }

      if (stmt.kind === "namespace") {
        if (!isInstantiatedNamespaceBody(stmt.body, knownTypes)) continue;
        const nsName = stmt.name;
        const isExported =
          stmt.exported ||
          (containerName === undefined &&
            topLevel &&
            namespaceExported.has(nsName));
        if (!alreadyDeclared.has(nsName) && !emittedVar.has(nsName)) {
          emittedVar.add(nsName);
          const exportVar =
            containerName === undefined && topLevel && isExported;
          if (exportVar) alreadyExported.add(nsName);
          const varDeclSpan = allocSpan();
          result.push({
            kind: "variable",
            mode: "var",
            exported: exportVar,
            declarations: [
              {
                name: nsName,
                type: undefined,
                initializer: undefined,
                ...varDeclSpan,
              },
            ],
            ...allocSpan(),
          });
        }

        const nsInfo =
          stmt.exported && inheritedNamespaces !== undefined
            ? (inheritedNamespaces.get(nsName) ?? localNamespaces.get(nsName))
            : localNamespaces.get(nsName);

        // Names declared as local bindings inside this namespace block do not
        // rewrite to `N.name` in this block; exported variables (other than
        // exported enums) have no local binding and always rewrite to `N.name`,
        // along with any member exported by another merged block of `N`.
        const localBound = new Set<string>();
        collectVarNames(stmt.body, localBound);
        for (let k = 0; k < stmt.body.length; k++) {
          const inner = stmt.body[k];
          if (inner === undefined) continue;
          if (inner.kind === "variable") {
            const enumName = exportedEnumPairName(inner, stmt.body[k + 1]);
            if (enumName !== undefined) {
              localBound.add(enumName);
            } else if (!inner.exported) {
              for (const decl of inner.declarations)
                if (decl !== undefined) bindingNamesOf(decl, localBound);
            }
          } else if (
            inner.kind === "function" ||
            inner.kind === "class" ||
            inner.kind === "namespace"
          ) {
            localBound.add(inner.name);
          } else if (inner.kind === "import-equals") {
            localBound.add(inner.local);
          }
        }
        const rewriteNames = new Set<string>();
        if (nsInfo !== undefined) {
          for (const member of nsInfo.members) {
            if (!localBound.has(member)) rewriteNames.add(member);
          }
        }
        const nsChildren = nsInfo === undefined ? undefined : nsInfo.children;
        const rewrittenBody: Statement[] = [];
        const emptyShadowed = new Set<string>();
        for (let k = 0; k < stmt.body.length; k++) {
          const inner = stmt.body[k];
          if (inner === undefined) continue;
          if (rewriteNames.size === 0) {
            rewrittenBody.push(inner);
          } else if (
            inner.kind === "variable" &&
            inner.exported &&
            exportedEnumPairName(inner, stmt.body[k + 1]) === undefined
          ) {
            rewrittenBody.push({
              ...inner,
              declarations: inner.declarations.map((d) =>
                rewriteNamespaceRefsInBinding(
                  d,
                  nsName,
                  rewriteNames,
                  emptyShadowed,
                ),
              ),
            });
          } else {
            rewrittenBody.push(
              rewriteNamespaceRefsInStatement(
                inner,
                nsName,
                rewriteNames,
                emptyShadowed,
                nsChildren,
              ),
            );
          }
        }

        // Lower body statements inside the namespace IIFE.
        const nestedTypes = copyStringSet(knownTypes);
        const loweredInner = lowerNamespaceBody(
          rewrittenBody,
          nsName,
          nestedTypes,
          nsChildren,
        );

        let iifeArg: Expression;
        const emptyObject: Expression = {
          kind: "object",
          properties: [],
          ...allocSpan(),
        };
        if (containerName !== undefined && stmt.exported) {
          const leftPropExpr: Expression = {
            kind: "member",
            object: {
              kind: "identifier",
              name: containerName,
              ...allocSpan(),
            },
            property: nsName,
            ...allocSpan(),
          };
          const rightPropExpr: Expression = {
            kind: "member",
            object: {
              kind: "identifier",
              name: containerName,
              ...allocSpan(),
            },
            property: nsName,
            ...allocSpan(),
          };
          const propOrEmpty: Expression = {
            kind: "binary",
            operator: "||",
            left: leftPropExpr,
            right: {
              kind: "group",
              expression: {
                kind: "assignment",
                target: rightPropExpr,
                value: emptyObject,
                ...allocSpan(),
              },
              ...allocSpan(),
            },
            ...allocSpan(),
          };
          if (alreadyDeclared.has(nsName)) {
            iifeArg = propOrEmpty;
          } else {
            iifeArg = {
              kind: "assignment",
              target: { kind: "identifier", name: nsName, ...allocSpan() },
              value: propOrEmpty,
              ...allocSpan(),
            };
          }
        } else {
          iifeArg = {
            kind: "binary",
            operator: "||",
            left: { kind: "identifier", name: nsName, ...allocSpan() },
            right: {
              kind: "group",
              expression: {
                kind: "assignment",
                target: { kind: "identifier", name: nsName, ...allocSpan() },
                value: emptyObject,
                ...allocSpan(),
              },
              ...allocSpan(),
            },
            ...allocSpan(),
          };
        }

        const paramSpan = allocSpan();
        const iife: Statement = {
          kind: "expression",
          expression: {
            kind: "call",
            callee: {
              kind: "group",
              expression: {
                kind: "function-expression",
                parameters: [{ name: nsName, type: undefined, ...paramSpan }],
                returnType: undefined,
                body: {
                  kind: "block",
                  statements: loweredInner,
                  ...allocSpan(),
                },
                ...allocSpan(),
              },
              ...allocSpan(),
            },
            arguments: [iifeArg],
            ...allocSpan(),
          },
          ...allocSpan(),
        };
        result.push(iife);

        if (
          containerName === undefined &&
          topLevel &&
          isExported &&
          !alreadyExported.has(nsName) &&
          !emittedExportBridge.has(nsName)
        ) {
          emittedExportBridge.add(nsName);
          alreadyExported.add(nsName);
          const exportBindings: ExportBinding[] = [
            {
              local: nsName,
              exported: nsName,
              typeOnly: false,
              namespace: false,
            },
          ];
          result.push({
            kind: "export",
            declaration: {
              bindings: exportBindings,
              source: undefined,
              typeOnly: false,
              ...allocSpan(),
            },
            ...allocSpan(),
          });
        }
        continue;
      }

      result.push(lowerNestedStatements(stmt, knownTypes));
    }
    return result;
  }

  function lowerNamespaceBody(
    statements: readonly Statement[],
    nsName: string,
    knownTypes: Set<string>,
    inheritedNamespaces: Map<string, NamespaceExportInfo> | undefined,
  ): Statement[] {
    const out: Statement[] = [];
    const preLowered = lowerStatementList(
      statements,
      false,
      nsName,
      knownTypes,
      inheritedNamespaces,
    );
    for (let i = 0; i < preLowered.length; i++) {
      const stmt = preLowered[i];
      if (stmt === undefined) continue;
      const enumName = exportedEnumPairName(stmt, preLowered[i + 1]);
      if (enumName !== undefined && stmt.kind === "variable") {
        const iife = preLowered[i + 1];
        out.push({ ...stmt, exported: false });
        if (iife !== undefined) {
          out.push(
            rewriteEnumIifeForNamespace(iife, nsName, enumName, allocSpan),
          );
          i++;
        }
      } else if (stmt.kind === "variable" && stmt.exported) {
        for (const decl of stmt.declarations) {
          if (decl === undefined) continue;
          if (decl.kind !== "object-binding" && decl.kind !== "array-binding") {
            const init: Expression = decl.initializer ?? {
              kind: "unary",
              operator: "void",
              operand: {
                kind: "number",
                value: 0,
                raw: "0",
                ...allocSpan(),
              },
              ...allocSpan(),
            };
            out.push(memberAssignStatement(nsName, decl.name, init, allocSpan));
          } else {
            const renames: {
              readonly original: string;
              readonly temp: string;
              readonly span: Span;
            }[] = [];
            const prefix = "__ns_" + String(tempCounter++) + "_";
            const renamed = renamePatternBindings(decl, prefix, renames);
            out.push({
              kind: "variable",
              mode: "const",
              exported: false,
              declarations: [renamed],
              ...allocSpan(),
            });
            for (const entry of renames) {
              if (entry === undefined) continue;
              out.push(
                memberAssignStatement(
                  nsName,
                  entry.original,
                  {
                    kind: "identifier",
                    name: entry.temp,
                    ...allocSpan(),
                  },
                  allocSpan,
                ),
              );
            }
          }
        }
      } else if (stmt.kind === "function" && stmt.exported) {
        out.push({ ...stmt, exported: false });
        out.push(
          memberAssignStatement(
            nsName,
            stmt.name,
            { kind: "identifier", name: stmt.name, ...allocSpan() },
            allocSpan,
          ),
        );
      } else if (stmt.kind === "class" && stmt.exported) {
        out.push({ ...stmt, exported: false });
        out.push(
          memberAssignStatement(
            nsName,
            stmt.name,
            { kind: "identifier", name: stmt.name, ...allocSpan() },
            allocSpan,
          ),
        );
      } else {
        out.push(stmt);
      }
    }
    return out;
  }

  function lowerNestedStatements(
    stmt: Statement,
    knownTypes: Set<string>,
  ): Statement {
    switch (stmt.kind) {
      case "block":
        return {
          ...stmt,
          statements: lowerStatementList(
            stmt.statements,
            false,
            undefined,
            knownTypes,
            undefined,
          ),
        };
      case "function":
        return {
          ...stmt,
          body: lowerNestedStatements(stmt.body, knownTypes),
        };
      case "if":
        return {
          ...stmt,
          consequent: lowerNestedStatements(stmt.consequent, knownTypes),
          alternate:
            stmt.alternate === undefined
              ? undefined
              : lowerNestedStatements(stmt.alternate, knownTypes),
        };
      case "while":
      case "do-while":
      case "with":
      case "label":
      case "for":
      case "for-in":
      case "for-of":
      case "for-in-assignment":
      case "for-of-assignment":
        return {
          ...stmt,
          body: lowerNestedStatements(stmt.body, knownTypes),
        };
      case "try": {
        const tryBody: BlockStatement = {
          ...stmt.body,
          statements: lowerStatementList(
            stmt.body.statements,
            false,
            undefined,
            knownTypes,
            undefined,
          ),
        };
        const stmtHandler = stmt.handler;
        let mappedHandler = stmtHandler;
        if (stmtHandler !== undefined) {
          const handlerBody: BlockStatement = {
            ...stmtHandler.body,
            statements: lowerStatementList(
              stmtHandler.body.statements,
              false,
              undefined,
              knownTypes,
              undefined,
            ),
          };
          mappedHandler = { ...stmtHandler, body: handlerBody };
        }
        const stmtFinalizer = stmt.finalizer;
        const mappedFinalizer: BlockStatement | undefined =
          stmtFinalizer === undefined
            ? undefined
            : {
                ...stmtFinalizer,
                statements: lowerStatementList(
                  stmtFinalizer.statements,
                  false,
                  undefined,
                  knownTypes,
                  undefined,
                ),
              };
        return {
          ...stmt,
          body: tryBody,
          handler: mappedHandler,
          finalizer: mappedFinalizer,
        };
      }
      case "switch":
        return {
          ...stmt,
          clauses: stmt.clauses.map((clause): SwitchClause => ({
            ...clause,
            statements: lowerStatementList(
              clause.statements,
              false,
              undefined,
              knownTypes,
              undefined,
            ),
          })),
        };
      default:
        return stmt;
    }
  }

  const loweredStatements = lowerStatementList(
    erased.statements,
    true,
    undefined,
    allTypeOnly,
    undefined,
  );
  const imports: ImportDeclaration[] = [];
  for (const s of loweredStatements) {
    if (s === undefined) throw "missing lowered statement";
    if (s.kind === "import") imports.push(s.declaration);
    else if (s.kind === "export") {
      const source = s.declaration.source;
      if (source !== undefined) imports.push(source);
    }
  }
  return { ...erased, statements: loweredStatements, imports };
}
