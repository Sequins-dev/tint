# Node.js public API roadmap

The application compatibility target is the public API of Node 26.13.1.
Tint applications import built-ins through canonical `node:*` specifiers.
The roadmap starts with non-I/O modules so file and network APIs can reuse
their byte, path, event and stream semantics. The compiler's own host
requirements remain documented in [runtime host surface](runtime-host-surface.md).

## Architecture

- **F0 · ESM built-in registry.** Keep one authoritative registry of canonical
  specifiers and built-in bindings. Static import, dynamic import and re-export
  use the same module and export identities within a realm. Typed and untyped
  callers use the unified pipeline. Initialize optional libraries only when
  used. The application surface is strictly ESM, with no CommonJS loader,
  interop shim, bare built-in aliases or CommonJS entry bindings. Buffer and
  process are explicit module imports. Globals are limited to standard
  ECMAScript and Web APIs, including timeout and interval timers and console.
  Node-specific immediate timers use explicit imports.
- **F1 · System bindings.** Use internal `tint:c/*` declarations for syscalls
  and libraries. Reuse generated layouts, `OrErrno`, `ByTarget` and C views.
  Reserve `node:ffi` for the Node 26.13.1 userland API. Load versioned system
  or package-manager libraries through per-platform dynamic lookup, including
  Homebrew where applicable. Keep JS semantics in TypeScript and target facts
  in platform adapters. Preserve errno at the failing call, separate native
  error domains and keep buffers and handles alive for the duration of any
  foreign use.
- **F2 · Event loop.** Extend Tint's isolate-owned event loop, timer heap,
  microtask queues, reactor and helper pool. Keep scheduling, timers, readiness
  and dispatch amenable to later compiler and runtime intrinsics. Keep only
  the owning isolate responsible for JS execution and
  settlement. Blocking jobs exchange owned bytes and status. Readiness uses
  generation-guarded handles and per-platform poll/completion adapters.
- **F3 · Events and cancellation.** Make event maps, event names and listener
  signatures strongly typed for EventEmitter and EventTarget. Preserve full JS
  behavior through the same implementations, including mutable listeners,
  registration order, reentrancy, abort and unhandled errors. Use guards at
  specialization boundaries and share coded errors across modules.
- **Streams.** Investigate direct integration of Node and Web stream flow with
  Tint's async/await state machines and microtask scheduler. Prototype a
  backpressured typed producer/consumer pipeline with suspension and
  cancellation. Reuse the same stream lifecycle for typed and JS consumers.
  Preserve observable turn ordering, backpressure and destruction so later
  specializations can use the same semantics.

  The M1.P8 prototype uses ordinary Promise suspension for blocked readers
  and Web writers. Node callback completion and flow notifications use the
  isolate's next-tick queue. Writing below a high-water mark, waking a reader,
  and reaching a terminal state each have one implementation for typed and
  untyped callers. An optimization must preserve those transitions and their
  checkpoints, including listener reentrancy and abort cleanup.

## Milestone 1 · Straightforward non-I/O modules and foundations

| Phase     | Deliverable                                                                                                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M1.P1** | Commit the roadmap and platform link. Build F0's canonical ESM registry, lazy library initialization and shared typed/untyped identity. Remove application CommonJS shims and non-standard Buffer/process globals.                               |
| **M1.P2** | Widen `node:buffer` and standard `TextEncoder`/`TextDecoder`. Share codecs, backing and byte windows.                                                                                                                                            |
| **M1.P3** | Add `node:events` with typed EventEmitter. Add standard EventTarget, Event, CustomEvent, DOMException, AbortController and AbortSignal. Establish coded errors.                                                                                  |
| **M1.P4** | Add `node:path`, `node:path/posix`, `node:path/win32` and `node:url`. Expose standard URL and URLSearchParams, including file URL conversion. Complete before fs.                                                                                |
| **M1.P5** | Add `node:util`, `node:assert`, `node:assert/strict`, `node:string_decoder` and `node:querystring`.                                                                                                                                              |
| **M1.P6** | Widen the non-I/O `node:process` surface through explicit imports. Add `node:timers`, `node:timers/promises` and `node:console` core formatting and inspection. Use F2 for scheduling.                                                           |

> **Note (`process.argv` layout in standalone AOT executables):** Tint native executables expose the OS `argc`/`argv` vector directly: `process.argv[0]` is the executable path and user arguments start at `process.argv[1]` (matching POSIX `argv`, `node -e`, and `util.parseArgs()`'s default `argv.slice(1)`). Node scripts (`node script.mjs a b`) and Node single-executable applications insert a script path at `argv[1]` so user arguments start at `argv[2]`. Ported CLIs that unconditionally call `process.argv.slice(2)` will drop the first user argument under Tint unless adapted to `util.parseArgs()` or `process.argv.slice(1)`.
| **M1.P7** | Add public `node:os` through `tint:c/*` before fs. Widen userland `node:ffi` toward Node 26.13.1 parity. Widen `node:crypto` over dynamically loaded OpenSSL 3. Widen non-fs `node:worker_threads` features and expose standard structuredClone. |
| **M1.P8** | Add `node:stream`, `node:stream/promises` and `node:stream/web` with a correctness-focused async/await and microtask integration prototype.                                                                                                      |

## Milestone 2 · Complex non-I/O modules

Add `node:test`, then `node:vm` using per-context realms and dynamic
compilation, `node:perf_hooks`, `node:diagnostics_channel`,
`node:async_hooks` starting with AsyncLocalStorage, and `node:module`
with ESM-only utilities and hooks.

M2.P1 provides an in-process `node:test` runner. Test bodies and hooks use
the isolate's Promise, next-tick and timer scheduling. The runner executes
tests serially and reports individual results through console. Node's CLI
runner, file discovery, reporters, process isolation, snapshots and advanced
mock helpers are outside this phase. Suite registration uses synchronous
callback scope. Root teardown hooks run when the runner drains its queue.

M2.P2 adds `node:vm` to embeddings that enable managed native Script
compilation. Contexts share the isolate's agent and compiled-code arena.
Each context owns its global environment and intrinsic identities. A
contextified sandbox keeps its object identity and reflects global property
access through a distinct realm-global object. `DONT_CONTEXTIFY` exposes
the realm-global object itself. Dynamic `import()` inside VM scripts and
contexts rejects with `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING` by default,
delegates to the main loader with `USE_MAIN_CONTEXT_DEFAULT_LOADER`, and
rejects function callbacks with
`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG` (`vm.Module` is not implemented).
`createCachedData()`, `cachedData`/`produceCachedData`, and `measureMemory()`
provide honest AOT degenerate responses (empty cache buffers, `cachedDataRejected = true`
when cache bytes are supplied, and zeroed memory estimates).

M2.P4 exposes `builtinModules` and `isBuiltin()` over Tint's canonical
registry. The list includes host-supplied entries, so registry membership
does not guarantee a particular image supplies the module. Bare names and
private host capabilities are outside the registry. This is a deliberate
divergence from Node.js (where `builtinModules` includes unprefixed names
and `isBuiltin("fs")` returns `true`): Tint's `builtinModules` lists only
`node:`-prefixed specifiers and `isBuiltin()` returns `false` for bare names
to match Tint's canonical `node:`-only specifier policy.

Synchronous `registerHooks()` applies to future dynamic imports of
captured ESM modules. Hooks can redirect to another captured module and
inspect the load of a fresh target. Captured source is already compiled.
Load hooks receive a null source and replacement source is unavailable.
Static graph linking uses the image's existing edges. Async-worker
registration and CommonJS formats report coded errors.

`SourceMap` reads supplied mapping payloads, and source-map settings are
stored per isolate. Captured images have no source-map discovery or stack
remapping from these settings, so `findSourceMap()` returns `undefined`.
AOT images have no runtime compile cache, so `enableCompileCache()` validates
its options and returns `{ status: constants.compileCacheStatus.DISABLED, message }`,
`getCompileCacheDir()` returns `undefined`, and `flushCompileCache()` is a no-op.
Filesystem discovery, including `findPackageJSON()`, belongs with M3. Runtime
TypeScript stripping is deferred so this API stays independent of the dynamic
compiler service.

## Milestone 3 · File and streaming I/O

Widen `node:fs` sync operations first through `tint:c/*`, then async
callbacks, `node:fs/promises`, FileHandle, streams and watchers. Reuse
path, URL, Buffer, OS and streams from Milestone 1. Follow with
`node:child_process`, `node:tty`, `node:readline`,
`node:readline/promises` and `node:sqlite` over dynamically loaded system
or Homebrew libsqlite3. Deliver `node:zlib` as one module with synchronous,
callback and stream APIs, using M1.P8 streams and dynamically loaded system
or Homebrew zlib, Brotli and Zstd. Add stream-bound process stdio and crypto
stream widening.

M3.P1 widens `node:fs` through generated POSIX bindings for the three
native targets. The compiler's file host still uses its own narrow adapter.
Directory reads preserve raw filename bytes for buffer encoding. Synchronous
`Dir` iterates a directory snapshot, and the POSIX stat layout supplies
birth times on Darwin. Linux birth times, forced file cloning, removal retry
delays, and unusual non-UTF-8 names in recursive copy and canonicalization
remain follow-ups.

M3.P2 schedules callbacks and promises on the owning isolate and reuses the
POSIX bindings for descriptors and metadata. The current backend runs blocking
syscalls on that isolate. File operations check abort signals before starting
I/O. Moving blocking requests to an off-isolate executor and checking
cancellation between chunks remain follow-ups.

File and directory watchers sample metadata on isolate timers on all three
POSIX targets. They detect changes between samples, so transient changes can
coalesce or disappear. Kernel notifications, exact rename pairs, raw
non-UTF-8 names, and promise watcher queue options remain follow-ups. Async
directory handles iterate the M3.P1 snapshot. FileHandle line iteration
remains a follow-up.

M3.P3 adds portable ESM front ends for child processes, terminals, and
readline. Darwin and Linux use generated POSIX declarations for process
launch, wait and signal operations and for terminal modes and dimensions.
Child handles and terminal resize observations use isolate timers.
Node IPC, descriptor arrays beyond standard I/O, and Windows process
and terminal support remain follow-ups. Readline supports line input,
questions and basic terminal editing. Full key-sequence decoding and
asynchronous completion are follow-ups.

M3.P4 exposes `DatabaseSync` and `StatementSync` through the canonical
`node:sqlite` module. Opening the first database selects a system library
from the Darwin system and Homebrew paths or the Linux loader's
`libsqlite3.so.0` search. Linux native CI installs `libsqlite3-dev`,
which supplies the headers and pulls in the runtime package.

Column provenance depends on how the selected SQLite library was built.
Extension loading returns a coded error. User-defined functions and
aggregates, sessions and changesets, backup, asynchronous databases, and
Windows library discovery remain follow-ups.

M3.P5 adds the canonical ESM `node:zlib` module with persistent compression
state for zlib, gzip, raw deflate, Brotli and Zstd. Each family loads its own
versioned library on first use. Darwin uses system libz and installs Brotli
and Zstd through Homebrew in native CI. Linux native CI installs
`zlib1g-dev`, `libbrotli-dev`, and `libzstd-dev`, including the runtime sonames.
Codec callbacks settle on the isolate. Moving compression off the isolate,
Brotli shared dictionaries, and Windows library discovery remain follow-ups.

The process stdio streams expose inherited POSIX descriptors and reuse the
terminal stream classes for TTY descriptors. Reads wait for readiness before
reading and pause releases the timer's event-loop reference. Writes to pipes
currently use blocking POSIX writes, like file and terminal output. The
stream does not own its descriptor. Reactor-driven pipe I/O and Windows
stdio remain follow-ups.

The OpenSSL 3 stream façade shares the digest contexts with synchronous crypto.
Hash and Hmac emit their digest on flush. Cipheriv and Decipheriv stream EVP
output and support authentication tags for GCM and ChaCha20-Poly1305. Sign and
Verify accept unencrypted PEM keys and buffer the message until the key is
supplied. Encrypted keys, KeyObject, RSA padding options, the remaining AEAD
modes, and automatic reclamation of abandoned cipher and codec contexts remain
follow-ups. The existing synthetic crypto conformance host retains its
blocking-pool integration. The source-backed façade schedules PBKDF2 on the
isolate until that pool is exposed to source-backed built-ins.

## Milestone 4 · Network I/O

| Phase | Scope                                                                               |
| ----- | ----------------------------------------------------------------------------------- |
| M4.P1 | F2 descriptor readiness, TCP and Unix-domain `node:net`, and `node:dns[/promises]`. |
| M4.P2 | `node:http`.                                                                        |
| M4.P3 | `node:tls` over dynamically loaded OpenSSL 3, `node:https`, and `node:dgram`.       |
| M4.P4 | `node:http2`, fetch, Headers, Request, Response, WebSocket and EventSource.         |

M4.P1 extends kqueue and epoll with read, write, EOF and hangup/error
readiness. Changing interests advances the registration generation, so
queued notifications cannot cross descriptor reuse. Handles retain the
isolate independently of their current interests.

The initial TCP and Unix socket implementation shares the stream
Duplex lifecycle and uses readiness to resume partial writes. Windows
networking, descriptor adoption, BlockList, clustered servers, IPv6
zone IDs, and address racing for hostnames are follow-ups.

DNS lookup and lookupService call the POSIX system resolver on the owning
isolate. The callback and Promise APIs settle asynchronously, but the
system call can block. Resolver server configuration is stored per
instance. DNS wire queries, configured-server routing, and off-isolate
name resolution remain follow-ups. The exposed wire methods report
`ENOTIMP` until a wire resolver is available. Native conformance fixtures
use loopback, numeric addresses and the system hosts configuration.

M4.P2 adds canonical ESM `node:http` on the existing TCP and Unix socket
and stream lifecycle. A shared incremental HTTP/1 parser bounds headers
and trailers, drives body reads under stream backpressure, checks framing
before dispatch, and hands off the socket and buffered bytes for upgrades and
CONNECT. Persistent server exchanges run in response order. The Agent caps
active sockets, queues requests, and expires or unreferences idle sockets.

The initial slice uses strict HTTP/1 parsing and per-connection timers.
The insecure parser, environment-driven proxy routing, alternate header
serialization policies, and the wider set of Node HTTP tuning knobs are
follow-ups. TLS and HTTPS are in M4.P3.

M4.P3 adds ESM `node:tls`, `node:https`, and `node:dgram`. TLS uses
OpenSSL memory BIOs over ordinary Tint sockets. It loads the versioned
`libssl` beside the selected OpenSSL 3 `libcrypto` and rejects mixed
providers. The default trust policy uses OpenSSL's system trust paths.
Explicit CA lists replace that store. HTTPS reuses HTTP framing and Agent
pooling, with connection keys scoped to TLS credentials and verification
settings. UDP shares the descriptor reactor and uses generated POSIX
socket bindings on all three targets.

The initial TLS surface accepts PEM credentials and synchronous SNI
context selection. PKCS#12, encrypted keys, asynchronous SNI selection,
session resumption, and bundled root enumeration remain follow-ups.
Winsock and Windows trust-store integration remain platform follow-ups.

M4.P4 adds the ESM `node:http2` stream API over TCP prior knowledge and
TLS with `h2` ALPN. The implementation shares Tint sockets and Duplex
streams, with connection and stream windows, multiplexing, HPACK decoding,
and bounded header blocks. The Node application realm exposes `fetch`,
`Headers`, `Request`, `Response`, `WebSocket`, and `EventSource`. Fetch
uses the HTTP/HTTPS client and Web streams. WebSocket uses the HTTP
upgrade handoff and EventSource reads UTF-8 event streams through fetch.
Body handling accepts Blob, File, and FormData alongside byte and Web
stream inputs.

HTTP/2 server push, the HTTP/1 compatibility request and response API,
HTTP/1 fallback negotiation, and the full session tuning API are follow-ups.
The Web networking slice covers HTTP(S), WS(S), and server-sent events.
WebSocket compression extensions, Fetch content decoding, multipart response
parsing, and Undici dispatcher integration remain follow-ups. The pinned
Node 26.13.1 peer enables `--experimental-eventsource` for the EventSource
comparison.

## Validation and delivery

Rebase on current `origin/main` and open one focused PR per phase. Report
the PR URL and head SHA to the orchestrator, then pause until the orchestrator
confirms three-target CI passed and the PR was squash-merged into `main`.
Start the next phase from the updated `main`. The targets are Darwin arm64,
Linux arm64 and Linux x86-64. Preserve Windows as a distinct
platform boundary. Record typed-only, untyped and mixed native coverage,
module identity, errors and supported overloads for each slice. Use tagged
Node tests or explicitly scoped public case extracts as the behavioral
oracle. Keep application conformance distinct from Node-host tooling and
Test262.

Prioritize Node 26.13.1 correctness and conformance, strong typing and clean
architecture across all four milestones. Keep implementations suitable for
later optimization. The separate performance discovery and Central Builder
pipeline owns hot-path tuning and benchmarks after higher-priority performance
work. Phase PRs are gated on correctness and conformance.

Before opening a PR, run `pnpm build && pnpm typecheck && pnpm boundaries &&
pnpm format:check`. Register new tests in `tools/check-test-files.json`
and tools tests in `tools/gate/test-costs.json`. Verify registrations with
`node --test tools/check-test-files.test.ts`. Run
`node --test tools/script-runtime-surface.test.ts` when touching foundation,
JS runtime or script runtime modules. Exercise relevant native fixtures
under LLDB with entry and exit assertions and the shared gate lock. The
orchestrator owns CI monitoring and squash merges.

[Node 26.13.1 API](https://nodejs.org/download/release/v26.13.1/docs/api/index.html)
· [Unified pipeline](unified-pipeline.md) · [Event loop](design-event-loop.md)
· [Native FFI](native-ffi.md) · [Platform roadmap](platform-roadmap.md)
