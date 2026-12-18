export const m1p8ErrorCodesParitySource = `
import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import v8 from "node:v8";
import zlib from "node:zlib";

interface ErrorCase {
  readonly label: string;
  readonly fn: () => unknown;
  readonly name: string;
  readonly code: string;
}

async function runErrorTable(cases: readonly ErrorCase[]): Promise<void> {
  const failures: string[] = [];
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i]!;
    let caught: unknown = undefined;
    let threw = false;
    try {
      const out = c.fn();
      if (out && typeof (out as PromiseLike<unknown>).then === "function") {
        await out;
      }
    } catch (err) {
      threw = true;
      caught = err;
    }
    if (!threw) {
      failures.push(c.label + ": expected throw " + c.name + "/" + c.code + ", did not throw");
      continue;
    }
    const obj = caught as { name?: unknown; code?: unknown; message?: unknown } | null;
    const actualName = obj && typeof obj === "object" ? String(obj.name) : typeof caught;
    const actualCode = obj && typeof obj === "object" ? String(obj.code) : "undefined";
    if (actualName !== c.name || actualCode !== c.code) {
      failures.push(
        c.label +
          ": expected " +
          c.name +
          "/" +
          c.code +
          ", got " +
          actualName +
          "/" +
          actualCode +
          " (" +
          String(obj?.message ?? caught) +
          ")",
      );
    }
  }
  if (failures.length > 0) {
    throw new Error("error code parity failures:\\n" + failures.join("\\n"));
  }
}

export async function run(): Promise<number> {
  const missingPath = "/tmp/tint-definitely-missing-" + String(Date.now()) + "-nonexistent";
  const cases: ErrorCase[] = [
    // node:fs & node:fs/promises
    {
      label: "fs.readFileSync ENOENT",
      fn: () => fs.readFileSync(missingPath),
      name: "Error",
      code: "ENOENT",
    },
    {
      label: "fs.statSync ENOENT",
      fn: () => fs.statSync(missingPath),
      name: "Error",
      code: "ENOENT",
    },
    {
      label: "fs.unlinkSync ENOENT",
      fn: () => fs.unlinkSync(missingPath),
      name: "Error",
      code: "ENOENT",
    },
    {
      label: "fs.readdirSync ENOENT",
      fn: () => fs.readdirSync(missingPath),
      name: "Error",
      code: "ENOENT",
    },
    {
      label: "fsp.readFile ENOENT",
      fn: () => fsp.readFile(missingPath),
      name: "Error",
      code: "ENOENT",
    },
    {
      label: "fsp.stat ENOENT",
      fn: () => fsp.stat(missingPath),
      name: "Error",
      code: "ENOENT",
    },

    // node:url
    {
      label: "new URL invalid",
      fn: () => new URL("not a valid url"),
      name: "TypeError",
      code: "ERR_INVALID_URL",
    },
    {
      label: "fileURLToPath non-file scheme",
      fn: () => fileURLToPath("https://example.com/a"),
      name: "TypeError",
      code: "ERR_INVALID_URL_SCHEME",
    },
    {
      label: "pathToFileURL non-string",
      fn: () => pathToFileURL(123 as unknown as string),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },

    // node:buffer
    {
      label: "Buffer.from invalid encoding",
      fn: () => Buffer.from("abc", "not-an-encoding" as BufferEncoding),
      name: "TypeError",
      code: "ERR_UNKNOWN_ENCODING",
    },
    {
      label: "Buffer.alloc negative size",
      fn: () => Buffer.alloc(-1),
      name: "RangeError",
      code: "ERR_OUT_OF_RANGE",
    },
    {
      label: "Buffer.from invalid input type",
      fn: () => Buffer.from(123 as unknown as string),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },

    // node:path
    {
      label: "path.join non-string",
      fn: () => path.join(123 as unknown as string),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },
    {
      label: "path.resolve non-string",
      fn: () => path.resolve(null as unknown as string),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },

    // node:events
    {
      label: "EventEmitter.setMaxListeners negative",
      fn: () => new EventEmitter().setMaxListeners(-1),
      name: "RangeError",
      code: "ERR_OUT_OF_RANGE",
    },
    {
      label: "EventEmitter.on non-function listener",
      fn: () => new EventEmitter().on("x", 123 as unknown as () => void),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },

    // node:util
    {
      label: "util.promisify non-function",
      fn: () => promisify(42 as unknown as () => void),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },

    // node:stream
    {
      label: "Readable.from null",
      fn: () => Readable.from(null as unknown as Iterable<unknown>),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },
    {
      label: "Writable write after end",
      fn: () =>
        new Promise<void>((_resolve, reject) => {
          const w = new Writable({
            write(_c, _e, cb) {
              cb();
            },
          });
          w.on("error", () => {});
          w.end();
          w.write("late", (err) => {
            if (err) reject(err);
          });
        }),
      name: "Error",
      code: "ERR_STREAM_WRITE_AFTER_END",
    },

    // node:zlib
    {
      label: "zlib.gunzipSync invalid data",
      fn: () => zlib.gunzipSync(Buffer.from("not gzip data")),
      name: "Error",
      code: "Z_DATA_ERROR",
    },

    // node:v8
    {
      label: "v8.deserialize non-ArrayBufferView",
      fn: () => v8.deserialize("bad" as unknown as Uint8Array),
      name: "TypeError",
      code: "ERR_INVALID_ARG_TYPE",
    },

    // node:net & node:http
    {
      label: "net.createConnection invalid port",
      fn: () => net.createConnection({ port: 70000 }),
      name: "RangeError",
      code: "ERR_SOCKET_BAD_PORT",
    },
    {
      label: "http.validateHeaderName invalid token",
      fn: () => http.validateHeaderName("Bad Header"),
      name: "TypeError",
      code: "ERR_INVALID_HTTP_TOKEN",
    },
    {
      label: "http.validateHeaderValue invalid char",
      fn: () => http.validateHeaderValue("X-Test", "bad\\r\\nvalue"),
      name: "TypeError",
      code: "ERR_INVALID_CHAR",
    },
    {
      label: "http.validateHeaderValue undefined",
      fn: () => http.validateHeaderValue("X-Test", undefined as unknown as string),
      name: "TypeError",
      code: "ERR_HTTP_INVALID_HEADER_VALUE",
    },
  ];

  await runErrorTable(cases);
  return 42;
}
`;
