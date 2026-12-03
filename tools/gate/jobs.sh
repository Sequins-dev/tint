# The validation gate's jobs, sourced after common.sh. The local gates run
# them in sequence on one host; CI runs each as its own job (tools/gate/ci.sh)
# and hands the bootstrap job's build to the others as a verified bundle.
# See docs/validation-gate.md.

# Typecheck, boundaries, formatting and the generated catalog. None of these
# depend on the host, so CI runs them once.
static_checks() {
  run_step build unlocked pnpm build
  run_step catalog unlocked sh -e -c '
    node tools/generate-compiler-catalog.ts "$1"
    pnpm exec prettier --stdin-filepath packages/compiler/src/catalog.ts <"$1" >"$2"
    diff -u packages/compiler/src/catalog.ts "$2"
  ' tint-catalog "$gate_output/catalog.raw.ts" "$gate_output/catalog.ts"
  echo catalog-dirty=0
  run_step typecheck unlocked sh -e -c '
    pnpm exec tsc -p tsconfig.tests.json
    pnpm exec tsc -p tsconfig.host.json
    pnpm exec tsc -p tsconfig.runtime.json
  '
  run_step boundaries unlocked pnpm boundaries
  run_step format unlocked pnpm format:check
  echo static=0
}

storage_tests() {
  run_step storage unlocked node --test packages/ir/test/function-store.test.ts tools/function-store-files.test.ts
  printf 'storage-tests=0 %s\n' "$(grep -E '^ℹ (pass|fail) ' "$step_log" | tr '\n' ' ')"
}

# bootstrap RESOURCE [TARGET]: builds stage 1 with the Node-hosted compiler
# from a fresh source snapshot, for TARGET (default: this host).
bootstrap() {
  run_step bootstrap "$1" env TZ=UTC node tools/bootstrap-compiler.ts \
    "$gate_output/stage1" --snapshot "$gate_output/source" ${2:+--target "$2"}
  echo bootstrap=0
}

# bootstrap_js_lower RESOURCE [TARGET]: cross-compiles sibling tint-js-lower
# with the Node-hosted compiler from the frozen stage-1 source snapshot so
# native-prebuild and native shards can run in parallel with stage2 fixpoint.
bootstrap_js_lower() {
  run_step js-lower "$1" env TZ=UTC node tools/bootstrap-compiler.ts \
    "$gate_output/tint-js-lower" --js-lower ${2:+--target "$2"}
  test -s "$gate_output/tint-js-lower"
  echo js-lower=0
}

# Stage 1 builds stage 2 directly (no LLDB) from the same snapshot. Stage 1 is
# the Node-hosted pipeline's output, so stage1 == stage2 shows that the native
# compiler reproduces the Node-hosted build of itself byte for byte. Used by
# local self-host gates (mac-gate.sh / linux-gate.sh).
selfhost_fixpoint() {
  stage_run "$1" stage1 stage2
  run_step compare unlocked cmp "$gate_output/stage1" "$gate_output/stage2"
  echo STAGE1_EQ_STAGE2
  run_step stage-hashes unlocked gate_sha256 "$gate_output/stage1" "$gate_output/stage2"
}

# Fast (<15s) stage1 fixpoint verifier on the target host: builds a multi-module
# typed fixture via both Node and native stage1 (direct exec, no LLDB), asserts
# byte-for-byte identity (NODE_EQ_STAGE1), and executes the compiled binary.
stage1_fixpoint() {
  run_step stage1-fixpoint "$1" env TZ=UTC node tools/verify-stage1-fixpoint.ts \
    "$TINT_NATIVE_COMPILER" ${TINT_NATIVE_TARGET:+--target "$TINT_NATIVE_TARGET"}
  echo stage1-fixpoint=0
}

# Runs one check-test-files group (optionally one shard of it) as a step,
# recording per-file times for shard balancing.
check_group() {
  check_step=$1 check_resource=$2
  shift 2
  run_step "$check_step" "$check_resource" env -u TZ \
    TINT_GATE_TEST_FILE_TIMES="$gate_output/$check_step-files.tsv" \
    node tools/check-test-files.ts "$@" || {
    check_status=$?
    echo "check=$check_status"
    exit "$check_status"
  }
  check_summary "$check_step"
}

check_summary() {
  awk '/^ℹ pass / { pass += $3 } /^ℹ fail / { fail += $3 } END { printf "check=0 ℹ pass %d ℹ fail %d\n", pass, fail }' \
    "$gate_output/$1.log"
}

# The selfhost subset is part of the memory group too; it runs first so a
# broken native pipeline fails in seconds.
selfhost_subset() {
  run_step subset memory node --test --test-name-pattern="complete native compiler pipeline" tools/selfhost-linked.test.ts
  echo subset=0
}

memory_checks() {
  selfhost_subset
  check_group check-memory memory memory
}

# workspace_tests INDEX/COUNT: one shard of the concurrent group, then one
# shard of the memory group; the first shard starts with the subset.
workspace_tests() {
  case "$1" in 1/*) selfhost_subset ;; esac
  check_group check-concurrent unlocked concurrent --shard="$1"
  check_group check-memory memory memory --shard="$1"
}

# node_oracle_tests INDEX/COUNT: runs only the explicit Node-hosted oracle,
# registerHooks stub, lowered-node-host, trusted-internal, compiler-heavy and
# host-tooling subset (the complement of tools/gate/tint-test-suites.json's
# native Tint suites).
node_oracle_tests() {
  case "$1" in 1/*) selfhost_subset ;; esac
  check_group check-node-oracles-concurrent unlocked node-oracles-concurrent --shard="$1"
  check_group check-node-oracles-memory memory node-oracles-memory --shard="$1"
}

# tint_native_tests INDEX/COUNT: runs Tint's native node:test suites via the
# self-hosted native tint-test-runner binary (zero Node.js execution).
tint_native_tests() {
  tint_shard=$1
  tint_runner="${TINT_TEST_RUNNER:?TINT_TEST_RUNNER must point to the native tint-test-runner binary}"
  tint_rt_cache="${TINT_CI_RUNTIME_CACHE_DIR:-$gate_output/rt-cache}"
  tint_bundle_cache="${TINT_CI_BUNDLE_CACHE_DIR:-$gate_output/tint-bundle-cache}"
  tint_cache_key="${TINT_CI_STAGE1_SHA256:-local}:${TINT_CI_JS_LOWER_SHA256:-local}:${TINT_CI_WORKSPACE_SOURCES_SHA256:-local}"
  mkdir -p "$tint_rt_cache" "$tint_bundle_cache"
  run_step "tint-standard-$(echo "$tint_shard" | tr / -)" unlocked env TZ=UTC \
    "$tint_runner" \
    --stage1 "$TINT_NATIVE_COMPILER" \
    --js-lower "$TINT_JS_LOWER" \
    --runtime-root "$gate_root" \
    --runtime-cache-dir "$tint_rt_cache" \
    --bundle-cache-dir "$tint_bundle_cache" \
    --cache-key "$tint_cache_key" \
    --manifest "$gate_root/tools/gate/tint-test-suites.json" \
    --suite tintStandard \
    --shard "$tint_shard" \
    --bundle-mode per-package \
    --max-bundle-files 48 \
    --compile-concurrency 1 \
    --concurrency 4 \
    --timeout-ms 480000
  case "$tint_shard" in
    1/*)
      run_step tint-optimized unlocked env TZ=UTC \
        "$tint_runner" \
        --stage1 "$TINT_NATIVE_COMPILER" \
        --js-lower "$TINT_JS_LOWER" \
        --runtime-root "$gate_root" \
        --runtime-cache-dir "$tint_rt_cache" \
        --bundle-cache-dir "$tint_bundle_cache" \
        --cache-key "$tint_cache_key" \
        --manifest "$gate_root/tools/gate/tint-test-suites.json" \
        --suite tintOptimized \
        --optimization basic \
        --bundle-mode pack \
        --max-bundle-files 2 \
        --compile-concurrency 1 \
        --concurrency 4 \
        --timeout-ms 300000
      ;;
    4/*)
      run_step tint-high-heap unlocked env TZ=UTC \
        "$tint_runner" \
        --stage1 "$TINT_NATIVE_COMPILER" \
        --js-lower "$TINT_JS_LOWER" \
        --runtime-root "$gate_root" \
        --runtime-cache-dir "$tint_rt_cache" \
        --bundle-cache-dir "$tint_bundle_cache" \
        --cache-key "$tint_cache_key" \
        --manifest "$gate_root/tools/gate/tint-test-suites.json" \
        --suite tintHighHeap \
        --managed-bytes 8589934592 \
        --allocation-capacity 134217728 \
        --concurrency 1 \
        --timeout-ms 300000
      ;;
  esac
}

# Host-dependent unit tests (C ABI clang layouts, DWARF/ELF tools, host tzdata,
# gate locks, target detection, fixture cache) run on every target.
host_tests() {
  check_group check-host unlocked host
}

# Pre-compiles heavy host-independent sharedFixtureImage suites and shared
# runtime units into $prebuild_cache for downstream native shards.
native_prebuild() {
  prebuild_cache="${TINT_CI_FIXTURE_CACHE_DIR:-$gate_output/fixture-cache}"
  prebuild_tmp="$gate_output/fixture-prebuild-tmp"
  prebuild_images="$gate_output/native-images.jsonl"
  mkdir -p "$prebuild_cache" "$prebuild_tmp"
  prebuild_status=0
  TINT_GATE_NATIVE_IMAGES="$prebuild_images" \
    gate_step_timeout=${TINT_GATE_NATIVE_TIMEOUT:-1800} \
    run_step native-prebuild watchdog env -u TZ \
    TINT_BUILD_ONLY=defer-admission \
    TINT_FIXTURE_CACHE_DIRECTORY="$prebuild_cache" \
    TINT_FIXTURE_TMPDIR="$prebuild_tmp" \
    node tools/gate/prebuild-native.ts || prebuild_status=$?
  rm -rf "$prebuild_tmp"
  rm -f "$prebuild_cache"/lock-*
  node tools/gate/native-fixture.ts "$prebuild_images"
  if [ "$prebuild_status" -ne 0 ]; then
    echo "prebuild=$prebuild_status"
    exit "$prebuild_status"
  fi
  echo "prebuild=0"
}

# The native fixtures build and launch images under the gate's memory slots
# and launch lock (see docs/validation-gate.md).
native_checks() {
  native_name=check-native${1:+-$(echo "$1" | tr / -)}
  native_images="$gate_output/native-images.jsonl"
  native_status=0
  TINT_GATE_NATIVE_IMAGES="$native_images" gate_step_timeout=${TINT_GATE_NATIVE_TIMEOUT:-1800} \
    run_step "$native_name" watchdog env -u TZ \
    TINT_GATE_TEST_FILE_TIMES="$gate_output/$native_name-files.tsv" \
    node tools/check-test-files.ts native ${1:+--shard=$1} || native_status=$?
  node tools/gate/native-fixture.ts "$native_images"
  if [ "$native_status" -ne 0 ]; then
    echo "check=$native_status"
    exit "$native_status"
  fi
  check_summary "$native_name"
}

# Single-stage Test262 smoke compiled natively by stage1 (--spec, zero Node
# compilation) and executed directly (zero LLDB). Runs unchanged Test262 files
# and harnesses across strict + sloppy Scripts, runtime-negative TDZ errors,
# and parse-negative SyntaxErrors (never evaluated).
test262_smoke() {
  smoke_json="$gate_output/smoke-stage1.json"
  smoke_status=0
  run_step_logged smoke-stage1 "$1" "$smoke_json" "$gate_output/smoke-stage1.err" \
    env TZ=UTC node tools/test262-native-smoke.ts "$test262" \
    --stage1 "$TINT_NATIVE_COMPILER" \
    ${TINT_NATIVE_TARGET:+--target "$TINT_NATIVE_TARGET"} || smoke_status=$?
  if [ "$smoke_status" -eq 0 ]; then
    result=$(node --input-type=module -e '
      import { readFileSync } from "node:fs";
      const { totals, timingsMs } = JSON.parse(
        readFileSync(process.argv[1], "utf8"),
      );
      console.log(
        totals.passed +
          "/" +
          totals.total +
          " execMs=" +
          timingsMs.execCompileMs +
          " syntaxMs=" +
          timingsMs.syntaxCompileMs +
          " runMs=" +
          timingsMs.runMs,
      );
      if (totals.passed !== totals.total || totals.total === 0) {
        process.exitCode = 1;
      }
    ' "$smoke_json") || smoke_status=$?
  else
    result=incomplete
  fi
  echo "smoke stage1 exit=$smoke_status $result"
  if [ "$smoke_status" -ne 0 ]; then exit "$smoke_status"; fi
}

# Resolves the pinned Test262 checkout into $test262.
find_test262() {
  test262_link="$gate_root/.tint-bootstrap/test262"
  test262=${TINT_GATE_TEST262:-$test262_link}
  if [ ! -d "$test262/test" ] && [ -z "${TINT_GATE_TEST262:-}" ]; then
    test262="$HOME/Code/nodejs/tint/.tint-bootstrap/test262"
  fi
  if [ ! -d "$test262/test" ]; then
    printf 'Test262 checkout is missing at %s. Set TINT_GATE_TEST262.\n' "$test262" >&2
    exit 1
  fi
  # A workspace module-graph test reads this path directly.
  if [ ! -e "$test262_link" ]; then
    test262=$(CDPATH= cd -- "$test262" && pwd -P)
    ln -sfn "$test262" "$test262_link"
  fi
}
