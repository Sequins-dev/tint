import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSourceTextView } from "@tint/source/text";
import { parseModule } from "@tint/typescript/syntax";
import type { SourceModule } from "@tint/typescript/modules/model";
import {
  buildNativeCompatBinary,
  ensureSparseCheckout,
  wrapScriptAsEsmModule,
} from "./compat-harness-helpers.ts";
import {
  expandWptSubTemplate,
  spawnWptTestServerProcess,
  type WptServerInfo,
} from "./wpt-test-server.ts";

export interface WptSliceSpec {
  readonly dir: string;
  readonly apis: readonly string[];
  readonly nodeEventLoop: boolean;
  readonly localServer?: boolean;
  readonly allowSecureContext?: boolean;
}

export interface WptWinterTcManifest {
  readonly spec: string;
  readonly repoUrl: string;
  readonly commit: string;
  readonly defaultCheckoutDir: string;
  readonly sparsePaths: readonly string[];
  readonly slices: Readonly<Record<string, WptSliceSpec>>;
  readonly extraSlices?: Readonly<Record<string, WptSliceSpec>>;
}

export interface WptMeta {
  readonly globals: readonly string[];
  readonly scripts: readonly string[];
  readonly title: string | undefined;
  readonly timeout: string | undefined;
  readonly variants: readonly string[];
}

export interface WptFileClassification {
  readonly file: string;
  readonly slice: string;
  readonly meta: WptMeta;
  readonly runnable: boolean;
  readonly skipReason?: string;
}

export interface WptSubtestFailure {
  readonly name: string;
  readonly status: number;
  readonly message: string;
}

export interface WptFileOutcome {
  readonly file: string;
  readonly slice: string;
  readonly status:
    | "pass"
    | "fail"
    | "harness-error"
    | "compile-error"
    | "crash"
    | "timeout"
    | "skipped";
  readonly skipReason?: string;
  readonly passedSubtests: number;
  readonly failedSubtests: number;
  readonly failures: readonly WptSubtestFailure[];
  readonly error?: string;
}

export interface WptSliceReport {
  readonly slice: string;
  readonly dir: string;
  readonly apis: readonly string[];
  readonly totalDiscovered: number;
  readonly runnable: number;
  readonly skipped: number;
  readonly filesPassed: number;
  readonly filesFailed: number;
  readonly subtestsPassed: number;
  readonly subtestsFailed: number;
  readonly buildMs: number;
  readonly outcomes: readonly WptFileOutcome[];
}

const here = dirname(fileURLToPath(import.meta.url));
export const defaultManifestPath = resolve(here, "wpt-wintertc-manifest.json");

export function loadWptManifest(
  manifestPath = defaultManifestPath,
): WptWinterTcManifest {
  return JSON.parse(readFileSync(manifestPath, "utf8")) as WptWinterTcManifest;
}

/** Parse WPT `// META: key=value` headers from a `*.any.js` test file. */
export function parseWptMeta(source: string): WptMeta {
  const globals: string[] = [];
  const scripts: string[] = [];
  const variants: string[] = [];
  let title: string | undefined;
  let timeout: string | undefined;
  const lines = source.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const match = /^\/\/\s*META:\s*([a-zA-Z0-9_-]+)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) {
      if (!trimmed.startsWith("//")) break;
      continue;
    }
    const key = match[1];
    const value = (match[2] ?? "").trim();
    if (key === "global") {
      for (const part of value.split(",")) {
        const cleaned = part.trim();
        if (cleaned.length > 0) globals.push(cleaned);
      }
    } else if (key === "script") {
      if (value.length > 0) scripts.push(value);
    } else if (key === "title") {
      title = value;
    } else if (key === "timeout") {
      timeout = value;
    } else if (key === "variant") {
      variants.push(value);
    }
  }
  return { globals, scripts, title, timeout, variants };
}

export function resolveWptScriptPath(
  wptRoot: string,
  testRelPath: string,
  scriptRef: string,
): string {
  if (scriptRef.startsWith("/")) {
    return resolve(wptRoot, scriptRef.slice(1));
  }
  const testDir = posix.dirname(testRelPath.replaceAll("\\", "/"));
  const joined = posix.normalize(posix.join(testDir, scriptRef));
  return resolve(wptRoot, joined);
}

/** Discover and classify all `*.any.js` files under a WPT slice directory,
 * preserving every file in the inventory denominator. */
export function discoverWptSliceFiles(
  wptRoot: string,
  slice: string,
  spec: WptSliceSpec,
): WptFileClassification[] {
  const base = resolve(wptRoot, spec.dir);
  if (!existsSync(base)) return [];
  const rawFiles: string[] = [];
  function walk(dir: string): void {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".any.js")) {
        rawFiles.push(relative(wptRoot, full).replaceAll("\\", "/"));
      }
    }
  }
  walk(base);

  const out: WptFileClassification[] = [];
  for (const file of rawFiles) {
    const source = readFileSync(resolve(wptRoot, file), "utf8");
    const meta = parseWptMeta(source);

    let skipReason: string | undefined;
    const scriptSources: string[] = [];
    let missingScript: string | undefined;
    for (const scriptRef of meta.scripts) {
      const scriptPath = resolveWptScriptPath(wptRoot, file, scriptRef);
      if (!existsSync(scriptPath)) {
        missingScript = scriptRef;
        break;
      }
      scriptSources.push(readFileSync(scriptPath, "utf8"));
    }
    const combinedCheckSource =
      scriptSources.length > 0
        ? scriptSources.join("\n") + "\n" + source
        : source;

    const localServer = spec.localServer === true;
    const allowSecureContext = spec.allowSecureContext === true;
    if (
      meta.scripts.some(
        (s) => s.includes("idlharness.js") || s.includes("WebIDLParser.js"),
      )
    ) {
      skipReason = "requires-idlharness-webidl-fetch";
    } else if (file.includes("/stream/tentative/")) {
      skipReason = "unimplemented-tentative-subspec:WebSocketStream";
    } else if (file.includes("streams/readable-streams/owning-type")) {
      skipReason = "unimplemented-tentative-subspec:owning-stream";
    } else if (file.includes("WebCryptoAPI/modern-algos/")) {
      skipReason = "unimplemented-draft-subspec:webcrypto-modern-algos";
    } else if (file === "WebCryptoAPI/historical.any.js") {
      skipReason = "requires-browser-non-secure-context";
    } else if (file.startsWith("fetch/api/cors/")) {
      skipReason = "requires-browser-cors-enforcement";
    } else if (file.startsWith("fetch/api/request/request-cache-")) {
      skipReason = "requires-browser-http-cache";
    } else if (file.startsWith("fetch/api/credentials/")) {
      skipReason = "requires-browser-cookie-jar";
    } else if (file.endsWith(".h2.any.js")) {
      skipReason = "requires-http2-server";
    } else if (file.endsWith(".https.any.js") && !allowSecureContext) {
      skipReason = "requires-browser-https-context";
    } else if (/^\/\/\s*META:\s*pac\s*=/m.test(source)) {
      skipReason = "requires-browser-pac-proxy";
    } else if (/\btargetAddressSpace\b/.test(source)) {
      skipReason = "requires-browser-private-network-access";
    } else if (
      !localServer &&
      (meta.scripts.some(
        (s) =>
          s.endsWith(".py") ||
          s.includes("?") ||
          s.includes("get-host-info") ||
          s.includes(".sub.js"),
      ) ||
        /["'][^"']*\.py(?:\?[^"']*)?["']/.test(source))
    ) {
      skipReason = "requires-wpt-python-server";
    } else if (
      !localServer &&
      /\b(?:SCHEME_DOMAIN_PORT|CreateWebSocket|CreateWebSocketWithBlockedPort|__SERVER__NAME|ws:\/\/\{\{|wss:\/\/\{\{)\b/.test(
        combinedCheckSource,
      )
    ) {
      skipReason = "requires-wpt-ws-server";
    } else if (
      meta.globals.length > 0 &&
      meta.globals.every((g) => g === "window" || g === "shadowrealm")
    ) {
      skipReason = `non-worker-global:${meta.globals.join(",")}`;
    } else if (missingScript !== undefined) {
      skipReason = `missing-meta-script:${missingScript}`;
    } else if (
      (/\b(?:XMLHttpRequest|importScripts|ServiceWorker|SharedWorker|DedicatedWorker)\b/.test(
        combinedCheckSource,
      ) &&
        !/typeof\s+(?:XMLHttpRequest|importScripts|ServiceWorker|SharedWorker|DedicatedWorker)/.test(
          combinedCheckSource,
        )) ||
      /\bnew\s+Worker\s*\(/.test(combinedCheckSource)
    ) {
      skipReason = "requires-browser-worker-api";
    } else if (
      /\bgetEntriesByType\s*\(\s*["']resource["']\s*\)/.test(
        combinedCheckSource,
      )
    ) {
      skipReason = "requires-browser-resource-timing";
    } else if (/\bsetTimeout\s*\(\s*(?:["']|\{\s*toString\b)/.test(source)) {
      skipReason = "requires-html-string-eval-timer";
    } else if (
      !localServer &&
      /\b(?:fetch\s*\(|fetch_json\s*\()/.test(source) &&
      !allFetchesAreLocalFixtures(wptRoot, file, source)
    ) {
      skipReason = "requires-wpt-http-server";
    }

    out.push({
      file,
      slice,
      meta,
      runnable: skipReason === undefined,
      ...(skipReason === undefined ? {} : { skipReason }),
    });
  }
  return out;
}

function allFetchesAreLocalFixtures(
  wptRoot: string,
  testRelPath: string,
  source: string,
): boolean {
  const regex = /\bfetch(?:_json)?\s*\(\s*([^)]+)\)/g;
  let foundAny = false;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    foundAny = true;
    const arg = (match[1] ?? "").trim();
    const strMatch = /^["']([^"']+)["']$/.exec(arg);
    if (!strMatch) return false;
    const rel = strMatch[1]!;
    if (rel.startsWith("http://") || rel.startsWith("https://")) return false;
    const resolved = resolveWptScriptPath(wptRoot, testRelPath, rel);
    if (!existsSync(resolved)) return false;
  }
  return foundAny;
}

function collectLocalJsonFixtures(
  wptRoot: string,
  testRelPath: string,
  source: string,
): Record<string, string> {
  const fixtures: Record<string, string> = {};
  const regex = /\bfetch(?:_json)?\s*\(\s*["']([^"']+)["']\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    const rel = match[1];
    if (
      rel === undefined ||
      rel.startsWith("http://") ||
      rel.startsWith("https://")
    )
      continue;
    const resolved = resolveWptScriptPath(wptRoot, testRelPath, rel);
    if (existsSync(resolved)) {
      fixtures[rel] = readFileSync(resolved, "utf8");
    }
  }
  return fixtures;
}

function makeEsmModule(
  id: string,
  source: string,
  dependencies: ReadonlyMap<string, string>,
): SourceModule {
  const parsed = parseModule(createSourceTextView(source));
  if (!parsed.ok) {
    throw new Error(
      `failed to parse harness module ${id}: ${parsed.error.message}`,
    );
  }
  return { id, module: parsed.value, dependencies };
}

/** Run a batch of WPT `*.any.js` tests in a single compiled native binary
 * against unchanged `resources/testharness.js` under LLDB. */
export function runWptBatchNative(options: {
  readonly wptRoot: string;
  readonly slice: string;
  readonly spec: WptSliceSpec;
  readonly files: readonly WptFileClassification[];
  readonly timeoutMs?: number;
  readonly serverInfo?: WptServerInfo;
}): { readonly buildMs: number; readonly outcomes: WptFileOutcome[] } {
  const { wptRoot, slice, spec, files, serverInfo } = options;
  const harnessPath = resolve(wptRoot, "resources/testharness.js");
  const harnessSource = readFileSync(harnessPath, "utf8");
  const wrappedHarness = wrapScriptAsEsmModule(
    "$wpt:testharness",
    harnessSource,
  );
  if (!wrappedHarness.ok) {
    throw new Error(
      "failed to wrap resources/testharness.js: " + wrappedHarness.error,
    );
  }

  const modules: SourceModule[] = [wrappedHarness.module];
  const compiledEntries: {
    readonly file: string;
    readonly moduleId: string;
    readonly title: string;
    readonly timeoutMs: number;
    readonly fixtures: Record<string, string>;
  }[] = [];
  const preOutcomes = new Map<string, WptFileOutcome>();

  let idx = 0;
  for (const item of files) {
    let testSource = readFileSync(resolve(wptRoot, item.file), "utf8");
    if (serverInfo !== undefined && item.file.includes(".sub.")) {
      testSource = expandWptSubTemplate(testSource, serverInfo);
    }
    const parts: string[] = [];
    for (const scriptRef of item.meta.scripts) {
      const scriptPath = resolveWptScriptPath(wptRoot, item.file, scriptRef);
      let scriptText = readFileSync(scriptPath, "utf8");
      if (serverInfo !== undefined && scriptRef.includes(".sub.")) {
        scriptText = expandWptSubTemplate(scriptText, serverInfo);
      }
      parts.push(scriptText);
    }
    parts.push(testSource);
    const combined = parts.join("\n;\n");
    const moduleId = `$wpt:test:${idx++}`;
    const wrapped = wrapScriptAsEsmModule(moduleId, combined);
    if (!wrapped.ok) {
      preOutcomes.set(item.file, {
        file: item.file,
        slice,
        status: "compile-error",
        passedSubtests: 0,
        failedSubtests: 0,
        failures: [],
        error: wrapped.error,
      });
      continue;
    }
    modules.push(wrapped.module);
    compiledEntries.push({
      file: item.file,
      moduleId,
      title: item.meta.title ?? item.file,
      timeoutMs:
        item.meta.timeout === "long" ||
        item.file.includes("RSA-OAEP") ||
        item.file.includes("derived_bits_length") ||
        /^\/\/\s*META:\s*variant=/m.test(testSource)
          ? 90000
          : 15000,
      fixtures:
        serverInfo !== undefined
          ? {}
          : collectLocalJsonFixtures(wptRoot, item.file, testSource),
    });
  }

  if (compiledEntries.length === 0) {
    return {
      buildMs: 0,
      outcomes: files.map(
        (f) =>
          preOutcomes.get(f.file) ?? {
            file: f.file,
            slice,
            status: "compile-error",
            passedSubtests: 0,
            failedSubtests: 0,
            failures: [],
            error: "no runnable entries",
          },
      ),
    };
  }

  const importsLines: string[] = [
    'import { run as initTestharness } from "$wpt:testharness";',
  ];
  const tableLines: string[] = [];
  const mappings: [string, string][] = [
    ["$wpt:testharness", "$wpt:testharness"],
  ];
  for (let i = 0; i < compiledEntries.length; i++) {
    const entry = compiledEntries[i]!;
    const ident = `test_${i}`;
    importsLines.push(
      `import { run as ${ident} } from ${JSON.stringify(entry.moduleId)};`,
    );
    mappings.push([entry.moduleId, entry.moduleId]);
    tableLines.push(
      `  { file: ${JSON.stringify(entry.file)}, title: ${JSON.stringify(entry.title)}, timeoutMs: ${String(entry.timeoutMs)}, fixtures: ${JSON.stringify(entry.fixtures)}, run: ${ident} },`,
    );
  }

  const usesFixtures = compiledEntries.some(
    (e) => Object.keys(e.fixtures).length > 0,
  );
  const needsFullCrypto =
    slice === "webcrypto" ||
    compiledEntries.some((e) =>
      /\bcrypto\.(?:subtle|randomUUID)\b/.test(
        readFileSync(resolve(wptRoot, e.file), "utf8"),
      ),
    );
  const needsRandomValues =
    !needsFullCrypto &&
    compiledEntries.some((e) =>
      /\bcrypto\.getRandomValues\b/.test(
        readFileSync(resolve(wptRoot, e.file), "utf8"),
      ),
    );
  const needsEventLoop =
    spec.nodeEventLoop ||
    compiledEntries.some((e) =>
      /\b(?:async_test|promise_test|setTimeout|queueMicrotask)\b/.test(
        readFileSync(resolve(wptRoot, e.file), "utf8"),
      ),
    );

  const runnerSource = `${importsLines.join("\n")}
import process from "node:process";
${needsFullCrypto ? 'import { webcrypto, Crypto, CryptoKey, SubtleCrypto } from "node:crypto";\n' : ""}

const entries = [
${tableLines.join("\n")}
];

const g: Record<string, unknown> = globalThis as unknown as Record<string, unknown>;
g.self = globalThis;
g.GLOBAL = {
  isWindow: () => false,
  isWorker: () => false,
  isShadowRealm: () => false,
};
${needsFullCrypto ? 'if (!("crypto" in g)) g.crypto = webcrypto;\nif (!("Crypto" in g)) g.Crypto = Crypto;\nif (!("CryptoKey" in g)) g.CryptoKey = CryptoKey;\nif (!("SubtleCrypto" in g)) g.SubtleCrypto = SubtleCrypto;\n' : ""}${
    needsRandomValues
      ? `if (!("crypto" in g)) {
  g.crypto = {
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < view.length; i++) {
        view[i] = (Math.random() * 256) | 0;
      }
      return array;
    },
  };
}\n`
      : ""
  }
// WPT common/sab.js and compression-bad-chunks use WebAssembly.Memory({shared:true})
// as a browser COOP/COEP workaround to obtain a SharedArrayBuffer; bridge directly
// to Tint's native SharedArrayBuffer when WebAssembly is absent.
if (typeof g.WebAssembly === "undefined" && typeof SharedArrayBuffer === "function") {
  g.WebAssembly = {
    Memory: class WptSharedMemoryBridge {
      readonly buffer: ArrayBuffer | SharedArrayBuffer;
      constructor(desc: { shared?: boolean; initial?: number } = {}) {
        const bytes = (desc.initial ?? 0) * 65536;
        if (desc.shared) {
          this.buffer = new SharedArrayBuffer(bytes);
        } else {
          const ab = new ArrayBuffer(bytes);
          // WebAssembly.Memory buffers are non-transferable per WebAssembly JS API.
          Object.defineProperty(ab, "transfer", {
            value() {
              throw new TypeError("Cannot transfer WebAssembly.Memory buffer");
            },
            configurable: true,
          });
          Object.defineProperty(ab, "transferToFixedLength", {
            value() {
              throw new TypeError("Cannot transfer WebAssembly.Memory buffer");
            },
            configurable: true,
          });
          this.buffer = ab;
        }
      }
    },
  };
}
// Provide worker-style EventTarget methods on globalThis/self and transfer-capable
// postMessage for WPT tests like EventTarget-removeEventListener and compression-with-detach.
let globalTarget = new EventTarget();
g.addEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) =>
  globalTarget.addEventListener(type, listener, opts);
g.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) =>
  globalTarget.removeEventListener(type, listener, opts);
g.dispatchEvent = (event: Event) => globalTarget.dispatchEvent(event);
g.postMessage = (message: unknown, _targetOrigin?: unknown, transfer?: Transferable[]) => {
  if (Array.isArray(transfer) && transfer.length > 0 && typeof structuredClone === "function") {
    structuredClone(message, { transfer });
  }
};
if (typeof g.MessageChannel === "undefined") {
  g.MessageChannel = class WptMessageChannelBridge {
    readonly port1: Record<string, unknown>;
    readonly port2: Record<string, unknown>;
    constructor() {
      const makePort = (peerGetter: () => Record<string, unknown>) => {
        const port: Record<string, unknown> = {
          onmessage: null,
          start() {},
          close() {},
          postMessage(data: unknown, transfer?: Transferable[]) {
            const cloned =
              typeof structuredClone === "function"
                ? structuredClone(data, Array.isArray(transfer) && transfer.length > 0 ? { transfer } : undefined)
                : data;
            const peer = peerGetter();
            const deliver = () => {
              const fn = peer.onmessage;
              if (typeof fn === "function") {
                const ev = new Event("message") as Event & { data?: unknown };
                ev.data = cloned;
                (fn as (e: unknown) => void).call(peer, ev);
              }
            };
            if (typeof g.queueMicrotask === "function") {
              (g.queueMicrotask as (cb: () => void) => void)(deliver);
            } else {
              deliver();
            }
          },
        };
        return port;
      };
      this.port1 = makePort(() => this.port2);
      this.port2 = makePort(() => this.port1);
    }
  };
}
const origQueueMicrotask = typeof g.queueMicrotask === "function" ? (g.queueMicrotask as (cb: () => void) => void) : undefined;
if (origQueueMicrotask !== undefined) {
  g.queueMicrotask = (cb: () => void) => {
    if (typeof cb !== "function") return origQueueMicrotask(cb);
    origQueueMicrotask(() => {
      try {
        cb();
      } catch (err: unknown) {
        const ev = new Event("error") as Event & { error?: unknown; message?: string };
        ev.error = err;
        ev.message = err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : String(err);
        globalTarget.dispatchEvent(ev);
      }
    });
  };
}
const activeTimeouts = new Set<unknown>();
const activeIntervals = new Set<unknown>();
const origSetTimeout = typeof g.setTimeout === "function" ? (g.setTimeout as (...a: unknown[]) => unknown) : undefined;
const origClearTimeout = typeof g.clearTimeout === "function" ? (g.clearTimeout as (t: unknown) => void) : undefined;
const origSetInterval = typeof g.setInterval === "function" ? (g.setInterval as (...a: unknown[]) => unknown) : undefined;
const origClearInterval = typeof g.clearInterval === "function" ? (g.clearInterval as (t: unknown) => void) : undefined;
if (origSetTimeout !== undefined && origClearTimeout !== undefined) {
  g.setTimeout = (fn: unknown, ms?: unknown, ...rest: unknown[]) => {
    if (typeof fn !== "function") return origSetTimeout(fn, ms, ...rest);
    let handle: unknown = undefined;
    handle = origSetTimeout(() => {
      activeTimeouts.delete(handle);
      (fn as (...a: unknown[]) => void)(...rest);
    }, ms);
    activeTimeouts.add(handle);
    return handle;
  };
  g.clearTimeout = (handle: unknown) => {
    activeTimeouts.delete(handle);
    origClearTimeout(handle);
  };
}
if (origSetInterval !== undefined && origClearInterval !== undefined) {
  g.setInterval = (fn: unknown, ms?: unknown, ...rest: unknown[]) => {
    const handle = origSetInterval(fn, ms, ...rest);
    activeIntervals.add(handle);
    return handle;
  };
  g.clearInterval = (handle: unknown) => {
    activeIntervals.delete(handle);
    origClearInterval(handle);
  };
}
const baselineKeys = new Set(Object.getOwnPropertyNames(g));
const origFetch = typeof g.fetch === "function" ? (g.fetch as (u: unknown, init?: unknown) => unknown) : undefined;
const activePerformanceObservers = new Set<{ disconnect(): void }>();
const activeCloseables = new Set<{ close(): void }>();

const OrigPerformanceObserver = g.PerformanceObserver as (new (...args: unknown[]) => { disconnect(): void }) | undefined;
if (typeof OrigPerformanceObserver === "function") {
  const poProxy = new Proxy(OrigPerformanceObserver, {
    construct(target, args, newTarget) {
      const inst = Reflect.construct(target, args, newTarget === poProxy ? target : newTarget) as { disconnect(): void };
      activePerformanceObservers.add(inst);
      return inst;
    },
  });
  g.PerformanceObserver = poProxy;
}

const serverBaseOrigin = ${JSON.stringify(serverInfo?.baseUrl ?? "http://localhost")};
const useServerRelativeUrls = ${serverInfo !== undefined ? "true" : "false"};

const OrigEventSource = g.EventSource as (new (...args: unknown[]) => { close(): void }) | undefined;
if (useServerRelativeUrls && typeof OrigEventSource === "function") {
  const esProxy = new Proxy(OrigEventSource, {
    construct(target, args, newTarget) {
      const nextArgs = args.slice();
      if (nextArgs.length > 0 && g.location && typeof (g.location as { href?: string }).href === "string") {
        const raw = String(nextArgs[0]);
        try {
          new URL(raw);
        } catch {
          try {
            nextArgs[0] = new URL(raw, (g.location as { href: string }).href).href;
          } catch {}
        }
      }
      const inst = Reflect.construct(target, nextArgs, newTarget === esProxy ? target : newTarget) as { close(): void };
      activeCloseables.add(inst);
      return inst;
    },
  });
  g.EventSource = esProxy;
}

const OrigWebSocket = g.WebSocket as (new (...args: unknown[]) => { close(): void }) | undefined;
if (useServerRelativeUrls && typeof OrigWebSocket === "function") {
  const wsProxy = new Proxy(OrigWebSocket, {
    construct(target, args, newTarget) {
      const nextArgs = args.slice();
      if (nextArgs.length > 0 && g.location && typeof (g.location as { href?: string }).href === "string") {
        const raw = String(nextArgs[0]);
        try {
          new URL(raw);
        } catch {
          try {
            nextArgs[0] = new URL(raw, (g.location as { href: string }).href).href;
          } catch {}
        }
      }
      const inst = Reflect.construct(target, nextArgs, newTarget === wsProxy ? target : newTarget) as { close(): void };
      activeCloseables.add(inst);
      return inst;
    },
  });
  g.WebSocket = wsProxy;
}

function makeWptLocation(file: string): Record<string, unknown> {
  const u = new URL("/" + file.replace(/^\\/+/, ""), serverBaseOrigin);
  return {
    href: u.href,
    origin: u.origin,
    protocol: u.protocol,
    host: u.host,
    hostname: u.hostname,
    port: u.port,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
    toString() {
      return u.href;
    },
  };
}

function resetGlobals(): void {
  if (origClearTimeout !== undefined) {
    for (const t of activeTimeouts) {
      try { origClearTimeout(t); } catch {}
    }
    activeTimeouts.clear();
  }
  if (origClearInterval !== undefined) {
    for (const t of activeIntervals) {
      try { origClearInterval(t); } catch {}
    }
    activeIntervals.clear();
  }
  if (Object.prototype.hasOwnProperty.call(Object.prototype, "then")) {
    try { delete (Object.prototype as Record<string, unknown>).then; } catch {}
  }
  for (const obs of activePerformanceObservers) {
    try { obs.disconnect(); } catch {}
  }
  activePerformanceObservers.clear();
  for (const closeable of activeCloseables) {
    try { closeable.close(); } catch {}
  }
  activeCloseables.clear();
  const perf = g.performance as { clearMarks?: () => void; clearMeasures?: () => void } | undefined;
  if (perf !== undefined) {
    try { perf.clearMarks?.(); } catch {}
    try { perf.clearMeasures?.(); } catch {}
  }
  globalTarget = new EventTarget();
  for (const key of Object.keys(g)) {
    if (!baselineKeys.has(key)) {
      try { delete g[key]; } catch {}
    }
  }
  g.self = globalThis;
  g.GLOBAL = {
    isWindow: () => false,
    isWorker: () => false,
    isShadowRealm: () => false,
  };
  if (origFetch !== undefined) g.fetch = origFetch;
  else delete g.fetch;
}

async function runSingle(index: number, entry: {
  file: string;
  title: string;
  timeoutMs: number;
  fixtures: Record<string, string>;
  run: () => unknown;
}): Promise<void> {
  console.log("WPT_START:" + String(index) + ":" + entry.file);
  resetGlobals();
  g.META_TITLE = entry.title;
  g.location = makeWptLocation(entry.file);
  ${
    usesFixtures
      ? `if (Object.keys(entry.fixtures).length > 0) {
    g.fetch = (input: unknown) => {
      const key = String(input);
      if (Object.prototype.hasOwnProperty.call(entry.fixtures, key)) {
        const text = entry.fixtures[key]!;
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(text),
          json: () => Promise.resolve(JSON.parse(text)),
        });
      }
      if (origFetch !== undefined) return origFetch(input);
      return Promise.reject(new Error("Unmapped WPT fixture fetch: " + key));
    };
  }`
      : ""
  }
  initTestharness.call(globalThis);
  const setupFn = g.setup as (opts: Record<string, unknown>) => void;
  const addCompletion = g.add_completion_callback as (
    cb: (tests: readonly { name: string; status: number; message: string | null }[], status: { status: number; message: string | null }) => void,
  ) => void;
  const doneFn = g.done as () => void;

  setupFn({ explicit_done: true, allow_uncaught_exception: true });

  const outcome = await new Promise<{
    file: string;
    harnessStatus: number;
    harnessMessage: string | null;
    passed: number;
    failed: number;
    failures: { name: string; status: number; message: string }[];
  }>((resolveOutcome) => {
    let settled = false;
    let timer: unknown = undefined;
    const clearTimer = (): void => {
      if (timer !== undefined && origClearTimeout !== undefined) {
        origClearTimeout(timer);
        timer = undefined;
      }
    };
    const finish = (
      tests: readonly { name: string; status: number; message: string | null }[],
      harnessStatus: { status: number; message: string | null },
    ): void => {
      if (settled) return;
      settled = true;
      clearTimer();
      let passed = 0;
      let failed = 0;
      const failures: { name: string; status: number; message: string }[] = [];
      for (const t of tests) {
        if (t.status === 0) passed++;
        else {
          failed++;
          if (failures.length < 20) {
            failures.push({
              name: t.name,
              status: t.status,
              message: t.message ?? "",
            });
          }
        }
      }
      resolveOutcome({
        file: entry.file,
        harnessStatus: harnessStatus.status,
        harnessMessage: harnessStatus.message ?? null,
        passed,
        failed,
        failures,
      });
    };
    if (origSetTimeout !== undefined) {
      timer = origSetTimeout(() => {
        finish([], { status: 2, message: "WPT test timeout (" + String(entry.timeoutMs) + "ms)" });
      }, entry.timeoutMs);
    }
    addCompletion(finish);
    try {
      entry.run.call(globalThis);
      doneFn();
    } catch (err: unknown) {
      const msg =
        err && typeof err === "object" && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      finish([], { status: 1, message: msg });
    }
  });

  console.log("WPT_RESULT:" + JSON.stringify(outcome));
  for (const closeable of activeCloseables) {
    try { closeable.close(); } catch {}
  }
  activeCloseables.clear();
}

export async function runAll(): Promise<void> {
  const startArg = process.argv[1];
  const endArg = process.argv[2];
  const start = startArg !== undefined ? Math.max(0, Number(startArg) || 0) : 0;
  const end = endArg !== undefined ? Math.min(entries.length, Number(endArg) || entries.length) : entries.length;
  for (let i = start; i < end; i++) {
    const entry = entries[i];
    if (entry !== undefined) await runSingle(i, entry);
  }
  resetGlobals();
}

void runAll();
`;

  const runnerDeps = new Map<string, string>();
  runnerDeps.set("$wpt:testharness", "$wpt:testharness");
  runnerDeps.set("node:process", "packages/native-runtime/src/node/process.ts");
  for (const entry of compiledEntries) {
    runnerDeps.set(entry.moduleId, entry.moduleId);
  }
  if (needsFullCrypto) {
    runnerDeps.set(
      "node:crypto",
      "packages/native-runtime/src/node/crypto-streams.ts",
    );
  }
  const runnerModule = makeEsmModule("$wpt:runner", runnerSource, runnerDeps);
  modules.push(runnerModule);
  mappings.push(["$wpt:runner", "$wpt:runner"]);

  let buildMs = 0;
  try {
    const built = buildNativeCompatBinary({
      name: `wpt-${slice.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
      entrySource: 'import "$wpt:runner";\n',
      entryMappings: mappings,
      extraModules: modules,
      nodeEventLoop: needsEventLoop,
      threaded: needsEventLoop,
      managedBytes: 1024 * 1024 * 1024,
      allocationCapacity: 16 * 1024 * 1024,
      timeoutMs: options.timeoutMs ?? 60000,
      optimization: "none",
    });
    buildMs = built.buildMs;
    const isolateFlags = compiledEntries.map((entry) =>
      /Object\.defineProperty\s*\(\s*Object\.prototype/.test(
        readFileSync(resolve(wptRoot, entry.file), "utf8"),
      ),
    );
    const parsedByFile = new Map<string, WptFileOutcome>();
    try {
      let cursor = 0;
      while (cursor < compiledEntries.length) {
        // Isolate tests that install non-configurable properties on Object.prototype
        // so they execute in a clean process invocation without polluting subsequent tests.
        let runEnd = compiledEntries.length;
        if (isolateFlags[cursor]) {
          runEnd = cursor + 1;
        } else {
          for (let j = cursor + 1; j < compiledEntries.length; j++) {
            if (isolateFlags[j]) {
              runEnd = j;
              break;
            }
          }
        }
        const res = built.run(
          [String(cursor), String(runEnd)],
          options.timeoutMs ?? 60000,
        );
        let lastStarted = cursor;
        for (const line of res.stdout.split(/\r?\n/)) {
          if (line.startsWith("WPT_START:")) {
            const rest = line.slice("WPT_START:".length);
            const colon = rest.indexOf(":");
            if (colon > 0) {
              const idxNum = Number(rest.slice(0, colon));
              if (Number.isInteger(idxNum)) lastStarted = idxNum;
            }
          } else if (line.startsWith("WPT_RESULT:")) {
            const data = JSON.parse(line.slice("WPT_RESULT:".length)) as {
              file: string;
              harnessStatus: number;
              harnessMessage: string | null;
              passed: number;
              failed: number;
              failures: WptSubtestFailure[];
            };
            const status: WptFileOutcome["status"] =
              data.harnessStatus !== 0
                ? "harness-error"
                : data.failed === 0
                  ? "pass"
                  : "fail";
            parsedByFile.set(data.file, {
              file: data.file,
              slice,
              status,
              passedSubtests: data.passed,
              failedSubtests: data.failed,
              failures: data.failures,
              ...(data.harnessMessage ? { error: data.harnessMessage } : {}),
            });
          }
        }
        // Advance cursor past every completed item within [cursor, runEnd).
        while (
          cursor < runEnd &&
          parsedByFile.has(compiledEntries[cursor]!.file)
        ) {
          cursor++;
        }
        if (cursor >= runEnd) continue;
        // Record the item that crashed or timed out and resume at the next item
        // using the SAME compiled binary!
        const failedIdx = Math.max(cursor, lastStarted);
        const failedEntry = compiledEntries[failedIdx];
        if (failedEntry !== undefined && !parsedByFile.has(failedEntry.file)) {
          parsedByFile.set(failedEntry.file, {
            file: failedEntry.file,
            slice,
            status: res.kind === "timed-out" ? "timeout" : "crash",
            passedSubtests: 0,
            failedSubtests: 0,
            failures: [],
            error:
              res.kind === "exited"
                ? `exited ${res.status}: ${res.stderr.trim().slice(0, 300)}`
                : `${res.kind}: ${res.stderr.trim().slice(0, 300)}`,
          });
        }
        cursor = failedIdx + 1;
      }
    } finally {
      built.dispose();
    }

    const outcomes: WptFileOutcome[] = [];
    for (const f of files) {
      const pre = preOutcomes.get(f.file);
      if (pre !== undefined) {
        outcomes.push(pre);
        continue;
      }
      const parsed = parsedByFile.get(f.file);
      if (parsed !== undefined) {
        outcomes.push(parsed);
        continue;
      }
      outcomes.push({
        file: f.file,
        slice,
        status: "crash",
        passedSubtests: 0,
        failedSubtests: 0,
        failures: [],
        error: "missing outcome",
      });
    }
    return { buildMs, outcomes };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      buildMs,
      outcomes: files.map(
        (f) =>
          preOutcomes.get(f.file) ?? {
            file: f.file,
            slice,
            status: "compile-error",
            passedSubtests: 0,
            failedSubtests: 0,
            failures: [],
            error: message.slice(0, 400),
          },
      ),
    };
  }
}

export function runWptSlice(options: {
  readonly wptRoot: string;
  readonly slice: string;
  readonly spec: WptSliceSpec;
  readonly batchSize?: number;
  readonly limit?: number;
  readonly filter?: string;
}): WptSliceReport {
  const discovered = discoverWptSliceFiles(
    options.wptRoot,
    options.slice,
    options.spec,
  ).filter((item) =>
    options.filter ? item.file.includes(options.filter) : true,
  );
  const skippedItems = discovered.filter((d) => !d.runnable);
  let runnableItems = discovered.filter((d) => d.runnable);
  if (options.limit !== undefined) {
    runnableItems = runnableItems.slice(0, options.limit);
  }

  const outcomes: WptFileOutcome[] = skippedItems.map((item) => ({
    file: item.file,
    slice: options.slice,
    status: "skipped",
    ...(item.skipReason === undefined ? {} : { skipReason: item.skipReason }),
    passedSubtests: 0,
    failedSubtests: 0,
    failures: [],
  }));

  let totalBuildMs = 0;
  const batchSize = options.batchSize ?? 12;
  for (let i = 0; i < runnableItems.length; i += batchSize) {
    const batch = runnableItems.slice(i, i + batchSize);
    const { buildMs, outcomes: batchOutcomes } = runWptBatchNative({
      wptRoot: options.wptRoot,
      slice: options.slice,
      spec: options.spec,
      files: batch,
    });
    totalBuildMs += buildMs;
    // If a multi-file batch crashed or timed out midway, isolate remaining files individually.
    const unfinished = batchOutcomes.filter(
      (o) => o.status === "crash" || o.status === "timeout",
    );
    if (batch.length > 1 && unfinished.length > 0) {
      const doneMap = new Map(
        batchOutcomes
          .filter((o) => o.status !== "crash" && o.status !== "timeout")
          .map((o) => [o.file, o]),
      );
      for (const item of batch) {
        const done = doneMap.get(item.file);
        if (done !== undefined) {
          outcomes.push(done);
          continue;
        }
        const single = runWptBatchNative({
          wptRoot: options.wptRoot,
          slice: options.slice,
          spec: options.spec,
          files: [item],
        });
        totalBuildMs += single.buildMs;
        outcomes.push(...single.outcomes);
      }
    } else {
      outcomes.push(...batchOutcomes);
    }
  }

  let filesPassed = 0;
  let filesFailed = 0;
  let subtestsPassed = 0;
  let subtestsFailed = 0;
  for (const o of outcomes) {
    if (o.status === "pass") filesPassed++;
    else if (o.status !== "skipped") filesFailed++;
    subtestsPassed += o.passedSubtests;
    subtestsFailed += o.failedSubtests;
  }

  return {
    slice: options.slice,
    dir: options.spec.dir,
    apis: options.spec.apis,
    totalDiscovered: discovered.length,
    runnable: runnableItems.length,
    skipped: skippedItems.length,
    filesPassed,
    filesFailed,
    subtestsPassed,
    subtestsFailed,
    buildMs: totalBuildMs,
    outcomes,
  };
}

async function main(): Promise<void> {
  const manifest = loadWptManifest();
  const args = process.argv.slice(2);
  let wptRoot = resolve(manifest.defaultCheckoutDir);
  const selectedSlices: string[] = [];
  let reportPath: string | undefined;
  let limit: number | undefined;
  let batchSize = 12;
  let filter: string | undefined;
  let listOnly = false;
  let group: "wintertc" | "extra" = "wintertc";

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--wpt" && args[i + 1]) wptRoot = resolve(args[++i]!);
    else if (arg === "--slice" && args[i + 1]) selectedSlices.push(args[++i]!);
    else if (arg === "--group" && args[i + 1]) {
      const g = args[++i]!;
      if (g !== "wintertc" && g !== "extra")
        throw new Error(`Invalid --group: ${g} (expected wintertc or extra)`);
      group = g;
    } else if (arg === "--report" && args[i + 1])
      reportPath = resolve(args[++i]!);
    else if (arg === "--limit" && args[i + 1]) limit = Number(args[++i]!);
    else if (arg === "--batch" && args[i + 1]) batchSize = Number(args[++i]!);
    else if (arg === "--filter" && args[i + 1]) filter = args[++i]!;
    else if (arg === "--list") listOnly = true;
  }

  ensureSparseCheckout({
    repoUrl: manifest.repoUrl,
    commit: manifest.commit,
    targetDir: wptRoot,
    sparsePaths: manifest.sparsePaths,
  });

  const activeCatalog: Readonly<Record<string, WptSliceSpec>> =
    group === "extra" ? (manifest.extraSlices ?? {}) : manifest.slices;
  const sliceNames =
    selectedSlices.length === 0 || selectedSlices.includes("all")
      ? Object.keys(activeCatalog)
      : selectedSlices;

  if (listOnly) {
    for (const name of sliceNames) {
      const spec = activeCatalog[name];
      if (!spec) throw new Error(`Unknown WPT ${group} slice: ${name}`);
      const items = discoverWptSliceFiles(wptRoot, name, spec);
      const runnable = items.filter((i) => i.runnable).length;
      console.log(
        `${name.padEnd(22)} total=${String(items.length).padEnd(4)} runnable=${String(runnable).padEnd(4)} skipped=${items.length - runnable}`,
      );
    }
    return;
  }

  const reports: WptSliceReport[] = [];
  const discoveredBySlice = new Map<
    string,
    {
      readonly spec: WptSliceSpec;
      readonly all: readonly WptFileClassification[];
      readonly runnable: readonly WptFileClassification[];
      readonly skipped: readonly WptFileClassification[];
    }
  >();
  const combinedRunnable: WptFileClassification[] = [];
  let anyNeedsEventLoop = false;
  let anyNeedsCrypto = false;
  let anyNeedsLocalServer = false;

  for (const name of sliceNames) {
    const spec = activeCatalog[name];
    if (!spec) throw new Error(`Unknown WPT ${group} slice: ${name}`);
    const discovered = discoverWptSliceFiles(wptRoot, name, spec).filter(
      (item) => (filter ? item.file.includes(filter) : true),
    );
    const skipped = discovered.filter((d) => !d.runnable);
    let runnable = discovered.filter((d) => d.runnable);
    if (limit !== undefined) runnable = runnable.slice(0, limit);
    discoveredBySlice.set(name, { spec, all: discovered, runnable, skipped });
    combinedRunnable.push(...runnable);
    if (spec.nodeEventLoop) anyNeedsEventLoop = true;
    if (spec.localServer) anyNeedsLocalServer = true;
    if (name === "webcrypto") anyNeedsCrypto = true;
  }

  // Compile all selected runnable WPT files in one batched binary (or chunks of `batchSize`)
  // so `testharness.js` + Tint runtime preludes are compiled only once per batch.
  const effectiveBatch =
    batchSize > 0 ? batchSize : Math.max(1, combinedRunnable.length);
  const outcomeByFile = new Map<string, WptFileOutcome>();
  let totalBuildMs = 0;

  const serverInfo = anyNeedsLocalServer
    ? await spawnWptTestServerProcess({ wptRoot })
    : undefined;
  try {
    if (serverInfo !== undefined) {
      console.log(
        `Started local WPT test server at ${serverInfo.baseUrl} (WS ${serverInfo.wsUrl})`,
      );
    }
    for (let i = 0; i < combinedRunnable.length; i += effectiveBatch) {
      const chunk = combinedRunnable.slice(i, i + effectiveBatch);
      const label =
        sliceNames.length === 1
          ? sliceNames[0]!
          : `combined-${Math.floor(i / effectiveBatch) + 1}`;
      console.log(
        `\n=== Compiling WPT ${group === "extra" ? "Extra" : "WinterTC"} batch "${label}" (${chunk.length} files) ===`,
      );
      const res = runWptBatchNative({
        wptRoot,
        slice: anyNeedsCrypto ? "webcrypto" : label,
        spec: {
          dir: ".",
          apis: [],
          nodeEventLoop: anyNeedsEventLoop,
          localServer: anyNeedsLocalServer,
        },
        files: chunk,
        timeoutMs: Math.max(60000, chunk.length * 5000),
        ...(serverInfo === undefined ? {} : { serverInfo }),
      });
      totalBuildMs += res.buildMs;
      for (const o of res.outcomes) {
        outcomeByFile.set(o.file, o);
      }
    }
  } finally {
    if (serverInfo !== undefined) {
      await serverInfo.close();
    }
  }

  for (const name of sliceNames) {
    const info = discoveredBySlice.get(name)!;
    const outcomes: WptFileOutcome[] = info.skipped.map((item) => ({
      file: item.file,
      slice: name,
      status: "skipped",
      ...(item.skipReason === undefined ? {} : { skipReason: item.skipReason }),
      passedSubtests: 0,
      failedSubtests: 0,
      failures: [],
    }));
    for (const item of info.runnable) {
      const found = outcomeByFile.get(item.file);
      if (found !== undefined) {
        outcomes.push({ ...found, slice: name });
      }
    }
    let filesPassed = 0;
    let filesFailed = 0;
    let subtestsPassed = 0;
    let subtestsFailed = 0;
    for (const o of outcomes) {
      if (o.status === "pass") filesPassed++;
      else if (o.status !== "skipped") filesFailed++;
      subtestsPassed += o.passedSubtests;
      subtestsFailed += o.failedSubtests;
    }
    const report: WptSliceReport = {
      slice: name,
      dir: info.spec.dir,
      apis: info.spec.apis,
      totalDiscovered: info.all.length,
      runnable: info.runnable.length,
      skipped: info.skipped.length,
      filesPassed,
      filesFailed,
      subtestsPassed,
      subtestsFailed,
      buildMs: totalBuildMs,
      outcomes,
    };
    reports.push(report);
    console.log(
      `[WPT ${name.padEnd(14)}] files: ${report.filesPassed}/${report.runnable} pass (${report.skipped} skipped / ${report.totalDiscovered} total), subtests: ${report.subtestsPassed}/${report.subtestsPassed + report.subtestsFailed} pass`,
    );
  }

  const summary = {
    spec:
      group === "extra"
        ? "WPT Extra Supported Slices (Non-WinterTC)"
        : manifest.spec,
    group,
    wptCommit: manifest.commit,
    generatedAt: new Date().toISOString(),
    slices: reports,
  };

  if (reportPath !== undefined) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(`\nWrote WPT report: ${reportPath}`);
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  void main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
