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
const sharedAtomics =
  "packages/native-runtime/src/intrinsics/shared-atomics.ts";
const host = "test262-script-host";
const contracts = "packages/compiler/src/native/script-service.ts";
export const programScriptServiceModule = "program-script-service";

export function prepareProgramScriptService(
  snapshot: WorkspaceSourceSnapshot,
  arch: "aarch64" | "x86_64",
) {
  const dependencies = new Map([
    ["memory", memory],
    ["shared-atomics", sharedAtomics],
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
import {currentContextDomain,currentRootHead,nativeValueFunctionDescriptor,nativeValueFunctionSignature,mapMemory,readMemoryWord,monotonicTime,collectorWorkerEntry,permanentFunctionAddress,startNativeThread,parkNativeWord,wakeNativeWord,mapExecutableMemory,registerExternalMemory,registerStackMaps,writeExecutableMemory} from "memory";
import {readSharedUnsigned,writeSharedUnsigned,writeSharedWord64,compareExchangeSharedUnsigned} from "shared-atomics";

function writeWord64(address:number,byteLength:number,offset:number,value:number):number {
 const lo=value%4294967296;
 const hi=Math.floor(value/4294967296);
 return writeSharedWord64(address,byteLength,offset,1,lo,hi);
}

function vmWatchdogLoop(ctrl:number):number {
 writeSharedUnsigned(ctrl,64,32,4,1,1);
 wakeNativeWord(ctrl+32,1);
 for(;;){
  const seq=readSharedUnsigned(ctrl,64,16,4,1);
  const lo=readSharedUnsigned(ctrl,64,24,4,1);
  const hi=readSharedUnsigned(ctrl,64,28,4,1);
  if(readSharedUnsigned(ctrl,64,16,4,1)!==seq)continue;
  const deadline=lo+hi*4294967296;
  if(deadline<=0){
   parkNativeWord(ctrl+16,seq,0);
   continue;
  }
  const now=monotonicTime();
  if(now>=deadline){
   compareExchangeSharedUnsigned(ctrl,64,8,4,0,1);
   parkNativeWord(ctrl+16,seq,0);
   continue;
  }
  const remaining=deadline-now;
  const parkMs=remaining>1000?1000:remaining;
  const parkNs=Math.max(100000,Math.ceil(parkMs*1000000));
  parkNativeWord(ctrl+16,seq,parkNs);
 }
}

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
 let watchdogCtrl=0;
 let watchdogArmed=false;
 let savedStopPointer=0;
 let wakeSeq=0;
 function ensureWatchdog():number {
  if(watchdogCtrl!==0)return watchdogCtrl;
  const ctrl=mapMemory(4096);
  if(ctrl<=0)throw "VM_WATCHDOG_MAP_FAILED";
  if(writeWord64(ctrl,64,0,permanentFunctionAddress(vmWatchdogLoop))!==0)throw "VM_WATCHDOG_ENTRY_FAILED";
  const handle=startNativeThread(collectorWorkerEntry(),ctrl);
  if(handle<=0)throw "VM_WATCHDOG_THREAD_FAILED";
  while(readSharedUnsigned(ctrl,64,32,4,1)===0){
   parkNativeWord(ctrl+32,0,10000000);
  }
  watchdogCtrl=ctrl;
  return ctrl;
 }
 function bumpWake(ctrl:number):void {
  wakeSeq=(wakeSeq+1)%4294967296;
  writeSharedUnsigned(ctrl,64,16,4,wakeSeq,1);
  wakeNativeWord(ctrl+16,1);
 }
 function setDeadline(deadlineMs:number|undefined):void {
  if(deadlineMs===undefined){
   if(watchdogCtrl===0)return;
   writeWord64(watchdogCtrl,64,24,0);
   if(watchdogArmed){
    const registry=currentRootHead();
    if(registry>8)writeWord64(registry-8,8,0,savedStopPointer);
    watchdogArmed=false;
   }
   writeSharedUnsigned(watchdogCtrl,64,8,4,0,1);
   bumpWake(watchdogCtrl);
   return;
  }
  const ctrl=ensureWatchdog();
  const rounded=Math.ceil(deadlineMs);
  writeWord64(ctrl,64,24,rounded>0?rounded:1);
  writeSharedUnsigned(ctrl,64,8,4,0,1);
  if(!watchdogArmed){
   const registry=currentRootHead();
   if(registry>8){
    savedStopPointer=readMemoryWord(registry-8,8,0);
    if(savedStopPointer<0)savedStopPointer=0;
    writeWord64(registry-8,8,0,ctrl+8);
    watchdogArmed=true;
   }
  }
  bumpWake(ctrl);
 }
 return {
  domain,storage,table:():unknown=>table,
  compile:(module,shape)=>compile(module,shape),
  invoke:(address,frame):unknown=>invoke(address,frame),
  completion:(value)=>completion(value),
  fault:(reason):void=>{throw reason;},
  interrupt:{
   now:():number=>monotonicTime(),
   setDeadline,
   isInterrupted:(_error:unknown):boolean=>watchdogCtrl!==0&&readSharedUnsigned(watchdogCtrl,64,8,4,1)===2,
   clearInterrupt:():void=>{if(watchdogCtrl!==0)writeSharedUnsigned(watchdogCtrl,64,8,4,0,1);},
  },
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
    { module: memory, name: "currentRootHead", operation: "root-head" },
    { module: memory, name: "mapMemory", operation: "memory-map" },
    { module: memory, name: "readMemoryWord", operation: "memory-read-word" },
    {
      module: sharedAtomics,
      name: "readSharedUnsigned",
      operation: "shared-read-unsigned",
    },
    {
      module: sharedAtomics,
      name: "writeSharedUnsigned",
      operation: "shared-write-unsigned",
    },
    {
      module: sharedAtomics,
      name: "writeSharedWord64",
      operation: "shared-write-word64",
    },
    {
      module: sharedAtomics,
      name: "compareExchangeSharedUnsigned",
      operation: "shared-compare-exchange-unsigned",
    },
    { module: memory, name: "monotonicTime", operation: "monotonic-time" },
    {
      module: memory,
      name: "collectorWorkerEntry",
      operation: "collector-worker-entry",
    },
    {
      module: memory,
      name: "permanentFunctionAddress",
      operation: "permanent-function-address",
    },
    {
      module: memory,
      name: "startNativeThread",
      operation: "thread-start",
    },
    { module: memory, name: "parkNativeWord", operation: "word-park" },
    { module: memory, name: "wakeNativeWord", operation: "word-wake" },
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
      {
        module: sharedAtomics,
        namespace: "native-shared-atomics",
        retainedExports: hostBindings
          .filter((binding) => binding.module === sharedAtomics)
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
