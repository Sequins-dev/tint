import assert from "node:assert/strict";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import type { SourceModule } from "@tint/typescript/modules/model";
import type { NativeHostBinding } from "@tint/compiler/native";
import {
  nativeTestResources,
  nativeScriptServiceInputs,
  nativeScriptServiceModules,
} from "./test262-native.ts";
import { createScriptRuntimeRequest } from "./script-runtime-request.ts";
import type { WorkspaceSourceSnapshot } from "./workspace-sources.ts";

const memory = "packages/native-runtime/src/intrinsics/memory.ts";
const host = "test262-script-host";
const contracts = "packages/compiler/src/native/script-service.ts";
export const programScriptServiceModule = "program-script-service";

export function prepareProgramScriptService(
  snapshot: WorkspaceSourceSnapshot,
  arch: "aarch64" | "x86_64",
) {
  const dependencies = new Map([
    ["memory", memory],
    ["contracts", contracts],
    ["storage", "packages/js-engine/src/native/code-storage.ts"],
    [
      "compile",
      arch === "x86_64"
        ? "packages/js-engine/src/native/script-compile-x64.ts"
        : "packages/js-engine/src/native/script-compile-arm64.ts",
    ],
    ["evaluate", "packages/js-engine/src/script-evaluation.ts"],
    ["module-model", "packages/typescript/src/modules/model.ts"],
    ["syntax", "packages/typescript/src/syntax/index.ts"],
    ["source", "packages/source/src/text.ts"],
    ["script-host", host],
    ["script-sources", "test262-script-sources"],
  ]);
  const sourceText = `
import {bindScript,invoke,completion} from "script-host";
import {scriptRuntimeTexts,scriptRuntimeSources,scriptRuntimeGlobalNames} from "script-sources";
import {readManagedSurfaceDirectory,type ManagedSurfaceLayoutRuntime} from "contracts";
import {createScriptEntryCompiler} from "compile";
import {createEngineCodeStorage} from "storage";
import type {ScriptEntryCompilation,ScriptEvaluationHost} from "evaluate";
import {parseModule,type Module} from "syntax";
import {createSourceTextView} from "source";
import type {SourceModule} from "module-model";
import {currentContextDomain,nativeValueFunctionDescriptor,nativeValueFunctionSignature,readMemoryWord,mapExecutableMemory,registerExternalMemory,registerStackMaps,writeExecutableMemory} from "memory";

export function createProgramScriptService():ScriptEvaluationHost {
 const domain=():number=>currentContextDomain();
 const storage=createEngineCodeStorage({
  architecture:${JSON.stringify(arch)},
  domain,
  map:(bytes:number):number=>mapExecutableMemory(bytes),
  register:(address:number,bytes:number):number=>registerExternalMemory(address,bytes),
  stackMaps:(address:number,bytes:number,table:number):number=>registerStackMaps(address,bytes,table),
  write:(address:number,capacity:number,offset:number,bytes:Uint8Array):number=>writeExecutableMemory(address,capacity,offset,bytes),
 },${nativeTestResources.executableMemoryBytes});
 let compiler:((module:Module,shape?:string)=>ScriptEntryCompilation)|undefined=undefined;
 let table:unknown=undefined;
 function compile(module:Module,shape?:string):ScriptEntryCompilation {
  let active=compiler;
  if(active===undefined){
   const exported=bindScript();
   const read=readManagedSurfaceDirectory(exported,"scriptRuntime",{domain,descriptor:(v):number=>nativeValueFunctionDescriptor(v),signature:(v):number=>nativeValueFunctionSignature(v)});
   if(!read.ok||read.value.domain!==storage.domain)throw "SCRIPT_SURFACE_READ";
   const modules:SourceModule[]=[];
   for(const source of scriptRuntimeTexts){
    if(source===undefined)throw "SCRIPT_RUNTIME_SOURCE";
    const parsed=parseModule(createSourceTextView(source.text));
    if(!parsed.ok)throw "SCRIPT_RUNTIME_PARSE";
    const dependencies=new Map<string,string>();
    for(const pair of source.dependencies){
     if(pair===undefined)throw "SCRIPT_RUNTIME_DEPENDENCY";
     const specifier=pair[0],target=pair[1];
     if(specifier===undefined||target===undefined)throw "SCRIPT_RUNTIME_DEPENDENCY";
     dependencies.set(specifier,target);
    }
    modules.push({id:source.id,module:parsed.value,dependencies});
   }
   const runtime:ManagedSurfaceLayoutRuntime={modules,runtimes:scriptRuntimeSources,globals:scriptRuntimeGlobalNames};
   active=createScriptEntryCompiler({read:read.value,runtime},{domain,storage,readWord:(a,l,o):number=>readMemoryWord(a,l,o)},{maxScriptCodeBytes:${nativeTestResources.maxScriptCodeBytes},maxSharedEntries:${nativeTestResources.maxSharedScriptEntries}});
   table=exported.table;
   compiler=active;
  }
  return active(module,shape);
 }
 return {
  domain,storage,table:():unknown=>table,
  compile:(module,shape)=>compile(module,shape),
  invoke:(address,frame):unknown=>invoke(address,frame),
  completion:(value)=>completion(value),
  fault:(reason):void=>{throw reason;},
 };
}
`;
  const serviceInputs = nativeScriptServiceInputs(snapshot, contracts);
  const extraModules = [
    ...serviceInputs.map((input) => {
      assert.ok(input.text !== undefined, "missing script service source text");
      return {
        id: input.id,
        text: input.text,
        dependencies: [...input.dependencies] as readonly [string, string][],
      };
    }),
    {
      id: programScriptServiceModule,
      text: sourceText,
      dependencies: [...dependencies] as readonly [string, string][],
    },
  ];
  let cachedModules: SourceModule[] | undefined;
  const hostBindings: NativeHostBinding[] = [
    {
      module: memory,
      name: "nativeValueFunctionDescriptor",
      operation: "native-value-function-descriptor",
    },
    {
      module: memory,
      name: "nativeValueFunctionSignature",
      operation: "native-value-function-signature",
    },
    {
      module: memory,
      name: "currentContextDomain",
      operation: "context-domain",
    },
    { module: memory, name: "readMemoryWord", operation: "memory-read-word" },
    {
      module: memory,
      name: "mapExecutableMemory",
      operation: "executable-map",
    },
    {
      module: memory,
      name: "registerExternalMemory",
      operation: "external-memory-register",
    },
    {
      module: memory,
      name: "registerStackMaps",
      operation: "stack-maps-register",
    },
    {
      module: memory,
      name: "writeExecutableMemory",
      operation: "executable-write",
    },
    { module: host, name: "invoke", operation: "executable-call-managed" },
  ];
  return {
    get modules(): SourceModule[] {
      if (cachedModules === undefined) {
        const parsed = parseModule(createSourceTextView(sourceText));
        assert.ok(parsed.ok, JSON.stringify(parsed));
        cachedModules = [
          ...nativeScriptServiceModules(snapshot, contracts),
          {
            id: programScriptServiceModule,
            module: parsed.value,
            dependencies,
          },
        ];
      }
      return cachedModules;
    },
    extraModules,
    hostBindings,
    surface: createScriptRuntimeRequest(
      { module: host, name: "bindScript" },
      true,
      snapshot,
    ),
    runtimes: [
      {
        module: host,
        namespace: "script-host-view",
        retainedExports: ["completion", "invoke"],
      },
      {
        module: memory,
        namespace: "native-memory",
        retainedExports: hostBindings
          .filter((binding) => binding.module === memory)
          .map((binding) => binding.name),
      },
    ],
    view: { module: host, name: "completion", operation: "view" as const },
    maxSpecializations: nativeTestResources.maxSpecializations,
    dependencies: [...dependencies.values()].filter(
      (id) => id !== host && id !== "test262-script-sources",
    ),
  };
}
