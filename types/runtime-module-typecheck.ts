import module, {
  builtinModules,
  isBuiltin,
  registerHooks,
  SourceMap,
} from "node:module";

const registration = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, {
      conditions: [...context.conditions, "example"],
    });
  },
  load(url, context, nextLoad) {
    return nextLoad(url, context);
  },
});
registration[Symbol.dispose]();
registration.deregister();
const format: boolean = isBuiltin(builtinModules[0] ?? "");
const map = new SourceMap({
  version: 3,
  sources: ["source.ts"],
  names: [],
  mappings: "AAAA",
});
const location: string | undefined = map.findOrigin(1, 1).fileName;
module.setSourceMapsSupport(true, { generatedCode: true });
void [location, format, module.getSourceMapsSupport()];
// @ts-expect-error hooks return synchronously
registerHooks({ resolve: async (specifier) => ({ url: specifier }) });
// @ts-expect-error Node module names are strings
isBuiltin(42);
// @ts-expect-error CommonJS loading is not available
module.createRequire;
