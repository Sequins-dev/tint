# External Compatibility Suites (CITGM, Node.js Core, Full Test262)

Tint validates runtime and ecosystem compatibility against external upstream
suites executed **unchanged** through native binaries under LLDB:

1. **CITGM (Canary in the Gold Mine)** — `nodejs/citgm` popular npm ecosystem packages
2. **Node.js Core Public-API Suite** — `nodejs/node` `test/parallel/`
3. **Full Sharded Native Test262** — `tc39/test262` (separate compilation units)

All suites pull pinned commits **on demand** via `git` sparse/shallow checkouts
into gitignored `.tint-bootstrap/` or `$RUNNER_TEMP` (no git submodules). Every
harness preserves the full upstream inventory in the denominator and stores each
completed run in an immutable JSON report under `docs/results/`.

### Daily CI Automation

All suites run daily (08:00 UTC) and on manual `workflow_dispatch` (selectable
per suite via `suite`: `all`, `citgm`, `node-core`, `test262`, plus optional
`test262_selection`) via [daily.yml](../.github/workflows/daily.yml) on
`ubuntu-24.04-arm`. The workflow uses
[compat-ci-summary.ts](../tools/compat-ci-summary.ts) to emit GitHub Step
Summaries with baseline deltas, enforce 100%-passing regression floors on CITGM,
and upload JSON reports as artifacts.

---

## 1. CITGM (Ecosystem Packages)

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

| Package | Adapter | Files Passed | Cases Passed | Notes |
| --- | --- | --- | --- | --- |
| `inherits` | `tap` | 3 / 3 | 39 / 39 (100.0%) | Clean pass |
| `isarray` | `tape` | 1 / 1 | 28 / 28 (100.0%) | Clean pass |
| `minimist` | `tape` | 16 / 16 | 171 / 171 (100.0%) | Clean pass |
| `on-finished` | `mocha` | 1 / 1 | 41 / 41 (100.0%) | Clean pass (HTTP pipelining, `upgrade`, `httpAllowHalfOpen`, streaming chunk-size errors) |
| `end-of-stream` | `tape` | 1 / 1 | 18 / 18 (100.0%) | Clean pass (`_readableState`/`_writableState` live views) |
| `semver` | `tap` | 51 / 51 | 23,200 / 23,200 (100.0%) | Clean pass (including 500k-char `whitespace.js` via RegExp pre-scans & fast `splitRegExp`) |

---

## 2. Node.js Core Public-API Suite

- **Runner:** [node-core-suite-runner.ts](../tools/node-core-suite-runner.ts)
- **Manifest:** [node-core-manifest.json](../tools/node-core-manifest.json) (pinned `nodejs/node` `v24.12.0` / `70f6b58ac655234435a99d72b857dd7b316d34bf`)
- **Latest baseline:** [node-core-baseline-v1.json](results/node-core-baseline-v1.json)

To test **API behavior equivalence** rather than V8/Node internals, the runner mechanically classifies `test/parallel/` files into runnable public-API tests vs explicitly accounted exclusions (`excluded-internals`, `excluded-node-flags`, `excluded-cli-spawn`, `excluded-v8-or-vm`, `excluded-deprecated-domain`, `excluded-common-helper-or-fixture`, `excluded-esm-common-mjs`), retaining every discovered file in the report denominator. `test/common/index.js`, `test/common/tmpdir.js`, and a CJS root `package.json` are overlaid in-memory through `FileHost` so zero upstream bytes are modified.

### Usage

```sh
# Inspect discovered vs runnable counts across all 17 configured categories
node tools/node-core-suite-runner.ts --list

# Run selected categories natively under LLDB
NODE_OPTIONS=--max-old-space-size=16384 node tools/node-core-suite-runner.ts \
  --batch 100 --category querystring --category path --category url \
  --report docs/results/node-core-run.json
```

### Baseline v1 Summary (11 Core Categories, 247 Discovered / 185 Runnable Files)

Total: **71 / 185 runnable files passed (38.4%)**, 62 mechanically excluded, 3 isolated `compile-error` (`node:worker_threads`), 7 crashes, 2 timeouts, 100 assertion failures.

| Category | Passed / Runnable | Excluded / Total | Primary Failure Themes |
| --- | --- | --- | --- |
| `path` | 12 / 15 (80.0%) | 2 / 17 | `win32.join` device-name edge case; `ERR_INVALID_ARG_TYPE` message wording |
| `assert` | 9 / 13 (69.2%) | 6 / 19 | `assert.CallTracker` constructor missing (3 files); `test-assert-async` diff wording |
| `url` | 8 / 12 (66.7%) | 2 / 14 | `ERR_MISSING_ARGS` on `URL.revokeObjectURL()`; `urlToHttpOptions`; legacy `url.resolve` |
| `querystring` | 2 / 3 (66.7%) | 1 / 4 | Surrogate `URIError` code `ERR_INVALID_URI` |
| `string-decoder` | 2 / 3 (66.7%) | 0 / 3 | `test-string-decoder.js` `TypeError` |
| `async-local-storage` | 5 / 8 (62.5%) | 1 / 9 | Async HTTP settle window (2 files); `AsyncLocalStorage.snapshot()` store loss |
| `console` | 9 / 21 (42.9%) | 1 / 22 | `console.count`, `console.group`, bound method `.name`, `diagnostics_channel` |
| `buffer` | 18 / 51 (35.3%) | 15 / 66 | Error message wording diffs (codes match), `.buffer` view checks, 4GB heap cap test |
| `util` | 3 / 11 (27.3%) | 15 / 26 | `ERR_INVALID_ARG_TYPE` message wording, getter inspect formatting, `isDeepStrictEqual` |
| `events` | 1 / 4 (25.0%) | 5 / 9 | `getMaxListeners` default on EventTarget/EventEmitter, listener count edge case |
| `timers` | 2 / 44 (4.5%) | 14 / 58 | Global `setTimeout`/`clearTimeout`/`setInterval`/`clearInterval` not injected into CJS without explicit import |
