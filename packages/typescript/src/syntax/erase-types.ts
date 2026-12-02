import type {
  ClassDefinition,
  ClassElement,
  ExportBinding,
  Expression,
  ImportBinding,
  Module,
  Statement,
} from "./model.ts";
import { bindingIdentifiers } from "./bindings.ts";
import { rewriteModule } from "./rewrite.ts";

/** Top-level names a module declares only as types (interfaces and type
 * aliases without a value declaration of the same name). Exports of these
 * names have no runtime binding. */
export function typeOnlyDeclarations(module: Module): Set<string> {
  const types = new Set<string>(),
    values = new Set<string>();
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
  const result = new Set<string>();
  for (const name of types) if (!values.has(name)) result.add(name);
  return result;
}

export interface TypeErasureOptions {
  /** True when the module that `specifier` resolves to exports `name` only
   * as a type. Unknown modules return false: the binding is kept. */
  readonly typeExport?: (specifier: string, name: string) => boolean;
}

/** Erases TypeScript-only syntax with verbatim module semantics, leaving a
 * JavaScript module with the same runtime semantics as TypeScript's
 * `verbatimModuleSyntax` emit and ECMAScript module evaluation: interfaces and
 * type aliases are removed, `satisfies` keeps its operand, `import type` and
 * `export type` declarations are dropped, and individual type-only import or
 * export bindings (including bindings resolved as type-only exports via
 * `options.typeExport`) are elided while preserving non-`type` module requests
 * so imported modules still execute their side effects. Annotations, type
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
  function eraseClass(definition: ClassDefinition): ClassDefinition {
    const hasAmbient = definition.elements.some(
      (element) =>
        element !== undefined &&
        element.kind !== "static-block" &&
        element.ambient !== undefined,
    );
    if (!hasAmbient && definition.abstract !== true) return definition;
    const kept: ClassElement[] = [];
    for (const element of definition.elements) {
      if (element === undefined) throw "type erasure class invariant";
      if (element.kind === "static-block" || element.ambient === undefined)
        kept.push(element);
    }
    return {
      ...definition,
      abstract: undefined,
      elements: kept,
    };
  }
  return rewriteModule(module, {
    expression: (mapped: Expression, original: Expression): Expression => {
      if (mapped.kind === "satisfies") return mapped.expression;
      if (mapped.kind === "class-expression") {
        const definition = eraseClass(mapped.definition);
        return definition === mapped.definition
          ? mapped
          : { ...mapped, definition };
      }
      return mapped;
    },
    statement: (mapped: Statement, original: Statement): Statement => {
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
}
