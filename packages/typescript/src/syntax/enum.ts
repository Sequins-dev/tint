import { bindingIdentifiers, parameterIdentifiers } from "./bindings.ts";
import type {
  BlockStatement,
  CatchClause,
  ClassDefinition,
  ClassElement,
  Expression,
  ObjectBindingProperty,
  ObjectProperty,
  Parameter,
  Span,
  Statement,
  SwitchClause,
  TemplateExpression,
  VariableBinding,
} from "./model.ts";

export type EnumMemberConst =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "string"; readonly value: string };

export interface EnumMemberInfo {
  /** Constant value if known per TypeScript enum rules; undefined for computed members. */
  readonly constant: EnumMemberConst | undefined;
}

export interface EnumInfo {
  readonly name: string;
  readonly members: Map<string, EnumMemberInfo>;
  exported: boolean;
  declList: Statement[] | undefined;
  declIndex: number;
}

export interface EnumScope {
  /** Maps enum names to their metadata, or undefined when shadowed by a non-enum binding. */
  readonly enums: Map<string, EnumInfo | undefined>;
}

export function lookupEnum(
  scopes: readonly EnumScope[],
  name: string,
): EnumInfo | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    if (scope !== undefined && scope.enums.has(name))
      return scope.enums.get(name);
  }
  return undefined;
}

function unwrapEnumExpression(expr: Expression): Expression {
  let current = expr;
  for (;;) {
    if (current.kind === "group" || current.kind === "satisfies")
      current = current.expression;
    else return current;
  }
}

/** Evaluates constant enum member initializers per TypeScript 6.0.3 rules. */
export function evaluateEnumConstant(
  expr: Expression,
  currentEnum: EnumInfo,
  scopes: readonly EnumScope[],
): EnumMemberConst | undefined {
  const node = unwrapEnumExpression(expr);
  switch (node.kind) {
    case "number":
      return { kind: "number", value: node.value };
    case "string":
      return { kind: "string", value: node.value };
    case "template-expression": {
      let text = "";
      for (let i = 0; i < node.parts.length; i++) {
        const part = node.parts[i];
        if (part === undefined) return undefined;
        text += part;
        if (i < node.substitutions.length) {
          const sub = node.substitutions[i];
          if (sub === undefined) return undefined;
          const evaluated = evaluateEnumConstant(sub, currentEnum, scopes);
          if (evaluated === undefined) return undefined;
          text +=
            evaluated.kind === "string"
              ? evaluated.value
              : String(evaluated.value);
        }
      }
      return { kind: "string", value: text };
    }
    case "unary": {
      if (
        node.operator !== "+" &&
        node.operator !== "-" &&
        node.operator !== "~"
      )
        return undefined;
      const operand = evaluateEnumConstant(node.operand, currentEnum, scopes);
      if (operand === undefined || operand.kind !== "number") return undefined;
      if (node.operator === "+")
        return { kind: "number", value: +operand.value };
      if (node.operator === "-")
        return { kind: "number", value: -operand.value };
      return { kind: "number", value: ~operand.value };
    }
    case "binary": {
      const left = evaluateEnumConstant(node.left, currentEnum, scopes);
      if (left === undefined) return undefined;
      const right = evaluateEnumConstant(node.right, currentEnum, scopes);
      if (right === undefined) return undefined;
      if (node.operator === "+") {
        if (left.kind === "string" || right.kind === "string") {
          const ls = left.kind === "string" ? left.value : String(left.value);
          const rs =
            right.kind === "string" ? right.value : String(right.value);
          return { kind: "string", value: ls + rs };
        }
        return { kind: "number", value: left.value + right.value };
      }
      if (left.kind !== "number" || right.kind !== "number") return undefined;
      switch (node.operator) {
        case "-":
          return { kind: "number", value: left.value - right.value };
        case "*":
          return { kind: "number", value: left.value * right.value };
        case "/":
          return { kind: "number", value: left.value / right.value };
        case "%":
          return { kind: "number", value: left.value % right.value };
        case "**":
          return { kind: "number", value: Math.pow(left.value, right.value) };
        case "<<":
          return { kind: "number", value: left.value << right.value };
        case ">>":
          return { kind: "number", value: left.value >> right.value };
        case ">>>":
          return { kind: "number", value: left.value >>> right.value };
        case "&":
          return { kind: "number", value: left.value & right.value };
        case "|":
          return { kind: "number", value: left.value | right.value };
        case "^":
          return { kind: "number", value: left.value ^ right.value };
        default:
          return undefined;
      }
    }
    case "identifier": {
      const own = currentEnum.members.get(node.name);
      if (own !== undefined) return own.constant;
      if (node.name === "NaN") return { kind: "number", value: 0 / 0 };
      if (node.name === "Infinity") return { kind: "number", value: 1 / 0 };
      return undefined;
    }
    case "member": {
      if (node.optional === true || node.private === true) return undefined;
      const base = unwrapEnumExpression(node.object);
      if (base.kind !== "identifier") return undefined;
      if (currentEnum.members.has(base.name)) return undefined;
      const target =
        base.name === currentEnum.name
          ? currentEnum
          : lookupEnum(scopes, base.name);
      if (target === undefined) return undefined;
      return target.members.get(node.property)?.constant;
    }
    case "index": {
      if (node.optional === true) return undefined;
      const base = unwrapEnumExpression(node.object);
      if (base.kind !== "identifier") return undefined;
      if (currentEnum.members.has(base.name)) return undefined;
      const target =
        base.name === currentEnum.name
          ? currentEnum
          : lookupEnum(scopes, base.name);
      if (target === undefined) return undefined;
      const key = evaluateEnumConstant(node.index, currentEnum, scopes);
      if (key === undefined || key.kind !== "string") return undefined;
      return target.members.get(key.value)?.constant;
    }
    default:
      return undefined;
  }
}

/** Whether `expr` is an unresolved property/index access on an imported
 * identifier (which may be a string-valued enum imported from another module). */
export function isImportedEnumReference(
  expr: Expression,
  currentEnum: EnumInfo,
  importedNames: Set<string>,
): boolean {
  const node = unwrapEnumExpression(expr);
  if (node.kind !== "member" && node.kind !== "index") return false;
  if (node.optional === true) return false;
  if (node.kind === "member" && node.private === true) return false;
  const base = unwrapEnumExpression(node.object);
  if (base.kind !== "identifier") return false;
  if (currentEnum.members.has(base.name)) return false;
  return importedNames.has(base.name);
}

/** Emits a constant enum value as a self-contained AST expression. */
export function enumConstantExpression(
  constant: EnumMemberConst,
  span: Span,
): Expression {
  const start = span.start,
    end = span.end;
  if (constant.kind === "string")
    return { kind: "string", value: constant.value, start, end };
  const value = constant.value;
  if (value !== value)
    return {
      kind: "binary",
      operator: "/",
      left: { kind: "number", value: 0, raw: "0", start, end },
      right: { kind: "number", value: 0, raw: "0", start, end },
      start,
      end,
    };
  if (value === 1 / 0)
    return {
      kind: "binary",
      operator: "/",
      left: { kind: "number", value: 1, raw: "1", start, end },
      right: { kind: "number", value: 0, raw: "0", start, end },
      start,
      end,
    };
  if (value === -1 / 0)
    return {
      kind: "binary",
      operator: "/",
      left: {
        kind: "unary",
        operator: "-",
        operand: { kind: "number", value: 1, raw: "1", start, end },
        start,
        end,
      },
      right: { kind: "number", value: 0, raw: "0", start, end },
      start,
      end,
    };
  if (value < 0 || (value === 0 && 1 / value < 0)) {
    const magnitude = -value;
    return {
      kind: "unary",
      operator: "-",
      operand: {
        kind: "number",
        value: magnitude,
        raw: String(magnitude),
        start,
        end,
      },
      start,
      end,
    };
  }
  return { kind: "number", value, raw: String(value), start, end };
}

function extendShadowed(
  base: Set<string>,
  names: readonly string[],
): Set<string> {
  if (names.length === 0) return base;
  const next = new Set<string>();
  for (const entry of base) if (entry !== undefined) next.add(entry);
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (name !== undefined) next.add(name);
  }
  return next;
}

function collectBlockDeclarations(statements: readonly Statement[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i];
    if (statement === undefined) continue;
    if (statement.kind === "variable") {
      for (let j = 0; j < statement.declarations.length; j++) {
        const decl = statement.declarations[j];
        if (decl === undefined) continue;
        const ids = bindingIdentifiers(decl);
        for (let k = 0; k < ids.length; k++) {
          const id = ids[k];
          if (id !== undefined) names.push(id.name);
        }
      }
    } else if (statement.kind === "function" || statement.kind === "class") {
      names.push(statement.name);
    }
  }
  return names;
}

function collectParameterNames(parameters: readonly Parameter[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < parameters.length; i++) {
    const param = parameters[i];
    if (param === undefined) continue;
    const ids = parameterIdentifiers(param);
    for (let j = 0; j < ids.length; j++) {
      const id = ids[j];
      if (id !== undefined) names.push(id.name);
    }
  }
  return names;
}

/** Rewrites bare identifiers inside a computed enum initializer that refer to
 * earlier members of the current enum into `E["memberName"]` accesses, while
 * preserving inner lexical shadowing and property keys. */
export function rewriteEnumMemberExpression(
  expr: Expression,
  enumName: string,
  members: Map<string, EnumMemberInfo>,
): Expression {
  if (members.size === 0) return expr;
  const emptyShadowed = new Set<string>();

  function rewriteExprList(
    items: readonly Expression[],
    shadowed: Set<string>,
  ): readonly Expression[] {
    let copy: Expression[] | undefined;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item === undefined) continue;
      const next = rewriteExpr(item, shadowed);
      if (next !== item) {
        if (copy === undefined) copy = items.slice();
        copy[i] = next;
      }
    }
    return copy ?? items;
  }

  function rewriteStmtList(
    items: readonly Statement[],
    shadowed: Set<string>,
  ): readonly Statement[] {
    let copy: Statement[] | undefined;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item === undefined) continue;
      const next = rewriteStmt(item, shadowed);
      if (next !== item) {
        if (copy === undefined) copy = items.slice();
        copy[i] = next;
      }
    }
    return copy ?? items;
  }

  function rewriteBinding(
    binding: VariableBinding,
    shadowed: Set<string>,
  ): VariableBinding {
    if (binding.kind === "object-binding") {
      const initializer =
        binding.initializer === undefined
          ? undefined
          : rewriteExpr(binding.initializer, shadowed);
      let propsCopy: ObjectBindingProperty[] | undefined;
      for (let i = 0; i < binding.properties.length; i++) {
        const prop = binding.properties[i];
        if (prop === undefined) continue;
        const keyExpression =
          prop.keyExpression === undefined
            ? undefined
            : rewriteExpr(prop.keyExpression, shadowed);
        const inner = rewriteBinding(prop.binding, shadowed);
        if (keyExpression !== prop.keyExpression || inner !== prop.binding) {
          if (propsCopy === undefined) propsCopy = binding.properties.slice();
          propsCopy[i] = {
            ...prop,
            ...(keyExpression === undefined ? {} : { keyExpression }),
            binding: inner,
          };
        }
      }
      if (initializer === binding.initializer && propsCopy === undefined)
        return binding;
      return {
        ...binding,
        initializer,
        properties: propsCopy ?? binding.properties,
      };
    }
    if (binding.kind === "array-binding") {
      const initializer =
        binding.initializer === undefined
          ? undefined
          : rewriteExpr(binding.initializer, shadowed);
      let elementsCopy: (VariableBinding | undefined)[] | undefined;
      for (let i = 0; i < binding.elements.length; i++) {
        const el = binding.elements[i];
        if (el === undefined) continue;
        const next = rewriteBinding(el, shadowed);
        if (next !== el) {
          if (elementsCopy === undefined)
            elementsCopy = binding.elements.slice();
          elementsCopy[i] = next;
        }
      }
      const rest =
        binding.rest === undefined
          ? undefined
          : rewriteBinding(binding.rest, shadowed);
      if (
        initializer === binding.initializer &&
        elementsCopy === undefined &&
        rest === binding.rest
      )
        return binding;
      return {
        ...binding,
        initializer,
        elements: elementsCopy ?? binding.elements,
        ...(rest === undefined ? {} : { rest }),
      };
    }
    const initializer =
      binding.initializer === undefined
        ? undefined
        : rewriteExpr(binding.initializer, shadowed);
    return initializer === binding.initializer
      ? binding
      : { ...binding, initializer };
  }

  function rewriteParameters(
    parameters: readonly Parameter[],
    shadowed: Set<string>,
  ): readonly Parameter[] {
    let copy: Parameter[] | undefined;
    for (let i = 0; i < parameters.length; i++) {
      const param = parameters[i];
      if (param === undefined) continue;
      const initializer =
        param.initializer === undefined
          ? undefined
          : rewriteExpr(param.initializer, shadowed);
      let next: Parameter = param;
      if (param.kind === "pattern-parameter") {
        const pattern = rewriteBinding(param.pattern, shadowed);
        if (
          (initializer !== param.initializer || pattern !== param.pattern) &&
          (pattern.kind === "object-binding" ||
            pattern.kind === "array-binding")
        )
          next = { ...param, initializer, pattern };
      } else if (initializer !== param.initializer) {
        next = { ...param, initializer };
      }
      if (next !== param) {
        if (copy === undefined) copy = parameters.slice();
        copy[i] = next;
      }
    }
    return copy ?? parameters;
  }

  function rewriteBlock(
    block: BlockStatement,
    shadowed: Set<string>,
  ): BlockStatement {
    const inner = extendShadowed(
      shadowed,
      collectBlockDeclarations(block.statements),
    );
    const statements = rewriteStmtList(block.statements, inner);
    return statements === block.statements ? block : { ...block, statements };
  }

  function rewriteClassDef(
    definition: ClassDefinition,
    shadowed: Set<string>,
  ): ClassDefinition {
    const inner =
      definition.name === undefined
        ? shadowed
        : extendShadowed(shadowed, [definition.name]);
    const heritage =
      definition.heritage === undefined
        ? undefined
        : rewriteExpr(definition.heritage, shadowed);
    const decorators =
      definition.decorators === undefined
        ? undefined
        : rewriteExprList(definition.decorators, shadowed);
    let elementsCopy: ClassElement[] | undefined;
    for (let i = 0; i < definition.elements.length; i++) {
      const element = definition.elements[i];
      if (element === undefined) continue;
      let next: ClassElement = element;
      if (element.kind === "static-block") {
        const body = rewriteBlock(element.body, inner);
        if (body !== element.body) next = { ...element, body };
      } else {
        const key = element.computed
          ? rewriteExpr(element.key, inner)
          : element.key;
        const elDecorators =
          element.decorators === undefined
            ? undefined
            : rewriteExprList(element.decorators, inner);
        if (element.kind === "field") {
          const initializer =
            element.initializer === undefined
              ? undefined
              : rewriteExpr(element.initializer, inner);
          if (
            key !== element.key ||
            elDecorators !== element.decorators ||
            initializer !== element.initializer
          )
            next = {
              ...element,
              key,
              ...(elDecorators === undefined
                ? {}
                : { decorators: elDecorators }),
              initializer,
            };
        } else {
          const paramShadow = extendShadowed(
            inner,
            collectParameterNames(element.parameters),
          );
          const parameters = rewriteParameters(element.parameters, paramShadow);
          const body =
            element.body === undefined
              ? undefined
              : rewriteBlock(element.body, paramShadow);
          if (
            key !== element.key ||
            elDecorators !== element.decorators ||
            parameters !== element.parameters ||
            body !== element.body
          )
            next = {
              ...element,
              key,
              ...(elDecorators === undefined
                ? {}
                : { decorators: elDecorators }),
              parameters,
              body,
            };
        }
      }
      if (next !== element) {
        if (elementsCopy === undefined)
          elementsCopy = definition.elements.slice();
        elementsCopy[i] = next;
      }
    }
    if (
      heritage === definition.heritage &&
      decorators === definition.decorators &&
      elementsCopy === undefined
    )
      return definition;
    return {
      ...definition,
      ...(decorators === undefined ? {} : { decorators }),
      heritage,
      elements: elementsCopy ?? definition.elements,
    };
  }

  function rewriteStmt(stmt: Statement, shadowed: Set<string>): Statement {
    switch (stmt.kind) {
      case "block":
        return rewriteBlock(stmt, shadowed);
      case "expression": {
        const expression = rewriteExpr(stmt.expression, shadowed);
        return expression === stmt.expression ? stmt : { ...stmt, expression };
      }
      case "return": {
        const expression =
          stmt.expression === undefined
            ? undefined
            : rewriteExpr(stmt.expression, shadowed);
        return expression === stmt.expression ? stmt : { ...stmt, expression };
      }
      case "throw": {
        const expression = rewriteExpr(stmt.expression, shadowed);
        return expression === stmt.expression ? stmt : { ...stmt, expression };
      }
      case "variable": {
        let copy: VariableBinding[] | undefined;
        for (let i = 0; i < stmt.declarations.length; i++) {
          const d = stmt.declarations[i];
          if (d === undefined) continue;
          const next = rewriteBinding(d, shadowed);
          if (next !== d) {
            if (copy === undefined) copy = stmt.declarations.slice();
            copy[i] = next;
          }
        }
        return copy === undefined ? stmt : { ...stmt, declarations: copy };
      }
      case "function": {
        const paramShadow = extendShadowed(
          shadowed,
          collectParameterNames(stmt.parameters),
        );
        const parameters = rewriteParameters(stmt.parameters, paramShadow);
        const body = rewriteStmt(stmt.body, paramShadow);
        if (parameters === stmt.parameters && body === stmt.body) return stmt;
        return { ...stmt, parameters, body };
      }
      case "class": {
        const definition = rewriteClassDef(stmt.definition, shadowed);
        return definition === stmt.definition ? stmt : { ...stmt, definition };
      }
      case "if": {
        const test = rewriteExpr(stmt.test, shadowed);
        const consequent = rewriteStmt(stmt.consequent, shadowed);
        const alternate =
          stmt.alternate === undefined
            ? undefined
            : rewriteStmt(stmt.alternate, shadowed);
        if (
          test === stmt.test &&
          consequent === stmt.consequent &&
          alternate === stmt.alternate
        )
          return stmt;
        return { ...stmt, test, consequent, alternate };
      }
      case "while":
      case "do-while": {
        const test = rewriteExpr(stmt.test, shadowed);
        const body = rewriteStmt(stmt.body, shadowed);
        if (test === stmt.test && body === stmt.body) return stmt;
        return { ...stmt, test, body };
      }
      case "with": {
        const object = rewriteExpr(stmt.object, shadowed);
        const body = rewriteStmt(stmt.body, shadowed);
        if (object === stmt.object && body === stmt.body) return stmt;
        return { ...stmt, object, body };
      }
      case "for": {
        const initNames: string[] = [];
        const init = stmt.initializer;
        if (init !== undefined && init.kind === "variable")
          for (let i = 0; i < init.declarations.length; i++) {
            const d = init.declarations[i];
            if (d === undefined) continue;
            const ids = bindingIdentifiers(d);
            for (let j = 0; j < ids.length; j++) {
              const id = ids[j];
              if (id !== undefined) initNames.push(id.name);
            }
          }
        const loopShadow = extendShadowed(shadowed, initNames);
        const initializer =
          stmt.initializer === undefined
            ? undefined
            : rewriteStmt(stmt.initializer, loopShadow);
        const test =
          stmt.test === undefined
            ? undefined
            : rewriteExpr(stmt.test, loopShadow);
        const update =
          stmt.update === undefined
            ? undefined
            : rewriteExpr(stmt.update, loopShadow);
        const body = rewriteStmt(stmt.body, loopShadow);
        if (
          initializer === stmt.initializer &&
          test === stmt.test &&
          update === stmt.update &&
          body === stmt.body
        )
          return stmt;
        return { ...stmt, initializer, test, update, body };
      }
      case "for-in":
      case "for-of": {
        const ids = bindingIdentifiers(stmt.binding);
        const names: string[] = [];
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          if (id !== undefined) names.push(id.name);
        }
        const loopShadow = extendShadowed(shadowed, names);
        const binding = rewriteBinding(stmt.binding, loopShadow);
        const iterable = rewriteExpr(stmt.iterable, shadowed);
        const body = rewriteStmt(stmt.body, loopShadow);
        if (
          binding === stmt.binding &&
          iterable === stmt.iterable &&
          body === stmt.body
        )
          return stmt;
        return { ...stmt, binding, iterable, body };
      }
      case "for-in-assignment":
      case "for-of-assignment": {
        const target = rewriteExpr(stmt.target, shadowed);
        const iterable = rewriteExpr(stmt.iterable, shadowed);
        const body = rewriteStmt(stmt.body, shadowed);
        if (
          target === stmt.target &&
          iterable === stmt.iterable &&
          body === stmt.body
        )
          return stmt;
        return { ...stmt, target, iterable, body };
      }
      case "try": {
        const body = rewriteBlock(stmt.body, shadowed);
        let handler: CatchClause | undefined = stmt.handler;
        if (handler !== undefined) {
          const catchNames: string[] = [];
          if (handler.binding !== undefined) {
            const ids = bindingIdentifiers(handler.binding);
            for (let i = 0; i < ids.length; i++) {
              const id = ids[i];
              if (id !== undefined) catchNames.push(id.name);
            }
          }
          const catchShadow = extendShadowed(shadowed, catchNames);
          const catchBinding =
            handler.binding === undefined
              ? undefined
              : rewriteBinding(handler.binding, catchShadow);
          const catchBody = rewriteBlock(handler.body, catchShadow);
          if (catchBinding !== handler.binding || catchBody !== handler.body)
            handler = { ...handler, binding: catchBinding, body: catchBody };
        }
        const finalizer =
          stmt.finalizer === undefined
            ? undefined
            : rewriteBlock(stmt.finalizer, shadowed);
        if (
          body === stmt.body &&
          handler === stmt.handler &&
          finalizer === stmt.finalizer
        )
          return stmt;
        return { ...stmt, body, handler, finalizer };
      }
      case "switch": {
        const expression = rewriteExpr(stmt.expression, shadowed);
        const clauseDeclNames: string[] = [];
        for (let i = 0; i < stmt.clauses.length; i++) {
          const clause = stmt.clauses[i];
          if (clause === undefined) continue;
          const names = collectBlockDeclarations(clause.statements);
          for (let j = 0; j < names.length; j++) {
            const name = names[j];
            if (name !== undefined) clauseDeclNames.push(name);
          }
        }
        const switchShadow = extendShadowed(shadowed, clauseDeclNames);
        let clausesCopy: SwitchClause[] | undefined;
        for (let i = 0; i < stmt.clauses.length; i++) {
          const clause = stmt.clauses[i];
          if (clause === undefined) continue;
          const test =
            clause.test === undefined
              ? undefined
              : rewriteExpr(clause.test, switchShadow);
          const statements = rewriteStmtList(clause.statements, switchShadow);
          if (test !== clause.test || statements !== clause.statements) {
            if (clausesCopy === undefined) clausesCopy = stmt.clauses.slice();
            clausesCopy[i] = { ...clause, test, statements };
          }
        }
        if (expression === stmt.expression && clausesCopy === undefined)
          return stmt;
        return { ...stmt, expression, clauses: clausesCopy ?? stmt.clauses };
      }
      case "label": {
        const body = rewriteStmt(stmt.body, shadowed);
        return body === stmt.body ? stmt : { ...stmt, body };
      }
      default:
        return stmt;
    }
  }

  function rewriteExpr(node: Expression, shadowed: Set<string>): Expression {
    switch (node.kind) {
      case "identifier":
        if (!shadowed.has(node.name) && members.has(node.name))
          return {
            kind: "index",
            object: {
              kind: "identifier",
              name: enumName,
              start: node.start,
              end: node.end,
            },
            index: {
              kind: "string",
              value: node.name,
              start: node.start,
              end: node.end,
            },
            start: node.start,
            end: node.end,
          };
        return node;
      case "group": {
        const expression = rewriteExpr(node.expression, shadowed);
        return expression === node.expression ? node : { ...node, expression };
      }
      case "satisfies": {
        const expression = rewriteExpr(node.expression, shadowed);
        return expression === node.expression ? node : { ...node, expression };
      }
      case "unary": {
        const operand = rewriteExpr(node.operand, shadowed);
        return operand === node.operand ? node : { ...node, operand };
      }
      case "binary": {
        const left = rewriteExpr(node.left, shadowed);
        const right = rewriteExpr(node.right, shadowed);
        if (left === node.left && right === node.right) return node;
        return { ...node, left, right };
      }
      case "conditional": {
        const test = rewriteExpr(node.test, shadowed);
        const consequent = rewriteExpr(node.consequent, shadowed);
        const alternate = rewriteExpr(node.alternate, shadowed);
        if (
          test === node.test &&
          consequent === node.consequent &&
          alternate === node.alternate
        )
          return node;
        return { ...node, test, consequent, alternate };
      }
      case "assignment": {
        const target = rewriteExpr(node.target, shadowed);
        const value = rewriteExpr(node.value, shadowed);
        if (target === node.target && value === node.value) return node;
        return { ...node, target, value };
      }
      case "compound": {
        const target = rewriteExpr(node.target, shadowed);
        const value = rewriteExpr(node.value, shadowed);
        if (target === node.target && value === node.value) return node;
        return { ...node, target, value };
      }
      case "update": {
        const target = rewriteExpr(node.target, shadowed);
        return target === node.target ? node : { ...node, target };
      }
      case "member": {
        const object = rewriteExpr(node.object, shadowed);
        return object === node.object ? node : { ...node, object };
      }
      case "index": {
        const object = rewriteExpr(node.object, shadowed);
        const index = rewriteExpr(node.index, shadowed);
        if (object === node.object && index === node.index) return node;
        return { ...node, object, index };
      }
      case "call": {
        const callee = rewriteExpr(node.callee, shadowed);
        const args = rewriteExprList(node.arguments, shadowed);
        if (callee === node.callee && args === node.arguments) return node;
        return { ...node, callee, arguments: args };
      }
      case "new": {
        const callee = rewriteExpr(node.callee, shadowed);
        const args = rewriteExprList(node.arguments, shadowed);
        if (callee === node.callee && args === node.arguments) return node;
        return { ...node, callee, arguments: args };
      }
      case "array": {
        const elements = rewriteExprList(node.elements, shadowed);
        return elements === node.elements ? node : { ...node, elements };
      }
      case "spread": {
        const value = rewriteExpr(node.value, shadowed);
        return value === node.value ? node : { ...node, value };
      }
      case "object": {
        let propsCopy: ObjectProperty[] | undefined;
        for (let i = 0; i < node.properties.length; i++) {
          const prop = node.properties[i];
          if (prop === undefined) continue;
          let next: ObjectProperty = prop;
          if (prop.kind === "spread") {
            const value = rewriteExpr(prop.value, shadowed);
            if (value !== prop.value) next = { ...prop, value };
          } else {
            const keyExpression =
              prop.keyExpression === undefined
                ? undefined
                : rewriteExpr(prop.keyExpression, shadowed);
            const value = rewriteExpr(prop.value, shadowed);
            if (keyExpression !== prop.keyExpression || value !== prop.value)
              next = {
                ...prop,
                ...(keyExpression === undefined ? {} : { keyExpression }),
                shorthand: prop.shorthand && value === prop.value,
                value,
              };
          }
          if (next !== prop) {
            if (propsCopy === undefined) propsCopy = node.properties.slice();
            propsCopy[i] = next;
          }
        }
        return propsCopy === undefined
          ? node
          : { ...node, properties: propsCopy };
      }
      case "template-expression": {
        const substitutions = rewriteExprList(node.substitutions, shadowed);
        return substitutions === node.substitutions
          ? node
          : { ...node, substitutions };
      }
      case "tagged-template": {
        const tag = rewriteExpr(node.tag, shadowed);
        const substitutions = rewriteExprList(
          node.template.substitutions,
          shadowed,
        );
        if (tag === node.tag && substitutions === node.template.substitutions)
          return node;
        const template: TemplateExpression =
          substitutions === node.template.substitutions
            ? node.template
            : { ...node.template, substitutions };
        return {
          ...node,
          tag,
          template,
        };
      }
      case "arrow": {
        const inner = extendShadowed(
          shadowed,
          collectParameterNames(node.parameters),
        );
        const parameters = rewriteParameters(node.parameters, inner);
        const nodeBody = node.body;
        const body: Expression | BlockStatement =
          nodeBody.kind === "block"
            ? rewriteBlock(nodeBody, inner)
            : rewriteExpr(nodeBody, inner);
        if (parameters === node.parameters && body === nodeBody) return node;
        return { ...node, parameters, body };
      }
      case "function-expression": {
        const extraNames = collectParameterNames(node.parameters);
        if (node.name !== undefined) extraNames.push(node.name);
        const inner = extendShadowed(shadowed, extraNames);
        const parameters = rewriteParameters(node.parameters, inner);
        const body = rewriteBlock(node.body, inner);
        if (parameters === node.parameters && body === node.body) return node;
        return { ...node, parameters, body };
      }
      case "class-expression": {
        const definition = rewriteClassDef(node.definition, shadowed);
        return definition === node.definition ? node : { ...node, definition };
      }
      case "await": {
        const expression = rewriteExpr(node.expression, shadowed);
        return expression === node.expression ? node : { ...node, expression };
      }
      case "yield": {
        const expression =
          node.expression === undefined
            ? undefined
            : rewriteExpr(node.expression, shadowed);
        return expression === node.expression ? node : { ...node, expression };
      }
      case "import-call": {
        const specifier = rewriteExpr(node.specifier, shadowed);
        const options =
          node.options === undefined
            ? undefined
            : rewriteExpr(node.options, shadowed);
        if (specifier === node.specifier && options === node.options)
          return node;
        return { ...node, specifier, options };
      }
      case "private-in": {
        const object = rewriteExpr(node.object, shadowed);
        return object === node.object ? node : { ...node, object };
      }
      default:
        return node;
    }
  }

  return rewriteExpr(expr, emptyShadowed);
}
