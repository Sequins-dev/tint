import {
  type BlockStatement,
  type ClassDefinition,
  type Expression,
  type Parameter,
  type Span,
  type Statement,
  type SwitchClause,
  type TypeNode,
  type VariableBinding,
} from "@tint/typescript/syntax";

const maxInlineParameters = 7;
const maxInlineStatements = 12;
const maxInlineNodes = 128;
const maxCommittedInlineStatements = 10;
const maxCommittedInlineNodes = 72;
const maxCommittedInlineCalls = 2;
const maxCommittedNestedNodes = 48;
const maxCommittedExpansionNodes = 1800;
const maxCandidatesPerSite = 4;
const maxTinyCandidatesPerSite = 8;
const maxTinyCandidateNodes = 24;
const maxInlineDepth = 4;

export interface InlineCandidate {
  readonly spanStart: number;
  readonly strict: boolean;
  readonly parameters: readonly string[];
  readonly body: BlockStatement;
  readonly usesThis: boolean;
  readonly freeIdentifiers: readonly string[];
  readonly hasMutation: boolean;
  readonly committed: boolean;
  readonly nodeCount: number;
  slotIndex: number;
}

export interface ConstructorFieldInit {
  readonly key: string;
  readonly value: Expression;
}

export interface ConstructorCandidate {
  readonly spanStart: number;
  readonly strict: boolean;
  readonly parameters: readonly string[];
  readonly setupStatements: readonly Statement[];
  readonly fields: readonly ConstructorFieldInit[];
  readonly freeIdentifiers: readonly string[];
  readonly nodeCount: number;
  readonly isForwardingInit: boolean;
  slotIndex: number;
}

export interface InlineCandidatePlan {
  readonly bySpan: ReadonlyMap<number, InlineCandidate>;
  readonly byIdentifier: ReadonlyMap<string, readonly InlineCandidate[]>;
  readonly byProperty: ReadonlyMap<string, readonly InlineCandidate[]>;
  readonly byPropertyArity: ReadonlyMap<string, readonly InlineCandidate[]>;
  readonly byQualifiedProperty: ReadonlyMap<string, readonly InlineCandidate[]>;
  readonly byLocalProperty: ReadonlyMap<string, readonly InlineCandidate[]>;
  readonly ctorBySpan: ReadonlyMap<number, ConstructorCandidate>;
  readonly ctorByIdentifier: ReadonlyMap<
    string,
    readonly ConstructorCandidate[]
  >;
  readonly forwardingInitsByName: ReadonlyMap<
    string,
    readonly ConstructorCandidate[]
  >;
  /** Maps prototype method `spanStart` to its owning unique flat constructor's
   * inline property keys (1..8 keys in exact slot order `0..k-1`). */
  readonly methodOwnerKeysBySpan: ReadonlyMap<number, readonly string[]>;
  /** Maps prototype method `spanStart` to its owning constructor name. */
  readonly methodOwnerBySpan: ReadonlyMap<number, string>;
  /** Maps subclass constructor name to parent constructor name (`Sub.inheritsFrom(Super)`). */
  readonly inheritsParent: ReadonlyMap<string, string>;
  /** Maps sorted 3..8-key set string (`"x,y,z"`) to its unique constructor's
   * exact slot-order keys (`["x", "y", "z"]`), for zero-shift parameter reads. */
  readonly uniqueCtorKeysByKeySet: ReadonlyMap<string, readonly string[]>;
  /** Maps sorted 2..4-key subset string (`"id\0link"`, `"a1\0a2\0id"`) to the
   * exact slot-order prefix keys (`["link", "id"]`) whenever all flat
   * constructors containing those keys agree on the prefix `0..maxSlot`. */
  readonly uniqueCtorKeysByKeySubset: ReadonlyMap<string, readonly string[]>;
  readonly hasForwardingConstructor: boolean;
  readonly allowCommitted: boolean;
  readonly slotCount: number;
}

export interface ScalarObjectBinding {
  /** Own property keys (1..6 unique non-index keys) in exact creation order. */
  readonly keys: readonly string[];
  /** Mutable `unknown` local variable names holding each key's current value. */
  readonly fieldVars: readonly string[];
  /** ConstructSite expression when created via `new Ctor(...)` or a factory;
   * undefined for plain object literals `{ k0: e0, ... }`. */
  readonly constructSite?: Expression | undefined;
  /** Optional runtime boolean variable indicating the scalar representation is
   * live (undefined means statically live inside the current guard). */
  readonly liveVar?: string | undefined;
  /** Local slot variable holding the materialized object when `liveVar` is false. */
  readonly materializedVar?: string | undefined;
  /** True when owned locally inside the current inlined candidate (mutations
   * have zero observable side effects on bailout). */
  readonly localOwned?: boolean | undefined;
}

export interface ScalarObjectSink {
  readonly keys: readonly string[];
  readonly fieldVars: readonly string[];
  readonly constructSite: Expression;
  /** Optional nested scalar sinks for constructor fields initialized with
   * `new SubCtor(...)` whose own property is never directly read while live. */
  readonly nestedFieldSinks?:
    readonly (ScalarObjectSink | undefined)[] | undefined;
}

export interface ResolvedScalarCtor {
  readonly ctor: ConstructorCandidate;
  readonly isForwarding: boolean;
  readonly keys: readonly string[];
}

export interface InlineEmitterContext {
  readonly htmlDDAObjects: boolean;
  readonly markExcludesHTMLDDA: () => void;
  readonly freshName: (prefix: string) => string;
  readonly slotField: (index: number, span: Span) => Expression;
  readonly sharedPropertyCache: (
    name: string,
    span: Span,
    method: boolean,
    isStore: boolean,
  ) => Expression;
  readonly sharedObjectLiteralSite: (
    keys: readonly string[],
    span: Span,
  ) => Expression;
  readonly sharedConstructSite: (
    keys: readonly string[],
    span: Span,
    candidateSlot: number,
  ) => Expression;
  readonly sharedShapeGroupCache?: (
    keys: readonly string[],
    writtenMask: number,
    span: Span,
  ) => Expression;
  readonly sharedMethodDispatchSite?: (span: Span) => Expression;
  readonly sharedCallDispatchSite?: (span: Span) => Expression;
  readonly isFreeIdentifierShadowed: (name: string) => boolean;
  readonly emitFreeIdentifier: (
    out: Statement[],
    name: string,
    span: Span,
    bailLabel: string | undefined,
    strictMode?: boolean,
    dirtyFlagName?: string,
  ) => Expression | undefined;
  readonly emitGlobalChain: (
    out: Statement[],
    rootName: string,
    rootSpan: Span,
    props: readonly string[],
    span: Span,
    bailLabel: string | undefined,
    strictMode?: boolean,
    dirtyFlagName?: string,
  ) => Expression | undefined;
  readonly lookupWatchedConstant?:
    | ((expr: Expression) =>
        | {
            readonly expr: Expression;
            readonly isNumber: boolean;
            readonly rootName: string;
          }
        | undefined)
    | undefined;
  readonly watchedConstValid?: ((span: Span) => Expression) | undefined;
  readonly watchedConstInvalid?: ((span: Span) => Expression) | undefined;
  readonly emitFallbackCall: (
    out: Statement[],
    callee: Expression,
    receiver: Expression,
    evaluatedArgs: readonly Expression[],
    span: Span,
  ) => Expression;
  readonly emitCallDispatch?: (
    out: Statement[],
    receiver: Expression,
    propName: string,
    emitArgs: (argOut: Statement[]) => readonly Expression[] | undefined,
    span: Span,
    onMiss?: (missOut: Statement[]) => void,
  ) => Expression | undefined;
  readonly emitFallbackConstruct: (
    out: Statement[],
    target: Expression,
    evaluatedArgs: readonly Expression[],
    span: Span,
  ) => Expression;
  readonly markElementAccess: () => void;
  readonly markObjectLiterals: () => void;
  readonly markSmallArrays: () => void;
  readonly markIntrinsicField: (field: string) => void;
  /** Bitmask: 1=indexedWrites, 2=relationalFallback, 4=unaryFallback, 8=looseEqualityFallback. */
  readonly markFallbackFlags: (flags: number) => void;
}

interface BodyAnalysis {
  readonly ok: boolean;
  readonly usesThis: boolean;
  readonly hasMutation: boolean;
  readonly nodeCount: number;
  readonly freeIdentifiers: readonly string[];
}

function atSpan(span: Span): Span {
  return { start: span.start, end: span.end };
}

function ident(name: string, span: Span): Expression {
  return { ...atSpan(span), kind: "identifier", name };
}

function str(value: string, span: Span): Expression {
  return { ...atSpan(span), kind: "string", value };
}

function num(value: number, span: Span): Expression {
  return { ...atSpan(span), kind: "number", value, raw: String(value) };
}

function bool(value: boolean, span: Span): Expression {
  return { ...atSpan(span), kind: "boolean", value };
}

function namedType(name: string, span: Span): TypeNode {
  return { ...atSpan(span), kind: "named", name, arguments: [] };
}

function propAccess(
  object: Expression,
  property: string,
  span: Span,
): Expression {
  return { ...atSpan(span), kind: "member", object, property };
}

function callHelper(
  name: string,
  args: readonly Expression[],
  span: Span,
): Expression {
  return {
    ...atSpan(span),
    kind: "call",
    callee: ident(name, span),
    arguments: args,
  };
}

function fallbackPropertyReadExpr(
  object: Expression,
  prop: string,
  cache: Expression,
  span: Span,
): Expression {
  return callHelper(
    "readCachedObjectValueProperty",
    [
      object,
      str(prop, span),
      propAccess(ident("$global", span), "hooks", span),
      ident("$errors", span),
      cache,
    ],
    span,
  );
}

function fallbackPropertyWriteStmt(
  object: Expression,
  prop: string,
  cache: Expression,
  val: Expression,
  strictMode: boolean,
  span: Span,
): Statement {
  return {
    ...atSpan(span),
    kind: "expression",
    expression: callHelper(
      "writeCachedObjectValueProperty",
      [
        object,
        str(prop, span),
        val,
        bool(strictMode, span),
        propAccess(ident("$global", span), "hooks", span),
        ident("$errors", span),
        cache,
      ],
      span,
    ),
  };
}

function fallbackIndexReadExpr(
  object: Expression,
  key: Expression,
  span: Span,
): Expression {
  return callHelper(
    "readObjectValuePropertyKey",
    [
      object,
      key,
      propAccess(ident("$global", span), "hooks", span),
      ident("$errors", span),
    ],
    span,
  );
}

function fallbackIndexWriteStmt(
  ctx: InlineEmitterContext,
  object: Expression,
  key: Expression,
  val: Expression,
  strictMode: boolean,
  span: Span,
): Statement {
  ctx.markFallbackFlags(1);
  return {
    ...atSpan(span),
    kind: "expression",
    expression: callHelper(
      "writeObjectValuePropertyKey",
      [
        object,
        key,
        val,
        bool(strictMode, span),
        propAccess(ident("$global", span), "hooks", span),
        ident("$errors", span),
      ],
      span,
    ),
  };
}

function fallbackBinaryExpr(
  ctx: InlineEmitterContext,
  operator: string,
  left: Expression,
  right: Expression,
  span: Span,
): Expression {
  ctx.markFallbackFlags(2);
  return callHelper(
    "binaryObjectValueOperationOrThrow",
    [
      str(operator, span),
      left,
      right,
      propAccess(ident("$global", span), "hooks", span),
      ident("$errors", span),
    ],
    span,
  );
}

function fallbackUnaryExpr(
  ctx: InlineEmitterContext,
  operator: string,
  operand: Expression,
  span: Span,
): Expression {
  ctx.markFallbackFlags(4);
  return callHelper(
    "unaryObjectValueOperationOrThrow",
    [
      str(operator, span),
      operand,
      propAccess(ident("$global", span), "hooks", span),
      ident("$errors", span),
    ],
    span,
  );
}

function fallbackLooseEqualExpr(
  ctx: InlineEmitterContext,
  left: Expression,
  right: Expression,
  span: Span,
): Expression {
  ctx.markFallbackFlags(8);
  return callHelper(
    "looselyEqualOrThrow",
    [
      left,
      right,
      propAccess(ident("$global", span), "hooks", span),
      ident("$errors", span),
    ],
    span,
  );
}

function fallbackUpdateStmts(
  ctx: InlineEmitterContext,
  out: Statement[],
  operator: "++" | "--",
  previous: Expression,
  span: Span,
): { readonly previous: Expression; readonly updated: Expression } {
  const resName = ctx.freshName("$iup");
  out.push(
    constVar(
      resName,
      callHelper(
        "updateObjectValue",
        [
          str(operator, span),
          previous,
          propAccess(ident("$global", span), "hooks", span),
          ident("$errors", span),
        ],
        span,
      ),
      span,
    ),
  );
  const resId = ident(resName, span);
  out.push(
    ifStmt(
      bin("!==", propAccess(resId, "error", span), str("none", span), span),
      {
        ...atSpan(span),
        kind: "throw",
        expression: callHelper(
          "createRuntimeError",
          [ident("$errors", span), propAccess(resId, "error", span)],
          span,
        ),
      },
      undefined,
      span,
    ),
  );
  return {
    previous: propAccess(resId, "previous", span),
    updated: propAccess(resId, "value", span),
  };
}

function bin(
  operator: string,
  left: Expression,
  right: Expression,
  span: Span,
): Expression {
  return { ...atSpan(span), kind: "binary", operator, left, right };
}

function un(operator: string, operand: Expression, span: Span): Expression {
  return { ...atSpan(span), kind: "unary", operator, operand };
}

function typeofIs(operand: Expression, kind: string, span: Span): Expression {
  return bin(
    "===",
    {
      ...atSpan(span),
      kind: "unary",
      generalTag: true,
      operator: "typeof",
      operand,
    },
    str(kind, span),
    span,
  );
}

function isNullishExpr(target: Expression, span: Span): Expression {
  return bin(
    "||",
    bin("===", target, { ...atSpan(span), kind: "null" }, span),
    bin("===", target, ident("undefined", span), span),
    span,
  );
}

function breakTo(label: string, span: Span): Statement {
  return { ...atSpan(span), kind: "break", label };
}

function asNumber(expr: Expression, span: Span): Expression {
  return {
    ...atSpan(span),
    kind: "satisfies",
    assertion: "as",
    type: namedType("number", span),
    expression: expr,
  };
}

function asString(expr: Expression, span: Span): Expression {
  return {
    ...atSpan(span),
    kind: "satisfies",
    assertion: "as",
    type: namedType("string", span),
    expression: expr,
  };
}

function blockOf(stmts: readonly Statement[], span: Span): BlockStatement {
  return { ...atSpan(span), kind: "block", statements: stmts };
}

function ifStmt(
  test: Expression,
  consequent: Statement,
  alternate: Statement | undefined,
  span: Span,
): Statement {
  return {
    ...atSpan(span),
    kind: "if",
    test,
    consequent,
    alternate,
  };
}

function constVar(
  name: string,
  initializer: Expression,
  span: Span,
  type: TypeNode | undefined = undefined,
): Statement {
  return {
    ...atSpan(span),
    kind: "variable",
    mode: "const",
    exported: false,
    declarations: [{ ...atSpan(span), name, type, initializer }],
  };
}

function letVar(
  name: string,
  initializer: Expression,
  span: Span,
  type: TypeNode | undefined = undefined,
): Statement {
  return {
    ...atSpan(span),
    kind: "variable",
    mode: "let",
    exported: false,
    declarations: [{ ...atSpan(span), name, type, initializer }],
  };
}

function assignStmt(name: string, value: Expression, span: Span): Statement {
  return {
    ...atSpan(span),
    kind: "expression",
    expression: {
      ...atSpan(span),
      kind: "assignment",
      target: ident(name, span),
      value,
    },
  };
}

function unwrapGroup(expr: Expression): Expression {
  let current: Expression = expr;
  while (current.kind === "group") current = current.expression;
  return current;
}

function isArithmeticBinary(op: string): boolean {
  return (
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
    op === ">>>" ||
    op === "<" ||
    op === ">" ||
    op === "<=" ||
    op === ">="
  );
}

function isBooleanResultExpr(expr: Expression): boolean {
  const raw = unwrapGroup(expr);
  if (raw.kind === "boolean") return true;
  if (raw.kind === "unary" && raw.operator === "!") return true;
  if (raw.kind === "binary") {
    if (
      raw.operator === "===" ||
      raw.operator === "!==" ||
      raw.operator === "==" ||
      raw.operator === "!=" ||
      raw.operator === "<" ||
      raw.operator === "<=" ||
      raw.operator === ">" ||
      raw.operator === ">="
    )
      return true;
    if (raw.operator === "&&" || raw.operator === "||") {
      return isBooleanResultExpr(raw.left) && isBooleanResultExpr(raw.right);
    }
  }
  if (raw.kind === "conditional") {
    return (
      isBooleanResultExpr(raw.consequent) && isBooleanResultExpr(raw.alternate)
    );
  }
  return false;
}

function stmtAlwaysReturnsBoolean(stmt: Statement | undefined): boolean {
  if (stmt === undefined) return false;
  switch (stmt.kind) {
    case "return":
      return (
        stmt.expression !== undefined && isBooleanResultExpr(stmt.expression)
      );
    case "block": {
      for (const s of stmt.statements) {
        if (s === undefined) continue;
        if (stmtAlwaysReturnsBoolean(s)) return true;
        if (!stmtOnlyReturnsBoolean(s)) return false;
      }
      return false;
    }
    case "if":
      return (
        stmt.alternate !== undefined &&
        stmtAlwaysReturnsBoolean(stmt.consequent) &&
        stmtAlwaysReturnsBoolean(stmt.alternate)
      );
    case "throw":
      return true;
    default:
      return false;
  }
}

function stmtOnlyReturnsBoolean(stmt: Statement | undefined): boolean {
  if (stmt === undefined) return true;
  switch (stmt.kind) {
    case "return":
      return (
        stmt.expression !== undefined && isBooleanResultExpr(stmt.expression)
      );
    case "block":
      for (const s of stmt.statements) {
        if (!stmtOnlyReturnsBoolean(s)) return false;
      }
      return true;
    case "if":
      return (
        stmtOnlyReturnsBoolean(stmt.consequent) &&
        stmtOnlyReturnsBoolean(stmt.alternate)
      );
    case "while":
      return stmtOnlyReturnsBoolean(stmt.body);
    case "switch":
      for (const c of stmt.clauses) {
        if (c === undefined) continue;
        for (const s of c.statements) {
          if (!stmtOnlyReturnsBoolean(s)) return false;
        }
      }
      return true;
    default:
      return true;
  }
}

/** True when every candidate body unconditionally exits via `return` (or throw)
 * and every returned expression statically evaluates to a JS boolean. */
export function candidatesAlwaysReturnBoolean(
  candidates: readonly InlineCandidate[],
): boolean {
  if (candidates.length === 0) return false;
  for (const cand of candidates) {
    if (cand === undefined || !stmtAlwaysReturnsBoolean(cand.body))
      return false;
  }
  return true;
}

function collectBindingNames(
  binding: VariableBinding | undefined,
  target: Set<string>,
): void {
  if (binding === undefined) return;
  if (binding.kind !== "object-binding" && binding.kind !== "array-binding") {
    if (binding.name !== "") target.add(binding.name);
    return;
  }
  if (binding.kind === "object-binding") {
    for (const prop of binding.properties) {
      if (prop !== undefined) collectBindingNames(prop.binding, target);
    }
    if (binding.rest !== undefined && binding.rest.name !== "")
      target.add(binding.rest.name);
    return;
  }
  for (const elem of binding.elements) collectBindingNames(elem, target);
  if (binding.rest !== undefined) collectBindingNames(binding.rest, target);
}

/** Whether a declared result type restricts what a function may return. */
function checksResult(type: TypeNode | undefined): boolean {
  return (
    type !== undefined &&
    !(
      type.kind === "named" &&
      (type.name === "any" || type.name === "unknown" || type.name === "void")
    )
  );
}

function simpleParameterNames(
  parameters: readonly Parameter[],
): readonly string[] | undefined {
  if (parameters.length > maxInlineParameters) return undefined;
  const names: string[] = [];
  const seen = new Set<string>();
  for (const param of parameters) {
    if (
      param === undefined ||
      param.kind === "pattern-parameter" ||
      param.rest ||
      param.initializer !== undefined ||
      param.type !== undefined ||
      param.parameterProperty !== undefined ||
      param.name === "arguments" ||
      param.name === "eval" ||
      seen.has(param.name)
    )
      return undefined;
    seen.add(param.name);
    names.push(param.name);
  }
  return names;
}

function isCanonicalIndexKey(key: string): boolean {
  if (key === "" || key === "__proto__") return true;
  const first = key.charCodeAt(0);
  if (first < 48 || first > 57) return false;
  if (key.length > 1 && first === 48) return false;
  if (key.length > 10) return false;
  for (let i: number = 1; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  const parsed = Number(key);
  return parsed >= 0 && parsed < 4294967295 && String(parsed) === key;
}

/** True when a constructible function body is the exact Prototype.js / Class.create
 * forwarding constructor `function() { this.initialize.apply(this, arguments); }`. */
export function isForwardingInitializeConstructor(
  parameters: readonly Parameter[],
  body: BlockStatement,
): boolean {
  if (parameters.length !== 0 || body.statements.length !== 1) return false;
  const only = body.statements[0];
  if (only === undefined || only.kind !== "expression") return false;
  const callExpr = unwrapGroup(only.expression);
  if (
    callExpr.kind !== "call" ||
    callExpr.optional ||
    callExpr.arguments.length !== 2
  )
    return false;
  const arg0 = callExpr.arguments[0];
  const arg1 = callExpr.arguments[1];
  if (arg0 === undefined || arg1 === undefined) return false;
  if (unwrapGroup(arg0).kind !== "this") return false;
  const a1 = unwrapGroup(arg1);
  if (a1.kind !== "identifier" || a1.name !== "arguments") return false;
  const callee = unwrapGroup(callExpr.callee);
  if (
    callee.kind !== "member" ||
    callee.optional ||
    callee.private ||
    callee.property !== "apply"
  )
    return false;
  const initAccess = unwrapGroup(callee.object);
  if (
    initAccess.kind !== "member" ||
    initAccess.optional ||
    initAccess.private ||
    initAccess.property !== "initialize"
  )
    return false;
  return unwrapGroup(initAccess.object).kind === "this";
}

function isSimpleSwitchCase(clause: SwitchClause): boolean {
  if (clause.test !== undefined) {
    const t = unwrapGroup(clause.test);
    if (t.kind !== "number" && t.kind !== "string" && t.kind !== "boolean")
      return false;
  }
  if (clause.statements.length !== 1) return false;
  const only = clause.statements[0];
  return only !== undefined && only.kind === "return";
}

function analyzeBody(
  body: BlockStatement,
  paramNames: readonly string[],
  enclosingLocals: ReadonlySet<string>,
): BodyAnalysis {
  const localNames = new Set<string>();
  for (const p of paramNames) localNames.add(p);
  // Pre-scan var/let/const declarations in the body.
  function collectDecls(stmt: Statement): boolean {
    if (stmt.kind === "variable") {
      for (const decl of stmt.declarations) {
        if (
          decl === undefined ||
          decl.kind === "object-binding" ||
          decl.kind === "array-binding" ||
          decl.type !== undefined ||
          decl.name === "arguments" ||
          decl.name === "eval"
        )
          return false;
        localNames.add(decl.name);
      }
      return true;
    }
    if (stmt.kind === "block") {
      for (const child of stmt.statements) {
        if (child === undefined || !collectDecls(child)) return false;
      }
      return true;
    }
    if (stmt.kind === "if") {
      if (!collectDecls(stmt.consequent)) return false;
      if (stmt.alternate !== undefined && !collectDecls(stmt.alternate))
        return false;
      return true;
    }
    if (stmt.kind === "switch") {
      for (const clause of stmt.clauses) {
        if (clause === undefined) return false;
        for (const child of clause.statements) {
          if (child === undefined || !collectDecls(child)) return false;
        }
      }
      return true;
    }
    return true;
  }
  if (body.statements.length > maxInlineStatements || !collectDecls(body)) {
    return {
      ok: false,
      usesThis: false,
      hasMutation: false,
      nodeCount: 0,
      freeIdentifiers: [],
    };
  }

  let ok: boolean = true;
  let usesThis: boolean = false;
  let nodeCount: number = 0;
  let anyMutation: boolean = false;
  const freeSet = new Set<string>();
  const freshLocals = new Set<string>();
  const writtenProps = new Set<string>();
  const forwardedBase = new Map<string, string>();

  function escapeExpr(expr: Expression): void {
    const raw = unwrapGroup(expr);
    if (raw.kind === "identifier") freshLocals.delete(raw.name);
  }

  function baseKeyOf(expr: Expression): string | undefined {
    const raw = unwrapGroup(expr);
    if (raw.kind === "this") return "this";
    if (raw.kind === "identifier" && localNames.has(raw.name))
      return "local:" + raw.name;
    if (
      raw.kind === "member" &&
      !raw.optional &&
      !raw.private &&
      unwrapGroup(raw.object).kind === "this" &&
      !writtenProps.has(raw.property)
    ) {
      return "this." + raw.property;
    }
    return undefined;
  }

  function invalidateBasePrefix(prefix: string): void {
    for (const [prop, base] of forwardedBase) {
      if (base === prefix) forwardedBase.delete(prop);
    }
  }

  function recordStagedWrite(targetObj: Expression, prop: string): void {
    writtenProps.add(prop);
    invalidateBasePrefix("this." + prop);
    const key = baseKeyOf(targetObj);
    if (key !== undefined) forwardedBase.set(prop, key);
    else forwardedBase.delete(prop);
  }

  function cloneStringMap(
    source: ReadonlyMap<string, string>,
  ): Map<string, string> {
    const copy = new Map<string, string>();
    for (const [k, v] of source) copy.set(k, v);
    return copy;
  }

  // Returns whether this expression performed an irreversible mutation (push/pop).
  // `afterIrreversible` forbids any further bailout-capable operation!
  function scanExpr(expr: Expression, afterIrreversible: boolean): boolean {
    if (!ok) return false;
    nodeCount++;
    if (nodeCount > maxInlineNodes) {
      ok = false;
      return false;
    }
    switch (expr.kind) {
      case "number":
      case "boolean":
      case "string":
      case "null":
        return false;
      case "this":
        usesThis = true;
        return false;
      case "identifier": {
        const name = expr.name;
        if (name === "arguments" || name === "eval") {
          ok = false;
          return false;
        }
        if (name === "undefined") return false;
        if (localNames.has(name)) return false;
        if (afterIrreversible || enclosingLocals.has(name)) {
          ok = false;
          return false;
        }
        freeSet.add(name);
        return false;
      }
      case "group":
        return scanExpr(expr.expression, afterIrreversible);
      case "member": {
        if (afterIrreversible || expr.optional || expr.private) {
          ok = false;
          return false;
        }
        const m = scanExpr(expr.object, false);
        if (m) ok = false;
        if (writtenProps.has(expr.property)) {
          const bKey = baseKeyOf(expr.object);
          if (bKey === undefined || forwardedBase.get(expr.property) !== bKey) {
            ok = false;
            return false;
          }
        }
        return false;
      }
      case "index": {
        if (afterIrreversible || expr.optional) {
          ok = false;
          return false;
        }
        if (scanExpr(expr.object, false) || scanExpr(expr.index, false))
          ok = false;
        return false;
      }
      case "unary": {
        if (
          afterIrreversible ||
          (expr.operator !== "!" &&
            expr.operator !== "-" &&
            expr.operator !== "+" &&
            expr.operator !== "~" &&
            expr.operator !== "typeof")
        ) {
          ok = false;
          return false;
        }
        if (scanExpr(expr.operand, false)) ok = false;
        return false;
      }
      case "binary": {
        if (
          afterIrreversible ||
          (!isArithmeticBinary(expr.operator) &&
            expr.operator !== "===" &&
            expr.operator !== "!==" &&
            expr.operator !== "==" &&
            expr.operator !== "!=" &&
            expr.operator !== "&&" &&
            expr.operator !== "||")
        ) {
          ok = false;
          return false;
        }
        if (scanExpr(expr.left, false) || scanExpr(expr.right, false))
          ok = false;
        return false;
      }
      case "conditional": {
        if (afterIrreversible) {
          ok = false;
          return false;
        }
        if (scanExpr(expr.test, false)) ok = false;
        const savedWritten = cloneStringSet(writtenProps);
        const savedFwd = cloneStringMap(forwardedBase);
        const m1 = scanExpr(expr.consequent, false);
        const consWritten = cloneStringSet(writtenProps);
        writtenProps.clear();
        for (const p of savedWritten) writtenProps.add(p);
        forwardedBase.clear();
        for (const [k, v] of savedFwd) forwardedBase.set(k, v);
        const m2 = scanExpr(expr.alternate, false);
        for (const p of consWritten) writtenProps.add(p);
        // After conditional merge, drop forwarding for any property written in either branch.
        for (const p of writtenProps) {
          if (!savedWritten.has(p)) {
            forwardedBase.delete(p);
            invalidateBasePrefix("this." + p);
          }
        }
        if (m1 || m2) anyMutation = true;
        return m1 || m2;
      }
      case "object": {
        if (afterIrreversible || expr.properties.length > 4) {
          ok = false;
          return false;
        }
        const keys = new Set<string>();
        for (const prop of expr.properties) {
          if (
            prop === undefined ||
            prop.kind === "spread" ||
            prop.computed ||
            prop.accessor !== undefined ||
            prop.prototypeSetter ||
            prop.name === "__proto__" ||
            keys.has(prop.name)
          ) {
            ok = false;
            return false;
          }
          keys.add(prop.name);
          if (scanExpr(prop.value, false)) ok = false;
        }
        return false;
      }
      case "assignment": {
        if (afterIrreversible) {
          ok = false;
          return false;
        }
        const target = unwrapGroup(expr.target);
        if (target.kind === "identifier") {
          if (!localNames.has(target.name)) {
            ok = false;
            return false;
          }
          freshLocals.delete(target.name);
          escapeExpr(expr.value);
          const irrev = scanExpr(expr.value, false);
          invalidateBasePrefix("local:" + target.name);
          return irrev;
        }
        if (
          target.kind === "member" &&
          !target.optional &&
          !target.private &&
          !isCanonicalIndexKey(target.property)
        ) {
          escapeExpr(expr.value);
          if (scanExpr(target.object, false) || scanExpr(expr.value, false)) {
            ok = false;
            return false;
          }
          const targetObj = unwrapGroup(target.object);
          if (
            targetObj.kind === "identifier" &&
            freshLocals.has(targetObj.name)
          ) {
            return false;
          }
          anyMutation = true;
          recordStagedWrite(target.object, target.property);
          return false;
        }
        ok = false;
        return false;
      }
      case "new": {
        if (afterIrreversible) {
          ok = false;
          return false;
        }
        for (const arg of expr.arguments) {
          if (arg === undefined || arg.kind === "spread") {
            ok = false;
            return false;
          }
          escapeExpr(arg);
          if (scanExpr(arg, false)) {
            ok = false;
            return false;
          }
        }
        const callee = unwrapGroup(expr.callee);
        if (callee.kind === "identifier" || callee.kind === "member") {
          if (scanExpr(callee, false)) {
            ok = false;
            return false;
          }
          return false;
        }
        ok = false;
        return false;
      }
      case "update": {
        if (afterIrreversible) {
          ok = false;
          return false;
        }
        const target = unwrapGroup(expr.target);
        if (target.kind === "identifier") {
          if (!localNames.has(target.name)) {
            ok = false;
            return false;
          }
          invalidateBasePrefix("local:" + target.name);
          return false;
        }
        if (
          target.kind === "member" &&
          !target.optional &&
          !target.private &&
          !isCanonicalIndexKey(target.property)
        ) {
          if (scanExpr(target.object, false)) {
            ok = false;
            return false;
          }
          if (writtenProps.has(target.property)) {
            const bKey = baseKeyOf(target.object);
            if (
              bKey === undefined ||
              forwardedBase.get(target.property) !== bKey
            ) {
              ok = false;
              return false;
            }
          }
          anyMutation = true;
          recordStagedWrite(target.object, target.property);
          return false;
        }
        ok = false;
        return false;
      }
      case "call": {
        if (afterIrreversible || expr.optional) {
          ok = false;
          return false;
        }
        for (const arg of expr.arguments) {
          if (arg === undefined || arg.kind === "spread") {
            ok = false;
            return false;
          }
          escapeExpr(arg);
          if (scanExpr(arg, false)) {
            ok = false;
            return false;
          }
        }
        const callee = unwrapGroup(expr.callee);
        if (callee.kind === "member" && !callee.optional && !callee.private) {
          escapeExpr(callee.object);
          if (scanExpr(callee.object, false)) {
            ok = false;
            return false;
          }
          if (
            (callee.property === "push" && expr.arguments.length === 1) ||
            (callee.property === "pop" && expr.arguments.length === 0)
          ) {
            if (writtenProps.size > 0) {
              ok = false;
              return false;
            }
            anyMutation = true;
            return true;
          }
          // Known pure Math builtin or candidate method call (resolved at inline time).
          return false;
        }
        if (callee.kind === "identifier") {
          if (localNames.has(callee.name) || enclosingLocals.has(callee.name)) {
            ok = false;
            return false;
          }
          freeSet.add(callee.name);
          return false;
        }
        ok = false;
        return false;
      }
      default:
        ok = false;
        return false;
    }
  }

  // Returns whether control flow exiting this statement has already performed an irreversible mutation.
  function scanStmt(stmt: Statement, mutatedBefore: boolean): boolean {
    if (!ok) return mutatedBefore;
    nodeCount++;
    if (nodeCount > maxInlineNodes) {
      ok = false;
      return mutatedBefore;
    }
    switch (stmt.kind) {
      case "empty":
        return mutatedBefore;
      case "block": {
        let mutated: boolean = mutatedBefore;
        for (const child of stmt.statements) {
          if (child === undefined) continue;
          mutated = scanStmt(child, mutated);
          if (!ok) return mutated;
        }
        return mutated;
      }
      case "variable": {
        let mutated: boolean = mutatedBefore;
        for (const decl of stmt.declarations) {
          if (decl === undefined) continue;
          const init = decl.initializer;
          if (init !== undefined) {
            if (mutated) {
              ok = false;
              return true;
            }
            const rawInit = unwrapGroup(init);
            mutated = scanExpr(init, false);
            if (
              decl.kind !== "object-binding" &&
              decl.kind !== "array-binding"
            ) {
              invalidateBasePrefix("local:" + decl.name);
              if (rawInit.kind === "new" || rawInit.kind === "object") {
                freshLocals.add(decl.name);
              }
            }
          }
        }
        return mutated;
      }
      case "expression": {
        if (mutatedBefore) {
          ok = false;
          return true;
        }
        return scanExpr(stmt.expression, false);
      }
      case "return": {
        if (stmt.expression !== undefined) {
          const m = scanExpr(stmt.expression, mutatedBefore);
          return mutatedBefore || m;
        }
        return mutatedBefore;
      }
      case "throw":
        // Throw branches bail out to the real call before any irreversible mutation.
        if (mutatedBefore) ok = false;
        return mutatedBefore;
      case "if": {
        if (mutatedBefore) {
          ok = false;
          return true;
        }
        if (scanExpr(stmt.test, false)) {
          ok = false;
          return true;
        }
        const savedWritten = cloneStringSet(writtenProps);
        const savedFwd = cloneStringMap(forwardedBase);
        const m1 = scanStmt(stmt.consequent, false);
        const consWritten = cloneStringSet(writtenProps);
        writtenProps.clear();
        for (const p of savedWritten) writtenProps.add(p);
        forwardedBase.clear();
        for (const [k, v] of savedFwd) forwardedBase.set(k, v);
        const m2 =
          stmt.alternate === undefined
            ? false
            : scanStmt(stmt.alternate, false);
        const altWritten = cloneStringSet(writtenProps);
        for (const p of consWritten) writtenProps.add(p);
        for (const p of altWritten) {
          if (!savedWritten.has(p)) {
            forwardedBase.delete(p);
            invalidateBasePrefix("this." + p);
          }
        }
        for (const p of consWritten) {
          if (!savedWritten.has(p)) {
            forwardedBase.delete(p);
            invalidateBasePrefix("this." + p);
          }
        }
        return m1 || m2;
      }
      case "switch": {
        if (mutatedBefore || stmt.clauses.length > 10) {
          ok = false;
          return true;
        }
        if (scanExpr(stmt.expression, false)) {
          ok = false;
          return true;
        }
        for (const clause of stmt.clauses) {
          if (clause === undefined || !isSimpleSwitchCase(clause)) {
            ok = false;
            return true;
          }
          const ret = clause.statements[0];
          if (ret !== undefined) scanStmt(ret, false);
        }
        return false;
      }
      default:
        ok = false;
        return mutatedBefore;
    }
  }

  scanStmt(body, false);
  if (!ok) {
    return {
      ok: false,
      usesThis: false,
      hasMutation: false,
      nodeCount: 0,
      freeIdentifiers: [],
    };
  }
  const freeIdentifiers: string[] = [];
  for (const name of freeSet) freeIdentifiers.push(name);
  return {
    ok: true,
    usesThis,
    hasMutation: anyMutation,
    nodeCount,
    freeIdentifiers,
  };
}

function isErrorConstructorName(name: string): boolean {
  return (
    name === "Error" ||
    name === "TypeError" ||
    name === "RangeError" ||
    name === "ReferenceError" ||
    name === "SyntaxError" ||
    name === "URIError" ||
    name === "EvalError" ||
    name === "AggregateError" ||
    name === "SuppressedError"
  );
}

function candidateUsesErrorConstructor(cand: InlineCandidate): boolean {
  for (const free of cand.freeIdentifiers) {
    if (isErrorConstructorName(free)) return true;
  }
  return false;
}

/** Non-transactional analysis for small methods that mutate before calls,
 * contain simple `while` loops, or make non-inlined calls. Once callee
 * identity and non-strict receiver checks pass at entry, the inlined body is
 * committed and uses normal runtime fallbacks instead of transactional
 * rollback. */
function analyzeCommittedBody(
  body: BlockStatement,
  paramNames: readonly string[],
  enclosingLocals: ReadonlySet<string>,
): BodyAnalysis {
  const fail: BodyAnalysis = {
    ok: false,
    usesThis: false,
    hasMutation: false,
    nodeCount: 0,
    freeIdentifiers: [],
  };
  if (body.statements.length > maxCommittedInlineStatements) return fail;
  const localNames = new Set<string>();
  const lexicalNames = new Set<string>();
  for (const p of paramNames) localNames.add(p);

  function collectDecls(stmt: Statement, inLoop: boolean): boolean {
    if (stmt.kind === "variable") {
      const isLexical = stmt.mode === "let" || stmt.mode === "const";
      if (isLexical && inLoop) return false;
      for (const decl of stmt.declarations) {
        if (
          decl === undefined ||
          decl.kind === "object-binding" ||
          decl.kind === "array-binding" ||
          decl.type !== undefined ||
          decl.name === "arguments" ||
          decl.name === "eval"
        )
          return false;
        if (
          isLexical &&
          (localNames.has(decl.name) || lexicalNames.has(decl.name))
        )
          return false;
        if (isLexical) lexicalNames.add(decl.name);
        localNames.add(decl.name);
      }
      return true;
    }
    if (stmt.kind === "block") {
      for (const child of stmt.statements) {
        if (child === undefined || !collectDecls(child, inLoop)) return false;
      }
      return true;
    }
    if (stmt.kind === "if") {
      if (!collectDecls(stmt.consequent, inLoop)) return false;
      if (stmt.alternate !== undefined && !collectDecls(stmt.alternate, inLoop))
        return false;
      return true;
    }
    if (stmt.kind === "while") {
      return collectDecls(stmt.body, true);
    }
    if (stmt.kind === "switch") {
      for (const clause of stmt.clauses) {
        if (clause === undefined) return false;
        for (const child of clause.statements) {
          if (child === undefined || !collectDecls(child, inLoop)) return false;
        }
      }
      return true;
    }
    return true;
  }

  if (!collectDecls(body, false)) return fail;

  let ok: boolean = true;
  let usesThis: boolean = false;
  let nodeCount: number = 0;
  let callCount: number = 0;
  let curLoopDepth: number = 0;
  const freeSet = new Set<string>();

  function scanExpr(expr: Expression): void {
    if (!ok) return;
    nodeCount++;
    if (nodeCount > maxCommittedInlineNodes) {
      ok = false;
      return;
    }
    switch (expr.kind) {
      case "number":
      case "boolean":
      case "string":
      case "null":
        return;
      case "this":
        usesThis = true;
        return;
      case "identifier": {
        const name = expr.name;
        if (name === "arguments" || name === "eval") {
          ok = false;
          return;
        }
        if (name === "undefined" || localNames.has(name)) return;
        if (enclosingLocals.has(name) || isErrorConstructorName(name)) {
          ok = false;
          return;
        }
        freeSet.add(name);
        return;
      }
      case "group":
        scanExpr(expr.expression);
        return;
      case "member":
        if (expr.optional || expr.private) {
          ok = false;
          return;
        }
        scanExpr(expr.object);
        return;
      case "index":
        if (expr.optional) {
          ok = false;
          return;
        }
        scanExpr(expr.object);
        scanExpr(expr.index);
        return;
      case "unary":
        if (
          expr.operator !== "!" &&
          expr.operator !== "-" &&
          expr.operator !== "+" &&
          expr.operator !== "~" &&
          expr.operator !== "typeof" &&
          expr.operator !== "void"
        ) {
          ok = false;
          return;
        }
        scanExpr(expr.operand);
        return;
      case "binary":
        if (
          !isArithmeticBinary(expr.operator) &&
          expr.operator !== "===" &&
          expr.operator !== "!==" &&
          expr.operator !== "==" &&
          expr.operator !== "!=" &&
          expr.operator !== "&&" &&
          expr.operator !== "||"
        ) {
          ok = false;
          return;
        }
        scanExpr(expr.left);
        scanExpr(expr.right);
        return;
      case "conditional":
        scanExpr(expr.test);
        scanExpr(expr.consequent);
        scanExpr(expr.alternate);
        return;
      case "object": {
        if (expr.properties.length > 4) {
          ok = false;
          return;
        }
        const keys = new Set<string>();
        for (const prop of expr.properties) {
          if (
            prop === undefined ||
            prop.kind === "spread" ||
            prop.computed ||
            prop.accessor !== undefined ||
            prop.prototypeSetter ||
            prop.name === "__proto__" ||
            keys.has(prop.name)
          ) {
            ok = false;
            return;
          }
          keys.add(prop.name);
          scanExpr(prop.value);
        }
        return;
      }
      case "assignment": {
        const target = unwrapGroup(expr.target);
        if (target.kind === "identifier") {
          if (!localNames.has(target.name)) {
            ok = false;
            return;
          }
          scanExpr(expr.value);
          return;
        }
        if (target.kind === "member" && !target.optional && !target.private) {
          scanExpr(target.object);
          scanExpr(expr.value);
          return;
        }
        if (target.kind === "index" && !target.optional) {
          scanExpr(target.object);
          scanExpr(target.index);
          scanExpr(expr.value);
          return;
        }
        ok = false;
        return;
      }
      case "update": {
        const target = unwrapGroup(expr.target);
        if (target.kind === "identifier") {
          if (!localNames.has(target.name)) {
            ok = false;
            return;
          }
          return;
        }
        if (
          target.kind === "member" &&
          !target.optional &&
          !target.private &&
          !isCanonicalIndexKey(target.property)
        ) {
          scanExpr(target.object);
          return;
        }
        ok = false;
        return;
      }
      case "new":
        // Committed `while` loops must be call-free leaf loops (e.g. linked-list
        // traversals) so inlining does not fold multi-call outer loops into callers.
        if (curLoopDepth > 0 || ++callCount > maxCommittedInlineCalls) {
          ok = false;
          return;
        }
        for (const arg of expr.arguments) {
          if (arg === undefined || arg.kind === "spread") {
            ok = false;
            return;
          }
          scanExpr(arg);
        }
        scanExpr(expr.callee);
        return;
      case "call": {
        if (
          expr.optional ||
          curLoopDepth > 0 ||
          ++callCount > maxCommittedInlineCalls
        ) {
          ok = false;
          return;
        }
        for (const arg of expr.arguments) {
          if (arg === undefined || arg.kind === "spread") {
            ok = false;
            return;
          }
          scanExpr(arg);
        }
        scanExpr(expr.callee);
        return;
      }
      default:
        ok = false;
        return;
    }
  }

  function scanStmt(stmt: Statement, loopDepth: number): void {
    if (!ok) return;
    nodeCount++;
    if (nodeCount > maxCommittedInlineNodes) {
      ok = false;
      return;
    }
    switch (stmt.kind) {
      case "empty":
        return;
      case "block":
        for (const child of stmt.statements) {
          if (child !== undefined) scanStmt(child, loopDepth);
          if (!ok) return;
        }
        return;
      case "variable":
        for (const decl of stmt.declarations) {
          if (decl === undefined) continue;
          if (decl.initializer !== undefined) scanExpr(decl.initializer);
        }
        return;
      case "expression":
        scanExpr(stmt.expression);
        return;
      case "return":
        if (stmt.expression !== undefined) scanExpr(stmt.expression);
        return;
      case "throw":
        scanExpr(stmt.expression);
        return;
      case "if":
        scanExpr(stmt.test);
        scanStmt(stmt.consequent, loopDepth);
        if (stmt.alternate !== undefined) scanStmt(stmt.alternate, loopDepth);
        return;
      case "while":
        curLoopDepth++;
        scanExpr(stmt.test);
        scanStmt(stmt.body, loopDepth + 1);
        curLoopDepth--;
        return;
      case "break":
      case "continue":
        if (loopDepth <= 0 || stmt.label !== undefined) ok = false;
        return;
      case "switch":
        if (stmt.clauses.length > 10) {
          ok = false;
          return;
        }
        scanExpr(stmt.expression);
        for (const clause of stmt.clauses) {
          if (clause === undefined || !isSimpleSwitchCase(clause)) {
            ok = false;
            return;
          }
          const ret = clause.statements[0];
          if (ret !== undefined) scanStmt(ret, loopDepth);
        }
        return;
      default:
        ok = false;
        return;
    }
  }

  scanStmt(body, 0);
  if (!ok) return fail;
  const freeIdentifiers: string[] = [];
  for (const name of freeSet) freeIdentifiers.push(name);
  return {
    ok: true,
    usesThis,
    hasMutation: true,
    nodeCount,
    freeIdentifiers,
  };
}

function cloneStringSet(source: ReadonlySet<string>): Set<string> {
  const copy = new Set<string>();
  for (const item of source) copy.add(item);
  return copy;
}

interface ConstructorAnalysis {
  readonly ok: boolean;
  readonly setupStatements: readonly Statement[];
  readonly fields: readonly ConstructorFieldInit[];
  readonly nodeCount: number;
  readonly freeIdentifiers: readonly string[];
}

function stmtContainsReturnOrThrow(stmt: Statement | undefined): boolean {
  if (stmt === undefined) return false;
  switch (stmt.kind) {
    case "return":
    case "throw":
      return true;
    case "block":
      for (const child of stmt.statements) {
        if (stmtContainsReturnOrThrow(child)) return true;
      }
      return false;
    case "if":
      return (
        stmtContainsReturnOrThrow(stmt.consequent) ||
        stmtContainsReturnOrThrow(stmt.alternate)
      );
    case "switch":
      for (const clause of stmt.clauses) {
        if (clause === undefined) continue;
        for (const child of clause.statements) {
          if (stmtContainsReturnOrThrow(child)) return true;
        }
      }
      return false;
    case "while":
    case "do-while":
    case "for":
    case "for-in":
    case "for-of":
    case "for-in-assignment":
    case "for-of-assignment":
    case "label":
    case "with":
      return stmtContainsReturnOrThrow(stmt.body);
    case "try":
      return (
        stmtContainsReturnOrThrow(stmt.body) ||
        (stmt.handler !== undefined &&
          stmtContainsReturnOrThrow(stmt.handler.body)) ||
        stmtContainsReturnOrThrow(stmt.finalizer)
      );
    default:
      return false;
  }
}

function analyzeConstructorBody(
  body: BlockStatement,
  paramNames: readonly string[],
  enclosingLocals: ReadonlySet<string>,
  allowEmpty: boolean = false,
): ConstructorAnalysis {
  const fail: ConstructorAnalysis = {
    ok: false,
    setupStatements: [],
    fields: [],
    nodeCount: 0,
    freeIdentifiers: [],
  };
  if (body.statements.length === 0) {
    if (!allowEmpty) return fail;
    return {
      ok: true,
      setupStatements: [],
      fields: [],
      nodeCount: 1,
      freeIdentifiers: [],
    };
  }
  if (body.statements.length > maxInlineStatements) return fail;
  const setupStatements: Statement[] = [];
  const fields: ConstructorFieldInit[] = [];
  const seenKeys = new Set<string>();
  let inFields: boolean = false;
  function singleThisAssign(
    stmt: Statement | undefined,
  ): ConstructorFieldInit | undefined {
    if (stmt === undefined) return undefined;
    let inner: Statement = stmt;
    if (inner.kind === "block") {
      if (inner.statements.length !== 1) return undefined;
      const only = inner.statements[0];
      if (only === undefined) return undefined;
      inner = only;
    }
    if (inner.kind !== "expression") return undefined;
    const expr = unwrapGroup(inner.expression);
    if (expr.kind !== "assignment") return undefined;
    const target = unwrapGroup(expr.target);
    if (
      target.kind === "member" &&
      !target.optional &&
      !target.private &&
      unwrapGroup(target.object).kind === "this"
    ) {
      return { key: target.property, value: expr.value };
    }
    return undefined;
  }

  for (const stmt of body.statements) {
    if (stmt === undefined) return fail;
    const direct = singleThisAssign(stmt);
    if (direct !== undefined) {
      if (isCanonicalIndexKey(direct.key) || seenKeys.has(direct.key))
        return fail;
      inFields = true;
      seenKeys.add(direct.key);
      fields.push(direct);
      continue;
    }
    if (stmt.kind === "if" && stmt.alternate !== undefined) {
      const cons = singleThisAssign(stmt.consequent);
      const alt = singleThisAssign(stmt.alternate);
      if (
        cons !== undefined &&
        alt !== undefined &&
        cons.key === alt.key &&
        !isCanonicalIndexKey(cons.key) &&
        !seenKeys.has(cons.key)
      ) {
        inFields = true;
        seenKeys.add(cons.key);
        fields.push({
          key: cons.key,
          value: {
            ...atSpan(stmt),
            kind: "conditional",
            test: stmt.test,
            consequent: cons.value,
            alternate: alt.value,
          },
        });
        continue;
      }
    }
    if (inFields) return fail;
    setupStatements.push(stmt);
  }
  if ((!allowEmpty && fields.length === 0) || fields.length > 8) return fail;
  // Build a synthetic pure body containing the setup statements and field value
  // expressions (evaluated into dummy variable declarations) and reuse analyzeBody!
  const synthetic: Statement[] = [];
  for (const stmt of setupStatements) {
    if (stmtContainsReturnOrThrow(stmt)) return fail;
    synthetic.push(stmt);
  }
  for (let i: number = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field === undefined) return fail;
    synthetic.push({
      ...atSpan(field.value),
      kind: "expression",
      expression: field.value,
    });
  }
  const analysis = analyzeBody(
    blockOf(synthetic, body),
    paramNames,
    enclosingLocals,
  );
  if (!analysis.ok || analysis.usesThis || analysis.hasMutation) return fail;
  return {
    ok: true,
    setupStatements,
    fields,
    nodeCount: analysis.nodeCount,
    freeIdentifiers: analysis.freeIdentifiers,
  };
}

function prototypeOwnerName(expr: Expression): string | undefined {
  const obj = unwrapGroup(expr);
  if (
    obj.kind !== "member" ||
    obj.optional ||
    obj.private ||
    obj.property !== "prototype"
  )
    return undefined;
  const owner = unwrapGroup(obj.object);
  if (owner.kind === "identifier") return owner.name;
  if (owner.kind === "member" && !owner.optional && !owner.private)
    return owner.property;
  return undefined;
}

export function selectMethodCandidates(
  plan: InlineCandidatePlan,
  target: Expression,
  enclosingFunctionStart: number,
  argCount: number = -1,
): readonly InlineCandidate[] | undefined {
  const raw = unwrapGroup(target);
  if (raw.kind === "member" && !raw.optional && !raw.private) {
    const owner = prototypeOwnerName(raw.object);
    if (owner !== undefined) {
      const qualified = plan.byQualifiedProperty.get(
        owner + "." + raw.property,
      );
      if (qualified !== undefined && qualified.length > 0) return qualified;
    }
    const globalList = plan.byProperty.get(raw.property);
    if (globalList !== undefined && globalList.length > 0) {
      if (argCount >= 0 && globalList.length > 1) {
        let hasNonTiny: boolean = false;
        let hasMixedArity: boolean = false;
        const firstArity = globalList[0]?.parameters.length ?? -1;
        for (const cand of globalList) {
          if (cand.committed || cand.nodeCount > maxTinyCandidateNodes)
            hasNonTiny = true;
          if (cand.parameters.length !== firstArity) hasMixedArity = true;
        }
        if (hasNonTiny && hasMixedArity) {
          const exact: InlineCandidate[] = [];
          for (const cand of globalList) {
            if (cand.parameters.length === argCount) exact.push(cand);
          }
          if (exact.length > 0) return exact;
        }
      }
      return globalList;
    }
    if (argCount >= 0) {
      const arityList = plan.byPropertyArity.get(
        raw.property + "#" + String(argCount),
      );
      if (arityList !== undefined && arityList.length > 0) return arityList;
    }
    if (enclosingFunctionStart >= 0) {
      const localList = plan.byLocalProperty.get(
        String(enclosingFunctionStart) + ":" + raw.property,
      );
      if (localList !== undefined && localList.length > 0) return localList;
    }
    return undefined;
  }
  if (raw.kind === "identifier") return plan.byIdentifier.get(raw.name);
  return undefined;
}

export function collectInlineCandidates(
  statements: readonly Statement[],
  moduleStrict: boolean,
  allowCommitted: boolean = true,
): InlineCandidatePlan {
  const bySpan = new Map<number, InlineCandidate>();
  const byIdentifier = new Map<string, InlineCandidate[]>();
  const byProperty = new Map<string, InlineCandidate[]>();
  const byQualifiedProperty = new Map<string, InlineCandidate[]>();
  const byLocalProperty = new Map<string, InlineCandidate[]>();
  const ctorBySpan = new Map<number, ConstructorCandidate>();
  const ctorByIdentifier = new Map<string, ConstructorCandidate[]>();
  const forwardingInitsByName = new Map<string, ConstructorCandidate[]>();
  const methodOwnerBySpan = new Map<number, string>();
  const calledIdentifiers = new Set<string>();
  const calledProperties = new Set<string>();
  const calledQualifiedProperties = new Set<string>();
  const calledLocalProperties = new Set<string>();
  const constructedIdentifiers = new Set<string>();
  const constructedProperties = new Set<string>();
  const topDeclByName = new Map<string, InlineCandidate>();
  let hasForwardingConstructor: boolean = false;

  function addUnique(
    map: Map<string, InlineCandidate[]>,
    key: string,
    candidate: InlineCandidate,
  ): void {
    let list = map.get(key);
    if (list === undefined) {
      list = [];
      map.set(key, list);
    }
    for (const existing of list) {
      if (existing.spanStart === candidate.spanStart) return;
    }
    list.push(candidate);
  }

  function addUniqueCtor(
    map: Map<string, ConstructorCandidate[]>,
    key: string,
    candidate: ConstructorCandidate,
  ): void {
    let list = map.get(key);
    if (list === undefined) {
      list = [];
      map.set(key, list);
    }
    for (const existing of list) {
      if (existing.spanStart === candidate.spanStart) return;
    }
    list.push(candidate);
  }

  function tryRegisterConstructor(
    spanStart: number,
    parameters: readonly Parameter[],
    body: BlockStatement,
    fnStrict: boolean,
    asyncFlag: boolean | undefined,
    generatorFlag: boolean | undefined,
    enclosingLocals: ReadonlySet<string>,
    isForwardingInit: boolean,
    allowEmpty: boolean = false,
  ): ConstructorCandidate | undefined {
    const existing = ctorBySpan.get(spanStart);
    if (existing !== undefined) return existing;
    if (asyncFlag || generatorFlag) return undefined;
    const paramNames = simpleParameterNames(parameters);
    if (paramNames === undefined) return undefined;
    const analysis = analyzeConstructorBody(
      body,
      paramNames,
      enclosingLocals,
      allowEmpty,
    );
    if (!analysis.ok) return undefined;
    const candidate: ConstructorCandidate = {
      spanStart,
      strict: fnStrict,
      parameters: paramNames,
      setupStatements: analysis.setupStatements,
      fields: analysis.fields,
      freeIdentifiers: analysis.freeIdentifiers,
      nodeCount: analysis.nodeCount,
      isForwardingInit,
      slotIndex: -1,
    };
    ctorBySpan.set(spanStart, candidate);
    return candidate;
  }

  function tryRegisterClassConstructor(
    def: ClassDefinition,
    enclosingLocals: ReadonlySet<string>,
  ): ConstructorCandidate | undefined {
    if (def.heritage !== undefined) return undefined;
    const defDecorators = def.decorators;
    if (defDecorators !== undefined && defDecorators.length !== 0)
      return undefined;
    let ctorElement:
      | {
          readonly parameters: readonly Parameter[];
          readonly body: BlockStatement;
          readonly async?: boolean | undefined;
          readonly generator?: boolean | undefined;
        }
      | undefined = undefined;
    for (const el of def.elements) {
      if (el === undefined) return undefined;
      if (el.kind === "static-block" || el.ambient !== undefined) continue;
      const elDecorators = el.decorators;
      if (elDecorators !== undefined && elDecorators.length !== 0)
        return undefined;
      if (!el.static) {
        if (el.kind === "field" || el.private === true) return undefined;
        const elKey = el.key;
        if (
          el.kind === "method" &&
          !el.computed &&
          elKey.kind === "string" &&
          elKey.value === "constructor"
        ) {
          const elBody = el.body;
          if (elBody === undefined) return undefined;
          ctorElement = {
            parameters: el.parameters,
            body: elBody,
            async: el.async,
            generator: el.generator,
          };
        }
      }
    }
    if (ctorElement === undefined) {
      const existing = ctorBySpan.get(def.start);
      if (existing !== undefined) return existing;
      const candidate: ConstructorCandidate = {
        spanStart: def.start,
        strict: true,
        parameters: [],
        setupStatements: [],
        fields: [],
        freeIdentifiers: [],
        nodeCount: 1,
        isForwardingInit: false,
        slotIndex: -1,
      };
      ctorBySpan.set(def.start, candidate);
      return candidate;
    }
    let ctorLocals: ReadonlySet<string> = enclosingLocals;
    const defName = def.name;
    if (defName !== undefined && defName !== "") {
      const copy = cloneStringSet(enclosingLocals);
      copy.add(defName);
      ctorLocals = copy;
    }
    return tryRegisterConstructor(
      def.start,
      ctorElement.parameters,
      ctorElement.body,
      true,
      ctorElement.async,
      ctorElement.generator,
      ctorLocals,
      false,
      true,
    );
  }

  function tryRegisterFunction(
    spanStart: number,
    parameters: readonly Parameter[],
    returnType: TypeNode | undefined,
    body: BlockStatement,
    fnStrict: boolean,
    asyncFlag: boolean | undefined,
    generatorFlag: boolean | undefined,
    enclosingLocals: ReadonlySet<string>,
  ): InlineCandidate | undefined {
    const existing = bySpan.get(spanStart);
    if (existing !== undefined) return existing;
    if (asyncFlag || generatorFlag) return undefined;
    // Like a parameter's, a declared result type is checked by the call.
    if (checksResult(returnType)) return undefined;
    const paramNames = simpleParameterNames(parameters);
    if (paramNames === undefined) return undefined;
    let committed: boolean = false;
    let analysis = analyzeBody(body, paramNames, enclosingLocals);
    if (!analysis.ok) {
      if (!allowCommitted) return undefined;
      analysis = analyzeCommittedBody(body, paramNames, enclosingLocals);
      if (!analysis.ok) return undefined;
      committed = true;
    }
    const candidate: InlineCandidate = {
      spanStart,
      strict: fnStrict,
      parameters: paramNames,
      body,
      usesThis: analysis.usesThis,
      freeIdentifiers: analysis.freeIdentifiers,
      hasMutation: analysis.hasMutation,
      committed,
      nodeCount: analysis.nodeCount,
      slotIndex: -1,
    };
    bySpan.set(spanStart, candidate);
    return candidate;
  }

  function collectLocalDeclsInto(
    stmts: readonly Statement[],
    target: Set<string>,
  ): void {
    function walk(stmt: Statement | undefined): void {
      if (stmt === undefined) return;
      if (stmt.kind === "variable") {
        for (const decl of stmt.declarations) collectBindingNames(decl, target);
      } else if (stmt.kind === "function" || stmt.kind === "class") {
        if (stmt.name !== "") target.add(stmt.name);
      } else if (stmt.kind === "block") {
        for (const child of stmt.statements) walk(child);
      } else if (stmt.kind === "if") {
        walk(stmt.consequent);
        walk(stmt.alternate);
      } else if (stmt.kind === "while" || stmt.kind === "do-while") {
        walk(stmt.body);
      } else if (stmt.kind === "for") {
        walk(stmt.initializer);
        walk(stmt.body);
      } else if (stmt.kind === "for-in" || stmt.kind === "for-of") {
        collectBindingNames(stmt.binding, target);
        walk(stmt.body);
      } else if (stmt.kind === "switch") {
        for (const c of stmt.clauses)
          if (c !== undefined) for (const child of c.statements) walk(child);
      } else if (stmt.kind === "try") {
        walk(stmt.body);
        if (stmt.handler !== undefined) walk(stmt.handler.body);
        if (stmt.finalizer !== undefined) walk(stmt.finalizer);
      } else if (stmt.kind === "label") {
        walk(stmt.body);
      }
    }
    for (const stmt of stmts) walk(stmt);
  }

  function collectCallNamesAndMethods(
    stmts: readonly Statement[],
    strictMode: boolean,
    enclosingLocals: ReadonlySet<string>,
    atTopLevel: boolean,
    enclosingFunctionStart: number,
  ): void {
    function scanClassDefinition(def: ClassDefinition): void {
      const defDecorators = def.decorators;
      if (defDecorators !== undefined) {
        for (const dec of defDecorators) scanExpr(dec);
      }
      scanExpr(def.heritage);
      const classLocals = cloneStringSet(enclosingLocals);
      const defName = def.name;
      if (defName !== undefined && defName !== "") classLocals.add(defName);
      for (const el of def.elements) {
        if (el === undefined) continue;
        if (el.kind === "static-block") {
          const blockLocals = cloneStringSet(classLocals);
          collectLocalDeclsInto(el.body.statements, blockLocals);
          collectCallNamesAndMethods(
            el.body.statements,
            true,
            blockLocals,
            false,
            el.start,
          );
          continue;
        }
        if (el.ambient !== undefined) continue;
        const elDecorators = el.decorators;
        if (elDecorators !== undefined) {
          for (const dec of elDecorators) scanExpr(dec);
        }
        if (el.computed) scanExpr(el.key);
        if (el.kind === "field") {
          scanExpr(el.initializer);
        } else {
          const elBody = el.body;
          if (elBody !== undefined) {
            if (
              el.kind === "method" &&
              !el.static &&
              !el.computed &&
              !el.private &&
              (el.decorators === undefined || el.decorators.length === 0)
            ) {
              const elKey = el.key;
              if (elKey.kind === "string" && elKey.value !== "constructor") {
                if (defName !== undefined && defName !== "")
                  methodOwnerBySpan.set(el.start, defName);
                const cand = tryRegisterFunction(
                  el.start,
                  el.parameters,
                  el.returnType,
                  elBody,
                  true,
                  el.async,
                  el.generator,
                  classLocals,
                );
                if (cand !== undefined) {
                  addUnique(byProperty, elKey.value, cand);
                  if (defName !== undefined && defName !== "")
                    addUnique(
                      byQualifiedProperty,
                      defName + "." + elKey.value,
                      cand,
                    );
                }
              }
            }
            const nextLocals = cloneStringSet(classLocals);
            for (const p of el.parameters) {
              if (p === undefined) continue;
              if (p.kind === "pattern-parameter")
                collectBindingNames(p.pattern, nextLocals);
              else nextLocals.add(p.name);
            }
            collectLocalDeclsInto(elBody.statements, nextLocals);
            collectCallNamesAndMethods(
              elBody.statements,
              true,
              nextLocals,
              false,
              el.start,
            );
          }
        }
      }
    }

    function scanExpr(expr: Expression | undefined): void {
      if (expr === undefined) return;
      switch (expr.kind) {
        case "group":
          scanExpr(expr.expression);
          return;
        case "call": {
          const callee = unwrapGroup(expr.callee);
          if (callee.kind === "identifier") calledIdentifiers.add(callee.name);
          else if (
            callee.kind === "member" &&
            !callee.optional &&
            !callee.private
          ) {
            calledProperties.add(callee.property);
            const owner = prototypeOwnerName(callee.object);
            if (owner !== undefined)
              calledQualifiedProperties.add(owner + "." + callee.property);
            if (enclosingFunctionStart >= 0)
              calledLocalProperties.add(
                String(enclosingFunctionStart) + ":" + callee.property,
              );
          }
          scanExpr(expr.callee);
          for (const arg of expr.arguments) scanExpr(arg);
          return;
        }
        case "new": {
          const callee = unwrapGroup(expr.callee);
          if (callee.kind === "identifier")
            constructedIdentifiers.add(callee.name);
          else if (
            callee.kind === "member" &&
            !callee.optional &&
            !callee.private
          )
            constructedProperties.add(callee.property);
          scanExpr(expr.callee);
          for (const arg of expr.arguments) scanExpr(arg);
          return;
        }
        case "assignment": {
          const target = unwrapGroup(expr.target);
          const rhs = unwrapGroup(expr.value);
          if (
            atTopLevel &&
            target.kind === "member" &&
            !target.optional &&
            !target.private
          ) {
            const protoOwner = prototypeOwnerName(target.object);
            if (rhs.kind === "function-expression") {
              if (protoOwner !== undefined)
                methodOwnerBySpan.set(rhs.start, protoOwner);
              const cand = tryRegisterFunction(
                rhs.start,
                rhs.parameters,
                rhs.returnType,
                rhs.body,
                rhs.strict ?? strictMode,
                rhs.async,
                rhs.generator,
                enclosingLocals,
              );
              if (cand !== undefined) {
                addUnique(byProperty, target.property, cand);
                if (protoOwner !== undefined)
                  addUnique(
                    byQualifiedProperty,
                    protoOwner + "." + target.property,
                    cand,
                  );
              }
            } else if (rhs.kind === "identifier") {
              const decl = topDeclByName.get(rhs.name);
              if (decl !== undefined) {
                if (protoOwner !== undefined)
                  methodOwnerBySpan.set(decl.spanStart, protoOwner);
                addUnique(byProperty, target.property, decl);
                if (protoOwner !== undefined)
                  addUnique(
                    byQualifiedProperty,
                    protoOwner + "." + target.property,
                    decl,
                  );
              }
            } else if (
              target.property === "prototype" &&
              rhs.kind === "object"
            ) {
              const ownerObj = unwrapGroup(target.object);
              const ownerName =
                ownerObj.kind === "identifier"
                  ? ownerObj.name
                  : ownerObj.kind === "member" &&
                      !ownerObj.optional &&
                      !ownerObj.private
                    ? ownerObj.property
                    : undefined;
              if (ownerName !== undefined) {
                for (const prop of rhs.properties) {
                  if (
                    prop !== undefined &&
                    prop.kind !== "spread" &&
                    !prop.computed &&
                    prop.accessor === undefined &&
                    !prop.prototypeSetter
                  ) {
                    const val = unwrapGroup(prop.value);
                    if (val.kind === "function-expression") {
                      if (prop.name === "initialize") {
                        const ctor = tryRegisterConstructor(
                          val.start,
                          val.parameters,
                          val.body,
                          val.strict ?? strictMode,
                          val.async,
                          val.generator,
                          enclosingLocals,
                          true,
                        );
                        if (ctor !== undefined)
                          addUniqueCtor(forwardingInitsByName, ownerName, ctor);
                      } else {
                        methodOwnerBySpan.set(val.start, ownerName);
                        const cand = tryRegisterFunction(
                          val.start,
                          val.parameters,
                          val.returnType,
                          val.body,
                          val.strict ?? strictMode,
                          val.async,
                          val.generator,
                          enclosingLocals,
                        );
                        if (cand !== undefined)
                          addUnique(
                            byQualifiedProperty,
                            ownerName + "." + prop.name,
                            cand,
                          );
                      }
                    }
                  }
                }
              }
            }
          }
          scanExpr(expr.target);
          scanExpr(expr.value);
          return;
        }
        case "object": {
          for (const prop of expr.properties) {
            if (prop === undefined) continue;
            if (prop.kind === "spread") {
              scanExpr(prop.value);
              continue;
            }
            if (
              !prop.computed &&
              prop.accessor === undefined &&
              !prop.prototypeSetter
            ) {
              const val = unwrapGroup(prop.value);
              if (val.kind === "function-expression") {
                const cand = tryRegisterFunction(
                  val.start,
                  val.parameters,
                  val.returnType,
                  val.body,
                  val.strict ?? strictMode,
                  val.async,
                  val.generator,
                  enclosingLocals,
                );
                if (cand !== undefined) {
                  addUnique(byProperty, prop.name, cand);
                  if (enclosingFunctionStart >= 0)
                    addUnique(
                      byLocalProperty,
                      String(enclosingFunctionStart) + ":" + prop.name,
                      cand,
                    );
                }
              } else if (val.kind === "identifier") {
                const decl = topDeclByName.get(val.name);
                if (decl !== undefined && !enclosingLocals.has(val.name)) {
                  addUnique(byProperty, prop.name, decl);
                  if (enclosingFunctionStart >= 0)
                    addUnique(
                      byLocalProperty,
                      String(enclosingFunctionStart) + ":" + prop.name,
                      decl,
                    );
                }
              }
            }
            scanExpr(prop.keyExpression);
            scanExpr(prop.value);
          }
          return;
        }
        case "array":
          for (const item of expr.elements) scanExpr(item);
          return;
        case "spread":
          scanExpr(expr.value);
          return;
        case "member":
          scanExpr(expr.object);
          return;
        case "index":
          scanExpr(expr.object);
          scanExpr(expr.index);
          return;
        case "unary":
          scanExpr(expr.operand);
          return;
        case "binary":
          scanExpr(expr.left);
          scanExpr(expr.right);
          return;
        case "compound":
          scanExpr(expr.target);
          scanExpr(expr.value);
          return;
        case "update":
          scanExpr(expr.target);
          return;
        case "conditional":
          scanExpr(expr.test);
          scanExpr(expr.consequent);
          scanExpr(expr.alternate);
          return;
        case "function-expression": {
          if (
            !expr.async &&
            !expr.generator &&
            isForwardingInitializeConstructor(expr.parameters, expr.body)
          )
            hasForwardingConstructor = true;
          const nextLocals = cloneStringSet(enclosingLocals);
          if (expr.name !== undefined) nextLocals.add(expr.name);
          for (const p of expr.parameters) {
            if (p === undefined) continue;
            if (p.kind === "pattern-parameter")
              collectBindingNames(p.pattern, nextLocals);
            else nextLocals.add(p.name);
          }
          collectLocalDeclsInto(expr.body.statements, nextLocals);
          collectCallNamesAndMethods(
            expr.body.statements,
            expr.strict ?? strictMode,
            nextLocals,
            false,
            expr.start,
          );
          return;
        }
        case "arrow": {
          const nextLocals = cloneStringSet(enclosingLocals);
          for (const p of expr.parameters) {
            if (p === undefined) continue;
            if (p.kind === "pattern-parameter")
              collectBindingNames(p.pattern, nextLocals);
            else nextLocals.add(p.name);
          }
          const arrowBody = expr.body;
          if (arrowBody.kind === "block") {
            collectLocalDeclsInto(arrowBody.statements, nextLocals);
            collectCallNamesAndMethods(
              arrowBody.statements,
              expr.strict ?? strictMode,
              nextLocals,
              false,
              expr.start,
            );
          } else {
            scanExpr(arrowBody);
          }
          return;
        }
        case "class-expression":
          scanClassDefinition(expr.definition);
          return;
        case "await":
          scanExpr(expr.expression);
          return;
        case "yield":
          scanExpr(expr.expression);
          return;
        case "template-expression":
          for (const part of expr.substitutions) scanExpr(part);
          return;
        case "tagged-template":
          scanExpr(expr.tag);
          for (const part of expr.template.substitutions) scanExpr(part);
          return;
        case "satisfies":
          scanExpr(expr.expression);
          return;
        default:
          return;
      }
    }

    function scanStmt(stmt: Statement | undefined): void {
      if (stmt === undefined) return;
      switch (stmt.kind) {
        case "expression":
          scanExpr(stmt.expression);
          return;
        case "return":
          scanExpr(stmt.expression);
          return;
        case "throw":
          scanExpr(stmt.expression);
          return;
        case "block":
          for (const child of stmt.statements) scanStmt(child);
          return;
        case "variable":
          for (const decl of stmt.declarations)
            if (decl !== undefined) scanExpr(decl.initializer);
          return;
        case "if":
          scanExpr(stmt.test);
          scanStmt(stmt.consequent);
          scanStmt(stmt.alternate);
          return;
        case "while":
        case "do-while":
          scanExpr(stmt.test);
          scanStmt(stmt.body);
          return;
        case "for":
          scanStmt(stmt.initializer);
          scanExpr(stmt.test);
          scanExpr(stmt.update);
          scanStmt(stmt.body);
          return;
        case "for-in":
        case "for-of":
          scanExpr(stmt.iterable);
          scanStmt(stmt.body);
          return;
        case "for-in-assignment":
        case "for-of-assignment":
          scanExpr(stmt.target);
          scanExpr(stmt.iterable);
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
        case "try":
          scanStmt(stmt.body);
          if (stmt.handler !== undefined) scanStmt(stmt.handler.body);
          if (stmt.finalizer !== undefined) scanStmt(stmt.finalizer);
          return;
        case "label":
          scanStmt(stmt.body);
          return;
        case "with":
          scanExpr(stmt.object);
          scanStmt(stmt.body);
          return;
        case "function": {
          const fnBody = stmt.body;
          if (fnBody.kind !== "block") return;
          const nextLocals = cloneStringSet(enclosingLocals);
          for (const p of stmt.parameters) {
            if (p === undefined) continue;
            if (p.kind === "pattern-parameter")
              collectBindingNames(p.pattern, nextLocals);
            else nextLocals.add(p.name);
          }
          collectLocalDeclsInto(fnBody.statements, nextLocals);
          collectCallNamesAndMethods(
            fnBody.statements,
            stmt.strict ?? strictMode,
            nextLocals,
            false,
            stmt.start,
          );
          return;
        }
        case "class":
          scanClassDefinition(stmt.definition);
          return;
        case "export-default":
          scanExpr(stmt.value);
          return;
        default:
          return;
      }
    }

    for (const stmt of stmts) scanStmt(stmt);
  }

  // Pass 1: register top-level function and base class declarations so call/new
  // sites and property aliases can find them.
  const emptyLocals = new Set<string>();
  const topDeclCounts = new Map<string, number>();
  for (const stmt of statements) {
    if (stmt === undefined) continue;
    if (stmt.kind === "function" || stmt.kind === "class") {
      topDeclCounts.set(stmt.name, (topDeclCounts.get(stmt.name) ?? 0) + 1);
    } else if (stmt.kind === "variable") {
      for (const decl of stmt.declarations) {
        if (
          decl !== undefined &&
          decl.kind !== "object-binding" &&
          decl.kind !== "array-binding"
        ) {
          topDeclCounts.set(decl.name, (topDeclCounts.get(decl.name) ?? 0) + 1);
        }
      }
    }
  }
  for (const stmt of statements) {
    if (stmt === undefined) continue;
    if (stmt.kind === "function" && topDeclCounts.get(stmt.name) === 1) {
      const fnBody = stmt.body;
      if (fnBody.kind !== "block") continue;
      const cand = tryRegisterFunction(
        stmt.start,
        stmt.parameters,
        stmt.returnType,
        fnBody,
        stmt.strict ?? moduleStrict,
        stmt.async,
        stmt.generator,
        emptyLocals,
      );
      if (cand !== undefined) {
        topDeclByName.set(stmt.name, cand);
        addUnique(byIdentifier, stmt.name, cand);
      }
      const ctorCand = tryRegisterConstructor(
        stmt.start,
        stmt.parameters,
        fnBody,
        stmt.strict ?? moduleStrict,
        stmt.async,
        stmt.generator,
        emptyLocals,
        false,
        true,
      );
      if (ctorCand !== undefined) {
        addUniqueCtor(ctorByIdentifier, stmt.name, ctorCand);
      }
    } else if (stmt.kind === "class" && topDeclCounts.get(stmt.name) === 1) {
      const ctorCand = tryRegisterClassConstructor(
        stmt.definition,
        emptyLocals,
      );
      if (ctorCand !== undefined) {
        addUniqueCtor(ctorByIdentifier, stmt.name, ctorCand);
      }
    } else if (stmt.kind === "variable") {
      for (const decl of stmt.declarations) {
        if (
          decl === undefined ||
          decl.kind === "object-binding" ||
          decl.kind === "array-binding" ||
          topDeclCounts.get(decl.name) !== 1
        )
          continue;
        const declInit = decl.initializer;
        if (declInit === undefined) continue;
        const init = unwrapGroup(declInit);
        if (init.kind === "class-expression") {
          const ctorCand = tryRegisterClassConstructor(
            init.definition,
            emptyLocals,
          );
          if (ctorCand !== undefined) {
            addUniqueCtor(ctorByIdentifier, decl.name, ctorCand);
          }
        }
      }
    }
  }

  // Pass 2: collect all called names and prototype/object-literal methods.
  collectCallNamesAndMethods(statements, moduleStrict, emptyLocals, true, -1);

  // Assign $fc slot indices ONLY to candidates that are actually selectable at a call/new site!
  const activeBySpan = new Map<number, InlineCandidate>();
  const activeByIdentifier = new Map<string, readonly InlineCandidate[]>();
  const activeByProperty = new Map<string, readonly InlineCandidate[]>();
  const activeByQualifiedProperty = new Map<
    string,
    readonly InlineCandidate[]
  >();
  const activeByPropertyArity = new Map<string, readonly InlineCandidate[]>();
  const activeByLocalProperty = new Map<string, readonly InlineCandidate[]>();
  const activeCtorBySpan = new Map<number, ConstructorCandidate>();
  const activeCtorByIdentifier = new Map<
    string,
    readonly ConstructorCandidate[]
  >();
  const activeForwardingInitsByName = new Map<
    string,
    readonly ConstructorCandidate[]
  >();
  let slotCount: number = 0;

  function activateList(
    source: Map<string, InlineCandidate[]>,
    called: Set<string>,
    dest: Map<string, readonly InlineCandidate[]>,
    maxPerSite: number = maxCandidatesPerSite,
    arityDest?: Map<string, readonly InlineCandidate[]>,
  ): void {
    for (const [name, list] of source) {
      if (!called.has(name)) continue;
      if (list.length === 0) continue;
      if (list.length > maxPerSite) {
        let allTiny: boolean = list.length <= maxTinyCandidatesPerSite;
        if (allTiny) {
          for (const cand of list) {
            if (cand.nodeCount > maxTinyCandidateNodes) {
              allTiny = false;
              break;
            }
          }
        }
        if (allTiny) {
          for (const cand of list) {
            if (cand.slotIndex < 0) {
              cand.slotIndex = slotCount;
              slotCount++;
              activeBySpan.set(cand.spanStart, cand);
            }
          }
          dest.set(name, list);
          continue;
        }
        if (arityDest === undefined) continue;
        const groups = new Map<number, InlineCandidate[]>();
        for (const cand of list) {
          const arity = cand.parameters.length;
          let group = groups.get(arity);
          if (group === undefined) {
            group = [];
            groups.set(arity, group);
          }
          group.push(cand);
        }
        for (const [arity, group] of groups) {
          if (group.length === 0 || group.length > maxPerSite) continue;
          for (const cand of group) {
            if (cand.slotIndex < 0) {
              cand.slotIndex = slotCount;
              slotCount++;
              activeBySpan.set(cand.spanStart, cand);
            }
          }
          arityDest.set(name + "#" + String(arity), group);
        }
        continue;
      }
      for (const cand of list) {
        if (cand.slotIndex < 0) {
          cand.slotIndex = slotCount;
          slotCount++;
          activeBySpan.set(cand.spanStart, cand);
        }
      }
      dest.set(name, list);
    }
  }

  function activateCtorList(
    source: Map<string, ConstructorCandidate[]>,
    constructedA: Set<string>,
    constructedB: Set<string> | undefined,
    dest: Map<string, readonly ConstructorCandidate[]>,
  ): void {
    for (const [name, list] of source) {
      if (
        !constructedA.has(name) &&
        (constructedB === undefined || !constructedB.has(name))
      )
        continue;
      if (list.length === 0 || list.length > 2) continue;
      for (const cand of list) {
        if (cand.slotIndex < 0) {
          const existingFn = activeBySpan.get(cand.spanStart);
          if (existingFn !== undefined && existingFn.slotIndex >= 0) {
            cand.slotIndex = existingFn.slotIndex;
          } else {
            cand.slotIndex = slotCount;
            slotCount++;
          }
          activeCtorBySpan.set(cand.spanStart, cand);
        }
      }
      dest.set(name, list);
    }
  }

  activateList(byIdentifier, calledIdentifiers, activeByIdentifier);
  activateList(
    byProperty,
    calledProperties,
    activeByProperty,
    maxCandidatesPerSite,
    activeByPropertyArity,
  );
  activateList(
    byQualifiedProperty,
    calledQualifiedProperties,
    activeByQualifiedProperty,
    2,
  );
  activateList(byLocalProperty, calledLocalProperties, activeByLocalProperty);
  activateCtorList(
    ctorByIdentifier,
    constructedIdentifiers,
    undefined,
    activeCtorByIdentifier,
  );
  if (hasForwardingConstructor) {
    activateCtorList(
      forwardingInitsByName,
      constructedProperties,
      constructedIdentifiers,
      activeForwardingInitsByName,
    );
  }

  const topFuncBodies = new Map<string, BlockStatement>();
  const inheritsParent = new Map<string, string>();
  for (const stmt of statements) {
    if (
      stmt !== undefined &&
      stmt.kind === "function" &&
      topDeclCounts.get(stmt.name) === 1
    ) {
      const fnBody = stmt.body;
      if (fnBody.kind === "block") topFuncBodies.set(stmt.name, fnBody);
    } else if (stmt !== undefined && stmt.kind === "expression") {
      const e = unwrapGroup(stmt.expression);
      if (e.kind === "call" && e.arguments.length === 1) {
        const rawArg0 = e.arguments[0];
        if (rawArg0 !== undefined) {
          const c = unwrapGroup(e.callee);
          const arg0 = unwrapGroup(rawArg0);
          if (
            c.kind === "member" &&
            !c.optional &&
            !c.private &&
            c.property === "inheritsFrom" &&
            arg0.kind === "identifier"
          ) {
            const sub = unwrapGroup(c.object);
            if (sub.kind === "identifier")
              inheritsParent.set(sub.name, arg0.name);
          }
        }
      }
    }
  }
  const resolvedCtorKeys = new Map<string, readonly string[]>();
  function resolveCtorKeys(
    ctorName: string,
    visiting: Set<string>,
  ): readonly string[] | undefined {
    const cached = resolvedCtorKeys.get(ctorName);
    if (cached !== undefined) return cached;
    if (visiting.has(ctorName)) return undefined;
    const direct = ctorByIdentifier.get(ctorName);
    const directFirst =
      direct !== undefined && direct.length === 1 ? direct[0] : undefined;
    if (directFirst !== undefined) {
      const flds = directFirst.fields;
      if (flds.length > 0 && flds.length <= 8) {
        const ks: string[] = [];
        for (const f of flds) if (f !== undefined) ks.push(f.key);
        if (ks.length === flds.length) {
          resolvedCtorKeys.set(ctorName, ks);
          return ks;
        }
      }
    }
    const forwarding = forwardingInitsByName.get(ctorName);
    const forwardingFirst =
      forwarding !== undefined && forwarding.length === 1
        ? forwarding[0]
        : undefined;
    if (forwardingFirst !== undefined) {
      const flds = forwardingFirst.fields;
      if (flds.length > 0 && flds.length <= 8) {
        const ks: string[] = [];
        for (const f of flds) if (f !== undefined) ks.push(f.key);
        if (ks.length === flds.length) {
          resolvedCtorKeys.set(ctorName, ks);
          return ks;
        }
      }
    }
    const body = topFuncBodies.get(ctorName);
    if (body === undefined) return undefined;
    visiting.add(ctorName);
    const keys: string[] = [];
    const seen = new Set<string>();
    function addKey(k: string): void {
      if (
        k === "length" ||
        k === "prototype" ||
        k === "__proto__" ||
        k === "constructor" ||
        isCanonicalIndexKey(k) ||
        seen.has(k)
      )
        return;
      seen.add(k);
      keys.push(k);
    }
    for (const s of body.statements) {
      if (s === undefined || s.kind !== "expression") continue;
      const e = unwrapGroup(s.expression);
      if (e.kind === "assignment") {
        const t = unwrapGroup(e.target);
        if (
          t.kind === "member" &&
          !t.optional &&
          !t.private &&
          unwrapGroup(t.object).kind === "this"
        ) {
          addKey(t.property);
        }
      } else if (e.kind === "call" && e.arguments.length >= 1) {
        const firstArg = e.arguments[0];
        if (firstArg === undefined || unwrapGroup(firstArg).kind !== "this")
          continue;
        const c = unwrapGroup(e.callee);
        if (
          c.kind === "member" &&
          !c.optional &&
          !c.private &&
          c.property === "call"
        ) {
          const recv = unwrapGroup(c.object);
          let superName: string | undefined = undefined;
          if (recv.kind === "identifier") {
            superName = recv.name;
          } else if (
            recv.kind === "member" &&
            !recv.optional &&
            !recv.private &&
            recv.property === "superConstructor"
          ) {
            const owner = unwrapGroup(recv.object);
            if (owner.kind === "identifier" && owner.name === ctorName) {
              superName = inheritsParent.get(ctorName);
            }
          }
          if (superName !== undefined) {
            const parentKeys = resolveCtorKeys(superName, visiting);
            if (parentKeys === undefined) {
              visiting.delete(ctorName);
              return undefined;
            }
            for (const pk of parentKeys) if (pk !== undefined) addKey(pk);
          }
        }
      }
    }
    visiting.delete(ctorName);
    if (keys.length === 0 || keys.length > 8) return undefined;
    resolvedCtorKeys.set(ctorName, keys);
    return keys;
  }
  const inconsistentOwners = new Set<string>();
  for (const [subName, parentName] of inheritsParent) {
    const subKeys = resolveCtorKeys(subName, new Set<string>());
    let cur: string | undefined = parentName;
    const walked = new Set<string>();
    while (cur !== undefined && !walked.has(cur)) {
      walked.add(cur);
      const pKeys = resolveCtorKeys(cur, new Set<string>());
      if (subKeys === undefined || pKeys === undefined) {
        inconsistentOwners.add(cur);
      } else {
        for (let i = 0; i < pKeys.length; i++) {
          if (subKeys[i] !== pKeys[i]) {
            inconsistentOwners.add(cur);
            break;
          }
        }
      }
      cur = inheritsParent.get(cur);
    }
  }
  const methodOwnerKeysBySpan = new Map<number, readonly string[]>();
  for (const [fnStart, ownerName] of methodOwnerBySpan) {
    if (inconsistentOwners.has(ownerName)) continue;
    const keys = resolveCtorKeys(ownerName, new Set<string>());
    if (keys !== undefined && keys.length > 0 && keys.length <= 8) {
      methodOwnerKeysBySpan.set(fnStart, keys);
    }
  }
  const uniqueCtorKeysByKeySet = new Map<string, readonly string[]>();
  const keySetAmbiguous = new Set<string>();
  const uniqueCtorKeysByKeySubset = new Map<string, readonly string[]>();
  const keySubsetAmbiguous = new Set<string>();
  function recordSubsetPrefix(
    subsetKey: string,
    prefix: readonly string[],
  ): void {
    if (keySubsetAmbiguous.has(subsetKey)) return;
    const prev = uniqueCtorKeysByKeySubset.get(subsetKey);
    if (prev !== undefined) {
      let same = prev.length === prefix.length;
      for (let i = 0; same && i < prefix.length; i++) {
        if (prev[i] !== prefix[i]) same = false;
      }
      if (!same) {
        uniqueCtorKeysByKeySubset.delete(subsetKey);
        keySubsetAmbiguous.add(subsetKey);
      }
      return;
    }
    uniqueCtorKeysByKeySubset.set(subsetKey, prefix);
  }
  function sortKeyString(items: readonly string[]): string {
    const copy: string[] = [];
    for (const item of items) {
      if (item !== undefined) copy.push(item);
    }
    for (let i = 1; i < copy.length; i++) {
      const cur = copy[i];
      if (cur === undefined) continue;
      let j = i - 1;
      while (j >= 0) {
        const prev = copy[j];
        if (prev === undefined || prev <= cur) break;
        copy[j + 1] = prev;
        j--;
      }
      copy[j + 1] = cur;
    }
    return copy.join("\0");
  }
  function recordKeySet(keys: readonly string[]): void {
    if (keys.length < 2 || keys.length > 8) return;
    if (keys.length >= 3) {
      const sorted = sortKeyString(keys);
      if (!keySetAmbiguous.has(sorted)) {
        const prev = uniqueCtorKeysByKeySet.get(sorted);
        if (prev !== undefined) {
          let same = prev.length === keys.length;
          for (let i = 0; same && i < keys.length; i++) {
            if (prev[i] !== keys[i]) same = false;
          }
          if (!same) {
            uniqueCtorKeysByKeySet.delete(sorted);
            keySetAmbiguous.add(sorted);
          }
        } else {
          uniqueCtorKeysByKeySet.set(sorted, keys);
        }
      }
    }
    // Record all 2-key and 3-key subsets with their exact slot prefix `0..maxIdx`.
    for (let i = 0; i < keys.length; i++) {
      const ki = keys[i];
      if (ki === undefined) continue;
      for (let j = i + 1; j < keys.length; j++) {
        const kj = keys[j];
        if (kj === undefined) continue;
        const prefix2 = keys.slice(0, j + 1);
        recordSubsetPrefix(ki < kj ? ki + "\0" + kj : kj + "\0" + ki, prefix2);
        for (let l = j + 1; l < keys.length; l++) {
          const kl = keys[l];
          if (kl === undefined) continue;
          const prefix3 = keys.slice(0, l + 1);
          const tri = sortKeyString([ki, kj, kl]);
          recordSubsetPrefix(tri, prefix3);
        }
      }
    }
  }
  for (const [ctorName] of topFuncBodies) {
    const ks = resolveCtorKeys(ctorName, new Set<string>());
    if (ks !== undefined) recordKeySet(ks);
  }
  for (const [ctorName] of forwardingInitsByName) {
    const ks = resolveCtorKeys(ctorName, new Set<string>());
    if (ks !== undefined) recordKeySet(ks);
  }

  return {
    bySpan: activeBySpan,
    byIdentifier: activeByIdentifier,
    byProperty: activeByProperty,
    byPropertyArity: activeByPropertyArity,
    byQualifiedProperty: activeByQualifiedProperty,
    byLocalProperty: activeByLocalProperty,
    ctorBySpan: activeCtorBySpan,
    ctorByIdentifier: activeCtorByIdentifier,
    forwardingInitsByName: activeForwardingInitsByName,
    methodOwnerKeysBySpan,
    methodOwnerBySpan,
    inheritsParent,
    uniqueCtorKeysByKeySet,
    uniqueCtorKeysByKeySubset,
    hasForwardingConstructor,
    allowCommitted,
    slotCount,
  };
}

interface ForwardedEntry {
  readonly baseKey: string;
  readonly value: Expression;
}

interface PendingStore {
  readonly guardVar: string | undefined;
  readonly objVar: string;
  readonly valVar: string;
  readonly cache: Expression;
  readonly span: Span;
  readonly directObjVar?: string;
  readonly directSlotsVar?: string;
  readonly directKeyIndex?: number;
  readonly directExactOrder?: boolean;
}

interface InlineShapeGroup {
  readonly keys: readonly string[];
  readonly writtenMask: number;
  readonly targetExpr: Expression;
  readonly siteExpr: Expression;
  readonly objVar: string;
  readonly slotsVar: string;
  readonly shapeVar: string;
  readonly narrowed: boolean;
  readonly exactOrder: boolean;
}

interface InlineShapeAccessAcc {
  readonly keyCounts: Map<string, number>;
  readonly writtenKeys: Set<string>;
  readonly firstWriteKeys: Set<string>;
  readCount: number;
  writeCount: number;
  totalAccesses: number;
  readonly isThis: boolean;
  readonly paramName: string;
}

function collectInlineShapeGroupCandidates(
  body: Statement,
  allowThis: boolean,
  paramSet: ReadonlySet<string>,
  committed: boolean,
  thisExactKeys: readonly string[] | undefined,
): InlineShapeAccessAcc[] {
  const inlStats = new Map<string, InlineShapeAccessAcc>();
  const reassignedParams = new Set<string>();
  function getInlAcc(
    key: string,
    isThis: boolean,
    paramName: string,
  ): InlineShapeAccessAcc {
    let a = inlStats.get(key);
    if (a === undefined) {
      a = {
        keyCounts: new Map<string, number>(),
        writtenKeys: new Set<string>(),
        firstWriteKeys: new Set<string>(),
        readCount: 0,
        writeCount: 0,
        totalAccesses: 0,
        isThis,
        paramName,
      };
      inlStats.set(key, a);
    }
    return a;
  }
  function recInlMember(
    objExpr: Expression,
    prop: string,
    isWrite: boolean,
    isRead: boolean,
  ): void {
    if (
      prop === "length" ||
      prop === "prototype" ||
      prop === "__proto__" ||
      prop === "constructor" ||
      isCanonicalIndexKey(prop)
    )
      return;
    const raw = unwrapGroup(objExpr);
    let a: InlineShapeAccessAcc | undefined = undefined;
    if (raw.kind === "this" && allowThis) {
      a = getInlAcc("$this", true, "");
    } else if (raw.kind === "identifier" && paramSet.has(raw.name)) {
      a = getInlAcc("p:" + raw.name, false, raw.name);
    }
    if (a === undefined) return;
    if (!a.keyCounts.has(prop) && isWrite && !isRead) {
      a.firstWriteKeys.add(prop);
    }
    a.keyCounts.set(prop, (a.keyCounts.get(prop) ?? 0) + 1);
    if (isWrite) {
      a.writtenKeys.add(prop);
      a.writeCount++;
    }
    if (isRead) a.readCount++;
    a.totalAccesses++;
  }
  function scanInlExpr(e: Expression | undefined): void {
    if (e === undefined) return;
    switch (e.kind) {
      case "group":
        scanInlExpr(e.expression);
        return;
      case "member":
        if (!e.optional && !e.private)
          recInlMember(e.object, e.property, false, true);
        scanInlExpr(e.object);
        return;
      case "index":
        scanInlExpr(e.object);
        scanInlExpr(e.index);
        return;
      case "call": {
        const c = unwrapGroup(e.callee);
        if (c.kind === "member" && !c.optional && !c.private)
          scanInlExpr(c.object);
        else scanInlExpr(e.callee);
        for (const a of e.arguments) scanInlExpr(a);
        return;
      }
      case "new":
        scanInlExpr(e.callee);
        for (const a of e.arguments) scanInlExpr(a);
        return;
      case "assignment":
      case "compound": {
        const t = unwrapGroup(e.target);
        if (t.kind === "member" && !t.optional && !t.private) {
          recInlMember(t.object, t.property, true, e.kind === "compound");
          scanInlExpr(t.object);
        } else if (t.kind === "identifier") {
          reassignedParams.add(t.name);
        } else if (t.kind === "index") {
          scanInlExpr(t.object);
          scanInlExpr(t.index);
        }
        scanInlExpr(e.value);
        return;
      }
      case "update": {
        const t = unwrapGroup(e.target);
        if (t.kind === "member" && !t.optional && !t.private) {
          recInlMember(t.object, t.property, true, true);
          scanInlExpr(t.object);
        } else if (t.kind === "identifier") {
          reassignedParams.add(t.name);
        } else {
          scanInlExpr(e.target);
        }
        return;
      }
      case "unary":
        scanInlExpr(e.operand);
        return;
      case "binary":
        scanInlExpr(e.left);
        scanInlExpr(e.right);
        return;
      case "conditional":
        scanInlExpr(e.test);
        scanInlExpr(e.consequent);
        scanInlExpr(e.alternate);
        return;
      case "array":
        for (const x of e.elements) scanInlExpr(x);
        return;
      case "object":
        for (const p of e.properties) {
          if (p === undefined) continue;
          if (p.kind === "spread") {
            scanInlExpr(p.value);
          } else {
            if (p.keyExpression !== undefined) scanInlExpr(p.keyExpression);
            scanInlExpr(p.value);
          }
        }
        return;
      default:
        return;
    }
  }
  function scanInlStmt(s: Statement | undefined): void {
    if (s === undefined) return;
    switch (s.kind) {
      case "block":
        for (const c of s.statements) scanInlStmt(c);
        return;
      case "expression":
        scanInlExpr(s.expression);
        return;
      case "variable":
        for (const d of s.declarations)
          if (d !== undefined) scanInlExpr(d.initializer);
        return;
      case "if":
        scanInlExpr(s.test);
        scanInlStmt(s.consequent);
        scanInlStmt(s.alternate);
        return;
      case "while":
      case "do-while":
        scanInlExpr(s.test);
        scanInlStmt(s.body);
        return;
      case "for":
        scanInlStmt(s.initializer);
        scanInlExpr(s.test);
        scanInlExpr(s.update);
        scanInlStmt(s.body);
        return;
      case "switch":
        scanInlExpr(s.expression);
        for (const cl of s.clauses) {
          if (cl === undefined) continue;
          scanInlExpr(cl.test);
          for (const c of cl.statements) scanInlStmt(c);
        }
        return;
      case "return":
      case "throw":
        scanInlExpr(s.expression);
        return;
      default:
        return;
    }
  }
  scanInlStmt(body);
  const picked: InlineShapeAccessAcc[] = [];
  for (const [, acc] of inlStats) {
    if (acc.readCount === 0 || acc.totalAccesses < 2) continue;
    const isExactThis = acc.isThis && thisExactKeys !== undefined;
    if (!isExactThis) {
      if (committed) continue;
      if (acc.keyCounts.size < 3 || acc.totalAccesses < 3) continue;
    } else if (!committed && acc.keyCounts.size < 2 && acc.totalAccesses < 3) {
      continue;
    }
    if (!acc.isThis && reassignedParams.has(acc.paramName)) continue;
    picked.push(acc);
  }
  for (let pi: number = 1; pi < picked.length; pi++) {
    const cur = picked[pi];
    if (cur === undefined) continue;
    let pj = pi - 1;
    while (pj >= 0) {
      const prev = picked[pj];
      if (prev === undefined) break;
      const curBefore =
        cur.isThis !== prev.isThis
          ? cur.isThis
          : cur.totalAccesses > prev.totalAccesses;
      if (!curBefore) break;
      picked[pj + 1] = prev;
      pj--;
    }
    picked[pj + 1] = cur;
  }
  return picked;
}

function countNestedThisCalls(body: Statement): number {
  let calls = 0;
  function walkExpr(e: Expression | undefined): void {
    if (e === undefined) return;
    switch (e.kind) {
      case "group":
        walkExpr(e.expression);
        return;
      case "call": {
        const c = unwrapGroup(e.callee);
        if (
          c.kind === "member" &&
          !c.optional &&
          !c.private &&
          unwrapGroup(c.object).kind === "this"
        )
          calls++;
        walkExpr(e.callee);
        for (const a of e.arguments) walkExpr(a);
        return;
      }
      case "member":
        walkExpr(e.object);
        return;
      case "index":
        walkExpr(e.object);
        walkExpr(e.index);
        return;
      case "assignment":
      case "compound":
        walkExpr(e.target);
        walkExpr(e.value);
        return;
      case "binary":
        walkExpr(e.left);
        walkExpr(e.right);
        return;
      case "unary":
        walkExpr(e.operand);
        return;
      case "update":
        walkExpr(e.target);
        return;
      case "conditional":
        walkExpr(e.test);
        walkExpr(e.consequent);
        walkExpr(e.alternate);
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
      case "return":
        walkExpr(s.expression);
        return;
      case "variable":
        for (const d of s.declarations)
          if (d !== undefined) walkExpr(d.initializer);
        return;
      case "if":
        walkExpr(s.test);
        walkStmt(s.consequent);
        walkStmt(s.alternate);
        return;
      default:
        return;
    }
  }
  walkStmt(body);
  return calls;
}

interface TransactionState {
  readonly rootBailLabel: string;
  readonly hoistedDecls: Statement[];
  readonly pendingStores: PendingStore[];
  /** An inlined return hands out a deferred object the caller owns. */
  returnsCallerObject: boolean;
  conditionalDepth: number;
}

interface ReadForwardState {
  readonly thisProps: Map<string, string>;
  readonly globalChains: Map<string, string>;
  readonly thisShapeGroup?: InlineShapeGroup | undefined;
}

function isPureOverrideExpr(expr: Expression, forbiddenIdent: string): boolean {
  const raw = unwrapGroup(expr);
  switch (raw.kind) {
    case "number":
    case "boolean":
    case "string":
    case "null":
    case "this":
      return true;
    case "identifier":
      return raw.name !== forbiddenIdent;
    case "member":
      return (
        !raw.optional &&
        !raw.private &&
        isPureOverrideExpr(raw.object, forbiddenIdent)
      );
    case "index":
      return (
        !raw.optional &&
        isPureOverrideExpr(raw.object, forbiddenIdent) &&
        isPureOverrideExpr(raw.index, forbiddenIdent)
      );
    case "unary":
      return isPureOverrideExpr(raw.operand, forbiddenIdent);
    case "binary":
      return (
        isPureOverrideExpr(raw.left, forbiddenIdent) &&
        isPureOverrideExpr(raw.right, forbiddenIdent)
      );
    case "conditional":
      return (
        isPureOverrideExpr(raw.test, forbiddenIdent) &&
        isPureOverrideExpr(raw.consequent, forbiddenIdent) &&
        isPureOverrideExpr(raw.alternate, forbiddenIdent)
      );
    default:
      return false;
  }
}

function exprMentionsIdent(
  expr: Expression | undefined,
  name: string,
): boolean {
  if (expr === undefined) return false;
  const raw = unwrapGroup(expr);
  switch (raw.kind) {
    case "identifier":
      return raw.name === name;
    case "number":
    case "string":
    case "boolean":
    case "null":
    case "this":
      return false;
    case "unary":
      return exprMentionsIdent(raw.operand, name);
    case "binary":
      return (
        exprMentionsIdent(raw.left, name) || exprMentionsIdent(raw.right, name)
      );
    case "conditional":
      return (
        exprMentionsIdent(raw.test, name) ||
        exprMentionsIdent(raw.consequent, name) ||
        exprMentionsIdent(raw.alternate, name)
      );
    case "member":
      return exprMentionsIdent(raw.object, name);
    case "index":
      return (
        exprMentionsIdent(raw.object, name) ||
        exprMentionsIdent(raw.index, name)
      );
    case "call":
    case "new":
      if (exprMentionsIdent(raw.callee, name)) return true;
      for (const arg of raw.arguments) {
        if (arg === undefined) continue;
        if (exprMentionsIdent(arg.kind === "spread" ? arg.value : arg, name))
          return true;
      }
      return false;
    default:
      return true;
  }
}

function isPureParamExpr(
  expr: Expression | undefined,
  params: ReadonlySet<string>,
): boolean {
  if (expr === undefined) return false;
  const raw = unwrapGroup(expr);
  switch (raw.kind) {
    case "number":
    case "string":
    case "boolean":
    case "null":
      return true;
    case "identifier":
      return raw.name === "undefined" || params.has(raw.name);
    case "unary":
      return (
        (raw.operator === "!" ||
          raw.operator === "+" ||
          raw.operator === "-" ||
          raw.operator === "~" ||
          raw.operator === "typeof" ||
          raw.operator === "void") &&
        isPureParamExpr(raw.operand, params)
      );
    case "conditional":
      return (
        isPureParamExpr(raw.test, params) &&
        isPureParamExpr(raw.consequent, params) &&
        isPureParamExpr(raw.alternate, params)
      );
    case "binary":
      return (
        (raw.operator === "&&" ||
          raw.operator === "||" ||
          raw.operator === "??" ||
          raw.operator === "===" ||
          raw.operator === "!==") &&
        isPureParamExpr(raw.left, params) &&
        isPureParamExpr(raw.right, params)
      );
    default:
      return false;
  }
}

function isPureParamStmt(
  stmt: Statement,
  params: ReadonlySet<string>,
): boolean {
  switch (stmt.kind) {
    case "empty":
      return true;
    case "block":
      for (const s of stmt.statements) {
        if (s !== undefined && !isPureParamStmt(s, params)) return false;
      }
      return true;
    case "expression": {
      const e = unwrapGroup(stmt.expression);
      if (e.kind === "assignment") {
        const t = unwrapGroup(e.target);
        return (
          t.kind === "identifier" &&
          params.has(t.name) &&
          isPureParamExpr(e.value, params)
        );
      }
      return isPureParamExpr(e, params);
    }
    case "if":
      return (
        isPureParamExpr(stmt.test, params) &&
        isPureParamStmt(stmt.consequent, params) &&
        (stmt.alternate === undefined ||
          isPureParamStmt(stmt.alternate, params))
      );
    default:
      return false;
  }
}

function isPureCtorBodyForOverride(ctor: ConstructorCandidate): boolean {
  const params = new Set<string>();
  for (const p of ctor.parameters) {
    if (p !== undefined) params.add(p);
  }
  for (const s of ctor.setupStatements) {
    if (s !== undefined && !isPureParamStmt(s, params)) return false;
  }
  for (const f of ctor.fields) {
    if (!isPureParamExpr(f.value, params)) return false;
  }
  return true;
}

function keysMatch(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i: number = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function ctorFieldKeys(ctor: ConstructorCandidate): readonly string[] {
  const keys: string[] = [];
  for (const f of ctor.fields) {
    if (f !== undefined) keys.push(f.key);
  }
  return keys;
}

/** Resolve a `new` expression to a single unique constructor candidate (1..6
 * own fields, no spread arguments) suitable for scalar object replacement. */
export function resolveUniqueNewConstructor(
  plan: InlineCandidatePlan,
  expr: Expression,
  activeSpans?: ReadonlySet<number>,
): ResolvedScalarCtor | undefined {
  const raw = unwrapGroup(expr);
  if (raw.kind !== "new") return undefined;
  for (const arg of raw.arguments) {
    if (arg === undefined || arg.kind === "spread") return undefined;
  }
  const callee = unwrapGroup(raw.callee);
  const directList =
    callee.kind === "identifier"
      ? plan.ctorByIdentifier.get(callee.name)
      : undefined;
  const fwKey =
    callee.kind === "member" && !callee.optional && !callee.private
      ? callee.property
      : callee.kind === "identifier"
        ? callee.name
        : undefined;
  const fwList =
    fwKey !== undefined ? plan.forwardingInitsByName.get(fwKey) : undefined;
  let found: ConstructorCandidate | undefined = undefined;
  let foundForwarding = false;
  if (directList !== undefined) {
    for (const c of directList) {
      if (
        c === undefined ||
        c.slotIndex < 0 ||
        (activeSpans !== undefined && activeSpans.has(c.spanStart))
      )
        continue;
      if (found !== undefined) return undefined;
      found = c;
      foundForwarding = false;
    }
  }
  if (fwList !== undefined) {
    for (const c of fwList) {
      if (
        c === undefined ||
        c.slotIndex < 0 ||
        (activeSpans !== undefined && activeSpans.has(c.spanStart))
      )
        continue;
      if (found !== undefined) return undefined;
      found = c;
      foundForwarding = true;
    }
  }
  if (found === undefined || found.fields.length < 1 || found.fields.length > 6)
    return undefined;
  return {
    ctor: found,
    isForwarding: foundForwarding,
    keys: ctorFieldKeys(found),
  };
}

/** Determine whether an inlined method candidate ALWAYS returns a fresh
 * instance of one unique `ConstructorCandidate` (1..6 fields), either directly
 * (`return new Ctor(...)`), via coalesced field initialization (`var r = new
 * Ctor(...); r.k = ...; [r.m();] return r;`), or by forwarding to another
 * scalar-returning factory (`Color.blend`). */
export function analyzeScalarReturnConstructor(
  plan: InlineCandidatePlan,
  cand: InlineCandidate,
  activeSpans?: ReadonlySet<number>,
  depth: number = 0,
): ResolvedScalarCtor | undefined {
  if (depth > 2 || cand.committed) return undefined;
  const stmts = cand.body.statements;
  if (stmts.length === 0) return undefined;

  // Track a single freshly-constructed local variable `var r = new Ctor(...)`
  // whose fields are updated before `return r;` (e.g. Color.add/multiply/addScalar/blend).
  let freshLocalName: string | undefined = undefined;
  let freshLocalCtor: ResolvedScalarCtor | undefined = undefined;

  function resolveCallReturnCtor(
    callExpr: Expression,
  ): ResolvedScalarCtor | undefined {
    const raw = unwrapGroup(callExpr);
    if (raw.kind !== "call" || raw.optional) return undefined;
    for (const arg of raw.arguments) {
      if (arg === undefined || arg.kind === "spread") return undefined;
    }
    const callee = unwrapGroup(raw.callee);
    let list: readonly InlineCandidate[] | undefined = undefined;
    if (callee.kind === "member" && !callee.optional && !callee.private) {
      list = selectMethodCandidates(plan, callee, -1, raw.arguments.length);
    } else if (callee.kind === "identifier") {
      list = plan.byIdentifier.get(callee.name);
    }
    if (list === undefined || list.length !== 1) return undefined;
    const sub = list[0];
    if (
      sub === undefined ||
      sub.slotIndex < 0 ||
      sub.spanStart === cand.spanStart ||
      (activeSpans !== undefined && activeSpans.has(sub.spanStart))
    )
      return undefined;
    return analyzeScalarReturnConstructor(plan, sub, activeSpans, depth + 1);
  }

  for (let i: number = 0; i < stmts.length; i++) {
    const st = stmts[i];
    if (st === undefined || st.kind === "empty") continue;
    if (st.kind === "return") {
      const ret = st.expression;
      if (ret === undefined) return undefined;
      const rawRet = unwrapGroup(ret);
      let cur: ResolvedScalarCtor | undefined = undefined;
      if (rawRet.kind === "new") {
        cur = resolveUniqueNewConstructor(plan, rawRet, activeSpans);
      } else if (rawRet.kind === "call") {
        cur = resolveCallReturnCtor(rawRet);
      } else if (
        rawRet.kind === "identifier" &&
        freshLocalName !== undefined &&
        rawRet.name === freshLocalName &&
        freshLocalCtor !== undefined
      ) {
        cur = freshLocalCtor;
      }
      if (cur === undefined) return undefined;
      return cur;
    }
    if (st.kind === "variable") {
      if (st.declarations.length === 1) {
        const d = st.declarations[0];
        if (
          d !== undefined &&
          d.kind !== "object-binding" &&
          d.kind !== "array-binding" &&
          d.initializer !== undefined
        ) {
          const rawInit = unwrapGroup(d.initializer);
          if (rawInit.kind === "new") {
            const resolved = resolveUniqueNewConstructor(
              plan,
              rawInit,
              activeSpans,
            );
            if (resolved !== undefined) {
              freshLocalName = d.name;
              freshLocalCtor = resolved;
            }
          }
        }
      }
      continue;
    }
    if (st.kind === "expression" && freshLocalName !== undefined) {
      const e = unwrapGroup(st.expression);
      if (e.kind === "assignment") {
        const t = unwrapGroup(e.target);
        if (t.kind === "identifier" && t.name === freshLocalName) {
          const resolved = resolveCallReturnCtor(e.value);
          if (resolved !== undefined) {
            freshLocalCtor = resolved;
            continue;
          }
          freshLocalName = undefined;
          freshLocalCtor = undefined;
          continue;
        }
        if (t.kind === "member" && !t.optional && !t.private) {
          const tObj = unwrapGroup(t.object);
          if (
            tObj.kind === "identifier" &&
            tObj.name === freshLocalName &&
            freshLocalCtor !== undefined &&
            freshLocalCtor.keys.includes(t.property) &&
            isPureOverrideExpr(e.value, freshLocalName)
          ) {
            continue;
          }
        }
      }
      if (e.kind === "call" && !e.optional) {
        const c = unwrapGroup(e.callee);
        if (c.kind === "member" && !c.optional && !c.private) {
          const cObj = unwrapGroup(c.object);
          if (
            cObj.kind === "identifier" &&
            cObj.name === freshLocalName &&
            freshLocalCtor !== undefined &&
            !freshLocalCtor.keys.includes(c.property) &&
            e.arguments.length === 0
          ) {
            const subCands = selectMethodCandidates(plan, c, -1, 0);
            const subCand =
              subCands !== undefined && subCands.length === 1
                ? subCands[0]
                : undefined;
            if (
              subCand !== undefined &&
              !candidateEscapesReceiver(plan, subCand, true)
            ) {
              continue;
            }
          }
        }
      }
      // Any other expression statement may escape or mutate freshLocalName.
      freshLocalName = undefined;
      freshLocalCtor = undefined;
      continue;
    }
    if (st.kind === "if") {
      // Allow guard statements like `if (!w || !v) throw ...;` that never return.
      const cons = st.consequent;
      if (cons.kind === "throw" && st.alternate === undefined) continue;
      if (
        cons.kind === "block" &&
        cons.statements.length === 1 &&
        st.alternate === undefined
      ) {
        const only = cons.statements[0];
        if (only !== undefined && only.kind === "throw") continue;
      }
      return undefined;
    }
    // Any other statement kind (switch, etc.) is conservatively declined.
    return undefined;
  }
  return undefined;
}

/** The candidates for a call on, or passing, a scalar-replaced object. A method
 * of the receiver's own constructor (`ctorSlotIndex`, negative when unknown)
 * rules out methods other constructors happen to give the same name, and a
 * discarded result lets `return this` go unused. */
export function scalarCallCandidates(
  plan: InlineCandidatePlan,
  candidates: readonly InlineCandidate[],
  ctorSlotIndex: number,
  resultDiscarded: boolean,
): readonly InlineCandidate[] {
  let selected = candidates;
  if (ctorSlotIndex >= 0 && candidates.length > 1) {
    const owned: InlineCandidate[] = [];
    for (const cand of candidates) {
      if (cand === undefined) continue;
      const owner = plan.methodOwnerBySpan.get(cand.spanStart);
      if (owner === undefined) continue;
      const ctors = plan.ctorByIdentifier.get(owner);
      if (ctors === undefined || ctors.length !== 1) continue;
      const ctor = ctors[0];
      if (ctor !== undefined && ctor.slotIndex === ctorSlotIndex)
        owned.push(cand);
    }
    if (owned.length > 0) selected = owned;
  }
  if (!resultDiscarded) return selected;
  const unused: InlineCandidate[] = [];
  for (const cand of selected) {
    if (cand === undefined) continue;
    unused.push(cand.committed ? cand : withoutReceiverResults(cand));
  }
  return unused;
}

/** `cand` for a caller that ignores its result: returning `this` has no effect of
 * its own, so those returns lose their operand. */
function withoutReceiverResults(cand: InlineCandidate): InlineCandidate {
  function rewrite(stmt: Statement): Statement {
    if (stmt.kind === "return") {
      const result = stmt.expression;
      if (result === undefined) return stmt;
      const raw = unwrapGroup(result);
      if (raw.kind !== "this") return stmt;
      return { ...atSpan(stmt), kind: "return", expression: undefined };
    }
    if (stmt.kind === "block") return rewriteBlock(stmt);
    if (stmt.kind === "if") {
      const alternate = stmt.alternate;
      return {
        ...atSpan(stmt),
        kind: "if",
        test: stmt.test,
        consequent: rewrite(stmt.consequent),
        alternate: alternate === undefined ? undefined : rewrite(alternate),
      };
    }
    return stmt;
  }
  function rewriteBlock(block: BlockStatement): BlockStatement {
    const statements: Statement[] = [];
    for (const child of block.statements) {
      if (child !== undefined) statements.push(rewrite(child));
    }
    return { ...atSpan(block), kind: "block", statements };
  }
  return {
    spanStart: cand.spanStart,
    strict: cand.strict,
    parameters: cand.parameters,
    body: rewriteBlock(cand.body),
    usesThis: cand.usesThis,
    freeIdentifiers: cand.freeIdentifiers,
    hasMutation: cand.hasMutation,
    committed: cand.committed,
    nodeCount: cand.nodeCount,
    slotIndex: cand.slotIndex,
  };
}

/** True when `cand` may escape `this` (or mutate `this` when `!allowMutation`).
 * Returns false only when every occurrence of `this` in `cand.body` is a safe
 * own-property read (or own-property write when `allowMutation`), nullish/truthy
 * check, or receiver of a non-escaping nested inlined method (e.g. `this.magnitude()`). */
export function candidateEscapesReceiver(
  plan: InlineCandidatePlan,
  cand: InlineCandidate,
  allowMutation: boolean = false,
  depth: number = 0,
): boolean {
  if (cand.committed) return true;
  if (!cand.usesThis) return false;
  if (depth > 2) return true;
  return bodyEscapesTarget(plan, cand.body, undefined, allowMutation, depth);
}

/** True when `cand` may escape or mutate parameter `paramIndex`. */
export function candidateEscapesParam(
  plan: InlineCandidatePlan,
  cand: InlineCandidate,
  paramIndex: number,
  depth: number = 0,
): boolean {
  if (cand.committed) return true;
  const paramName = cand.parameters[paramIndex];
  if (paramName === undefined) return false;
  if (depth > 2) return true;
  return bodyEscapesTarget(plan, cand.body, paramName, false, depth);
}

function bodyEscapesTarget(
  plan: InlineCandidatePlan,
  body: BlockStatement,
  targetName: string | undefined, // undefined means `this`
  allowPropMutation: boolean,
  depth: number,
): boolean {
  let escaped = false;

  function isTarget(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    if (targetName === undefined) return raw.kind === "this";
    return raw.kind === "identifier" && raw.name === targetName;
  }

  function isNullishLiteral(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    return (
      raw.kind === "null" ||
      (raw.kind === "identifier" && raw.name === "undefined")
    );
  }

  function checkExpr(
    expr: Expression | undefined,
    booleanContext: boolean,
  ): void {
    if (escaped || expr === undefined) return;
    const raw = unwrapGroup(expr);
    if (isTarget(raw)) {
      if (!booleanContext) escaped = true;
      return;
    }
    switch (raw.kind) {
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "this":
      case "identifier":
        return;
      case "member":
        if (!raw.optional && !raw.private && isTarget(raw.object)) {
          // Own-property read is safe.
          return;
        }
        checkExpr(raw.object, false);
        return;
      case "index":
        checkExpr(raw.object, false);
        checkExpr(raw.index, false);
        return;
      case "unary":
        if (raw.operator === "!" && isTarget(raw.operand)) return;
        if (raw.operator === "typeof" && isTarget(raw.operand)) return;
        checkExpr(raw.operand, false);
        return;
      case "binary":
        if (
          (raw.operator === "==" ||
            raw.operator === "!=" ||
            raw.operator === "===" ||
            raw.operator === "!==") &&
          ((isTarget(raw.left) && isNullishLiteral(raw.right)) ||
            (isTarget(raw.right) && isNullishLiteral(raw.left)))
        ) {
          return;
        }
        if (raw.operator === "||" || raw.operator === "&&") {
          checkExpr(raw.left, booleanContext);
          checkExpr(raw.right, booleanContext);
          return;
        }
        checkExpr(raw.left, false);
        checkExpr(raw.right, false);
        return;
      case "conditional":
        checkExpr(raw.test, true);
        checkExpr(raw.consequent, booleanContext);
        checkExpr(raw.alternate, booleanContext);
        return;
      case "assignment": {
        const t = unwrapGroup(raw.target);
        if (isTarget(t)) {
          escaped = true;
          return;
        }
        if (
          t.kind === "member" &&
          !t.optional &&
          !t.private &&
          isTarget(t.object)
        ) {
          if (!allowPropMutation) {
            escaped = true;
            return;
          }
          checkExpr(raw.value, false);
          return;
        }
        if (t.kind === "member") checkExpr(t.object, false);
        else if (t.kind === "index") {
          checkExpr(t.object, false);
          checkExpr(t.index, false);
        }
        checkExpr(raw.value, false);
        return;
      }
      case "update": {
        const t = unwrapGroup(raw.target);
        if (isTarget(t)) {
          escaped = true;
          return;
        }
        if (
          t.kind === "member" &&
          !t.optional &&
          !t.private &&
          isTarget(t.object)
        ) {
          if (!allowPropMutation) escaped = true;
          return;
        }
        if (t.kind === "member") checkExpr(t.object, false);
        else if (t.kind === "index") {
          checkExpr(t.object, false);
          checkExpr(t.index, false);
        }
        return;
      }
      case "call": {
        const c = unwrapGroup(raw.callee);
        let subCands: readonly InlineCandidate[] | undefined = undefined;
        if (!raw.optional && c.kind === "member" && !c.optional && !c.private) {
          subCands = selectMethodCandidates(plan, c, -1, raw.arguments.length);
          if (isTarget(c.object)) {
            if (subCands === undefined || subCands.length === 0) {
              escaped = true;
              return;
            }
            for (const sc of subCands) {
              if (
                sc === undefined ||
                candidateEscapesReceiver(plan, sc, allowPropMutation, depth + 1)
              ) {
                escaped = true;
                return;
              }
            }
          } else {
            checkExpr(c.object, false);
          }
        } else if (!raw.optional && c.kind === "identifier") {
          subCands = plan.byIdentifier.get(c.name);
        } else {
          checkExpr(c, false);
        }
        for (let ai: number = 0; ai < raw.arguments.length; ai++) {
          const arg = raw.arguments[ai];
          if (arg === undefined) continue;
          if (arg.kind === "spread") {
            checkExpr(arg.value, false);
            continue;
          }
          if (isTarget(arg)) {
            if (subCands === undefined || subCands.length === 0) {
              escaped = true;
              return;
            }
            for (const sc of subCands) {
              if (
                sc === undefined ||
                candidateEscapesParam(plan, sc, ai, depth + 1)
              ) {
                escaped = true;
                return;
              }
            }
          } else {
            checkExpr(arg, false);
          }
        }
        return;
      }
      case "new":
        checkExpr(raw.callee, false);
        for (const arg of raw.arguments) {
          if (arg === undefined) continue;
          checkExpr(arg.kind === "spread" ? arg.value : arg, false);
        }
        return;
      case "array":
        for (const el of raw.elements) {
          if (el === undefined || el.kind === "elision") continue;
          checkExpr(el.kind === "spread" ? el.value : el, false);
        }
        return;
      case "object":
        for (const prop of raw.properties) {
          if (prop === undefined) continue;
          if (prop.kind === "spread") checkExpr(prop.value, false);
          else {
            if (prop.keyExpression !== undefined)
              checkExpr(prop.keyExpression, false);
            checkExpr(prop.value, false);
          }
        }
        return;
      default:
        escaped = true;
        return;
    }
  }

  function checkStmt(stmt: Statement | undefined): void {
    if (escaped || stmt === undefined) return;
    switch (stmt.kind) {
      case "empty":
        return;
      case "block":
        for (const child of stmt.statements) checkStmt(child);
        return;
      case "variable":
        for (const decl of stmt.declarations) {
          if (decl === undefined) continue;
          if (
            decl.kind !== "object-binding" &&
            decl.kind !== "array-binding" &&
            decl.initializer !== undefined
          ) {
            checkExpr(decl.initializer, false);
          }
        }
        return;
      case "expression":
        checkExpr(stmt.expression, false);
        return;
      case "if":
        checkExpr(stmt.test, true);
        checkStmt(stmt.consequent);
        checkStmt(stmt.alternate);
        return;
      case "return":
        checkExpr(stmt.expression, false);
        return;
      case "throw":
        // Throw always bails out of the inlined body to the slow path before
        // throwing, so referencing `target` inside a throw message cannot
        // observe an unmaterialized scalar object.
        return;
      case "switch":
        checkExpr(stmt.expression, false);
        for (const clause of stmt.clauses) {
          if (clause === undefined) continue;
          checkExpr(clause.test, false);
          for (const child of clause.statements) checkStmt(child);
        }
        return;
      default:
        escaped = true;
        return;
    }
  }

  checkStmt(body);
  return escaped;
}

function countBlockCalls(body: BlockStatement): number {
  let calls: number = 0;
  function visitExpr(expr: Expression | undefined): void {
    if (expr === undefined || calls > maxCommittedInlineCalls) return;
    switch (expr.kind) {
      case "call":
      case "new":
        calls++;
        visitExpr(expr.callee);
        for (const arg of expr.arguments) visitExpr(arg);
        return;
      case "group":
        visitExpr(expr.expression);
        return;
      case "member":
        visitExpr(expr.object);
        return;
      case "index":
        visitExpr(expr.object);
        visitExpr(expr.index);
        return;
      case "unary":
        visitExpr(expr.operand);
        return;
      case "binary":
        visitExpr(expr.left);
        visitExpr(expr.right);
        return;
      case "assignment":
      case "compound":
        visitExpr(expr.target);
        visitExpr(expr.value);
        return;
      case "update":
        visitExpr(expr.target);
        return;
      case "conditional":
        visitExpr(expr.test);
        visitExpr(expr.consequent);
        visitExpr(expr.alternate);
        return;
      case "object":
        for (const prop of expr.properties) {
          if (prop !== undefined) visitExpr(prop.value);
        }
        return;
      case "array":
        for (const item of expr.elements) visitExpr(item);
        return;
      case "spread":
        visitExpr(expr.value);
        return;
      default:
        return;
    }
  }
  function visitStmt(stmt: Statement | undefined): void {
    if (stmt === undefined || calls > maxCommittedInlineCalls) return;
    switch (stmt.kind) {
      case "block":
        for (const s of stmt.statements) visitStmt(s);
        return;
      case "variable":
        for (const d of stmt.declarations) {
          if (d !== undefined) visitExpr(d.initializer);
        }
        return;
      case "expression":
      case "return":
      case "throw":
        visitExpr(stmt.expression);
        return;
      case "if":
        visitExpr(stmt.test);
        visitStmt(stmt.consequent);
        visitStmt(stmt.alternate);
        return;
      case "while":
        visitExpr(stmt.test);
        visitStmt(stmt.body);
        return;
      case "switch":
        visitExpr(stmt.expression);
        for (const c of stmt.clauses) {
          if (c === undefined) continue;
          visitExpr(c.test);
          for (const s of c.statements) visitStmt(s);
        }
        return;
      default:
        return;
    }
  }
  visitStmt(body);
  return calls;
}

export function emitInlineCandidates(
  plan: InlineCandidatePlan,
  candidates: readonly InlineCandidate[],
  callee: Expression,
  receiver: Expression,
  actuals: readonly Expression[],
  resultName: string,
  doneName: string | undefined,
  span: Span,
  depth: number,
  activeSpans: Set<number>,
  ctx: InlineEmitterContext,
  requirePure: boolean = false,
  outerTx: TransactionState | undefined = undefined,
  outerWrittenProps: ReadonlySet<string> | undefined = undefined,
  mergedWrittenOut: Set<string> | undefined = undefined,
  receiverIsOrdinaryObject: boolean = false,
  receiverScalar: ScalarObjectBinding | undefined = undefined,
  argScalars:
    readonly (ScalarObjectBinding | undefined)[] | undefined = undefined,
  scalarOut: ScalarObjectSink | undefined = undefined,
  receiverFromMethodCache: boolean = false,
  outerReads: ReadForwardState | undefined = undefined,
  exportedReadsOut: ReadForwardState | undefined = undefined,
  outerCommitted: boolean = false,
  resultIsBoolean: boolean = false,
  dispatchIndexExpr: Expression | undefined = undefined,
  emittedSlotsOut: number[] | undefined = undefined,
  emittedExtraMethodsOut:
    | (readonly { readonly prop: string; readonly slotIndex: number }[])[]
    | undefined = undefined,
  emittedExactKeysOut:
    | (
        | { readonly keys: readonly string[]; readonly writtenMask: number }
        | undefined
      )[]
    | undefined = undefined,
  verifiedThisObjVar: string | undefined = undefined,
): Statement[] | undefined {
  if (depth > maxInlineDepth || candidates.length === 0) return undefined;

  const allowCommitted: boolean =
    plan.allowCommitted &&
    !requirePure &&
    (outerTx === undefined || outerCommitted) &&
    receiverScalar === undefined &&
    argScalars === undefined &&
    scalarOut === undefined;

  // Filter to candidates that are not currently being expanded (no recursion)
  // and whose free identifiers are not shadowed by caller locals.
  const usable: InlineCandidate[] = [];
  let committedCount: number = 0;
  let maxCommittedNodes: number = 0;
  for (const cand of candidates) {
    if (cand.slotIndex < 0 || activeSpans.has(cand.spanStart)) continue;
    if (requirePure && cand.hasMutation) continue;
    if (cand.committed && !allowCommitted) continue;
    let shadowed: boolean = false;
    for (const free of cand.freeIdentifiers) {
      if (ctx.isFreeIdentifierShadowed(free)) {
        shadowed = true;
        break;
      }
    }
    if (!shadowed) {
      usable.push(cand);
      if (cand.committed) {
        committedCount++;
        if (cand.nodeCount > maxCommittedNodes)
          maxCommittedNodes = cand.nodeCount;
      }
    }
  }
  if (usable.length === 0) return undefined;
  // Committed candidates emit full runtime slow-path fallbacks; avoid
  // polymorphic committed fan-out that bloats code size and compile time.
  if (
    committedCount > 0 &&
    (usable.length > 2 ||
      (usable.length === 2 && maxCommittedNodes > maxCommittedNestedNodes) ||
      (outerCommitted && usable.length > 1))
  ) {
    const transactionalOnly: InlineCandidate[] = [];
    for (const cand of usable) {
      if (!cand.committed) transactionalOnly.push(cand);
    }
    if (transactionalOnly.length === 0) return undefined;
    usable.length = 0;
    for (const cand of transactionalOnly) usable.push(cand);
  }

  if (outerTx !== undefined) outerTx.conditionalDepth++;
  // When multiple candidates share a call site, view `callee` once as an
  // OrdinaryObject so each candidate check is a single pointer comparison
  // (3 insns, no null guard). For a single candidate, narrow `slotRef` to a
  // non-null reference and compare directly with `callee === $icf` (elided
  // wrap + branchless tag/pointer `ccmp`, zero heap descriptor load).
  const multiCandidate: boolean = usable.length >= 2;
  const calleeViewName = multiCandidate ? ctx.freshName("$icv") : "";
  const calleeRefName = multiCandidate ? ctx.freshName("$icf") : "";
  let chain: Statement | undefined =
    dispatchIndexExpr !== undefined && doneName !== undefined
      ? assignStmt(doneName, bool(false, span), span)
      : undefined;
  let emittedCount: number = 0;
  for (let idx: number = usable.length - 1; idx >= 0; idx--) {
    const cand = usable[idx];
    if (cand === undefined) continue;
    const savedHoistedLen =
      outerTx !== undefined ? outerTx.hoistedDecls.length : 0;
    const savedPendingLen =
      outerTx !== undefined ? outerTx.pendingStores.length : 0;
    const candWritten =
      mergedWrittenOut !== undefined ? new Set<string>() : undefined;
    const verifiedMethods:
      { readonly prop: string; readonly slotIndex: number }[] | undefined =
      dispatchIndexExpr !== undefined && !cand.committed && !outerCommitted
        ? []
        : undefined;
    const verifiedExactOut:
      { keys?: readonly string[]; writtenMask?: number } | undefined =
      dispatchIndexExpr !== undefined &&
      emittedExactKeysOut !== undefined &&
      !cand.committed &&
      !outerCommitted
        ? {}
        : undefined;
    activeSpans.add(cand.spanStart);
    let bodyStmts = emitSingleCandidate(
      plan,
      cand,
      receiver,
      actuals,
      resultName,
      doneName,
      span,
      depth,
      activeSpans,
      ctx,
      undefined,
      outerTx,
      outerWrittenProps,
      candWritten,
      receiverIsOrdinaryObject || dispatchIndexExpr !== undefined,
      receiverScalar,
      argScalars,
      scalarOut,
      receiverFromMethodCache,
      outerCommitted ? undefined : outerReads,
      outerCommitted || multiCandidate ? undefined : exportedReadsOut,
      outerCommitted,
      resultIsBoolean,
      verifiedMethods,
      verifiedExactOut,
      verifiedThisObjVar,
    );
    let usedCommitted: boolean = cand.committed || outerCommitted;
    if (
      bodyStmts === undefined &&
      !usedCommitted &&
      allowCommitted &&
      usable.length === 1 &&
      !candidateUsesErrorConstructor(cand) &&
      cand.nodeCount <= maxCommittedInlineNodes &&
      cand.body.statements.length <= maxCommittedInlineStatements &&
      countBlockCalls(cand.body) <= maxCommittedInlineCalls
    ) {
      if (outerTx !== undefined) {
        while (outerTx.hoistedDecls.length > savedHoistedLen)
          outerTx.hoistedDecls.pop();
        while (outerTx.pendingStores.length > savedPendingLen)
          outerTx.pendingStores.pop();
      }
      if (candWritten !== undefined) candWritten.clear();
      bodyStmts = emitSingleCandidate(
        plan,
        cand,
        receiver,
        actuals,
        resultName,
        doneName,
        span,
        depth,
        activeSpans,
        ctx,
        undefined,
        undefined,
        undefined,
        undefined,
        receiverIsOrdinaryObject,
        undefined,
        undefined,
        undefined,
        receiverFromMethodCache,
        undefined,
        undefined,
        true,
        resultIsBoolean,
      );
      usedCommitted = true;
    }
    activeSpans.delete(cand.spanStart);
    if (
      bodyStmts === undefined ||
      (usedCommitted &&
        countInlineAstNodes(bodyStmts) > maxCommittedExpansionNodes)
    ) {
      if (outerTx !== undefined) {
        while (outerTx.hoistedDecls.length > savedHoistedLen)
          outerTx.hoistedDecls.pop();
        while (outerTx.pendingStores.length > savedPendingLen)
          outerTx.pendingStores.pop();
      }
      if (!multiCandidate && exportedReadsOut !== undefined) {
        exportedReadsOut.thisProps.clear();
        exportedReadsOut.globalChains.clear();
      }
      continue;
    }
    emittedCount++;
    if (mergedWrittenOut !== undefined && candWritten !== undefined) {
      for (const p of candWritten) mergedWrittenOut.add(p);
    }
    const slotRef = ctx.slotField(cand.slotIndex, span);
    if (dispatchIndexExpr !== undefined && emittedSlotsOut !== undefined) {
      const targetIdx = emittedSlotsOut.length;
      emittedSlotsOut.push(cand.slotIndex);
      if (emittedExtraMethodsOut !== undefined) {
        emittedExtraMethodsOut.push(verifiedMethods ?? []);
      }
      if (emittedExactKeysOut !== undefined) {
        const veKeys =
          verifiedExactOut !== undefined ? verifiedExactOut.keys : undefined;
        emittedExactKeysOut.push(
          veKeys !== undefined
            ? {
                keys: veKeys,
                writtenMask:
                  (verifiedExactOut !== undefined
                    ? verifiedExactOut.writtenMask
                    : undefined) ?? 0,
              }
            : undefined,
        );
      }
      const guard = bin("===", dispatchIndexExpr, num(targetIdx, span), span);
      chain = {
        ...atSpan(span),
        kind: "if",
        test: guard,
        consequent: blockOf(bodyStmts, span),
        alternate: chain,
      };
    } else if (multiCandidate) {
      const guard = bin("===", ident(calleeRefName, span), slotRef, span);
      chain = {
        ...atSpan(span),
        kind: "if",
        test: guard,
        consequent: blockOf(bodyStmts, span),
        alternate: chain,
      };
    } else {
      const candSlotVar = ctx.freshName("$ics");
      const candRefVar = ctx.freshName("$icf");
      chain = blockOf(
        [
          constVar(candSlotVar, slotRef, span),
          ifStmt(
            bin(
              "!==",
              ident(candSlotVar, span),
              ident("undefined", span),
              span,
            ),
            blockOf(
              [
                constVar(candRefVar, ident(candSlotVar, span), span),
                ifStmt(
                  bin("===", callee, ident(candRefVar, span), span),
                  blockOf(bodyStmts, span),
                  undefined,
                  span,
                ),
              ],
              span,
            ),
            undefined,
            span,
          ),
        ],
        span,
      );
    }
  }
  if (outerTx !== undefined) outerTx.conditionalDepth--;
  if (emittedCount === 0 || chain === undefined) return undefined;
  if (dispatchIndexExpr !== undefined || !multiCandidate) return [chain];
  // Extract raw tag-5 reference payload once (zero heap descriptor load):
  // every populated `$fc.sK` is a non-null OrdinaryObject pointer, so pointer
  // identity against `$icf` proves both tag and OrdinaryObject descriptor.
  return [
    constVar(
      calleeViewName,
      callHelper("objectReferenceOrUndefined", [callee], span),
      span,
    ),
    ifStmt(
      bin("!==", ident(calleeViewName, span), ident("undefined", span), span),
      blockOf(
        [constVar(calleeRefName, ident(calleeViewName, span), span), chain],
        span,
      ),
      undefined,
      span,
    ),
  ];
}

interface ConstructEmitSpec {
  readonly siteExpr: Expression;
  readonly fields: readonly ConstructorFieldInit[];
}

export function emitInlineConstructCandidates(
  plan: InlineCandidatePlan,
  directCandidates: readonly ConstructorCandidate[] | undefined,
  forwardingCandidates: readonly ConstructorCandidate[] | undefined,
  target: Expression,
  actuals: readonly Expression[],
  resultName: string,
  doneName: string | undefined,
  span: Span,
  depth: number,
  activeSpans: Set<number>,
  ctx: InlineEmitterContext,
  argScalars:
    readonly (ScalarObjectBinding | undefined)[] | undefined = undefined,
  scalarOut: ScalarObjectSink | undefined = undefined,
): Statement[] | undefined {
  if (depth > maxInlineDepth) return undefined;

  function filterUsable(
    list: readonly ConstructorCandidate[] | undefined,
  ): ConstructorCandidate[] {
    const out: ConstructorCandidate[] = [];
    if (list === undefined) return out;
    for (const cand of list) {
      if (cand.slotIndex < 0 || activeSpans.has(cand.spanStart)) continue;
      let shadowed: boolean = false;
      for (const free of cand.freeIdentifiers) {
        if (ctx.isFreeIdentifierShadowed(free)) {
          shadowed = true;
          break;
        }
      }
      if (!shadowed) out.push(cand);
    }
    return out;
  }

  const usableDirect = filterUsable(directCandidates);
  const usableForwarding = filterUsable(forwardingCandidates);
  if (usableDirect.length === 0 && usableForwarding.length === 0)
    return undefined;

  // Build an ultra-compact guard chain for direct and forwarding constructors:
  // each candidate gets its own ConstructSite whose hot check is just
  // `site.constructCtor !== undefined && target === site.constructCtor &&
  //  site.constructEpoch === site.constructEpochRef.propertyEpochTick`, falling back once
  // to `warmConstructSite(target, $fc[slot], isForwarding, $errors, site)`.
  const allCandidates: {
    readonly ctor: ConstructorCandidate;
    readonly isForwarding: boolean;
  }[] = [];
  for (const ctor of usableDirect)
    allCandidates.push({ ctor, isForwarding: false });
  for (const ctor of usableForwarding)
    allCandidates.push({ ctor, isForwarding: true });

  let chain: Statement | undefined = undefined;
  for (let idx: number = allCandidates.length - 1; idx >= 0; idx--) {
    const entry = allCandidates[idx];
    if (entry === undefined) continue;
    const ctor = entry.ctor;
    const fieldKeys: string[] = [];
    for (const field of ctor.fields) fieldKeys.push(field.key);
    if (scalarOut !== undefined && !keysMatch(fieldKeys, scalarOut.keys))
      continue;
    const siteExpr =
      scalarOut !== undefined
        ? scalarOut.constructSite
        : ctx.sharedConstructSite(fieldKeys, span, ctor.slotIndex);
    activeSpans.add(ctor.spanStart);
    const synthetic: InlineCandidate = {
      spanStart: ctor.spanStart,
      strict: ctor.strict,
      parameters: ctor.parameters,
      body: blockOf(ctor.setupStatements, span),
      usesThis: false,
      freeIdentifiers: ctor.freeIdentifiers,
      hasMutation: false,
      committed: false,
      nodeCount: ctor.nodeCount,
      slotIndex: ctor.slotIndex,
    };
    const bodyStmts = emitSingleCandidate(
      plan,
      synthetic,
      target,
      actuals,
      resultName,
      doneName,
      span,
      depth,
      activeSpans,
      ctx,
      {
        siteExpr,
        fields: ctor.fields,
      },
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      argScalars,
      scalarOut,
    );
    activeSpans.delete(ctor.spanStart);
    if (bodyStmts === undefined) continue;
    const slotRef = ctx.slotField(ctor.slotIndex, span);
    const cachedCtor = propAccess(siteExpr, "constructCtor", span);
    const fastHit = bin(
      "&&",
      bin("!==", cachedCtor, ident("undefined", span), span),
      bin(
        "&&",
        bin("===", target, cachedCtor, span),
        bin(
          "===",
          propAccess(siteExpr, "constructEpoch", span),
          propAccess(
            propAccess(siteExpr, "constructEpochRef", span),
            "propertyEpochTick",
            span,
          ),
          span,
        ),
        span,
      ),
      span,
    );
    const warmHit = callHelper(
      "warmConstructSite",
      [
        target,
        slotRef,
        bool(entry.isForwarding, span),
        ident("$errors", span),
        siteExpr,
      ],
      span,
    );
    chain = ifStmt(
      bin("||", fastHit, warmHit, span),
      blockOf(bodyStmts, span),
      chain,
      span,
    );
  }
  return chain === undefined ? undefined : [chain];
}

function emitSingleCandidate(
  plan: InlineCandidatePlan,
  cand: InlineCandidate,
  receiver: Expression,
  actuals: readonly Expression[],
  resultName: string,
  doneName: string | undefined,
  callSpan: Span,
  depth: number,
  activeSpans: Set<number>,
  ctx: InlineEmitterContext,
  constructSpec: ConstructEmitSpec | undefined = undefined,
  outerTx: TransactionState | undefined = undefined,
  outerWrittenProps: ReadonlySet<string> | undefined = undefined,
  writtenPropsOut: Set<string> | undefined = undefined,
  receiverIsOrdinaryObject: boolean = false,
  receiverScalar: ScalarObjectBinding | undefined = undefined,
  argScalars:
    readonly (ScalarObjectBinding | undefined)[] | undefined = undefined,
  scalarOut: ScalarObjectSink | undefined = undefined,
  receiverFromMethodCache: boolean = false,
  outerReads: ReadForwardState | undefined = undefined,
  exportedReadsOut: ReadForwardState | undefined = undefined,
  outerCommitted: boolean = false,
  resultIsBoolean: boolean = false,
  verifiedThisMethodsOut:
    | { readonly prop: string; readonly slotIndex: number }[]
    | undefined = undefined,
  verifiedThisExactOut:
    { keys?: readonly string[]; writtenMask?: number } | undefined = undefined,
  verifiedThisObjVar: string | undefined = undefined,
): Statement[] | undefined {
  const committed: boolean =
    constructSpec === undefined && (cand.committed || outerCommitted);
  const isRootTransaction = !committed && outerTx === undefined;
  const returnLabel = ctx.freshName("$inl");
  const tx: TransactionState =
    !committed && outerTx !== undefined
      ? outerTx
      : {
          rootBailLabel: returnLabel,
          hoistedDecls: [],
          pendingStores: [],
          returnsCallerObject: false,
          conditionalDepth: 0,
        };
  const bailLabel = committed ? returnLabel : tx.rootBailLabel;
  function markDone(out: Statement[], span: Span): void {
    if (!committed && doneName !== undefined)
      out.push(assignStmt(doneName, bool(true, span), span));
  }
  const stmts: Statement[] = [];
  const locals = new Map<string, string>();
  const scalarBindings = new Map<string, ScalarObjectBinding>();
  let shadowReceiverCommit:
    | {
        readonly targetFields: readonly string[];
        readonly shadowFields: readonly string[];
      }
    | undefined = undefined;
  const writtenProps =
    outerWrittenProps !== undefined
      ? cloneStringSet(outerWrittenProps)
      : new Set<string>();
  const forwarded = new Map<string, ForwardedEntry>();
  const thisReads = new Map<string, string>();
  const globalChainReads = new Map<string, string>();
  const icCleanName = committed ? ctx.freshName("$icc") : "";
  if (committed) {
    tx.hoistedDecls.push(
      letVar(
        icCleanName,
        bool(true, callSpan),
        callSpan,
        namedType("boolean", callSpan),
      ),
    );
  }
  let clearGeneration: number = 0;
  const inlineShapeGroups: InlineShapeGroup[] = [];
  let inlineThisShapeGroup: InlineShapeGroup | undefined = undefined;
  const inlineParamShapeGroups = new Map<string, InlineShapeGroup>();
  function inlineSlotIndexExpr(
    sg: InlineShapeGroup,
    keyIndex: number,
    span: Span,
  ): Expression {
    if (sg.exactOrder) return num(keyIndex, span);
    return keyIndex === 0
      ? bin("&", ident(sg.slotsVar, span), num(7, span), span)
      : bin(
          "&",
          bin(">>>", ident(sg.slotsVar, span), num(keyIndex * 4, span), span),
          num(7, span),
          span,
        );
  }
  function lookupInlineShapeGroup(
    objExpr: Expression,
    prop: string,
  ):
    | {
        readonly group: InlineShapeGroup;
        readonly keyIndex: number;
        readonly writable: boolean;
      }
    | undefined {
    if (inlineShapeGroups.length === 0) return undefined;
    const raw = unwrapGroup(objExpr);
    let group: InlineShapeGroup | undefined = undefined;
    if (raw.kind === "this") {
      group = inlineThisShapeGroup;
    } else if (raw.kind === "identifier") {
      group = inlineParamShapeGroups.get(raw.name);
    }
    if (group === undefined) return undefined;
    const keyIndex = group.keys.indexOf(prop);
    if (keyIndex < 0) return undefined;
    return {
      group,
      keyIndex,
      writable: ((group.writtenMask >>> keyIndex) & 1) !== 0,
    };
  }
  function revalidateInlineShapeGroups(out: Statement[], span: Span): void {
    if (inlineShapeGroups.length === 0) return;
    for (const sg of inlineShapeGroups) {
      if (sg.narrowed && sg.shapeVar === "") {
        out.push(breakTo(bailLabel, span));
        return;
      }
      const shapeExpr =
        sg.exactOrder && sg.shapeVar === ""
          ? propAccess(sg.siteExpr, "groupShape0", span)
          : ident(sg.shapeVar, span);
      const probe = callHelper(
        "matchObjectShape",
        [sg.targetExpr, shapeExpr],
        span,
      );
      if (sg.narrowed) {
        out.push(
          ifStmt(
            bin("===", probe, ident("undefined", span), span),
            breakTo(bailLabel, span),
            undefined,
            span,
          ),
        );
      } else {
        out.push(assignStmt(sg.objVar, probe, span));
      }
    }
  }
  function markCommittedDirty(out: Statement[], span: Span): void {
    if (committed) {
      out.push(assignStmt(icCleanName, bool(false, span), span));
      revalidateInlineShapeGroups(out, span);
    }
  }
  function clearAllReads(): void {
    thisReads.clear();
    globalChainReads.clear();
    clearGeneration++;
  }
  if (!committed && outerReads !== undefined) {
    for (const [k, v] of outerReads.thisProps) {
      if (!writtenProps.has(k)) thisReads.set(k, v);
    }
    for (const [k, v] of outerReads.globalChains) globalChainReads.set(k, v);
  }
  let localCondDepth: number = 0;
  let sawConditionalReturn: boolean = false;

  function cloneStringMap(
    source: ReadonlyMap<string, string>,
  ): Map<string, string> {
    const copy = new Map<string, string>();
    for (const [k, v] of source) copy.set(k, v);
    return copy;
  }

  function hoistReadVar(
    out: Statement[],
    prefix: string,
    val: Expression,
    span: Span,
  ): string {
    const name = ctx.freshName(prefix);
    tx.hoistedDecls.push(
      letVar(name, ident("undefined", span), span, namedType("unknown", span)),
    );
    out.push(assignStmt(name, val, span));
    return name;
  }

  function mergeSubReads(
    subExported: ReadForwardState,
    includeThis: boolean,
  ): void {
    if (committed || localCondDepth !== 0 || sawConditionalReturn) return;
    const exported = exportedReadsOut;
    for (const [k, v] of subExported.globalChains) {
      if (!globalChainReads.has(k)) globalChainReads.set(k, v);
      if (exported !== undefined) {
        if (!exported.globalChains.has(k)) exported.globalChains.set(k, v);
      }
    }
    if (!includeThis) return;
    for (const [k, v] of subExported.thisProps) {
      if (!writtenProps.has(k) && !thisReads.has(k)) {
        thisReads.set(k, v);
        if (exported !== undefined) {
          if (!exported.thisProps.has(k)) exported.thisProps.set(k, v);
        }
      }
    }
  }

  function lookupScalarBinding(
    expr: Expression,
  ): ScalarObjectBinding | undefined {
    const raw = unwrapGroup(expr);
    if (raw.kind === "this") return scalarBindings.get("$this");
    if (raw.kind === "identifier") return scalarBindings.get(raw.name);
    return undefined;
  }

  function isNullishLiteralExpr(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    return (
      raw.kind === "null" ||
      (raw.kind === "identifier" && raw.name === "undefined")
    );
  }

  function exprBaseKey(expr: Expression): string | undefined {
    const raw = unwrapGroup(expr);
    if (raw.kind === "this") return "this";
    if (raw.kind === "identifier" && locals.has(raw.name))
      return "local:" + raw.name;
    if (
      raw.kind === "member" &&
      !raw.optional &&
      !raw.private &&
      unwrapGroup(raw.object).kind === "this" &&
      !writtenProps.has(raw.property)
    ) {
      return "this." + raw.property;
    }
    return undefined;
  }

  function invalidateForwardedBase(baseKey: string): void {
    for (const [prop, entry] of forwarded) {
      if (entry.baseKey === baseKey) forwarded.delete(prop);
    }
  }

  function cloneForwardedMap(
    source: ReadonlyMap<string, ForwardedEntry>,
  ): Map<string, ForwardedEntry> {
    const copy = new Map<string, ForwardedEntry>();
    for (const [k, v] of source) copy.set(k, v);
    return copy;
  }

  function recordTransactionWrite(
    targetObj: Expression,
    prop: string,
    valExpr: Expression,
  ): void {
    writtenProps.add(prop);
    if (writtenPropsOut !== undefined) writtenPropsOut.add(prop);
    thisReads.delete(prop);
    if (exportedReadsOut !== undefined) exportedReadsOut.thisProps.delete(prop);
    invalidateForwardedBase("this." + prop);
    const bKey = exprBaseKey(targetObj);
    if (bKey !== undefined)
      forwarded.set(prop, { baseKey: bKey, value: valExpr });
    else forwarded.delete(prop);
  }

  function commitPendingStores(out: Statement[], span: Span): void {
    if (!isRootTransaction) return;
    const shadowCommit = shadowReceiverCommit;
    if (shadowCommit !== undefined) {
      for (let k: number = 0; k < shadowCommit.targetFields.length; k++) {
        const tf = shadowCommit.targetFields[k];
        const sf = shadowCommit.shadowFields[k];
        if (tf !== undefined && sf !== undefined)
          out.push(assignStmt(tf, ident(sf, span), span));
      }
    }
    if (tx.pendingStores.length === 0) return;
    for (const store of tx.pendingStores) {
      const directObj = store.directObjVar;
      const directSlots = store.directSlotsVar;
      const directKey = store.directKeyIndex;
      const directExact = store.directExactOrder === true;
      const storeCall: Statement =
        directObj !== undefined &&
        (directExact || directSlots !== undefined) &&
        directKey !== undefined
          ? {
              ...atSpan(store.span),
              kind: "expression",
              expression: callHelper(
                "writeInlineSlot",
                [
                  ident(directObj, store.span),
                  directExact
                    ? num(directKey, store.span)
                    : directKey === 0
                      ? bin(
                          "&",
                          ident(directSlots ?? "", store.span),
                          num(7, store.span),
                          store.span,
                        )
                      : bin(
                          "&",
                          bin(
                            ">>>",
                            ident(directSlots ?? "", store.span),
                            num(directKey * 4, store.span),
                            store.span,
                          ),
                          num(7, store.span),
                          store.span,
                        ),
                  ident(store.valVar, store.span),
                ],
                store.span,
              ),
            }
          : {
              ...atSpan(store.span),
              kind: "expression",
              expression: callHelper(
                "cachedPropertyStore",
                [
                  ident(store.objVar, store.span),
                  ident(store.valVar, store.span),
                  store.cache,
                ],
                store.span,
              ),
            };
      if (store.guardVar === undefined) {
        out.push(storeCall);
      } else {
        out.push(
          ifStmt(ident(store.guardVar, span), storeCall, undefined, store.span),
        );
      }
    }
  }

  function emitStagedPropertyStore(
    out: Statement[],
    objTemp: Expression,
    rhsTemp: Expression,
    targetObjExpr: Expression,
    prop: string,
    targetSpan: Span,
    canDirectStore: boolean,
  ): void {
    const sgMatch = lookupInlineShapeGroup(targetObjExpr, prop);
    if (
      isRootTransaction &&
      sgMatch !== undefined &&
      sgMatch.writable &&
      sgMatch.group.narrowed
    ) {
      const sg = sgMatch.group;
      if (
        canDirectStore &&
        isRootTransaction &&
        tx.pendingStores.length === 0
      ) {
        out.push({
          ...atSpan(targetSpan),
          kind: "expression",
          expression: callHelper(
            "writeInlineSlot",
            [
              ident(sg.objVar, targetSpan),
              inlineSlotIndexExpr(sg, sgMatch.keyIndex, targetSpan),
              rhsTemp,
            ],
            targetSpan,
          ),
        });
        recordTransactionWrite(targetObjExpr, prop, rhsTemp);
        return;
      }
      const valVar = ctx.freshName("$isv");
      tx.hoistedDecls.push(
        letVar(
          valVar,
          ident("undefined", targetSpan),
          targetSpan,
          namedType("unknown", targetSpan),
        ),
      );
      out.push(assignStmt(valVar, rhsTemp, targetSpan));
      let guardVar: string | undefined = undefined;
      if (tx.conditionalDepth > 0) {
        guardVar = ctx.freshName("$isg");
        tx.hoistedDecls.push(
          letVar(
            guardVar,
            bool(false, targetSpan),
            targetSpan,
            namedType("boolean", targetSpan),
          ),
        );
        out.push(assignStmt(guardVar, bool(true, targetSpan), targetSpan));
      }
      tx.pendingStores.push({
        guardVar,
        objVar: sg.objVar,
        valVar,
        cache: ident("undefined", targetSpan),
        span: targetSpan,
        directObjVar: sg.objVar,
        directSlotsVar: sg.slotsVar,
        directKeyIndex: sgMatch.keyIndex,
        directExactOrder: sg.exactOrder,
      });
      recordTransactionWrite(targetObjExpr, prop, rhsTemp);
      return;
    }
    const cache = ctx.sharedPropertyCache(prop, targetSpan, false, true);
    // When this store is the final action of the root transaction (no later
    // statement can bail) and no earlier staged stores are pending, commit
    // directly with `cachedPropertyStore` even inside a terminal `if`/`else`
    // arm, skipping the 50+ instruction staging guard and double store.
    if (canDirectStore && isRootTransaction && tx.pendingStores.length === 0) {
      out.push({
        ...atSpan(targetSpan),
        kind: "if",
        test: un(
          "!",
          callHelper(
            "cachedPropertyStore",
            [objTemp, rhsTemp, cache],
            targetSpan,
          ),
          targetSpan,
        ),
        consequent: breakTo(bailLabel, targetSpan),
        alternate: undefined,
      });
      recordTransactionWrite(targetObjExpr, prop, rhsTemp);
      return;
    }
    const voName = ctx.freshName("$svo");
    const cacheVar = ctx.freshName("$sc");
    out.push(
      constVar(
        voName,
        callHelper(
          "viewObjectValue",
          [
            objTemp,
            propAccess(
              ident("$errors", targetSpan),
              "objectPrototype",
              targetSpan,
            ),
          ],
          targetSpan,
        ),
        targetSpan,
      ),
    );
    out.push(constVar(cacheVar, cache, targetSpan));
    out.push(
      ifStmt(
        bin(
          "!==",
          ident(voName, targetSpan),
          ident("undefined", targetSpan),
          targetSpan,
        ),
        blockOf(
          [
            ifStmt(
              bin(
                "!==",
                propAccess(
                  ident(voName, targetSpan),
                  "internalShape",
                  targetSpan,
                ),
                propAccess(
                  ident(cacheVar, targetSpan),
                  "storeShape",
                  targetSpan,
                ),
                targetSpan,
              ),
              breakTo(bailLabel, targetSpan),
              undefined,
              targetSpan,
            ),
            ifStmt(
              bin(
                "!==",
                propAccess(
                  ident(cacheVar, targetSpan),
                  "storeTransition",
                  targetSpan,
                ),
                ident("undefined", targetSpan),
                targetSpan,
              ),
              breakTo(bailLabel, targetSpan),
              undefined,
              targetSpan,
            ),
          ],
          targetSpan,
        ),
        breakTo(bailLabel, targetSpan),
        targetSpan,
      ),
    );
    const objVar = ctx.freshName("$so");
    const valVar = ctx.freshName("$sv");
    tx.hoistedDecls.push(
      letVar(
        objVar,
        ident("undefined", targetSpan),
        targetSpan,
        namedType("unknown", targetSpan),
      ),
    );
    tx.hoistedDecls.push(
      letVar(
        valVar,
        ident("undefined", targetSpan),
        targetSpan,
        namedType("unknown", targetSpan),
      ),
    );
    let guardVar: string | undefined = undefined;
    if (tx.conditionalDepth > 0 || !isRootTransaction) {
      guardVar = ctx.freshName("$sg");
      tx.hoistedDecls.push(
        letVar(
          guardVar,
          bool(false, targetSpan),
          targetSpan,
          namedType("boolean", targetSpan),
        ),
      );
    }
    out.push(assignStmt(objVar, objTemp, targetSpan));
    out.push(assignStmt(valVar, rhsTemp, targetSpan));
    if (guardVar !== undefined)
      out.push(assignStmt(guardVar, bool(true, targetSpan), targetSpan));
    tx.pendingStores.push({
      guardVar,
      objVar,
      valVar,
      cache,
      span: targetSpan,
    });
    recordTransactionWrite(targetObjExpr, prop, rhsTemp);
  }

  // Bind receiver and parameter scalar object views (guarding live flags once
  // up front so every property access inside the candidate body is branchless).
  const materializedReads: Statement[][] = [];
  const constructing = constructSpec !== undefined;
  /** Guard a deferred object's live flag. A body that stores nothing may still
   * read the object after it was materialized, while it keeps its construct
   * site's shape: keys then occupy inline slots in order. Those bodies get
   * private field variables, refilled from the object when it is not live. */
  function guardScalarBinding(
    binding: ScalarObjectBinding,
  ): ScalarObjectBinding {
    const live = binding.liveVar;
    if (live === undefined) return binding;
    const notLive = un("!", ident(live, callSpan), callSpan);
    const site = binding.constructSite;
    const object = binding.materializedVar;
    if (
      committed ||
      cand.hasMutation ||
      constructing ||
      site === undefined ||
      object === undefined
    ) {
      stmts.push(
        ifStmt(notLive, breakTo(bailLabel, callSpan), undefined, callSpan),
      );
      return binding;
    }
    const matched = ctx.freshName("$smo");
    const narrowed = ctx.freshName("$smr");
    const reads: Statement[] = [
      constVar(
        matched,
        callHelper(
          "matchObjectShape",
          [
            ident(object, callSpan),
            propAccess(site, "constructShape", callSpan),
          ],
          callSpan,
        ),
        callSpan,
      ),
      ifStmt(
        bin(
          "===",
          ident(matched, callSpan),
          ident("undefined", callSpan),
          callSpan,
        ),
        breakTo(bailLabel, callSpan),
        undefined,
        callSpan,
      ),
      constVar(narrowed, ident(matched, callSpan), callSpan),
    ];
    const fields: string[] = [];
    for (let k = 0; k < binding.fieldVars.length; k++) {
      const source = binding.fieldVars[k];
      if (source === undefined) throw "SCALAR_OBJECT_FIELD_INVARIANT";
      const field = ctx.freshName("$smf");
      fields.push(field);
      stmts.push(
        letVar(
          field,
          ident(source, callSpan),
          callSpan,
          namedType("unknown", callSpan),
        ),
      );
      reads.push(
        assignStmt(
          field,
          callHelper(
            "readInlineSlot",
            [ident(narrowed, callSpan), num(k, callSpan)],
            callSpan,
          ),
          callSpan,
        ),
      );
    }
    materializedReads.push(reads);
    stmts.push(ifStmt(notLive, blockOf(reads, callSpan), undefined, callSpan));
    return {
      keys: binding.keys,
      fieldVars: fields,
      constructSite: site,
      materializedVar: object,
    };
  }
  let effectiveReceiverScalar: ScalarObjectBinding | undefined = receiverScalar;
  if (receiverScalar !== undefined) {
    effectiveReceiverScalar = guardScalarBinding(receiverScalar);
    if (
      receiverScalar.localOwned !== true &&
      cand.hasMutation &&
      isRootTransaction
    ) {
      const shadowFields: string[] = [];
      for (let k = 0; k < receiverScalar.fieldVars.length; k++) {
        const srcField = receiverScalar.fieldVars[k];
        if (srcField === undefined) continue;
        const sw = ctx.freshName("$sw");
        shadowFields.push(sw);
        stmts.push(
          letVar(
            sw,
            ident(srcField, callSpan),
            callSpan,
            namedType("unknown", callSpan),
          ),
        );
      }
      shadowReceiverCommit = {
        targetFields: receiverScalar.fieldVars,
        shadowFields,
      };
      effectiveReceiverScalar = {
        keys: receiverScalar.keys,
        fieldVars: shadowFields,
        constructSite: receiverScalar.constructSite,
        materializedVar: receiverScalar.materializedVar,
        localOwned: true,
      };
    }
    scalarBindings.set("$this", effectiveReceiverScalar ?? receiverScalar);
  }
  // Bind parameters to local mutable variables so parameter reassignment stays local.
  for (let i: number = 0; i < cand.parameters.length; i++) {
    const pName = cand.parameters[i];
    if (pName === undefined) continue;
    const argScalar = argScalars !== undefined ? argScalars[i] : undefined;
    const shadowCommit = shadowReceiverCommit;
    const effRecv = effectiveReceiverScalar;
    if (argScalar !== undefined) {
      const guarded = guardScalarBinding(argScalar);
      if (
        shadowCommit !== undefined &&
        effRecv !== undefined &&
        argScalar.fieldVars.length === shadowCommit.targetFields.length &&
        argScalar.fieldVars[0] === shadowCommit.targetFields[0]
      ) {
        scalarBindings.set(pName, effRecv);
      } else {
        scalarBindings.set(pName, guarded);
      }
      continue;
    }
    const varName = ctx.freshName("$ip");
    locals.set(pName, varName);
    const actual = actuals[i];
    stmts.push(
      letVar(
        varName,
        actual === undefined ? ident("undefined", callSpan) : actual,
        callSpan,
        namedType("unknown", callSpan),
      ),
    );
  }

  // Sloppy functions using `this` require an OrdinaryObject receiver to skip boxing.
  const thisIsOrdinaryObject: boolean =
    constructSpec !== undefined ||
    receiverScalar !== undefined ||
    (!cand.strict && cand.usesThis) ||
    receiverIsOrdinaryObject;
  if (
    constructSpec === undefined &&
    receiverScalar === undefined &&
    !cand.strict &&
    cand.usesThis &&
    !receiverIsOrdinaryObject
  ) {
    const guardTest: Expression = receiverFromMethodCache
      ? typeofIs(receiver, "string", callSpan)
      : un("!", callHelper("isOrdinaryObject", [receiver], callSpan), callSpan);
    stmts.push(
      ifStmt(guardTest, breakTo(bailLabel, callSpan), undefined, callSpan),
    );
  }
  if (committed && doneName !== undefined) {
    stmts.push(assignStmt(doneName, bool(true, callSpan), callSpan));
  }

  // Declare body local variables up front (var hoisting & block locals).
  function declareBodyLocals(stmt: Statement): void {
    if (stmt.kind === "variable") {
      for (const decl of stmt.declarations) {
        if (
          decl !== undefined &&
          decl.kind !== "object-binding" &&
          decl.kind !== "array-binding" &&
          !locals.has(decl.name)
        ) {
          const varName = ctx.freshName("$iv");
          locals.set(decl.name, varName);
          stmts.push(
            letVar(
              varName,
              ident("undefined", decl),
              decl,
              namedType("unknown", decl),
            ),
          );
        }
      }
    } else if (stmt.kind === "block") {
      for (const child of stmt.statements)
        if (child !== undefined) declareBodyLocals(child);
    } else if (stmt.kind === "if") {
      declareBodyLocals(stmt.consequent);
      if (stmt.alternate !== undefined) declareBodyLocals(stmt.alternate);
    } else if (stmt.kind === "while") {
      declareBodyLocals(stmt.body);
    } else if (stmt.kind === "switch") {
      for (const clause of stmt.clauses) {
        if (clause === undefined) continue;
        for (const child of clause.statements)
          if (child !== undefined) declareBodyLocals(child);
      }
    }
  }
  declareBodyLocals(cand.body);

  let watchedConstGuarded = false;
  function emitWatchedGuard(out: Statement[], span: Span): void {
    const invalid = ctx.watchedConstInvalid;
    if (invalid === undefined || committed || watchedConstGuarded) return;
    out.push(ifStmt(invalid(span), breakTo(bailLabel, span), undefined, span));
    if (localCondDepth === 0 && !sawConditionalReturn)
      watchedConstGuarded = true;
  }

  function isPrimitiveLiteralExpr(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    if (
      raw.kind === "number" ||
      raw.kind === "boolean" ||
      raw.kind === "string" ||
      raw.kind === "null"
    )
      return true;
    if (
      raw.kind === "unary" &&
      raw.operator === "-" &&
      unwrapGroup(raw.operand).kind === "number"
    )
      return true;
    return false;
  }

  function emitIntoTemp(
    out: Statement[],
    expr: Expression,
    span: Span,
  ): Expression {
    const name = ctx.freshName("$it");
    out.push(constVar(name, expr, span, namedType("unknown", span)));
    return ident(name, span);
  }

  function emitIntoNumberTemp(
    out: Statement[],
    expr: Expression,
    span: Span,
  ): Expression {
    const name = ctx.freshName("$itn");
    out.push(constVar(name, expr, span, namedType("number", span)));
    return ident(name, span);
  }

  function isKnownNumberExpr(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    if (raw.kind === "number") return true;
    if (committed) return false;
    if (
      raw.kind === "unary" &&
      (raw.operator === "+" || raw.operator === "-" || raw.operator === "~")
    )
      return true;
    if (
      raw.kind === "binary" &&
      (raw.operator === "+" ||
        raw.operator === "-" ||
        raw.operator === "*" ||
        raw.operator === "/" ||
        raw.operator === "%" ||
        raw.operator === "&" ||
        raw.operator === "|" ||
        raw.operator === "^" ||
        raw.operator === "<<" ||
        raw.operator === ">>" ||
        raw.operator === ">>>")
    )
      return true;
    return false;
  }

  function isKnownNonBigIntExpr(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    switch (raw.kind) {
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "object":
      case "array":
      case "new":
      case "function-expression":
      case "arrow":
      case "regexp":
        return true;
      case "identifier":
        return raw.name === "undefined";
      case "unary":
        return (
          raw.operator === "!" ||
          raw.operator === "typeof" ||
          raw.operator === "void" ||
          raw.operator === "delete" ||
          raw.operator === "+" ||
          raw.operator === "-" ||
          raw.operator === "~"
        );
      case "binary":
        return (
          isBooleanResultExpr(raw) ||
          (!committed && isArithmeticBinary(raw.operator))
        );
      default:
        return false;
    }
  }

  function emitStrictEqual(
    lt: Expression,
    rt: Expression,
    rawLeft: Expression,
    rawRight: Expression,
    span: Span,
  ): Expression {
    const fast = bin("===", lt, rt, span);
    if (isKnownNonBigIntExpr(rawLeft) || isKnownNonBigIntExpr(rawRight))
      return fast;
    // Pointer/primitive equality matches JS `===` for every value except two
    // distinct BigIntValue records with equal numeric value. Short-circuit on
    // non-tag-5 operands (zero heap dereference) or an OrdinaryObject left
    // operand before falling back to `scriptStrictEqual`.
    const nonBigInt = bin(
      "||",
      bin(
        "||",
        bin(
          "===",
          callHelper("objectReferenceOrUndefined", [lt], span),
          ident("undefined", span),
          span,
        ),
        bin(
          "===",
          callHelper("objectReferenceOrUndefined", [rt], span),
          ident("undefined", span),
          span,
        ),
        span,
      ),
      callHelper("isOrdinaryObject", [lt], span),
      span,
    );
    return {
      ...atSpan(span),
      kind: "conditional",
      test: fast,
      consequent: bool(true, span),
      alternate: {
        ...atSpan(span),
        kind: "conditional",
        test: nonBigInt,
        consequent: bool(false, span),
        alternate: callHelper("scriptStrictEqual", [lt, rt], span),
      },
    };
  }

  function emitBooleanFromTemp(
    out: Statement[],
    val: Expression,
    span: Span,
  ): Expression {
    if (ctx.htmlDDAObjects) {
      if (committed) {
        return callHelper(
          "scriptBoolean",
          [val, propAccess(ident("$global", span), "object", span)],
          span,
        );
      }
      // Bail if object when HTMLDDA is enabled.
      out.push({
        ...atSpan(span),
        kind: "if",
        test: callHelper("isOrdinaryObject", [val], span),
        consequent: breakTo(bailLabel, span),
        alternate: undefined,
      });
    }
    const bName = ctx.freshName("$ib");
    out.push(letVar(bName, bool(true, span), span, namedType("boolean", span)));
    const nonObjectFallback: Statement = committed
      ? assignStmt(
          bName,
          callHelper(
            "scriptBoolean",
            [val, propAccess(ident("$global", span), "object", span)],
            span,
          ),
          span,
        )
      : breakTo(bailLabel, span);
    // Fast inline ToBoolean for undefined, null, boolean, number, string, object.
    // Objects (when !htmlDDAObjects) are always truthy.
    out.push({
      ...atSpan(span),
      kind: "if",
      test: bin(
        "||",
        bin("===", val, ident("undefined", span), span),
        bin("===", val, { ...atSpan(span), kind: "null" }, span),
        span,
      ),
      consequent: assignStmt(bName, bool(false, span), span),
      alternate: {
        ...atSpan(span),
        kind: "if",
        test: typeofIs(val, "boolean", span),
        consequent: assignStmt(
          bName,
          bin("===", val, bool(true, span), span),
          span,
        ),
        alternate: {
          ...atSpan(span),
          kind: "if",
          test: typeofIs(val, "number", span),
          consequent: assignStmt(
            bName,
            bin(
              "&&",
              bin("!==", asNumber(val, span), num(0, span), span),
              bin("===", asNumber(val, span), asNumber(val, span), span),
              span,
            ),
            span,
          ),
          alternate: {
            ...atSpan(span),
            kind: "if",
            test: un("!", callHelper("isOrdinaryObject", [val], span), span),
            consequent: nonObjectFallback,
            alternate: undefined,
          },
        },
      },
    });
    return ident(bName, span);
  }

  let lastExprIsBoolean: boolean = false;

  function emitBoolean(
    out: Statement[],
    expr: Expression,
    span: Span,
  ): Expression {
    if (lookupScalarBinding(expr) !== undefined) return bool(true, span);
    lastExprIsBoolean = false;
    const rawVal = emitExpr(out, expr, false, true);
    if (rawVal === undefined) return bool(false, span);
    if (lastExprIsBoolean || isBooleanResultExpr(expr)) return rawVal;
    const val = emitIntoTemp(out, rawVal, span);
    return emitBooleanFromTemp(out, val, span);
  }

  function emitPropertyRead(
    out: Statement[],
    obj: Expression,
    prop: string,
    span: Span,
    method: boolean,
    objExpr: Expression | undefined = undefined,
  ): Expression {
    if (!method && objExpr !== undefined) {
      const sgMatch = lookupInlineShapeGroup(objExpr, prop);
      if (sgMatch !== undefined) {
        const sg = sgMatch.group;
        const slotIdx = inlineSlotIndexExpr(sg, sgMatch.keyIndex, span);
        if (sg.narrowed) {
          return emitIntoTemp(
            out,
            callHelper(
              "readInlineSlot",
              [ident(sg.objVar, span), slotIdx],
              span,
            ),
            span,
          );
        }
        const valName = ctx.freshName("$ipr");
        out.push(
          letVar(
            valName,
            ident("undefined", span),
            span,
            namedType("unknown", span),
          ),
        );
        const cache = ctx.sharedPropertyCache(prop, span, false, false);
        const slowOut: Statement[] = [
          assignStmt(icCleanName, bool(false, span), span),
          assignStmt(
            valName,
            fallbackPropertyReadExpr(obj, prop, cache, span),
            span,
          ),
        ];
        revalidateInlineShapeGroups(slowOut, span);
        out.push(
          ifStmt(
            bin("!==", ident(sg.objVar, span), ident("undefined", span), span),
            assignStmt(
              valName,
              callHelper(
                "readInlineSlot",
                [ident(sg.objVar, span), slotIdx],
                span,
              ),
              span,
            ),
            blockOf(slowOut, span),
            span,
          ),
        );
        return ident(valName, span);
      }
    }
    if (prop === "length" && !method) {
      ctx.markElementAccess();
      const lenName = ctx.freshName("$il");
      out.push(
        letVar(
          lenName,
          ident("undefined", span),
          span,
          namedType("unknown", span),
        ),
      );
      const cache = ctx.sharedPropertyCache("length", span, false, false);
      const lengthMiss: Statement = committed
        ? blockOf(
            [
              assignStmt(icCleanName, bool(false, span), span),
              assignStmt(
                lenName,
                fallbackPropertyReadExpr(obj, "length", cache, span),
                span,
              ),
            ],
            span,
          )
        : breakTo(bailLabel, span);
      const fallback: Statement[] = [
        assignStmt(
          lenName,
          callHelper("packedArrayLength", [ident("$errors", span), obj], span),
          span,
        ),
        {
          ...atSpan(span),
          kind: "if",
          test: callHelper(
            "absentElementValue",
            [ident(lenName, span), ident("$errors", span)],
            span,
          ),
          consequent: blockOf(
            [
              assignStmt(
                lenName,
                callHelper("cachedOwnPropertyValue", [obj, cache], span),
                span,
              ),
              {
                ...atSpan(span),
                kind: "if",
                test: callHelper(
                  "absentPropertyValue",
                  [ident(lenName, span), cache],
                  span,
                ),
                consequent: lengthMiss,
                alternate: undefined,
              },
            ],
            span,
          ),
          alternate: undefined,
        },
      ];
      out.push({
        ...atSpan(span),
        kind: "if",
        test: typeofIs(obj, "string", span),
        consequent: assignStmt(
          lenName,
          propAccess(asString(obj, span), "length", span),
          span,
        ),
        alternate: blockOf(fallback, span),
      });
      return ident(lenName, span);
    }

    const cache = ctx.sharedPropertyCache(prop, span, method, false);
    const valName = ctx.freshName("$ipr");
    out.push(
      letVar(
        valName,
        callHelper(
          method ? "cachedInheritedPropertyValue" : "cachedOwnPropertyValue",
          [obj, cache],
          span,
        ),
        span,
        namedType("unknown", span),
      ),
    );
    if (committed) {
      const slowStmts: Statement[] = [
        assignStmt(icCleanName, bool(false, span), span),
        assignStmt(
          valName,
          fallbackPropertyReadExpr(obj, prop, cache, span),
          span,
        ),
      ];
      revalidateInlineShapeGroups(slowStmts, span);
      const slowAssign = blockOf(slowStmts, span);
      if (method) {
        out.push(
          ifStmt(
            callHelper(
              "absentPropertyValue",
              [ident(valName, span), cache],
              span,
            ),
            slowAssign,
            undefined,
            span,
          ),
        );
      } else {
        // Any own-cache miss (inherited property or getter) marks committed
        // read caches dirty so a getter or prototype-mutated read is never
        // served from stale `$ifw` values.
        const fallbackStmts: Statement[] = [
          assignStmt(
            valName,
            fallbackPropertyReadExpr(obj, prop, cache, span),
            span,
          ),
        ];
        revalidateInlineShapeGroups(fallbackStmts, span);
        out.push(
          ifStmt(
            callHelper(
              "absentPropertyValue",
              [ident(valName, span), cache],
              span,
            ),
            blockOf(
              [
                assignStmt(icCleanName, bool(false, span), span),
                assignStmt(
                  valName,
                  callHelper(
                    "cachedInheritedPropertyValue",
                    [obj, cache],
                    span,
                  ),
                  span,
                ),
                ifStmt(
                  callHelper(
                    "absentPropertyValue",
                    [ident(valName, span), cache],
                    span,
                  ),
                  blockOf(fallbackStmts, span),
                  undefined,
                  span,
                ),
              ],
              span,
            ),
            undefined,
            span,
          ),
        );
      }
      return ident(valName, span);
    }
    out.push(
      ifStmt(
        callHelper("absentPropertyValue", [ident(valName, span), cache], span),
        breakTo(bailLabel, span),
        undefined,
        span,
      ),
    );
    return ident(valName, span);
  }

  function emitCommittedPropertyWrite(
    out: Statement[],
    objTemp: Expression,
    prop: string,
    rhsTemp: Expression,
    targetSpan: Span,
    targetObjExpr: Expression,
  ): void {
    writtenProps.add(prop);
    thisReads.delete(prop);
    globalChainReads.clear();
    if (isCanonicalIndexKey(prop)) {
      markCommittedDirty(out, targetSpan);
      out.push(
        fallbackIndexWriteStmt(
          ctx,
          objTemp,
          str(prop, targetSpan),
          rhsTemp,
          cand.strict,
          targetSpan,
        ),
      );
      revalidateInlineShapeGroups(out, targetSpan);
      return;
    }
    const sgMatch = lookupInlineShapeGroup(targetObjExpr, prop);
    if (sgMatch !== undefined && sgMatch.writable) {
      const sg = sgMatch.group;
      const cache = ctx.sharedPropertyCache(prop, targetSpan, false, true);
      const slowStmts: Statement[] = [
        assignStmt(icCleanName, bool(false, targetSpan), targetSpan),
        fallbackPropertyWriteStmt(
          objTemp,
          prop,
          cache,
          rhsTemp,
          cand.strict,
          targetSpan,
        ),
      ];
      revalidateInlineShapeGroups(slowStmts, targetSpan);
      out.push(
        ifStmt(
          bin(
            "!==",
            ident(sg.objVar, targetSpan),
            ident("undefined", targetSpan),
            targetSpan,
          ),
          {
            ...atSpan(targetSpan),
            kind: "expression",
            expression: callHelper(
              "writeInlineSlot",
              [
                ident(sg.objVar, targetSpan),
                inlineSlotIndexExpr(sg, sgMatch.keyIndex, targetSpan),
                rhsTemp,
              ],
              targetSpan,
            ),
          },
          blockOf(slowStmts, targetSpan),
          targetSpan,
        ),
      );
      if (
        unwrapGroup(targetObjExpr).kind === "this" &&
        localCondDepth === 0 &&
        !sawConditionalReturn &&
        prop !== "length"
      ) {
        const fwdName = hoistReadVar(out, "$ifw", rhsTemp, targetSpan);
        thisReads.set(prop, fwdName);
      }
      return;
    }
    const cache = ctx.sharedPropertyCache(prop, targetSpan, false, true);
    out.push(
      ifStmt(
        un(
          "!",
          callHelper(
            "cachedPropertyStore",
            [objTemp, rhsTemp, cache],
            targetSpan,
          ),
          targetSpan,
        ),
        blockOf(
          [
            assignStmt(icCleanName, bool(false, targetSpan), targetSpan),
            fallbackPropertyWriteStmt(
              objTemp,
              prop,
              cache,
              rhsTemp,
              cand.strict,
              targetSpan,
            ),
          ],
          targetSpan,
        ),
        undefined,
        targetSpan,
      ),
    );
    revalidateInlineShapeGroups(out, targetSpan);
    if (
      unwrapGroup(targetObjExpr).kind === "this" &&
      localCondDepth === 0 &&
      !sawConditionalReturn &&
      prop !== "length"
    ) {
      const fwdName = hoistReadVar(out, "$ifw", rhsTemp, targetSpan);
      thisReads.set(prop, fwdName);
    }
  }

  function emitCommittedIndexWrite(
    out: Statement[],
    objTemp: Expression,
    keyTemp: Expression,
    rhsTemp: Expression,
    span: Span,
  ): void {
    clearAllReads();
    ctx.markElementAccess();
    ctx.markFallbackFlags(1);
    const hitName = ctx.freshName("$iwh");
    out.push(
      letVar(hitName, bool(false, span), span, namedType("boolean", span)),
    );
    const numKey = asNumber(keyTemp, span);
    const idxName = ctx.freshName("$iix");
    out.push(
      ifStmt(
        typeofIs(keyTemp, "number", span),
        blockOf(
          [
            constVar(idxName, bin(">>>", numKey, num(0, span), span), span),
            ifStmt(
              bin("===", numKey, ident(idxName, span), span),
              ifStmt(
                callHelper(
                  "storePackedNumberElement",
                  [
                    ident("$errors", span),
                    objTemp,
                    ident(idxName, span),
                    rhsTemp,
                  ],
                  span,
                ),
                assignStmt(hitName, bool(true, span), span),
                ifStmt(
                  callHelper(
                    "storePackedGeneralElement",
                    [
                      ident("$errors", span),
                      objTemp,
                      ident(idxName, span),
                      rhsTemp,
                    ],
                    span,
                  ),
                  assignStmt(hitName, bool(true, span), span),
                  undefined,
                  span,
                ),
                span,
              ),
              undefined,
              span,
            ),
          ],
          span,
        ),
        undefined,
        span,
      ),
    );
    out.push(
      ifStmt(
        un("!", ident(hitName, span), span),
        blockOf(
          [
            assignStmt(icCleanName, bool(false, span), span),
            fallbackIndexWriteStmt(
              ctx,
              objTemp,
              keyTemp,
              rhsTemp,
              cand.strict,
              span,
            ),
          ],
          span,
        ),
        undefined,
        span,
      ),
    );
  }

  function emitScalarMethodLookup(
    out: Statement[],
    site: Expression,
    propName: string,
    span: Span,
  ): Expression {
    const cache = ctx.sharedPropertyCache(propName, span, true, false);
    const shapeName = ctx.freshName("$ish");
    out.push(
      constVar(shapeName, propAccess(site, "constructShape", span), span),
    );
    const cached = bin(
      "&&",
      bin("!==", ident(shapeName, span), ident("undefined", span), span),
      bin(
        "&&",
        bin(
          "===",
          ident(shapeName, span),
          propAccess(cache, "inheritedShape", span),
          span,
        ),
        bin(
          "&&",
          bin(
            "===",
            propAccess(
              propAccess(cache, "inheritedEpochs", span),
              "propertyEpochTick",
              span,
            ),
            propAccess(cache, "inheritedEpoch", span),
            span,
          ),
          bin(
            "===",
            propAccess(cache, "inheritedSlot", span),
            num(0, span),
            span,
          ),
          span,
        ),
        span,
      ),
      span,
    );
    // Bailing out of a miss would materialize the object for good.
    out.push(
      ifStmt(
        un(
          "!",
          bin(
            "||",
            cached,
            callHelper(
              "warmConstructedMethod",
              [site, str(propName, span), ident("$errors", span), cache],
              span,
            ),
            span,
          ),
          span,
        ),
        breakTo(bailLabel, span),
        undefined,
        span,
      ),
    );
    return emitIntoTemp(out, propAccess(cache, "inheritedValue", span), span);
  }

  function emitIndexRead(
    out: Statement[],
    obj: Expression,
    key: Expression,
    span: Span,
  ): Expression {
    ctx.markElementAccess();
    if (committed) {
      const valName = ctx.freshName("$iel");
      const hitName = ctx.freshName("$irh");
      const idxName = ctx.freshName("$iix");
      const numKey = asNumber(key, span);
      out.push(
        letVar(
          valName,
          ident("undefined", span),
          span,
          namedType("unknown", span),
        ),
      );
      out.push(
        letVar(hitName, bool(false, span), span, namedType("boolean", span)),
      );
      out.push(
        ifStmt(
          typeofIs(key, "number", span),
          blockOf(
            [
              constVar(idxName, bin(">>>", numKey, num(0, span), span), span),
              ifStmt(
                bin("===", numKey, ident(idxName, span), span),
                blockOf(
                  [
                    assignStmt(
                      valName,
                      callHelper(
                        "packedNumberElement",
                        [ident("$errors", span), obj, ident(idxName, span)],
                        span,
                      ),
                      span,
                    ),
                    ifStmt(
                      callHelper(
                        "absentElementValue",
                        [ident(valName, span), ident("$errors", span)],
                        span,
                      ),
                      assignStmt(
                        valName,
                        callHelper(
                          "packedGeneralElement",
                          [ident("$errors", span), obj, ident(idxName, span)],
                          span,
                        ),
                        span,
                      ),
                      undefined,
                      span,
                    ),
                    ifStmt(
                      un(
                        "!",
                        callHelper(
                          "absentElementValue",
                          [ident(valName, span), ident("$errors", span)],
                          span,
                        ),
                        span,
                      ),
                      assignStmt(hitName, bool(true, span), span),
                      undefined,
                      span,
                    ),
                  ],
                  span,
                ),
                undefined,
                span,
              ),
            ],
            span,
          ),
          undefined,
          span,
        ),
      );
      out.push(
        ifStmt(
          un("!", ident(hitName, span), span),
          blockOf(
            [
              assignStmt(icCleanName, bool(false, span), span),
              assignStmt(valName, fallbackIndexReadExpr(obj, key, span), span),
            ],
            span,
          ),
          undefined,
          span,
        ),
      );
      return ident(valName, span);
    }
    // Guard numeric key up front.
    out.push({
      ...atSpan(span),
      kind: "if",
      test: un("!", typeofIs(key, "number", span), span),
      consequent: breakTo(bailLabel, span),
      alternate: undefined,
    });
    const numKey = asNumber(key, span);
    const valName = ctx.freshName("$iel");
    const idxName = ctx.freshName("$iix");
    out.push(
      letVar(
        valName,
        ident("undefined", span),
        span,
        namedType("unknown", span),
      ),
    );
    out.push(constVar(idxName, bin(">>>", numKey, num(0, span), span), span));
    out.push(
      ifStmt(
        bin("!==", numKey, ident(idxName, span), span),
        breakTo(bailLabel, span),
        undefined,
        span,
      ),
    );
    out.push(
      assignStmt(
        valName,
        callHelper(
          "packedAnyElement",
          [ident("$errors", span), obj, ident(idxName, span)],
          span,
        ),
        span,
      ),
    );
    out.push(
      ifStmt(
        callHelper(
          "absentElementValue",
          [ident(valName, span), ident("$errors", span)],
          span,
        ),
        breakTo(bailLabel, span),
        undefined,
        span,
      ),
    );
    return ident(valName, span);
  }

  let emitFailed: boolean = false;

  function emitExpr(
    out: Statement[],
    expr: Expression,
    allowNestedMutation: boolean = false,
    wantBoolean: boolean = false,
  ): Expression | undefined {
    if (emitFailed) return undefined;
    switch (expr.kind) {
      case "number":
        return num(expr.value, expr);
      case "boolean":
        return bool(expr.value, expr);
      case "string":
        return str(expr.value, expr);
      case "null":
        return { ...atSpan(expr), kind: "null" };
      case "this":
        if (scalarBindings.has("$this")) {
          emitFailed = true;
          return undefined;
        }
        return receiver;
      case "group":
        return emitExpr(out, expr.expression, allowNestedMutation, wantBoolean);
      case "identifier": {
        if (expr.name === "undefined") return ident("undefined", expr);
        if (scalarBindings.has(expr.name)) {
          emitFailed = true;
          return undefined;
        }
        const local = locals.get(expr.name);
        if (local !== undefined) return ident(local, expr);
        const resolved = ctx.emitFreeIdentifier(
          out,
          expr.name,
          expr,
          committed ? undefined : bailLabel,
          cand.strict,
          committed ? icCleanName : undefined,
        );
        if (resolved === undefined) {
          emitFailed = true;
          return undefined;
        }
        return resolved;
      }
      case "member": {
        const scalarObj = lookupScalarBinding(expr.object);
        if (scalarObj !== undefined && !expr.optional && !expr.private) {
          const fieldIdx = scalarObj.keys.indexOf(expr.property);
          if (fieldIdx >= 0) {
            const fv = scalarObj.fieldVars[fieldIdx];
            if (fv !== undefined) return ident(fv, expr);
          }
          const site = scalarObj.constructSite;
          if (site !== undefined) {
            out.push(
              ifStmt(
                un(
                  "!",
                  bin(
                    "&&",
                    bin(
                      "!==",
                      propAccess(site, "constructCtor", expr),
                      ident("undefined", expr),
                      expr,
                    ),
                    bin(
                      "===",
                      propAccess(site, "constructEpoch", expr),
                      propAccess(
                        propAccess(site, "constructEpochRef", expr),
                        "propertyEpochTick",
                        expr,
                      ),
                      expr,
                    ),
                    expr,
                  ),
                  expr,
                ),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            const protoTemp = emitIntoTemp(
              out,
              propAccess(site, "constructProto", expr),
              expr,
            );
            return emitPropertyRead(out, protoTemp, expr.property, expr, false);
          }
          emitFailed = true;
          return undefined;
        }
        if (!committed && writtenProps.has(expr.property)) {
          const bKey = exprBaseKey(expr.object);
          const fwd = forwarded.get(expr.property);
          if (bKey !== undefined && fwd !== undefined && fwd.baseKey === bKey) {
            return fwd.value;
          }
          emitFailed = true;
          return undefined;
        }
        if (!expr.optional && !expr.private) {
          const lookupWatched = ctx.lookupWatchedConstant;
          const watchedMember =
            lookupWatched !== undefined ? lookupWatched(expr) : undefined;
          if (
            watchedMember !== undefined &&
            !locals.has(watchedMember.rootName) &&
            !committed &&
            ctx.watchedConstInvalid !== undefined
          ) {
            emitWatchedGuard(out, expr);
            return watchedMember.expr;
          }
          const revProps: string[] = [expr.property];
          let baseExpr: Expression = expr.object;
          let chainOk = !writtenProps.has(expr.property);
          while (
            chainOk &&
            baseExpr.kind === "member" &&
            !baseExpr.optional &&
            !baseExpr.private &&
            revProps.length < 4
          ) {
            if (writtenProps.has(baseExpr.property)) {
              chainOk = false;
              break;
            }
            revProps.push(baseExpr.property);
            baseExpr = baseExpr.object;
          }
          if (
            chainOk &&
            baseExpr.kind === "identifier" &&
            baseExpr.name !== "undefined" &&
            !locals.has(baseExpr.name)
          ) {
            const props: string[] = [];
            for (let i = revProps.length - 1; i >= 0; i--) {
              const p = revProps[i];
              if (p !== undefined) props.push(p);
            }
            const chainKey = baseExpr.name + "." + props.join(".");
            const existingChain = globalChainReads.get(chainKey);
            if (existingChain !== undefined) {
              if (!committed) return ident(existingChain, expr);
              const valName = ctx.freshName("$igcv");
              out.push(
                letVar(
                  valName,
                  ident(existingChain, expr),
                  expr,
                  namedType("unknown", expr),
                ),
              );
              const missOut: Statement[] = [];
              const reRead = ctx.emitGlobalChain(
                missOut,
                baseExpr.name,
                baseExpr,
                props,
                expr,
                undefined,
                cand.strict,
                icCleanName,
              );
              if (reRead !== undefined) {
                missOut.push(assignStmt(valName, reRead, expr));
                out.push(
                  ifStmt(
                    un("!", ident(icCleanName, expr), expr),
                    blockOf(missOut, expr),
                    undefined,
                    expr,
                  ),
                );
                return ident(valName, expr);
              }
            }
            const cached = ctx.emitGlobalChain(
              out,
              baseExpr.name,
              baseExpr,
              props,
              expr,
              committed ? undefined : bailLabel,
              cand.strict,
              committed ? icCleanName : undefined,
            );
            if (cached !== undefined) {
              if (isPrimitiveLiteralExpr(cached)) return cached;
              if (localCondDepth === 0 && !sawConditionalReturn) {
                const name = hoistReadVar(out, "$igc", cached, expr);
                globalChainReads.set(chainKey, name);
                if (!committed && exportedReadsOut !== undefined)
                  exportedReadsOut.globalChains.set(chainKey, name);
                return ident(name, expr);
              }
              return cached;
            }
          }
        }
        const isCacheableThisProp: boolean =
          !expr.optional &&
          !expr.private &&
          unwrapGroup(expr.object).kind === "this" &&
          (committed
            ? expr.property !== "length" && !isCanonicalIndexKey(expr.property)
            : !writtenProps.has(expr.property));
        if (isCacheableThisProp) {
          const existingProp = thisReads.get(expr.property);
          if (existingProp !== undefined) {
            if (!committed) return ident(existingProp, expr);
            const valName = ctx.freshName("$ipr");
            out.push(
              letVar(
                valName,
                ident(existingProp, expr),
                expr,
                namedType("unknown", expr),
              ),
            );
            const missOut: Statement[] = [];
            const reRead = emitPropertyRead(
              missOut,
              receiver,
              expr.property,
              expr,
              false,
            );
            missOut.push(assignStmt(valName, reRead, expr));
            out.push(
              ifStmt(
                un("!", ident(icCleanName, expr), expr),
                blockOf(missOut, expr),
                undefined,
                expr,
              ),
            );
            return ident(valName, expr);
          }
        }
        const obj = emitExpr(out, expr.object);
        if (obj === undefined) return undefined;
        const objTemp = emitIntoTemp(out, obj, expr.object);
        const readVal = emitPropertyRead(
          out,
          objTemp,
          expr.property,
          expr,
          false,
          expr.object,
        );
        if (
          isCacheableThisProp &&
          localCondDepth === 0 &&
          !sawConditionalReturn
        ) {
          const name = hoistReadVar(out, "$ifw", readVal, expr);
          thisReads.set(expr.property, name);
          if (!committed && exportedReadsOut !== undefined)
            exportedReadsOut.thisProps.set(expr.property, name);
          return ident(name, expr);
        }
        return readVal;
      }
      case "index": {
        const obj = emitExpr(out, expr.object);
        const key = emitExpr(out, expr.index);
        if (obj === undefined || key === undefined) return undefined;
        const objTemp = emitIntoTemp(out, obj, expr.object);
        const keyTemp = emitIntoTemp(out, key, expr.index);
        return emitIndexRead(out, objTemp, keyTemp, expr);
      }
      case "unary": {
        if (expr.operator === "void") {
          const operand = emitExpr(out, expr.operand);
          if (operand === undefined) return undefined;
          return ident("undefined", expr);
        }
        if (expr.operator === "!") {
          if (lookupScalarBinding(expr.operand) !== undefined)
            return bool(false, expr);
          const b = emitBoolean(out, expr.operand, expr);
          return un("!", b, expr);
        }
        if (expr.operator === "typeof") {
          if (lookupScalarBinding(expr.operand) !== undefined)
            return str("object", expr);
          const operand = emitExpr(out, expr.operand);
          if (operand === undefined) return undefined;
          const t = emitIntoTemp(out, operand, expr.operand);
          const tyName = ctx.freshName("$ity");
          out.push(
            letVar(
              tyName,
              str("undefined", expr),
              expr,
              namedType("string", expr),
            ),
          );
          const typeofMiss: Statement = committed
            ? assignStmt(
                tyName,
                callHelper(
                  "objectValueTypeof",
                  [t, propAccess(ident("$global", expr), "object", expr)],
                  expr,
                ),
                expr,
              )
            : breakTo(bailLabel, expr);
          out.push(
            ifStmt(
              bin("===", t, ident("undefined", expr), expr),
              assignStmt(tyName, str("undefined", expr), expr),
              ifStmt(
                typeofIs(t, "number", expr),
                assignStmt(tyName, str("number", expr), expr),
                ifStmt(
                  typeofIs(t, "string", expr),
                  assignStmt(tyName, str("string", expr), expr),
                  ifStmt(
                    typeofIs(t, "boolean", expr),
                    assignStmt(tyName, str("boolean", expr), expr),
                    ifStmt(
                      bin("===", t, { ...atSpan(expr), kind: "null" }, expr),
                      assignStmt(tyName, str("object", expr), expr),
                      typeofMiss,
                      expr,
                    ),
                    expr,
                  ),
                  expr,
                ),
                expr,
              ),
              expr,
            ),
          );
          return ident(tyName, expr);
        }
        const operand = emitExpr(out, expr.operand);
        if (operand === undefined) return undefined;
        const t = emitIntoTemp(out, operand, expr.operand);
        if (committed) {
          const resName = ctx.freshName("$iun");
          out.push(
            letVar(
              resName,
              ident("undefined", expr),
              expr,
              namedType("unknown", expr),
            ),
          );
          const n = asNumber(t, expr);
          const fastVal =
            expr.operator === "+" ? n : un(expr.operator, n, expr);
          out.push(
            ifStmt(
              typeofIs(t, "number", expr),
              assignStmt(resName, fastVal, expr),
              blockOf(
                [
                  assignStmt(icCleanName, bool(false, expr), expr),
                  assignStmt(
                    resName,
                    fallbackUnaryExpr(ctx, expr.operator, t, expr),
                    expr,
                  ),
                ],
                expr,
              ),
              expr,
            ),
          );
          return ident(resName, expr);
        }
        out.push({
          ...atSpan(expr),
          kind: "if",
          test: un("!", typeofIs(t, "number", expr), expr),
          consequent: breakTo(bailLabel, expr),
          alternate: undefined,
        });
        const n = asNumber(t, expr);
        if (expr.operator === "+") return n;
        return un(expr.operator, n, expr);
      }
      case "binary": {
        if (expr.operator === "&&" || expr.operator === "||") {
          const bothBool =
            isBooleanResultExpr(expr.left) && isBooleanResultExpr(expr.right);
          const left = emitExpr(out, expr.left);
          if (left === undefined) return undefined;
          const resName = ctx.freshName("$ilg");
          out.push(
            letVar(
              resName,
              left,
              expr,
              namedType(bothBool ? "boolean" : "unknown", expr),
            ),
          );
          const test = bothBool
            ? ident(resName, expr)
            : isBooleanResultExpr(expr.left)
              ? bin("===", ident(resName, expr), bool(true, expr), expr)
              : emitBooleanFromTemp(out, ident(resName, expr), expr);
          const savedWritten = cloneStringSet(writtenProps);
          const savedFwd = cloneForwardedMap(forwarded);
          const savedThisReads = cloneStringMap(thisReads);
          const savedGlobalChains = cloneStringMap(globalChainReads);
          const savedClearGen = clearGeneration;
          tx.conditionalDepth++;
          localCondDepth++;
          const rhsStmts: Statement[] = [];
          const right = emitExpr(rhsStmts, expr.right);
          localCondDepth--;
          tx.conditionalDepth--;
          if (right === undefined) return undefined;
          rhsStmts.push(assignStmt(resName, right, expr));
          thisReads.clear();
          globalChainReads.clear();
          if (clearGeneration === savedClearGen) {
            for (const [k, v] of savedThisReads) {
              if (!writtenProps.has(k)) thisReads.set(k, v);
            }
            if (writtenProps.size === savedWritten.size) {
              for (const [k, v] of savedGlobalChains)
                globalChainReads.set(k, v);
            }
          }
          for (const p of writtenProps) {
            if (!savedWritten.has(p)) {
              forwarded.delete(p);
              invalidateForwardedBase("this." + p);
              if (exportedReadsOut !== undefined)
                exportedReadsOut.thisProps.delete(p);
            }
          }
          for (const [k, v] of savedFwd) {
            if (!writtenProps.has(k) && !forwarded.has(k)) forwarded.set(k, v);
          }
          const branchTest: Expression =
            expr.operator === "&&" ? test : un("!", test, expr);
          out.push(
            ifStmt(branchTest, blockOf(rhsStmts, expr), undefined, expr),
          );
          return ident(resName, expr);
        }
        if (expr.operator === "===" || expr.operator === "!==") {
          if (
            (lookupScalarBinding(expr.left) !== undefined &&
              isNullishLiteralExpr(expr.right)) ||
            (lookupScalarBinding(expr.right) !== undefined &&
              isNullishLiteralExpr(expr.left))
          ) {
            return bool(expr.operator === "!==", expr);
          }
          const rawL = unwrapGroup(expr.left);
          const rawR = unwrapGroup(expr.right);
          if (
            rawL.kind === "unary" &&
            rawL.operator === "typeof" &&
            rawR.kind === "string" &&
            (rawR.value === "number" ||
              rawR.value === "string" ||
              rawR.value === "boolean")
          ) {
            const operand = emitExpr(out, rawL.operand);
            if (operand === undefined) return undefined;
            const t = emitIntoTemp(out, operand, rawL.operand);
            const match = typeofIs(t, rawR.value, expr);
            return expr.operator === "===" ? match : un("!", match, expr);
          }
          const lookupWatched = ctx.lookupWatchedConstant;
          const checkWatched = ctx.watchedConstValid;
          const watchedStrictR =
            lookupWatched !== undefined ? lookupWatched(expr.right) : undefined;
          if (
            watchedStrictR !== undefined &&
            watchedStrictR.isNumber &&
            !locals.has(watchedStrictR.rootName)
          ) {
            const isNeq = expr.operator === "!==";
            if (!committed && ctx.watchedConstInvalid !== undefined) {
              const leftVal = emitExpr(out, expr.left);
              if (leftVal === undefined) return undefined;
              emitWatchedGuard(out, expr);
              if (isKnownNumberExpr(expr.left)) {
                return bin(
                  isNeq ? "!==" : "===",
                  leftVal,
                  watchedStrictR.expr,
                  expr,
                );
              }
              const lt = emitIntoTemp(out, leftVal, expr.left);
              return isNeq
                ? bin(
                    "||",
                    un("!", typeofIs(lt, "number", expr), expr),
                    bin("!==", asNumber(lt, expr), watchedStrictR.expr, expr),
                    expr,
                  )
                : bin(
                    "&&",
                    typeofIs(lt, "number", expr),
                    bin("===", asNumber(lt, expr), watchedStrictR.expr, expr),
                    expr,
                  );
            }
            if (committed && checkWatched !== undefined) {
              const leftVal = emitExpr(out, expr.left);
              if (leftVal === undefined) return undefined;
              const lt = emitIntoTemp(out, leftVal, expr.left);
              const eqName = ctx.freshName("$ise");
              out.push(
                letVar(
                  eqName,
                  bool(false, expr),
                  expr,
                  namedType("boolean", expr),
                ),
              );
              const litR = watchedStrictR.expr;
              const fastOut: Statement[] = [
                ifStmt(
                  typeofIs(lt, "number", expr),
                  assignStmt(
                    eqName,
                    bin(isNeq ? "!==" : "===", lt, litR, expr),
                    expr,
                  ),
                  assignStmt(eqName, bool(isNeq, expr), expr),
                  expr,
                ),
              ];
              const slowOut: Statement[] = [];
              const rightVal = emitExpr(slowOut, expr.right);
              if (rightVal === undefined) return undefined;
              const rt = emitIntoTemp(slowOut, rightVal, expr.right);
              const slowEq = emitStrictEqual(
                lt,
                rt,
                expr.left,
                expr.right,
                expr,
              );
              slowOut.push(
                assignStmt(
                  eqName,
                  isNeq ? un("!", slowEq, expr) : slowEq,
                  expr,
                ),
              );
              out.push(
                ifStmt(
                  checkWatched(expr),
                  blockOf(fastOut, expr),
                  blockOf(slowOut, expr),
                  expr,
                ),
              );
              return ident(eqName, expr);
            }
          }
          const left = emitExpr(out, expr.left);
          const right = emitExpr(out, expr.right);
          if (left === undefined || right === undefined) return undefined;
          if (isKnownNumberExpr(expr.left) && isKnownNumberExpr(expr.right)) {
            const lnName = ctx.freshName("$iln");
            const rnName = ctx.freshName("$irn");
            out.push(
              constVar(lnName, left, expr.left, namedType("number", expr.left)),
            );
            out.push(
              constVar(
                rnName,
                right,
                expr.right,
                namedType("number", expr.right),
              ),
            );
            return bin(
              expr.operator,
              ident(lnName, expr.left),
              ident(rnName, expr.right),
              expr,
            );
          }
          const lt = emitIntoTemp(out, left, expr.left);
          const rt = emitIntoTemp(out, right, expr.right);
          if (
            expr.operator === "!==" &&
            (isKnownNonBigIntExpr(expr.left) ||
              isKnownNonBigIntExpr(expr.right))
          ) {
            return bin("!==", lt, rt, expr);
          }
          const eq = emitStrictEqual(lt, rt, expr.left, expr.right, expr);
          return expr.operator === "===" ? eq : un("!", eq, expr);
        }
        if (expr.operator === "==" || expr.operator === "!=") {
          if (
            (lookupScalarBinding(expr.left) !== undefined &&
              isNullishLiteralExpr(expr.right)) ||
            (lookupScalarBinding(expr.right) !== undefined &&
              isNullishLiteralExpr(expr.left))
          ) {
            return bool(expr.operator === "!=", expr);
          }
          const lookupWatched = ctx.lookupWatchedConstant;
          const checkWatched = ctx.watchedConstValid;
          const watchedR =
            lookupWatched !== undefined ? lookupWatched(expr.right) : undefined;
          if (
            watchedR !== undefined &&
            watchedR.isNumber &&
            !locals.has(watchedR.rootName)
          ) {
            const isNeq = expr.operator === "!=";
            if (!committed && ctx.watchedConstInvalid !== undefined) {
              const leftVal = emitExpr(out, expr.left);
              if (leftVal === undefined) return undefined;
              emitWatchedGuard(out, expr);
              if (isKnownNumberExpr(expr.left)) {
                return bin(isNeq ? "!==" : "===", leftVal, watchedR.expr, expr);
              }
              const lt = emitIntoTemp(out, leftVal, expr.left);
              out.push(
                ifStmt(
                  un("!", typeofIs(lt, "number", expr), expr),
                  breakTo(bailLabel, expr),
                  undefined,
                  expr,
                ),
              );
              return bin(
                isNeq ? "!==" : "===",
                asNumber(lt, expr),
                watchedR.expr,
                expr,
              );
            }
            if (committed && checkWatched !== undefined) {
              const leftVal = emitExpr(out, expr.left);
              if (leftVal === undefined) return undefined;
              const lt = emitIntoTemp(out, leftVal, expr.left);
              const eqName = ctx.freshName("$ieq");
              out.push(
                letVar(
                  eqName,
                  bool(false, expr),
                  expr,
                  namedType("boolean", expr),
                ),
              );
              const litR = watchedR.expr;
              const fastLoose = fallbackLooseEqualExpr(ctx, lt, litR, expr);
              const fastLooseBlock = blockOf(
                [
                  assignStmt(icCleanName, bool(false, expr), expr),
                  assignStmt(
                    eqName,
                    isNeq ? un("!", fastLoose, expr) : fastLoose,
                    expr,
                  ),
                ],
                expr,
              );
              let fastNonNum: Statement = fastLooseBlock;
              if (!ctx.htmlDDAObjects) {
                ctx.markExcludesHTMLDDA();
                fastNonNum = ifStmt(
                  isNullishExpr(lt, expr),
                  assignStmt(eqName, bool(isNeq, expr), expr),
                  fastLooseBlock,
                  expr,
                );
              }
              const fastOut: Statement[] = [
                ifStmt(
                  typeofIs(lt, "number", expr),
                  assignStmt(
                    eqName,
                    bin(isNeq ? "!==" : "===", lt, litR, expr),
                    expr,
                  ),
                  fastNonNum,
                  expr,
                ),
              ];
              const slowOut: Statement[] = [];
              const rightVal = emitExpr(slowOut, expr.right);
              if (rightVal === undefined) return undefined;
              const rt = emitIntoTemp(slowOut, rightVal, expr.right);
              const slowLoose = fallbackLooseEqualExpr(ctx, lt, rt, expr);
              slowOut.push(
                assignStmt(icCleanName, bool(false, expr), expr),
                assignStmt(
                  eqName,
                  isNeq ? un("!", slowLoose, expr) : slowLoose,
                  expr,
                ),
              );
              out.push(
                ifStmt(
                  checkWatched(expr),
                  blockOf(fastOut, expr),
                  blockOf(slowOut, expr),
                  expr,
                ),
              );
              return ident(eqName, expr);
            }
          }
        }
        if (!committed && isArithmeticBinary(expr.operator)) {
          const lookupArithWatched = ctx.lookupWatchedConstant;
          const watchedArithR =
            lookupArithWatched !== undefined &&
            ctx.watchedConstInvalid !== undefined
              ? lookupArithWatched(expr.right)
              : undefined;
          if (
            watchedArithR !== undefined &&
            watchedArithR.isNumber &&
            !locals.has(watchedArithR.rootName)
          ) {
            const leftVal = emitExpr(out, expr.left);
            if (leftVal === undefined) return undefined;
            emitWatchedGuard(out, expr);
            if (isKnownNumberExpr(expr.left)) {
              return bin(expr.operator, leftVal, watchedArithR.expr, expr);
            }
            const lt = emitIntoTemp(out, leftVal, expr.left);
            out.push(
              ifStmt(
                un("!", typeofIs(lt, "number", expr), expr),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            return bin(
              expr.operator,
              asNumber(lt, expr),
              watchedArithR.expr,
              expr,
            );
          }
        }
        const left = emitExpr(out, expr.left);
        const right = emitExpr(out, expr.right);
        if (left === undefined || right === undefined) return undefined;
        if (
          (expr.operator === "==" || expr.operator === "!=") &&
          isKnownNumberExpr(expr.left) &&
          isKnownNumberExpr(expr.right)
        ) {
          const lnName = ctx.freshName("$iln");
          const rnName = ctx.freshName("$irn");
          out.push(
            constVar(lnName, left, expr.left, namedType("number", expr.left)),
          );
          out.push(
            constVar(
              rnName,
              right,
              expr.right,
              namedType("number", expr.right),
            ),
          );
          return bin(
            expr.operator === "==" ? "===" : "!==",
            ident(lnName, expr.left),
            ident(rnName, expr.right),
            expr,
          );
        }
        const lt = emitIntoTemp(out, left, expr.left);
        const rt = emitIntoTemp(out, right, expr.right);
        if (expr.operator === "==" || expr.operator === "!=") {
          const isNeq = expr.operator === "!=";
          const cmpOp = isNeq ? "!==" : "===";
          const rawL = unwrapGroup(expr.left);
          const rawR = unwrapGroup(expr.right);
          const nullishL =
            rawL.kind === "null" ||
            (rawL.kind === "identifier" && rawL.name === "undefined");
          const nullishR =
            rawR.kind === "null" ||
            (rawR.kind === "identifier" && rawR.name === "undefined");
          if ((nullishL || nullishR) && !ctx.htmlDDAObjects) {
            ctx.markExcludesHTMLDDA();
            const isNullish = isNullishExpr(nullishL ? rt : lt, expr);
            return isNeq ? un("!", isNullish, expr) : isNullish;
          }
          const eqName = ctx.freshName("$ieq");
          out.push(
            letVar(eqName, bool(false, expr), expr, namedType("boolean", expr)),
          );
          const sameNum = bin(
            "&&",
            typeofIs(lt, "number", expr),
            typeofIs(rt, "number", expr),
            expr,
          );
          const sameBool = bin(
            "&&",
            typeofIs(lt, "boolean", expr),
            typeofIs(rt, "boolean", expr),
            expr,
          );
          const loName = ctx.freshName("$ilo");
          const roName = ctx.freshName("$iro");
          const looseResExpr = fallbackLooseEqualExpr(ctx, lt, rt, expr);
          const looseFallback: Statement = committed
            ? blockOf(
                [
                  assignStmt(icCleanName, bool(false, expr), expr),
                  assignStmt(
                    eqName,
                    isNeq ? un("!", looseResExpr, expr) : looseResExpr,
                    expr,
                  ),
                ],
                expr,
              )
            : breakTo(bailLabel, expr);
          let objFallback: Statement = looseFallback;
          if (!ctx.htmlDDAObjects) {
            ctx.markExcludesHTMLDDA();
            objFallback = {
              ...atSpan(expr),
              kind: "if",
              test: isNullishExpr(lt, expr),
              consequent: assignStmt(
                eqName,
                isNeq
                  ? un("!", isNullishExpr(rt, expr), expr)
                  : isNullishExpr(rt, expr),
                expr,
              ),
              alternate: {
                ...atSpan(expr),
                kind: "if",
                test: isNullishExpr(rt, expr),
                consequent: assignStmt(eqName, bool(isNeq, expr), expr),
                alternate: looseFallback,
              },
            };
          }
          const objBranch = blockOf(
            [
              constVar(
                loName,
                callHelper("viewTypeofObject", [lt], expr),
                expr,
              ),
              constVar(
                roName,
                callHelper("viewTypeofObject", [rt], expr),
                expr,
              ),
              ifStmt(
                bin(
                  "&&",
                  bin(
                    "!==",
                    ident(loName, expr),
                    ident("undefined", expr),
                    expr,
                  ),
                  bin(
                    "!==",
                    ident(roName, expr),
                    ident("undefined", expr),
                    expr,
                  ),
                  expr,
                ),
                assignStmt(
                  eqName,
                  bin(cmpOp, ident(loName, expr), ident(roName, expr), expr),
                  expr,
                ),
                objFallback,
                expr,
              ),
            ],
            expr,
          );
          out.push({
            ...atSpan(expr),
            kind: "if",
            test: sameNum,
            consequent: assignStmt(
              eqName,
              bin(cmpOp, asNumber(lt, expr), asNumber(rt, expr), expr),
              expr,
            ),
            alternate: {
              ...atSpan(expr),
              kind: "if",
              test: sameBool,
              consequent: assignStmt(
                eqName,
                bin(
                  cmpOp,
                  {
                    ...atSpan(expr),
                    kind: "satisfies",
                    assertion: "as",
                    expression: lt,
                    type: namedType("boolean", expr),
                  },
                  {
                    ...atSpan(expr),
                    kind: "satisfies",
                    assertion: "as",
                    expression: rt,
                    type: namedType("boolean", expr),
                  },
                  expr,
                ),
                expr,
              ),
              alternate: objBranch,
            },
          });
          return ident(eqName, expr);
        }
        if (isArithmeticBinary(expr.operator)) {
          if (committed) {
            const isRel =
              expr.operator === "<" ||
              expr.operator === ">" ||
              expr.operator === "<=" ||
              expr.operator === ">=";
            const resName = ctx.freshName("$ibn");
            out.push(
              letVar(
                resName,
                isRel ? bool(false, expr) : ident("undefined", expr),
                expr,
                namedType(isRel ? "boolean" : "unknown", expr),
              ),
            );
            const slowVal = fallbackBinaryExpr(
              ctx,
              expr.operator,
              lt,
              rt,
              expr,
            );
            out.push(
              ifStmt(
                bin(
                  "&&",
                  typeofIs(lt, "number", expr),
                  typeofIs(rt, "number", expr),
                  expr,
                ),
                assignStmt(
                  resName,
                  bin(
                    expr.operator,
                    asNumber(lt, expr),
                    asNumber(rt, expr),
                    expr,
                  ),
                  expr,
                ),
                blockOf(
                  [
                    assignStmt(icCleanName, bool(false, expr), expr),
                    assignStmt(
                      resName,
                      isRel
                        ? bin("===", slowVal, bool(true, expr), expr)
                        : slowVal,
                      expr,
                    ),
                  ],
                  expr,
                ),
                expr,
              ),
            );
            return ident(resName, expr);
          }
          out.push({
            ...atSpan(expr),
            kind: "if",
            test: un(
              "!",
              bin(
                "&&",
                typeofIs(lt, "number", expr),
                typeofIs(rt, "number", expr),
                expr,
              ),
              expr,
            ),
            consequent: breakTo(bailLabel, expr),
            alternate: undefined,
          });
          return bin(
            expr.operator,
            asNumber(lt, expr),
            asNumber(rt, expr),
            expr,
          );
        }
        emitFailed = true;
        return undefined;
      }
      case "conditional": {
        const bothBool =
          isBooleanResultExpr(expr.consequent) &&
          isBooleanResultExpr(expr.alternate);
        const test = emitBoolean(out, expr.test, expr);
        const resName = ctx.freshName("$icn");
        out.push(
          letVar(
            resName,
            bothBool ? bool(false, expr) : ident("undefined", expr),
            expr,
            namedType(bothBool ? "boolean" : "unknown", expr),
          ),
        );
        const savedWritten = cloneStringSet(writtenProps);
        const savedFwd = cloneForwardedMap(forwarded);
        const savedThisReads = cloneStringMap(thisReads);
        const savedGlobalChains = cloneStringMap(globalChainReads);
        const savedClearGen = clearGeneration;
        tx.conditionalDepth++;
        localCondDepth++;
        const consStmts: Statement[] = [];
        const consVal = emitExpr(consStmts, expr.consequent);
        if (consVal === undefined) {
          localCondDepth--;
          tx.conditionalDepth--;
          return undefined;
        }
        consStmts.push(assignStmt(resName, consVal, expr.consequent));
        const consWritten = cloneStringSet(writtenProps);
        writtenProps.clear();
        for (const p of savedWritten) writtenProps.add(p);
        forwarded.clear();
        for (const [k, v] of savedFwd) forwarded.set(k, v);
        thisReads.clear();
        globalChainReads.clear();
        for (const [k, v] of savedThisReads) thisReads.set(k, v);
        for (const [k, v] of savedGlobalChains) globalChainReads.set(k, v);
        const altStmts: Statement[] = [];
        const altVal = emitExpr(altStmts, expr.alternate);
        localCondDepth--;
        tx.conditionalDepth--;
        if (altVal === undefined) return undefined;
        altStmts.push(assignStmt(resName, altVal, expr.alternate));
        for (const p of consWritten) writtenProps.add(p);
        thisReads.clear();
        globalChainReads.clear();
        if (clearGeneration === savedClearGen) {
          for (const [k, v] of savedThisReads) {
            if (!writtenProps.has(k)) thisReads.set(k, v);
          }
          if (writtenProps.size === savedWritten.size) {
            for (const [k, v] of savedGlobalChains) globalChainReads.set(k, v);
          }
        }
        for (const p of writtenProps) {
          if (!savedWritten.has(p)) {
            forwarded.delete(p);
            invalidateForwardedBase("this." + p);
            if (exportedReadsOut !== undefined)
              exportedReadsOut.thisProps.delete(p);
          }
        }
        out.push({
          ...atSpan(expr),
          kind: "if",
          test,
          consequent: blockOf(consStmts, expr.consequent),
          alternate: blockOf(altStmts, expr.alternate),
        });
        return ident(resName, expr);
      }
      case "object": {
        ctx.markObjectLiterals();
        const keys: string[] = [];
        const vals: Expression[] = [];
        for (const prop of expr.properties) {
          if (prop === undefined || prop.kind === "spread") {
            emitFailed = true;
            return undefined;
          }
          keys.push(prop.name);
          const v = emitExpr(out, prop.value);
          if (v === undefined) return undefined;
          vals.push(emitIntoTemp(out, v, prop.value));
        }
        const args: Expression[] = [
          propAccess(ident("$errors", expr), "objectPrototype", expr),
          ctx.sharedObjectLiteralSite(keys, expr),
        ];
        for (const v of vals) args.push(v);
        if (vals.length > 0)
          args.push(propAccess(ident("$global", expr), "hooks", expr));
        return callHelper(`createLiteralObject${vals.length}`, args, expr);
      }
      case "assignment": {
        const target = unwrapGroup(expr.target);
        if (target.kind === "identifier") {
          const local = locals.get(target.name);
          if (local === undefined) {
            emitFailed = true;
            return undefined;
          }
          const rhs = emitExpr(out, expr.value);
          if (rhs === undefined) return undefined;
          const rhsTemp = emitIntoTemp(out, rhs, expr.value);
          out.push(assignStmt(local, rhsTemp, expr));
          invalidateForwardedBase("local:" + target.name);
          return rhsTemp;
        }
        if (
          target.kind === "member" &&
          !target.optional &&
          !target.private &&
          (committed || !isCanonicalIndexKey(target.property))
        ) {
          const scalarObj = lookupScalarBinding(target.object);
          if (scalarObj !== undefined) {
            const fieldIdx = scalarObj.keys.indexOf(target.property);
            const fv =
              fieldIdx >= 0 ? scalarObj.fieldVars[fieldIdx] : undefined;
            if (
              fv !== undefined &&
              (scalarObj.localOwned === true ||
                (allowNestedMutation &&
                  isRootTransaction &&
                  tx.pendingStores.length === 0))
            ) {
              const rhs = emitExpr(out, expr.value);
              if (rhs === undefined) return undefined;
              const rhsTemp = emitIntoTemp(out, rhs, expr.value);
              out.push(assignStmt(fv, rhsTemp, expr));
              return rhsTemp;
            }
            emitFailed = true;
            return undefined;
          }
          const obj = emitExpr(out, target.object);
          if (obj === undefined) return undefined;
          const objTemp = emitIntoTemp(out, obj, target.object);
          if (committed) {
            const lookupWatched = ctx.lookupWatchedConstant;
            const checkWatched = ctx.watchedConstValid;
            const watchedRhs =
              lookupWatched !== undefined && checkWatched !== undefined
                ? lookupWatched(expr.value)
                : undefined;
            if (
              watchedRhs !== undefined &&
              checkWatched !== undefined &&
              !locals.has(watchedRhs.rootName)
            ) {
              const resName = ctx.freshName("$iwc");
              out.push(
                letVar(
                  resName,
                  ident("undefined", expr),
                  expr,
                  namedType("unknown", expr),
                ),
              );
              const fastOut: Statement[] = [];
              emitCommittedPropertyWrite(
                fastOut,
                objTemp,
                target.property,
                watchedRhs.expr,
                target,
                target.object,
              );
              fastOut.push(assignStmt(resName, watchedRhs.expr, expr));
              const slowOut: Statement[] = [];
              const dynRhs = emitExpr(slowOut, expr.value);
              if (dynRhs === undefined) return undefined;
              const dynTemp = emitIntoTemp(slowOut, dynRhs, expr.value);
              emitCommittedPropertyWrite(
                slowOut,
                objTemp,
                target.property,
                dynTemp,
                target,
                target.object,
              );
              slowOut.push(assignStmt(resName, dynTemp, expr));
              out.push(
                ifStmt(
                  checkWatched(expr),
                  blockOf(fastOut, expr),
                  blockOf(slowOut, expr),
                  expr,
                ),
              );
              return ident(resName, expr);
            }
          }
          if (!committed) {
            const lookupWatched = ctx.lookupWatchedConstant;
            const watchedRhs =
              lookupWatched !== undefined &&
              ctx.watchedConstInvalid !== undefined
                ? lookupWatched(expr.value)
                : undefined;
            if (watchedRhs !== undefined && !locals.has(watchedRhs.rootName)) {
              emitWatchedGuard(out, expr);
              emitStagedPropertyStore(
                out,
                objTemp,
                watchedRhs.expr,
                target.object,
                target.property,
                target,
                allowNestedMutation,
              );
              return watchedRhs.expr;
            }
            const rhs = emitExpr(out, expr.value);
            if (rhs === undefined) return undefined;
            const rhsTemp = isKnownNumberExpr(expr.value)
              ? emitIntoNumberTemp(out, rhs, expr.value)
              : emitIntoTemp(out, rhs, expr.value);
            emitStagedPropertyStore(
              out,
              objTemp,
              rhsTemp,
              target.object,
              target.property,
              target,
              allowNestedMutation,
            );
            return rhsTemp;
          }
          const rhs = emitExpr(out, expr.value);
          if (rhs === undefined) return undefined;
          const rhsTemp = emitIntoTemp(out, rhs, expr.value);
          emitCommittedPropertyWrite(
            out,
            objTemp,
            target.property,
            rhsTemp,
            target,
            target.object,
          );
          return rhsTemp;
        }
        if (committed && target.kind === "index" && !target.optional) {
          const obj = emitExpr(out, target.object);
          const key = emitExpr(out, target.index);
          if (obj === undefined || key === undefined) return undefined;
          const objTemp = emitIntoTemp(out, obj, target.object);
          const keyTemp = emitIntoTemp(out, key, target.index);
          const rhs = emitExpr(out, expr.value);
          if (rhs === undefined) return undefined;
          const rhsTemp = emitIntoTemp(out, rhs, expr.value);
          emitCommittedIndexWrite(out, objTemp, keyTemp, rhsTemp, expr);
          return rhsTemp;
        }
        emitFailed = true;
        return undefined;
      }
      case "update": {
        const target = unwrapGroup(expr.target);
        const delta = expr.operator === "++" ? 1 : -1;
        const updateOp: "++" | "--" = expr.operator === "++" ? "++" : "--";
        if (target.kind === "identifier") {
          const local = locals.get(target.name);
          if (local === undefined) {
            emitFailed = true;
            return undefined;
          }
          const cur = emitIntoTemp(out, ident(local, target), target);
          if (committed) {
            const retName = ctx.freshName("$iur");
            out.push(
              letVar(
                retName,
                ident("undefined", expr),
                expr,
                namedType("unknown", expr),
              ),
            );
            const fastNextName = ctx.freshName("$iun");
            const fastStmts: Statement[] = [
              constVar(
                fastNextName,
                bin("+", asNumber(cur, expr), num(delta, expr), expr),
                expr,
                namedType("unknown", expr),
              ),
              assignStmt(local, ident(fastNextName, expr), expr),
              assignStmt(
                retName,
                expr.prefix ? ident(fastNextName, expr) : cur,
                expr,
              ),
            ];
            const missStmts: Statement[] = [];
            markCommittedDirty(missStmts, expr);
            const slowUp = fallbackUpdateStmts(
              ctx,
              missStmts,
              updateOp,
              cur,
              expr,
            );
            missStmts.push(assignStmt(local, slowUp.updated, expr));
            missStmts.push(
              assignStmt(
                retName,
                expr.prefix ? slowUp.updated : slowUp.previous,
                expr,
              ),
            );
            out.push(
              ifStmt(
                typeofIs(cur, "number", expr),
                blockOf(fastStmts, expr),
                blockOf(missStmts, expr),
                expr,
              ),
            );
            invalidateForwardedBase("local:" + target.name);
            return ident(retName, expr);
          }
          out.push({
            ...atSpan(expr),
            kind: "if",
            test: un("!", typeofIs(cur, "number", expr), expr),
            consequent: breakTo(bailLabel, expr),
            alternate: undefined,
          });
          const nextVal = emitIntoTemp(
            out,
            bin("+", asNumber(cur, expr), num(delta, expr), expr),
            expr,
          );
          out.push(assignStmt(local, nextVal, expr));
          invalidateForwardedBase("local:" + target.name);
          return expr.prefix ? nextVal : cur;
        }
        if (
          target.kind === "member" &&
          !target.optional &&
          !target.private &&
          !isCanonicalIndexKey(target.property)
        ) {
          const obj = emitExpr(out, target.object);
          if (obj === undefined) return undefined;
          const objTemp = emitIntoTemp(out, obj, target.object);
          let cur: Expression;
          if (!committed && writtenProps.has(target.property)) {
            const bKey = exprBaseKey(target.object);
            const fwd = forwarded.get(target.property);
            if (
              bKey === undefined ||
              fwd === undefined ||
              fwd.baseKey !== bKey
            ) {
              emitFailed = true;
              return undefined;
            }
            cur = fwd.value;
          } else {
            cur = emitPropertyRead(
              out,
              objTemp,
              target.property,
              target,
              false,
              target.object,
            );
          }
          if (committed) {
            const nextName = ctx.freshName("$iun");
            const retName = ctx.freshName("$iur");
            out.push(
              letVar(
                nextName,
                ident("undefined", expr),
                expr,
                namedType("unknown", expr),
              ),
            );
            out.push(
              letVar(
                retName,
                ident("undefined", expr),
                expr,
                namedType("unknown", expr),
              ),
            );
            const missStmts: Statement[] = [];
            markCommittedDirty(missStmts, expr);
            const slowUp = fallbackUpdateStmts(
              ctx,
              missStmts,
              updateOp,
              cur,
              expr,
            );
            missStmts.push(assignStmt(nextName, slowUp.updated, expr));
            missStmts.push(
              assignStmt(
                retName,
                expr.prefix ? slowUp.updated : slowUp.previous,
                expr,
              ),
            );
            out.push(
              ifStmt(
                typeofIs(cur, "number", expr),
                blockOf(
                  [
                    assignStmt(
                      nextName,
                      bin("+", asNumber(cur, expr), num(delta, expr), expr),
                      expr,
                    ),
                    assignStmt(
                      retName,
                      expr.prefix ? ident(nextName, expr) : cur,
                      expr,
                    ),
                  ],
                  expr,
                ),
                blockOf(missStmts, expr),
                expr,
              ),
            );
            emitCommittedPropertyWrite(
              out,
              objTemp,
              target.property,
              ident(nextName, expr),
              target,
              target.object,
            );
            return ident(retName, expr);
          }
          out.push({
            ...atSpan(expr),
            kind: "if",
            test: un("!", typeofIs(cur, "number", expr), expr),
            consequent: breakTo(bailLabel, expr),
            alternate: undefined,
          });
          const nextVal = emitIntoTemp(
            out,
            bin("+", asNumber(cur, expr), num(delta, expr), expr),
            expr,
          );
          emitStagedPropertyStore(
            out,
            objTemp,
            nextVal,
            target.object,
            target.property,
            target,
            allowNestedMutation,
          );
          return expr.prefix ? nextVal : cur;
        }
        emitFailed = true;
        return undefined;
      }
      case "new": {
        const callee = unwrapGroup(expr.callee);
        // Zero-arg `new Array()` leaf intrinsic (no recursion, safe at any depth).
        if (
          !committed &&
          callee.kind === "identifier" &&
          callee.name === "Array" &&
          expr.arguments.length === 0
        ) {
          const targetExpr = emitExpr(out, expr.callee);
          if (targetExpr === undefined) return undefined;
          const targetTemp = emitIntoTemp(out, targetExpr, expr.callee);
          ctx.markSmallArrays();
          const arrCtorName = ctx.freshName("$iar");
          out.push(
            constVar(
              arrCtorName,
              propAccess(
                propAccess(ident("$errors", expr), "intrinsicFunctions", expr),
                "array",
                expr,
              ),
              expr,
            ),
          );
          out.push(
            ifStmt(
              bin(
                "||",
                bin(
                  "===",
                  ident(arrCtorName, expr),
                  ident("undefined", expr),
                  expr,
                ),
                bin("!==", targetTemp, ident(arrCtorName, expr), expr),
                expr,
              ),
              breakTo(bailLabel, expr),
              undefined,
              expr,
            ),
          );
          return callHelper("createArray0", [ident("$errors", expr)], expr);
        }
        if (!committed && depth >= maxInlineDepth) {
          emitFailed = true;
          return undefined;
        }
        const targetExpr = emitExpr(out, expr.callee);
        if (targetExpr === undefined) return undefined;
        const targetTemp = emitIntoTemp(out, targetExpr, expr.callee);
        const evalArgs: Expression[] = [];
        for (const arg of expr.arguments) {
          if (arg === undefined) {
            emitFailed = true;
            return undefined;
          }
          const v = emitExpr(out, arg);
          if (v === undefined) return undefined;
          evalArgs.push(emitIntoTemp(out, v, arg));
        }
        if (depth < maxInlineDepth) {
          const directCands =
            callee.kind === "identifier"
              ? plan.ctorByIdentifier.get(callee.name)
              : undefined;
          const fwKey =
            callee.kind === "member" && !callee.optional && !callee.private
              ? callee.property
              : callee.kind === "identifier"
                ? callee.name
                : undefined;
          const fwCands =
            fwKey !== undefined
              ? plan.forwardingInitsByName.get(fwKey)
              : undefined;
          const subRes = ctx.freshName("$inr");
          const subDone = ctx.freshName("$ind");
          const subStmts = emitInlineConstructCandidates(
            plan,
            directCands,
            fwCands,
            targetTemp,
            evalArgs,
            subRes,
            subDone,
            expr,
            depth + 1,
            activeSpans,
            ctx,
          );
          if (subStmts !== undefined) {
            out.push(
              letVar(
                subRes,
                ident("undefined", expr),
                expr,
                namedType("unknown", expr),
              ),
            );
            out.push(
              letVar(
                subDone,
                bool(false, expr),
                expr,
                namedType("boolean", expr),
              ),
            );
            for (const s of subStmts) out.push(s);
            if (committed) {
              clearAllReads();
              const missStmts: Statement[] = [];
              markCommittedDirty(missStmts, expr);
              const slowVal = ctx.emitFallbackConstruct(
                missStmts,
                targetTemp,
                evalArgs,
                expr,
              );
              missStmts.push(assignStmt(subRes, slowVal, expr));
              out.push(
                ifStmt(
                  un("!", ident(subDone, expr), expr),
                  blockOf(missStmts, expr),
                  undefined,
                  expr,
                ),
              );
              return ident(subRes, expr);
            }
            out.push(
              ifStmt(
                un("!", ident(subDone, expr), expr),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            return ident(subRes, expr);
          }
        }
        if (committed) {
          clearAllReads();
          markCommittedDirty(out, expr);
          return ctx.emitFallbackConstruct(out, targetTemp, evalArgs, expr);
        }
        emitFailed = true;
        return undefined;
      }
      case "call": {
        const callee = unwrapGroup(expr.callee);
        if (callee.kind === "member" && !callee.optional && !callee.private) {
          // Pre-check candidate list so scalar receiver/arguments can be passed
          // without materialization when all selected candidates are non-escaping.
          const preCandidates = selectMethodCandidates(
            plan,
            callee,
            -1,
            expr.arguments.length,
          );
          let preCanInline = false;
          if (preCandidates !== undefined && depth < maxInlineDepth) {
            let maxPreNodes = 0;
            for (const sc of preCandidates) {
              if (sc !== undefined && sc.nodeCount > maxPreNodes)
                maxPreNodes = sc.nodeCount;
            }
            const preDepth2Cap = committed ? 40 : 16;
            preCanInline = committed
              ? preCandidates.length === 1 &&
                depth < 3 &&
                maxPreNodes <=
                  (depth < 2 ? maxCommittedNestedNodes : preDepth2Cap)
              : depth === 0 ||
                (depth === 1 &&
                  preCandidates.length <= 2 &&
                  maxPreNodes <= 48) ||
                (depth === 2 &&
                  preCandidates.length === 1 &&
                  maxPreNodes <= preDepth2Cap);
          }

          let recvScalar: ScalarObjectBinding | undefined = lookupScalarBinding(
            callee.object,
          );
          let directThisTarget: InlineCandidate | undefined = undefined;
          if (
            recvScalar === undefined &&
            !committed &&
            verifiedThisMethodsOut !== undefined &&
            preCandidates !== undefined &&
            unwrapGroup(callee.object).kind === "this" &&
            depth < maxInlineDepth
          ) {
            let curOwner = plan.methodOwnerBySpan.get(cand.spanStart);
            const seenOwners = new Set<string>();
            while (
              curOwner !== undefined &&
              !seenOwners.has(curOwner) &&
              directThisTarget === undefined
            ) {
              seenOwners.add(curOwner);
              for (const qCand of preCandidates) {
                if (
                  qCand !== undefined &&
                  plan.methodOwnerBySpan.get(qCand.spanStart) === curOwner &&
                  !qCand.committed &&
                  qCand.slotIndex >= 0 &&
                  !activeSpans.has(qCand.spanStart) &&
                  qCand.nodeCount <= 48
                ) {
                  let shadowed = false;
                  for (const free of qCand.freeIdentifiers) {
                    if (ctx.isFreeIdentifierShadowed(free)) {
                      shadowed = true;
                      break;
                    }
                  }
                  if (!shadowed) {
                    directThisTarget = qCand;
                    break;
                  }
                }
              }
              curOwner = plan.inheritsParent.get(curOwner);
            }
          }
          let objTemp: Expression;
          let fnVal: Expression;
          if (directThisTarget !== undefined) {
            objTemp = receiver;
            fnVal = ident("undefined", callee);
          } else if (recvScalar !== undefined) {
            const site = recvScalar.constructSite;
            if (
              !preCanInline ||
              site === undefined ||
              recvScalar.keys.includes(callee.property)
            ) {
              emitFailed = true;
              return undefined;
            }
            objTemp = ident("undefined", callee.object);
            fnVal = emitScalarMethodLookup(out, site, callee.property, callee);
          } else {
            const rawRecv = unwrapGroup(callee.object);
            let chainedRecv: ScalarObjectBinding | undefined = undefined;
            if (
              preCanInline &&
              preCandidates !== undefined &&
              (rawRecv.kind === "call" || rawRecv.kind === "new")
            ) {
              let recvEscapes = false;
              for (const sc of preCandidates) {
                if (
                  sc === undefined ||
                  candidateEscapesReceiver(plan, sc, false)
                ) {
                  recvEscapes = true;
                  break;
                }
              }
              if (!recvEscapes) {
                chainedRecv = tryEmitExprIntoScalar(
                  out,
                  rawRecv,
                  callee.property,
                );
              }
            }
            const chainedSite =
              chainedRecv !== undefined ? chainedRecv.constructSite : undefined;
            if (chainedRecv !== undefined && chainedSite !== undefined) {
              recvScalar = chainedRecv;
              objTemp = ident("undefined", callee.object);
              fnVal = emitScalarMethodLookup(
                out,
                chainedSite,
                callee.property,
                callee,
              );
            } else {
              const isInlineMemberIntrinsic =
                (callee.property === "push" && expr.arguments.length === 1) ||
                (callee.property === "pop" && expr.arguments.length === 0) ||
                (rawRecv.kind === "identifier" &&
                  rawRecv.name === "Math" &&
                  (callee.property === "sqrt" ||
                    callee.property === "floor" ||
                    callee.property === "abs"));
              const emitCallDispatch = ctx.emitCallDispatch;
              if (
                committed &&
                !preCanInline &&
                !isInlineMemberIntrinsic &&
                emitCallDispatch !== undefined
              ) {
                const obj = emitExpr(out, callee.object);
                if (obj === undefined) return undefined;
                objTemp = emitIntoTemp(out, obj, callee.object);
                const callArgs = expr.arguments;
                const callSpan: Span = expr;
                const dispatched = emitCallDispatch(
                  out,
                  objTemp,
                  callee.property,
                  (argOut: Statement[]) => {
                    const args: Expression[] = [];
                    for (const arg of callArgs) {
                      if (arg === undefined) {
                        emitFailed = true;
                        return undefined;
                      }
                      const v = emitExpr(argOut, arg);
                      if (v === undefined) return undefined;
                      args.push(emitIntoTemp(argOut, v, arg));
                    }
                    return args;
                  },
                  callSpan,
                  (missOut: Statement[]) => {
                    missOut.push(
                      assignStmt(icCleanName, bool(false, callSpan), callSpan),
                    );
                  },
                );
                if (dispatched === undefined) return undefined;
                clearAllReads();
                out.push(assignStmt(icCleanName, bool(false, expr), expr));
                return dispatched;
              }
              const obj = emitExpr(out, callee.object);
              if (obj === undefined) return undefined;
              objTemp = emitIntoTemp(out, obj, callee.object);
              fnVal = emitPropertyRead(
                out,
                objTemp,
                callee.property,
                callee,
                true,
              );
            }
          }

          const evalArgs: Expression[] = [];
          const subArgScalars: (ScalarObjectBinding | undefined)[] = [];
          let anySubArgScalar = false;
          for (let ai: number = 0; ai < expr.arguments.length; ai++) {
            const arg = expr.arguments[ai];
            if (arg === undefined) {
              emitFailed = true;
              return undefined;
            }
            let paramSafe = preCanInline && preCandidates !== undefined;
            if (paramSafe && preCandidates !== undefined) {
              for (const sc of preCandidates) {
                if (sc === undefined || candidateEscapesParam(plan, sc, ai)) {
                  paramSafe = false;
                  break;
                }
              }
            }
            const existingArgScalar = lookupScalarBinding(arg);
            if (existingArgScalar !== undefined) {
              if (!paramSafe) {
                emitFailed = true;
                return undefined;
              }
              subArgScalars.push(existingArgScalar);
              evalArgs.push(ident("undefined", arg));
              anySubArgScalar = true;
              continue;
            }
            if (paramSafe) {
              const rawArg = unwrapGroup(arg);
              if (rawArg.kind === "call" || rawArg.kind === "new") {
                const chainedArg = tryEmitExprIntoScalar(
                  out,
                  rawArg,
                  undefined,
                );
                if (chainedArg !== undefined) {
                  subArgScalars.push(chainedArg);
                  evalArgs.push(ident("undefined", arg));
                  anySubArgScalar = true;
                  continue;
                }
              }
            }
            const v = emitExpr(out, arg);
            if (v === undefined) return undefined;
            evalArgs.push(emitIntoTemp(out, v, arg));
            subArgScalars.push(undefined);
          }

          // Pure Math intrinsics (unary and binary numeric operations).
          const mathField =
            evalArgs.length === 1
              ? callee.property === "sqrt"
                ? "mathSqrt"
                : callee.property === "floor"
                  ? "mathFloor"
                  : callee.property === "abs"
                    ? "mathAbs"
                    : callee.property === "ceil"
                      ? "mathCeil"
                      : callee.property === "round"
                        ? "mathRound"
                        : callee.property === "trunc"
                          ? "mathTrunc"
                          : callee.property === "sign"
                            ? "mathSign"
                            : callee.property === "clz32"
                              ? "mathClz32"
                              : undefined
              : evalArgs.length === 2
                ? callee.property === "imul"
                  ? "mathImul"
                  : callee.property === "min"
                    ? "mathMin"
                    : callee.property === "max"
                      ? "mathMax"
                      : undefined
                : undefined;
          if (mathField !== undefined) {
            ctx.markIntrinsicField(mathField);
            const arg0 = evalArgs[0];
            if (arg0 === undefined) return undefined;
            const arg1 = evalArgs.length === 2 ? evalArgs[1] : undefined;
            if (evalArgs.length === 2 && arg1 === undefined) return undefined;
            const targetName = ctx.freshName("$iin");
            out.push(
              constVar(
                targetName,
                propAccess(
                  propAccess(
                    ident("$errors", expr),
                    "intrinsicFunctions",
                    expr,
                  ),
                  mathField,
                  expr,
                ),
                expr,
              ),
            );
            let mathGuard = bin(
              "&&",
              bin(
                "&&",
                bin(
                  "!==",
                  ident(targetName, expr),
                  ident("undefined", expr),
                  expr,
                ),
                bin("===", fnVal, ident(targetName, expr), expr),
                expr,
              ),
              typeofIs(arg0, "number", expr),
              expr,
            );
            const mathArgs: Expression[] = [asNumber(arg0, expr)];
            if (arg1 !== undefined) {
              mathGuard = bin(
                "&&",
                mathGuard,
                typeofIs(arg1, "number", expr),
                expr,
              );
              mathArgs.push(asNumber(arg1, expr));
            }
            const mathCall: Expression = {
              ...atSpan(expr),
              kind: "call",
              callee: propAccess(ident("Math", expr), callee.property, expr),
              arguments: mathArgs,
            };
            if (committed) {
              const resName = ctx.freshName("$imr");
              out.push(
                letVar(
                  resName,
                  ident("undefined", expr),
                  expr,
                  namedType("unknown", expr),
                ),
              );
              const missStmts: Statement[] = [];
              const slowVal = ctx.emitFallbackCall(
                missStmts,
                fnVal,
                objTemp,
                evalArgs,
                expr,
              );
              missStmts.push(assignStmt(resName, slowVal, expr));
              out.push(
                ifStmt(
                  mathGuard,
                  assignStmt(resName, mathCall, expr),
                  blockOf(missStmts, expr),
                  expr,
                ),
              );
              return ident(resName, expr);
            }
            out.push(
              ifStmt(
                un("!", mathGuard, expr),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            return mathCall;
          }

          // Packed Array.prototype.push(x) (zero-mutation on miss; irreversible on hit).
          if (callee.property === "push" && evalArgs.length === 1) {
            if (
              !committed &&
              (!isRootTransaction ||
                tx.pendingStores.length > 0 ||
                !allowNestedMutation)
            ) {
              emitFailed = true;
              return undefined;
            }
            ctx.markIntrinsicField("arrayPush");
            const arg0 = evalArgs[0];
            if (arg0 === undefined) return undefined;
            const targetName = ctx.freshName("$iin");
            out.push(
              constVar(
                targetName,
                propAccess(
                  propAccess(
                    ident("$errors", expr),
                    "intrinsicFunctions",
                    expr,
                  ),
                  "arrayPush",
                  expr,
                ),
                expr,
              ),
            );
            if (committed) {
              const resName = ctx.freshName("$ipr");
              const lenName = ctx.freshName("$iph");
              out.push(
                letVar(
                  resName,
                  ident("undefined", expr),
                  expr,
                  namedType("unknown", expr),
                ),
              );
              out.push(
                letVar(lenName, num(-1, expr), expr, namedType("number", expr)),
              );
              out.push(
                ifStmt(
                  bin(
                    "&&",
                    bin(
                      "!==",
                      ident(targetName, expr),
                      ident("undefined", expr),
                      expr,
                    ),
                    bin("===", fnVal, ident(targetName, expr), expr),
                    expr,
                  ),
                  blockOf(
                    [
                      assignStmt(
                        lenName,
                        callHelper(
                          "scriptArrayPushFast",
                          [
                            callHelper("viewTypeofObject", [objTemp], expr),
                            arg0,
                            ident("$errors", expr),
                          ],
                          expr,
                        ),
                        expr,
                      ),
                      ifStmt(
                        bin("<", ident(lenName, expr), num(0, expr), expr),
                        assignStmt(
                          lenName,
                          callHelper(
                            "scriptArrayPush",
                            [objTemp, arg0, ident("$errors", expr)],
                            expr,
                          ),
                          expr,
                        ),
                        undefined,
                        expr,
                      ),
                    ],
                    expr,
                  ),
                  undefined,
                  expr,
                ),
              );
              const missStmts: Statement[] = [];
              const slowVal = ctx.emitFallbackCall(
                missStmts,
                fnVal,
                objTemp,
                evalArgs,
                expr,
              );
              missStmts.push(assignStmt(resName, slowVal, expr));
              out.push(
                ifStmt(
                  bin(">=", ident(lenName, expr), num(0, expr), expr),
                  assignStmt(resName, ident(lenName, expr), expr),
                  blockOf(missStmts, expr),
                  expr,
                ),
              );
              return ident(resName, expr);
            }
            out.push(
              ifStmt(
                bin(
                  "||",
                  bin(
                    "===",
                    ident(targetName, expr),
                    ident("undefined", expr),
                    expr,
                  ),
                  bin("!==", fnVal, ident(targetName, expr), expr),
                  expr,
                ),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            const lenName = ctx.freshName("$iph");
            out.push(
              letVar(
                lenName,
                callHelper(
                  "scriptArrayPushFast",
                  [
                    callHelper("viewTypeofObject", [objTemp], expr),
                    arg0,
                    ident("$errors", expr),
                  ],
                  expr,
                ),
                expr,
                namedType("number", expr),
              ),
            );
            out.push(
              ifStmt(
                bin("<", ident(lenName, expr), num(0, expr), expr),
                assignStmt(
                  lenName,
                  callHelper(
                    "scriptArrayPush",
                    [objTemp, arg0, ident("$errors", expr)],
                    expr,
                  ),
                  expr,
                ),
                undefined,
                expr,
              ),
            );
            out.push(
              ifStmt(
                bin("<", ident(lenName, expr), num(0, expr), expr),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            return ident(lenName, expr);
          }

          // Packed Array.prototype.pop() (zero-mutation on miss; irreversible on hit).
          if (callee.property === "pop" && evalArgs.length === 0) {
            if (
              !committed &&
              (!isRootTransaction ||
                tx.pendingStores.length > 0 ||
                !allowNestedMutation)
            ) {
              emitFailed = true;
              return undefined;
            }
            ctx.markIntrinsicField("arrayPop");
            const targetName = ctx.freshName("$iin");
            out.push(
              constVar(
                targetName,
                propAccess(
                  propAccess(
                    ident("$errors", expr),
                    "intrinsicFunctions",
                    expr,
                  ),
                  "arrayPop",
                  expr,
                ),
                expr,
              ),
            );
            if (committed) {
              const popName = ctx.freshName("$ipp");
              out.push(
                letVar(
                  popName,
                  propAccess(ident("$errors", expr), "arrayPopMiss", expr),
                  expr,
                  namedType("unknown", expr),
                ),
              );
              out.push(
                ifStmt(
                  bin(
                    "&&",
                    bin(
                      "!==",
                      ident(targetName, expr),
                      ident("undefined", expr),
                      expr,
                    ),
                    bin("===", fnVal, ident(targetName, expr), expr),
                    expr,
                  ),
                  assignStmt(
                    popName,
                    callHelper(
                      "scriptArrayPop",
                      [objTemp, ident("$errors", expr)],
                      expr,
                    ),
                    expr,
                  ),
                  undefined,
                  expr,
                ),
              );
              const missStmts: Statement[] = [];
              const slowVal = ctx.emitFallbackCall(
                missStmts,
                fnVal,
                objTemp,
                evalArgs,
                expr,
              );
              missStmts.push(assignStmt(popName, slowVal, expr));
              out.push(
                ifStmt(
                  bin(
                    "===",
                    ident(popName, expr),
                    propAccess(ident("$errors", expr), "arrayPopMiss", expr),
                    expr,
                  ),
                  blockOf(missStmts, expr),
                  undefined,
                  expr,
                ),
              );
              return ident(popName, expr);
            }
            out.push(
              ifStmt(
                bin(
                  "||",
                  bin(
                    "===",
                    ident(targetName, expr),
                    ident("undefined", expr),
                    expr,
                  ),
                  bin("!==", fnVal, ident(targetName, expr), expr),
                  expr,
                ),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            const popName = ctx.freshName("$ipp");
            out.push(
              constVar(
                popName,
                callHelper(
                  "scriptArrayPop",
                  [objTemp, ident("$errors", expr)],
                  expr,
                ),
                expr,
                namedType("unknown", expr),
              ),
            );
            out.push(
              ifStmt(
                bin(
                  "===",
                  ident(popName, expr),
                  propAccess(ident("$errors", expr), "arrayPopMiss", expr),
                  expr,
                ),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            return ident(popName, expr);
          }

          // Direct shape-verified nested `this.m()` call: caller's MethodDispatchSite
          // verifies `receiver` inherits `directThisTarget` under the same propertyEpoch,
          // so zero inherited IC / closure lookup / `$fc` compare is emitted here.
          if (
            directThisTarget !== undefined &&
            verifiedThisMethodsOut !== undefined
          ) {
            const vtm = verifiedThisMethodsOut;
            const subRes = ctx.freshName("$isr");
            const subDone = ctx.freshName("$isd");
            const subWritten = new Set<string>();
            const subBoolResult: boolean =
              wantBoolean && candidatesAlwaysReturnBoolean([directThisTarget]);
            const subOuterReads: ReadForwardState = {
              thisProps: thisReads,
              globalChains: globalChainReads,
              thisShapeGroup: inlineThisShapeGroup,
            };
            const subExported: ReadForwardState = {
              thisProps: new Map<string, string>(),
              globalChains: new Map<string, string>(),
            };
            activeSpans.add(directThisTarget.spanStart);
            const directStmts = emitSingleCandidate(
              plan,
              directThisTarget,
              objTemp,
              evalArgs,
              subRes,
              subDone,
              expr,
              depth + 1,
              activeSpans,
              ctx,
              undefined,
              tx,
              writtenProps,
              subWritten,
              true,
              undefined,
              anySubArgScalar ? subArgScalars : undefined,
              undefined,
              false,
              subOuterReads,
              subExported,
              false,
              subBoolResult,
              verifiedThisMethodsOut,
            );
            activeSpans.delete(directThisTarget.spanStart);
            if (directStmts === undefined) {
              emitFailed = true;
              return undefined;
            }
            let alreadyVerified = false;
            for (const entry of vtm) {
              if (entry !== undefined && entry.prop === callee.property) {
                alreadyVerified = true;
                break;
              }
            }
            if (!alreadyVerified) {
              vtm.push({
                prop: callee.property,
                slotIndex: directThisTarget.slotIndex,
              });
            }
            for (const p of subWritten) {
              writtenProps.add(p);
              if (writtenPropsOut !== undefined) writtenPropsOut.add(p);
              thisReads.delete(p);
              if (exportedReadsOut !== undefined)
                exportedReadsOut.thisProps.delete(p);
              forwarded.delete(p);
              invalidateForwardedBase("this." + p);
            }
            mergeSubReads(subExported, true);
            out.push(
              letVar(
                subRes,
                subBoolResult ? bool(false, expr) : ident("undefined", expr),
                expr,
                subBoolResult
                  ? namedType("boolean", expr)
                  : namedType("unknown", expr),
              ),
            );
            out.push(
              letVar(
                subDone,
                bool(false, expr),
                expr,
                namedType("boolean", expr),
              ),
            );
            for (const ds of directStmts) out.push(ds);
            out.push(
              ifStmt(
                un("!", ident(subDone, expr), expr),
                breakTo(bailLabel, expr),
                undefined,
                expr,
              ),
            );
            if (subBoolResult) lastExprIsBoolean = true;
            return ident(subRes, expr);
          }

          // Recursive nested candidate method call (up to maxInlineDepth;
          // cap polymorphic and deep nested expansion to tiny leaf methods).
          const subCandidates = selectMethodCandidates(
            plan,
            callee,
            -1,
            evalArgs.length,
          );
          let maxSubNodes = 0;
          if (subCandidates !== undefined) {
            for (const sc of subCandidates) {
              if (sc !== undefined && sc.nodeCount > maxSubNodes)
                maxSubNodes = sc.nodeCount;
            }
          }
          const depth2NodeCap = committed ? 40 : 16;
          const nestedAllowed = committed
            ? subCandidates !== undefined &&
              subCandidates.length === 1 &&
              depth < 3 &&
              maxSubNodes <=
                (depth < 2 ? maxCommittedNestedNodes : depth2NodeCap)
            : subCandidates !== undefined &&
              depth < maxInlineDepth &&
              (depth === 0 ||
                (depth === 1 &&
                  subCandidates.length <= 2 &&
                  maxSubNodes <= 48) ||
                (depth === 2 &&
                  subCandidates.length === 1 &&
                  maxSubNodes <= depth2NodeCap));
          if (nestedAllowed && subCandidates !== undefined) {
            const subRes = ctx.freshName("$isr");
            const subDone = ctx.freshName("$isd");
            const subWritten = new Set<string>();
            const subBoolResult: boolean =
              wantBoolean && candidatesAlwaysReturnBoolean(subCandidates);
            const sameThis: boolean =
              recvScalar === undefined &&
              unwrapGroup(callee.object).kind === "this";
            const subOuterReads: ReadForwardState = {
              thisProps: sameThis ? thisReads : new Map<string, string>(),
              globalChains: globalChainReads,
              thisShapeGroup:
                sameThis && !committed ? inlineThisShapeGroup : undefined,
            };
            const subExported: ReadForwardState = {
              thisProps: new Map<string, string>(),
              globalChains: new Map<string, string>(),
            };
            const subStmts = emitInlineCandidates(
              plan,
              subCandidates,
              fnVal,
              objTemp,
              evalArgs,
              subRes,
              subDone,
              expr,
              depth + 1,
              activeSpans,
              ctx,
              false,
              committed ? undefined : tx,
              committed ? undefined : writtenProps,
              committed ? undefined : subWritten,
              recvScalar !== undefined ||
                (unwrapGroup(callee.object).kind === "this" &&
                  thisIsOrdinaryObject),
              recvScalar,
              anySubArgScalar ? subArgScalars : undefined,
              undefined,
              recvScalar === undefined,
              committed ? undefined : subOuterReads,
              committed ? undefined : subExported,
              committed,
              subBoolResult,
            );
            if (subStmts !== undefined) {
              if (!committed) {
                for (const p of subWritten) {
                  writtenProps.add(p);
                  if (writtenPropsOut !== undefined) writtenPropsOut.add(p);
                  thisReads.delete(p);
                  if (exportedReadsOut !== undefined)
                    exportedReadsOut.thisProps.delete(p);
                  forwarded.delete(p);
                  invalidateForwardedBase("this." + p);
                }
                mergeSubReads(subExported, sameThis);
              } else {
                clearAllReads();
              }
              out.push(
                letVar(
                  subRes,
                  subBoolResult ? bool(false, expr) : ident("undefined", expr),
                  expr,
                  namedType(subBoolResult ? "boolean" : "unknown", expr),
                ),
              );
              out.push(
                letVar(
                  subDone,
                  bool(false, expr),
                  expr,
                  namedType("boolean", expr),
                ),
              );
              for (const s of subStmts) out.push(s);
              if (committed) {
                const missStmts: Statement[] = [];
                markCommittedDirty(missStmts, expr);
                const slowVal = ctx.emitFallbackCall(
                  missStmts,
                  fnVal,
                  objTemp,
                  evalArgs,
                  expr,
                );
                if (subBoolResult) {
                  const slowTemp = emitIntoTemp(missStmts, slowVal, expr);
                  const slowBool = emitBooleanFromTemp(
                    missStmts,
                    slowTemp,
                    expr,
                  );
                  missStmts.push(assignStmt(subRes, slowBool, expr));
                } else {
                  missStmts.push(assignStmt(subRes, slowVal, expr));
                }
                out.push(
                  ifStmt(
                    un("!", ident(subDone, expr), expr),
                    blockOf(missStmts, expr),
                    undefined,
                    expr,
                  ),
                );
                if (subBoolResult) lastExprIsBoolean = true;
                return ident(subRes, expr);
              }
              out.push({
                ...atSpan(expr),
                kind: "if",
                test: un("!", ident(subDone, expr), expr),
                consequent: breakTo(bailLabel, expr),
                alternate: undefined,
              });
              if (subBoolResult) lastExprIsBoolean = true;
              return ident(subRes, expr);
            }
          }
          if (committed) {
            clearAllReads();
            markCommittedDirty(out, expr);
            return ctx.emitFallbackCall(out, fnVal, objTemp, evalArgs, expr);
          }
          emitFailed = true;
          return undefined;
        }

        if (callee.kind === "identifier") {
          const localCallee = locals.get(callee.name);
          const fnVal =
            localCallee !== undefined && committed
              ? emitIntoTemp(out, ident(localCallee, callee), callee)
              : ctx.emitFreeIdentifier(
                  out,
                  callee.name,
                  callee,
                  committed ? undefined : bailLabel,
                  cand.strict,
                  committed ? icCleanName : undefined,
                );
          if (fnVal === undefined) {
            emitFailed = true;
            return undefined;
          }
          const evalArgs: Expression[] = [];
          for (const arg of expr.arguments) {
            if (arg === undefined) {
              emitFailed = true;
              return undefined;
            }
            const v = emitExpr(out, arg);
            if (v === undefined) return undefined;
            evalArgs.push(emitIntoTemp(out, v, arg));
          }
          const subCandidates =
            localCallee === undefined
              ? plan.byIdentifier.get(callee.name)
              : undefined;
          let maxIdSubNodes = 0;
          if (subCandidates !== undefined) {
            for (const sc of subCandidates) {
              if (sc !== undefined && sc.nodeCount > maxIdSubNodes)
                maxIdSubNodes = sc.nodeCount;
            }
          }
          const depth2IdCap = committed ? 40 : 16;
          const nestedIdAllowed = committed
            ? subCandidates !== undefined &&
              subCandidates.length === 1 &&
              depth < 3 &&
              maxIdSubNodes <=
                (depth < 2 ? maxCommittedNestedNodes : depth2IdCap)
            : subCandidates !== undefined &&
              depth < maxInlineDepth &&
              (depth === 0 ||
                (depth === 1 && maxIdSubNodes <= 48) ||
                (depth === 2 &&
                  subCandidates.length === 1 &&
                  maxIdSubNodes <= depth2IdCap));
          if (nestedIdAllowed && subCandidates !== undefined) {
            const subRes = ctx.freshName("$isr");
            const subDone = ctx.freshName("$isd");
            const subWritten = new Set<string>();
            const subBoolResult: boolean =
              wantBoolean && candidatesAlwaysReturnBoolean(subCandidates);
            const subOuterReads: ReadForwardState = {
              thisProps: new Map<string, string>(),
              globalChains: globalChainReads,
            };
            const subExported: ReadForwardState = {
              thisProps: new Map<string, string>(),
              globalChains: new Map<string, string>(),
            };
            const subStmts = emitInlineCandidates(
              plan,
              subCandidates,
              fnVal,
              ident("undefined", expr),
              evalArgs,
              subRes,
              subDone,
              expr,
              depth + 1,
              activeSpans,
              ctx,
              false,
              committed ? undefined : tx,
              committed ? undefined : writtenProps,
              committed ? undefined : subWritten,
              false,
              undefined,
              undefined,
              undefined,
              false,
              committed ? undefined : subOuterReads,
              committed ? undefined : subExported,
              committed,
              subBoolResult,
            );
            if (subStmts !== undefined) {
              if (!committed) {
                for (const p of subWritten) {
                  writtenProps.add(p);
                  if (writtenPropsOut !== undefined) writtenPropsOut.add(p);
                  thisReads.delete(p);
                  if (exportedReadsOut !== undefined)
                    exportedReadsOut.thisProps.delete(p);
                  forwarded.delete(p);
                  invalidateForwardedBase("this." + p);
                }
                mergeSubReads(subExported, false);
              } else {
                clearAllReads();
              }
              out.push(
                letVar(
                  subRes,
                  subBoolResult ? bool(false, expr) : ident("undefined", expr),
                  expr,
                  namedType(subBoolResult ? "boolean" : "unknown", expr),
                ),
              );
              out.push(
                letVar(
                  subDone,
                  bool(false, expr),
                  expr,
                  namedType("boolean", expr),
                ),
              );
              for (const s of subStmts) out.push(s);
              if (committed) {
                const missStmts: Statement[] = [];
                markCommittedDirty(missStmts, expr);
                const slowVal = ctx.emitFallbackCall(
                  missStmts,
                  fnVal,
                  ident("undefined", expr),
                  evalArgs,
                  expr,
                );
                if (subBoolResult) {
                  const slowTemp = emitIntoTemp(missStmts, slowVal, expr);
                  const slowBool = emitBooleanFromTemp(
                    missStmts,
                    slowTemp,
                    expr,
                  );
                  missStmts.push(assignStmt(subRes, slowBool, expr));
                } else {
                  missStmts.push(assignStmt(subRes, slowVal, expr));
                }
                out.push(
                  ifStmt(
                    un("!", ident(subDone, expr), expr),
                    blockOf(missStmts, expr),
                    undefined,
                    expr,
                  ),
                );
                if (subBoolResult) lastExprIsBoolean = true;
                return ident(subRes, expr);
              }
              out.push({
                ...atSpan(expr),
                kind: "if",
                test: un("!", ident(subDone, expr), expr),
                consequent: breakTo(bailLabel, expr),
                alternate: undefined,
              });
              if (subBoolResult) lastExprIsBoolean = true;
              return ident(subRes, expr);
            }
          }
          if (committed) {
            clearAllReads();
            markCommittedDirty(out, expr);
            return ctx.emitFallbackCall(
              out,
              fnVal,
              ident("undefined", expr),
              evalArgs,
              expr,
            );
          }
        }
        if (committed) {
          const fnVal = emitExpr(out, expr.callee);
          if (fnVal === undefined) return undefined;
          const fnTemp = emitIntoTemp(out, fnVal, expr.callee);
          const evalArgs: Expression[] = [];
          for (const arg of expr.arguments) {
            if (arg === undefined) {
              emitFailed = true;
              return undefined;
            }
            const v = emitExpr(out, arg);
            if (v === undefined) return undefined;
            evalArgs.push(emitIntoTemp(out, v, arg));
          }
          clearAllReads();
          markCommittedDirty(out, expr);
          return ctx.emitFallbackCall(
            out,
            fnTemp,
            ident("undefined", expr),
            evalArgs,
            expr,
          );
        }
        emitFailed = true;
        return undefined;
      }
      default:
        emitFailed = true;
        return undefined;
    }
  }

  /** Coalesce `var r = new Ctor(...); r.k0 = e0; r.k1 = e1; ...` into a single
   * `createConstructedObjectN` call with the final field values, avoiding redundant
   * initial writes and post-allocation `cachedPropertyStore` calls. Returns the
   * last consumed statement index, or -1 if the pattern does not apply. */
  function isEpochPureExpr(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    switch (raw.kind) {
      case "number":
      case "string":
      case "boolean":
      case "null":
      case "this":
      case "identifier":
        return true;
      case "unary":
        return isEpochPureExpr(raw.operand);
      case "binary":
        return isEpochPureExpr(raw.left) && isEpochPureExpr(raw.right);
      case "conditional":
        return (
          isEpochPureExpr(raw.test) &&
          isEpochPureExpr(raw.consequent) &&
          isEpochPureExpr(raw.alternate)
        );
      case "member":
        return isEpochPureExpr(raw.object);
      case "index":
        return isEpochPureExpr(raw.object) && isEpochPureExpr(raw.index);
      default:
        return false;
    }
  }

  function isEpochPureStmt(stmt: Statement | undefined): boolean {
    if (stmt === undefined || stmt.kind === "empty") return true;
    if (stmt.kind === "block") {
      for (const child of stmt.statements) {
        if (!isEpochPureStmt(child)) return false;
      }
      return true;
    }
    if (stmt.kind === "variable") {
      for (const decl of stmt.declarations) {
        if (
          decl !== undefined &&
          decl.initializer !== undefined &&
          !isEpochPureExpr(decl.initializer)
        )
          return false;
      }
      return true;
    }
    if (stmt.kind === "expression") return isEpochPureExpr(stmt.expression);
    if (stmt.kind === "if") {
      return (
        isEpochPureExpr(stmt.test) &&
        isEpochPureStmt(stmt.consequent) &&
        isEpochPureStmt(stmt.alternate)
      );
    }
    return false;
  }

  function emitNewIntoSink(
    out: Statement[],
    newExpr: Expression,
    sink: ScalarObjectSink,
  ): boolean {
    if (newExpr.kind !== "new" || depth >= maxInlineDepth) return false;
    const callee = unwrapGroup(newExpr.callee);
    const targetExpr = emitExpr(out, newExpr.callee);
    if (targetExpr === undefined) return false;
    const targetTemp = emitIntoTemp(out, targetExpr, newExpr.callee);
    const evalArgs: Expression[] = [];
    for (const arg of newExpr.arguments) {
      if (arg === undefined || arg.kind === "spread") return false;
      const v = emitExpr(out, arg);
      if (v === undefined) return false;
      evalArgs.push(emitIntoTemp(out, v, arg));
    }
    const directCands =
      callee.kind === "identifier"
        ? plan.ctorByIdentifier.get(callee.name)
        : undefined;
    const fwKey =
      callee.kind === "member" && !callee.optional && !callee.private
        ? callee.property
        : callee.kind === "identifier"
          ? callee.name
          : undefined;
    const fwCands =
      fwKey !== undefined ? plan.forwardingInitsByName.get(fwKey) : undefined;
    const subRes = ctx.freshName("$inr");
    const subDone = ctx.freshName("$ind");
    const subStmts = emitInlineConstructCandidates(
      plan,
      directCands,
      fwCands,
      targetTemp,
      evalArgs,
      subRes,
      subDone,
      newExpr,
      depth + 1,
      activeSpans,
      ctx,
      undefined,
      sink,
    );
    if (subStmts === undefined) return false;
    out.push(
      letVar(
        subDone,
        bool(false, newExpr),
        newExpr,
        namedType("boolean", newExpr),
      ),
    );
    for (const s of subStmts) out.push(s);
    out.push(
      ifStmt(
        un("!", ident(subDone, newExpr), newExpr),
        breakTo(bailLabel, newExpr),
        undefined,
        newExpr,
      ),
    );
    return true;
  }

  function emitCallIntoSink(
    out: Statement[],
    callExpr: Expression,
    sink: ScalarObjectSink,
  ): boolean {
    if (
      callExpr.kind !== "call" ||
      depth >= maxInlineDepth ||
      callExpr.optional
    )
      return false;
    const callee = unwrapGroup(callExpr.callee);
    if (callee.kind !== "member" || callee.optional || callee.private)
      return false;
    const subCandidates = selectMethodCandidates(
      plan,
      callee,
      -1,
      callExpr.arguments.length,
    );
    if (subCandidates === undefined || subCandidates.length !== 1) return false;
    let recvScalar: ScalarObjectBinding | undefined = lookupScalarBinding(
      callee.object,
    );
    let objTemp: Expression;
    let fnVal: Expression;
    if (recvScalar !== undefined) {
      const site = recvScalar.constructSite;
      if (site === undefined || recvScalar.keys.includes(callee.property))
        return false;
      objTemp = ident("undefined", callee.object);
      fnVal = emitScalarMethodLookup(out, site, callee.property, callee);
    } else {
      const rawRecv = unwrapGroup(callee.object);
      let chainedRecv: ScalarObjectBinding | undefined = undefined;
      const singleSub = subCandidates[0];
      if (
        singleSub !== undefined &&
        (rawRecv.kind === "call" || rawRecv.kind === "new") &&
        !candidateEscapesReceiver(plan, singleSub, false)
      ) {
        chainedRecv = tryEmitExprIntoScalar(out, rawRecv, callee.property);
      }
      const chainedSite =
        chainedRecv !== undefined ? chainedRecv.constructSite : undefined;
      if (chainedRecv !== undefined && chainedSite !== undefined) {
        recvScalar = chainedRecv;
        objTemp = ident("undefined", callee.object);
        fnVal = emitScalarMethodLookup(
          out,
          chainedSite,
          callee.property,
          callee,
        );
      } else {
        const obj = emitExpr(out, callee.object);
        if (obj === undefined) return false;
        objTemp = emitIntoTemp(out, obj, callee.object);
        fnVal = emitPropertyRead(out, objTemp, callee.property, callee, true);
      }
    }
    const evalArgs: Expression[] = [];
    const subArgScalars: (ScalarObjectBinding | undefined)[] = [];
    let anySubArgScalar = false;
    const singleSub = subCandidates[0];
    for (let ai: number = 0; ai < callExpr.arguments.length; ai++) {
      const arg = callExpr.arguments[ai];
      if (arg === undefined || arg.kind === "spread") return false;
      const paramSafe =
        singleSub !== undefined && !candidateEscapesParam(plan, singleSub, ai);
      const existing = lookupScalarBinding(arg);
      if (existing !== undefined) {
        if (!paramSafe) return false;
        subArgScalars.push(existing);
        evalArgs.push(ident("undefined", arg));
        anySubArgScalar = true;
        continue;
      }
      if (paramSafe) {
        const rawArg = unwrapGroup(arg);
        if (rawArg.kind === "call" || rawArg.kind === "new") {
          const chainedArg = tryEmitExprIntoScalar(out, rawArg, undefined);
          if (chainedArg !== undefined) {
            subArgScalars.push(chainedArg);
            evalArgs.push(ident("undefined", arg));
            anySubArgScalar = true;
            continue;
          }
        }
      }
      const v = emitExpr(out, arg);
      if (v === undefined) return false;
      evalArgs.push(emitIntoTemp(out, v, arg));
      subArgScalars.push(undefined);
    }
    const subRes = ctx.freshName("$isr");
    const subDone = ctx.freshName("$isd");
    const subWritten = new Set<string>();
    const sameThis: boolean =
      recvScalar === undefined && unwrapGroup(callee.object).kind === "this";
    const subOuterReads: ReadForwardState = {
      thisProps: sameThis ? thisReads : new Map<string, string>(),
      globalChains: globalChainReads,
      thisShapeGroup: sameThis && !committed ? inlineThisShapeGroup : undefined,
    };
    const subExported: ReadForwardState = {
      thisProps: new Map<string, string>(),
      globalChains: new Map<string, string>(),
    };
    const subStmts = emitInlineCandidates(
      plan,
      subCandidates,
      fnVal,
      objTemp,
      evalArgs,
      subRes,
      subDone,
      callExpr,
      depth + 1,
      activeSpans,
      ctx,
      false,
      tx,
      writtenProps,
      subWritten,
      recvScalar !== undefined ||
        (unwrapGroup(callee.object).kind === "this" && thisIsOrdinaryObject),
      recvScalar,
      anySubArgScalar ? subArgScalars : undefined,
      sink,
      recvScalar === undefined,
      subOuterReads,
      subExported,
    );
    if (subStmts === undefined) return false;
    for (const p of subWritten) {
      writtenProps.add(p);
      if (writtenPropsOut !== undefined) writtenPropsOut.add(p);
      thisReads.delete(p);
      if (exportedReadsOut !== undefined) exportedReadsOut.thisProps.delete(p);
      forwarded.delete(p);
      invalidateForwardedBase("this." + p);
    }
    mergeSubReads(subExported, sameThis);
    out.push(
      letVar(
        subDone,
        bool(false, callExpr),
        callExpr,
        namedType("boolean", callExpr),
      ),
    );
    for (const s of subStmts) out.push(s);
    out.push(
      ifStmt(
        un("!", ident(subDone, callExpr), callExpr),
        breakTo(bailLabel, callExpr),
        undefined,
        callExpr,
      ),
    );
    return true;
  }

  function tryEmitExprIntoScalar(
    out: Statement[],
    rawExpr: Expression,
    forbiddenOwnKey: string | undefined,
  ): ScalarObjectBinding | undefined {
    if (depth >= maxInlineDepth) return undefined;
    let resolved: ResolvedScalarCtor | undefined = undefined;
    if (rawExpr.kind === "new") {
      resolved = resolveUniqueNewConstructor(plan, rawExpr, activeSpans);
    } else if (rawExpr.kind === "call" && !rawExpr.optional) {
      const c = unwrapGroup(rawExpr.callee);
      if (c.kind === "member" && !c.optional && !c.private) {
        const list = selectMethodCandidates(
          plan,
          c,
          -1,
          rawExpr.arguments.length,
        );
        if (list !== undefined && list.length === 1) {
          const single = list[0];
          if (
            single !== undefined &&
            single.slotIndex >= 0 &&
            !activeSpans.has(single.spanStart)
          ) {
            let shadowed = false;
            for (const free of single.freeIdentifiers) {
              if (ctx.isFreeIdentifierShadowed(free)) {
                shadowed = true;
                break;
              }
            }
            if (!shadowed) {
              resolved = analyzeScalarReturnConstructor(
                plan,
                single,
                activeSpans,
              );
            }
          }
        }
      }
    }
    if (resolved === undefined) return undefined;
    if (
      forbiddenOwnKey !== undefined &&
      resolved.keys.includes(forbiddenOwnKey)
    )
      return undefined;
    for (const free of resolved.ctor.freeIdentifiers) {
      if (ctx.isFreeIdentifierShadowed(free)) return undefined;
    }
    const fieldVars: string[] = [];
    const savedOutLen = out.length;
    const savedEmitFailed = emitFailed;
    for (let k: number = 0; k < resolved.keys.length; k++) {
      const fv = ctx.freshName("$iso");
      fieldVars.push(fv);
      out.push(
        letVar(
          fv,
          ident("undefined", rawExpr),
          rawExpr,
          namedType("unknown", rawExpr),
        ),
      );
    }
    const siteExpr = ctx.sharedConstructSite(
      resolved.keys,
      rawExpr,
      resolved.ctor.slotIndex,
    );
    const sink: ScalarObjectSink = {
      keys: resolved.keys,
      fieldVars,
      constructSite: siteExpr,
    };
    const ok =
      rawExpr.kind === "new"
        ? emitNewIntoSink(out, rawExpr, sink)
        : rawExpr.kind === "call"
          ? emitCallIntoSink(out, rawExpr, sink)
          : false;
    if (!ok || emitFailed) {
      out.length = savedOutLen;
      emitFailed = savedEmitFailed;
      return undefined;
    }
    return {
      keys: resolved.keys,
      fieldVars,
      constructSite: siteExpr,
      localOwned: true,
    };
  }

  function tryEmitCoalescedConstruct(
    out: Statement[],
    blockStmts: readonly (Statement | undefined)[],
    startIdx: number,
  ): number {
    if (committed || depth >= maxInlineDepth) return -1;
    const first = blockStmts[startIdx];
    if (
      first === undefined ||
      first.kind !== "variable" ||
      first.declarations.length !== 1
    )
      return -1;
    const decl = first.declarations[0];
    if (
      decl === undefined ||
      decl.kind === "object-binding" ||
      decl.kind === "array-binding"
    )
      return -1;
    const declInit = decl.initializer;
    if (declInit === undefined) return -1;
    const localVar = locals.get(decl.name);
    if (localVar === undefined) return -1;
    const initExpr = unwrapGroup(declInit);
    if (initExpr.kind !== "new") return -1;
    const newCallee = unwrapGroup(initExpr.callee);
    const directList =
      newCallee.kind === "identifier"
        ? plan.ctorByIdentifier.get(newCallee.name)
        : undefined;
    const fwKey =
      newCallee.kind === "member" && !newCallee.optional && !newCallee.private
        ? newCallee.property
        : newCallee.kind === "identifier"
          ? newCallee.name
          : undefined;
    const fwList =
      fwKey !== undefined ? plan.forwardingInitsByName.get(fwKey) : undefined;
    const matched: {
      readonly ctor: ConstructorCandidate;
      readonly isForwarding: boolean;
    }[] = [];
    if (directList !== undefined) {
      for (const c of directList) {
        if (c.slotIndex >= 0 && !activeSpans.has(c.spanStart))
          matched.push({ ctor: c, isForwarding: false });
      }
    }
    if (fwList !== undefined) {
      for (const c of fwList) {
        if (c.slotIndex >= 0 && !activeSpans.has(c.spanStart))
          matched.push({ ctor: c, isForwarding: true });
      }
    }
    if (matched.length !== 1) return -1;
    const entry = matched[0];
    if (entry === undefined) return -1;
    const ctor = entry.ctor;
    for (const free of ctor.freeIdentifiers) {
      if (ctx.isFreeIdentifierShadowed(free)) return -1;
    }
    const fieldIndexByKey = new Map<string, number>();
    const fieldKeys: string[] = [];
    for (let k: number = 0; k < ctor.fields.length; k++) {
      const f = ctor.fields[k];
      if (f === undefined) return -1;
      fieldIndexByKey.set(f.key, k);
      fieldKeys.push(f.key);
    }
    const overrides: { readonly index: number; readonly expr: Expression }[] =
      [];
    let endIdx = startIdx;
    for (let j: number = startIdx + 1; j < blockStmts.length; j++) {
      const next = blockStmts[j];
      if (next === undefined || next.kind !== "expression") break;
      const e = unwrapGroup(next.expression);
      if (e.kind !== "assignment") break;
      const t = unwrapGroup(e.target);
      if (t.kind !== "member" || t.optional || t.private) break;
      const obj = unwrapGroup(t.object);
      if (obj.kind !== "identifier" || obj.name !== decl.name) break;
      const fi = fieldIndexByKey.get(t.property);
      if (fi === undefined) break;
      if (!isPureOverrideExpr(e.value, decl.name)) break;
      overrides.push({ index: fi, expr: e.value });
      endIdx = j;
    }
    // Check for dead initial construct immediately overwritten (`var r = new Color(0,0,0); r = expr;`)
    // where `expr` does not reference `r` (e.g. Color.prototype.blend).
    let deadOverwrite = false;
    if (overrides.length === 0 && startIdx + 1 < blockStmts.length) {
      const nextStmt = blockStmts[startIdx + 1];
      if (nextStmt !== undefined && nextStmt.kind === "expression") {
        const nextExpr = unwrapGroup(nextStmt.expression);
        if (nextExpr.kind === "assignment") {
          const nextTarget = unwrapGroup(nextExpr.target);
          if (
            nextTarget.kind === "identifier" &&
            nextTarget.name === decl.name &&
            !exprMentionsIdent(nextExpr.value, decl.name)
          ) {
            deadOverwrite = true;
          }
        }
      }
    }
    if (overrides.length === 0 && !deadOverwrite) return -1;

    // Determine whether the constructed local can stay purely scalar inside
    // this candidate (followed only by optional `r.m()` on non-escaping method
    // and `return r;`), avoiding allocation entirely when `scalarOut` is active
    // or coalescing mutations like `result.limit()` before a single allocation!
    let keepLocalScalar = false;
    if (!deadOverwrite && ctor.fields.length >= 1 && ctor.fields.length <= 6) {
      let allSafeTail = true;
      let sawReturn = false;
      for (let j: number = endIdx + 1; j < blockStmts.length; j++) {
        const tail = blockStmts[j];
        if (tail === undefined || tail.kind === "empty") continue;
        if (tail.kind === "return") {
          const re = tail.expression;
          if (re !== undefined) {
            const rawRe = unwrapGroup(re);
            if (rawRe.kind === "identifier" && rawRe.name === decl.name) {
              sawReturn = true;
              break;
            }
          }
          allSafeTail = false;
          break;
        }
        if (tail.kind === "expression") {
          const te = unwrapGroup(tail.expression);
          if (te.kind === "call" && !te.optional && te.arguments.length === 0) {
            const tc = unwrapGroup(te.callee);
            if (tc.kind === "member" && !tc.optional && !tc.private) {
              const tcObj = unwrapGroup(tc.object);
              if (
                tcObj.kind === "identifier" &&
                tcObj.name === decl.name &&
                !fieldKeys.includes(tc.property)
              ) {
                const mc = selectMethodCandidates(plan, tc, -1, 0);
                const mc0 =
                  mc !== undefined && mc.length === 1 ? mc[0] : undefined;
                if (
                  mc0 !== undefined &&
                  !candidateEscapesReceiver(plan, mc0, true)
                ) {
                  continue;
                }
              }
            }
          }
        }
        allSafeTail = false;
        break;
      }
      if (allSafeTail && sawReturn) keepLocalScalar = true;
    }

    // Emit constructor callee, original arguments, and ConstructSite guard.
    const targetExpr = emitExpr(out, initExpr.callee);
    if (targetExpr === undefined) return -1;
    const targetTemp = emitIntoTemp(out, targetExpr, initExpr.callee);
    const evalArgs: Expression[] = [];
    for (const arg of initExpr.arguments) {
      if (arg === undefined) {
        emitFailed = true;
        return -1;
      }
      const v = emitExpr(out, arg);
      if (v === undefined) return -1;
      evalArgs.push(emitIntoTemp(out, v, arg));
    }
    const outSink = scalarOut;
    const siteExpr =
      keepLocalScalar &&
      outSink !== undefined &&
      keysMatch(fieldKeys, outSink.keys)
        ? outSink.constructSite
        : ctx.sharedConstructSite(fieldKeys, initExpr, ctor.slotIndex);
    const slotRef = ctx.slotField(ctor.slotIndex, initExpr);
    const cachedCtor = propAccess(siteExpr, "constructCtor", initExpr);
    const fastHit = bin(
      "&&",
      bin("!==", cachedCtor, ident("undefined", initExpr), initExpr),
      bin(
        "&&",
        bin("===", targetTemp, cachedCtor, initExpr),
        bin(
          "===",
          propAccess(siteExpr, "constructEpoch", initExpr),
          propAccess(
            propAccess(siteExpr, "constructEpochRef", initExpr),
            "propertyEpochTick",
            initExpr,
          ),
          initExpr,
        ),
        initExpr,
      ),
      initExpr,
    );
    const warmHit = callHelper(
      "warmConstructSite",
      [
        targetTemp,
        slotRef,
        bool(entry.isForwarding, initExpr),
        ident("$errors", initExpr),
        siteExpr,
      ],
      initExpr,
    );
    out.push(
      ifStmt(
        un("!", bin("||", fastHit, warmHit, initExpr), initExpr),
        breakTo(bailLabel, initExpr),
        undefined,
        initExpr,
      ),
    );

    // Skip dead constructor setup & initial field evaluation when every field
    // is overwritten (or the whole object is dead-overwritten, as in Color.blend)
    // and the constructor body is pure over its local parameters.
    const overriddenIndices = new Set<number>();
    for (const ov of overrides) overriddenIndices.add(ov.index);
    const skipDeadCtorBody =
      (deadOverwrite || overriddenIndices.size === ctor.fields.length) &&
      isPureCtorBodyForOverride(ctor);

    const fieldValues: Expression[] = [];
    if (skipDeadCtorBody) {
      for (let fi: number = 0; fi < ctor.fields.length; fi++) {
        fieldValues.push(ident("undefined", initExpr));
      }
    } else {
      const savedLocals = new Map<string, string>();
      for (const [k, v] of locals) savedLocals.set(k, v);
      const savedScalars = new Map<string, ScalarObjectBinding>();
      for (const [k, v] of scalarBindings) savedScalars.set(k, v);
      locals.clear();
      scalarBindings.clear();
      for (let p: number = 0; p < ctor.parameters.length; p++) {
        const pName = ctor.parameters[p];
        if (pName === undefined) continue;
        const pVar = ctx.freshName("$cp");
        locals.set(pName, pVar);
        const actual = evalArgs[p];
        out.push(
          letVar(
            pVar,
            actual === undefined ? ident("undefined", initExpr) : actual,
            initExpr,
            namedType("unknown", initExpr),
          ),
        );
      }
      if (ctor.setupStatements.length > 0) {
        emitStmt(out, blockOf(ctor.setupStatements, initExpr), false);
        if (emitFailed) {
          locals.clear();
          for (const [k, lv] of savedLocals) locals.set(k, lv);
          scalarBindings.clear();
          for (const [k, sv] of savedScalars) scalarBindings.set(k, sv);
          return -1;
        }
      }
      for (const f of ctor.fields) {
        const v = emitExpr(out, f.value, false);
        if (v === undefined) {
          locals.clear();
          for (const [k, lv] of savedLocals) locals.set(k, lv);
          scalarBindings.clear();
          for (const [k, sv] of savedScalars) scalarBindings.set(k, sv);
          return -1;
        }
        fieldValues.push(emitIntoTemp(out, v, f.value));
      }
      locals.clear();
      for (const [k, lv] of savedLocals) locals.set(k, lv);
      scalarBindings.clear();
      for (const [k, sv] of savedScalars) scalarBindings.set(k, sv);
    }

    // Now evaluate overriding RHS expressions in program order in caller scope.
    for (const ov of overrides) {
      const v = emitExpr(out, ov.expr, false);
      if (v === undefined) return -1;
      fieldValues[ov.index] = emitIntoTemp(out, v, ov.expr);
    }

    let recheckEpoch =
      !skipDeadCtorBody &&
      ctor.setupStatements.length > 0 &&
      !isEpochPureStmt(blockOf(ctor.setupStatements, initExpr));
    if (!recheckEpoch && !skipDeadCtorBody) {
      for (const f of ctor.fields) {
        if (!isEpochPureExpr(f.value)) {
          recheckEpoch = true;
          break;
        }
      }
    }
    if (!recheckEpoch) {
      for (const ov of overrides) {
        if (!isEpochPureExpr(ov.expr)) {
          recheckEpoch = true;
          break;
        }
      }
    }
    if (deadOverwrite) {
      if (recheckEpoch) {
        out.push(
          ifStmt(
            bin(
              "!==",
              propAccess(siteExpr, "constructEpoch", initExpr),
              propAccess(
                propAccess(siteExpr, "constructEpochRef", initExpr),
                "propertyEpochTick",
                initExpr,
              ),
              initExpr,
            ),
            breakTo(bailLabel, initExpr),
            undefined,
            initExpr,
          ),
        );
      }
      invalidateForwardedBase("local:" + decl.name);
      // When followed immediately by `r = <call/new>; return r;` and `scalarOut`
      // is active, emit the overwriting call/new directly into `scalarOut`!
      if (outSink !== undefined && startIdx + 2 < blockStmts.length) {
        const assignSt = blockStmts[startIdx + 1];
        const retSt = blockStmts[startIdx + 2];
        if (
          assignSt !== undefined &&
          assignSt.kind === "expression" &&
          retSt !== undefined &&
          retSt.kind === "return"
        ) {
          const retStExpr = retSt.expression;
          if (retStExpr !== undefined) {
            const assignE = unwrapGroup(assignSt.expression);
            const retE = unwrapGroup(retStExpr);
            if (
              assignE.kind === "assignment" &&
              retE.kind === "identifier" &&
              retE.name === decl.name
            ) {
              const rawRhs = unwrapGroup(assignE.value);
              let sunk = false;
              if (rawRhs.kind === "new") {
                sunk = emitNewIntoSink(out, rawRhs, outSink);
              } else if (rawRhs.kind === "call") {
                sunk = emitCallIntoSink(out, rawRhs, outSink);
              }
              if (sunk) {
                commitPendingStores(out, retSt);
                markDone(out, retSt);
                out.push(breakTo(returnLabel, retSt));
                return startIdx + 2;
              }
            }
          }
        }
      }
      return startIdx;
    }
    if (keepLocalScalar) {
      if (recheckEpoch) {
        out.push(
          ifStmt(
            bin(
              "!==",
              propAccess(siteExpr, "constructEpoch", initExpr),
              propAccess(
                propAccess(siteExpr, "constructEpochRef", initExpr),
                "propertyEpochTick",
                initExpr,
              ),
              initExpr,
            ),
            breakTo(bailLabel, initExpr),
            undefined,
            initExpr,
          ),
        );
      }
      const localFieldVars: string[] = [];
      for (let k: number = 0; k < fieldValues.length; k++) {
        const fv = ctx.freshName("$csf");
        localFieldVars.push(fv);
        const initVal = fieldValues[k];
        out.push(
          letVar(
            fv,
            initVal === undefined ? ident("undefined", initExpr) : initVal,
            initExpr,
            namedType("unknown", initExpr),
          ),
        );
      }
      scalarBindings.set(decl.name, {
        keys: fieldKeys,
        fieldVars: localFieldVars,
        constructSite: siteExpr,
        localOwned: true,
      });
      invalidateForwardedBase("local:" + decl.name);
      return endIdx;
    }
    const ctorHelper = "createConstructedObject" + String(ctor.fields.length);
    const ctorArgs: Expression[] = [siteExpr];
    for (const fv of fieldValues) ctorArgs.push(fv);
    ctorArgs.push(bool(recheckEpoch, initExpr));
    const instName = ctx.freshName("$cin");
    out.push(
      constVar(instName, callHelper(ctorHelper, ctorArgs, initExpr), initExpr),
    );
    out.push(
      ifStmt(
        bin(
          "===",
          ident(instName, initExpr),
          ident("undefined", initExpr),
          initExpr,
        ),
        breakTo(bailLabel, initExpr),
        undefined,
        initExpr,
      ),
    );
    out.push(assignStmt(localVar, ident(instName, initExpr), decl));
    invalidateForwardedBase("local:" + decl.name);
    return endIdx;
  }

  function isBailFreeExpr(expr: Expression): boolean {
    const raw = unwrapGroup(expr);
    if (
      raw.kind === "number" ||
      raw.kind === "boolean" ||
      raw.kind === "string" ||
      raw.kind === "null" ||
      raw.kind === "this"
    )
      return true;
    if (raw.kind === "identifier")
      return raw.name === "undefined" || locals.has(raw.name);
    return false;
  }

  function isBailFreeStmt(stmt: Statement | undefined): boolean {
    if (stmt === undefined || stmt.kind === "empty") return true;
    if (stmt.kind === "return") {
      const retExpr = stmt.expression;
      return retExpr === undefined || isBailFreeExpr(retExpr);
    }
    if (stmt.kind === "block") {
      for (const child of stmt.statements) {
        if (!isBailFreeStmt(child)) return false;
      }
      return true;
    }
    return false;
  }

  function emitStmt(out: Statement[], stmt: Statement, isFinal: boolean): void {
    if (emitFailed) return;
    switch (stmt.kind) {
      case "empty":
        return;
      case "block": {
        const len = stmt.statements.length;
        const tailBailFree: boolean[] = [];
        for (let i: number = 0; i < len; i++) tailBailFree.push(false);
        let suffixFree: boolean = isFinal;
        for (let i: number = len - 1; i >= 0; i--) {
          tailBailFree[i] = suffixFree;
          if (suffixFree) suffixFree = isBailFreeStmt(stmt.statements[i]);
        }
        for (let i: number = 0; i < len; i++) {
          const coalescedEnd = tryEmitCoalescedConstruct(
            out,
            stmt.statements,
            i,
          );
          if (coalescedEnd >= i) {
            if (emitFailed) return;
            i = coalescedEnd;
            continue;
          }
          const child = stmt.statements[i];
          if (child !== undefined)
            emitStmt(out, child, tailBailFree[i] === true);
        }
        return;
      }
      case "variable":
        for (const decl of stmt.declarations) {
          if (
            decl === undefined ||
            decl.kind === "object-binding" ||
            decl.kind === "array-binding"
          )
            continue;
          const local = locals.get(decl.name);
          if (local === undefined) {
            emitFailed = true;
            return;
          }
          if (decl.initializer !== undefined) {
            const init = emitExpr(out, decl.initializer, false);
            if (init === undefined) return;
            out.push(assignStmt(local, init, decl));
            invalidateForwardedBase("local:" + decl.name);
          }
        }
        return;
      case "expression": {
        const val = emitExpr(out, stmt.expression, isFinal);
        if (val === undefined) return;
        // Assignment/update/call expressions already emitted their side effects.
        if (stmt.expression.kind === "call" && val.kind === "call") {
          out.push({ ...atSpan(stmt), kind: "expression", expression: val });
        }
        return;
      }
      case "return": {
        if (localCondDepth > 0) sawConditionalReturn = true;
        const retExpr = stmt.expression;
        const outSink = scalarOut;
        if (outSink !== undefined) {
          if (retExpr === undefined) {
            emitFailed = true;
            return;
          }
          const rawRet = unwrapGroup(retExpr);
          const retScalar = lookupScalarBinding(rawRet);
          if (
            retScalar !== undefined &&
            keysMatch(retScalar.keys, outSink.keys)
          ) {
            if (retScalar.localOwned !== true) tx.returnsCallerObject = true;
            commitPendingStores(out, stmt);
            for (let k: number = 0; k < outSink.fieldVars.length; k++) {
              const dstVar = outSink.fieldVars[k];
              const srcVar = retScalar.fieldVars[k];
              if (dstVar !== undefined && srcVar !== undefined) {
                out.push(assignStmt(dstVar, ident(srcVar, stmt), stmt));
              }
            }
            markDone(out, stmt);
            out.push(breakTo(returnLabel, stmt));
            return;
          }
          if (rawRet.kind === "new") {
            if (!emitNewIntoSink(out, rawRet, outSink)) {
              emitFailed = true;
              return;
            }
            commitPendingStores(out, stmt);
            markDone(out, stmt);
            out.push(breakTo(returnLabel, stmt));
            return;
          }
          if (rawRet.kind === "call") {
            if (!emitCallIntoSink(out, rawRet, outSink)) {
              emitFailed = true;
              return;
            }
            commitPendingStores(out, stmt);
            markDone(out, stmt);
            out.push(breakTo(returnLabel, stmt));
            return;
          }
          emitFailed = true;
          return;
        }
        if (resultIsBoolean) {
          if (retExpr === undefined || !isBooleanResultExpr(retExpr)) {
            emitFailed = true;
            return;
          }
          const val = emitExpr(out, retExpr, true);
          if (val === undefined) return;
          const boolName = ctx.freshName("$irb");
          out.push(
            constVar(boolName, val, retExpr, namedType("boolean", retExpr)),
          );
          commitPendingStores(out, stmt);
          out.push(assignStmt(resultName, ident(boolName, stmt), stmt));
          markDone(out, stmt);
          out.push(breakTo(returnLabel, stmt));
          return;
        }
        if (retExpr !== undefined) {
          const retScalar = lookupScalarBinding(retExpr),
            retSite = retScalar?.constructSite;
          if (retScalar !== undefined && retSite !== undefined) {
            if (retScalar.localOwned !== true) tx.returnsCallerObject = true;
            const ctorHelper =
              "createConstructedObject" + String(retScalar.fieldVars.length);
            const ctorArgs: Expression[] = [retSite];
            for (const fv of retScalar.fieldVars)
              ctorArgs.push(ident(fv, retExpr));
            ctorArgs.push(bool(false, retExpr));
            const instName = ctx.freshName("$csm");
            out.push(
              constVar(
                instName,
                callHelper(ctorHelper, ctorArgs, retExpr),
                retExpr,
              ),
            );
            out.push(
              ifStmt(
                bin(
                  "===",
                  ident(instName, retExpr),
                  ident("undefined", retExpr),
                  retExpr,
                ),
                breakTo(bailLabel, retExpr),
                undefined,
                retExpr,
              ),
            );
            commitPendingStores(out, stmt);
            out.push(assignStmt(resultName, ident(instName, stmt), stmt));
            markDone(out, stmt);
            out.push(breakTo(returnLabel, stmt));
            return;
          }
          const val = emitExpr(out, retExpr, true);
          if (val === undefined) return;
          const valTemp = emitIntoTemp(out, val, retExpr);
          commitPendingStores(out, stmt);
          out.push(assignStmt(resultName, valTemp, stmt));
        } else {
          commitPendingStores(out, stmt);
          out.push(assignStmt(resultName, ident("undefined", stmt), stmt));
        }
        markDone(out, stmt);
        out.push(breakTo(returnLabel, stmt));
        return;
      }
      case "throw":
        if (committed) {
          const val = emitExpr(out, stmt.expression, false);
          if (val === undefined) return;
          out.push({ ...atSpan(stmt), kind: "throw", expression: val });
          return;
        }
        out.push(breakTo(bailLabel, stmt));
        return;
      case "while": {
        if (!committed) {
          emitFailed = true;
          return;
        }
        clearAllReads();
        const loopBody: Statement[] = [];
        const test = emitBoolean(loopBody, stmt.test, stmt.test);
        loopBody.push(
          ifStmt(
            un("!", test, stmt.test),
            { ...atSpan(stmt.test), kind: "break" },
            undefined,
            stmt.test,
          ),
        );
        emitStmt(loopBody, stmt.body, false);
        clearAllReads();
        out.push({
          ...atSpan(stmt),
          kind: "while",
          test: bool(true, stmt),
          body: blockOf(loopBody, stmt.body),
        });
        return;
      }
      case "break":
        if (!committed || stmt.label !== undefined) {
          emitFailed = true;
          return;
        }
        out.push({ ...atSpan(stmt), kind: "break" });
        return;
      case "continue":
        if (!committed || stmt.label !== undefined) {
          emitFailed = true;
          return;
        }
        out.push({ ...atSpan(stmt), kind: "continue" });
        return;
      case "if": {
        const test = emitBoolean(out, stmt.test, stmt);
        const savedWritten = cloneStringSet(writtenProps);
        const savedFwd = cloneForwardedMap(forwarded);
        const savedThisReads = cloneStringMap(thisReads);
        const savedGlobalChains = cloneStringMap(globalChainReads);
        const savedClearGen = clearGeneration;
        tx.conditionalDepth++;
        localCondDepth++;
        const cons: Statement[] = [];
        emitStmt(cons, stmt.consequent, isFinal);
        const consWritten = cloneStringSet(writtenProps);
        writtenProps.clear();
        for (const p of savedWritten) writtenProps.add(p);
        forwarded.clear();
        for (const [k, v] of savedFwd) forwarded.set(k, v);
        thisReads.clear();
        globalChainReads.clear();
        for (const [k, v] of savedThisReads) thisReads.set(k, v);
        for (const [k, v] of savedGlobalChains) globalChainReads.set(k, v);
        let alt: Statement | undefined = undefined;
        const alternate = stmt.alternate;
        if (alternate !== undefined) {
          const altStmts: Statement[] = [];
          emitStmt(altStmts, alternate, isFinal);
          alt = blockOf(altStmts, alternate);
        }
        localCondDepth--;
        tx.conditionalDepth--;
        for (const p of consWritten) writtenProps.add(p);
        thisReads.clear();
        globalChainReads.clear();
        if (clearGeneration === savedClearGen) {
          for (const [k, v] of savedThisReads) {
            if (!writtenProps.has(k)) thisReads.set(k, v);
          }
          if (writtenProps.size === savedWritten.size) {
            for (const [k, v] of savedGlobalChains) globalChainReads.set(k, v);
          }
        }
        for (const p of writtenProps) {
          if (!savedWritten.has(p)) {
            forwarded.delete(p);
            invalidateForwardedBase("this." + p);
            if (exportedReadsOut !== undefined)
              exportedReadsOut.thisProps.delete(p);
          }
        }
        out.push(ifStmt(test, blockOf(cons, stmt.consequent), alt, stmt));
        return;
      }
      case "switch": {
        const disc = emitExpr(out, stmt.expression, false);
        if (disc === undefined) return;
        const discTemp = emitIntoTemp(out, disc, stmt.expression);
        let defaultClause: SwitchClause | undefined = undefined;
        const valueClauses: SwitchClause[] = [];
        for (const clause of stmt.clauses) {
          if (clause === undefined) continue;
          if (clause.test === undefined) defaultClause = clause;
          else valueClauses.push(clause);
        }
        const savedWritten = cloneStringSet(writtenProps);
        const savedFwd = cloneForwardedMap(forwarded);
        const savedThisReads = cloneStringMap(thisReads);
        const savedGlobalChains = cloneStringMap(globalChainReads);
        const savedClearGen = clearGeneration;
        const allWritten = cloneStringSet(savedWritten);
        tx.conditionalDepth++;
        localCondDepth++;
        let chain: Statement | undefined = undefined;
        if (defaultClause !== undefined) {
          writtenProps.clear();
          for (const p of savedWritten) writtenProps.add(p);
          forwarded.clear();
          for (const [k, v] of savedFwd) forwarded.set(k, v);
          thisReads.clear();
          globalChainReads.clear();
          for (const [k, v] of savedThisReads) thisReads.set(k, v);
          for (const [k, v] of savedGlobalChains) globalChainReads.set(k, v);
          const defStmts: Statement[] = [];
          const ret = defaultClause.statements[0];
          if (ret !== undefined) emitStmt(defStmts, ret, isFinal);
          for (const p of writtenProps) allWritten.add(p);
          chain = blockOf(defStmts, defaultClause);
        }
        for (let i: number = valueClauses.length - 1; i >= 0; i--) {
          const clause = valueClauses[i];
          if (clause === undefined) continue;
          const clauseTest = clause.test;
          if (clauseTest === undefined) continue;
          const testVal = emitExpr(out, clauseTest, false);
          if (testVal === undefined) {
            localCondDepth--;
            tx.conditionalDepth--;
            return;
          }
          const testTemp =
            isKnownNonBigIntExpr(stmt.expression) ||
            isKnownNonBigIntExpr(clauseTest)
              ? testVal
              : emitIntoTemp(out, testVal, clauseTest);
          writtenProps.clear();
          for (const p of savedWritten) writtenProps.add(p);
          forwarded.clear();
          for (const [k, v] of savedFwd) forwarded.set(k, v);
          thisReads.clear();
          globalChainReads.clear();
          for (const [k, v] of savedThisReads) thisReads.set(k, v);
          for (const [k, v] of savedGlobalChains) globalChainReads.set(k, v);
          const consStmts: Statement[] = [];
          const ret = clause.statements[0];
          if (ret !== undefined) emitStmt(consStmts, ret, isFinal);
          for (const p of writtenProps) allWritten.add(p);
          chain = ifStmt(
            emitStrictEqual(
              discTemp,
              testTemp,
              stmt.expression,
              clauseTest,
              clause,
            ),
            blockOf(consStmts, clause),
            chain,
            clause,
          );
        }
        localCondDepth--;
        tx.conditionalDepth--;
        writtenProps.clear();
        for (const p of allWritten) writtenProps.add(p);
        thisReads.clear();
        globalChainReads.clear();
        if (clearGeneration === savedClearGen) {
          for (const [k, v] of savedThisReads) {
            if (!writtenProps.has(k)) thisReads.set(k, v);
          }
          if (writtenProps.size === savedWritten.size) {
            for (const [k, v] of savedGlobalChains) globalChainReads.set(k, v);
          }
        }
        if (exportedReadsOut !== undefined) {
          const exportedThis = exportedReadsOut.thisProps;
          for (const p of writtenProps) {
            if (!savedWritten.has(p)) exportedThis.delete(p);
          }
        }
        forwarded.clear();
        for (const [k, v] of savedFwd) {
          if (!allWritten.has(k) || savedWritten.has(k)) forwarded.set(k, v);
        }
        if (chain !== undefined) out.push(chain);
        return;
      }
      default:
        emitFailed = true;
        return;
    }
  }

  function finalizeBody(): Statement[] {
    // A stored field may alias a materialized object, and a returned one must
    // keep its identity: only a live deferred object is safe there.
    if (tx.pendingStores.length > 0 || tx.returnsCallerObject)
      for (const reads of materializedReads)
        reads.splice(0, reads.length, breakTo(bailLabel, callSpan));
    let finalBody: Statement[] = stmts;
    if ((isRootTransaction || committed) && tx.hoistedDecls.length > 0) {
      finalBody = [];
      for (const d of tx.hoistedDecls) finalBody.push(d);
      for (const s of stmts) finalBody.push(s);
    }
    return [
      {
        ...atSpan(callSpan),
        kind: "label",
        name: returnLabel,
        body: blockOf(finalBody, callSpan),
      },
    ];
  }

  if (constructSpec !== undefined) {
    emitStmt(stmts, cand.body, false);
    if (emitFailed) return undefined;
    const outSink = scalarOut;
    const nestedSinks =
      outSink !== undefined ? outSink.nestedFieldSinks : undefined;
    const fieldValues: (Expression | undefined)[] = [];
    for (let k: number = 0; k < constructSpec.fields.length; k++) {
      const field = constructSpec.fields[k];
      if (field === undefined) return undefined;
      const nSink = nestedSinks !== undefined ? nestedSinks[k] : undefined;
      if (nSink !== undefined) {
        const rawFieldVal = unwrapGroup(field.value);
        if (
          rawFieldVal.kind === "new" &&
          emitNewIntoSink(stmts, rawFieldVal, nSink)
        ) {
          fieldValues.push(undefined);
          continue;
        }
        return undefined;
      }
      const v = emitExpr(stmts, field.value, false);
      if (v === undefined) return undefined;
      fieldValues.push(emitIntoTemp(stmts, v, field.value));
    }
    let recheckEpoch = !isEpochPureStmt(cand.body);
    if (!recheckEpoch) {
      for (const field of constructSpec.fields) {
        if (!isEpochPureExpr(field.value)) {
          recheckEpoch = true;
          break;
        }
      }
    }
    if (outSink !== undefined) {
      if (recheckEpoch) {
        stmts.push(
          ifStmt(
            bin(
              "!==",
              propAccess(constructSpec.siteExpr, "constructEpoch", callSpan),
              propAccess(
                propAccess(
                  constructSpec.siteExpr,
                  "constructEpochRef",
                  callSpan,
                ),
                "propertyEpochTick",
                callSpan,
              ),
              callSpan,
            ),
            breakTo(bailLabel, callSpan),
            undefined,
            callSpan,
          ),
        );
      }
      for (let k: number = 0; k < fieldValues.length; k++) {
        const dstVar = outSink.fieldVars[k];
        const fv = fieldValues[k];
        if (dstVar !== undefined && fv !== undefined) {
          stmts.push(assignStmt(dstVar, fv, callSpan));
        }
      }
      markDone(stmts, callSpan);
      return finalizeBody();
    }
    const ctorHelper =
      "createConstructedObject" + String(constructSpec.fields.length);
    const ctorArgs: Expression[] = [constructSpec.siteExpr];
    for (const fv of fieldValues) {
      if (fv === undefined) return undefined;
      ctorArgs.push(fv);
    }
    ctorArgs.push(bool(recheckEpoch, callSpan));
    const instName = ctx.freshName("$iin");
    stmts.push(
      constVar(instName, callHelper(ctorHelper, ctorArgs, callSpan), callSpan),
    );
    stmts.push(
      ifStmt(
        bin(
          "===",
          ident(instName, callSpan),
          ident("undefined", callSpan),
          callSpan,
        ),
        breakTo(bailLabel, callSpan),
        undefined,
        callSpan,
      ),
    );
    stmts.push(assignStmt(resultName, ident(instName, callSpan), callSpan));
    markDone(stmts, callSpan);
    return finalizeBody();
  }

  const sgFactory = ctx.sharedShapeGroupCache;
  const outerThisSg =
    outerReads !== undefined ? outerReads.thisShapeGroup : undefined;
  if (!committed && receiverScalar === undefined && outerThisSg !== undefined) {
    inlineThisShapeGroup = outerThisSg;
    inlineShapeGroups.push(outerThisSg);
  }
  if (sgFactory !== undefined && !committed) {
    const allowThisShapeGroup: boolean =
      receiverScalar === undefined &&
      cand.usesThis &&
      inlineThisShapeGroup === undefined;
    const thisExactKeys = allowThisShapeGroup
      ? plan.methodOwnerKeysBySpan.get(cand.spanStart)
      : undefined;
    const paramSet = new Set<string>();
    if (!committed) {
      for (let pi: number = 0; pi < cand.parameters.length; pi++) {
        const pn = cand.parameters[pi];
        if (pn !== undefined && !scalarBindings.has(pn) && locals.has(pn)) {
          paramSet.add(pn);
        }
      }
    }
    const picked = collectInlineShapeGroupCandidates(
      cand.body,
      allowThisShapeGroup,
      paramSet,
      committed,
      thisExactKeys,
    );
    let pickedHasThis = false;
    for (const p of picked) {
      if (p !== undefined && p.isThis) {
        pickedHasThis = true;
        break;
      }
    }
    if (
      !committed &&
      allowThisShapeGroup &&
      thisExactKeys !== undefined &&
      !pickedHasThis &&
      countNestedThisCalls(cand.body) >= 2
    ) {
      const syntheticKeys = new Map<string, number>();
      for (const k of thisExactKeys) syntheticKeys.set(k, 1);
      picked.unshift({
        keyCounts: syntheticKeys,
        writtenKeys: new Set<string>(),
        firstWriteKeys: new Set<string>(),
        readCount: 1,
        writeCount: 0,
        totalAccesses: 2,
        isThis: true,
        paramName: "",
      });
    }
    const maxGroups = picked.length < 3 ? picked.length : 3;
    for (let gi: number = 0; gi < maxGroups; gi++) {
      const acc = picked[gi];
      if (acc === undefined) continue;
      if (committed && !acc.isThis) continue;
      let sortedParamKeys: string | undefined = undefined;
      if (!acc.isThis && acc.keyCounts.size >= 2 && acc.keyCounts.size <= 8) {
        const pkList: string[] = [];
        for (const [k] of acc.keyCounts) pkList.push(k);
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
        sortedParamKeys = pkList.join("\0");
      }
      const exactKeys =
        acc.isThis && thisExactKeys !== undefined
          ? thisExactKeys
          : sortedParamKeys !== undefined
            ? (plan.uniqueCtorKeysByKeySet.get(sortedParamKeys) ??
              plan.uniqueCtorKeysByKeySubset.get(sortedParamKeys))
            : undefined;
      if (committed && exactKeys === undefined) continue;
      const keys: string[] = [];
      let writtenMask = 0;
      let exactOrder = false;
      if (exactKeys !== undefined) {
        let matchedAny = false;
        for (let k: number = 0; k < exactKeys.length; k++) {
          const ek = exactKeys[k];
          if (ek === undefined) continue;
          keys.push(ek);
          if (acc.keyCounts.has(ek)) matchedAny = true;
          if (acc.writtenKeys.has(ek)) writtenMask |= 1 << k;
        }
        if (!matchedAny) continue;
        exactOrder = true;
      } else {
        const sortedKeys: { readonly key: string; readonly count: number }[] =
          [];
        for (const [key, count] of acc.keyCounts) {
          if (acc.firstWriteKeys.has(key)) continue;
          sortedKeys.push({ key, count });
        }
        if (sortedKeys.length < 3) continue;
        for (let ki: number = 1; ki < sortedKeys.length; ki++) {
          const cur = sortedKeys[ki];
          if (cur === undefined) continue;
          let kj = ki - 1;
          while (kj >= 0) {
            const prev = sortedKeys[kj];
            if (prev === undefined || prev.count >= cur.count) break;
            sortedKeys[kj + 1] = prev;
            kj--;
          }
          sortedKeys[kj + 1] = cur;
        }
        const keyLim = sortedKeys.length < 8 ? sortedKeys.length : 8;
        for (let k: number = 0; k < keyLim; k++) {
          const kv = sortedKeys[k];
          if (kv === undefined) continue;
          keys.push(kv.key);
          if (acc.writtenKeys.has(kv.key)) writtenMask |= 1 << k;
        }
      }
      if (keys.length === 0) continue;
      const targetExpr = acc.isThis
        ? receiver
        : ident(locals.get(acc.paramName) ?? "", callSpan);
      if (
        acc.isThis &&
        exactOrder &&
        !committed &&
        verifiedThisExactOut !== undefined
      ) {
        verifiedThisExactOut.keys = keys;
        verifiedThisExactOut.writtenMask = writtenMask;
        let narrowedVar: string;
        if (verifiedThisObjVar !== undefined) {
          narrowedVar = verifiedThisObjVar;
        } else {
          const rawObjVar = ctx.freshName("$isgo");
          narrowedVar = ctx.freshName("$isgr");
          stmts.push(
            constVar(
              rawObjVar,
              callHelper("viewTypeofObject", [targetExpr], callSpan),
              callSpan,
            ),
          );
          stmts.push(
            ifStmt(
              bin(
                "===",
                ident(rawObjVar, callSpan),
                ident("undefined", callSpan),
                callSpan,
              ),
              breakTo(bailLabel, callSpan),
              undefined,
              callSpan,
            ),
          );
          stmts.push(
            constVar(narrowedVar, ident(rawObjVar, callSpan), callSpan),
          );
        }
        const sg: InlineShapeGroup = {
          keys,
          writtenMask,
          targetExpr,
          siteExpr: ident("undefined", callSpan),
          objVar: narrowedVar,
          slotsVar: "",
          shapeVar: "",
          narrowed: true,
          exactOrder: true,
        };
        inlineShapeGroups.push(sg);
        inlineThisShapeGroup = sg;
        continue;
      }
      const siteExpr = sgFactory(
        keys,
        exactOrder ? writtenMask | 0x100 : writtenMask,
        callSpan,
      );
      const rawObjVar = ctx.freshName("$isgo");
      const slotsVar = exactOrder ? "" : ctx.freshName("$isgs");
      stmts.push(
        letVar(
          rawObjVar,
          callHelper(
            "matchObjectShape",
            [targetExpr, propAccess(siteExpr, "groupShape0", callSpan)],
            callSpan,
          ),
          callSpan,
        ),
      );
      stmts.push(
        ifStmt(
          bin(
            "===",
            ident(rawObjVar, callSpan),
            ident("undefined", callSpan),
            callSpan,
          ),
          blockOf(
            [
              ifStmt(
                bin(
                  "<",
                  propAccess(siteExpr, "groupMisses", callSpan),
                  num(16, callSpan),
                  callSpan,
                ),
                assignStmt(
                  rawObjVar,
                  callHelper(
                    "warmShapeGroup",
                    [targetExpr, siteExpr],
                    callSpan,
                  ),
                  callSpan,
                ),
                undefined,
                callSpan,
              ),
              ifStmt(
                bin(
                  "===",
                  ident(rawObjVar, callSpan),
                  ident("undefined", callSpan),
                  callSpan,
                ),
                breakTo(bailLabel, callSpan),
                undefined,
                callSpan,
              ),
            ],
            callSpan,
          ),
          undefined,
          callSpan,
        ),
      );
      let objVar = rawObjVar;
      const narrowed = !committed;
      if (narrowed) {
        const narrowedVar = ctx.freshName("$isgr");
        stmts.push(constVar(narrowedVar, ident(rawObjVar, callSpan), callSpan));
        objVar = narrowedVar;
      }
      if (!exactOrder) {
        stmts.push(
          constVar(
            slotsVar,
            bin(
              "|",
              propAccess(siteExpr, "groupSlots0", callSpan),
              num(0, callSpan),
              callSpan,
            ),
            callSpan,
            namedType("number", callSpan),
          ),
        );
      }
      const sg: InlineShapeGroup = {
        keys,
        writtenMask,
        targetExpr,
        siteExpr,
        objVar,
        slotsVar,
        shapeVar: "",
        narrowed,
        exactOrder,
      };
      inlineShapeGroups.push(sg);
      if (acc.isThis) inlineThisShapeGroup = sg;
      else inlineParamShapeGroups.set(acc.paramName, sg);
    }
  }

  emitStmt(stmts, cand.body, true);
  if (emitFailed) return undefined;

  // Implicit `return undefined;` if control falls off the end of the body.
  if (scalarOut !== undefined) {
    stmts.push(breakTo(bailLabel, callSpan));
  } else {
    commitPendingStores(stmts, callSpan);
    stmts.push(
      assignStmt(
        resultName,
        resultIsBoolean ? bool(false, callSpan) : ident("undefined", callSpan),
        callSpan,
      ),
    );
    markDone(stmts, callSpan);
  }

  return finalizeBody();
}

function countEmittedExpr(expr: Expression | undefined): number {
  if (expr === undefined) return 0;
  switch (expr.kind) {
    case "identifier":
    case "number":
    case "string":
    case "boolean":
    case "null":
    case "this":
    case "super":
      return 1;
    case "group":
      return 1 + countEmittedExpr(expr.expression);
    case "unary":
      return 1 + countEmittedExpr(expr.operand);
    case "satisfies":
      return 1 + countEmittedExpr(expr.expression);
    case "binary":
    case "assignment":
      return (
        1 +
        countEmittedExpr(expr.kind === "binary" ? expr.left : expr.target) +
        countEmittedExpr(expr.kind === "binary" ? expr.right : expr.value)
      );
    case "conditional":
      return (
        1 +
        countEmittedExpr(expr.test) +
        countEmittedExpr(expr.consequent) +
        countEmittedExpr(expr.alternate)
      );
    case "member":
      return 1 + countEmittedExpr(expr.object);
    case "index":
      return 1 + countEmittedExpr(expr.object) + countEmittedExpr(expr.index);
    case "call":
    case "new": {
      let total = 1 + countEmittedExpr(expr.callee);
      for (const arg of expr.arguments) total += countEmittedExpr(arg);
      return total;
    }
    case "array": {
      let total = 1;
      for (const el of expr.elements) total += countEmittedExpr(el);
      return total;
    }
    case "object": {
      let total = 1;
      for (const p of expr.properties) {
        if (p === undefined) continue;
        total +=
          p.kind === "spread"
            ? 1 + countEmittedExpr(p.value)
            : 1 + countEmittedExpr(p.value);
      }
      return total;
    }
    default:
      return 2;
  }
}

function countEmittedStmt(stmt: Statement | undefined): number {
  if (stmt === undefined) return 0;
  switch (stmt.kind) {
    case "block": {
      let total = 1;
      for (const s of stmt.statements) total += countEmittedStmt(s);
      return total;
    }
    case "label":
      return 1 + countEmittedStmt(stmt.body);
    case "if":
      return (
        1 +
        countEmittedExpr(stmt.test) +
        countEmittedStmt(stmt.consequent) +
        countEmittedStmt(stmt.alternate)
      );
    case "variable": {
      let total = 1;
      for (const d of stmt.declarations) {
        if (d !== undefined) total += 1 + countEmittedExpr(d.initializer);
      }
      return total;
    }
    case "expression":
      return 1 + countEmittedExpr(stmt.expression);
    case "return":
    case "throw":
      return 1 + countEmittedExpr(stmt.expression);
    case "while":
      return 1 + countEmittedExpr(stmt.test) + countEmittedStmt(stmt.body);
    case "break":
    case "continue":
    case "empty":
      return 1;
    default:
      return 2;
  }
}

/** Count emitted AST nodes in an inlined candidate expansion so callers bound
 * actual post-expansion size rather than shallow source node counts. */
export function countInlineAstNodes(stmts: readonly Statement[]): number {
  let total = 0;
  for (const s of stmts) total += countEmittedStmt(s);
  return total;
}
