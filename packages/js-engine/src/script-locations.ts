import type { SourceTextView } from "@tint/source/text";
import type {
  BlockStatement,
  ClassElement,
  Expression,
  Module,
  Statement,
} from "@tint/typescript/syntax";
import type {
  ScriptPosition,
  ScriptScopeLocations,
  ScriptSourceLocations,
} from "@tint/js-runtime/objects";

interface MutableScope {
  start: ScriptPosition;
  hasExplicitStart: boolean;
  errorSite: ScriptPosition | undefined;
  throwSite: ScriptPosition | undefined;
  errorSitesByName: Map<string, ScriptPosition> | undefined;
  throwSitesByName: Map<string, ScriptPosition> | undefined;
  callSites: Map<string, ScriptPosition> | undefined;
  firstCallSite: ScriptPosition | undefined;
}

const knownErrorNames: readonly string[] = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "SuppressedError",
];

function isErrorName(name: string): boolean {
  for (const candidate of knownErrorNames) {
    if (candidate === name) return true;
  }
  return name.length >= 5 && name.slice(name.length - 5) === "Error";
}

function posOf(view: SourceTextView, offset: number): ScriptPosition {
  const result = view.positionAt(offset);
  return result.ok
    ? { line: result.value.line, column: result.value.column }
    : { line: 1, column: 1 };
}

function createScope(start: ScriptPosition): MutableScope {
  return {
    start,
    hasExplicitStart: false,
    errorSite: undefined,
    throwSite: undefined,
    errorSitesByName: undefined,
    throwSitesByName: undefined,
    callSites: undefined,
    firstCallSite: undefined,
  };
}

function recordErrorSite(
  scope: MutableScope,
  name: string | undefined,
  pos: ScriptPosition,
): void {
  if (scope.errorSite === undefined) scope.errorSite = pos;
  if (name !== undefined && name !== "") {
    let map = scope.errorSitesByName;
    if (map === undefined) {
      map = new Map<string, ScriptPosition>();
      scope.errorSitesByName = map;
    }
    if (!map.has(name)) map.set(name, pos);
  }
}

function recordThrowSite(
  scope: MutableScope,
  name: string | undefined,
  pos: ScriptPosition,
): void {
  if (scope.throwSite === undefined) scope.throwSite = pos;
  if (name !== undefined && name !== "") {
    let map = scope.throwSitesByName;
    if (map === undefined) {
      map = new Map<string, ScriptPosition>();
      scope.throwSitesByName = map;
    }
    if (!map.has(name)) map.set(name, pos);
  }
}

function recordCallSite(
  scope: MutableScope,
  name: string | undefined,
  pos: ScriptPosition,
): void {
  if (scope.firstCallSite === undefined) scope.firstCallSite = pos;
  if (name !== undefined && name !== "") {
    let map = scope.callSites;
    if (map === undefined) {
      map = new Map<string, ScriptPosition>();
      scope.callSites = map;
    }
    if (!map.has(name)) map.set(name, pos);
  }
}

function calleeNameOf(expr: Expression): string | undefined {
  if (expr.kind === "identifier") return expr.name;
  if (expr.kind === "member") return expr.property;
  if (expr.kind === "group") return calleeNameOf(expr.expression);
  return undefined;
}

function thrownErrorNameOf(expr: Expression): string | undefined {
  if (expr.kind === "new" || expr.kind === "call") {
    const name = calleeNameOf(expr.callee);
    if (name !== undefined && isErrorName(name)) return name;
  }
  if (expr.kind === "group") return thrownErrorNameOf(expr.expression);
  return undefined;
}

function hasInterestingSites(scope: MutableScope): boolean {
  return (
    scope.errorSite !== undefined ||
    scope.throwSite !== undefined ||
    scope.firstCallSite !== undefined
  );
}

/** Extract source line/column lookup tables for top-level and function scopes
 * from a parsed Script AST. Computed once per unique source string and shared
 * across contexts via PreparedScript. */
export function extractScriptLocations(
  module: Module,
  view: SourceTextView,
): ScriptSourceLocations {
  const topLevel = createScope({ line: 1, column: 1 });
  const functions = new Map<string, MutableScope>();
  let anonymous: MutableScope | undefined;

  function finishFunctionScope(
    name: string | undefined,
    child: MutableScope,
  ): void {
    if (name !== undefined && name !== "") {
      if (!functions.has(name)) functions.set(name, child);
    } else if (
      anonymous === undefined ||
      (!hasInterestingSites(anonymous) && hasInterestingSites(child))
    ) {
      anonymous = child;
    }
  }

  function registerStatementFunctionScope(
    name: string | undefined,
    startOffset: number,
    body: Statement,
  ): void {
    const child = createScope(posOf(view, startOffset));
    if (body.kind === "block") {
      visitStatements(body.statements, child);
    } else {
      visitStatement(body, child);
    }
    finishFunctionScope(name, child);
  }

  function registerArrowFunctionScope(
    name: string | undefined,
    startOffset: number,
    body: BlockStatement | Expression,
  ): void {
    const child = createScope(posOf(view, startOffset));
    if (body.kind === "block") {
      visitStatements(body.statements, child);
    } else {
      visitExpression(body, child, undefined);
    }
    finishFunctionScope(name, child);
  }

  function visitStatements(
    statements: readonly Statement[],
    scope: MutableScope,
  ): void {
    for (const statement of statements) {
      if (statement !== undefined) visitStatement(statement, scope);
    }
  }

  function visitStatement(statement: Statement, scope: MutableScope): void {
    if (
      !scope.hasExplicitStart &&
      statement.kind !== "function" &&
      statement.kind !== "empty" &&
      statement.kind !== "interface" &&
      statement.kind !== "type-alias"
    ) {
      scope.start = posOf(view, statement.start);
      scope.hasExplicitStart = true;
    }
    switch (statement.kind) {
      case "throw": {
        const throwPos = posOf(view, statement.start);
        const expr = statement.expression;
        const errorName = thrownErrorNameOf(expr);
        recordThrowSite(scope, errorName, throwPos);
        if (expr.kind === "new" || expr.kind === "call") {
          recordErrorSite(scope, errorName, posOf(view, expr.start));
        } else {
          recordErrorSite(scope, errorName, throwPos);
        }
        visitExpression(expr, scope, undefined);
        return;
      }
      case "expression":
        visitExpression(statement.expression, scope, undefined);
        return;
      case "return":
        if (statement.expression !== undefined)
          visitExpression(statement.expression, scope, undefined);
        return;
      case "variable":
        for (const decl of statement.declarations) {
          if (decl === undefined || decl.initializer === undefined) continue;
          const inferredName =
            decl.kind !== "object-binding" && decl.kind !== "array-binding"
              ? decl.name
              : undefined;
          visitExpression(decl.initializer, scope, inferredName);
        }
        return;
      case "function":
        registerStatementFunctionScope(
          statement.name,
          statement.sourceStart ?? statement.start,
          statement.body,
        );
        return;
      case "class":
        visitClassElements(statement.definition.elements, scope);
        return;
      case "block":
        visitStatements(statement.statements, scope);
        return;
      case "if":
        visitExpression(statement.test, scope, undefined);
        visitStatement(statement.consequent, scope);
        if (statement.alternate !== undefined)
          visitStatement(statement.alternate, scope);
        return;
      case "while":
      case "do-while":
        visitExpression(statement.test, scope, undefined);
        visitStatement(statement.body, scope);
        return;
      case "with":
        visitExpression(statement.object, scope, undefined);
        visitStatement(statement.body, scope);
        return;
      case "for":
        if (statement.initializer !== undefined)
          visitStatement(statement.initializer, scope);
        if (statement.test !== undefined)
          visitExpression(statement.test, scope, undefined);
        if (statement.update !== undefined)
          visitExpression(statement.update, scope, undefined);
        visitStatement(statement.body, scope);
        return;
      case "for-in":
      case "for-of":
        visitExpression(statement.iterable, scope, undefined);
        visitStatement(statement.body, scope);
        return;
      case "for-in-assignment":
      case "for-of-assignment":
        visitExpression(statement.target, scope, undefined);
        visitExpression(statement.iterable, scope, undefined);
        visitStatement(statement.body, scope);
        return;
      case "try":
        visitStatements(statement.body.statements, scope);
        if (statement.handler !== undefined)
          visitStatements(statement.handler.body.statements, scope);
        if (statement.finalizer !== undefined)
          visitStatements(statement.finalizer.statements, scope);
        return;
      case "switch":
        visitExpression(statement.expression, scope, undefined);
        for (const clause of statement.clauses) {
          if (clause === undefined) continue;
          if (clause.test !== undefined)
            visitExpression(clause.test, scope, undefined);
          visitStatements(clause.statements, scope);
        }
        return;
      case "label":
        visitStatement(statement.body, scope);
        return;
      default:
        return;
    }
  }

  function classElementName(element: ClassElement): string | undefined {
    if (element.kind === "static-block") return undefined;
    if (element.computed) return undefined;
    const key = element.key;
    if (key.kind === "identifier") return key.name;
    if (key.kind === "string") return key.value;
    return undefined;
  }

  function visitClassElements(
    elements: readonly ClassElement[],
    scope: MutableScope,
  ): void {
    for (const element of elements) {
      if (element === undefined) continue;
      if (element.kind === "static-block") {
        visitStatements(element.body.statements, scope);
      } else if (
        element.kind === "method" ||
        element.kind === "get" ||
        element.kind === "set"
      ) {
        const body = element.body;
        if (body !== undefined) {
          registerStatementFunctionScope(
            classElementName(element),
            element.sourceStart ?? element.start,
            body,
          );
        }
      } else if (element.kind === "field") {
        const initializer = element.initializer;
        if (initializer !== undefined) {
          visitExpression(initializer, scope, classElementName(element));
        }
      }
    }
  }

  function visitExpression(
    expr: Expression,
    scope: MutableScope,
    inferredName: string | undefined,
  ): void {
    switch (expr.kind) {
      case "new": {
        const name = calleeNameOf(expr.callee);
        const pos = posOf(view, expr.start);
        if (name !== undefined && isErrorName(name)) {
          recordErrorSite(scope, name, pos);
        } else {
          recordCallSite(scope, name, pos);
        }
        visitExpression(expr.callee, scope, undefined);
        for (const arg of expr.arguments) {
          if (arg !== undefined) visitExpression(arg, scope, undefined);
        }
        return;
      }
      case "call": {
        const name = calleeNameOf(expr.callee);
        const pos = posOf(view, expr.start);
        if (name !== undefined && isErrorName(name)) {
          recordErrorSite(scope, name, pos);
        } else {
          recordCallSite(scope, name, pos);
        }
        visitExpression(expr.callee, scope, undefined);
        for (const arg of expr.arguments) {
          if (arg !== undefined) visitExpression(arg, scope, undefined);
        }
        return;
      }
      case "function-expression":
        registerStatementFunctionScope(
          expr.name ?? inferredName,
          expr.start,
          expr.body,
        );
        return;
      case "arrow":
        registerArrowFunctionScope(inferredName, expr.start, expr.body);
        return;
      case "class-expression":
        visitClassElements(expr.definition.elements, scope);
        return;
      case "assignment": {
        const target = expr.target;
        const targetName =
          target.kind === "identifier"
            ? target.name
            : target.kind === "member"
              ? target.property
              : undefined;
        visitExpression(target, scope, undefined);
        visitExpression(expr.value, scope, targetName);
        return;
      }
      case "compound":
        visitExpression(expr.target, scope, undefined);
        visitExpression(expr.value, scope, undefined);
        return;
      case "binary":
        visitExpression(expr.left, scope, undefined);
        visitExpression(expr.right, scope, undefined);
        return;
      case "unary":
        visitExpression(expr.operand, scope, undefined);
        return;
      case "update":
        visitExpression(expr.target, scope, undefined);
        return;
      case "conditional":
        visitExpression(expr.test, scope, undefined);
        visitExpression(expr.consequent, scope, undefined);
        visitExpression(expr.alternate, scope, undefined);
        return;
      case "member":
        visitExpression(expr.object, scope, undefined);
        return;
      case "index":
        visitExpression(expr.object, scope, undefined);
        visitExpression(expr.index, scope, undefined);
        return;
      case "array":
        for (const element of expr.elements) {
          if (element !== undefined) visitExpression(element, scope, undefined);
        }
        return;
      case "object":
        for (const prop of expr.properties) {
          if (prop === undefined) continue;
          if (prop.kind === "spread") {
            visitExpression(prop.value, scope, undefined);
          } else {
            const propName = prop.computed === true ? undefined : prop.name;
            visitExpression(prop.value, scope, propName);
          }
        }
        return;
      case "spread":
        visitExpression(expr.value, scope, undefined);
        return;
      case "group":
      case "await":
      case "satisfies":
        visitExpression(expr.expression, scope, inferredName);
        return;
      case "yield":
        if (expr.expression !== undefined)
          visitExpression(expr.expression, scope, undefined);
        return;
      case "tagged-template":
        visitExpression(expr.tag, scope, undefined);
        for (const part of expr.template.substitutions) {
          if (part !== undefined) visitExpression(part, scope, undefined);
        }
        return;
      case "template-expression":
        for (const part of expr.substitutions) {
          if (part !== undefined) visitExpression(part, scope, undefined);
        }
        return;
      case "import-call":
        visitExpression(expr.specifier, scope, undefined);
        if (expr.options !== undefined)
          visitExpression(expr.options, scope, undefined);
        return;
      case "private-in":
        visitExpression(expr.object, scope, undefined);
        return;
      default:
        return;
    }
  }

  visitStatements(module.statements, topLevel);

  const frozenFunctions = new Map<string, ScriptScopeLocations>();
  for (const [name, scope] of functions) frozenFunctions.set(name, scope);
  return {
    topLevel,
    functions: frozenFunctions,
    anonymous,
  };
}
