import type { CliGeneralOptions } from "@tint/compiler/general-host";
import type { GeneralLowering } from "@tint/compiler/native/boundary";
import {
  createGeneralLowering,
  type GeneralLoweringOptions,
} from "./program/index.ts";

const eventLoopClockModule = "packages/native-runtime/src/intrinsics/clock.ts";
const sharedBlocksModule = "packages/native-runtime/src/shared-blocks.ts";

/** Composes `@tint/js-engine`'s general JavaScript lowering without importing
 * `@tint/compiler`'s IR/codegen backend. */
export function createCliGeneralLowering(
  targetOS: "darwin" | "linux",
  targetArch: "aarch64" | "x86_64",
  options: CliGeneralOptions,
): GeneralLowering {
  const timeZonePath = options.timeZonePath ?? "/etc/localtime";
  const nativeScriptCalls =
    options.nativeScriptCalls ?? targetArch === "aarch64";
  const nodeEventLoop =
    options.nodeEventLoop === true ||
    options.nodeWorkers !== undefined ||
    options.nodeCrypto === true;

  let loweringOptions: GeneralLoweringOptions = {
    nativeScriptCalls,
    runtime: {
      objects: "packages/js-runtime/src/objects/index.ts",
      modules: "packages/js-runtime/src/modules/index.ts",
      globalEnvironment: "packages/js-runtime/src/environments/global/index.ts",
      environmentRecords:
        "packages/js-runtime/src/environments/records/index.ts",
    },
    output: {
      module: "packages/native-runtime/src/intrinsics/fs.ts",
      name: "write",
    },
    weakStorage: "packages/native-runtime/src/intrinsics/weak.ts",
    sharedMemory: {
      sharedBlocks: sharedBlocksModule,
      sharedAtomics: "packages/native-runtime/src/intrinsics/shared-atomics.ts",
      memory: "packages/native-runtime/src/intrinsics/memory.ts",
      adoptExternal: "packages/native-runtime/src/ffi/primitives.ts",
    },
    dateTime: {
      clock: eventLoopClockModule,
      fs: "packages/platform/src/" + targetOS + "/fs.ts",
      files: "packages/platform/src/files/service.ts",
      tzif: "packages/foundation/src/chrono/tzif/index.ts",
      timeZonePath,
    },
    random: "packages/native-runtime/src/intrinsics/random.ts",
  };
  if (options.functionFallback === true)
    loweringOptions = { ...loweringOptions, functionFallback: true };
  if (options.htmlDDAObjects === true)
    loweringOptions = { ...loweringOptions, htmlDDAObjects: true };
  if (options.nodeVm !== undefined)
    loweringOptions = {
      ...loweringOptions,
      nodeVm: {
        module: "packages/js-engine/src/node-vm.ts",
        service: options.nodeVm.service,
      },
    };
  if (options.nodeCrypto === true)
    loweringOptions = {
      ...loweringOptions,
      nodeCrypto: {
        module: "packages/native-runtime/src/node/crypto-public.ts",
        jobs: "packages/native-runtime/src/node/crypto-host.ts",
      },
    };
  if (nodeEventLoop)
    loweringOptions = {
      ...loweringOptions,
      nodeEventLoop: {
        globals: "packages/native-runtime/src/node/event-loop-globals.ts",
        driver: "packages/native-runtime/src/event-loop-reactor.ts",
        clock: eventLoopClockModule,
        memory: "packages/native-runtime/src/intrinsics/memory.ts",
        console: "packages/native-runtime/src/node/console.ts",
        performance: "packages/native-runtime/src/node/perf-hooks.ts",
        webStreams: "packages/native-runtime/src/node/stream-web.ts",
        webNetwork: "packages/native-runtime/src/node/web-network.ts",
        reactor: "packages/platform/src/" + targetOS + "/reactor.ts",
      },
    };
  if (options.nodeWorkers !== undefined)
    loweringOptions = {
      ...loweringOptions,
      nodeWorkers: {
        host: "packages/native-runtime/src/node/worker-host.ts",
        shared: sharedBlocksModule,
        lifecycle: "packages/native-runtime/src/worker-lifecycle.ts",
        threadHost: "packages/platform/src/workers.ts",
        typedBindings:
          "packages/native-runtime/src/node/worker-threads-native.ts",
        managedBytes: options.nodeWorkers.managedBytes,
        nodeHosted: options.nodeWorkers.nodeHosted,
        stackBytes: options.nodeWorkers.stackBytes,
      },
    };
  return createGeneralLowering(loweringOptions);
}
