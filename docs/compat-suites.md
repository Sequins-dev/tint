# External Compatibility Suites (WPT, CITGM, Node.js Core, Full Test262)

Tint validates runtime and ecosystem compatibility against external upstream
suites executed **unchanged** through native binaries under LLDB:

1. **WinterTC (ECMA-429 Minimum Common Web Platform API) WPT Slice** — `web-platform-tests/wpt`
2. **Extra WPT Slices (Non-WinterTC)** — supported Web Platform APIs tracked separately from ECMA-429 alignment
3. **CITGM (Canary in the Gold Mine)** — `nodejs/citgm` popular npm ecosystem packages
4. **Node.js Core Public-API Suite** — `nodejs/node` `test/parallel/`
5. **Full Sharded Native Test262** — `tc39/test262` (separate compilation units)

All suites pull pinned commits **on demand** via `git` sparse/shallow checkouts
into gitignored `.tint-bootstrap/` or `$RUNNER_TEMP` (no git submodules). Every
harness preserves the full upstream inventory in the denominator and stores each
completed run in an immutable JSON report under `docs/results/`.

### Daily & Weekly CI Automation

All compatibility suites run daily (08:00 UTC) and on manual `workflow_dispatch`
(selectable per suite via `suite`: `all`, `wpt`, `wpt-extended`, `wpt-extra`,
`citgm`, `citgm-full`, `node-core`, `test262`, plus optional
`test262_selection`) via [daily.yml](../.github/workflows/daily.yml) on
`ubuntu-24.04-arm`. The workflow uses
[compat-ci-summary.ts](../tools/compat-ci-summary.ts) to emit GitHub Step
Summaries with baseline deltas, enforce regression floors across WinterTC WPT
(all 18/18 ECMA-429 groups), Extra WPT, curated & full 76-package CITGM, and
Node.js core, and upload JSON reports as artifacts.

Weekly comparative benchmarks against Node.js run every Sunday (06:00 UTC) and
on manual `workflow_dispatch` via
[weekly-bench.yml](../.github/workflows/weekly-bench.yml) across 14 parallel
subsystem groups on `ubuntu-24.04-arm`, producing an aggregated JSON + Markdown
scorecard.

---

## 1. WinterTC WPT Slice (ECMA-429)

- **Runner:** [wpt-wintertc.ts](../tools/wpt-wintertc.ts) (`--group wintertc`)
- **Manifest:** [wpt-wintertc-manifest.json](../tools/wpt-wintertc-manifest.json) (ECMA-429 API list, pinned WPT commit `c154e12b61df783fb65da501f1b414c4a35db3bb`)
- **Latest report:** [wpt-wintertc-v3.json](results/wpt-wintertc-v3.json) (previous: [v1](results/wpt-wintertc-baseline-v1.json), [v2](results/wpt-wintertc-v2.json))

### Usage

```sh
# List discovered vs runnable files across configured WinterTC slices
node tools/wpt-wintertc.ts --list

# Run WinterTC slices natively under LLDB (fetches sparse WPT into .tint-bootstrap/wpt on first run)
NODE_OPTIONS=--max-old-space-size=16384 node tools/wpt-wintertc.ts \
  --group wintertc --batch 120 --slice abort --slice url --slice encoding \
  --report docs/results/wpt-wintertc-run.json
```

### Current Summary (v3 — 11 Slices, 111 Runnable Files)

Total: **14,876 / 14,877 subtests passed (99.993%)**, **109 / 111 runnable files passed (98.2%)**, **9 / 11 slices at strict 100.0%** (up from 14,317 / 14,877 / 96.2% in v1).

| Slice           | Runnable / Discovered | Files Passed | Subtests Passed          | Notes                                                                                                                                                                              |
| --------------- | --------------------- | ------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `abort`         | 4 / 4                 | 4 / 4        | 35 / 35 (100.0%)         | Clean pass                                                                                                                                                                         |
| `atob`          | 1 / 1                 | 1 / 1        | 380 / 380 (100.0%)       | Clean pass                                                                                                                                                                         |
| `console`       | 6 / 7                 | 6 / 6        | 23 / 23 (100.0%)         | Clean pass (including 10M-element `console-log-large-array`)                                                                                                                       |
| `encoding`      | 33 / 38               | 33 / 33      | 11,644 / 11,644 (100.0%) | Clean pass                                                                                                                                                                         |
| `events`        | 9 / 9                 | 9 / 9        | 41 / 41 (100.0%)         | Clean pass                                                                                                                                                                         |
| `hr-time`       | 2 / 3                 | 2 / 2        | 7 / 7 (100.0%)           | Clean pass                                                                                                                                                                         |
| `microtask`     | 2 / 2                 | 2 / 2        | 6 / 6 (100.0%)           | Clean pass                                                                                                                                                                         |
| `timers`        | 9 / 10                | 9 / 9        | 12 / 12 (100.0%)         | Clean in v3 snapshot; `main` retains Node.js's 1ms minimum clamp (`zero-settimeout.any.js` conflicts with Node `setTimeout(fn, 0)` parity tested by `m1p6-process-timers-console`) |
| `url`           | 22 / 25               | 22 / 22      | 2,304 / 2,304 (100.0%)   | Clean pass                                                                                                                                                                         |
| `compression`   | 17 / 20               | 16 / 17      | 301 / 301 (100.0%)       | Only `compression-with-detach.any.js` exits 70                                                                                                                                     |
| `es-exceptions` | 6 / 6                 | 5 / 6        | 123 / 124 (99.2%)        | 1 upstream WPT subtest conflicts with ECMA-262 & Test262 `SetterThatIgnoresPrototypeProperties` throwing `TypeError` on `Error.prototype`                                          |

### Extended WinterTC Summary (v2 — Remaining 7 ECMA-429 Groups, 403 Runnable / 423 Discovered Files)

- **Latest report:** [wpt-wintertc-extended-v2.json](results/wpt-wintertc-extended-v2.json) (previous: [v1](results/wpt-wintertc-extended-v1.json))

Together with the 11 core slices above, all **18 / 18 ECMA-429 WinterTC groups** are exercised natively in CI (`wpt-wintertc` + `wpt-wintertc-extended`, totaling **30,477 / 41,745 subtests passed (73.0%)** across 514 runnable files, with **11 / 18 groups at strict 100.0%**).

Total (remaining 7 slices): **15,601 / 26,868 subtests passed (58.1%)**, **196 / 403 runnable files passed (48.6%)** (up from 12,692 / 24,878 subtests and 83 / 318 files in v1).

| Slice              | Runnable / Discovered | Files Passed | Subtests Passed         | Notes                                                                                                                                                                                                              |
| ------------------ | --------------------- | ------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fileapi`          | 33 / 36               | 33 / 33      | 457 / 457 (100.0%)      | Clean pass (`Blob`, `File`, `FileReader`, `URL.createObjectURL`, `blob:` fetch, BYOB `Blob.stream()`, `Blob.textStream()`)                                                                                         |
| `urlpattern`       | 7 / 7                 | 7 / 7        | 815 / 815 (100.0%)      | Clean pass (full WHATWG `URLPattern`, `hasRegExpGroups`, `compareComponent`, `generate`)                                                                                                                           |
| `webmessaging`     | 25 / 28               | 24 / 25      | 65 / 66 (98.5%)         | All non-tentative tests pass; only browser-only `user-activation.tentative.any.js` fails                                                                                                                           |
| `structured-clone` | 1 / 1                 | 0 / 1        | 134 / 137 (97.8%)       | All transferable/uncloneable platform object tests pass (`MessagePort`, `ReadableStream`, `Response`); remaining 3 are `OffscreenCanvas`/`ImageBitmap` (2) and upstream WPT SAB `instanceof ArrayBuffer` check (1) |
| `streams`          | 72 / 73               | 39 / 72      | 975 / 1,060 (92.0%)     | `ReadableStream`, `WritableStream`, `TransformStream`, BYOB, `pipeTo`/`pipeThrough`, async iteration                                                                                                               |
| `fetch`            | 133 / 143             | 47 / 133     | 1,000 / 1,847 (54.1%)   | `body` 37/37 (100%), `headers` 217/223 (97.3%), `response` 218/224 (97.3%); enabling `localServer` unlocked 84 additional CORS/redirect/server `.py` tests                                                         |
| `webcrypto`        | 132 / 135             | 46 / 132     | 12,155 / 22,486 (54.1%) | All 14/14 core `serialization` files pass; remaining gaps concentrated in 39 `modern-algos` Level-2 files (ChaCha20-Poly1305, AES-OCB, ML-KEM, ML-DSA, Argon2, KMAC, SHA3)                                         |

---

## 2. Extra WPT Slices (Non-WinterTC)

Supported Web Platform APIs outside ECMA-429 are run in a **separate** job and
report so WinterTC alignment stays cleanly isolated. Slices requiring WPT's
HTTP/SSE/WebSocket endpoints (`websockets`, `eventsource`) run against our
test-only local server [wpt-test-server.ts](../tools/wpt-test-server.ts)
(started automatically in a dedicated Node child process).

- **Runner:** [wpt-wintertc.ts](../tools/wpt-wintertc.ts) (`--group extra`)
- **Test server:** [wpt-test-server.ts](../tools/wpt-test-server.ts) (HTTP/SSE handlers, `?pipe=sub` / `.sub.js` template expansion, RFC 6455 WebSocket upgrade endpoints)
- **Latest report:** [wpt-extra-v2.json](results/wpt-extra-v2.json) (previous: [v1](results/wpt-extra-baseline-v1.json))

### Usage

```sh
NODE_OPTIONS=--max-old-space-size=16384 node tools/wpt-wintertc.ts \
  --group extra --batch 0 \
  --slice user-timing --slice performance-timeline --slice websockets --slice eventsource \
  --report docs/results/wpt-extra-run.json
```

### Current Summary (v2 — 4 Slices, 141 Runnable / 160 Discovered Files)

Total: **245 / 247 subtests passed (99.2%)**, **139 / 141 runnable files passed (98.6%)**, **3 / 4 slices at strict 100.0%** (up from 107 / 147 subtests, 27 / 48 runnable files in v1).

| Slice                  | Runnable / Discovered | Files Passed | Subtests Passed  | Notes                                                                                                                                                                                              |
| ---------------------- | --------------------- | ------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user-timing`          | 20 / 21               | 20 / 20      | 81 / 81 (100.0%) | Clean pass (`PerformanceMark`, `PerformanceMeasure`); 1 skipped (`idlharness`)                                                                                                                     |
| `performance-timeline` | 18 / 21               | 18 / 18      | 36 / 36 (100.0%) | Clean pass (`PerformanceEntry`, `PerformanceObserver`); 3 skipped (`idlharness`, browser Resource Timing, window-only)                                                                             |
| `websockets`           | 65 / 80               | 65 / 65      | 87 / 87 (100.0%) | Clean pass against local RFC 6455 WS server; 15 skipped (9 tentative `WebSocketStream`, `idlharness`, PAC proxy, `.https`, sync XHR, `new Worker`, `targetAddressSpace` PNA)                       |
| `eventsource`          | 38 / 38               | 36 / 38      | 41 / 43 (95.3%)  | All semantic SSE tests pass (BOM, UTF-8 `Last-Event-ID`, redirects, MIME, `isTrusted`); 2 wall-clock `±25%` 3s retry-timer tests (`format-field-retry*`) sensitive to stop-the-world GC under LLDB |

---

## 3. CITGM (Ecosystem Packages)

- **Runner:** [citgm-runner.ts](../tools/citgm-runner.ts)
- **Manifest:** [citgm-manifest.json](../tools/citgm-manifest.json) (pinned `nodejs/citgm` commit `09cae90a3c32e9dd2e46166339b9a4b1510c6065`, classifying all 76 official CITGM packages)
- **Latest report:** [citgm-v2.json](results/citgm-v2.json) (previous: [v1](results/citgm-baseline-v1.json))

### Usage

```sh
# Run all pinned CITGM packages natively under LLDB (clones on demand into .tint-bootstrap/citgm/)
NODE_OPTIONS=--max-old-space-size=16384 node tools/citgm-runner.ts \
  --report docs/results/citgm-run.json

# Run a single package
NODE_OPTIONS=--max-old-space-size=16384 node tools/citgm-runner.ts --pkg semver
```

### Current Summary (v2 — 6 Packages, 73 Test Files)

Total: **73 / 73 files passed (100.0%)**, **23,497 / 23,497 assertions passed (100.0%)** (up from 67 / 73 files, 91.8% in v1).

| Package         | Adapter | Files Passed | Cases Passed             | Notes                                                                                      |
| --------------- | ------- | ------------ | ------------------------ | ------------------------------------------------------------------------------------------ |
| `inherits`      | `tap`   | 3 / 3        | 39 / 39 (100.0%)         | Clean pass                                                                                 |
| `isarray`       | `tape`  | 1 / 1        | 28 / 28 (100.0%)         | Clean pass                                                                                 |
| `minimist`      | `tape`  | 16 / 16      | 171 / 171 (100.0%)       | Clean pass                                                                                 |
| `on-finished`   | `mocha` | 1 / 1        | 41 / 41 (100.0%)         | Clean pass (HTTP pipelining, `upgrade`, `httpAllowHalfOpen`, streaming chunk-size errors)  |
| `end-of-stream` | `tape`  | 1 / 1        | 18 / 18 (100.0%)         | Clean pass (`_readableState`/`_writableState` live views)                                  |
| `semver`        | `tap`   | 51 / 51      | 23,200 / 23,200 (100.0%) | Clean pass (including 500k-char `whitespace.js` via RegExp pre-scans & fast `splitRegExp`) |

### Full Upstream CITGM (All 76 / 76 Packages, Zero Exclusions)

- **Runner:** [citgm-full.ts](../tools/citgm-full.ts)
- **Native `node` CLI shim:** [tint-node-shim.ts](../tools/tint-node-shim.ts)

In addition to the fast curated 6-package 100%-pass regression gate above,
`tools/citgm-full.ts` fetches pinned `nodejs/citgm` on demand, loads **all 76
packages** from `lib/lookup.json` with **zero exclusions** (keeping all 76
packages, including native-addon packages, in the denominator), installs each
package with the host package manager, and executes each package's **unmodified**
upstream test scripts with `PATH` prepended by `tint-node-shim.ts` (compiling
and running every `node` invocation natively via Tint with no Node.js execution
fallback).

In [daily.yml](../.github/workflows/daily.yml), `citgm-full` runs sharded 4 ways
(`--shard 1/4`..`4/4`) and merges all 76 package outcomes into a single
scorecard via `tools/compat-ci-summary.ts --kind citgm-full --merge-dir ...`.

```sh
# Run a single unmodified upstream CITGM package natively
node tools/citgm-full.ts --pkg isarray

# Run shard 1 of 4 across all 76 upstream packages
node tools/citgm-full.ts --shard 1/4 --report .tint-bootstrap/citgm-full-shard-1.json
```

---

## 4. Node.js Core Public-API Suite

- **Runner:** [node-core-suite-runner.ts](../tools/node-core-suite-runner.ts)
- **Manifest:** [node-core-manifest.json](../tools/node-core-manifest.json) (pinned `nodejs/node` `v24.12.0` / `70f6b58ac655234435a99d72b857dd7b316d34bf`)
- **Latest baseline:** [node-core-baseline-v1.json](results/node-core-baseline-v1.json)

To test **API behavior equivalence** rather than V8/Node internals, the runner mechanically classifies **100% of all 15 offline JS/ESM test directories** in `nodejs/node/test/` (`test/parallel/`, `test/es-module/`, `test/sequential/`, `test/async-hooks/`, `test/module-hooks/`, `test/test-runner/`, `test/pummel/`, `test/client-proxy/`, `test/pseudo-tty/`, `test/wasi/`, `test/wpt/`, `test/known_issues/`, `test/report/`, `test/abort/`, `test/system-ca/`) across **131 configured categories** (4,735 discovered / 3,383 runnable, 0 missing files, 0 duplicates — including a `parallel-other` `excludeCovered` catch-all for `test/parallel/`) into runnable public-API tests vs explicitly accounted exclusions (`excluded-internals`, `excluded-node-flags`, `excluded-cli-spawn`, `excluded-v8-or-vm`, `excluded-deprecated-domain`, `excluded-common-helper-or-fixture`), retaining every discovered file in the report denominator. `test/common/index.{js,mjs}`, `test/common/tmpdir.{js,mjs}`, `test/common/fixtures.{js,mjs}` (backed by sparse-checked-out `/test/fixtures`), `test/common/tls.js`, and a CJS root `package.json` are overlaid in-memory through `FileHost` so zero upstream bytes are modified. In [daily.yml](../.github/workflows/daily.yml), `node-core` runs sharded 8 ways (`--shard 1/8`..`8/8`) and merges all category reports via `tools/compat-ci-summary.ts --kind node-core --merge-dir ...`.

In addition to upstream tests, PR CI runs dedicated Node.js-oracle vs native-LLDB differential parity tests for:

- **API surface reflection diff:** [node-surface-diff.test.ts](../tools/node-surface-diff.test.ts) (reflects over 34 core `node:*` modules, `globalThis` Web/Node globals, and prototype inheritance chains in both Node.js and native Tint)
- **Error codes & negative paths:** [node-error-codes-parity.test.ts](../tools/node-error-codes-parity.test.ts) (`(err.name, err.code)` parity across `fs`, `fs/promises`, `url`, `buffer`, `path`, `events`, `util`, `stream`, `zlib`, `v8`, `net`, `http`)
- **Event loop phase ordering & `AsyncLocalStorage`:** [node-event-loop-als-parity.test.ts](../tools/node-event-loop-als-parity.test.ts) (`process.nextTick` vs microtasks vs timers, `setImmediate` before `setTimeout(0)` inside I/O, nested `setImmediate`, `ref`/`unref`, and concurrent `AsyncLocalStorage` propagation across async boundaries + `snapshot()` + `enterWith()`)
- **Process lifecycle & stdio:** [node-process-lifecycle-parity.test.ts](../tools/node-process-lifecycle-parity.test.ts) (`process.env`, `stdout`/`stderr`, `unhandledRejection`, `exitCode`, `beforeExit`, `hrtime.bigint`, `uptime`)

### Usage

```sh
# Inspect discovered vs runnable counts across all 131 configured categories
node tools/node-core-suite-runner.ts --list

# Run shard 1 of 8 natively under LLDB
NODE_OPTIONS=--max-old-space-size=16384 node tools/node-core-suite-runner.ts \
  --batch 80 --shard 1/8 \
  --report .tint-bootstrap/node-core-shard-1.json

# Run selected categories natively under LLDB
NODE_OPTIONS=--max-old-space-size=16384 node tools/node-core-suite-runner.ts \
  --batch 100 --category querystring --category path --category url \
  --report docs/results/node-core-run.json
```

### Baseline v1 Summary (11 Core Categories, 247 Discovered / 185 Runnable Files)

Total: **71 / 185 runnable files passed (38.4%)**, 62 mechanically excluded, 3 isolated `compile-error` (`node:worker_threads`), 7 crashes, 2 timeouts, 100 assertion failures.

| Category              | Passed / Runnable | Excluded / Total | Primary Failure Themes                                                                                         |
| --------------------- | ----------------- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `path`                | 12 / 15 (80.0%)   | 2 / 17           | `win32.join` device-name edge case; `ERR_INVALID_ARG_TYPE` message wording                                     |
| `assert`              | 9 / 13 (69.2%)    | 6 / 19           | `assert.CallTracker` constructor missing (3 files); `test-assert-async` diff wording                           |
| `url`                 | 8 / 12 (66.7%)    | 2 / 14           | `ERR_MISSING_ARGS` on `URL.revokeObjectURL()`; `urlToHttpOptions`; legacy `url.resolve`                        |
| `querystring`         | 2 / 3 (66.7%)     | 1 / 4            | Surrogate `URIError` code `ERR_INVALID_URI`                                                                    |
| `string-decoder`      | 2 / 3 (66.7%)     | 0 / 3            | `test-string-decoder.js` `TypeError`                                                                           |
| `async-local-storage` | 5 / 8 (62.5%)     | 1 / 9            | Async HTTP settle window (2 files); `AsyncLocalStorage.snapshot()` store loss                                  |
| `console`             | 9 / 21 (42.9%)    | 1 / 22           | `console.count`, `console.group`, bound method `.name`, `diagnostics_channel`                                  |
| `buffer`              | 18 / 51 (35.3%)   | 15 / 66          | Error message wording diffs (codes match), `.buffer` view checks, 4GB heap cap test                            |
| `util`                | 3 / 11 (27.3%)    | 15 / 26          | `ERR_INVALID_ARG_TYPE` message wording, getter inspect formatting, `isDeepStrictEqual`                         |
| `events`              | 1 / 4 (25.0%)     | 5 / 9            | `getMaxListeners` default on EventTarget/EventEmitter, listener count edge case                                |
| `timers`              | 2 / 44 (4.5%)     | 14 / 58          | Global `setTimeout`/`clearTimeout`/`setInterval`/`clearInterval` not injected into CJS without explicit import |

---

## 5. Weekly Comparative Benchmarks (Tint vs. Node.js)

- **Runner:** [comparative-bench.ts](../tools/comparative-bench.ts)
- **Workloads:** [benchmarks/comparative/groups/](../benchmarks/comparative/groups/) (14 subsystem groups)
- **Workflow:** [weekly-bench.yml](../.github/workflows/weekly-bench.yml) (Sundays 06:00 UTC + manual `workflow_dispatch`)

Every benchmark uses **public JavaScript/TypeScript APIs only** (zero `@tint/*`
imports) so the exact same source file runs identically in Node.js and as a
compiled native Tint binary. Each workload emits a deterministic checksum that
the runner verifies for exact equality between Node.js and Tint across
alternating interleaved rounds on the same host.

### Subsystem Groups (14 Parallel CI Matrix Jobs)

1. `startup` — cold process launch (`startup-hello.ts` pure typed + `startup-runtime.mjs` URL/JSON)
2. `language-typed` — pure typed AOT TypeScript kernels (`fib`, `sieve`, `numeric`, `convolution`, `class-alloc-and-dot`, `dense-object-array-read`, `map-set-ops`)
3. `language-untyped` — identical untyped JavaScript twin (`language-js.mjs`) to measure the typed-vs-untyped gap directly
4. `strings-regexp` — string ops, regex search/replace/split, Unicode normalization
5. `json` — small/medium/large `JSON.parse` & `JSON.stringify`
6. `buffer-encoding` — `Buffer` hex/base64/UTF-8, `TextEncoder`/`TextDecoder`, `atob`/`btoa`
7. `url-web` — `URL`, `URLSearchParams`, `structuredClone`, `EventTarget`, `AbortController`
8. `crypto` — SHA-256/512, HMAC, PBKDF2, AES-GCM, `randomBytes`, `randomUUID`, WebCrypto `SubtleCrypto`
9. `zlib` — gzip, deflate, brotli, CRC32
10. `fs-path` — `node:path` resolution/normalization + temp-dir `node:fs` read/write/stat/readdir
11. `streams` — Node.js `Readable`/`Transform`/`Writable` pipelines + Web `ReadableStream`/`TransformStream`
12. `events-timers` — `EventEmitter`, `AsyncLocalStorage`, `queueMicrotask`, timers
13. `net-http-sqlite` — loopback TCP echo, loopback HTTP GET/POST, in-memory `node:sqlite` queries
14. `worker-threads` — `node:worker_threads` spawn + `postMessage` round-trips

### Usage

```sh
# Run one comparative group locally (alternating Node vs native Tint rounds)
node tools/comparative-bench.ts --group language-typed --rounds 3

# Run startup latency comparison and write JSON + Markdown reports
node tools/comparative-bench.ts --group startup --rounds 5 \
  --report .tint-bootstrap/bench-startup.json \
  --markdown .tint-bootstrap/bench-startup.md

# Merge sharded group JSON reports into one scorecard
node tools/comparative-bench.ts --merge .tint-bootstrap/bench-reports \
  --report .tint-bootstrap/weekly-scorecard.json \
  --markdown .tint-bootstrap/weekly-scorecard.md
```
