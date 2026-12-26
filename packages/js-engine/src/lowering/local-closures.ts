import {
  rewriteModule,
  visitModule,
  type Expression,
  type Module,
  type Parameter,
  type Span,
  type Statement,
  type VariableBinding,
} from "@tint/typescript/syntax";
import type {
  Binding as BoundBinding,
  BoundModule,
  Reference,
} from "@tint/typescript/binding";

/** Most expression nodes all copies of one body may add up to. */
const maxCopiedNodes = 400;

type FunctionExpression = Expression & {
  readonly kind: "arrow" | "function-expression";
};
type CallExpression = Expression & { readonly kind: "call" };

/** A `const` function every use of which is a call from the function that
 * declares it, so that its body can stand in for each call. */
interface LocalClosure {
  readonly binding: number;
  /** Start of the declaring statement. */
  readonly statement: number;
  readonly parameters: readonly Span[];
  /** The body as expressions in evaluation order. */
  readonly effects: readonly Expression[];
  /** Undefined when the function returns undefined. */
  readonly result: Expression | undefined;
  /** Start of each parameter and body variable, with its new name. */
  readonly names: ReadonlyMap<number, string>;
}

/** What one walk over the module collects. */
interface ModuleFacts {
  /** `const name = <function>` statements by the declared name's start. */
  readonly declared: Map<number, Statement>;
  /** Calls of plain identifiers by the callee's start. */
  readonly calls: Map<number, CallExpression>;
  /** Starts of statements whose scope can be entered past them, or which are
   * copied for each iteration. */
  readonly excluded: Set<number>;
}

function ungrouped(node: Expression): Expression {
  let current = node;
  while (current.kind === "group") current = current.expression;
  return current;
}

function functionOf(statement: Statement): FunctionExpression | undefined {
  if (
    statement.kind !== "variable" ||
    statement.mode !== "const" ||
    statement.exported ||
    statement.disposal !== undefined ||
    statement.declarations.length !== 1
  )
    return undefined;
  const declaration = statement.declarations[0];
  if (declaration === undefined || !isPlainBinding(declaration))
    return undefined;
  const initializer = declaration.initializer;
  if (initializer === undefined) return undefined;
  const value = ungrouped(initializer);
  return value.kind === "arrow" || value.kind === "function-expression"
    ? value
    : undefined;
}

/** Whether a declaration binds one name without a type contract. */
function isPlainBinding(node: VariableBinding): boolean {
  return (
    node.kind !== "object-binding" &&
    node.kind !== "array-binding" &&
    node.type === undefined
  );
}

function isPlainParameter(node: Parameter): boolean {
  return (
    node.kind !== "pattern-parameter" &&
    node.type === undefined &&
    node.initializer === undefined &&
    node.rest !== true &&
    node.optional !== true
  );
}

function collectFacts(module: Module): ModuleFacts {
  const declared = new Map<number, Statement>(),
    calls = new Map<number, CallExpression>(),
    excluded = new Set<number>();
  visitModule(module, {
    expression: (node) => {
      if (node.kind === "call" && node.callee.kind === "identifier")
        calls.set(node.callee.start, node);
    },
    statement: (node) => {
      if (node.kind === "variable") {
        const declaration = node.declarations[0];
        if (declaration !== undefined && functionOf(node) !== undefined)
          declared.set(declaration.start, node);
      } else if (node.kind === "switch") {
        for (const clause of node.clauses)
          for (const child of clause.statements) excluded.add(child.start);
      } else if (node.kind === "for") {
        const initializer = node.initializer;
        if (initializer !== undefined) excluded.add(initializer.start);
      }
    },
  });
  return { declared, calls, excluded };
}

/** Counts the nodes of a body, or returns undefined when it cannot be copied.
 * `simple` bodies have no node whose identity or cache belongs to one site. */
function measure(
  nodes: readonly Expression[],
  ownReceiver: boolean,
): { readonly count: number; readonly simple: boolean } | undefined {
  let count = 0,
    simple = true,
    supported = true;
  const statements: Statement[] = [];
  for (const node of nodes)
    statements.push({
      kind: "expression",
      expression: node,
      start: node.start,
      end: node.end,
    });
  const wrapper: Module = {
    imports: [],
    statements,
    start: 0,
    end: 0,
  };
  visitModule(wrapper, {
    expression: (node) => {
      count++;
      switch (node.kind) {
        case "identifier":
          if (node.name === "arguments" && ownReceiver) supported = false;
          return;
        case "this":
          if (ownReceiver) supported = false;
          return;
        case "number":
        case "string":
        case "boolean":
        case "null":
        case "unary":
        case "binary":
        case "update":
        case "compound":
        case "assignment":
        case "conditional":
        case "group":
        case "member":
        case "index":
          return;
        case "call":
        case "new":
        case "object":
        case "array":
        case "template-expression":
          simple = false;
          return;
      }
      supported = false;
    },
  });
  return supported ? { count, simple } : undefined;
}

/** The straight-line body of `node`: its effects, result and variables. */
function straightLine(node: FunctionExpression):
  | {
      readonly effects: Expression[];
      readonly result: Expression | undefined;
      readonly variables: Span[];
    }
  | undefined {
  const effects: Expression[] = [],
    variables: Span[] = [];
  let result: Expression | undefined = undefined;
  const body = node.body;
  if (body.kind !== "block") return { effects, result: body, variables };
  for (let at = 0; at < body.statements.length; at++) {
    const statement = body.statements[at];
    if (statement === undefined) return undefined;
    if (statement.kind === "expression") {
      const expression = statement.expression;
      // A directive prologue may change the body's mode.
      if (at === 0 && expression.kind === "string") return undefined;
      effects.push(expression);
    } else if (statement.kind === "variable") {
      if (statement.mode === "var" || statement.disposal !== undefined)
        return undefined;
      for (const declaration of statement.declarations) {
        if (declaration === undefined || !isPlainBinding(declaration))
          return undefined;
        const initializer = declaration.initializer;
        if (
          initializer === undefined ||
          declaration.kind === "object-binding" ||
          declaration.kind === "array-binding"
        )
          return undefined;
        variables.push(declaration);
        effects.push(
          assignTo(declaration, declaration.name, initializer, statement),
        );
      }
    } else if (
      statement.kind === "return" &&
      at === body.statements.length - 1
    ) {
      result = statement.expression;
    } else return undefined;
  }
  return { effects, result, variables };
}

/** `name = value`, whose target resolves like the declaration at `target`. */
function assignTo(
  target: Span,
  name: string,
  value: Expression,
  span: Span,
): Expression {
  return {
    kind: "assignment",
    target: {
      kind: "identifier",
      name,
      start: target.start,
      end: target.end,
    },
    value,
    start: span.start,
    end: span.end,
  };
}

function isAnonymousFunction(node: Expression): boolean {
  const value = ungrouped(node);
  return (
    value.kind === "arrow" ||
    value.kind === "function-expression" ||
    value.kind === "class-expression"
  );
}

function within(node: Span, start: number): boolean {
  return start >= node.start && start < node.end;
}

/** Decides which closures to dissolve. */
function planClosures(
  module: Module,
  bound: BoundModule,
  prefix: string,
): LocalClosure[] {
  const plans: LocalClosure[] = [],
    facts = collectFacts(module);
  if (facts.declared.size === 0) return plans;
  const uses = new Map<number, Reference[]>(),
    byStart = new Map<number, BoundBinding>(),
    scopeNames = new Map<number, Set<string>>();
  for (const reference of bound.references) {
    const id = reference.binding;
    if (id === undefined) continue;
    const list = uses.get(id);
    if (list === undefined) uses.set(id, [reference]);
    else list.push(reference);
  }
  for (const binding of bound.bindings) {
    byStart.set(binding.node.start, binding);
    const names = scopeNames.get(binding.scope);
    if (names === undefined)
      scopeNames.set(binding.scope, new Set<string>([binding.name]));
    else names.add(binding.name);
  }
  /** Whether `name` means the same at scope `from` as at scope `to`. */
  function sameMeaning(name: string, from: number, to: number): boolean {
    let scope: number | undefined = from;
    while (scope !== undefined && scope !== to) {
      const names = scopeNames.get(scope);
      if (names !== undefined && names.has(name)) return false;
      scope = bound.scopes[scope]?.parent;
    }
    return scope !== undefined;
  }
  function plan(
    declaredAt: number,
    statement: Statement,
  ): LocalClosure | undefined {
    const binding = byStart.get(declaredAt),
      node = functionOf(statement);
    if (binding === undefined || node === undefined) return undefined;
    if (binding.kind !== "const" || binding.owner === undefined)
      return undefined;
    if (
      facts.excluded.has(statement.start) ||
      node.async === true ||
      node.returnType !== undefined ||
      (node.typeParameters ?? []).length !== 0
    )
      return undefined;
    if (
      node.kind === "function-expression" &&
      (node.generator === true ||
        node.receiver !== undefined ||
        node.name !== undefined)
    )
      return undefined;
    for (const parameter of node.parameters)
      if (!isPlainParameter(parameter)) return undefined;
    const sites = uses.get(binding.id);
    if (sites === undefined || sites.length === 0) return undefined;
    const body = straightLine(node);
    if (body === undefined) return undefined;
    const copied: Expression[] = body.effects.slice();
    const returned = body.result;
    if (returned !== undefined) copied.push(returned);
    const size = measure(copied, node.kind === "function-expression");
    if (
      size === undefined ||
      size.count * sites.length > maxCopiedNodes ||
      (sites.length > 1 && !size.simple)
    )
      return undefined;
    // Every use must call it, later in the same function.
    for (const site of sites) {
      const call = facts.calls.get(site.node.start);
      if (
        call === undefined ||
        call.optional === true ||
        (call.typeArguments ?? []).length !== 0 ||
        call.arguments.length > node.parameters.length ||
        call.start < statement.end ||
        bound.scopes[site.scope]?.owner !== binding.owner
      )
        return undefined;
      for (const argument of call.arguments)
        if (argument.kind === "spread" || isAnonymousFunction(argument))
          return undefined;
      // Arguments that call it again would overwrite its parameters.
      for (const other of sites)
        if (other !== site && within(call, other.node.start)) return undefined;
    }
    const names = new Map<number, string>(),
      own = new Map<number, Span>();
    for (const parameter of node.parameters) {
      const local = byStart.get(parameter.start);
      if (local === undefined || own.has(local.id)) return undefined;
      own.set(local.id, parameter);
      names.set(parameter.start, prefix + String(declaredAt) + local.name);
    }
    for (const variable of body.variables) {
      const local = byStart.get(variable.start);
      if (local === undefined || own.has(local.id)) return undefined;
      own.set(local.id, variable);
      names.set(variable.start, prefix + String(declaredAt) + local.name);
    }
    for (const reference of bound.references) {
      if (!within(node, reference.node.start)) continue;
      const id = reference.binding,
        used = reference.node;
      if (used.kind !== "identifier") return undefined;
      const name = used.name;
      const variable = id === undefined ? undefined : own.get(id);
      if (id !== undefined && variable !== undefined) {
        const local = bound.bindings[id];
        if (local === undefined) return undefined;
        // Writes to a constant and reads before initialization throw.
        if (local.kind === "const" && reference.access !== "read")
          return undefined;
        if (local.kind !== "parameter" && reference.node.start < variable.end)
          return undefined;
        names.set(reference.node.start, prefix + String(declaredAt) + name);
        continue;
      }
      let scope = binding.scope;
      if (id !== undefined) {
        const free = bound.bindings[id];
        if (free === undefined) return undefined;
        if (
          free.owner === binding.owner &&
          (free.kind === "let" || free.kind === "const") &&
          free.node.start > statement.start
        )
          return undefined;
        scope = free.scope;
      }
      for (const site of sites)
        if (
          id === undefined
            ? isDeclaredAround(name, site.scope)
            : !sameMeaning(name, site.scope, scope)
        )
          return undefined;
    }
    return {
      binding: binding.id,
      statement: statement.start,
      parameters: node.parameters,
      effects: body.effects,
      result: body.result,
      names,
    };
  }
  /** Whether any scope from `from` outwards declares `name`. */
  function isDeclaredAround(name: string, from: number): boolean {
    let scope: number | undefined = from;
    while (scope !== undefined) {
      const names = scopeNames.get(scope);
      if (names !== undefined && names.has(name)) return true;
      scope = bound.scopes[scope]?.parent;
    }
    return false;
  }
  for (const [start, statement] of facts.declared) {
    const planned = plan(start, statement);
    if (planned !== undefined) plans.push(planned);
  }
  return plans;
}

/**
 * Replaces calls of local functions by their bodies when the function itself
 * is never needed: `const add = (d) => { sum += d; }` that is only called, and
 * only by the function declaring it. The closure is then never created and the
 * variables it shared stop being captured, so they can live in registers.
 *
 * Parameters and body variables become variables declared where the function
 * was. All copies keep their source positions, and names that occur at one
 * position always resolve to one binding. Returns undefined when nothing
 * changes. Calls leave no activation, so the caller must not observe those.
 */
export function inlineLocalClosures(
  module: Module,
  bound: BoundModule,
  prefix: string,
): Module | undefined {
  const plans = planClosures(module, bound, prefix);
  if (plans.length === 0) return undefined;
  const names = new Map<number, string>(),
    byStatement = new Map<number, LocalClosure>(),
    byBinding = new Map<number, LocalClosure>(),
    byCallee = new Map<number, LocalClosure>();
  for (const plan of plans) {
    byStatement.set(plan.statement, plan);
    byBinding.set(plan.binding, plan);
    for (const [start, name] of plan.names) names.set(start, name);
  }
  for (const reference of bound.references) {
    const id = reference.binding,
      plan = id === undefined ? undefined : byBinding.get(id);
    if (plan !== undefined) byCallee.set(reference.node.start, plan);
  }
  function renamed(node: Expression): Expression {
    const name = node.kind === "identifier" ? names.get(node.start) : undefined;
    if (name === undefined) return node;
    return { kind: "identifier", name, start: node.start, end: node.end };
  }
  /** A body expression with its variables renamed. */
  function copy(node: Expression): Expression {
    const wrapped = rewriteModule(
        {
          imports: [],
          statements: [
            {
              kind: "expression",
              expression: node,
              start: node.start,
              end: node.end,
            },
          ],
          start: 0,
          end: 0,
        },
        { expression: (mapped, _original) => renamed(mapped) },
      ),
      statement = wrapped.statements[0];
    if (statement === undefined || statement.kind !== "expression")
      throw "LOCAL_CLOSURE_COPY_INVARIANT";
    return statement.expression;
  }
  function call(node: CallExpression, plan: LocalClosure): Expression {
    const steps: Expression[] = [];
    const nothing: Expression = {
      kind: "unary",
      operator: "void",
      operand: {
        kind: "number",
        value: 0,
        raw: "0",
        start: node.start,
        end: node.start,
      },
      start: node.start,
      end: node.end,
    };
    for (let at = 0; at < plan.parameters.length; at++) {
      const parameter = plan.parameters[at];
      if (parameter === undefined) throw "LOCAL_CLOSURE_PARAMETER_INVARIANT";
      const name = names.get(parameter.start);
      if (name === undefined) throw "LOCAL_CLOSURE_PARAMETER_INVARIANT";
      steps.push(
        assignTo(parameter, name, node.arguments[at] ?? nothing, node),
      );
    }
    for (const effect of plan.effects) steps.push(copy(effect));
    const result = plan.result;
    steps.push(result === undefined ? nothing : copy(result));
    let value: Expression | undefined = undefined;
    for (const step of steps)
      value =
        value === undefined
          ? step
          : {
              kind: "binary",
              operator: ",",
              left: value,
              right: step,
              start: node.start,
              end: node.end,
            };
    if (value === undefined) throw "LOCAL_CLOSURE_BODY_INVARIANT";
    return {
      kind: "group",
      expression: value,
      start: node.start,
      end: node.end,
    };
  }
  return rewriteModule(module, {
    expression: (mapped, original) => {
      if (mapped.kind !== "call" || original.kind !== "call") return mapped;
      const plan = byCallee.get(original.callee.start);
      return plan === undefined || original.callee.kind !== "identifier"
        ? mapped
        : call(mapped, plan);
    },
    statement: (mapped, original) => {
      const plan =
        original.kind === "variable"
          ? byStatement.get(original.start)
          : undefined;
      if (plan === undefined) return mapped;
      const variables: VariableBinding[] = [],
        seen = new Set<string>();
      for (const [start, name] of plan.names) {
        if (seen.has(name)) continue;
        seen.add(name);
        variables.push({
          name,
          type: undefined,
          initializer: undefined,
          start,
          end: start + 1,
        });
      }
      return variables.length === 0
        ? {
            kind: "block",
            statements: [],
            start: original.start,
            end: original.end,
          }
        : {
            kind: "variable",
            mode: "let",
            exported: false,
            declarations: variables,
            start: original.start,
            end: original.end,
          };
    },
  });
}
