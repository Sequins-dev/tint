import {
  parseJSONText,
  type JSONNode,
} from "@tint/foundation/text/json-syntax";
import { readFile, type FileHost } from "@tint/platform/files/service";
import { createSourceTextView, type SourceTextView } from "@tint/source/text";
import { bindJavaScriptModule } from "@tint/typescript/binding";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  literalPropertyName,
  parseModule,
  parseScript,
  rewriteModule,
  visitModule,
  type Expression,
  type ImportDeclaration,
  type Module,
  type ObjectProperty,
  type Statement,
  type VariableBinding,
} from "@tint/typescript/syntax";

/**
 * Isolated CommonJS compatibility layer (automatic for entry builds; zero
 * overhead for pure ESM/TypeScript graphs).
 *
 * Design invariant: CJS support lives entirely at the source-loading edge.
 * Every CommonJS (or JSON) file is wrapped into standard general-path ESM
 * `SourceModule`s backed by a single generated `$cjs:runtime` module:
 *   - `$cjs-factory:<id>`: holds the wrapped `(exports, require, module,
 *     __filename, __dirname)` function parsed under Script grammar so sloppy
 *     mode, top-level `return`, `this === exports`, and `arguments` work
 *     without touching the core compiler, linker, IR, or `js-runtime`.
 *   - `<id>` (public ESM facade): synchronously triggers lazy CJS evaluation
 *     when imported from ESM or executed as the program entrypoint, publishing
 *     `default` and statically scanned named exports.
 *
 * Legacy Node globals (`Buffer`, `process`, `global`, `setImmediate`,
 * `clearImmediate`) are detected per CJS file as free identifiers and injected
 * into that file's outer factory scope — never installed on `globalThis` — so
 * ESM and TypeScript modules in the same build remain completely untainted.
 */

export const cjsRuntimeModuleId = "$cjs:runtime";
export const cjsGlobalModuleId = "$cjs:global";
export const cjsFactoryPrefix = "$cjs-factory:";

export type DetectedModuleFormat = "module" | "commonjs" | "json";

export interface CommonJsRequireEdge {
  readonly specifier: string;
  readonly optional: boolean;
}

export interface CommonJsLegacyGlobals {
  readonly buffer: boolean;
  readonly process: boolean;
  readonly setImmediate: boolean;
  readonly clearImmediate: boolean;
  readonly global: boolean;
}

export interface ParsedCommonJsModule {
  readonly factory: Expression & { readonly kind: "function-expression" };
  readonly wrappedLength: number;
  readonly headerLength: number;
  readonly requires: readonly CommonJsRequireEdge[];
  readonly dynamicImports: readonly string[];
  readonly exportNames: readonly string[];
  readonly reexportSpecifiers: readonly string[];
  readonly legacyGlobals: CommonJsLegacyGlobals;
}

export interface CommonJsDependencyBinding {
  readonly specifier: string;
  readonly targetId: string;
  readonly kind: "cjs" | "esm" | "builtin";
  readonly importSpecifier: string;
  readonly resolvedDisplay: string;
}

export interface CommonJsLegacyTargets {
  readonly bufferTarget?: string;
  readonly processTarget?: string;
  readonly timersTarget?: string;
}

const maxManifestBytes = 1048576;
const cjsWrapperHead =
  "(function(exports, require, module, __filename, __dirname) {\n";
const cjsWrapperTail = "\n})";

const reservedExportNames: readonly string[] = [
  "default",
  "__esModule",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  "await",
];

function quoteJsString(value: string): string {
  let out = '"';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 34) out += '\\"';
    else if (code === 92) out += "\\\\";
    else if (code === 10) out += "\\n";
    else if (code === 13) out += "\\r";
    else if (code === 9) out += "\\t";
    else if (code === 0x2028) out += "\\u2028";
    else if (code === 0x2029) out += "\\u2029";
    else if (code < 32) {
      const hex = code.toString(16);
      out += "\\u" + "0000".slice(hex.length) + hex;
    } else {
      out += value.charAt(index);
    }
  }
  return out + '"';
}

function isSimpleAsciiIdentifier(name: string): boolean {
  if (name.length === 0 || reservedExportNames.includes(name)) return false;
  const first = name.charCodeAt(0);
  const validFirst =
    (first >= 65 && first <= 90) ||
    (first >= 97 && first <= 122) ||
    first === 95 ||
    first === 36;
  if (!validFirst) return false;
  for (let index = 1; index < name.length; index++) {
    const code = name.charCodeAt(index);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 95 ||
      code === 36;
    if (!valid) return false;
  }
  return true;
}

function jsonObjectField(
  node: JSONNode | undefined,
  key: string,
): JSONNode | undefined {
  if (node === undefined || node.kind !== "object") return undefined;
  for (let index = node.entries.length - 1; index >= 0; index--) {
    const entry = node.entries[index];
    if (entry !== undefined && entry.key === key) return entry.value;
  }
  return undefined;
}

function dirnamePosix(path: string): string {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return ".";
  return slash === 0 ? "/" : path.slice(0, slash);
}

function joinPosix(base: string, relative: string): string {
  if (relative.startsWith("/")) return relative;
  if (base === "." || base.length === 0) return relative;
  return base + (base.endsWith("/") ? "" : "/") + relative;
}

/** Look up the nearest `package.json` `"type"` field walking upward from `dir`. */
export function lookupNearestPackageType(
  host: FileHost<number>,
  startDir: string,
  cache: Map<string, "module" | "commonjs" | "none">,
): "module" | "commonjs" | "none" {
  const visited: string[] = [];
  let dir = startDir;
  let resolved: "module" | "commonjs" | "none" = "none";
  for (let depth = 0; depth < 64; depth++) {
    const cached = cache.get(dir);
    if (cached !== undefined) {
      resolved = cached;
      break;
    }
    visited.push(dir);
    const manifestPath = joinPosix(dir, "package.json");
    const loaded = readFile<number>(host, manifestPath, maxManifestBytes);
    if (loaded.ok) {
      const text = new TextDecoder("utf-8").decode(loaded.value);
      const parsed = parseJSONText(text);
      const typeNode = jsonObjectField(parsed.node, "type");
      if (typeNode !== undefined && typeNode.kind === "string") {
        if (typeNode.value === "module") resolved = "module";
        else if (typeNode.value === "commonjs") resolved = "commonjs";
      }
      break;
    }
    const parent = dirnamePosix(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const seen of visited) {
    if (seen !== undefined) cache.set(seen, resolved);
  }
  return resolved;
}

function moduleContainsEsmSyntax(module: Module): boolean {
  if (module.imports.length > 0) return true;
  for (const statement of module.statements) {
    if (statement === undefined) continue;
    if (
      statement.kind === "import" ||
      statement.kind === "export" ||
      statement.kind === "export-default"
    )
      return true;
    if (
      (statement.kind === "variable" ||
        statement.kind === "function" ||
        statement.kind === "class") &&
      statement.exported
    )
      return true;
  }
  let hasImportMeta = false;
  visitModule(module, {
    expression: (node: Expression): void => {
      if (node.kind === "import-meta") hasImportMeta = true;
    },
  });
  return hasImportMeta;
}

/** Detect whether a source file should be loaded as ESM, CommonJS, or JSON. */
export function detectModuleFormat(
  host: FileHost<number>,
  filePath: string,
  sourceText: SourceTextView,
  packageTypeCache: Map<string, "module" | "commonjs" | "none">,
):
  | { readonly ok: true; readonly format: DetectedModuleFormat }
  | { readonly ok: false; readonly error: string } {
  if (filePath.endsWith(".cts")) {
    return {
      ok: false,
      error:
        "TypeScript CommonJS (.cts) is not supported: " +
        filePath +
        " (use ESM .ts/.mts or JavaScript .cjs/.js)",
    };
  }
  if (filePath.endsWith(".cjs")) return { ok: true, format: "commonjs" };
  if (filePath.endsWith(".json")) return { ok: true, format: "json" };
  if (
    filePath.endsWith(".mjs") ||
    filePath.endsWith(".mts") ||
    filePath.endsWith(".ts")
  )
    return { ok: true, format: "module" };

  if (filePath.endsWith(".js")) {
    const pkgType = lookupNearestPackageType(
      host,
      dirnamePosix(filePath),
      packageTypeCache,
    );
    if (pkgType === "module") return { ok: true, format: "module" };
    if (pkgType === "commonjs") return { ok: true, format: "commonjs" };
    // No explicit `"type"` in nearest package.json: follow Node's module syntax
    // detection so ESM `.js` files stay ESM while legacy CJS `.js` files run as CJS.
    const parsed = parseModule(sourceText, "javascript");
    if (parsed.ok && moduleContainsEsmSyntax(parsed.value))
      return { ok: true, format: "module" };
    return { ok: true, format: "commonjs" };
  }

  return { ok: true, format: "module" };
}

/** Replace a leading `#!...` shebang with `//...` of identical UTF-16 length so
 * line and column offsets remain exact inside the wrapper function. */
function sanitizeShebang(text: string): string {
  if (!text.startsWith("#!")) return text;
  return "//" + text.slice(2);
}

function staticStringArgument(
  expr: Expression | undefined,
): string | undefined {
  if (expr === undefined) return undefined;
  let current = expr;
  while (current.kind === "group") current = current.expression;
  if (current.kind === "string") return current.value;
  if (
    current.kind === "template-expression" &&
    current.substitutions.length === 0 &&
    current.parts.length === 1
  ) {
    return current.parts[0];
  }
  return undefined;
}

function staticRequireCallSpecifier(expr: Expression): string | undefined {
  let current = expr;
  while (current.kind === "group") current = current.expression;
  if (current.kind !== "call") return undefined;
  let callee = current.callee;
  while (callee.kind === "group") callee = callee.expression;
  if (callee.kind === "identifier" && callee.name === "require") {
    return staticStringArgument(current.arguments[0]);
  }
  return undefined;
}

function isExportsTarget(expr: Expression): boolean {
  let current = expr;
  while (current.kind === "group") current = current.expression;
  if (current.kind === "identifier" && current.name === "exports") return true;
  if (
    current.kind === "member" &&
    !current.optional &&
    current.property === "exports"
  ) {
    let base = current.object;
    while (base.kind === "group") base = base.expression;
    return base.kind === "identifier" && base.name === "module";
  }
  return false;
}

function isObjectStaticMethod(expr: Expression, method: string): boolean {
  let current = expr;
  while (current.kind === "group") current = current.expression;
  if (
    current.kind !== "member" ||
    current.optional ||
    current.property !== method
  )
    return false;
  let base = current.object;
  while (base.kind === "group") base = base.expression;
  return base.kind === "identifier" && base.name === "Object";
}

function collectObjectLiteralKeys(expr: Expression, names: Set<string>): void {
  let current = expr;
  while (current.kind === "group") current = current.expression;
  if (current.kind !== "object") return;
  for (const prop of current.properties) {
    if (prop === undefined || prop.kind === "spread") continue;
    if (prop.computed !== true && isSimpleAsciiIdentifier(prop.name)) {
      names.add(prop.name);
    } else if (prop.computed === true && prop.keyExpression !== undefined) {
      const key = literalPropertyName(prop.keyExpression);
      if (key !== undefined && isSimpleAsciiIdentifier(key)) names.add(key);
    }
  }
}

/** Collect static `require("...")` / `require.resolve("...")` specifiers (tracking
 * whether each call occurs inside a `try` block), static `import("...")`, and
 * statically detectable CJS named exports and re-exports. */
function analyzeCommonJsModule(wrappedModule: Module): {
  readonly requires: readonly CommonJsRequireEdge[];
  readonly dynamicImports: readonly string[];
  readonly exportNames: readonly string[];
  readonly reexportSpecifiers: readonly string[];
} {
  const tryBodySpans: { readonly start: number; readonly end: number }[] = [];
  visitModule(wrappedModule, {
    statement: (stmt: Statement): void => {
      if (stmt.kind === "try") {
        tryBodySpans.push({ start: stmt.body.start, end: stmt.body.end });
      }
    },
  });

  function isInsideTry(start: number, end: number): boolean {
    for (const span of tryBodySpans) {
      if (span !== undefined && start >= span.start && end <= span.end)
        return true;
    }
    return false;
  }

  const requireMap = new Map<string, boolean>();
  const requireOrder: string[] = [];
  const dynamicImports: string[] = [];
  const exportNameSet = new Set<string>();
  const reexportSpecifiers: string[] = [];

  function recordRequire(specifier: string, inTry: boolean): void {
    const existing = requireMap.get(specifier);
    if (existing === undefined) {
      requireOrder.push(specifier);
      requireMap.set(specifier, inTry);
    } else if (!inTry && existing) {
      // If any call site is unconditional, treat it as required.
      requireMap.set(specifier, false);
    }
  }

  visitModule(wrappedModule, {
    expression: (node: Expression): void => {
      if (node.kind === "call") {
        const inTry = isInsideTry(node.start, node.end);
        let callee = node.callee;
        while (callee.kind === "group") callee = callee.expression;
        if (callee.kind === "identifier" && callee.name === "require") {
          const spec = staticStringArgument(node.arguments[0]);
          if (spec !== undefined) recordRequire(spec, inTry);
        } else if (
          callee.kind === "member" &&
          !callee.optional &&
          callee.property === "resolve"
        ) {
          let obj = callee.object;
          while (obj.kind === "group") obj = obj.expression;
          if (obj.kind === "identifier" && obj.name === "require") {
            const spec = staticStringArgument(node.arguments[0]);
            if (spec !== undefined) recordRequire(spec, inTry);
          }
        } else if (
          isObjectStaticMethod(callee, "defineProperty") &&
          node.arguments.length >= 2
        ) {
          const target = node.arguments[0];
          const key = staticStringArgument(node.arguments[1]);
          if (
            target !== undefined &&
            isExportsTarget(target) &&
            key !== undefined &&
            isSimpleAsciiIdentifier(key)
          ) {
            exportNameSet.add(key);
          }
        } else if (
          isObjectStaticMethod(callee, "assign") &&
          node.arguments.length >= 2
        ) {
          const target = node.arguments[0];
          if (target !== undefined && isExportsTarget(target)) {
            for (let index = 1; index < node.arguments.length; index++) {
              const source = node.arguments[index];
              if (source === undefined) continue;
              collectObjectLiteralKeys(source, exportNameSet);
              const reexport = staticRequireCallSpecifier(source);
              if (
                reexport !== undefined &&
                !reexportSpecifiers.includes(reexport)
              )
                reexportSpecifiers.push(reexport);
            }
          }
        }
      } else if (node.kind === "assignment") {
        let target = node.target;
        while (target.kind === "group") target = target.expression;
        if (isExportsTarget(target)) {
          collectObjectLiteralKeys(node.value, exportNameSet);
          const reexport = staticRequireCallSpecifier(node.value);
          if (reexport !== undefined && !reexportSpecifiers.includes(reexport))
            reexportSpecifiers.push(reexport);
        } else if (
          target.kind === "member" &&
          !target.optional &&
          isExportsTarget(target.object) &&
          isSimpleAsciiIdentifier(target.property)
        ) {
          exportNameSet.add(target.property);
        } else if (
          target.kind === "index" &&
          !target.optional &&
          isExportsTarget(target.object)
        ) {
          const key = literalPropertyName(target.index);
          if (key !== undefined && isSimpleAsciiIdentifier(key))
            exportNameSet.add(key);
        }
      } else if (node.kind === "import-call") {
        const spec = staticStringArgument(node.specifier);
        if (spec !== undefined && !dynamicImports.includes(spec))
          dynamicImports.push(spec);
      }
    },
  });

  const requires: CommonJsRequireEdge[] = [];
  for (const spec of requireOrder) {
    if (spec !== undefined) {
      requires.push({
        specifier: spec,
        optional: requireMap.get(spec) === true,
      });
    }
  }
  const exportNames: string[] = [];
  for (const name of exportNameSet) exportNames.push(name);
  exportNames.sort();

  return { requires, dynamicImports, exportNames, reexportSpecifiers };
}

/** Detect which legacy Node globals are referenced as free identifiers in the
 * wrapped CJS function, so only used bindings are injected into its outer scope. */
function detectLegacyGlobals(wrappedModule: Module): CommonJsLegacyGlobals {
  const bound = bindJavaScriptModule(wrappedModule);
  if (!bound.ok) {
    return {
      buffer: true,
      process: true,
      setImmediate: true,
      clearImmediate: true,
      global: true,
    };
  }
  let buffer = false;
  let processGlobal = false;
  let setImmediateGlobal = false;
  let clearImmediateGlobal = false;
  let globalRef = false;
  let hasDynamicLookup = bound.value.containsWith;
  const globalRefStarts = new Set<number>();

  for (const ref of bound.value.references) {
    if (ref === undefined) continue;
    const name = ref.global;
    if (name === undefined) continue;
    if (name === "Buffer") buffer = true;
    else if (name === "process") processGlobal = true;
    else if (name === "setImmediate") setImmediateGlobal = true;
    else if (name === "clearImmediate") clearImmediateGlobal = true;
    else if (name === "global") {
      globalRef = true;
      globalRefStarts.add(ref.node.start);
    } else if (name === "eval") {
      hasDynamicLookup = true;
    }
  }

  // If `global` is referenced, inspect whether it only reads/writes known literal
  // properties or is used in identity/typeof checks (rather than escaping or
  // being dynamically indexed).
  if (globalRef && globalRefStarts.size > 0) {
    visitModule(wrappedModule, {
      expression: (node: Expression): void => {
        if (node.kind === "member") {
          let obj = node.object;
          while (obj.kind === "group") obj = obj.expression;
          if (globalRefStarts.has(obj.start)) {
            globalRefStarts.delete(obj.start);
            if (node.property === "Buffer") buffer = true;
            else if (node.property === "process") processGlobal = true;
            else if (node.property === "setImmediate")
              setImmediateGlobal = true;
            else if (node.property === "clearImmediate")
              clearImmediateGlobal = true;
          }
        } else if (node.kind === "index") {
          let obj = node.object;
          while (obj.kind === "group") obj = obj.expression;
          if (globalRefStarts.has(obj.start)) {
            const key = literalPropertyName(node.index);
            if (key !== undefined) {
              globalRefStarts.delete(obj.start);
              if (key === "Buffer") buffer = true;
              else if (key === "process") processGlobal = true;
              else if (key === "setImmediate") setImmediateGlobal = true;
              else if (key === "clearImmediate") clearImmediateGlobal = true;
            }
          }
        } else if (
          node.kind === "binary" &&
          (node.operator === "===" ||
            node.operator === "!==" ||
            node.operator === "==" ||
            node.operator === "!=")
        ) {
          let left = node.left;
          while (left.kind === "group") left = left.expression;
          let right = node.right;
          while (right.kind === "group") right = right.expression;
          if (globalRefStarts.has(left.start))
            globalRefStarts.delete(left.start);
          if (globalRefStarts.has(right.start))
            globalRefStarts.delete(right.start);
        } else if (node.kind === "unary" && node.operator === "typeof") {
          let operand = node.operand;
          while (operand.kind === "group") operand = operand.expression;
          if (globalRefStarts.has(operand.start))
            globalRefStarts.delete(operand.start);
        }
      },
    });
    if (globalRefStarts.size > 0) hasDynamicLookup = true;
  }

  if (hasDynamicLookup) {
    return {
      buffer: true,
      process: true,
      setImmediate: true,
      clearImmediate: true,
      global: true,
    };
  }
  return {
    buffer,
    process: processGlobal,
    setImmediate: setImmediateGlobal,
    clearImmediate: clearImmediateGlobal,
    global: globalRef,
  };
}

/** Parse a CommonJS file as a wrapped Script function while preserving sloppy vs
 * strict semantics and extracting static `require()` edges, exports, and free
 * legacy global usage. */
export function parseCommonJsSource(
  rawText: string,
):
  | { readonly ok: true; readonly value: ParsedCommonJsModule }
  | { readonly ok: false; readonly error: string } {
  const sanitized = sanitizeShebang(rawText);
  const wrappedText = cjsWrapperHead + sanitized + cjsWrapperTail;
  const parsed = parseScript(createSourceTextView(wrappedText));
  if (!parsed.ok) return { ok: false, error: parsed.error.message };

  const statement = parsed.value.statements[0];
  let expr: Expression | undefined =
    statement?.kind === "expression" ? statement.expression : undefined;
  while (expr?.kind === "group") expr = expr.expression;
  if (
    parsed.value.statements.length !== 1 ||
    expr?.kind !== "function-expression" ||
    expr.start !== 1 ||
    expr.end !== wrappedText.length - 1
  ) {
    return {
      ok: false,
      error: "CommonJS module syntax escapes its wrapper boundary",
    };
  }

  const factory: Expression & { readonly kind: "function-expression" } = {
    kind: "function-expression",
    async: false,
    generator: false,
    strict: expr.strict ?? false,
    parameters: expr.parameters,
    returnType: undefined,
    body: expr.body,
    start: expr.start,
    end: expr.end,
  };
  const analyzed = analyzeCommonJsModule(parsed.value);
  const legacyGlobals = detectLegacyGlobals(parsed.value);

  return {
    ok: true,
    value: {
      factory,
      wrappedLength: wrappedText.length,
      headerLength: cjsWrapperHead.length,
      requires: analyzed.requires,
      dynamicImports: analyzed.dynamicImports,
      exportNames: analyzed.exportNames,
      reexportSpecifiers: analyzed.reexportSpecifiers,
      legacyGlobals,
    },
  };
}

/** Shift every span in the compiler-generated shell module past the user CJS
 * body's span range (`wrappedLength + 1`) so shell nodes and spliced CJS body
 * nodes never share a `.start` offset in downstream binding/lowering tables. */
function shiftShellExpression(node: Expression, offset: number): Expression {
  const start = node.start + offset;
  const end = node.end + offset;
  switch (node.kind) {
    case "identifier":
      return { kind: "identifier", name: node.name, start, end };
    case "string":
      return {
        kind: "string",
        value: node.value,
        ...(node.template === undefined ? {} : { template: node.template }),
        start,
        end,
      };
    case "call": {
      const args: Expression[] = [];
      for (const arg of node.arguments) {
        if (arg !== undefined) args.push(shiftShellExpression(arg, offset));
      }
      return {
        kind: "call",
        callee: shiftShellExpression(node.callee, offset),
        arguments: args,
        start,
        end,
      };
    }
    case "object": {
      const props: ObjectProperty[] = [];
      for (const prop of node.properties) {
        if (prop === undefined) continue;
        if (prop.kind === "spread") {
          props.push({
            kind: "spread",
            value: shiftShellExpression(prop.value, offset),
            start: prop.start + offset,
            end: prop.end + offset,
          });
        } else {
          props.push({
            name: prop.name,
            shorthand: prop.shorthand,
            value: shiftShellExpression(prop.value, offset),
            ...(prop.computed === undefined ? {} : { computed: prop.computed }),
            ...(prop.keyExpression === undefined
              ? {}
              : {
                  keyExpression: shiftShellExpression(
                    prop.keyExpression,
                    offset,
                  ),
                }),
            start: prop.start + offset,
            end: prop.end + offset,
          });
        }
      }
      return { kind: "object", properties: props, start, end };
    }
    case "arrow": {
      const body = node.body;
      return {
        kind: "arrow",
        parameters: node.parameters,
        returnType: undefined,
        body:
          body.kind === "block"
            ? {
                kind: "block",
                statements: body.statements,
                start: body.start + offset,
                end: body.end + offset,
              }
            : shiftShellExpression(body, offset),
        start,
        end,
      };
    }
    case "group":
      return {
        kind: "group",
        expression: shiftShellExpression(node.expression, offset),
        start,
        end,
      };
    case "binary":
      return {
        kind: "binary",
        operator: node.operator,
        left: shiftShellExpression(node.left, offset),
        right: shiftShellExpression(node.right, offset),
        start,
        end,
      };
    case "conditional":
      return {
        kind: "conditional",
        test: shiftShellExpression(node.test, offset),
        consequent: shiftShellExpression(node.consequent, offset),
        alternate: shiftShellExpression(node.alternate, offset),
        start,
        end,
      };
    case "member":
      return {
        kind: "member",
        object: shiftShellExpression(node.object, offset),
        property: node.property,
        start,
        end,
      };
    case "index":
      return {
        kind: "index",
        object: shiftShellExpression(node.object, offset),
        index: shiftShellExpression(node.index, offset),
        start,
        end,
      };
    default:
      return node;
  }
}

function shiftShellImport(
  imp: ImportDeclaration,
  offset: number,
): ImportDeclaration {
  return {
    specifier: imp.specifier,
    specifierSpan: {
      start: imp.specifierSpan.start + offset,
      end: imp.specifierSpan.end + offset,
    },
    typeOnly: imp.typeOnly,
    bindings: imp.bindings,
    start: imp.start + offset,
    end: imp.end + offset,
  };
}

function shiftShellModule(module: Module, offset: number): Module {
  const imports: ImportDeclaration[] = [];
  for (const imp of module.imports) {
    if (imp !== undefined) imports.push(shiftShellImport(imp, offset));
  }
  const statements: Statement[] = [];
  for (const stmt of module.statements) {
    if (stmt === undefined) continue;
    const start = stmt.start + offset;
    const end = stmt.end + offset;
    if (stmt.kind === "import") {
      statements.push({
        kind: "import",
        declaration: shiftShellImport(stmt.declaration, offset),
        start,
        end,
      });
    } else if (stmt.kind === "variable") {
      const declarations: VariableBinding[] = [];
      for (const decl of stmt.declarations) {
        if (decl === undefined) continue;
        if (decl.kind !== "object-binding" && decl.kind !== "array-binding") {
          declarations.push({
            name: decl.name,
            type: undefined,
            initializer:
              decl.initializer === undefined
                ? undefined
                : shiftShellExpression(decl.initializer, offset),
            start: decl.start + offset,
            end: decl.end + offset,
          });
        } else {
          declarations.push(decl);
        }
      }
      statements.push({
        kind: "variable",
        mode: stmt.mode,
        exported: stmt.exported,
        declarations,
        start,
        end,
      });
    } else if (stmt.kind === "expression") {
      statements.push({
        kind: "expression",
        expression: shiftShellExpression(stmt.expression, offset),
        start,
        end,
      });
    } else {
      statements.push(stmt);
    }
  }
  return {
    ...(module.strict === undefined ? {} : { strict: module.strict }),
    imports,
    statements,
    start: module.start + offset,
    end: module.end + offset,
  };
}

/** Build the `$cjs-factory:<id>` ESM module containing the wrapped CJS function,
 * per-file outer-scope legacy global bindings, and lazy factory registration. */
export function buildCommonJsFactoryModule(
  moduleId: string,
  parsedCjs: ParsedCommonJsModule,
  bindings: readonly CommonJsDependencyBinding[],
  sourcePosition: (
    offset: number,
  ) => { readonly line: number; readonly column: number } | undefined,
  legacyTargets: CommonJsLegacyTargets,
  dynamicImportDependencies?: ReadonlyMap<string, string>,
): SourceModule {
  const factoryId = cjsFactoryPrefix + moduleId;
  const dirname = dirnamePosix(moduleId);
  const dependencies = new Map<string, string>();
  dependencies.set(cjsRuntimeModuleId, cjsRuntimeModuleId);
  if (dynamicImportDependencies !== undefined) {
    for (const [spec, target] of dynamicImportDependencies) {
      dependencies.set(spec, target);
    }
  }

  let header =
    "import { register as __tint_cjs_register } from " +
    quoteJsString(cjsRuntimeModuleId) +
    ";\n";
  let outerLocals = "";
  const globalFallbacks: string[] = [];

  if (parsedCjs.legacyGlobals.global) {
    header +=
      "import { globalObject as __tint_cjs_global, registerGlobals as __tint_cjs_registerGlobals } from " +
      quoteJsString(cjsGlobalModuleId) +
      ";\n";
    dependencies.set(cjsGlobalModuleId, cjsGlobalModuleId);
  }
  const bufferTarget = legacyTargets.bufferTarget;
  const processTarget = legacyTargets.processTarget;
  const timersTarget = legacyTargets.timersTarget;
  if (parsedCjs.legacyGlobals.buffer && bufferTarget !== undefined) {
    header += 'import { Buffer as __tint_cjs_Buffer } from "node:buffer";\n';
    dependencies.set("node:buffer", bufferTarget);
    outerLocals += "let Buffer = __tint_cjs_Buffer;\n";
    globalFallbacks.push("Buffer: __tint_cjs_Buffer");
  }
  if (parsedCjs.legacyGlobals.process && processTarget !== undefined) {
    header += 'import __tint_cjs_process from "node:process";\n';
    dependencies.set("node:process", processTarget);
    outerLocals += "let process = __tint_cjs_process;\n";
    globalFallbacks.push("process: __tint_cjs_process");
  }
  if (
    (parsedCjs.legacyGlobals.setImmediate ||
      parsedCjs.legacyGlobals.clearImmediate) &&
    timersTarget !== undefined
  ) {
    const names: string[] = [];
    if (parsedCjs.legacyGlobals.setImmediate) {
      names.push("setImmediate as __tint_cjs_setImmediate");
      outerLocals += "let setImmediate = __tint_cjs_setImmediate;\n";
      globalFallbacks.push("setImmediate: __tint_cjs_setImmediate");
    }
    if (parsedCjs.legacyGlobals.clearImmediate) {
      names.push("clearImmediate as __tint_cjs_clearImmediate");
      outerLocals += "let clearImmediate = __tint_cjs_clearImmediate;\n";
      globalFallbacks.push("clearImmediate: __tint_cjs_clearImmediate");
    }
    header += "import { " + names.join(", ") + ' } from "node:timers";\n';
    dependencies.set("node:timers", timersTarget);
  }
  if (parsedCjs.legacyGlobals.global) {
    if (globalFallbacks.length > 0) {
      outerLocals +=
        "__tint_cjs_registerGlobals({ " + globalFallbacks.join(", ") + " });\n";
    }
    outerLocals += "let global = __tint_cjs_global;\n";
  }

  const cjsMapEntries: string[] = [];
  const esmMapEntries: string[] = [];
  const resolveMapEntries: string[] = [];
  const seenFactoryImports = new Set<string>();
  const esmAliasByTarget = new Map<string, string>();
  let esmCounter = 0;

  for (const binding of bindings) {
    if (binding === undefined) continue;
    resolveMapEntries.push(
      quoteJsString(binding.specifier) +
        ": " +
        quoteJsString(binding.resolvedDisplay),
    );
    if (binding.kind === "cjs") {
      const targetFactoryId = cjsFactoryPrefix + binding.targetId;
      if (!seenFactoryImports.has(targetFactoryId)) {
        seenFactoryImports.add(targetFactoryId);
        header += "import " + quoteJsString(targetFactoryId) + ";\n";
        dependencies.set(targetFactoryId, targetFactoryId);
      }
      cjsMapEntries.push(
        quoteJsString(binding.specifier) +
          ": " +
          quoteJsString(binding.targetId),
      );
    } else {
      let alias = esmAliasByTarget.get(binding.targetId);
      if (alias === undefined) {
        alias = "__tint_cjs_esm_" + String(esmCounter++);
        esmAliasByTarget.set(binding.targetId, alias);
        header +=
          "import * as " +
          alias +
          " from " +
          quoteJsString(binding.importSpecifier) +
          ";\n";
        dependencies.set(binding.importSpecifier, binding.targetId);
      }
      const getter =
        binding.kind === "builtin"
          ? '() => ("default" in ' +
            alias +
            " ? " +
            alias +
            ".default : " +
            alias +
            ")"
          : '() => ("module.exports" in ' +
            alias +
            " ? " +
            alias +
            '["module.exports"] : ' +
            alias +
            ")";
      esmMapEntries.push(quoteJsString(binding.specifier) + ": " + getter);
    }
  }

  const shellText =
    header +
    outerLocals +
    "const __tint_cjs_factory = __TINT_CJS_FACTORY_PLACEHOLDER__;\n" +
    "__tint_cjs_register(" +
    quoteJsString(moduleId) +
    ", " +
    quoteJsString(dirname) +
    ", __tint_cjs_factory, { " +
    cjsMapEntries.join(", ") +
    " }, { " +
    esmMapEntries.join(", ") +
    " }, { " +
    resolveMapEntries.join(", ") +
    " });\n";

  const parsedShell = parseModule(
    createSourceTextView(shellText),
    "javascript",
  );
  if (!parsedShell.ok)
    throw "CJS_FACTORY_SHELL_INVARIANT: " + parsedShell.error.message;

  const shiftedShell = shiftShellModule(
    parsedShell.value,
    parsedCjs.wrappedLength + 1,
  );
  const spliced = rewriteModule(shiftedShell, {
    expression: (mapped) => {
      if (
        mapped.kind === "identifier" &&
        mapped.name === "__TINT_CJS_FACTORY_PLACEHOLDER__"
      ) {
        return parsedCjs.factory;
      }
      return mapped;
    },
  });

  return {
    id: factoryId,
    module: spliced,
    dependencies,
    sourcePosition: (offset: number) => {
      if (offset < parsedCjs.headerLength || offset >= parsedCjs.wrappedLength)
        return undefined;
      return sourcePosition(offset - parsedCjs.headerLength);
    },
  };
}

/** Build the `$cjs-factory:<id>` module for a `.json` file required by CJS. */
export function buildJsonCommonJsFactoryModule(
  moduleId: string,
  jsonText: string,
): SourceModule {
  const factoryId = cjsFactoryPrefix + moduleId;
  const dirname = dirnamePosix(moduleId);
  const dependencies = new Map<string, string>();
  dependencies.set(cjsRuntimeModuleId, cjsRuntimeModuleId);
  const code =
    "import { register as __tint_cjs_register } from " +
    quoteJsString(cjsRuntimeModuleId) +
    ";\n" +
    "__tint_cjs_register(" +
    quoteJsString(moduleId) +
    ", " +
    quoteJsString(dirname) +
    ", function(exports, require, module) { module.exports = JSON.parse(" +
    quoteJsString(jsonText) +
    "); }, {}, {}, {});\n";
  const parsed = parseModule(createSourceTextView(code), "javascript");
  if (!parsed.ok) throw "CJS_JSON_FACTORY_INVARIANT: " + parsed.error.message;
  return {
    id: factoryId,
    module: parsed.value,
    dependencies,
  };
}

/** Build the public ESM facade module `<id>` for a CJS/JSON module imported by
 * ESM or executed as the entrypoint. */
export function buildCommonJsEsmFacadeModule(
  moduleId: string,
  exportNames: readonly string[],
  isEntry: boolean,
): SourceModule {
  const factoryId = cjsFactoryPrefix + moduleId;
  const dependencies = new Map<string, string>();
  dependencies.set(cjsRuntimeModuleId, cjsRuntimeModuleId);
  dependencies.set(factoryId, factoryId);

  let code =
    "import { load as __tint_cjs_load } from " +
    quoteJsString(cjsRuntimeModuleId) +
    ";\n" +
    "import " +
    quoteJsString(factoryId) +
    ";\n" +
    "const __tint_cjs_exports = __tint_cjs_load(" +
    quoteJsString(moduleId) +
    ", " +
    (isEntry ? "true" : "false") +
    ");\n" +
    "export default __tint_cjs_exports;\n";

  if (exportNames.length > 0) {
    code +=
      'const __tint_cjs_has = __tint_cjs_exports !== null && (typeof __tint_cjs_exports === "object" || typeof __tint_cjs_exports === "function");\n';
    for (const name of exportNames) {
      if (name === undefined || !isSimpleAsciiIdentifier(name)) continue;
      code +=
        "export const " +
        name +
        " = __tint_cjs_has ? __tint_cjs_exports[" +
        quoteJsString(name) +
        "] : undefined;\n";
    }
  }

  const parsed = parseModule(createSourceTextView(code), "javascript");
  if (!parsed.ok) throw "CJS_ESM_FACADE_INVARIANT: " + parsed.error.message;
  return {
    id: moduleId,
    module: parsed.value,
    dependencies,
  };
}

/** Build the `$cjs:global` Proxy helper module, injected ONLY when at least one
 * CJS module references `global`. Exposes CJS-scoped legacy globals through
 * `global.*` without adding them to `globalThis` (so ESM stays untainted). */
export function buildCommonJsGlobalModule(): SourceModule {
  const code = `
const legacyGlobals = Object.create(null);
const legacyOverrides = Object.create(null);

export function registerGlobals(map) {
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!(k in legacyGlobals)) legacyGlobals[k] = map[k];
  }
}

export const globalObject = new Proxy(globalThis, {
  get(target, prop) {
    if (prop === "global") return globalObject;
    if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(legacyOverrides, prop)) {
      return legacyOverrides[prop];
    }
    if (Reflect.has(target, prop)) {
      return Reflect.get(target, prop, target);
    }
    if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(legacyGlobals, prop)) {
      return legacyGlobals[prop];
    }
    return undefined;
  },
  set(target, prop, value) {
    if (prop === "global") return true;
    if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(legacyGlobals, prop)) {
      legacyOverrides[prop] = value;
      return true;
    }
    return Reflect.set(target, prop, value, target);
  },
  has(target, prop) {
    if (prop === "global") return true;
    if (typeof prop === "string" && (Object.prototype.hasOwnProperty.call(legacyOverrides, prop) || Object.prototype.hasOwnProperty.call(legacyGlobals, prop))) {
      return true;
    }
    return Reflect.has(target, prop);
  },
  getOwnPropertyDescriptor(target, prop) {
    const own = Reflect.getOwnPropertyDescriptor(target, prop);
    if (own !== undefined) return own;
    if (prop === "global") {
      return { value: globalObject, writable: true, enumerable: false, configurable: true };
    }
    if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(legacyOverrides, prop)) {
      return { value: legacyOverrides[prop], writable: true, enumerable: true, configurable: true };
    }
    if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(legacyGlobals, prop)) {
      return { value: legacyGlobals[prop], writable: true, enumerable: false, configurable: true };
    }
    return undefined;
  },
  deleteProperty(target, prop) {
    if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(legacyOverrides, prop)) {
      delete legacyOverrides[prop];
      return true;
    }
    return Reflect.deleteProperty(target, prop);
  },
});
`;
  const parsed = parseModule(createSourceTextView(code), "javascript");
  if (!parsed.ok) throw "CJS_GLOBAL_INVARIANT: " + parsed.error.message;
  return {
    id: cjsGlobalModuleId,
    module: parsed.value,
    dependencies: new Map<string, string>(),
  };
}

/** Build the single self-contained `$cjs:runtime` ESM module injected only when
 * the loaded graph contains at least one CommonJS or JSON module. */
export function buildCommonJsRuntimeModule(): SourceModule {
  const code = `
const entries = new Map();
const cache = Object.create(null);
const extensions = Object.create(null);
extensions[".js"] = function() {};
extensions[".cjs"] = function() {};
extensions[".json"] = function() {};
let mainModule = undefined;

function moduleNotFound(specifier, fromId) {
  const err = new Error("Cannot find module '" + specifier + "'" + (fromId ? " imported from " + fromId : ""));
  err.code = "MODULE_NOT_FOUND";
  return err;
}

function normalizePath(raw) {
  const absolute = raw.startsWith("/");
  const parts = raw.split("/");
  const stack = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
      else if (!absolute) stack.push("..");
    } else {
      stack.push(seg);
    }
  }
  const joined = stack.join("/");
  if (absolute) return "/" + joined;
  return joined.length === 0 ? "." : joined;
}

function probeRegisteredPath(base) {
  if (entries.has(base)) return base;
  const suffixes = [".js", ".json", ".cjs", "/index.js", "/index.json", "/index.cjs"];
  for (let i = 0; i < suffixes.length; i++) {
    const candidate = base + suffixes[i];
    if (entries.has(candidate)) return candidate;
  }
  return undefined;
}

export function register(id, dirname, factory, cjsDeps, esmDeps, resolveMap) {
  entries.set(id, { id, dirname, factory, cjsDeps, esmDeps, resolveMap });
}

function createRequireFor(entry, parentMod) {
  function require(specifier) {
    if (typeof specifier !== "string") {
      throw new TypeError("The \\"id\\" argument must be of type string");
    }
    if (Object.prototype.hasOwnProperty.call(entry.cjsDeps, specifier)) {
      return load(entry.cjsDeps[specifier], false, parentMod);
    }
    if (Object.prototype.hasOwnProperty.call(entry.esmDeps, specifier)) {
      return entry.esmDeps[specifier]();
    }
    if (entries.has(specifier)) {
      return load(specifier, false, parentMod);
    }
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/")) {
      const candidate = specifier.startsWith("/")
        ? normalizePath(specifier)
        : normalizePath(entry.dirname + "/" + specifier);
      const found = probeRegisteredPath(candidate);
      if (found !== undefined) return load(found, false, parentMod);
    }
    throw moduleNotFound(specifier, entry.id);
  }
  require.resolve = function resolve(specifier) {
    if (typeof specifier !== "string") {
      throw new TypeError("The \\"id\\" argument must be of type string");
    }
    if (Object.prototype.hasOwnProperty.call(entry.resolveMap, specifier)) {
      return entry.resolveMap[specifier];
    }
    if (entries.has(specifier)) return specifier;
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/")) {
      const candidate = specifier.startsWith("/")
        ? normalizePath(specifier)
        : normalizePath(entry.dirname + "/" + specifier);
      const found = probeRegisteredPath(candidate);
      if (found !== undefined) return found;
    }
    throw moduleNotFound(specifier, entry.id);
  };
  require.cache = cache;
  require.extensions = extensions;
  Object.defineProperty(require, "main", {
    get() { return mainModule; },
    enumerable: true,
    configurable: true,
  });
  return require;
}

export function load(id, isMain, parentMod) {
  if (Object.prototype.hasOwnProperty.call(cache, id)) {
    return cache[id].exports;
  }
  const entry = entries.get(id);
  if (entry === undefined) throw moduleNotFound(id, parentMod ? parentMod.id : "");
  const mod = {
    id: entry.id,
    filename: entry.id,
    path: entry.dirname,
    exports: {},
    loaded: false,
    parent: parentMod || null,
    children: [],
    paths: [],
  };
  const localRequire = createRequireFor(entry, mod);
  mod.require = localRequire;
  if (parentMod && Array.isArray(parentMod.children)) {
    parentMod.children.push(mod);
  }
  if (isMain && mainModule === undefined) {
    mainModule = mod;
  }
  cache[id] = mod;
  try {
    entry.factory.call(mod.exports, mod.exports, localRequire, mod, entry.id, entry.dirname);
    mod.loaded = true;
  } catch (err) {
    delete cache[id];
    throw err;
  }
  return mod.exports;
}
`;
  const parsed = parseModule(createSourceTextView(code), "javascript");
  if (!parsed.ok) throw "CJS_RUNTIME_INVARIANT: " + parsed.error.message;
  return {
    id: cjsRuntimeModuleId,
    module: parsed.value,
    dependencies: new Map<string, string>(),
  };
}
