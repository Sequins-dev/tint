import {
  argumentByteLength,
  argumentCount,
  copyArgument,
} from "@tint/native-runtime/intrinsics/process";
import { publishFile, readFile } from "@tint/platform/files/service";
import { nativeHostTarget, targetFileHost } from "@tint/platform/host";
import { writeAll } from "@tint/platform/io/sync";
import type {
  CliGeneralLoweringFactory,
  CliGeneralOptions,
} from "./cli-general.ts";
import {
  decodeGeneralRpcRequest,
  encodeGeneralRpcResponse,
  type GeneralPreludeEntry,
  type GeneralRpcResponse,
} from "./general-protocol.ts";

export type {
  CliGeneralLoweringFactory,
  CliGeneralOptions,
} from "./cli-general.ts";

const maxRpcFileBytes = 1073741824;

function readArgument(index: number): string | undefined {
  const length = argumentByteLength(index);
  if (length < 0) return undefined;
  const bytes = new Uint8Array(length);
  if (length > 0 && copyArgument(index, bytes) !== length) return undefined;
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Standalone native CLI entrypoint for the out-of-process general JavaScript
 * lowerer (`tint-js-lower <request.bin> <response.bin>`). Keeps `@tint/js-engine`
 * cleanly decoupled from `@tint/compiler`'s IR/codegen backend so both binaries
 * self-host comfortably within Tint's managed heap limit. */
export function runGeneralLowererCli(
  createGeneral: CliGeneralLoweringFactory,
): number {
  const hostTarget = nativeHostTarget();
  const host = targetFileHost(hostTarget);
  function report(message: string): void {
    const bytes = new TextEncoder().encode(message + "\n");
    writeAll((buffer) => host.write(2, buffer), bytes);
  }
  try {
    const count = argumentCount();
    if (count !== 3) {
      report("usage: tint-js-lower <request.bin> <response.bin>");
      return 64;
    }
    const requestPath = readArgument(1);
    const responsePath = readArgument(2);
    if (requestPath === undefined || responsePath === undefined) {
      report("tint-js-lower: invalid arguments");
      return 64;
    }
    const loaded = readFile<number>(host, requestPath, maxRpcFileBytes);
    if (!loaded.ok) {
      report(
        "tint-js-lower: cannot read " +
          requestPath +
          ": " +
          loaded.error.operation,
      );
      return 1;
    }
    const rpc = decodeGeneralRpcRequest(loaded.value);
    const lowering = createGeneral(rpc.targetOS, rpc.targetArch, rpc.options);
    let response: GeneralRpcResponse;
    if (rpc.kind === "describe") {
      const globalPreludes: GeneralPreludeEntry[] = [];
      const preludes = lowering.globalPreludes;
      if (preludes !== undefined) {
        for (let i = 0; i < preludes.length; i++) {
          const item = preludes[i];
          if (item === undefined) continue;
          const kind:
            "performance" | "network" | "streams" | "console" | "channels" =
            item.module.includes("perf-hooks")
              ? "performance"
              : item.module.includes("stream-web")
                ? "streams"
                : item.module.includes("node/console")
                  ? "console"
                  : item.module.includes("web-channels")
                    ? "channels"
                    : "network";
          globalPreludes.push({ kind, module: item.module });
        }
      }
      response = {
        kind: "describe",
        value: {
          runtimeModules: lowering.runtimeModules,
          recordBindings: lowering.recordBindings,
          runtimes: lowering.runtimes,
          syntheticModules: lowering.syntheticModules ?? [],
          globalPreludes,
          hasPrepareTypedWorkers: lowering.prepareTypedWorkers !== undefined,
          hasPrepareTypedEventLoop:
            lowering.prepareTypedEventLoop !== undefined,
        },
      };
    } else if (rpc.kind === "lower") {
      response = { kind: "program", result: lowering.lower(rpc.request) };
    } else if (rpc.kind === "prepare-typed-workers") {
      const prepare = lowering.prepareTypedWorkers;
      if (prepare === undefined) {
        response = {
          kind: "error",
          message: "prepareTypedWorkers is not configured",
        };
      } else {
        response = {
          kind: "program",
          result: prepare(rpc.request, rpc.typedGuests),
        };
      }
    } else {
      const prepare = lowering.prepareTypedEventLoop;
      if (prepare === undefined) {
        response = {
          kind: "error",
          message: "prepareTypedEventLoop is not configured",
        };
      } else {
        response = {
          kind: "program",
          result: prepare(rpc.request),
        };
      }
    }
    const encoded = encodeGeneralRpcResponse(response);
    const published = publishFile<number>(host, responsePath, encoded, false);
    if (!published.ok) {
      report(
        "tint-js-lower: cannot write " +
          responsePath +
          ": " +
          published.error.operation,
      );
      return 1;
    }
    return 0;
  } catch (error) {
    if (typeof error === "string") report("tint-js-lower: " + error);
    else if (typeof error === "function")
      report("tint-js-lower: managed heap exhausted");
    else report("tint-js-lower: unexpected exception");
    return 1;
  }
}
