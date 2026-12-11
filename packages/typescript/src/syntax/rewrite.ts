import type {
  Span,
  Module,
  ImportDeclaration,
  Expression,
  Statement,
  BlockStatement,
  Parameter,
  Binding,
  VariableBinding,
  TypeNode,
  TypeParameter,
  IndexSignature,
  ClassDefinition,
  ClassElement,
} from "./model.ts";
/** Hashes may collide; copied syntax must never be identified by source span alone. */
export function syntaxHash(node: Span): number {
  // Traversal ordinals repeat across modules; retain source-range entropy when
  // nodes from independent rewrites share a checker or lowering index.
  let hash = Math.imul((node.nodeHash ?? 0) ^ node.start, 0x9e3779b1);
  hash = Math.imul(hash ^ node.end, 0x85ebca6b);
  return (hash ^ (hash >>> 16)) >>> 0;
}
export interface SyntaxVisitor {
  /** False skips children but still invokes the postorder statement callback. */
  readonly descend?: (node: Statement) => boolean;
  readonly type?: (node: TypeNode) => void;
  readonly expression?: (node: Expression) => void;
  readonly statement?: (node: Statement) => void;
}
/** Postorder allocation-free syntax traversal matching rewriteModule's visit order. */
export function visitModule(module: Module, visitor: SyntaxVisitor): void {
  let depth = 0;
  const visitTypeCb = visitor.type;
  const visitExprCb = visitor.expression;
  const visitStmtCb = visitor.statement;
  const descendCb = visitor.descend;
  function enter(): void {
    if (++depth > 256) throw "syntax rewrite nesting limit exceeded";
  }
  function indexSignature(index: IndexSignature): void {
    type(index.keyType);
    type(index.valueType);
  }
  function type(node: TypeNode): void {
    if (visitTypeCb === undefined) return;
    enter();
    switch (node.kind) {
      case "named":
        if (node.arguments !== undefined)
          for (const arg of node.arguments) if (arg !== undefined) type(arg);
        break;
      case "literal":
      case "bigint-literal":
      case "this-type":
        break;
      case "template-literal":
        for (const item of node.types) if (item !== undefined) type(item);
        break;
      case "conditional":
        type(node.check);
        type(node.extendsType);
        type(node.trueType);
        type(node.falseType);
        break;
      case "infer":
        if (node.constraint !== undefined) type(node.constraint);
        break;
      case "group":
      case "type-operator":
        type(node.type);
        break;
      case "indexed-access":
        type(node.object);
        type(node.index);
        break;
      case "tuple":
        for (const el of node.elements) if (el !== undefined) type(el);
        break;
      case "array":
        type(node.element);
        break;
      case "union":
      case "intersection":
        for (const m of node.members) if (m !== undefined) type(m);
        break;
      case "qualified-name":
      case "type-query":
      case "import-type":
        if (node.arguments !== undefined)
          for (const arg of node.arguments) if (arg !== undefined) type(arg);
        break;
      case "mapped":
        type(node.constraint);
        if (node.nameType !== undefined) type(node.nameType);
        type(node.type);
        break;
      case "type-predicate":
        if (node.type !== undefined) type(node.type);
        break;
      case "object":
        if (node.indexSignatures !== undefined)
          for (const sig of node.indexSignatures)
            if (sig !== undefined) indexSignature(sig);
        if (node.call !== undefined) type(node.call);
        if (node.construct !== undefined) type(node.construct);
        for (const p of node.properties) if (p !== undefined) type(p.type);
        break;
      case "function":
        generics(node);
        for (const p of node.parameters) if (p !== undefined) parameter(p);
        type(node.returnType);
        if (node.instancePredicate !== undefined) type(node.instancePredicate);
        if (node.receiver !== undefined) type(node.receiver);
        break;
    }
    visitTypeCb(node);
    depth--;
  }
  function typeParameters(values: readonly TypeParameter[]): void {
    if (visitTypeCb === undefined) return;
    for (const value of values) {
      if (value === undefined) continue;
      if (value.constraint !== undefined) type(value.constraint);
      if (value.defaultType !== undefined) type(value.defaultType);
    }
  }
  function generics(node: {
    readonly typeParameters?: readonly TypeParameter[] | undefined;
  }): void {
    if (node.typeParameters !== undefined) typeParameters(node.typeParameters);
  }
  function parameter(p: Parameter): void {
    if (p.kind === "pattern-parameter") variableBinding(p.pattern);
    if (p.type !== undefined) type(p.type);
    if (p.initializer !== undefined) expression(p.initializer);
  }
  function binding(b: Binding): void {
    if (b.type !== undefined) type(b.type);
    if (b.initializer !== undefined) expression(b.initializer);
  }
  function variableBinding(b: VariableBinding): void {
    if (b.kind === "array-binding") {
      if (b.type !== undefined) type(b.type);
      if (b.initializer !== undefined) expression(b.initializer);
      for (const el of b.elements) if (el !== undefined) variableBinding(el);
      if (b.rest !== undefined) variableBinding(b.rest);
      return;
    }
    if (b.kind !== "object-binding") {
      binding(b);
      return;
    }
    if (b.type !== undefined) type(b.type);
    if (b.initializer !== undefined) expression(b.initializer);
    for (const prop of b.properties) {
      if (prop === undefined) continue;
      if (prop.keyExpression !== undefined) expression(prop.keyExpression);
      variableBinding(prop.binding);
    }
    if (b.rest !== undefined) binding(b.rest);
  }
  function classDefinition(node: ClassDefinition): void {
    typeParameters(node.typeParameters);
    if (node.decorators !== undefined)
      for (const d of node.decorators) if (d !== undefined) expression(d);
    if (node.heritage !== undefined) expression(node.heritage);
    if (node.heritageTypeArguments !== undefined)
      for (const t of node.heritageTypeArguments) if (t !== undefined) type(t);
    if (node.implements !== undefined)
      for (const t of node.implements) if (t !== undefined) type(t);
    for (const element of node.elements) {
      if (element === undefined) continue;
      if (element.kind === "static-block") {
        statement(element.body);
        continue;
      }
      expression(element.key);
      if (element.decorators !== undefined)
        for (const d of element.decorators) if (d !== undefined) expression(d);
      if (element.kind !== "field") {
        generics(element);
        for (const p of element.parameters) if (p !== undefined) parameter(p);
        if (element.returnType !== undefined) type(element.returnType);
        if (element.body !== undefined) statement(element.body);
      } else {
        if (element.type !== undefined) type(element.type);
        if (element.initializer !== undefined) expression(element.initializer);
      }
    }
  }
  function expression(node: Expression): void {
    enter();
    switch (node.kind) {
      case "class-expression":
        classDefinition(node.definition);
        break;
      case "identifier":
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
        break;
      case "private-in":
      case "member":
        expression(node.object);
        break;
      case "import-call":
        expression(node.specifier);
        if (node.options !== undefined) expression(node.options);
        break;
      case "await":
      case "group":
        expression(node.expression);
        break;
      case "yield":
        if (node.expression !== undefined) expression(node.expression);
        break;
      case "spread":
        expression(node.value);
        break;
      case "template-expression":
        for (const s of node.substitutions) if (s !== undefined) expression(s);
        break;
      case "tagged-template":
        expression(node.tag);
        for (const s of node.template.substitutions)
          if (s !== undefined) expression(s);
        break;
      case "array":
        for (const e of node.elements) if (e !== undefined) expression(e);
        break;
      case "object":
        for (const p of node.properties) {
          if (p === undefined) continue;
          if (p.kind === "spread") expression(p.value);
          else {
            if (p.keyExpression !== undefined) expression(p.keyExpression);
            expression(p.value);
          }
        }
        break;
      case "function-expression":
        generics(node);
        for (const p of node.parameters) if (p !== undefined) parameter(p);
        if (node.returnType !== undefined) type(node.returnType);
        if (node.receiver !== undefined) type(node.receiver);
        statement(node.body);
        break;
      case "arrow": {
        generics(node);
        for (const p of node.parameters) if (p !== undefined) parameter(p);
        if (node.returnType !== undefined) type(node.returnType);
        const body = node.body;
        if (body.kind === "block") statement(body);
        else expression(body);
        break;
      }
      case "satisfies":
        if (node.typeArguments !== undefined)
          for (const t of node.typeArguments) if (t !== undefined) type(t);
        expression(node.expression);
        type(node.type);
        break;
      case "unary":
        expression(node.operand);
        break;
      case "binary":
        expression(node.left);
        expression(node.right);
        break;
      case "assignment":
      case "compound":
        expression(node.target);
        expression(node.value);
        break;
      case "update":
        expression(node.target);
        break;
      case "conditional":
        expression(node.test);
        expression(node.consequent);
        expression(node.alternate);
        break;
      case "call":
      case "new":
        if (node.typeArguments !== undefined)
          for (const t of node.typeArguments) if (t !== undefined) type(t);
        expression(node.callee);
        for (const a of node.arguments) if (a !== undefined) expression(a);
        break;
      case "index":
        expression(node.object);
        expression(node.index);
        break;
    }
    if (visitExprCb !== undefined) visitExprCb(node);
    depth--;
  }
  function statement(node: Statement): void {
    enter();
    if (descendCb !== undefined && !descendCb(node)) {
      if (visitStmtCb !== undefined) visitStmtCb(node);
      depth--;
      return;
    }
    switch (node.kind) {
      case "class":
        classDefinition(node.definition);
        break;
      case "try":
        statement(node.body);
        if (node.handler !== undefined) {
          const handler = node.handler;
          if (handler.binding !== undefined) variableBinding(handler.binding);
          statement(handler.body);
        }
        if (node.finalizer !== undefined) statement(node.finalizer);
        break;
      case "block":
        for (const s of node.statements) if (s !== undefined) statement(s);
        break;
      case "variable":
        for (const d of node.declarations)
          if (d !== undefined) variableBinding(d);
        break;
      case "export-default":
        expression(node.value);
        break;
      case "function":
        generics(node);
        for (const p of node.parameters) if (p !== undefined) parameter(p);
        if (node.returnType !== undefined) type(node.returnType);
        if (node.receiver !== undefined) type(node.receiver);
        statement(node.body);
        break;
      case "if":
        expression(node.test);
        statement(node.consequent);
        if (node.alternate !== undefined) statement(node.alternate);
        break;
      case "label":
        statement(node.body);
        break;
      case "with":
        expression(node.object);
        statement(node.body);
        break;
      case "do-while":
      case "while":
        expression(node.test);
        statement(node.body);
        break;
      case "for-of-assignment":
      case "for-in-assignment":
        expression(node.target);
        expression(node.iterable);
        statement(node.body);
        break;
      case "for-in":
      case "for-of":
        variableBinding(node.binding);
        expression(node.iterable);
        statement(node.body);
        break;
      case "for":
        if (node.initializer !== undefined) statement(node.initializer);
        if (node.test !== undefined) expression(node.test);
        if (node.update !== undefined) expression(node.update);
        statement(node.body);
        break;
      case "switch":
        expression(node.expression);
        for (const c of node.clauses) {
          if (c === undefined) continue;
          if (c.test !== undefined) expression(c.test);
          for (const s of c.statements) if (s !== undefined) statement(s);
        }
        break;
      case "return":
        if (node.expression !== undefined) expression(node.expression);
        break;
      case "throw":
      case "expression":
        expression(node.expression);
        break;
      case "interface":
        if (visitTypeCb !== undefined) {
          generics(node);
          if (node.indexSignatures !== undefined)
            for (const sig of node.indexSignatures)
              if (sig !== undefined) indexSignature(sig);
          if (node.call !== undefined) type(node.call);
          if (node.construct !== undefined) type(node.construct);
          for (const p of node.properties) if (p !== undefined) type(p.type);
          if (node.bases !== undefined)
            for (const b of node.bases) if (b !== undefined) type(b);
        }
        break;
      case "type-alias":
        if (visitTypeCb !== undefined) {
          generics(node);
          type(node.type);
        }
        break;
      case "namespace":
        for (const s of node.body) if (s !== undefined) statement(s);
        break;
      case "import-equals":
      case "export":
      case "import":
      case "break":
      case "continue":
      case "debugger":
      case "empty":
        break;
    }
    if (visitStmtCb !== undefined) visitStmtCb(node);
    depth--;
  }
  for (const s of module.statements) if (s !== undefined) statement(s);
}
export interface SyntaxRewrite {
  /** Assign fresh per-traversal hashes without changing source locations or input nodes. */
  readonly hashes?: boolean;
  /** False skips children but still invokes the postorder statement callback. */
  readonly descend?: (node: Statement) => boolean;
  readonly type?: (mapped: TypeNode, original: TypeNode) => TypeNode;
  readonly expression?: (
    mapped: Expression,
    original: Expression,
  ) => Expression;
  readonly statement?: (mapped: Statement, original: Statement) => Statement;
}
/** Postorder immutable value-syntax rewriting. Type syntax is retained unless a type callback is supplied; spans are retained. */
export function rewriteModule(module: Module, rewrite: SyntaxRewrite): Module {
  let depth = 0,
    nextHash = 0;
  function indexSignature(index: IndexSignature): IndexSignature {
    return {
      ...index,
      keyType: type(index.keyType),
      valueType: type(index.valueType),
    };
  }
  function enter(): void {
    if (++depth > 256) throw "syntax rewrite nesting limit exceeded";
  }
  function type(node: TypeNode): TypeNode {
    if (rewrite.type === undefined && !rewrite.hashes) return node;
    enter();
    try {
      let mapped = node;
      switch (node.kind) {
        case "named":
          mapped = {
            ...node,
            ...(node.arguments === undefined
              ? {}
              : { arguments: node.arguments.map(type) }),
          };
          break;
        case "literal":
        case "bigint-literal":
          break;
        case "template-literal":
          mapped = { ...node, types: node.types.map(type) };
          break;
        case "conditional":
          mapped = {
            ...node,
            check: type(node.check),
            extendsType: type(node.extendsType),
            trueType: type(node.trueType),
            falseType: type(node.falseType),
          };
          break;
        case "infer":
          mapped = {
            ...node,
            ...(node.constraint === undefined
              ? {}
              : { constraint: type(node.constraint) }),
          };
          break;
        case "group":
          mapped = { ...node, type: type(node.type) };
          break;
        case "indexed-access":
          mapped = {
            ...node,
            object: type(node.object),
            index: type(node.index),
          };
          break;
        case "tuple":
          mapped = { ...node, elements: node.elements.map(type) };
          break;
        case "array":
          mapped = { ...node, element: type(node.element) };
          break;
        case "union":
        case "intersection":
          mapped = { ...node, members: node.members.map(type) };
          break;
        case "qualified-name":
        case "type-query":
        case "import-type":
          mapped = {
            ...node,
            ...(node.arguments === undefined
              ? {}
              : { arguments: node.arguments.map(type) }),
          };
          break;
        case "type-operator":
          mapped = { ...node, type: type(node.type) };
          break;
        case "this-type":
          mapped = node;
          break;
        case "mapped":
          mapped = {
            ...node,
            constraint: type(node.constraint),
            ...(node.nameType === undefined
              ? {}
              : { nameType: type(node.nameType) }),
            type: type(node.type),
          };
          break;
        case "type-predicate":
          mapped = {
            ...node,
            ...(node.type === undefined ? {} : { type: type(node.type) }),
          };
          break;
        case "object":
          mapped = {
            ...node,
            ...(node.indexSignatures === undefined
              ? {}
              : { indexSignatures: node.indexSignatures.map(indexSignature) }),
            ...(node.call === undefined ? {} : { call: type(node.call) }),
            ...(node.construct === undefined
              ? {}
              : { construct: type(node.construct) }),
            properties: node.properties.map((p) => ({
              ...p,
              type: type(p.type),
            })),
          };
          break;
        case "function":
          mapped = {
            ...node,
            ...generics(node),
            parameters: node.parameters.map(parameter),
            returnType: type(node.returnType),
            ...(node.instancePredicate === undefined
              ? {}
              : { instancePredicate: type(node.instancePredicate) }),
            ...(node.receiver === undefined
              ? {}
              : { receiver: type(node.receiver) }),
          };
          break;
      }
      const callback = rewrite.type;
      const result = callback?.(mapped, node) ?? mapped;
      return rewrite.hashes ? { ...result, nodeHash: nextHash++ } : result;
    } finally {
      depth--;
    }
  }
  function typeParameters(
    values: readonly TypeParameter[],
  ): readonly TypeParameter[] {
    if (rewrite.type === undefined && !rewrite.hashes) return values;
    return values.map((value) => ({
      ...value,
      constraint:
        value.constraint === undefined ? undefined : type(value.constraint),
      defaultType:
        value.defaultType === undefined ? undefined : type(value.defaultType),
    }));
  }
  function generics(node: {
    readonly typeParameters?: readonly TypeParameter[] | undefined;
  }): {
    typeParameters?: readonly TypeParameter[];
  } {
    const values = node.typeParameters;
    return values === undefined
      ? {}
      : { typeParameters: typeParameters(values) };
  }
  function parameter(p: Parameter): Parameter {
    if (p.kind === "pattern-parameter") {
      const pattern = variableBinding(p.pattern);
      if (pattern.kind !== "object-binding" && pattern.kind !== "array-binding")
        throw "parameter rewrite invariant";
      const mapped = {
        ...p,
        pattern,
        type: p.type === undefined ? undefined : type(p.type),
        initializer:
          p.initializer === undefined ? undefined : expression(p.initializer),
      };
      return rewrite.hashes ? { ...mapped, nodeHash: nextHash++ } : mapped;
    }
    const mapped = {
      ...p,
      type: p.type === undefined ? undefined : type(p.type),
      initializer:
        p.initializer === undefined ? undefined : expression(p.initializer),
    };
    return rewrite.hashes ? { ...mapped, nodeHash: nextHash++ } : mapped;
  }
  function binding(b: Binding): Binding {
    const mapped = {
      ...b,
      type: b.type === undefined ? undefined : type(b.type),
      initializer:
        b.initializer === undefined ? undefined : expression(b.initializer),
    };
    return rewrite.hashes ? { ...mapped, nodeHash: nextHash++ } : mapped;
  }
  function variableBinding(b: VariableBinding): VariableBinding {
    if (b.kind === "array-binding") {
      const mapped: VariableBinding = {
        ...b,
        type: b.type === undefined ? undefined : type(b.type),
        initializer:
          b.initializer === undefined ? undefined : expression(b.initializer),
        elements: b.elements.map((element) =>
          element === undefined ? undefined : variableBinding(element),
        ),
        ...(b.rest === undefined ? {} : { rest: variableBinding(b.rest) }),
      };
      return rewrite.hashes ? { ...mapped, nodeHash: nextHash++ } : mapped;
    }
    if (b.kind !== "object-binding") return binding(b);
    const mapped = {
      ...b,
      type: b.type === undefined ? undefined : type(b.type),
      initializer:
        b.initializer === undefined ? undefined : expression(b.initializer),
      properties: b.properties.map((property) => ({
        ...property,
        ...(property.keyExpression === undefined
          ? {}
          : { keyExpression: expression(property.keyExpression) }),
        binding: variableBinding(property.binding),
      })),
      rest: b.rest === undefined ? undefined : binding(b.rest),
    };
    return rewrite.hashes ? { ...mapped, nodeHash: nextHash++ } : mapped;
  }
  function block(node: BlockStatement): BlockStatement {
    const result = statement(node);
    if (result.kind !== "block")
      throw "syntax rewrite must preserve block shape";
    return result;
  }
  function classDefinition(node: ClassDefinition): ClassDefinition {
    return {
      ...node,
      typeParameters: typeParameters(node.typeParameters),
      decorators: node.decorators?.map(expression),
      heritage:
        node.heritage === undefined ? undefined : expression(node.heritage),
      ...(node.heritageTypeArguments === undefined
        ? {}
        : { heritageTypeArguments: node.heritageTypeArguments.map(type) }),
      ...(node.implements === undefined
        ? {}
        : { implements: node.implements.map(type) }),
      elements: node.elements.map((element): ClassElement => {
        if (element.kind === "static-block")
          return { ...element, body: block(element.body) };
        const key = expression(element.key);
        if (element.kind !== "field") {
          const elementBody = element.body;
          return {
            ...element,
            decorators: element.decorators?.map(expression),
            key,
            ...generics(element),
            parameters: element.parameters.map(parameter),
            returnType:
              element.returnType === undefined
                ? undefined
                : type(element.returnType),
            body: elementBody === undefined ? undefined : block(elementBody),
          };
        }
        return {
          ...element,
          decorators: element.decorators?.map(expression),
          key,
          type: element.type === undefined ? undefined : type(element.type),
          initializer:
            element.initializer === undefined
              ? undefined
              : expression(element.initializer),
        };
      }),
    };
  }
  function expression(node: Expression): Expression {
    enter();
    try {
      let mapped: Expression = node;
      switch (node.kind) {
        case "class-expression":
          mapped = { ...node, definition: classDefinition(node.definition) };
          break;
        case "identifier":
        case "bigint":
        case "regexp":
        case "number":
        case "string":
        case "boolean":
        case "elision":
          break;
        case "private-in":
          mapped = { ...node, object: expression(node.object) };
          break;
        case "new-target":
        case "import-meta":
        case "super":
        case "this":
        case "null":
          break;
        case "import-call":
          mapped = {
            ...node,
            specifier: expression(node.specifier),
            options:
              node.options === undefined ? undefined : expression(node.options),
          };
          break;
        case "await":
          mapped = { ...node, expression: expression(node.expression) };
          break;
        case "yield":
          mapped = {
            ...node,
            expression:
              node.expression === undefined
                ? undefined
                : expression(node.expression),
          };
          break;
        case "spread":
          mapped = { ...node, value: expression(node.value) };
          break;
        case "template-expression":
          mapped = {
            ...node,
            substitutions: node.substitutions.map(expression),
          };
          break;
        case "tagged-template":
          mapped = {
            ...node,
            tag: expression(node.tag),
            template: {
              ...node.template,
              substitutions: node.template.substitutions.map(expression),
            },
          };
          break;
        case "array":
          mapped = { ...node, elements: node.elements.map(expression) };
          break;
        case "object":
          mapped = {
            ...node,
            properties: node.properties.map((p) =>
              p.kind === "spread"
                ? { ...p, value: expression(p.value) }
                : {
                    ...p,
                    shorthand: false,
                    ...(p.keyExpression === undefined
                      ? {}
                      : { keyExpression: expression(p.keyExpression) }),
                    value: expression(p.value),
                  },
            ),
          };
          break;
        case "function-expression":
        case "arrow": {
          const parameters = node.parameters.map(parameter);
          const returnType =
            node.returnType === undefined ? undefined : type(node.returnType);
          if (node.kind === "function-expression") {
            mapped = {
              ...node,
              ...generics(node),
              parameters,
              returnType,
              ...(node.receiver === undefined
                ? {}
                : { receiver: type(node.receiver) }),
              body: block(node.body),
            };
          } else {
            const body = node.body;
            mapped = {
              ...node,
              ...generics(node),
              parameters,
              returnType,
              body: body.kind === "block" ? block(body) : expression(body),
            };
          }
          break;
        }
        case "satisfies": {
          const typeArguments = node.typeArguments;
          mapped = {
            ...node,
            ...(typeArguments === undefined
              ? {}
              : { typeArguments: typeArguments.map(type) }),
            expression: expression(node.expression),
            type: type(node.type),
          };
          break;
        }
        case "group":
          mapped = { ...node, expression: expression(node.expression) };
          break;
        case "unary":
          mapped = { ...node, operand: expression(node.operand) };
          break;
        case "binary":
          mapped = {
            ...node,
            left: expression(node.left),
            right: expression(node.right),
          };
          break;
        case "assignment":
        case "compound":
          mapped = {
            ...node,
            target: expression(node.target),
            value: expression(node.value),
          };
          break;
        case "update":
          mapped = { ...node, target: expression(node.target) };
          break;
        case "conditional":
          mapped = {
            ...node,
            test: expression(node.test),
            consequent: expression(node.consequent),
            alternate: expression(node.alternate),
          };
          break;
        case "call":
        case "new": {
          const typeArguments = node.typeArguments;
          mapped = {
            ...node,
            ...(typeArguments === undefined
              ? {}
              : { typeArguments: typeArguments.map(type) }),
            callee: expression(node.callee),
            arguments: node.arguments.map(expression),
          };
          break;
        }
        case "member":
          mapped = { ...node, object: expression(node.object) };
          break;
        case "index":
          mapped = {
            ...node,
            object: expression(node.object),
            index: expression(node.index),
          };
          break;
      }
      const callback = rewrite.expression;
      const result = callback?.(mapped, node) ?? mapped;
      return rewrite.hashes ? { ...result, nodeHash: nextHash++ } : result;
    } finally {
      depth--;
    }
  }
  function statement(node: Statement): Statement {
    enter();
    try {
      const descend = rewrite.descend;
      if (descend !== undefined && !descend(node)) {
        const callback = rewrite.statement;
        const result = callback?.(node, node) ?? node;
        return rewrite.hashes ? { ...result, nodeHash: nextHash++ } : result;
      }
      let mapped: Statement = node;
      switch (node.kind) {
        case "class":
          mapped = { ...node, definition: classDefinition(node.definition) };
          break;
        case "try": {
          const handler = node.handler;
          const finalizer = node.finalizer;
          const catchBinding =
            handler === undefined ? undefined : handler.binding;
          mapped = {
            ...node,
            body: block(node.body),
            handler:
              handler === undefined
                ? undefined
                : {
                    ...handler,
                    binding:
                      catchBinding === undefined
                        ? undefined
                        : variableBinding(catchBinding),
                    body: block(handler.body),
                  },
            finalizer: finalizer === undefined ? undefined : block(finalizer),
          };
          break;
        }
        case "block":
          mapped = { ...node, statements: node.statements.map(statement) };
          break;
        case "variable":
          mapped = {
            ...node,
            declarations: node.declarations.map(variableBinding),
          };
          break;
        case "export-default":
          mapped = { ...node, value: expression(node.value) };
          break;
        case "function":
          mapped = {
            ...node,
            ...generics(node),
            parameters: node.parameters.map(parameter),
            returnType:
              node.returnType === undefined ? undefined : type(node.returnType),
            ...(node.receiver === undefined
              ? {}
              : { receiver: type(node.receiver) }),
            body: statement(node.body),
          };
          break;
        case "if":
          mapped = {
            ...node,
            test: expression(node.test),
            consequent: statement(node.consequent),
            alternate:
              node.alternate === undefined
                ? undefined
                : statement(node.alternate),
          };
          break;
        case "label":
          mapped = { ...node, body: statement(node.body) };
          break;
        case "with":
          mapped = {
            ...node,
            object: expression(node.object),
            body: statement(node.body),
          };
          break;
        case "do-while":
        case "while":
          mapped = {
            ...node,
            test: expression(node.test),
            body: statement(node.body),
          };
          break;
        case "for-of-assignment":
        case "for-in-assignment":
          mapped = {
            ...node,
            target: expression(node.target),
            iterable: expression(node.iterable),
            body: statement(node.body),
          };
          break;
        case "for-in":
        case "for-of": {
          const loopBinding = node.binding;
          mapped = {
            ...node,
            binding: variableBinding(loopBinding),
            iterable: expression(node.iterable),
            body: statement(node.body),
          };
          break;
        }
        case "for":
          mapped = {
            ...node,
            initializer:
              node.initializer === undefined
                ? undefined
                : statement(node.initializer),
            test: node.test === undefined ? undefined : expression(node.test),
            update:
              node.update === undefined ? undefined : expression(node.update),
            body: statement(node.body),
          };
          break;
        case "switch":
          mapped = {
            ...node,
            expression: expression(node.expression),
            clauses: node.clauses.map((c) => ({
              ...c,
              test: c.test === undefined ? undefined : expression(c.test),
              statements: c.statements.map(statement),
            })),
          };
          break;
        case "return":
          mapped = {
            ...node,
            expression:
              node.expression === undefined
                ? undefined
                : expression(node.expression),
          };
          break;
        case "throw":
        case "expression":
          mapped = { ...node, expression: expression(node.expression) };
          break;
        case "interface":
          if (rewrite.type !== undefined || rewrite.hashes)
            mapped = {
              ...node,
              ...generics(node),
              ...(node.indexSignatures === undefined
                ? {}
                : {
                    indexSignatures: node.indexSignatures.map(indexSignature),
                  }),
              ...(node.call === undefined ? {} : { call: type(node.call) }),
              ...(node.construct === undefined
                ? {}
                : { construct: type(node.construct) }),
              properties: node.properties.map((p) => ({
                ...p,
                type: type(p.type),
              })),
              ...(node.bases === undefined
                ? {}
                : { bases: node.bases.map(type) }),
            };
          break;
        case "type-alias":
          if (rewrite.type !== undefined || rewrite.hashes)
            mapped = { ...node, ...generics(node), type: type(node.type) };
          break;
        case "namespace":
          mapped = { ...node, body: node.body.map(statement) };
          break;
        case "import-equals":
        case "export":
        case "import":
        case "break":
        case "continue":
        case "debugger":
        case "empty":
          break;
      }
      const callback = rewrite.statement;
      const result = callback?.(mapped, node) ?? mapped;
      return rewrite.hashes ? { ...result, nodeHash: nextHash++ } : result;
    } finally {
      depth--;
    }
  }
  const statements = module.statements.map(statement);
  const imports: ImportDeclaration[] = [];
  for (const s of statements) {
    if (s === undefined) throw "missing rewritten statement";
    if (s.kind === "import") imports.push(s.declaration);
    else if (s.kind === "export") {
      const source = s.declaration.source;
      if (source !== undefined) imports.push(source);
    }
  }
  return { ...module, statements, imports };
}
