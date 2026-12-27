import { scriptRuntimeTypeArguments } from "./runtime-imports.ts";
import {
  visitBindingExpressions,
  visitParameterExpressions,
  type Binding,
  type BlockStatement,
  type CatchClause,
  type ClassDefinition,
  type Expression,
  type Parameter,
  type Span,
  type Statement,
  type SwitchClause,
  type TypeNode,
  type VariableBinding,
} from "@tint/typescript/syntax";

interface LabelTarget {
  readonly name: string;
  readonly exit: Expression;
  readonly head: Expression | undefined;
}

interface CompletionTargets {
  readonly exit: Expression | undefined;
  readonly head: Expression | undefined;
  readonly returned?: Expression;
  readonly labels: readonly LabelTarget[];
}

interface SegmentRun {
  readonly prefix: readonly Statement[];
  readonly terminator: Statement | undefined;
  readonly initial: boolean;
}

function collectParameterListIdentifiers(
  parameters: readonly Parameter[],
  out: Set<string>,
): void {
  for (const param of parameters) {
    if (param !== undefined)
      visitParameterExpressions(param, (child) =>
        collectExpressionIdentifiers(child, out),
      );
  }
}

function collectClassIdentifiers(
  definition: ClassDefinition,
  out: Set<string>,
): void {
  if (definition.decorators !== undefined)
    for (const decorator of definition.decorators)
      if (decorator !== undefined) collectExpressionIdentifiers(decorator, out);
  if (definition.heritage !== undefined)
    collectExpressionIdentifiers(definition.heritage, out);
  for (const member of definition.elements) {
    if (member === undefined) continue;
    if (member.kind === "static-block") {
      collectStatementIdentifiers(member.body, out);
      continue;
    }
    if (member.ambient !== undefined) continue;
    if (member.decorators !== undefined)
      for (const decorator of member.decorators)
        if (decorator !== undefined)
          collectExpressionIdentifiers(decorator, out);
    if (member.computed) collectExpressionIdentifiers(member.key, out);
    if (member.kind === "field") {
      if (member.initializer !== undefined)
        collectExpressionIdentifiers(member.initializer, out);
    } else {
      collectParameterListIdentifiers(member.parameters, out);
      const body = member.body;
      if (body !== undefined) collectStatementIdentifiers(body, out);
    }
  }
}

function collectExpressionIdentifiers(
  expr: Expression,
  out: Set<string>,
): void {
  switch (expr.kind) {
    case "identifier":
      out.add(expr.name);
      return;
    case "number":
    case "bigint":
    case "regexp":
    case "string":
    case "boolean":
    case "null":
    case "this":
    case "super":
    case "new-target":
    case "import-meta":
    case "elision":
      return;
    case "array":
      for (const element of expr.elements)
        if (element !== undefined) collectExpressionIdentifiers(element, out);
      return;
    case "spread":
      collectExpressionIdentifiers(expr.value, out);
      return;
    case "new":
      collectExpressionIdentifiers(expr.callee, out);
      for (const arg of expr.arguments)
        if (arg !== undefined) collectExpressionIdentifiers(arg, out);
      return;
    case "object":
      for (const prop of expr.properties) {
        if (prop === undefined) continue;
        if (prop.kind === "spread") {
          collectExpressionIdentifiers(prop.value, out);
        } else {
          if (prop.keyExpression !== undefined)
            collectExpressionIdentifiers(prop.keyExpression, out);
          collectExpressionIdentifiers(prop.value, out);
        }
      }
      return;
    case "arrow": {
      collectParameterListIdentifiers(expr.parameters, out);
      const arrowBody = expr.body;
      if (arrowBody.kind === "block")
        collectStatementIdentifiers(arrowBody, out);
      else collectExpressionIdentifiers(arrowBody, out);
      return;
    }
    case "function-expression":
      collectParameterListIdentifiers(expr.parameters, out);
      collectStatementIdentifiers(expr.body, out);
      return;
    case "class-expression":
      collectClassIdentifiers(expr.definition, out);
      return;
    case "template-expression":
      for (const child of expr.substitutions)
        if (child !== undefined) collectExpressionIdentifiers(child, out);
      return;
    case "tagged-template":
      collectExpressionIdentifiers(expr.tag, out);
      for (const child of expr.template.substitutions)
        if (child !== undefined) collectExpressionIdentifiers(child, out);
      return;
    case "import-call":
      collectExpressionIdentifiers(expr.specifier, out);
      if (expr.options !== undefined)
        collectExpressionIdentifiers(expr.options, out);
      return;
    case "private-in":
      collectExpressionIdentifiers(expr.object, out);
      return;
    case "unary":
      collectExpressionIdentifiers(expr.operand, out);
      return;
    case "binary":
      collectExpressionIdentifiers(expr.left, out);
      collectExpressionIdentifiers(expr.right, out);
      return;
    case "update":
      collectExpressionIdentifiers(expr.target, out);
      return;
    case "compound":
    case "assignment":
      collectExpressionIdentifiers(expr.target, out);
      collectExpressionIdentifiers(expr.value, out);
      return;
    case "conditional":
      collectExpressionIdentifiers(expr.test, out);
      collectExpressionIdentifiers(expr.consequent, out);
      collectExpressionIdentifiers(expr.alternate, out);
      return;
    case "call":
      collectExpressionIdentifiers(expr.callee, out);
      for (const arg of expr.arguments)
        if (arg !== undefined) collectExpressionIdentifiers(arg, out);
      return;
    case "member":
      collectExpressionIdentifiers(expr.object, out);
      return;
    case "index":
      collectExpressionIdentifiers(expr.object, out);
      collectExpressionIdentifiers(expr.index, out);
      return;
    case "await":
    case "group":
    case "satisfies":
      collectExpressionIdentifiers(expr.expression, out);
      return;
    case "yield":
      if (expr.expression !== undefined)
        collectExpressionIdentifiers(expr.expression, out);
      return;
    default:
      return;
  }
}

function collectStatementIdentifiers(stmt: Statement, out: Set<string>): void {
  switch (stmt.kind) {
    case "class":
      collectClassIdentifiers(stmt.definition, out);
      return;
    case "try": {
      collectStatementIdentifiers(stmt.body, out);
      const handler = stmt.handler;
      if (handler !== undefined) {
        const binding = handler.binding;
        if (binding !== undefined)
          visitBindingExpressions(binding, (child) =>
            collectExpressionIdentifiers(child, out),
          );
        collectStatementIdentifiers(handler.body, out);
      }
      const finalizer = stmt.finalizer;
      if (finalizer !== undefined) collectStatementIdentifiers(finalizer, out);
      return;
    }
    case "switch":
      collectExpressionIdentifiers(stmt.expression, out);
      for (const clause of stmt.clauses) {
        if (clause === undefined) continue;
        if (clause.test !== undefined)
          collectExpressionIdentifiers(clause.test, out);
        for (const child of clause.statements)
          if (child !== undefined) collectStatementIdentifiers(child, out);
      }
      return;
    case "block":
      for (const child of stmt.statements)
        if (child !== undefined) collectStatementIdentifiers(child, out);
      return;
    case "throw":
    case "expression":
      collectExpressionIdentifiers(stmt.expression, out);
      return;
    case "return":
      if (stmt.expression !== undefined)
        collectExpressionIdentifiers(stmt.expression, out);
      return;
    case "variable":
      for (const decl of stmt.declarations)
        if (decl !== undefined)
          visitBindingExpressions(decl, (child) =>
            collectExpressionIdentifiers(child, out),
          );
      return;
    case "function":
      collectParameterListIdentifiers(stmt.parameters, out);
      collectStatementIdentifiers(stmt.body, out);
      return;
    case "if":
      collectExpressionIdentifiers(stmt.test, out);
      collectStatementIdentifiers(stmt.consequent, out);
      if (stmt.alternate !== undefined)
        collectStatementIdentifiers(stmt.alternate, out);
      return;
    case "with":
      collectExpressionIdentifiers(stmt.object, out);
      collectStatementIdentifiers(stmt.body, out);
      return;
    case "while":
    case "do-while":
      collectExpressionIdentifiers(stmt.test, out);
      collectStatementIdentifiers(stmt.body, out);
      return;
    case "for-in-assignment":
    case "for-of-assignment":
      collectExpressionIdentifiers(stmt.target, out);
      collectExpressionIdentifiers(stmt.iterable, out);
      collectStatementIdentifiers(stmt.body, out);
      return;
    case "for-of":
    case "for-in":
      visitBindingExpressions(stmt.binding, (child) =>
        collectExpressionIdentifiers(child, out),
      );
      collectExpressionIdentifiers(stmt.iterable, out);
      collectStatementIdentifiers(stmt.body, out);
      return;
    case "for":
      if (stmt.initializer !== undefined)
        collectStatementIdentifiers(stmt.initializer, out);
      if (stmt.test !== undefined) collectExpressionIdentifiers(stmt.test, out);
      if (stmt.update !== undefined)
        collectExpressionIdentifiers(stmt.update, out);
      collectStatementIdentifiers(stmt.body, out);
      return;
    case "label":
      collectStatementIdentifiers(stmt.body, out);
      return;
    case "export-default":
      collectExpressionIdentifiers(stmt.value, out);
      return;
    case "interface":
    case "type-alias":
    case "namespace":
    case "import-equals":
    case "break":
    case "continue":
    case "empty":
    case "debugger":
    case "import":
    case "export":
      return;
    default:
      return;
  }
}

function simpleBinding(binding: VariableBinding): Binding | undefined {
  return binding.kind === "object-binding" || binding.kind === "array-binding"
    ? undefined
    : binding;
}

/** Split a lowered body into native closures. Each closure retains the
 * preceding segment's live lexical cells through ordinary closure conversion.
 * Structured paths join through stack-bounded transfers. Protected segments
 * route exceptions before transferring outside their catch scope. */
function hasContinueInStatement(node: Statement): boolean {
  switch (node.kind) {
    case "continue":
      return true;
    case "block":
      for (const child of node.statements)
        if (child !== undefined && hasContinueInStatement(child)) return true;
      return false;
    case "if":
      return (
        hasContinueInStatement(node.consequent) ||
        (node.alternate !== undefined && hasContinueInStatement(node.alternate))
      );
    case "while":
    case "do-while":
    case "for":
    case "for-in":
    case "for-of":
    case "with":
    case "label":
      return hasContinueInStatement(node.body);
    case "switch":
      for (const clause of node.clauses) {
        if (clause === undefined) continue;
        for (const child of clause.statements)
          if (child !== undefined && hasContinueInStatement(child)) return true;
      }
      return false;
    case "try":
      return (
        hasContinueInStatement(node.body) ||
        (node.handler !== undefined &&
          hasContinueInStatement(node.handler.body)) ||
        (node.finalizer !== undefined && hasContinueInStatement(node.finalizer))
      );
    default:
      return false;
  }
}

export function generatorContinuation(
  body: BlockStatement,
  resumeName: string,
  kindName: string,
  inputName: string,
  iteratorResult: (value: Expression) => Expression,
  delegate: (value: Expression, following: Expression) => Expression,
  unsupported: (node: Span) => never,
  asyncGenerator: boolean = false,
  resumeCell: boolean = false,
): Expression {
  const span: Span = { start: body.start, end: body.end };
  let serial: number = 0;
  function id(name: string): Expression {
    return { ...span, kind: "identifier", name };
  }
  function resumeRef(): Expression {
    return resumeCell
      ? { ...span, kind: "member", object: id(resumeName), property: "step" }
      : id(resumeName);
  }
  function named(name: string): TypeNode {
    return { ...span, kind: "named", name };
  }
  function instantiation(name: string): readonly TypeNode[] {
    return scriptRuntimeTypeArguments(name).map((argument) => named(argument));
  }
  function text(value: string): Expression {
    return { ...span, kind: "string", value };
  }
  function numberLiteral(value: number): Expression {
    return { ...span, kind: "number", value, raw: String(value) };
  }
  function booleanLiteral(value: boolean): Expression {
    return { ...span, kind: "boolean", value };
  }
  function outcome(kind: string, key: string, value: Expression): Expression {
    return {
      ...span,
      kind: "object",
      properties: [
        { ...span, name: "kind", value: text(kind), shorthand: false },
        { ...span, name: key, value, shorthand: false },
      ],
    };
  }
  function returned(value: Expression): Statement {
    return {
      ...span,
      kind: "return",
      expression: outcome("return", "value", value),
    };
  }
  function invoke(
    continuation: Expression,
    inputKind: string = "next",
    value: Expression = id("undefined"),
  ): Statement {
    return {
      ...span,
      kind: "return",
      expression: transfer(continuation, inputKind, value),
    };
  }
  function invokeDynamic(
    continuation: Expression,
    inputKind: Expression,
    value: Expression,
  ): Statement {
    return {
      ...span,
      kind: "return",
      expression: transferDynamic(continuation, inputKind, value),
    };
  }
  function transfer(
    continuation: Expression,
    inputKind: string = "next",
    value: Expression = id("undefined"),
  ): Expression {
    return transferDynamic(continuation, text(inputKind), value);
  }
  function transferDynamic(
    continuation: Expression,
    inputKind: Expression,
    value: Expression,
  ): Expression {
    return {
      ...span,
      kind: "object",
      properties: [
        { ...span, name: "kind", value: text("transfer"), shorthand: false },
        { ...span, name: "next", value: continuation, shorthand: false },
        { ...span, name: "inputKind", value: inputKind, shorthand: false },
        { ...span, name: "value", value, shorthand: false },
      ],
    };
  }
  function stepType(): TypeNode {
    return {
      ...span,
      kind: "named",
      name: asyncGenerator ? "AsyncGeneratorStep" : "GeneratorStep",
      arguments: instantiation(
        asyncGenerator ? "AsyncGeneratorStep" : "GeneratorStep",
      ),
    };
  }
  function bind(
    name: string,
    type: TypeNode,
    initializer: Expression,
  ): Statement {
    return {
      ...span,
      kind: "variable",
      mode: "const",
      exported: false,
      declarations: [{ ...span, name, type, initializer }],
    };
  }
  function bindStep(name: string, initializer: Expression): Statement {
    return bind(name, stepType(), initializer);
  }
  function finishReturn(
    value: Expression,
    targets: CompletionTargets,
  ): Statement {
    const destination = targets.returned;
    return destination === undefined
      ? returned(value)
      : invoke(destination, "return", value);
  }
  function statementsOf(node: Statement | undefined): readonly Statement[] {
    if (node === undefined) return [];
    return node.kind === "block" ? node.statements : [node];
  }
  function statementsSuspend(nodes: readonly Statement[]): boolean {
    for (const node of nodes) {
      if (node === undefined) throw "GENERATOR_STATEMENT_INVARIANT";
      if (suspends(node)) return true;
    }
    return false;
  }
  function suspends(node: Statement): boolean {
    switch (node.kind) {
      case "expression":
        return (
          node.expression.kind === "yield" || node.expression.kind === "await"
        );
      case "block":
        return statementsSuspend(node.statements);
      case "if":
        return (
          suspends(node.consequent) ||
          (node.alternate !== undefined && suspends(node.alternate))
        );
      case "while":
      case "do-while":
      case "for":
      case "for-in":
      case "for-of":
      case "for-in-assignment":
      case "for-of-assignment":
      case "label":
        return suspends(node.body);
      case "try":
        return (
          suspends(node.body) ||
          (node.handler !== undefined && suspends(node.handler.body)) ||
          (node.finalizer !== undefined && suspends(node.finalizer))
        );
      case "switch":
        for (const clause of node.clauses) {
          if (clause === undefined) throw "GENERATOR_CLAUSE_INVARIANT";
          if (statementsSuspend(clause.statements)) return true;
        }
        return false;
      default:
        return false;
    }
  }
  function labelledTargets(
    targets: CompletionTargets,
    names: readonly string[],
    exit: Expression,
    head: Expression | undefined,
  ): CompletionTargets {
    const labels = targets.labels.slice();
    for (const name of names) {
      if (name === undefined) throw "GENERATOR_LABEL_INVARIANT";
      labels.push({ name, exit, head });
    }
    return { ...targets, labels };
  }
  function namedTarget(
    targets: CompletionTargets,
    name: string,
    continuing: boolean,
  ): Expression | undefined {
    for (let index = targets.labels.length - 1; index >= 0; index--) {
      const label = targets.labels[index];
      if (label === undefined) throw "GENERATOR_LABEL_INVARIANT";
      if (label.name === name) return continuing ? label.head : label.exit;
    }
    return undefined;
  }
  function block(
    node: BlockStatement,
    targets: CompletionTargets,
  ): BlockStatement {
    return {
      ...node,
      statements: node.statements.map((child) => statement(child, targets)),
    };
  }
  function statement(node: Statement, targets: CompletionTargets): Statement {
    switch (node.kind) {
      case "break": {
        const destination =
          node.label === undefined
            ? targets.exit
            : namedTarget(targets, node.label, false);
        return destination !== undefined ? invoke(destination) : node;
      }
      case "continue": {
        const destination =
          node.label === undefined
            ? targets.head
            : namedTarget(targets, node.label, true);
        return destination !== undefined ? invoke(destination) : node;
      }
      case "return":
        return finishReturn(node.expression ?? id("undefined"), targets);
      case "expression":
        if (
          node.expression.kind === "yield" ||
          node.expression.kind === "await"
        )
          unsupported(node);
        return node;
      case "block":
        return block(node, targets);
      case "if":
        return {
          ...node,
          consequent: statement(node.consequent, targets),
          alternate:
            node.alternate === undefined
              ? undefined
              : statement(node.alternate, targets),
        };
      case "while":
      case "do-while":
      case "for":
      case "for-in":
      case "for-of":
      case "for-in-assignment":
      case "for-of-assignment":
        return {
          ...node,
          body: statement(node.body, {
            ...targets,
            exit: undefined,
            head: undefined,
          }),
        };
      case "label":
        return { ...node, body: statement(node.body, targets) };
      case "try":
        return {
          ...node,
          body: block(node.body, targets),
          handler:
            node.handler === undefined
              ? undefined
              : { ...node.handler, body: block(node.handler.body, targets) },
          finalizer:
            node.finalizer === undefined
              ? undefined
              : block(node.finalizer, targets),
        };
      case "switch":
        return {
          ...node,
          clauses: node.clauses.map((clause) => ({
            ...clause,
            statements: clause.statements.map((child) =>
              statement(child, { ...targets, exit: undefined }),
            ),
          })),
        };
      default:
        return node;
    }
  }
  function completionTest(kind: string, consequent: Statement): Statement {
    return {
      ...span,
      kind: "if",
      test: {
        ...span,
        kind: "binary",
        operator: "===",
        left: id(kindName),
        right: text(kind),
      },
      consequent,
      alternate: undefined,
    };
  }
  function isSplittingStatement(node: Statement): boolean {
    let unlabelled: Statement = node;
    while (unlabelled.kind === "label") unlabelled = unlabelled.body;
    const yieldNode = node.kind === "expression" ? node.expression : undefined;
    if (
      yieldNode !== undefined &&
      (yieldNode.kind === "yield" || yieldNode.kind === "await")
    )
      return true;
    if (node.kind === "try" && node.finalizer !== undefined && suspends(node))
      return true;
    if (
      node.kind === "try" &&
      node.finalizer === undefined &&
      node.handler !== undefined &&
      suspends(node)
    )
      return true;
    if (node.kind === "switch" && suspends(node)) return true;
    if (unlabelled.kind === "while" && suspends(unlabelled)) return true;
    if (node.kind === "label" && suspends(node)) return true;
    if ((node.kind === "block" || node.kind === "if") && suspends(node))
      return true;
    return false;
  }

  function splitRuns(
    nodes: readonly Statement[],
    initial: boolean,
  ): SegmentRun[] {
    const runs: SegmentRun[] = [];
    let prefix: Statement[] = [];
    let runInitial = initial;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node === undefined) throw "GENERATOR_SEGMENT_INVARIANT";
      if (isSplittingStatement(node)) {
        runs.push({ prefix, terminator: node, initial: runInitial });
        prefix = [];
        const isYieldOrAwait =
          node.kind === "expression" &&
          (node.expression.kind === "yield" ||
            node.expression.kind === "await");
        runInitial = !isYieldOrAwait;
      } else {
        prefix.push(node);
      }
    }
    const last = runs[runs.length - 1];
    const lastTerminator = last?.terminator;
    const lastIsYieldOrAwait =
      lastTerminator !== undefined &&
      lastTerminator.kind === "expression" &&
      (lastTerminator.expression.kind === "yield" ||
        lastTerminator.expression.kind === "await");
    if (prefix.length > 0 || runs.length === 0 || lastIsYieldOrAwait) {
      runs.push({ prefix, terminator: undefined, initial: runInitial });
    }
    return runs;
  }

  function hoistedDefault(
    decl: Binding,
  ): { readonly type: TypeNode; readonly value: Expression } | undefined {
    const declType = decl.type;
    if (declType !== undefined) {
      if (declType.kind === "named" && declType.arguments === undefined) {
        if (declType.name === "unknown")
          return { type: declType, value: id("undefined") };
        if (declType.name === "boolean")
          return { type: declType, value: booleanLiteral(false) };
        if (declType.name === "number")
          return { type: declType, value: numberLiteral(0) };
        if (declType.name === "string")
          return { type: declType, value: text("") };
      }
      return undefined;
    }
    const init = decl.initializer;
    if (init === undefined) return undefined;
    if (init.kind === "boolean")
      return { type: named("boolean"), value: booleanLiteral(false) };
    if (init.kind === "number")
      return { type: named("number"), value: numberLiteral(0) };
    if (init.kind === "string")
      return { type: named("string"), value: text("") };
    return undefined;
  }

  function resumeAt(
    stateName: string,
    dispatchName: string,
    stateIndex: number,
  ): Expression {
    return step(
      [
        {
          ...span,
          kind: "expression",
          expression: {
            ...span,
            kind: "assignment",
            target: id(stateName),
            value: numberLiteral(stateIndex),
          },
        },
        invokeDynamic(id(dispatchName), id(kindName), id(inputName)),
      ],
      undefined,
    );
  }

  function emitTerminator(
    node: Statement,
    statements: Statement[],
    following: Expression | undefined,
    targets: CompletionTargets,
    catcher: Expression | undefined,
    nextStep: () => Expression,
    flatNext?: {
      readonly stateName: string;
      readonly dispatchName: string;
      readonly nextIndex: number;
      readonly canContinue: boolean;
    },
  ): void {
    const labels: string[] = [];
    let unlabelled: Statement = node;
    while (unlabelled.kind === "label") {
      labels.push(unlabelled.name);
      unlabelled = unlabelled.body;
    }
    const yieldNode = node.kind === "expression" ? node.expression : undefined;
    if (
      yieldNode !== undefined &&
      (yieldNode.kind === "yield" || yieldNode.kind === "await")
    ) {
      const delegatedYield = yieldNode.kind === "yield" && yieldNode.delegate;
      const value = yieldNode.expression ?? id("undefined");
      if (!delegatedYield && flatNext !== undefined) {
        if (
          flatNext.canContinue &&
          resumeCell &&
          !asyncGenerator &&
          yieldNode.kind === "yield"
        ) {
          const valName = resumeName + "$av" + serial++;
          const valId = id(valName);
          const agentExpr: Expression = {
            ...span,
            kind: "member",
            object: id("$errors"),
            property: "agent",
          };
          const queueExpr: Expression = {
            ...span,
            kind: "member",
            object: agentExpr,
            property: "jobs",
          };
          const bin = (
            operator: "&&" | "||" | "===",
            left: Expression,
            right: Expression,
          ): Expression => ({
            ...span,
            kind: "binary",
            operator,
            left,
            right,
          });
          const mem = (obj: Expression, property: string): Expression => ({
            ...span,
            kind: "member",
            object: obj,
            property,
          });
          const primTest: Expression = bin(
            "||",
            bin(
              "===",
              { ...span, kind: "unary", operator: "typeof", operand: valId },
              text("number"),
            ),
            bin(
              "||",
              bin("===", valId, id("undefined")),
              bin(
                "||",
                bin("===", valId, { ...span, kind: "null" }),
                bin(
                  "||",
                  bin(
                    "===",
                    {
                      ...span,
                      kind: "unary",
                      operator: "typeof",
                      operand: valId,
                    },
                    text("string"),
                  ),
                  bin(
                    "===",
                    {
                      ...span,
                      kind: "unary",
                      operator: "typeof",
                      operand: valId,
                    },
                    text("boolean"),
                  ),
                ),
              ),
            ),
          );
          const inlineTest: Expression = bin(
            "&&",
            mem(queueExpr, "fastInlineAwait"),
            bin(
              "&&",
              {
                ...span,
                kind: "unary",
                operator: "!",
                operand: mem(queueExpr, "fastHasJob"),
              },
              bin(
                "&&",
                bin("===", mem(queueExpr, "head"), id("undefined")),
                bin(
                  "&&",
                  {
                    ...span,
                    kind: "unary",
                    operator: "!",
                    operand: mem(agentExpr, "asyncHooksActive"),
                  },
                  bin(
                    "&&",
                    bin(
                      "===",
                      mem(queueExpr, "fastAsyncContext"),
                      mem(agentExpr, "asyncContext"),
                    ),
                    bin(
                      "&&",
                      bin(
                        "===",
                        mem(mem(agentExpr, "keptAlive"), "length"),
                        numberLiteral(0),
                      ),
                      primTest,
                    ),
                  ),
                ),
              ),
            ),
          );
          statements.push({
            start: node.start,
            end: node.end,
            kind: "variable",
            mode: "const",
            exported: false,
            declarations: [
              {
                ...span,
                name: valName,
                type: named("unknown"),
                initializer: value,
              },
            ],
          });
          statements.push({
            start: node.start,
            end: node.end,
            kind: "expression",
            expression: {
              ...span,
              kind: "assignment",
              target: id(flatNext.stateName),
              value: numberLiteral(flatNext.nextIndex),
            },
          });
          const inlineBody: BlockStatement = {
            ...span,
            kind: "block",
            statements: [
              {
                ...span,
                kind: "expression",
                expression: {
                  ...span,
                  kind: "assignment",
                  target: id(kindName),
                  value: text("next"),
                },
              },
              {
                ...span,
                kind: "expression",
                expression: {
                  ...span,
                  kind: "assignment",
                  target: id(inputName),
                  value: valId,
                },
              },
              {
                ...span,
                kind: "continue",
                label: undefined,
              },
            ],
          };
          statements.push({
            ...span,
            kind: "if",
            test: inlineTest,
            consequent: inlineBody,
            alternate: undefined,
          });
          statements.push({
            start: node.start,
            end: node.end,
            kind: "expression",
            expression: {
              ...span,
              kind: "assignment",
              target: resumeRef(),
              value: id(flatNext.dispatchName),
            },
          });
          statements.push({
            start: node.start,
            end: node.end,
            kind: "return",
            expression: outcome("yield", "result", iteratorResult(valId)),
          });
          return;
        }
        statements.push({
          start: node.start,
          end: node.end,
          kind: "expression",
          expression: {
            ...span,
            kind: "assignment",
            target: id(flatNext.stateName),
            value: numberLiteral(flatNext.nextIndex),
          },
        });
        statements.push({
          start: node.start,
          end: node.end,
          kind: "expression",
          expression: {
            ...span,
            kind: "assignment",
            target: resumeRef(),
            value: id(flatNext.dispatchName),
          },
        });
        statements.push({
          start: node.start,
          end: node.end,
          kind: "return",
          expression:
            yieldNode.kind === "await"
              ? outcome("await", "value", value)
              : asyncGenerator
                ? outcome("yield", "value", value)
                : outcome("yield", "result", iteratorResult(value)),
        });
        return;
      }
      const next = nextStep();
      let continuation: Expression = delegatedYield
        ? delegate(value, next)
        : next;
      if (
        delegatedYield &&
        (catcher !== undefined || targets.returned !== undefined)
      ) {
        const delegateName = resumeName + "$delegate" + serial++;
        const resultName = resumeName + "$result" + serial++;
        statements.push(bindStep(delegateName, continuation));
        const delegated: Statement[] = [
          bind(
            resultName,
            {
              ...span,
              kind: "named",
              name: asyncGenerator
                ? "AsyncGeneratorStepOutcome"
                : "GeneratorStepOutcome",
              arguments: instantiation(
                asyncGenerator
                  ? "AsyncGeneratorStepOutcome"
                  : "GeneratorStepOutcome",
              ),
            },
            {
              ...span,
              kind: "call",
              callee: id(delegateName),
              arguments: [id(kindName), id(inputName)],
            },
          ),
        ];
        if (targets.returned !== undefined)
          delegated.push({
            ...span,
            kind: "if",
            test: {
              ...span,
              kind: "binary",
              operator: "===",
              left: {
                ...span,
                kind: "member",
                object: id(resultName),
                property: "kind",
              },
              right: text("return"),
            },
            consequent: finishReturn(
              {
                ...span,
                kind: "member",
                object: id(resultName),
                property: "value",
              },
              targets,
            ),
            alternate: undefined,
          });
        delegated.push({
          ...span,
          kind: "return",
          expression: id(resultName),
        });
        continuation = step(delegated, catcher);
      }
      statements.push({
        start: node.start,
        end: node.end,
        kind: "expression",
        expression: {
          ...span,
          kind: "assignment",
          target: resumeRef(),
          value: continuation,
        },
      });
      statements.push({
        start: node.start,
        end: node.end,
        kind: "return",
        expression: delegatedYield
          ? transfer(resumeRef())
          : yieldNode.kind === "await"
            ? outcome("await", "value", value)
            : asyncGenerator
              ? outcome("yield", "value", value)
              : outcome("yield", "result", iteratorResult(value)),
      });
      return;
    }
    const finalizer = node.kind === "try" ? node.finalizer : undefined;
    if (node.kind === "try" && finalizer !== undefined && suspends(node)) {
      const afterName = resumeName + "$after" + serial++;
      const cleanupName = resumeName + "$cleanup" + serial++;
      const pendingName = resumeName + "$pending" + serial++;
      const returnName = resumeName + "$return" + serial++;
      const throwName = resumeName + "$throw" + serial++;
      statements.push(bindStep(afterName, nextStep()));
      // This factory is only called inside compiled code. A named local
      // declaration lets the managed direct-call proof establish that fact.
      const cleanupReturn: Statement = {
        ...span,
        kind: "return",
        expression: segment(
          finalizer.statements,
          true,
          id(pendingName),
          targets,
          catcher,
        ),
      };
      const cleanupBody: BlockStatement = {
        ...span,
        kind: "block",
        statements: [cleanupReturn],
      };
      const cleanupStatements: Statement[] = [
        {
          ...span,
          kind: "function",
          name: cleanupName,
          exported: false,
          parameters: [{ ...span, name: pendingName, type: stepType() }],
          returnType: stepType(),
          body: cleanupBody,
        },
        bindStep(
          returnName,
          cleanupRoute(cleanupName, undefined, targets, catcher, "return"),
        ),
        bindStep(
          throwName,
          cleanupRoute(cleanupName, undefined, targets, catcher, "throw"),
        ),
      ];
      const cleanupLabels: LabelTarget[] = [];
      for (const label of targets.labels) {
        if (label === undefined) throw "GENERATOR_LABEL_INVARIANT";
        cleanupLabels.push({
          name: label.name,
          exit: cleanupRoute(cleanupName, label.exit, targets, catcher, "next"),
          head:
            label.head === undefined
              ? undefined
              : cleanupRoute(cleanupName, label.head, targets, catcher, "next"),
        });
      }
      const innerTargets: CompletionTargets = {
        labels: cleanupLabels,
        exit:
          targets.exit === undefined
            ? undefined
            : cleanupRoute(cleanupName, targets.exit, targets, catcher, "next"),
        head:
          targets.head === undefined
            ? undefined
            : cleanupRoute(cleanupName, targets.head, targets, catcher, "next"),
        returned: id(returnName),
      };
      const protectedNodes: Statement[] = [];
      if (node.handler !== undefined)
        protectedNodes.push({ ...node, finalizer: undefined });
      else
        for (const child of node.body.statements) {
          if (child === undefined) throw "GENERATOR_FINALLY_INVARIANT";
          protectedNodes.push(child);
        }
      const normal = cleanupRoute(
        cleanupName,
        id(afterName),
        targets,
        catcher,
        "next",
      );
      cleanupStatements.push(
        invoke(
          segment(protectedNodes, true, normal, innerTargets, id(throwName)),
        ),
      );
      // Isolate cleanupName inside its own block so block-level function
      // hoisting never lifts it above value-captured locals from the prefix.
      statements.push({
        ...span,
        kind: "block",
        statements: cleanupStatements,
      });
      return;
    }
    const handler = node.kind === "try" ? node.handler : undefined;
    if (
      node.kind === "try" &&
      node.finalizer === undefined &&
      handler !== undefined &&
      suspends(node)
    ) {
      const afterName = resumeName + "$after" + serial++;
      const handlerName = resumeName + "$handler" + serial++;
      statements.push(bindStep(afterName, nextStep()));
      const handlerNodes: Statement[] = [];
      const binding = handler.binding;
      if (binding !== undefined) {
        if (
          binding.kind === "object-binding" ||
          binding.kind === "array-binding"
        )
          throw "GENERATOR_CATCH_BINDING_INVARIANT";
        handlerNodes.push({
          ...span,
          kind: "variable",
          mode: "const",
          exported: false,
          declarations: [
            {
              ...span,
              name: binding.name,
              type: named("unknown"),
              initializer: id(inputName),
            },
          ],
        });
      }
      for (const child of handler.body.statements) {
        if (child === undefined) throw "GENERATOR_HANDLER_INVARIANT";
        handlerNodes.push(child);
      }
      statements.push(
        bindStep(
          handlerName,
          segment(handlerNodes, true, id(afterName), targets, catcher),
        ),
      );
      statements.push(
        invoke(
          segment(
            node.body.statements,
            true,
            id(afterName),
            targets,
            id(handlerName),
          ),
        ),
      );
      return;
    }
    if (node.kind === "switch" && suspends(node)) {
      const afterName = resumeName + "$after" + serial++;
      statements.push(bindStep(afterName, nextStep()));
      const names: string[] = [];
      for (
        let clauseIndex = 0;
        clauseIndex < node.clauses.length;
        clauseIndex++
      )
        names.push(resumeName + "$clause" + serial++);
      let next: Expression = id(afterName);
      const clauseTargets: CompletionTargets = {
        ...targets,
        exit: id(afterName),
      };
      // Define fallthrough destinations before the clauses that reference them.
      for (
        let clauseIndex = node.clauses.length - 1;
        clauseIndex >= 0;
        clauseIndex--
      ) {
        const clause = node.clauses[clauseIndex];
        const name = names[clauseIndex];
        if (clause === undefined || name === undefined)
          throw "GENERATOR_SWITCH_INVARIANT";
        statements.push(
          bindStep(
            name,
            segment(clause.statements, true, next, clauseTargets, catcher),
          ),
        );
        next = id(name);
      }
      const clauses: SwitchClause[] = [];
      for (
        let clauseIndex = 0;
        clauseIndex < node.clauses.length;
        clauseIndex++
      ) {
        const clause = node.clauses[clauseIndex];
        const name = names[clauseIndex];
        if (clause === undefined || name === undefined)
          throw "GENERATOR_SWITCH_INVARIANT";
        clauses.push({ ...clause, statements: [invoke(id(name))] });
      }
      statements.push({ ...node, clauses });
      statements.push(invoke(id(afterName)));
      return;
    }
    if (unlabelled.kind === "while" && suspends(unlabelled)) {
      const afterName = resumeName + "$exit" + serial++;
      const headName = resumeName + "$head" + serial++;
      statements.push(bindStep(afterName, nextStep()));
      const loopTargets = labelledTargets(
        { ...targets, exit: id(afterName), head: id(headName) },
        labels,
        id(afterName),
        id(headName),
      );
      if (catcher === undefined && !hasContinueInStatement(unlabelled.body)) {
        const loopRuns = splitRuns(statementsOf(unlabelled.body), true);
        const lastRun = loopRuns[loopRuns.length - 1];
        if (
          loopRuns.length >= 2 &&
          lastRun !== undefined &&
          lastRun.terminator === undefined
        ) {
          const fusedLoop = segmentFromRunsOrUndefined(
            loopRuns,
            undefined,
            loopTargets,
            undefined,
            { test: unlabelled.test, exit: id(afterName) },
          );
          if (fusedLoop !== undefined) {
            statements.push(invoke(fusedLoop));
            return;
          }
        }
      }
      const loopBody = segment(
        statementsOf(unlabelled.body),
        true,
        id(headName),
        loopTargets,
        catcher,
      );
      const bodyName = resumeName + "$body" + serial++;
      statements.push({
        ...span,
        kind: "variable",
        mode: "let",
        exported: false,
        declarations: [
          {
            ...span,
            name: headName,
            type: stepType(),
            initializer: id(afterName),
          },
        ],
      });
      statements.push(bindStep(bodyName, loopBody));
      const head = step(
        [
          {
            ...span,
            kind: "if",
            test: {
              ...span,
              kind: "unary",
              operator: "!",
              operand: unlabelled.test,
            },
            consequent: invoke(id(afterName)),
            alternate: undefined,
          },
          invoke(id(bodyName)),
        ],
        catcher,
      );
      statements.push({
        ...span,
        kind: "expression",
        expression: {
          ...span,
          kind: "assignment",
          target: id(headName),
          value: head,
        },
      });
      statements.push(invoke(id(headName)));
      return;
    }
    if (node.kind === "label" && suspends(node)) {
      const afterName = resumeName + "$after" + serial++;
      statements.push(bindStep(afterName, nextStep()));
      const labelTargets = labelledTargets(
        targets,
        labels,
        id(afterName),
        undefined,
      );
      statements.push(
        invoke(
          segment(
            statementsOf(unlabelled),
            true,
            id(afterName),
            labelTargets,
            catcher,
          ),
        ),
      );
      return;
    }
    if ((node.kind === "block" || node.kind === "if") && suspends(node)) {
      const afterName = resumeName + "$after" + serial++;
      statements.push(bindStep(afterName, nextStep()));
      if (node.kind === "block") {
        statements.push(
          invoke(
            segment(node.statements, true, id(afterName), targets, catcher),
          ),
        );
      } else {
        const consequent = segment(
          statementsOf(node.consequent),
          true,
          id(afterName),
          targets,
          catcher,
        );
        const alternate = segment(
          statementsOf(node.alternate),
          true,
          id(afterName),
          targets,
          catcher,
        );
        statements.push({
          ...node,
          consequent: invoke(consequent),
          alternate: invoke(alternate),
        });
      }
      return;
    }
    void following;
    throw "GENERATOR_TERMINATOR_INVARIANT";
  }

  function segmentFromRuns(
    runs: readonly SegmentRun[],
    following: Expression | undefined,
    targets: CompletionTargets,
    catcher: Expression | undefined,
  ): Expression {
    const result = segmentFromRunsOrUndefined(
      runs,
      following,
      targets,
      catcher,
      undefined,
    );
    if (result === undefined) throw "GENERATOR_SEGMENT_INVARIANT";
    return result;
  }

  function segmentFromRunsOrUndefined(
    runs: readonly SegmentRun[],
    following: Expression | undefined,
    targets: CompletionTargets,
    catcher: Expression | undefined,
    fusedLoop:
      { readonly test: Expression; readonly exit: Expression } | undefined,
  ): Expression | undefined {
    if (runs.length === 0) {
      return step(
        [
          following === undefined
            ? returned(id("undefined"))
            : invoke(following),
        ],
        catcher,
      );
    }
    // Single-run segments need no state machine wrapper.
    if (runs.length === 1) {
      const only = runs[0];
      if (only === undefined) throw "GENERATOR_SEGMENT_INVARIANT";
      const statements: Statement[] = [];
      if (!only.initial) {
        statements.push(
          completionTest("throw", {
            ...span,
            kind: "throw",
            expression: id(inputName),
          }),
        );
        statements.push(
          completionTest("return", finishReturn(id(inputName), targets)),
        );
      }
      for (const stmt of only.prefix) statements.push(statement(stmt, targets));
      if (only.terminator !== undefined) {
        emitTerminator(
          only.terminator,
          statements,
          following,
          targets,
          catcher,
          () => following ?? step([returned(id("undefined"))], catcher),
        );
      } else {
        statements.push(
          following === undefined
            ? returned(id("undefined"))
            : invoke(following),
        );
      }
      return step(statements, catcher);
    }

    // Compute identifier references in each run and suffix unions across runs.
    const usedIn: Set<string>[] = [];
    const declaredCount = new Map<string, number>();
    for (let j = 0; j < runs.length; j++) {
      const run = runs[j];
      if (run === undefined) throw "GENERATOR_SEGMENT_INVARIANT";
      const refs = new Set<string>();
      for (const stmt of run.prefix) {
        collectStatementIdentifiers(stmt, refs);
        if (stmt.kind === "variable") {
          for (const decl of stmt.declarations) {
            const simple = decl === undefined ? undefined : simpleBinding(decl);
            if (simple !== undefined)
              declaredCount.set(
                simple.name,
                (declaredCount.get(simple.name) ?? 0) + 1,
              );
          }
        } else if (stmt.kind === "function") {
          declaredCount.set(stmt.name, (declaredCount.get(stmt.name) ?? 0) + 1);
        }
      }
      if (run.terminator !== undefined)
        collectStatementIdentifiers(run.terminator, refs);
      usedIn.push(refs);
    }
    const usedAfter: Set<string>[] = [];
    let suffix = new Set<string>();
    for (let j = runs.length - 1; j >= 0; j--) {
      usedAfter.push(suffix);
      const current = usedIn[j];
      if (current !== undefined && current.size > 0) {
        const next = new Set<string>();
        for (const name of suffix) next.add(name);
        for (const name of current) next.add(name);
        suffix = next;
      }
    }
    usedAfter.reverse();

    // Find the longest flat prefix of runs whose cross-run bindings can be
    // hoisted into one shared state-machine scope; split only at a rare
    // non-hoistable cross-run binding (e.g. a non-primitive inferred local).
    const hoistedDecls: Statement[] = [];
    const hoistedNames = new Set<string>();
    const rewrittenPrefixes: Statement[][] = [];
    let groupEnd = runs.length;

    for (let j = 0; j < runs.length; j++) {
      const run = runs[j];
      const liveAfter = usedAfter[j];
      if (run === undefined || liveAfter === undefined)
        throw "GENERATOR_SEGMENT_INVARIANT";
      let barrier = false;
      const runHoisted: Statement[] = [];
      const runHoistedNames: string[] = [];
      const prefixOut: Statement[] = [];
      if (j < runs.length - 1) {
        for (const stmt of run.prefix) {
          if (stmt.kind === "function" && liveAfter.has(stmt.name)) {
            barrier = true;
            break;
          }
          if (stmt.kind === "variable") {
            let needsRewrite = false;
            for (const decl of stmt.declarations) {
              if (decl === undefined) continue;
              const simple = simpleBinding(decl);
              if (simple === undefined) {
                barrier = true;
                break;
              }
              if (liveAfter.has(simple.name)) {
                if (
                  declaredCount.get(simple.name) !== 1 ||
                  hoistedNames.has(simple.name) ||
                  hoistedDefault(simple) === undefined
                ) {
                  barrier = true;
                  break;
                }
                needsRewrite = true;
              }
            }
            if (barrier) break;
            if (needsRewrite) {
              for (const decl of stmt.declarations) {
                const simple =
                  decl === undefined ? undefined : simpleBinding(decl);
                if (simple === undefined) continue;
                if (liveAfter.has(simple.name)) {
                  if (
                    fusedLoop !== undefined &&
                    simple.capture === "reference"
                  ) {
                    barrier = true;
                    break;
                  }
                  const info = hoistedDefault(simple);
                  if (info === undefined) throw "GENERATOR_HOIST_INVARIANT";
                  runHoistedNames.push(simple.name);
                  const hoistedDecl: Binding =
                    simple.capture === "reference"
                      ? {
                          ...span,
                          name: simple.name,
                          capture: "reference",
                          type: info.type,
                          initializer: info.value,
                        }
                      : {
                          ...span,
                          name: simple.name,
                          type: info.type,
                          initializer: info.value,
                        };
                  runHoisted.push({
                    ...span,
                    kind: "variable",
                    mode: "let",
                    exported: false,
                    declarations: [hoistedDecl],
                  });
                  const simpleInit = simple.initializer;
                  if (simpleInit !== undefined) {
                    prefixOut.push({
                      start: simple.start,
                      end: simple.end,
                      kind: "expression",
                      expression: {
                        ...span,
                        kind: "assignment",
                        target: id(simple.name),
                        value: simpleInit,
                      },
                    });
                  } else if (fusedLoop !== undefined) {
                    prefixOut.push({
                      start: simple.start,
                      end: simple.end,
                      kind: "expression",
                      expression: {
                        ...span,
                        kind: "assignment",
                        target: id(simple.name),
                        value: info.value,
                      },
                    });
                  }
                } else {
                  prefixOut.push(
                    statement({ ...stmt, declarations: [simple] }, targets),
                  );
                }
              }
              continue;
            }
          }
          prefixOut.push(statement(stmt, targets));
        }
      } else {
        for (const stmt of run.prefix) prefixOut.push(statement(stmt, targets));
      }

      if (barrier) {
        // Keep this run's original prefix so its non-hoistable binding stays in
        // lexical scope for the nested continuation of runs[j + 1 ..].
        const originalPrefix: Statement[] = [];
        for (const stmt of run.prefix)
          originalPrefix.push(statement(stmt, targets));
        rewrittenPrefixes.push(originalPrefix);
        groupEnd = j + 1;
        break;
      }
      for (const name of runHoistedNames) hoistedNames.add(name);
      for (const declStmt of runHoisted) hoistedDecls.push(declStmt);
      rewrittenPrefixes.push(prefixOut);
    }

    if (fusedLoop !== undefined && groupEnd !== runs.length) return undefined;

    // If the very first run hit a barrier, emit a direct step without a switch
    // and flatten the remaining runs inside its continuation.
    if (groupEnd === 1) {
      const first = runs[0];
      const prefix = rewrittenPrefixes[0];
      if (first === undefined || prefix === undefined)
        throw "GENERATOR_SEGMENT_INVARIANT";
      const statements: Statement[] = [];
      if (!first.initial) {
        statements.push(
          completionTest("throw", {
            ...span,
            kind: "throw",
            expression: id(inputName),
          }),
        );
        statements.push(
          completionTest("return", finishReturn(id(inputName), targets)),
        );
      }
      for (const stmt of prefix) statements.push(stmt);
      if (first.terminator === undefined) throw "GENERATOR_BARRIER_INVARIANT";
      emitTerminator(
        first.terminator,
        statements,
        following,
        targets,
        catcher,
        () => segmentFromRuns(runs.slice(1), following, targets, catcher),
      );
      return step(statements, catcher);
    }

    // Emit one flat switch-based state machine for runs[0 .. groupEnd - 1].
    const stateName = resumeName + "$state" + serial++;
    const dispatchName = resumeName + "$dispatch" + serial++;
    const clauses: SwitchClause[] = [];

    for (let j = 0; j < groupEnd; j++) {
      const run = runs[j];
      const prefix = rewrittenPrefixes[j];
      if (run === undefined || prefix === undefined)
        throw "GENERATOR_SEGMENT_INVARIANT";
      const bodyStatements: Statement[] = [];
      if (fusedLoop !== undefined && j === 0) {
        bodyStatements.push({
          ...span,
          kind: "if",
          test: {
            ...span,
            kind: "unary",
            operator: "!",
            operand: fusedLoop.test,
          },
          consequent: invoke(fusedLoop.exit),
          alternate: undefined,
        });
      }
      if (!run.initial) {
        bodyStatements.push(
          completionTest("throw", {
            ...span,
            kind: "throw",
            expression: id(inputName),
          }),
        );
        bodyStatements.push(
          completionTest("return", finishReturn(id(inputName), targets)),
        );
      }
      for (const stmt of prefix) bodyStatements.push(stmt);
      if (run.terminator !== undefined) {
        const hasMoreInGroup = j + 1 < groupEnd;
        const hasBarrierTail = j + 1 === groupEnd && groupEnd < runs.length;
        emitTerminator(
          run.terminator,
          bodyStatements,
          following,
          targets,
          catcher,
          () =>
            hasMoreInGroup
              ? resumeAt(stateName, dispatchName, j + 1)
              : hasBarrierTail
                ? segmentFromRuns(
                    runs.slice(groupEnd),
                    following,
                    targets,
                    catcher,
                  )
                : (following ?? step([returned(id("undefined"))], catcher)),
          hasMoreInGroup
            ? {
                stateName,
                dispatchName,
                nextIndex: j + 1,
                canContinue: fusedLoop !== undefined,
              }
            : undefined,
        );
      } else if (fusedLoop !== undefined) {
        bodyStatements.push({
          ...span,
          kind: "expression",
          expression: {
            ...span,
            kind: "assignment",
            target: id(stateName),
            value: numberLiteral(0),
          },
        });
        bodyStatements.push({
          ...span,
          kind: "continue",
          label: undefined,
        });
      } else {
        bodyStatements.push(
          following === undefined
            ? returned(id("undefined"))
            : invoke(following),
        );
      }
      clauses.push({
        ...span,
        test: j === groupEnd - 1 ? undefined : numberLiteral(j),
        statements: [
          {
            ...span,
            kind: "block",
            statements: bodyStatements,
          },
        ],
      });
    }

    const switchStmt: Statement = {
      ...span,
      kind: "switch",
      expression: id(stateName),
      clauses,
    };
    let dispatchBodyStatements: Statement[];
    if (fusedLoop !== undefined) {
      const loopTest: Expression = { ...span, kind: "boolean", value: true };
      const loopBodyBlock: BlockStatement = {
        ...span,
        kind: "block",
        statements: [switchStmt, returned(id("undefined"))],
      };
      const loopStmt: Statement = {
        ...span,
        kind: "while",
        test: loopTest,
        body: loopBodyBlock,
      };
      dispatchBodyStatements = [loopStmt, returned(id("undefined"))];
    } else {
      dispatchBodyStatements = [switchStmt, returned(id("undefined"))];
    }
    const activeCatcher = catcher;
    if (activeCatcher !== undefined) {
      const caught = resumeName + "$caught" + serial++;
      const tryBody: BlockStatement = {
        ...span,
        kind: "block",
        statements: dispatchBodyStatements,
      };
      const handler: CatchClause = {
        ...span,
        binding: {
          ...span,
          name: caught,
          type: named("unknown"),
          initializer: undefined,
        },
        body: {
          ...span,
          kind: "block",
          statements: [invoke(activeCatcher, "throw", id(caught))],
        },
      };
      dispatchBodyStatements = [
        { ...span, kind: "try", body: tryBody, handler, finalizer: undefined },
      ];
    }
    const dispatchBody: BlockStatement = {
      ...span,
      kind: "block",
      statements: dispatchBodyStatements,
    };
    const dispatchFunction: Statement = {
      ...span,
      kind: "function",
      name: dispatchName,
      exported: false,
      parameters: [
        { ...span, name: kindName, type: named("GeneratorResumeKind") },
        { ...span, name: inputName, type: named("unknown") },
      ],
      returnType: {
        ...span,
        kind: "named",
        name: asyncGenerator
          ? "AsyncGeneratorStepOutcome"
          : "GeneratorStepOutcome",
        arguments: instantiation(
          asyncGenerator ? "AsyncGeneratorStepOutcome" : "GeneratorStepOutcome",
        ),
      },
      body: dispatchBody,
    };

    const wrapperStatements: Statement[] = [
      {
        ...span,
        kind: "variable",
        mode: "let",
        exported: false,
        declarations: [
          {
            ...span,
            name: stateName,
            type: named("number"),
            initializer: numberLiteral(0),
          },
        ],
      },
    ];
    for (const decl of hoistedDecls) wrapperStatements.push(decl);
    // Isolate dispatchFunction in its own block so block-level function
    // hoisting never lifts it above stateName or hoistedDecls.
    wrapperStatements.push({
      ...span,
      kind: "block",
      statements: [
        dispatchFunction,
        invokeDynamic(id(dispatchName), id(kindName), id(inputName)),
      ],
    });
    return step(wrapperStatements, undefined);
  }

  function segment(
    nodes: readonly Statement[],
    initial: boolean,
    following: Expression | undefined,
    targets: CompletionTargets,
    catcher: Expression | undefined,
  ): Expression {
    return segmentFromRuns(
      splitRuns(nodes, initial),
      following,
      targets,
      catcher,
    );
  }
  /** Capture the pending completion before entering cleanup. The finalizer's
   * own abrupt completions use the enclosing targets and replace this one. */
  function cleanupRoute(
    cleanupName: string,
    destination: Expression | undefined,
    targets: CompletionTargets,
    catcher: Expression | undefined,
    kind: "next" | "return" | "throw",
  ): Expression {
    const valueName = resumeName + "$pendingValue" + serial++;
    let completion: Statement;
    if (kind === "return") completion = finishReturn(id(valueName), targets);
    else if (kind === "throw")
      completion = { ...span, kind: "throw", expression: id(valueName) };
    else {
      if (destination === undefined) throw "GENERATOR_CLEANUP_TARGET_INVARIANT";
      completion = invoke(destination);
    }
    return step(
      [
        bind(valueName, named("unknown"), id(inputName)),
        invoke({
          ...span,
          kind: "call",
          callee: id(cleanupName),
          arguments: [step([completion], catcher)],
        }),
      ],
      catcher,
    );
  }
  function step(
    nodes: Statement[],
    catcher: Expression | undefined,
  ): Expression {
    let statements: Statement[] = nodes;
    if (catcher !== undefined) {
      const caught = resumeName + "$caught" + serial++;
      const body: BlockStatement = {
        ...span,
        kind: "block",
        statements: nodes,
      };
      const handler: CatchClause = {
        ...span,
        binding: {
          ...span,
          name: caught,
          type: named("unknown"),
          initializer: undefined,
        },
        body: {
          ...span,
          kind: "block",
          statements: [invoke(catcher, "throw", id(caught))],
        },
      };
      statements = [
        { ...span, kind: "try", body, handler, finalizer: undefined },
      ];
    }
    return {
      ...span,
      kind: "arrow",
      parameters: [
        { ...span, name: kindName, type: named("GeneratorResumeKind") },
        { ...span, name: inputName, type: named("unknown") },
      ],
      returnType: {
        ...span,
        kind: "named",
        name: asyncGenerator
          ? "AsyncGeneratorStepOutcome"
          : "GeneratorStepOutcome",
        arguments: instantiation(
          asyncGenerator ? "AsyncGeneratorStepOutcome" : "GeneratorStepOutcome",
        ),
      },
      body: { ...span, kind: "block", statements },
    };
  }
  return segment(
    body.statements,
    true,
    undefined,
    {
      exit: undefined,
      head: undefined,
      labels: [],
    },
    undefined,
  );
}
