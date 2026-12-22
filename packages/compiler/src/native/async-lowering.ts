import type { CheckedClosures } from "@tint/typescript/checker";
import type { Type } from "@tint/typescript/types";
import {
  rewriteModule,
  visitModule,
  type BlockStatement,
  type CatchClause,
  type ClassElement,
  type Expression,
  type Module,
  type ObjectProperty,
  type Parameter,
  type PropertySignature,
  type Span,
  type Statement,
  type SwitchClause,
  type TypeNode,
  type VariableBinding,
} from "@tint/typescript/syntax";

export interface AsyncRuntimeHelpers {
  readonly resolve: string;
  readonly reject: string;
  readonly run: string;
  readonly iteratorOpen?: string | undefined;
}

interface LoopTarget {
  readonly label: string | undefined;
  readonly breakState: number;
  readonly continueState: number;
  readonly tryDepth: number;
}

interface TryFrame {
  readonly handlerState: number;
  readonly isFinally: boolean;
  readonly finallyExitState: number;
}

interface HoistedVar {
  readonly name: string;
  readonly needsNonNull: boolean;
}

type ForOfStatement = Statement & {
  readonly kind: "for-of" | "for-in";
};

function at(span: Span): Span {
  return { start: span.start, end: span.end };
}

function idExpr(name: string, span: Span): Expression {
  return { ...at(span), kind: "identifier", name };
}

function numExpr(value: number, span: Span): Expression {
  return { ...at(span), kind: "number", value, raw: String(value) };
}

function boolExpr(value: boolean, span: Span): Expression {
  return { ...at(span), kind: "boolean", value };
}

function strExpr(value: string, span: Span): Expression {
  return { ...at(span), kind: "string", value };
}

function undefExpr(span: Span): Expression {
  return idExpr("undefined", span);
}

function namedType(
  name: string,
  span: Span,
  args?: readonly TypeNode[],
): TypeNode {
  return args !== undefined && args.length > 0
    ? { ...at(span), kind: "named", name, arguments: args }
    : { ...at(span), kind: "named", name };
}

function callExpr(
  callee: Expression,
  args: readonly Expression[],
  span: Span,
): Expression {
  return { ...at(span), kind: "call", callee, arguments: args };
}

function assignExpr(
  target: Expression,
  value: Expression,
  span: Span,
): Expression {
  return { ...at(span), kind: "assignment", target, value };
}

function exprStmt(expression: Expression, span: Span): Statement {
  return { ...at(span), kind: "expression", expression };
}

function blockStmt(
  statements: readonly Statement[],
  span: Span,
): BlockStatement {
  return { ...at(span), kind: "block", statements };
}

function varDecl(
  mode: "const" | "let",
  name: string,
  type: TypeNode | undefined,
  initializer: Expression | undefined,
  span: Span,
): Statement {
  return {
    ...at(span),
    kind: "variable",
    mode,
    exported: false,
    declarations: [
      {
        ...at(span),
        kind: "binding",
        name,
        type,
        initializer,
      },
    ],
  };
}

function asCast(
  expression: Expression,
  type: TypeNode,
  span: Span,
): Expression {
  return { ...at(span), kind: "satisfies", assertion: "as", expression, type };
}

function nonNullExpr(expression: Expression, span: Span): Expression {
  return {
    ...at(span),
    kind: "satisfies",
    assertion: "non-null",
    expression,
    type: namedType("unknown", span),
  };
}

function memberExpr(
  object: Expression,
  property: string,
  span: Span,
): Expression {
  return { ...at(span), kind: "member", object, property };
}

function indexExpr(
  object: Expression,
  index: Expression,
  span: Span,
): Expression {
  return { ...at(span), kind: "index", object, index };
}

function binaryExpr(
  operator: string,
  left: Expression,
  right: Expression,
  span: Span,
): Expression {
  return { ...at(span), kind: "binary", operator, left, right };
}

/** Check whether an expression contains `await` without descending into nested functions/classes. */
function exprHasAwait(node: Expression | undefined): boolean {
  if (node === undefined) return false;
  switch (node.kind) {
    case "await":
      return true;
    case "arrow":
    case "function-expression":
    case "class-expression":
    case "identifier":
    case "number":
    case "bigint":
    case "string":
    case "boolean":
    case "null":
    case "this":
    case "super":
    case "regexp":
    case "new-target":
    case "import-meta":
    case "elision":
      return false;
    case "group":
    case "yield":
    case "satisfies":
      return exprHasAwait(node.expression);
    case "unary":
      return exprHasAwait(node.operand);
    case "update":
      return exprHasAwait(node.target);
    case "spread":
      return exprHasAwait(node.value);
    case "binary":
      return exprHasAwait(node.left) || exprHasAwait(node.right);
    case "assignment":
    case "compound":
      return exprHasAwait(node.target) || exprHasAwait(node.value);
    case "conditional":
      return (
        exprHasAwait(node.test) ||
        exprHasAwait(node.consequent) ||
        exprHasAwait(node.alternate)
      );
    case "call":
    case "new":
      return (
        exprHasAwait(node.callee) ||
        node.arguments.some((arg) => exprHasAwait(arg))
      );
    case "member":
      return exprHasAwait(node.object);
    case "index":
      return exprHasAwait(node.object) || exprHasAwait(node.index);
    case "array":
      return node.elements.some((el) => exprHasAwait(el));
    case "object":
      return node.properties.some((prop) => {
        if (prop === undefined) return false;
        if (prop.kind === "spread") return exprHasAwait(prop.value);
        return (
          (prop.keyExpression !== undefined &&
            exprHasAwait(prop.keyExpression)) ||
          exprHasAwait(prop.value)
        );
      });
    case "template-expression":
      return node.substitutions.some((e) => exprHasAwait(e));
    case "tagged-template":
      return (
        exprHasAwait(node.tag) ||
        node.template.substitutions.some((e) => exprHasAwait(e))
      );
    case "import-call":
      return (
        exprHasAwait(node.specifier) ||
        (node.options !== undefined && exprHasAwait(node.options))
      );
    case "private-in":
      return exprHasAwait(node.object);
  }
}

function bindingHasAwait(binding: VariableBinding | undefined): boolean {
  if (binding === undefined) return false;
  if (binding.initializer !== undefined && exprHasAwait(binding.initializer))
    return true;
  if (binding.kind === "object-binding") {
    for (const prop of binding.properties) {
      if (prop === undefined) continue;
      if (prop.keyExpression !== undefined && exprHasAwait(prop.keyExpression))
        return true;
      if (bindingHasAwait(prop.binding)) return true;
    }
    return false;
  }
  if (binding.kind === "array-binding") {
    for (const el of binding.elements) {
      if (bindingHasAwait(el)) return true;
    }
    return bindingHasAwait(binding.rest);
  }
  return false;
}

/** Check whether a statement contains `await` or `for await` without descending into nested functions/classes. */
function stmtHasSuspension(node: Statement | undefined): boolean {
  if (node === undefined) return false;
  switch (node.kind) {
    case "function":
    case "class":
    case "interface":
    case "type-alias":
    case "empty":
    case "debugger":
    case "break":
    case "continue":
    case "export":
    case "import-equals":
    case "namespace":
      return false;
    case "block":
      return node.statements.some((s) => stmtHasSuspension(s));
    case "expression":
      return exprHasAwait(node.expression);
    case "return":
      return exprHasAwait(node.expression);
    case "throw":
      return exprHasAwait(node.expression);
    case "variable":
      return node.declarations.some((d) => bindingHasAwait(d));
    case "if":
      return (
        exprHasAwait(node.test) ||
        stmtHasSuspension(node.consequent) ||
        stmtHasSuspension(node.alternate)
      );
    case "while":
    case "do-while":
      return exprHasAwait(node.test) || stmtHasSuspension(node.body);
    case "for":
      return (
        (node.initializer !== undefined &&
          (node.initializer.kind === "variable"
            ? stmtHasSuspension(node.initializer)
            : stmtHasSuspension(node.initializer))) ||
        exprHasAwait(node.test) ||
        exprHasAwait(node.update) ||
        stmtHasSuspension(node.body)
      );
    case "for-of":
      return (
        node.await === true ||
        exprHasAwait(node.iterable) ||
        stmtHasSuspension(node.body)
      );
    case "for-in":
      return exprHasAwait(node.iterable) || stmtHasSuspension(node.body);
    case "for-of-assignment":
      return (
        node.await === true ||
        exprHasAwait(node.iterable) ||
        exprHasAwait(node.target) ||
        stmtHasSuspension(node.body)
      );
    case "for-in-assignment":
      return (
        exprHasAwait(node.iterable) ||
        exprHasAwait(node.target) ||
        stmtHasSuspension(node.body)
      );
    case "switch":
      return (
        exprHasAwait(node.expression) ||
        node.clauses.some(
          (c) =>
            c !== undefined &&
            (exprHasAwait(c.test) ||
              c.statements.some((s) => stmtHasSuspension(s))),
        )
      );
    case "try":
      return (
        stmtHasSuspension(node.body) ||
        (node.handler !== undefined && stmtHasSuspension(node.handler.body)) ||
        (node.finalizer !== undefined && stmtHasSuspension(node.finalizer))
      );
    case "label":
      return stmtHasSuspension(node.body);
    case "with":
      return exprHasAwait(node.object) || stmtHasSuspension(node.body);
    case "export-default":
      return exprHasAwait(node.value);
    default:
      return false;
  }
}

/** Check if a statement references `this` (without crossing nested non-arrow functions). */
function stmtUsesThis(node: Statement | undefined): boolean {
  if (node === undefined) return false;
  let found = false;
  function visitExpr(e: Expression | undefined): void {
    if (e === undefined || found) return;
    if (e.kind === "this") {
      found = true;
      return;
    }
    if (e.kind === "function-expression" || e.kind === "class-expression")
      return;
    if (e.kind === "arrow") {
      const arrowBody = e.body;
      if (arrowBody.kind === "block") visitStmt(arrowBody);
      else visitExpr(arrowBody);
      return;
    }
    switch (e.kind) {
      case "group":
      case "await":
      case "yield":
      case "satisfies":
        visitExpr(e.expression);
        return;
      case "unary":
        visitExpr(e.operand);
        return;
      case "update":
        visitExpr(e.target);
        return;
      case "spread":
        visitExpr(e.value);
        return;
      case "binary":
        visitExpr(e.left);
        visitExpr(e.right);
        return;
      case "assignment":
      case "compound":
        visitExpr(e.target);
        visitExpr(e.value);
        return;
      case "conditional":
        visitExpr(e.test);
        visitExpr(e.consequent);
        visitExpr(e.alternate);
        return;
      case "call":
      case "new":
        visitExpr(e.callee);
        for (const a of e.arguments) visitExpr(a);
        return;
      case "member":
        visitExpr(e.object);
        return;
      case "index":
        visitExpr(e.object);
        visitExpr(e.index);
        return;
      case "array":
        for (const el of e.elements) visitExpr(el);
        return;
      case "object":
        for (const p of e.properties) {
          if (p === undefined) continue;
          if (p.kind === "spread") visitExpr(p.value);
          else {
            if (p.keyExpression !== undefined) visitExpr(p.keyExpression);
            visitExpr(p.value);
          }
        }
        return;
      case "template-expression":
        for (const ex of e.substitutions) visitExpr(ex);
        return;
      case "tagged-template":
        visitExpr(e.tag);
        for (const ex of e.template.substitutions) visitExpr(ex);
        return;
      case "private-in":
        visitExpr(e.object);
        return;
      default:
        return;
    }
  }
  function visitStmt(s: Statement | undefined): void {
    if (s === undefined || found) return;
    switch (s.kind) {
      case "function":
      case "class":
      case "interface":
      case "type-alias":
      case "empty":
      case "debugger":
      case "break":
      case "continue":
        return;
      case "block":
        for (const child of s.statements) visitStmt(child);
        return;
      case "expression":
      case "return":
      case "throw":
        visitExpr(s.expression);
        return;
      case "variable":
        for (const d of s.declarations) {
          if (d !== undefined && d.initializer !== undefined)
            visitExpr(d.initializer);
        }
        return;
      case "if":
        visitExpr(s.test);
        visitStmt(s.consequent);
        visitStmt(s.alternate);
        return;
      case "while":
      case "do-while":
        visitExpr(s.test);
        visitStmt(s.body);
        return;
      case "for":
        if (s.initializer !== undefined) visitStmt(s.initializer);
        visitExpr(s.test);
        visitExpr(s.update);
        visitStmt(s.body);
        return;
      case "for-of":
      case "for-in":
        visitExpr(s.iterable);
        visitStmt(s.body);
        return;
      case "switch":
        visitExpr(s.expression);
        for (const c of s.clauses) {
          if (c === undefined) continue;
          visitExpr(c.test);
          for (const st of c.statements) visitStmt(st);
        }
        return;
      case "try":
        visitStmt(s.body);
        if (s.handler !== undefined) visitStmt(s.handler.body);
        if (s.finalizer !== undefined) visitStmt(s.finalizer);
        return;
      case "label":
        visitStmt(s.body);
        return;
      default:
        return;
    }
  }
  visitStmt(node);
  return found;
}

/** Synthesize a TypeNode from a checker Type ID for hoisted locals and casts. */
function synthesizeTypeNode(
  typeId: number | undefined,
  checked: CheckedClosures,
  span: Span,
  reverseNames: ReadonlyMap<number, string>,
  seen: Set<number>,
): TypeNode {
  if (typeId === undefined) return namedType("unknown", span);
  const id: number = typeId;
  const t: Type | undefined = checked.types[id];
  if (t === undefined) return namedType("unknown", span);
  const named = reverseNames.get(id);
  if (named !== undefined) return namedType(named, span);
  switch (t.kind) {
    case "number":
      return namedType("number", span);
    case "string":
      return namedType("string", span);
    case "boolean":
      return namedType("boolean", span);
    case "undefined":
      return namedType("undefined", span);
    case "null":
      return namedType("null", span);
    case "void":
      return namedType("void", span);
    case "never":
      return namedType("never", span);
    case "bigint":
      return namedType("bigint", span);
    case "unknown":
    case "void-value":
      return namedType("unknown", span);
    case "dynamic-result":
      return namedType("$tint_dynamic", span);
    case "literal":
      return namedType(
        typeof t.value === "number"
          ? "number"
          : typeof t.value === "string"
            ? "string"
            : "boolean",
        span,
      );
    case "Error":
    case "TypeError":
    case "RangeError":
    case "ArrayBuffer":
    case "SharedArrayBuffer":
    case "DataView":
    case "Uint8Array":
    case "Int8Array":
    case "Uint8ClampedArray":
    case "Int16Array":
    case "Uint16Array":
    case "Int32Array":
    case "Uint32Array":
    case "Float32Array":
    case "Float64Array":
    case "BigInt64Array":
    case "BigUint64Array":
    case "Float16Array":
      return namedType(t.kind, span);
    case "array":
      if (seen.has(id)) return namedType("unknown", span);
      seen.add(id);
      try {
        const el = synthesizeTypeNode(
          t.element,
          checked,
          span,
          reverseNames,
          seen,
        );
        return {
          ...at(span),
          kind: "array",
          element: el,
          ...(t.readonly ? { readonly: true } : {}),
        };
      } finally {
        seen.delete(id);
      }
    case "map":
      if (seen.has(id)) return namedType("unknown", span);
      seen.add(id);
      try {
        return namedType(t.readonly ? "ReadonlyMap" : "Map", span, [
          synthesizeTypeNode(t.key, checked, span, reverseNames, seen),
          synthesizeTypeNode(t.value, checked, span, reverseNames, seen),
        ]);
      } finally {
        seen.delete(id);
      }
    case "set":
      if (seen.has(id)) return namedType("unknown", span);
      seen.add(id);
      try {
        return namedType(t.readonly ? "ReadonlySet" : "Set", span, [
          synthesizeTypeNode(t.element, checked, span, reverseNames, seen),
        ]);
      } finally {
        seen.delete(id);
      }
    case "union":
      if (seen.has(id)) return namedType("unknown", span);
      seen.add(id);
      try {
        const members = t.members.map((m: number) =>
          synthesizeTypeNode(m, checked, span, reverseNames, seen),
        );
        return { ...at(span), kind: "union", members };
      } finally {
        seen.delete(id);
      }
    case "function":
      if (seen.has(id)) return namedType("unknown", span);
      seen.add(id);
      try {
        const params: Parameter[] = t.parameters.map(
          (p: number, idx: number) => ({
            ...at(span),
            kind: "binding",
            name: "$p" + String(idx),
            type: synthesizeTypeNode(p, checked, span, reverseNames, seen),
            ...(t.rest === true && idx === t.parameters.length - 1
              ? { rest: true }
              : {}),
          }),
        );
        const ret = synthesizeTypeNode(
          t.result,
          checked,
          span,
          reverseNames,
          seen,
        );
        return {
          ...at(span),
          kind: "function",
          parameters: params,
          returnType: ret,
        };
      } finally {
        seen.delete(id);
      }
    case "object": {
      if (t.promiseValue !== undefined) {
        if (seen.has(id)) return namedType("unknown", span);
        seen.add(id);
        try {
          return namedType("Promise", span, [
            synthesizeTypeNode(
              t.promiseValue,
              checked,
              span,
              reverseNames,
              seen,
            ),
          ]);
        } finally {
          seen.delete(id);
        }
      }
      if (t.realmLibrary !== undefined) {
        return namedType(
          t.realmConstructor === true
            ? t.realmLibrary + "Constructor"
            : t.realmLibrary,
          span,
        );
      }
      if (t.iteratorElement !== undefined) {
        if (seen.has(id)) return namedType("unknown", span);
        seen.add(id);
        try {
          return namedType("Iterable", span, [
            synthesizeTypeNode(
              t.iteratorElement,
              checked,
              span,
              reverseNames,
              seen,
            ),
          ]);
        } finally {
          seen.delete(id);
        }
      }
      if (seen.has(id)) return namedType("unknown", span);
      seen.add(id);
      try {
        const properties: PropertySignature[] = [];
        for (const prop of t.properties) {
          if (prop === undefined || prop.name.startsWith("\0")) continue;
          properties.push({
            ...at(span),
            name: prop.name,
            type: synthesizeTypeNode(
              prop.type,
              checked,
              span,
              reverseNames,
              seen,
            ),
            readonly: prop.readonly,
            ...(prop.optional ? { optional: true } : {}),
          });
        }
        return { ...at(span), kind: "object", properties };
      } finally {
        seen.delete(id);
      }
    }
    default:
      return namedType("unknown", span);
  }
}

function isDowncastableType(
  typeId: number | undefined,
  checked: CheckedClosures,
): boolean {
  if (typeId === undefined) return false;
  const t = checked.types[typeId];
  if (t === undefined) return false;
  switch (t.kind) {
    case "number":
    case "string":
    case "boolean":
    case "bigint":
    case "undefined":
    case "null":
    case "Uint8Array":
    case "SharedArrayBuffer":
    case "TypeError":
    case "RangeError":
    case "Error":
      return true;
    case "object":
      return (
        t.promiseValue !== undefined ||
        t.iteratorElement !== undefined ||
        (t.realmLibrary === "Promise" && t.realmConstructor !== true) ||
        (t.call === undefined && t.construct === undefined)
      );
    case "union":
      return t.members.every(
        (m: number | undefined) =>
          m !== undefined && isDowncastableType(m, checked),
      );
    default:
      return false;
  }
}

function defaultInitializerForType(
  typeId: number | undefined,
  checked: CheckedClosures,
  span: Span,
): { readonly init: Expression; readonly needsUndefinedUnion: boolean } {
  const t = typeId === undefined ? undefined : checked.types[typeId];
  if (t === undefined)
    return { init: undefExpr(span), needsUndefinedUnion: false };
  switch (t.kind) {
    case "number":
      return { init: numExpr(0, span), needsUndefinedUnion: false };
    case "string":
      return { init: strExpr("", span), needsUndefinedUnion: false };
    case "boolean":
      return { init: boolExpr(false, span), needsUndefinedUnion: false };
    case "undefined":
    case "void":
    case "unknown":
    case "dynamic-result":
    case "void-value":
      return { init: undefExpr(span), needsUndefinedUnion: false };
    case "null":
      return {
        init: { ...at(span), kind: "null" },
        needsUndefinedUnion: false,
      };
    case "bigint":
      return {
        init: { ...at(span), kind: "bigint", value: "0", raw: "0n" },
        needsUndefinedUnion: false,
      };
    case "literal":
      return {
        init:
          typeof t.value === "number"
            ? numExpr(0, span)
            : typeof t.value === "string"
              ? strExpr("", span)
              : boolExpr(false, span),
        needsUndefinedUnion: false,
      };
    case "union": {
      const hasUndef = t.members.some(
        (m: number | undefined) =>
          m !== undefined && checked.types[m]?.kind === "undefined",
      );
      return { init: undefExpr(span), needsUndefinedUnion: !hasUndef };
    }
    default:
      return { init: undefExpr(span), needsUndefinedUnion: true };
  }
}

function wrapPromiseReturn(
  expr: Expression,
  returnTypeNode: TypeNode | undefined,
  span: Span,
): Expression {
  if (returnTypeNode === undefined) return expr;
  return asCast(expr, returnTypeNode, span);
}

/** Lower a zero-await async body: no state machine or closure allocation needed. */
function lowerSyncAsyncBody(
  body: Expression | BlockStatement,
  returnTypeNode: TypeNode | undefined,
  helpers: AsyncRuntimeHelpers,
  span: Span,
): BlockStatement {
  function rewriteStmts(stmts: readonly Statement[]): Statement[] {
    const out: Statement[] = [];
    for (const s of stmts) {
      if (s !== undefined) out.push(rewriteStmt(s));
    }
    return out;
  }
  function rewriteStmt(s: Statement): Statement {
    switch (s.kind) {
      case "return": {
        const arg = s.expression ?? undefExpr(s);
        return {
          ...s,
          expression: wrapPromiseReturn(
            callExpr(idExpr(helpers.resolve, s), [arg], s),
            returnTypeNode,
            s,
          ),
        };
      }
      case "block":
        return { ...s, statements: rewriteStmts(s.statements) };
      case "if":
        return {
          ...s,
          consequent: rewriteStmt(s.consequent),
          alternate:
            s.alternate === undefined ? undefined : rewriteStmt(s.alternate),
        };
      case "while":
      case "do-while":
      case "for":
      case "for-of":
      case "for-in":
      case "for-of-assignment":
      case "for-in-assignment":
      case "label":
      case "with":
        return { ...s, body: rewriteStmt(s.body) };
      case "switch":
        return {
          ...s,
          clauses: s.clauses.map((c) =>
            c === undefined
              ? c
              : { ...c, statements: rewriteStmts(c.statements) },
          ),
        };
      case "try": {
        const tryHandler = s.handler;
        const tryFinalizer = s.finalizer;
        return {
          ...s,
          body: blockStmt(rewriteStmts(s.body.statements), s.body),
          handler:
            tryHandler === undefined
              ? undefined
              : {
                  ...tryHandler,
                  body: blockStmt(
                    rewriteStmts(tryHandler.body.statements),
                    tryHandler.body,
                  ),
                },
          finalizer:
            tryFinalizer === undefined
              ? undefined
              : blockStmt(rewriteStmts(tryFinalizer.statements), tryFinalizer),
        };
      }
      default:
        return s;
    }
  }
  const tryBodyStmts: Statement[] =
    body.kind === "block" ? rewriteStmts(body.statements) : [];
  if (body.kind === "block") {
    tryBodyStmts.push({
      ...at(span),
      kind: "return",
      expression: wrapPromiseReturn(
        callExpr(idExpr(helpers.resolve, span), [undefExpr(span)], span),
        returnTypeNode,
        span,
      ),
    });
  } else {
    tryBodyStmts.push({
      ...at(span),
      kind: "return",
      expression: wrapPromiseReturn(
        callExpr(idExpr(helpers.resolve, span), [body], span),
        returnTypeNode,
        span,
      ),
    });
  }
  const errName = "$tint_async_err";
  const catchClause: CatchClause = {
    ...at(span),
    binding: {
      ...at(span),
      kind: "binding",
      name: errName,
      type: undefined,
      initializer: undefined,
    },
    body: blockStmt(
      [
        {
          ...at(span),
          kind: "return",
          expression: wrapPromiseReturn(
            callExpr(
              idExpr(helpers.reject, span),
              [idExpr(errName, span)],
              span,
            ),
            returnTypeNode,
            span,
          ),
        },
      ],
      span,
    ),
  };
  return blockStmt(
    [
      {
        ...at(span),
        kind: "try",
        body: blockStmt(tryBodyStmts, span),
        handler: catchClause,
        finalizer: undefined,
      },
    ],
    span,
  );
}

/** Lower a suspending async body into a typed state-machine closure driven by `helpers.run`. */
function lowerSuspendingAsyncBody(
  body: Expression | BlockStatement,
  returnTypeNode: TypeNode | undefined,
  checked: CheckedClosures,
  helpers: AsyncRuntimeHelpers,
  reverseNames: ReadonlyMap<number, string>,
  exprTypes: ReadonlyMap<string, number>,
  bindingTypesBySpan: ReadonlyMap<string, number>,
  isMethod: boolean,
  span: Span,
): BlockStatement {
  const states: Statement[][] = [];
  const hoistedDecls: Statement[] = [];
  let currentState = 0;
  let tempSerial = 0;
  let usesTryStack = false;
  let usesStepBox = false;
  const loopStack: LoopTarget[] = [];
  const tryStack: TryFrame[] = [];
  const varScopes: Map<string, HoistedVar>[] = [];

  function lookupExprType(e: Expression | undefined): number | undefined {
    if (e === undefined) return undefined;
    return (
      checked.expressions.get(e) ??
      exprTypes.get(e.kind + ":" + String(e.start) + ":" + String(e.end))
    );
  }

  function lookupBindingType(s: Span): number | undefined {
    return bindingTypesBySpan.get(String(s.start) + ":" + String(s.end));
  }

  function allocState(): number {
    const id = states.length;
    states.push([]);
    return id;
  }

  function emit(stmt: Statement): void {
    const bucket = states[currentState];
    if (bucket === undefined) throw "ASYNC_STATE_INVARIANT";
    bucket.push(stmt);
  }

  function jumpTo(targetState: number, s: Span): void {
    emit(
      exprStmt(
        assignExpr(idExpr("$tint_state", s), numExpr(targetState, s), s),
        s,
      ),
    );
    emit({ ...at(s), kind: "continue", label: undefined });
  }

  function lookupHoisted(name: string): HoistedVar | undefined {
    for (let i = varScopes.length - 1; i >= 0; i--) {
      const scope = varScopes[i];
      if (scope === undefined) continue;
      const found = scope.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  function allocTemp(
    prefix: string,
    typeId: number | undefined,
    s: Span,
    explicitType?: TypeNode,
  ): HoistedVar {
    const name = "$tint_" + prefix + "_" + String(tempSerial++);
    const baseType =
      explicitType ??
      synthesizeTypeNode(typeId, checked, s, reverseNames, new Set());
    let init: Expression;
    let needsUndefinedUnion: boolean;
    if (explicitType !== undefined && typeId === undefined) {
      if (explicitType.kind === "named" && explicitType.name === "number") {
        init = numExpr(0, s);
        needsUndefinedUnion = false;
      } else if (
        explicitType.kind === "named" &&
        explicitType.name === "unknown"
      ) {
        init = undefExpr(s);
        needsUndefinedUnion = false;
      } else {
        init = undefExpr(s);
        needsUndefinedUnion = true;
      }
    } else {
      const defaults = defaultInitializerForType(typeId, checked, s);
      init = defaults.init;
      needsUndefinedUnion = defaults.needsUndefinedUnion;
    }
    const declType: TypeNode = needsUndefinedUnion
      ? {
          ...at(s),
          kind: "union",
          members: [baseType, namedType("undefined", s)],
        }
      : baseType;
    hoistedDecls.push(varDecl("let", name, declType, init, s));
    return { name, needsNonNull: needsUndefinedUnion };
  }

  function readHoisted(v: HoistedVar, s: Span): Expression {
    const ref = idExpr(v.name, s);
    return v.needsNonNull ? nonNullExpr(ref, s) : ref;
  }

  const captureThis =
    isMethod &&
    (body.kind === "block"
      ? stmtUsesThis(body)
      : stmtUsesThis(exprStmt(body, body)));
  const thisAlias = "$tint_async_this";

  /** Rewrite identifiers in a synchronous expression/statement to reference hoisted variables & `$tint_async_this`. */
  function remapExpr(e: Expression): Expression {
    switch (e.kind) {
      case "this":
        return captureThis ? idExpr(thisAlias, e) : e;
      case "identifier": {
        const hoisted = lookupHoisted(e.name);
        return hoisted === undefined ? e : readHoisted(hoisted, e);
      }
      case "function-expression":
      case "class-expression":
        return e;
      case "arrow": {
        const arrowBody = e.body;
        return {
          ...e,
          body:
            arrowBody.kind === "block"
              ? remapBlock(arrowBody)
              : remapExpr(arrowBody),
        };
      }
      case "group":
      case "satisfies":
        return { ...e, expression: remapExpr(e.expression) };
      case "unary":
        return { ...e, operand: remapExpr(e.operand) };
      case "spread":
        return { ...e, value: remapExpr(e.value) };
      case "update": {
        const updTarget = e.target;
        if (updTarget.kind === "identifier") {
          const hoisted = lookupHoisted(updTarget.name);
          if (hoisted !== undefined)
            return { ...e, target: idExpr(hoisted.name, updTarget) };
        }
        return { ...e, target: remapExpr(updTarget) };
      }
      case "binary":
        return { ...e, left: remapExpr(e.left), right: remapExpr(e.right) };
      case "assignment":
      case "compound": {
        const assignTarget = e.target;
        const target =
          assignTarget.kind === "identifier"
            ? (() => {
                const h = lookupHoisted(assignTarget.name);
                return h === undefined
                  ? assignTarget
                  : idExpr(h.name, assignTarget);
              })()
            : remapExpr(assignTarget);
        return { ...e, target, value: remapExpr(e.value) };
      }
      case "conditional":
        return {
          ...e,
          test: remapExpr(e.test),
          consequent: remapExpr(e.consequent),
          alternate: remapExpr(e.alternate),
        };
      case "call":
      case "new":
        return {
          ...e,
          callee: remapExpr(e.callee),
          arguments: e.arguments.map((a) => remapExpr(a)),
        };
      case "member":
        return { ...e, object: remapExpr(e.object) };
      case "index":
        return {
          ...e,
          object: remapExpr(e.object),
          index: remapExpr(e.index),
        };
      case "array":
        return { ...e, elements: e.elements.map((el) => remapExpr(el)) };
      case "object":
        return {
          ...e,
          properties: e.properties.map((p): ObjectProperty => {
            if (p.kind === "spread") return { ...p, value: remapExpr(p.value) };
            return {
              ...p,
              ...(p.keyExpression !== undefined
                ? { keyExpression: remapExpr(p.keyExpression) }
                : {}),
              value: remapExpr(p.value),
            };
          }),
        };
      case "template-expression":
        return {
          ...e,
          substitutions: e.substitutions.map((ex) => remapExpr(ex)),
        };
      case "tagged-template":
        return {
          ...e,
          tag: remapExpr(e.tag),
          template: {
            ...e.template,
            substitutions: e.template.substitutions.map((ex) => remapExpr(ex)),
          },
        };
      case "private-in":
        return { ...e, object: remapExpr(e.object) };
      default:
        return e;
    }
  }

  function remapBlock(b: BlockStatement): BlockStatement {
    return { ...b, statements: b.statements.map((s) => remapStmt(s)) };
  }

  function remapStmt(s: Statement): Statement {
    switch (s.kind) {
      case "function":
      case "class":
      case "interface":
      case "type-alias":
      case "empty":
      case "debugger":
      case "break":
      case "continue":
        return s;
      case "block":
        return remapBlock(s);
      case "expression":
      case "throw":
        return { ...s, expression: remapExpr(s.expression) };
      case "return":
        return {
          ...s,
          expression:
            s.expression === undefined ? undefined : remapExpr(s.expression),
        };
      case "variable":
        return {
          ...s,
          declarations: s.declarations.map((d) => ({
            ...d,
            initializer:
              d.initializer === undefined
                ? undefined
                : remapExpr(d.initializer),
          })),
        };
      case "if":
        return {
          ...s,
          test: remapExpr(s.test),
          consequent: remapStmt(s.consequent),
          alternate:
            s.alternate === undefined ? undefined : remapStmt(s.alternate),
        };
      case "while":
      case "do-while":
        return { ...s, test: remapExpr(s.test), body: remapStmt(s.body) };
      case "for":
        return {
          ...s,
          initializer:
            s.initializer === undefined ? undefined : remapStmt(s.initializer),
          test: s.test === undefined ? undefined : remapExpr(s.test),
          update: s.update === undefined ? undefined : remapExpr(s.update),
          body: remapStmt(s.body),
        };
      case "for-of":
      case "for-in":
        return {
          ...s,
          iterable: remapExpr(s.iterable),
          body: remapStmt(s.body),
        };
      case "switch":
        return {
          ...s,
          expression: remapExpr(s.expression),
          clauses: s.clauses.map((c) => ({
            ...c,
            test: c.test === undefined ? undefined : remapExpr(c.test),
            statements: c.statements.map((st) => remapStmt(st)),
          })),
        };
      case "try": {
        const tryHandler = s.handler;
        const tryFinalizer = s.finalizer;
        return {
          ...s,
          body: remapBlock(s.body),
          handler:
            tryHandler === undefined
              ? undefined
              : { ...tryHandler, body: remapBlock(tryHandler.body) },
          finalizer:
            tryFinalizer === undefined ? undefined : remapBlock(tryFinalizer),
        };
      }
      case "label":
        return { ...s, body: remapStmt(s.body) };
      default:
        return s;
    }
  }

  /** Lower an expression that may contain `await`, returning an Expression valid in the resulting `currentState`. */
  function lowerExpr(e: Expression): Expression {
    if (!exprHasAwait(e)) return remapExpr(e);
    switch (e.kind) {
      case "await": {
        const awaited = lowerExpr(e.expression);
        const resumeState = allocState();
        emit(
          exprStmt(
            assignExpr(
              indexExpr(idExpr("$tint_box", e), numExpr(0, e), e),
              awaited,
              e,
            ),
            e,
          ),
        );
        emit(
          exprStmt(
            assignExpr(idExpr("$tint_state", e), numExpr(resumeState, e), e),
            e,
          ),
        );
        emit({ ...at(e), kind: "return", expression: numExpr(1, e) });
        currentState = resumeState;
        emit({
          ...at(e),
          kind: "if",
          test: binaryExpr("===", idExpr("$tint_kind", e), numExpr(1, e), e),
          consequent: {
            ...at(e),
            kind: "throw",
            expression: idExpr("$tint_val", e),
          },
          alternate: undefined,
        });
        const resultTypeId = lookupExprType(e);
        const resultType =
          resultTypeId === undefined ? undefined : checked.types[resultTypeId];
        if (resultType?.kind === "void" || resultType?.kind === "undefined") {
          return undefExpr(e);
        }
        if (
          resultTypeId !== undefined &&
          resultType?.kind !== "unknown" &&
          resultType?.kind !== "dynamic-result" &&
          isDowncastableType(resultTypeId, checked)
        ) {
          const castType = synthesizeTypeNode(
            resultTypeId,
            checked,
            e,
            reverseNames,
            new Set(),
          );
          return asCast(idExpr("$tint_val", e), castType, e);
        }
        return idExpr("$tint_val", e);
      }
      case "group":
        return lowerExpr(e.expression);
      case "satisfies":
        return { ...e, expression: lowerExpr(e.expression) };
      case "unary":
        return { ...e, operand: lowerExpr(e.operand) };
      case "binary": {
        if (e.operator === ",") {
          emit(exprStmt(lowerExpr(e.left), e.left));
          return lowerExpr(e.right);
        }
        if (e.operator === "&&" || e.operator === "||" || e.operator === "??") {
          const leftVal = lowerExpr(e.left);
          if (!exprHasAwait(e.right)) {
            return { ...e, left: leftVal, right: remapExpr(e.right) };
          }
          const resultTemp = allocTemp("sc", lookupExprType(e), e);
          emit(exprStmt(assignExpr(idExpr(resultTemp.name, e), leftVal, e), e));
          const rhsState = allocState();
          const joinState = allocState();
          const testExpr: Expression =
            e.operator === "&&"
              ? readHoisted(resultTemp, e)
              : e.operator === "||"
                ? {
                    ...at(e),
                    kind: "unary",
                    operator: "!",
                    operand: readHoisted(resultTemp, e),
                  }
                : binaryExpr(
                    "||",
                    binaryExpr(
                      "===",
                      readHoisted(resultTemp, e),
                      { ...at(e), kind: "null" },
                      e,
                    ),
                    binaryExpr(
                      "===",
                      readHoisted(resultTemp, e),
                      undefExpr(e),
                      e,
                    ),
                    e,
                  );
          emit({
            ...at(e),
            kind: "if",
            test: testExpr,
            consequent: blockStmt(
              [
                exprStmt(
                  assignExpr(idExpr("$tint_state", e), numExpr(rhsState, e), e),
                  e,
                ),
                { ...at(e), kind: "continue", label: undefined },
              ],
              e,
            ),
            alternate: blockStmt(
              [
                exprStmt(
                  assignExpr(
                    idExpr("$tint_state", e),
                    numExpr(joinState, e),
                    e,
                  ),
                  e,
                ),
                { ...at(e), kind: "continue", label: undefined },
              ],
              e,
            ),
          });
          currentState = rhsState;
          const rightVal = lowerExpr(e.right);
          emit(
            exprStmt(assignExpr(idExpr(resultTemp.name, e), rightVal, e), e),
          );
          jumpTo(joinState, e);
          currentState = joinState;
          return readHoisted(resultTemp, e);
        }
        const leftVal = lowerExpr(e.left);
        if (!exprHasAwait(e.right))
          return { ...e, left: leftVal, right: remapExpr(e.right) };
        const leftTemp = allocTemp("lhs", lookupExprType(e.left), e.left);
        emit(
          exprStmt(
            assignExpr(idExpr(leftTemp.name, e.left), leftVal, e.left),
            e.left,
          ),
        );
        const rightVal = lowerExpr(e.right);
        return { ...e, left: readHoisted(leftTemp, e.left), right: rightVal };
      }
      case "conditional": {
        const testVal = lowerExpr(e.test);
        if (!exprHasAwait(e.consequent) && !exprHasAwait(e.alternate)) {
          return {
            ...e,
            test: testVal,
            consequent: remapExpr(e.consequent),
            alternate: remapExpr(e.alternate),
          };
        }
        const resTemp = allocTemp("cond", lookupExprType(e), e);
        const thenState = allocState();
        const elseState = allocState();
        const joinState = allocState();
        emit({
          ...at(e),
          kind: "if",
          test: testVal,
          consequent: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", e), numExpr(thenState, e), e),
                e,
              ),
              { ...at(e), kind: "continue", label: undefined },
            ],
            e,
          ),
          alternate: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", e), numExpr(elseState, e), e),
                e,
              ),
              { ...at(e), kind: "continue", label: undefined },
            ],
            e,
          ),
        });
        currentState = thenState;
        const consVal = lowerExpr(e.consequent);
        emit(exprStmt(assignExpr(idExpr(resTemp.name, e), consVal, e), e));
        jumpTo(joinState, e);
        currentState = elseState;
        const altVal = lowerExpr(e.alternate);
        emit(exprStmt(assignExpr(idExpr(resTemp.name, e), altVal, e), e));
        jumpTo(joinState, e);
        currentState = joinState;
        return readHoisted(resTemp, e);
      }
      case "assignment":
      case "compound": {
        const value = lowerExpr(e.value);
        const assignTarget = e.target;
        const target =
          assignTarget.kind === "identifier"
            ? (() => {
                const h = lookupHoisted(assignTarget.name);
                return h === undefined
                  ? assignTarget
                  : idExpr(h.name, assignTarget);
              })()
            : lowerExpr(assignTarget);
        return { ...e, target, value };
      }
      case "call":
      case "new": {
        let callee: Expression;
        const anyArgAwait = e.arguments.some((a) => exprHasAwait(a));
        const origCallee = e.callee;
        if (e.kind === "call" && origCallee.kind === "member" && anyArgAwait) {
          const objVal = lowerExpr(origCallee.object);
          const objTemp = allocTemp(
            "recv",
            lookupExprType(origCallee.object),
            origCallee.object,
          );
          emit(
            exprStmt(
              assignExpr(
                idExpr(objTemp.name, origCallee.object),
                objVal,
                origCallee.object,
              ),
              origCallee.object,
            ),
          );
          callee = {
            ...origCallee,
            object: readHoisted(objTemp, origCallee.object),
          };
        } else {
          callee = lowerExpr(origCallee);
          if (anyArgAwait && origCallee.kind !== "identifier") {
            const calleeTemp = allocTemp(
              "fn",
              lookupExprType(origCallee),
              origCallee,
            );
            emit(
              exprStmt(
                assignExpr(
                  idExpr(calleeTemp.name, origCallee),
                  callee,
                  origCallee,
                ),
                origCallee,
              ),
            );
            callee = readHoisted(calleeTemp, origCallee);
          }
        }
        const loweredArgs = lowerExprList(e.arguments);
        return { ...e, callee, arguments: loweredArgs };
      }
      case "member":
        return { ...e, object: lowerExpr(e.object) };
      case "index": {
        const obj = lowerExpr(e.object);
        if (!exprHasAwait(e.index))
          return { ...e, object: obj, index: remapExpr(e.index) };
        const objTemp = allocTemp("obj", lookupExprType(e.object), e.object);
        emit(
          exprStmt(
            assignExpr(idExpr(objTemp.name, e.object), obj, e.object),
            e.object,
          ),
        );
        const idx = lowerExpr(e.index);
        return { ...e, object: readHoisted(objTemp, e.object), index: idx };
      }
      case "array":
        return { ...e, elements: lowerExprList(e.elements) };
      case "object": {
        const props: ObjectProperty[] = [];
        for (let i = 0; i < e.properties.length; i++) {
          const p = e.properties[i];
          if (p === undefined) continue;
          const restHasAwait = e.properties.slice(i + 1).some((later) => {
            if (later === undefined) return false;
            if (later.kind === "spread") return exprHasAwait(later.value);
            return (
              (later.keyExpression !== undefined &&
                exprHasAwait(later.keyExpression)) ||
              exprHasAwait(later.value)
            );
          });
          if (p.kind === "spread") {
            const val = lowerExpr(p.value);
            if (restHasAwait) {
              const t = allocTemp("sp", lookupExprType(p.value), p.value);
              emit(exprStmt(assignExpr(idExpr(t.name, p), val, p), p));
              props.push({ ...p, value: readHoisted(t, p) });
            } else {
              props.push({ ...p, value: val });
            }
          } else {
            const keyExpr =
              p.keyExpression !== undefined
                ? lowerExpr(p.keyExpression)
                : undefined;
            const val = lowerExpr(p.value);
            if (restHasAwait) {
              const t = allocTemp("prop", lookupExprType(p.value), p.value);
              emit(exprStmt(assignExpr(idExpr(t.name, p), val, p), p));
              props.push({
                ...p,
                ...(keyExpr !== undefined ? { keyExpression: keyExpr } : {}),
                value: readHoisted(t, p),
              });
            } else {
              props.push({
                ...p,
                ...(keyExpr !== undefined ? { keyExpression: keyExpr } : {}),
                value: val,
              });
            }
          }
        }
        return { ...e, properties: props };
      }
      case "template-expression":
        return { ...e, substitutions: lowerExprList(e.substitutions) };
      default:
        return remapExpr(e);
    }
  }

  function lowerExprList(items: readonly Expression[]): Expression[] {
    const out: Expression[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item === undefined) continue;
      const restHasAwait = items
        .slice(i + 1)
        .some((later) => exprHasAwait(later));
      const lowered = lowerExpr(item);
      if (restHasAwait) {
        const t = allocTemp("arg", lookupExprType(item), item);
        emit(exprStmt(assignExpr(idExpr(t.name, item), lowered, item), item));
        out.push(readHoisted(t, item));
      } else {
        out.push(lowered);
      }
    }
    return out;
  }

  function emitReturn(value: Expression, s: Span): void {
    for (let i = tryStack.length - 1; i >= 0; i--) {
      const frame = tryStack[i];
      if (frame !== undefined && frame.isFinally) {
        emit(
          exprStmt(assignExpr(idExpr("$tint_pkind", s), numExpr(2, s), s), s),
        );
        emit(exprStmt(assignExpr(idExpr("$tint_pval", s), value, s), s));
        emit(
          exprStmt(
            callExpr(memberExpr(idExpr("$tint_catch", s), "pop", s), [], s),
            s,
          ),
        );
        jumpTo(frame.handlerState, s);
        return;
      }
    }
    emit(
      exprStmt(
        assignExpr(
          indexExpr(idExpr("$tint_box", s), numExpr(0, s), s),
          value,
          s,
        ),
        s,
      ),
    );
    emit(exprStmt(assignExpr(idExpr("$tint_state", s), numExpr(-1, s), s), s));
    emit({ ...at(s), kind: "return", expression: numExpr(0, s) });
  }

  function emitJumpWithFinally(
    targetState: number,
    targetTryDepth: number,
    s: Span,
  ): void {
    for (let i = tryStack.length - 1; i >= targetTryDepth; i--) {
      const frame = tryStack[i];
      if (frame === undefined) continue;
      if (frame.isFinally) {
        emit(
          exprStmt(assignExpr(idExpr("$tint_pkind", s), numExpr(3, s), s), s),
        );
        emit(
          exprStmt(
            assignExpr(idExpr("$tint_ptarget", s), numExpr(targetState, s), s),
            s,
          ),
        );
        emit(
          exprStmt(
            callExpr(memberExpr(idExpr("$tint_catch", s), "pop", s), [], s),
            s,
          ),
        );
        jumpTo(frame.handlerState, s);
        return;
      }
      emit(
        exprStmt(
          callExpr(memberExpr(idExpr("$tint_catch", s), "pop", s), [], s),
          s,
        ),
      );
    }
    jumpTo(targetState, s);
  }

  function hoistVariableDeclaration(
    decl: VariableBinding,
    scope: Map<string, HoistedVar>,
  ): void {
    if (decl.kind !== "object-binding" && decl.kind !== "array-binding") {
      const typeId =
        lookupBindingType(decl) ?? lookupExprType(decl.initializer);
      const hoisted = allocTemp("v_" + decl.name, typeId, decl, decl.type);
      scope.set(decl.name, hoisted);
      if (decl.initializer !== undefined) {
        const initVal = lowerExpr(decl.initializer);
        emit(
          exprStmt(assignExpr(idExpr(hoisted.name, decl), initVal, decl), decl),
        );
      }
      return;
    }
    const initVal =
      decl.initializer === undefined
        ? undefExpr(decl)
        : lowerExpr(decl.initializer);
    const initTypeId = lookupExprType(decl.initializer);
    const tmp = allocTemp("destr", initTypeId, decl);
    emit(exprStmt(assignExpr(idExpr(tmp.name, decl), initVal, decl), decl));
    bindPattern(decl, readHoisted(tmp, decl), scope);
  }

  function bindPattern(
    pattern: VariableBinding,
    valueExpr: Expression,
    scope: Map<string, HoistedVar>,
  ): void {
    if (pattern.kind !== "object-binding" && pattern.kind !== "array-binding") {
      const typeId = lookupBindingType(pattern);
      const hoisted = allocTemp(
        "v_" + pattern.name,
        typeId,
        pattern,
        pattern.type,
      );
      scope.set(pattern.name, hoisted);
      emit(
        exprStmt(
          assignExpr(idExpr(hoisted.name, pattern), valueExpr, pattern),
          pattern,
        ),
      );
      return;
    }
    if (pattern.kind === "object-binding") {
      for (const prop of pattern.properties) {
        if (prop === undefined) continue;
        const propVal =
          prop.keyExpression !== undefined
            ? indexExpr(valueExpr, lowerExpr(prop.keyExpression), prop)
            : memberExpr(valueExpr, prop.name, prop);
        bindPattern(prop.binding, propVal, scope);
      }
      return;
    }
    for (let i = 0; i < pattern.elements.length; i++) {
      const el = pattern.elements[i];
      if (el === undefined) continue;
      bindPattern(el, indexExpr(valueExpr, numExpr(i, el), el), scope);
    }
  }

  function lowerBlock(b: BlockStatement): void {
    const scope = new Map<string, HoistedVar>();
    varScopes.push(scope);
    try {
      const stmts = b.statements;
      for (let i = 0; i < stmts.length; i++) {
        const s = stmts[i];
        if (s === undefined) continue;
        const laterSuspends = stmts
          .slice(i + 1)
          .some((st) => stmtHasSuspension(st));
        if (s.kind === "variable" && (stmtHasSuspension(s) || laterSuspends)) {
          for (const d of s.declarations) {
            if (d !== undefined) hoistVariableDeclaration(d, scope);
          }
          continue;
        }
        lowerStmt(s, undefined);
      }
    } finally {
      varScopes.pop();
    }
  }

  function lowerStmt(s: Statement, label: string | undefined): void {
    switch (s.kind) {
      case "empty":
      case "debugger":
      case "interface":
      case "type-alias":
        return;
      case "block":
        lowerBlock(s);
        return;
      case "expression": {
        const lowered = lowerExpr(s.expression);
        emit(exprStmt(lowered, s));
        return;
      }
      case "variable": {
        if (!stmtHasSuspension(s)) {
          emit(remapStmt(s));
          return;
        }
        const scope =
          varScopes[varScopes.length - 1] ?? new Map<string, HoistedVar>();
        for (const d of s.declarations) {
          if (d !== undefined) hoistVariableDeclaration(d, scope);
        }
        return;
      }
      case "return": {
        const val =
          s.expression === undefined ? undefExpr(s) : lowerExpr(s.expression);
        emitReturn(val, s);
        return;
      }
      case "throw": {
        const val = lowerExpr(s.expression);
        emit({ ...at(s), kind: "throw", expression: val });
        return;
      }
      case "break": {
        for (let i = loopStack.length - 1; i >= 0; i--) {
          const t = loopStack[i];
          if (
            t !== undefined &&
            (s.label === undefined || t.label === s.label)
          ) {
            emitJumpWithFinally(t.breakState, t.tryDepth, s);
            return;
          }
        }
        emit(s);
        return;
      }
      case "continue": {
        for (let i = loopStack.length - 1; i >= 0; i--) {
          const t = loopStack[i];
          if (
            t !== undefined &&
            t.continueState >= 0 &&
            (s.label === undefined || t.label === s.label)
          ) {
            emitJumpWithFinally(t.continueState, t.tryDepth, s);
            return;
          }
        }
        emit(s);
        return;
      }
      case "label":
        lowerStmt(s.body, s.name);
        return;
      case "if": {
        const testVal = lowerExpr(s.test);
        if (
          !stmtHasSuspension(s.consequent) &&
          !stmtHasSuspension(s.alternate) &&
          !stmtHasReturnOrControl(s.consequent) &&
          !stmtHasReturnOrControl(s.alternate)
        ) {
          emit({
            ...s,
            test: testVal,
            consequent: remapStmt(s.consequent),
            alternate:
              s.alternate === undefined ? undefined : remapStmt(s.alternate),
          });
          return;
        }
        const thenState = allocState();
        const afterState = allocState();
        const elseState = s.alternate === undefined ? afterState : allocState();
        emit({
          ...at(s),
          kind: "if",
          test: testVal,
          consequent: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", s), numExpr(thenState, s), s),
                s,
              ),
              { ...at(s), kind: "continue", label: undefined },
            ],
            s,
          ),
          alternate: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", s), numExpr(elseState, s), s),
                s,
              ),
              { ...at(s), kind: "continue", label: undefined },
            ],
            s,
          ),
        });
        currentState = thenState;
        lowerStmt(s.consequent, undefined);
        jumpTo(afterState, s);
        const ifAlt = s.alternate;
        if (ifAlt !== undefined) {
          currentState = elseState;
          lowerStmt(ifAlt, undefined);
          jumpTo(afterState, s);
        }
        currentState = afterState;
        return;
      }
      case "while": {
        if (!stmtHasSuspension(s) && !stmtHasReturnOrControl(s)) {
          emit(remapStmt(s));
          return;
        }
        const condState = allocState();
        const bodyState = allocState();
        const afterState = allocState();
        jumpTo(condState, s);
        currentState = condState;
        const testVal = lowerExpr(s.test);
        emit({
          ...at(s),
          kind: "if",
          test: testVal,
          consequent: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", s), numExpr(bodyState, s), s),
                s,
              ),
              { ...at(s), kind: "continue", label: undefined },
            ],
            s,
          ),
          alternate: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", s), numExpr(afterState, s), s),
                s,
              ),
              { ...at(s), kind: "continue", label: undefined },
            ],
            s,
          ),
        });
        currentState = bodyState;
        loopStack.push({
          label,
          breakState: afterState,
          continueState: condState,
          tryDepth: tryStack.length,
        });
        lowerStmt(s.body, undefined);
        loopStack.pop();
        jumpTo(condState, s);
        currentState = afterState;
        return;
      }
      case "do-while": {
        if (!stmtHasSuspension(s) && !stmtHasReturnOrControl(s)) {
          emit(remapStmt(s));
          return;
        }
        const bodyState = allocState();
        const condState = allocState();
        const afterState = allocState();
        jumpTo(bodyState, s);
        currentState = bodyState;
        loopStack.push({
          label,
          breakState: afterState,
          continueState: condState,
          tryDepth: tryStack.length,
        });
        lowerStmt(s.body, undefined);
        loopStack.pop();
        jumpTo(condState, s);
        currentState = condState;
        const testVal = lowerExpr(s.test);
        emit({
          ...at(s),
          kind: "if",
          test: testVal,
          consequent: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", s), numExpr(bodyState, s), s),
                s,
              ),
              { ...at(s), kind: "continue", label: undefined },
            ],
            s,
          ),
          alternate: blockStmt(
            [
              exprStmt(
                assignExpr(idExpr("$tint_state", s), numExpr(afterState, s), s),
                s,
              ),
              { ...at(s), kind: "continue", label: undefined },
            ],
            s,
          ),
        });
        currentState = afterState;
        return;
      }
      case "for": {
        if (!stmtHasSuspension(s) && !stmtHasReturnOrControl(s)) {
          emit(remapStmt(s));
          return;
        }
        const scope = new Map<string, HoistedVar>();
        varScopes.push(scope);
        try {
          const forInit = s.initializer;
          if (forInit !== undefined) {
            if (forInit.kind === "variable") {
              for (const d of forInit.declarations) {
                if (d !== undefined) hoistVariableDeclaration(d, scope);
              }
            } else {
              lowerStmt(forInit, undefined);
            }
          }
          const condState = allocState();
          const bodyState = allocState();
          const updateState = allocState();
          const afterState = allocState();
          jumpTo(condState, s);
          currentState = condState;
          const forTest = s.test;
          if (forTest !== undefined) {
            const testVal = lowerExpr(forTest);
            emit({
              ...at(s),
              kind: "if",
              test: testVal,
              consequent: blockStmt(
                [
                  exprStmt(
                    assignExpr(
                      idExpr("$tint_state", s),
                      numExpr(bodyState, s),
                      s,
                    ),
                    s,
                  ),
                  { ...at(s), kind: "continue", label: undefined },
                ],
                s,
              ),
              alternate: blockStmt(
                [
                  exprStmt(
                    assignExpr(
                      idExpr("$tint_state", s),
                      numExpr(afterState, s),
                      s,
                    ),
                    s,
                  ),
                  { ...at(s), kind: "continue", label: undefined },
                ],
                s,
              ),
            });
          } else {
            jumpTo(bodyState, s);
          }
          currentState = bodyState;
          loopStack.push({
            label,
            breakState: afterState,
            continueState: updateState,
            tryDepth: tryStack.length,
          });
          lowerStmt(s.body, undefined);
          loopStack.pop();
          jumpTo(updateState, s);
          currentState = updateState;
          const forUpdate = s.update;
          if (forUpdate !== undefined) {
            emit(exprStmt(lowerExpr(forUpdate), forUpdate));
          }
          jumpTo(condState, s);
          currentState = afterState;
        } finally {
          varScopes.pop();
        }
        return;
      }
      case "for-of": {
        if (s.await === true) {
          lowerForAwait(s, label);
          return;
        }
        if (!stmtHasSuspension(s) && !stmtHasReturnOrControl(s)) {
          emit(remapStmt(s));
          return;
        }
        lowerSyncForOfWithAwait(s, label);
        return;
      }
      case "switch": {
        if (!stmtHasSuspension(s) && !stmtHasReturnOrControl(s)) {
          emit(remapStmt(s));
          return;
        }
        const disc = lowerExpr(s.expression);
        const discTemp = allocTemp(
          "sw",
          lookupExprType(s.expression),
          s.expression,
        );
        emit(
          exprStmt(
            assignExpr(idExpr(discTemp.name, s.expression), disc, s.expression),
            s.expression,
          ),
        );
        const clauseStates: number[] = [];
        let defaultState = -1;
        for (let i = 0; i < s.clauses.length; i++) {
          const c = s.clauses[i];
          const st = allocState();
          clauseStates.push(st);
          if (c !== undefined && c.test === undefined) defaultState = st;
        }
        const afterState = allocState();
        for (let i = 0; i < s.clauses.length; i++) {
          const c = s.clauses[i];
          const target = clauseStates[i];
          const clauseTest = c === undefined ? undefined : c.test;
          if (
            c === undefined ||
            clauseTest === undefined ||
            target === undefined
          )
            continue;
          const testVal = lowerExpr(clauseTest);
          emit({
            ...at(c),
            kind: "if",
            test: binaryExpr("===", readHoisted(discTemp, c), testVal, c),
            consequent: blockStmt(
              [
                exprStmt(
                  assignExpr(idExpr("$tint_state", c), numExpr(target, c), c),
                  c,
                ),
                { ...at(c), kind: "continue", label: undefined },
              ],
              c,
            ),
            alternate: undefined,
          });
        }
        jumpTo(defaultState >= 0 ? defaultState : afterState, s);
        loopStack.push({
          label,
          breakState: afterState,
          continueState: -1,
          tryDepth: tryStack.length,
        });
        for (let i = 0; i < s.clauses.length; i++) {
          const c = s.clauses[i];
          const st = clauseStates[i];
          if (c === undefined || st === undefined) continue;
          currentState = st;
          for (const stmt of c.statements) {
            if (stmt !== undefined) lowerStmt(stmt, undefined);
          }
          const nextState = clauseStates[i + 1] ?? afterState;
          jumpTo(nextState, c);
        }
        loopStack.pop();
        currentState = afterState;
        return;
      }
      case "try": {
        if (!stmtHasSuspension(s) && !stmtHasReturnOrControl(s)) {
          emit(remapStmt(s));
          return;
        }
        usesTryStack = true;
        const tryHandler = s.handler;
        const tryFinalizer = s.finalizer;
        const hasCatch = tryHandler !== undefined;
        const hasFinally = tryFinalizer !== undefined;
        const catchState = hasCatch ? allocState() : -1;
        const finallyState = hasFinally ? allocState() : -1;
        const afterState = allocState();
        const tryHandlerState = hasCatch ? catchState : finallyState;
        emit(
          exprStmt(
            callExpr(
              memberExpr(idExpr("$tint_catch", s), "push", s),
              [numExpr(tryHandlerState, s)],
              s,
            ),
            s,
          ),
        );
        tryStack.push({
          handlerState: tryHandlerState,
          isFinally: !hasCatch && hasFinally,
          finallyExitState: afterState,
        });
        lowerBlock(s.body);
        tryStack.pop();
        emit(
          exprStmt(
            callExpr(memberExpr(idExpr("$tint_catch", s), "pop", s), [], s),
            s,
          ),
        );
        if (hasFinally) {
          emit(
            exprStmt(assignExpr(idExpr("$tint_pkind", s), numExpr(0, s), s), s),
          );
          jumpTo(finallyState, s);
        } else {
          jumpTo(afterState, s);
        }
        if (hasCatch && tryHandler !== undefined) {
          currentState = catchState;
          const catchScope = new Map<string, HoistedVar>();
          varScopes.push(catchScope);
          if (hasFinally) {
            emit(
              exprStmt(
                callExpr(
                  memberExpr(idExpr("$tint_catch", s), "push", s),
                  [numExpr(finallyState, s)],
                  s,
                ),
                s,
              ),
            );
            tryStack.push({
              handlerState: finallyState,
              isFinally: true,
              finallyExitState: afterState,
            });
          }
          const catchBinding = tryHandler.binding;
          if (catchBinding !== undefined) {
            bindPattern(catchBinding, idExpr("$tint_pval", s), catchScope);
          }
          emit(
            exprStmt(assignExpr(idExpr("$tint_pkind", s), numExpr(0, s), s), s),
          );
          lowerBlock(tryHandler.body);
          if (hasFinally) {
            tryStack.pop();
            emit(
              exprStmt(
                callExpr(memberExpr(idExpr("$tint_catch", s), "pop", s), [], s),
                s,
              ),
            );
            emit(
              exprStmt(
                assignExpr(idExpr("$tint_pkind", s), numExpr(0, s), s),
                s,
              ),
            );
            jumpTo(finallyState, s);
          } else {
            jumpTo(afterState, s);
          }
          varScopes.pop();
        }
        if (hasFinally && tryFinalizer !== undefined) {
          currentState = finallyState;
          const savedKind = allocTemp(
            "fkind",
            undefined,
            s,
            namedType("number", s),
          );
          const savedVal = allocTemp(
            "fval",
            undefined,
            s,
            namedType("unknown", s),
          );
          const savedTarget = allocTemp(
            "ftgt",
            undefined,
            s,
            namedType("number", s),
          );
          emit(
            exprStmt(
              assignExpr(
                idExpr(savedKind.name, s),
                idExpr("$tint_pkind", s),
                s,
              ),
              s,
            ),
          );
          emit(
            exprStmt(
              assignExpr(idExpr(savedVal.name, s), idExpr("$tint_pval", s), s),
              s,
            ),
          );
          emit(
            exprStmt(
              assignExpr(
                idExpr(savedTarget.name, s),
                idExpr("$tint_ptarget", s),
                s,
              ),
              s,
            ),
          );
          emit(
            exprStmt(assignExpr(idExpr("$tint_pkind", s), numExpr(0, s), s), s),
          );
          lowerBlock(tryFinalizer);
          emit({
            ...at(s),
            kind: "if",
            test: binaryExpr(
              "===",
              readHoisted(savedKind, s),
              numExpr(1, s),
              s,
            ),
            consequent: {
              ...at(s),
              kind: "throw",
              expression: readHoisted(savedVal, s),
            },
            alternate: {
              ...at(s),
              kind: "if",
              test: binaryExpr(
                "===",
                readHoisted(savedKind, s),
                numExpr(2, s),
                s,
              ),
              consequent: blockStmt(
                [
                  exprStmt(
                    assignExpr(
                      indexExpr(idExpr("$tint_box", s), numExpr(0, s), s),
                      readHoisted(savedVal, s),
                      s,
                    ),
                    s,
                  ),
                  exprStmt(
                    assignExpr(idExpr("$tint_state", s), numExpr(-1, s), s),
                    s,
                  ),
                  { ...at(s), kind: "return", expression: numExpr(0, s) },
                ],
                s,
              ),
              alternate: {
                ...at(s),
                kind: "if",
                test: binaryExpr(
                  "===",
                  readHoisted(savedKind, s),
                  numExpr(3, s),
                  s,
                ),
                consequent: blockStmt(
                  [
                    exprStmt(
                      assignExpr(
                        idExpr("$tint_state", s),
                        readHoisted(savedTarget, s),
                        s,
                      ),
                      s,
                    ),
                    { ...at(s), kind: "continue", label: undefined },
                  ],
                  s,
                ),
                alternate: undefined,
              },
            },
          });
          jumpTo(afterState, s);
        }
        currentState = afterState;
        return;
      }
      default:
        emit(remapStmt(s));
        return;
    }
  }

  function lowerSyncForOfWithAwait(
    s: ForOfStatement,
    label: string | undefined,
  ): void {
    const iterExpr = lowerExpr(s.iterable);
    const arrTemp = allocTemp("forof", lookupExprType(s.iterable), s.iterable);
    const idxTemp = allocTemp("idx", undefined, s, namedType("number", s));
    emit(exprStmt(assignExpr(idExpr(arrTemp.name, s), iterExpr, s), s));
    emit(exprStmt(assignExpr(idExpr(idxTemp.name, s), numExpr(0, s), s), s));
    const condState = allocState();
    const bodyState = allocState();
    const updateState = allocState();
    const afterState = allocState();
    jumpTo(condState, s);
    currentState = condState;
    emit({
      ...at(s),
      kind: "if",
      test: binaryExpr(
        "<",
        readHoisted(idxTemp, s),
        memberExpr(readHoisted(arrTemp, s), "length", s),
        s,
      ),
      consequent: blockStmt(
        [
          exprStmt(
            assignExpr(idExpr("$tint_state", s), numExpr(bodyState, s), s),
            s,
          ),
          { ...at(s), kind: "continue", label: undefined },
        ],
        s,
      ),
      alternate: blockStmt(
        [
          exprStmt(
            assignExpr(idExpr("$tint_state", s), numExpr(afterState, s), s),
            s,
          ),
          { ...at(s), kind: "continue", label: undefined },
        ],
        s,
      ),
    });
    currentState = bodyState;
    const scope = new Map<string, HoistedVar>();
    varScopes.push(scope);
    const elemVal = indexExpr(
      readHoisted(arrTemp, s),
      readHoisted(idxTemp, s),
      s,
    );
    bindPattern(s.binding, elemVal, scope);
    loopStack.push({
      label,
      breakState: afterState,
      continueState: updateState,
      tryDepth: tryStack.length,
    });
    lowerStmt(s.body, undefined);
    loopStack.pop();
    varScopes.pop();
    jumpTo(updateState, s);
    currentState = updateState;
    emit(
      exprStmt(
        assignExpr(
          idExpr(idxTemp.name, s),
          binaryExpr("+", readHoisted(idxTemp, s), numExpr(1, s), s),
          s,
        ),
        s,
      ),
    );
    jumpTo(condState, s);
    currentState = afterState;
  }

  function lowerForAwait(s: ForOfStatement, label: string | undefined): void {
    const iterableTypeId = lookupExprType(s.iterable);
    const iterableType =
      iterableTypeId === undefined ? undefined : checked.types[iterableTypeId];
    if (iterableType?.kind === "array" && iterableType.realmArray !== true) {
      // Fast native typed array `for await`: iterate by index and await each element directly.
      const iterExpr = lowerExpr(s.iterable);
      const arrTemp = allocTemp("foraw", iterableTypeId, s.iterable);
      const idxTemp = allocTemp("awidx", undefined, s, namedType("number", s));
      emit(exprStmt(assignExpr(idExpr(arrTemp.name, s), iterExpr, s), s));
      emit(exprStmt(assignExpr(idExpr(idxTemp.name, s), numExpr(0, s), s), s));
      const condState = allocState();
      const bodyState = allocState();
      const resumeState = allocState();
      const updateState = allocState();
      const afterState = allocState();
      jumpTo(condState, s);
      currentState = condState;
      emit({
        ...at(s),
        kind: "if",
        test: binaryExpr(
          "<",
          readHoisted(idxTemp, s),
          memberExpr(readHoisted(arrTemp, s), "length", s),
          s,
        ),
        consequent: blockStmt(
          [
            exprStmt(
              assignExpr(idExpr("$tint_state", s), numExpr(bodyState, s), s),
              s,
            ),
            { ...at(s), kind: "continue", label: undefined },
          ],
          s,
        ),
        alternate: blockStmt(
          [
            exprStmt(
              assignExpr(idExpr("$tint_state", s), numExpr(afterState, s), s),
              s,
            ),
            { ...at(s), kind: "continue", label: undefined },
          ],
          s,
        ),
      });
      currentState = bodyState;
      emit(
        exprStmt(
          assignExpr(
            indexExpr(idExpr("$tint_box", s), numExpr(0, s), s),
            indexExpr(readHoisted(arrTemp, s), readHoisted(idxTemp, s), s),
            s,
          ),
          s,
        ),
      );
      emit(
        exprStmt(
          assignExpr(idExpr("$tint_state", s), numExpr(resumeState, s), s),
          s,
        ),
      );
      emit({ ...at(s), kind: "return", expression: numExpr(1, s) });
      currentState = resumeState;
      emit({
        ...at(s),
        kind: "if",
        test: binaryExpr("===", idExpr("$tint_kind", s), numExpr(1, s), s),
        consequent: {
          ...at(s),
          kind: "throw",
          expression: idExpr("$tint_val", s),
        },
        alternate: undefined,
      });
      const scope = new Map<string, HoistedVar>();
      varScopes.push(scope);
      let awaitedVal: Expression = idExpr("$tint_val", s);
      if (
        s.binding.kind !== "object-binding" &&
        s.binding.kind !== "array-binding"
      ) {
        const elemTypeId = lookupBindingType(s.binding);
        if (
          elemTypeId !== undefined &&
          checked.types[elemTypeId]?.kind !== "unknown" &&
          checked.types[elemTypeId]?.kind !== "dynamic-result" &&
          isDowncastableType(elemTypeId, checked)
        ) {
          awaitedVal = asCast(
            awaitedVal,
            synthesizeTypeNode(elemTypeId, checked, s, reverseNames, new Set()),
            s,
          );
        }
      }
      bindPattern(s.binding, awaitedVal, scope);
      loopStack.push({
        label,
        breakState: afterState,
        continueState: updateState,
        tryDepth: tryStack.length,
      });
      lowerStmt(s.body, undefined);
      loopStack.pop();
      varScopes.pop();
      jumpTo(updateState, s);
      currentState = updateState;
      emit(
        exprStmt(
          assignExpr(
            idExpr(idxTemp.name, s),
            binaryExpr("+", readHoisted(idxTemp, s), numExpr(1, s), s),
            s,
          ),
          s,
        ),
      );
      jumpTo(condState, s);
      currentState = afterState;
      return;
    }
    const openHelper = helpers.iteratorOpen;
    if (openHelper === undefined) throw "FOR_AWAIT_HELPER_INVARIANT";
    usesStepBox = true;
    usesTryStack = true;
    const iterFnType: TypeNode = {
      ...at(s),
      kind: "function",
      parameters: [
        { ...at(s), kind: "binding", name: "a", type: namedType("number", s) },
        { ...at(s), kind: "binding", name: "v", type: namedType("unknown", s) },
        {
          ...at(s),
          kind: "binding",
          name: "o",
          type: { ...at(s), kind: "array", element: namedType("unknown", s) },
        },
      ],
      returnType: namedType("boolean", s),
    };
    const iterTemp = allocTemp("aiter", undefined, s, iterFnType);
    const iterableVal = lowerExpr(s.iterable);
    emit(
      exprStmt(
        assignExpr(
          idExpr(iterTemp.name, s),
          callExpr(idExpr(openHelper, s), [iterableVal], s),
          s,
        ),
        s,
      ),
    );
    const nextState = allocState();
    const stepResumeState = allocState();
    const closeState = allocState();
    const closeResumeState = allocState();
    const afterState = allocState();
    emit(
      exprStmt(
        callExpr(
          memberExpr(idExpr("$tint_catch", s), "push", s),
          [numExpr(closeState, s)],
          s,
        ),
        s,
      ),
    );
    tryStack.push({
      handlerState: closeState,
      isFinally: true,
      finallyExitState: afterState,
    });
    jumpTo(nextState, s);

    currentState = nextState;
    emit(
      exprStmt(
        callExpr(
          readHoisted(iterTemp, s),
          [numExpr(0, s), undefExpr(s), idExpr("$tint_step", s)],
          s,
        ),
        s,
      ),
    );
    emit(
      exprStmt(
        assignExpr(
          indexExpr(idExpr("$tint_box", s), numExpr(0, s), s),
          indexExpr(idExpr("$tint_step", s), numExpr(0, s), s),
          s,
        ),
        s,
      ),
    );
    emit(
      exprStmt(
        assignExpr(idExpr("$tint_state", s), numExpr(stepResumeState, s), s),
        s,
      ),
    );
    emit({ ...at(s), kind: "return", expression: numExpr(1, s) });

    currentState = stepResumeState;
    emit({
      ...at(s),
      kind: "if",
      test: binaryExpr("===", idExpr("$tint_kind", s), numExpr(1, s), s),
      consequent: {
        ...at(s),
        kind: "throw",
        expression: idExpr("$tint_val", s),
      },
      alternate: undefined,
    });
    emit({
      ...at(s),
      kind: "if",
      test: callExpr(
        readHoisted(iterTemp, s),
        [numExpr(1, s), idExpr("$tint_val", s), idExpr("$tint_step", s)],
        s,
      ),
      consequent: blockStmt(
        [
          exprStmt(
            callExpr(memberExpr(idExpr("$tint_catch", s), "pop", s), [], s),
            s,
          ),
          exprStmt(
            assignExpr(idExpr("$tint_state", s), numExpr(afterState, s), s),
            s,
          ),
          { ...at(s), kind: "continue", label: undefined },
        ],
        s,
      ),
      alternate: undefined,
    });
    const scope = new Map<string, HoistedVar>();
    varScopes.push(scope);
    let stepValExpr: Expression = indexExpr(
      idExpr("$tint_step", s),
      numExpr(0, s),
      s,
    );
    if (
      s.binding.kind !== "object-binding" &&
      s.binding.kind !== "array-binding"
    ) {
      const elemTypeId = lookupBindingType(s.binding);
      if (
        elemTypeId !== undefined &&
        checked.types[elemTypeId]?.kind !== "unknown" &&
        checked.types[elemTypeId]?.kind !== "dynamic-result" &&
        isDowncastableType(elemTypeId, checked)
      ) {
        stepValExpr = asCast(
          stepValExpr,
          synthesizeTypeNode(elemTypeId, checked, s, reverseNames, new Set()),
          s,
        );
      }
    }
    bindPattern(s.binding, stepValExpr, scope);
    loopStack.push({
      label,
      breakState: afterState,
      continueState: nextState,
      tryDepth: tryStack.length - 1,
    });
    lowerStmt(s.body, undefined);
    loopStack.pop();
    varScopes.pop();
    tryStack.pop();
    jumpTo(nextState, s);

    currentState = closeState;
    const savedKind = allocTemp("ckind", undefined, s, namedType("number", s));
    const savedVal = allocTemp("cval", undefined, s, namedType("unknown", s));
    const savedTarget = allocTemp("ctgt", undefined, s, namedType("number", s));
    emit(
      exprStmt(
        assignExpr(idExpr(savedKind.name, s), idExpr("$tint_pkind", s), s),
        s,
      ),
    );
    emit(
      exprStmt(
        assignExpr(idExpr(savedVal.name, s), idExpr("$tint_pval", s), s),
        s,
      ),
    );
    emit(
      exprStmt(
        assignExpr(idExpr(savedTarget.name, s), idExpr("$tint_ptarget", s), s),
        s,
      ),
    );
    emit(exprStmt(assignExpr(idExpr("$tint_pkind", s), numExpr(0, s), s), s));
    emit({
      ...at(s),
      kind: "if",
      test: callExpr(
        readHoisted(iterTemp, s),
        [numExpr(2, s), undefExpr(s), idExpr("$tint_step", s)],
        s,
      ),
      consequent: blockStmt(
        [
          exprStmt(
            assignExpr(
              indexExpr(idExpr("$tint_box", s), numExpr(0, s), s),
              indexExpr(idExpr("$tint_step", s), numExpr(0, s), s),
              s,
            ),
            s,
          ),
          exprStmt(
            assignExpr(
              idExpr("$tint_state", s),
              numExpr(closeResumeState, s),
              s,
            ),
            s,
          ),
          { ...at(s), kind: "return", expression: numExpr(1, s) },
        ],
        s,
      ),
      alternate: undefined,
    });
    const resumeAfterClose = allocState();
    jumpTo(resumeAfterClose, s);

    currentState = closeResumeState;
    emit({
      ...at(s),
      kind: "if",
      test: binaryExpr("===", idExpr("$tint_kind", s), numExpr(1, s), s),
      consequent: {
        ...at(s),
        kind: "if",
        test: binaryExpr("===", readHoisted(savedKind, s), numExpr(1, s), s),
        consequent: {
          ...at(s),
          kind: "throw",
          expression: readHoisted(savedVal, s),
        },
        alternate: {
          ...at(s),
          kind: "throw",
          expression: idExpr("$tint_val", s),
        },
      },
      alternate: blockStmt(
        [
          exprStmt(
            callExpr(
              readHoisted(iterTemp, s),
              [numExpr(3, s), idExpr("$tint_val", s), idExpr("$tint_step", s)],
              s,
            ),
            s,
          ),
        ],
        s,
      ),
    });
    jumpTo(resumeAfterClose, s);

    currentState = resumeAfterClose;
    emit({
      ...at(s),
      kind: "if",
      test: binaryExpr("===", readHoisted(savedKind, s), numExpr(1, s), s),
      consequent: {
        ...at(s),
        kind: "throw",
        expression: readHoisted(savedVal, s),
      },
      alternate: {
        ...at(s),
        kind: "if",
        test: binaryExpr("===", readHoisted(savedKind, s), numExpr(2, s), s),
        consequent: blockStmt(
          [
            exprStmt(
              assignExpr(
                indexExpr(idExpr("$tint_box", s), numExpr(0, s), s),
                readHoisted(savedVal, s),
                s,
              ),
              s,
            ),
            exprStmt(
              assignExpr(idExpr("$tint_state", s), numExpr(-1, s), s),
              s,
            ),
            { ...at(s), kind: "return", expression: numExpr(0, s) },
          ],
          s,
        ),
        alternate: {
          ...at(s),
          kind: "if",
          test: binaryExpr("===", readHoisted(savedKind, s), numExpr(3, s), s),
          consequent: blockStmt(
            [
              exprStmt(
                assignExpr(
                  idExpr("$tint_state", s),
                  readHoisted(savedTarget, s),
                  s,
                ),
                s,
              ),
              { ...at(s), kind: "continue", label: undefined },
            ],
            s,
          ),
          alternate: undefined,
        },
      },
    });
    jumpTo(afterState, s);
    currentState = afterState;
  }

  function stmtHasReturnOrControl(s: Statement | undefined): boolean {
    if (s === undefined) return false;
    switch (s.kind) {
      case "return":
      case "break":
      case "continue":
        return true;
      case "block":
        return s.statements.some((st) => stmtHasReturnOrControl(st));
      case "if":
        return (
          stmtHasReturnOrControl(s.consequent) ||
          stmtHasReturnOrControl(s.alternate)
        );
      case "while":
      case "do-while":
      case "for":
      case "for-of":
      case "for-in":
      case "label":
        return stmtHasReturnOrControl(s.body);
      case "switch":
        return s.clauses.some(
          (c) =>
            c !== undefined &&
            c.statements.some((st) => stmtHasReturnOrControl(st)),
        );
      case "try": {
        const tryHandler = s.handler;
        const tryFinalizer = s.finalizer;
        return (
          stmtHasReturnOrControl(s.body) ||
          (tryHandler !== undefined &&
            stmtHasReturnOrControl(tryHandler.body)) ||
          (tryFinalizer !== undefined && stmtHasReturnOrControl(tryFinalizer))
        );
      }
      default:
        return false;
    }
  }

  currentState = allocState();
  if (body.kind === "block") {
    lowerBlock(body);
    emitReturn(undefExpr(span), span);
  } else {
    const val = lowerExpr(body);
    emitReturn(val, span);
  }

  const switchClauses: SwitchClause[] = states.map((stmts, index) => ({
    ...at(span),
    test: numExpr(index, span),
    statements: stmts,
  }));
  switchClauses.push({
    ...at(span),
    test: undefined,
    statements: [
      exprStmt(
        assignExpr(
          indexExpr(idExpr("$tint_box", span), numExpr(0, span), span),
          undefExpr(span),
          span,
        ),
        span,
      ),
      { ...at(span), kind: "return", expression: numExpr(0, span) },
    ],
  });
  const switchStmt: Statement = {
    ...at(span),
    kind: "switch",
    expression: idExpr("$tint_state", span),
    clauses: switchClauses,
  };

  const loopBodyStmt: Statement = usesTryStack
    ? {
        ...at(span),
        kind: "try",
        body: blockStmt([switchStmt], span),
        handler: {
          ...at(span),
          binding: {
            ...at(span),
            kind: "binding",
            name: "$tint_caught",
            type: undefined,
            initializer: undefined,
          },
          body: blockStmt(
            [
              {
                ...at(span),
                kind: "if",
                test: binaryExpr(
                  "===",
                  memberExpr(idExpr("$tint_catch", span), "length", span),
                  numExpr(0, span),
                  span,
                ),
                consequent: {
                  ...at(span),
                  kind: "throw",
                  expression: idExpr("$tint_caught", span),
                },
                alternate: undefined,
              },
              varDecl(
                "const",
                "$tint_h",
                undefined,
                callExpr(
                  memberExpr(idExpr("$tint_catch", span), "pop", span),
                  [],
                  span,
                ),
                span,
              ),
              {
                ...at(span),
                kind: "if",
                test: binaryExpr(
                  "===",
                  idExpr("$tint_h", span),
                  undefExpr(span),
                  span,
                ),
                consequent: {
                  ...at(span),
                  kind: "throw",
                  expression: idExpr("$tint_caught", span),
                },
                alternate: undefined,
              },
              exprStmt(
                assignExpr(idExpr("$tint_pkind", span), numExpr(1, span), span),
                span,
              ),
              exprStmt(
                assignExpr(
                  idExpr("$tint_pval", span),
                  idExpr("$tint_caught", span),
                  span,
                ),
                span,
              ),
              exprStmt(
                assignExpr(
                  idExpr("$tint_state", span),
                  idExpr("$tint_h", span),
                  span,
                ),
                span,
              ),
              { ...at(span), kind: "continue", label: undefined },
            ],
            span,
          ),
        },
        finalizer: undefined,
      }
    : switchStmt;

  const stepArrow: Expression = {
    ...at(span),
    kind: "arrow",
    parameters: [
      {
        ...at(span),
        kind: "binding",
        name: "$tint_kind",
        type: namedType("number", span),
      },
      {
        ...at(span),
        kind: "binding",
        name: "$tint_val",
        type: namedType("unknown", span),
      },
      {
        ...at(span),
        kind: "binding",
        name: "$tint_box",
        type: {
          ...at(span),
          kind: "array",
          element: namedType("unknown", span),
        },
      },
    ],
    returnType: namedType("number", span),
    body: blockStmt(
      [
        {
          ...at(span),
          kind: "while",
          test: boolExpr(true, span),
          body: blockStmt([loopBodyStmt], span),
        },
      ],
      span,
    ),
  };

  const prologue: Statement[] = [];
  if (captureThis) {
    prologue.push(
      varDecl(
        "const",
        thisAlias,
        undefined,
        { ...at(span), kind: "this" },
        span,
      ),
    );
  }
  prologue.push(
    varDecl(
      "let",
      "$tint_state",
      namedType("number", span),
      numExpr(0, span),
      span,
    ),
  );
  if (usesTryStack) {
    prologue.push(
      varDecl(
        "const",
        "$tint_catch",
        { ...at(span), kind: "array", element: namedType("number", span) },
        { ...at(span), kind: "array", elements: [] },
        span,
      ),
    );
    prologue.push(
      varDecl(
        "let",
        "$tint_pkind",
        namedType("number", span),
        numExpr(0, span),
        span,
      ),
    );
    prologue.push(
      varDecl(
        "let",
        "$tint_pval",
        namedType("unknown", span),
        undefExpr(span),
        span,
      ),
    );
    prologue.push(
      varDecl(
        "let",
        "$tint_ptarget",
        namedType("number", span),
        numExpr(-1, span),
        span,
      ),
    );
  }
  if (usesStepBox) {
    prologue.push(
      varDecl(
        "const",
        "$tint_step",
        { ...at(span), kind: "array", element: namedType("unknown", span) },
        { ...at(span), kind: "array", elements: [undefExpr(span)] },
        span,
      ),
    );
  }
  for (const decl of hoistedDecls) prologue.push(decl);
  prologue.push({
    ...at(span),
    kind: "return",
    expression: wrapPromiseReturn(
      callExpr(idExpr(helpers.run, span), [stepArrow], span),
      returnTypeNode,
      span,
    ),
  });
  return blockStmt(prologue, span);
}

/** Return true if any function, arrow, or class method in `module` is `async`. */
export function moduleHasAsyncFunction(module: Module): boolean {
  let found = false;
  visitModule(module, {
    statement(stmt: Statement): void {
      if (found) return;
      if (stmt.kind === "function" && stmt.async === true) found = true;
      else if (stmt.kind === "class") {
        for (const m of stmt.definition.elements) {
          if (m !== undefined && m.kind === "method" && m.async === true) {
            found = true;
            return;
          }
        }
      }
    },
    expression(expr: Expression): void {
      if (found) return;
      if (
        (expr.kind === "function-expression" || expr.kind === "arrow") &&
        expr.async === true
      )
        found = true;
      else if (expr.kind === "await") found = true;
      else if (expr.kind === "class-expression") {
        for (const m of expr.definition.elements) {
          if (m !== undefined && m.kind === "method" && m.async === true) {
            found = true;
            return;
          }
        }
      }
    },
  });
  return found;
}

/** Rewrite every typed `async` function, arrow, function expression, and class
 * method in `module` into a synchronous typed function using `helpers`. */
export function lowerTypedAsyncModule(
  module: Module,
  checked: CheckedClosures,
  helpers: AsyncRuntimeHelpers,
): Module {
  const declaredTypeNames = new Set<string>();
  for (const stmt of module.statements) {
    if (
      stmt !== undefined &&
      (stmt.kind === "interface" ||
        stmt.kind === "type-alias" ||
        stmt.kind === "class")
    ) {
      declaredTypeNames.add(stmt.name);
    }
  }
  const reverseNames = new Map<number, string>();
  checked.typeNames.forEach((id: number, name: string) => {
    if (declaredTypeNames.has(name) && !reverseNames.has(id))
      reverseNames.set(id, name);
  });
  const exprTypes = new Map<string, number>();
  checked.expressions.forEach((typeId: number, expr: Expression) => {
    exprTypes.set(
      expr.kind + ":" + String(expr.start) + ":" + String(expr.end),
      typeId,
    );
  });
  const bindingTypesBySpan = new Map<string, number>();
  for (const b of checked.bindings.bindings) {
    if (b === undefined) continue;
    const t = checked.bindingTypes[b.id];
    if (t !== undefined) {
      bindingTypesBySpan.set(
        String(b.node.start) + ":" + String(b.node.end),
        t,
      );
    }
  }

  function lowerAsyncBody(
    body: Expression | BlockStatement,
    returnTypeNode: TypeNode | undefined,
    isMethod: boolean,
    span: Span,
  ): BlockStatement {
    const suspends =
      body.kind === "block" ? stmtHasSuspension(body) : exprHasAwait(body);
    if (!suspends) {
      return lowerSyncAsyncBody(body, returnTypeNode, helpers, span);
    }
    return lowerSuspendingAsyncBody(
      body,
      returnTypeNode,
      checked,
      helpers,
      reverseNames,
      exprTypes,
      bindingTypesBySpan,
      isMethod,
      span,
    );
  }

  function effectiveReturnType(
    explicit: TypeNode | undefined,
    originalNode: Span,
  ): TypeNode | undefined {
    if (explicit !== undefined) return explicit;
    let inferredTypeId: number | undefined = undefined;
    const checkedBodies = checked.bodies;
    if (checkedBodies !== undefined) {
      for (const [, bodyInfo] of checkedBodies) {
        if (bodyInfo.node === originalNode) inferredTypeId = bodyInfo.result;
      }
    }
    if (inferredTypeId === undefined) return undefined;
    return synthesizeTypeNode(
      inferredTypeId,
      checked,
      originalNode,
      reverseNames,
      new Set(),
    );
  }

  return rewriteModule(module, {
    statement: (mapped, original) => {
      if (mapped.kind === "function" && mapped.async === true) {
        const fnBody = mapped.body;
        if (fnBody.kind !== "block") return mapped;
        const retType = effectiveReturnType(mapped.returnType, original);
        return {
          ...mapped,
          async: false,
          returnType: retType,
          body: lowerAsyncBody(fnBody, retType, false, mapped),
        };
      }
      if (mapped.kind === "class") {
        let changed = false;
        const origClass = original.kind === "class" ? original : undefined;
        const elements = mapped.definition.elements.map(
          (el, idx): ClassElement => {
            if (el.kind === "method" && el.async === true) {
              const elBody = el.body;
              if (elBody !== undefined) {
                changed = true;
                const origEl = origClass?.definition.elements[idx] ?? el;
                const retType = effectiveReturnType(el.returnType, origEl);
                return {
                  ...el,
                  async: false,
                  returnType: retType,
                  body: lowerAsyncBody(elBody, retType, true, el),
                };
              }
            }
            return el;
          },
        );
        return changed
          ? { ...mapped, definition: { ...mapped.definition, elements } }
          : mapped;
      }
      return mapped;
    },
    expression: (mapped, original) => {
      if (mapped.kind === "arrow" && mapped.async === true) {
        const retType = effectiveReturnType(mapped.returnType, original);
        return {
          ...mapped,
          async: false,
          returnType: retType,
          body: lowerAsyncBody(mapped.body, retType, false, mapped),
        };
      }
      if (mapped.kind === "function-expression" && mapped.async === true) {
        const retType = effectiveReturnType(mapped.returnType, original);
        return {
          ...mapped,
          async: false,
          returnType: retType,
          body: lowerAsyncBody(mapped.body, retType, false, mapped),
        };
      }
      return mapped;
    },
  });
}
