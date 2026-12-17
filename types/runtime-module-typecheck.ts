import module, {
  builtinModules,
  enableCompileCache,
  findSourceMap,
  flushCompileCache,
  getCompileCacheDir,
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
const found: SourceMap | undefined = findSourceMap("source.ts");
const cacheStatus: number = enableCompileCache({
  directory: "/tmp/cache",
  portable: true,
}).status;
const cacheDir: string | undefined = getCompileCacheDir();
flushCompileCache();
module.setSourceMapsSupport(true, { generatedCode: true });
void [
  location,
  found,
  cacheStatus,
  cacheDir,
  format,
  module.getSourceMapsSupport(),
  module.findSourceMap("source.ts"),
  module.enableCompileCache("/tmp/cache"),
  module.getCompileCacheDir(),
  module.flushCompileCache(),
  module.createRequire("/index.js"),
  module.findPackageJSON("./index.js"),
];
// @ts-expect-error hooks return synchronously
registerHooks({ resolve: async (specifier) => ({ url: specifier }) });
// @ts-expect-error Node module names are strings
isBuiltin(42);
