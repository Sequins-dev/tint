export const nodeSurfaceDiffSource = `
import * as assertMod from "node:assert";
import * as assertStrictMod from "node:assert/strict";
import * as asyncHooksMod from "node:async_hooks";
import * as bufferMod from "node:buffer";
import * as consoleMod from "node:console";
import * as constantsMod from "node:constants";
import * as diagnosticsChannelMod from "node:diagnostics_channel";
import * as eventsMod from "node:events";
import * as fsMod from "node:fs";
import * as fsPromisesMod from "node:fs/promises";
import * as moduleMod from "node:module";
import * as osMod from "node:os";
import * as pathMod from "node:path";
import * as pathPosixMod from "node:path/posix";
import * as pathWin32Mod from "node:path/win32";
import * as perfHooksMod from "node:perf_hooks";
import * as processMod from "node:process";
import * as punycodeMod from "node:punycode";
import * as querystringMod from "node:querystring";
import * as readlineMod from "node:readline";
import * as readlinePromisesMod from "node:readline/promises";
import * as streamMod from "node:stream";
import * as streamConsumersMod from "node:stream/consumers";
import * as streamPromisesMod from "node:stream/promises";
import * as streamWebMod from "node:stream/web";
import * as stringDecoderMod from "node:string_decoder";
import * as sysMod from "node:sys";
import * as timersMod from "node:timers";
import * as timersPromisesMod from "node:timers/promises";
import * as ttyMod from "node:tty";
import * as urlMod from "node:url";
import * as utilMod from "node:util";
import * as utilTypesMod from "node:util/types";
import * as v8Mod from "node:v8";

function reflectModule(ns: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const keys = Object.keys(ns).sort();
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]!;
    if (k === "default" || k === "__esModule" || k.startsWith("_")) continue;
    let t = "unknown";
    try {
      t = typeof ns[k];
    } catch {
      t = "getter-threw";
    }
    out[k] = t;
  }
  return out;
}

export interface SurfaceSnapshot {
  readonly modules: Record<string, Record<string, string>>;
  readonly globals: Record<string, string>;
  readonly prototypes: Record<string, boolean>;
}

export function collectSurface(): SurfaceSnapshot {
  const modules: Record<string, Record<string, string>> = {
    "node:assert": reflectModule(assertMod),
    "node:assert/strict": reflectModule(assertStrictMod),
    "node:async_hooks": reflectModule(asyncHooksMod),
    "node:buffer": reflectModule(bufferMod),
    "node:console": reflectModule(consoleMod),
    "node:constants": reflectModule(constantsMod),
    "node:diagnostics_channel": reflectModule(diagnosticsChannelMod),
    "node:events": reflectModule(eventsMod),
    "node:fs": reflectModule(fsMod),
    "node:fs/promises": reflectModule(fsPromisesMod),
    "node:module": reflectModule(moduleMod),
    "node:os": reflectModule(osMod),
    "node:path": reflectModule(pathMod),
    "node:path/posix": reflectModule(pathPosixMod),
    "node:path/win32": reflectModule(pathWin32Mod),
    "node:perf_hooks": reflectModule(perfHooksMod),
    "node:process": reflectModule(processMod),
    "node:punycode": reflectModule(punycodeMod),
    "node:querystring": reflectModule(querystringMod),
    "node:readline": reflectModule(readlineMod),
    "node:readline/promises": reflectModule(readlinePromisesMod),
    "node:stream": reflectModule(streamMod),
    "node:stream/consumers": reflectModule(streamConsumersMod),
    "node:stream/promises": reflectModule(streamPromisesMod),
    "node:stream/web": reflectModule(streamWebMod),
    "node:string_decoder": reflectModule(stringDecoderMod),
    "node:sys": reflectModule(sysMod),
    "node:timers": reflectModule(timersMod),
    "node:timers/promises": reflectModule(timersPromisesMod),
    "node:tty": reflectModule(ttyMod),
    "node:url": reflectModule(urlMod),
    "node:util": reflectModule(utilMod),
    "node:util/types": reflectModule(utilTypesMod),
    "node:v8": reflectModule(v8Mod),
  };

  const globalNames = [
    "AbortController",
    "AbortSignal",
    "Buffer",
    "CustomEvent",
    "DOMException",
    "Event",
    "EventTarget",
    "ReadableStream",
    "TextDecoder",
    "TextEncoder",
    "TransformStream",
    "URL",
    "URLPattern",
    "URLSearchParams",
    "WritableStream",
    "atob",
    "btoa",
    "clearImmediate",
    "clearInterval",
    "clearTimeout",
    "console",
    "navigator",
    "performance",
    "process",
    "queueMicrotask",
    "setImmediate",
    "setInterval",
    "setTimeout",
    "structuredClone",
  ];
  const g = globalThis as Record<string, unknown>;
  const globals: Record<string, string> = {};
  for (let i = 0; i < globalNames.length; i += 1) {
    const name = globalNames[i]!;
    globals[name] = typeof g[name];
  }

  const EE = eventsMod.EventEmitter.prototype;
  const StreamProto = streamMod.Stream.prototype;
  const prototypes: Record<string, boolean> = {
    "Stream extends EventEmitter": EE.isPrototypeOf(StreamProto),
    "Readable extends Stream": StreamProto.isPrototypeOf(streamMod.Readable.prototype),
    "Writable extends Stream": StreamProto.isPrototypeOf(streamMod.Writable.prototype),
    "Duplex extends Readable": streamMod.Readable.prototype.isPrototypeOf(streamMod.Duplex.prototype),
    "Transform extends Duplex": streamMod.Duplex.prototype.isPrototypeOf(streamMod.Transform.prototype),
    "PassThrough extends Transform": streamMod.Transform.prototype.isPrototypeOf(streamMod.PassThrough.prototype),
    "Buffer extends Uint8Array": Uint8Array.prototype.isPrototypeOf(bufferMod.Buffer.prototype),
  };

  return { modules, globals, prototypes };
}

export async function run(): Promise<number> {
  const snap = collectSurface();
  console.log("SURFACE_JSON:" + JSON.stringify(snap));
  return 42;
}
`;
