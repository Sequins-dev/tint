#!/bin/sh
# Runs one job of the CI gate (.github/workflows/gate.yml). The static job
# builds packages/*/dist once and computes content-addressed cache keys; every
# downstream job verifies bundle SHA-256s and cache attestations before use.
# See docs/validation-gate.md.
set -eu
usage() {
  echo 'Usage: ci.sh static|bootstrap [TARGET]|js-lower [TARGET]|fixpoint|cache-compiler|tests SHARD|host-tests|native-prebuild|native SHARD|test262-host|test262' >&2
  exit 2
}
job=${1:-}
test -n "$job" || usage
shift
gate_tools=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$gate_tools/common.sh"
. "$gate_tools/jobs.sh"
# A CI job owns its runner, so its bundles and locks live in the job's
# temporary directory. The locks still order LLDB launches and heavy builds
# within the job.
ci_temp=${RUNNER_TEMP:-$gate_output}
bundles=${TINT_CI_BUNDLES:-$ci_temp/tint-bundles}
export TINT_GATE_EXCLUSIVE_LOCK="${TINT_GATE_EXCLUSIVE_LOCK:-$ci_temp/tint-gate/exclusive.lock}"
export TINT_GATE_MEMORY_DIRECTORY="${TINT_GATE_MEMORY_DIRECTORY:-$ci_temp/tint-gate/memory}"
mkdir -p "$(dirname -- "$TINT_GATE_EXCLUSIVE_LOCK")"
case "$(uname -s)" in
  Darwin)
    lldb_resource=exclusive
    ;;
  *) lldb_resource=watchdog ;;
esac
# On a native Linux x86-64 runner, enable direct x86-64 native execution.
if [ "$(uname -s)/$(uname -m)" = Linux/x86_64 ]; then
  export TINT_NATIVE_RUNNER="${TINT_NATIVE_RUNNER:-x64-local}"
  export TINT_X64_HOSTED_RUNNER="${TINT_X64_HOSTED_RUNNER:-x64-local}"
  export TINT_X64_RUNNER_TEST="${TINT_X64_RUNNER_TEST:-x64-local}"
  export TINT_X64_SCALAR_RUNNER="${TINT_X64_SCALAR_RUNNER:-x64-local}"
fi

# Runner hardware differs between jobs; record it beside the timings.
{
  uname -a
  if [ "$(uname -s)" = Darwin ]; then
    sysctl -n machdep.cpu.brand_string hw.ncpu hw.memsize
  else
    grep -m 1 'model name' /proc/cpuinfo || true
    nproc
    grep MemTotal /proc/meminfo
  fi
} >"$gate_output/host.txt" 2>&1 || true
printf 'host %s\n' "$(tr '\n' ' ' <"$gate_output/host.txt")"

# Records a job output for the workflow and in the evidence.
output() {
  printf '%s=%s\n' "$1" "$2" | tee -a "$gate_output/outputs.txt"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf '%s=%s\n' "$1" "$2" >>"$GITHUB_OUTPUT"
  fi
}

cache_log() {
  printf '%s\n' "$*" | tee -a "$gate_output/cache.txt"
}

sha256() {
  gate_sha256 "$1" | cut -d ' ' -f 1
}

# pack NAME DIRECTORY PATH...: archives PATHs under DIRECTORY with this
# commit, and reports the archive's SHA-256 as the output NAME-bundle-sha256.
pack() {
  pack_name=$1 pack_root=$2
  shift 2
  mkdir -p "$gate_output/.tint-bootstrap" "$bundles"
  git rev-parse HEAD >"$gate_output/.tint-bootstrap/$pack_name.head"
  tar -cf "$bundles/$pack_name.tar" \
    -C "$gate_output" ".tint-bootstrap/$pack_name.head" -C "$pack_root" "$@"
  output "$pack_name-bundle-sha256" "$(sha256 "$bundles/$pack_name.tar")"
}

# unpack NAME EXPECTED-SHA256 DIRECTORY: fails unless the bundle matches the
# producing job's report and was built from this commit.
unpack() {
  unpack_file="$bundles/$1.tar"
  if [ -z "$2" ]; then
    echo "No SHA-256 was reported for bundle $1." >&2
    exit 1
  fi
  unpack_actual=$(sha256 "$unpack_file")
  if [ "$unpack_actual" != "$2" ]; then
    printf 'Bundle %s has SHA-256 %s; its job reported %s.\n' "$1" "$unpack_actual" "$2" >&2
    exit 1
  fi
  mkdir -p "$3"
  # -m: unpacked files are newer than this checkout's sources.
  tar -xmf "$unpack_file" -C "$3"
  unpack_head=$(cat "$3/.tint-bootstrap/$1.head")
  if [ "$unpack_head" != "$gate_head" ]; then
    printf 'Bundle %s was built from %s, not %s.\n' "$1" "$unpack_head" "$gate_head" >&2
    exit 1
  fi
  echo "bundle $1 sha256=$unpack_actual verified"
}

# The Node-hosted toolchain's TypeScript output from the static job (or local
# pnpm build fallback when invoked outside the CI workflow).
unpack_build() {
  unpack build "${TINT_CI_BUILD_BUNDLE_SHA256:-}" "$gate_root"
}

ensure_build() {
  if [ -n "${TINT_CI_BUILD_BUNDLE_SHA256:-}" ]; then
    unpack_build
  else
    run_step build unlocked pnpm build
    echo build=0
  fi
}

# Verified native compiler binaries (stage1 + sibling tint-js-lower). Runtime
# sources always come from this checkout ($gate_root) so cached compiler
# binaries never read stale runtime modules from an earlier commit.
unpack_native_compiler() {
  unpack native-compiler "${TINT_CI_NATIVE_COMPILER_BUNDLE_SHA256:-}" "$gate_output"
  stage1_actual=$(sha256 "$gate_output/stage1")
  if [ "$stage1_actual" != "${TINT_CI_STAGE1_SHA256:-}" ]; then
    printf 'stage1 has SHA-256 %s; the producing job reported %s.\n' \
      "$stage1_actual" "${TINT_CI_STAGE1_SHA256:-}" >&2
    exit 1
  fi
  js_lower_actual=$(sha256 "$gate_output/tint-js-lower")
  if [ "$js_lower_actual" != "${TINT_CI_JS_LOWER_SHA256:-}" ]; then
    printf 'tint-js-lower has SHA-256 %s; the producing job reported %s.\n' \
      "$js_lower_actual" "${TINT_CI_JS_LOWER_SHA256:-}" >&2
    exit 1
  fi
  if [ -n "${TINT_CI_COMPILER_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ] && [ -f "$gate_output/attestation.json" ]; then
    node tools/gate/ci-cache-keys.ts verify-compiler-attestation \
      "$gate_output" "$TINT_CI_TARGET" "$TINT_CI_COMPILER_SHA256" >/dev/null
  fi
  chmod +x "$gate_output/stage1" "$gate_output/tint-js-lower"
  export TINT_NATIVE_COMPILER="$gate_output/stage1"
  export TINT_JS_LOWER="$gate_output/tint-js-lower"
  export TINT_NATIVE_COMPILER_RUNTIME_ROOT="$gate_root"
  echo "native-compiler stage1=$stage1_actual js-lower=$js_lower_actual verified"
}

case "$job" in
  static)
    test "$#" -eq 0 || usage
    static_checks
    storage_tests
    if [ "${TINT_CI_FULL:-true}" = true ]; then
      pack build "$gate_root" packages/*/dist packages/*/tsconfig.tsbuildinfo
      node tools/gate/ci-cache-keys.ts --emit-github-output | tee "$gate_output/cache-keys.txt"
    fi
    ;;
  bootstrap)
    # TARGET cross-builds stage 1; Node compiles it identically on any host.
    # When a verified (stage1, tint-js-lower, fixpoint attestation) bundle hits
    # actions/cache for this exact transitive compiler-sha256, verify its
    # SHA-256s and emit native-compiler.tar directly so fixpoint is skipped.
    test "$#" -le 1 || usage
    ensure_build
    compiler_cache_hit=false
    if [ -n "${TINT_CI_COMPILER_CACHE_DIR:-}" ] && [ -n "${TINT_CI_COMPILER_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ] && [ -f "$TINT_CI_COMPILER_CACHE_DIR/attestation.json" ]; then
      if verified_json=$(node tools/gate/ci-cache-keys.ts verify-compiler-attestation \
        "$TINT_CI_COMPILER_CACHE_DIR" "$TINT_CI_TARGET" "$TINT_CI_COMPILER_SHA256"); then
        cp "$TINT_CI_COMPILER_CACHE_DIR/stage1" "$gate_output/stage1"
        cp "$TINT_CI_COMPILER_CACHE_DIR/tint-js-lower" "$gate_output/tint-js-lower"
        cp "$TINT_CI_COMPILER_CACHE_DIR/attestation.json" "$gate_output/attestation.json"
        chmod +x "$gate_output/stage1" "$gate_output/tint-js-lower"
        stage1_sha=$(sha256 "$gate_output/stage1")
        js_lower_sha=$(sha256 "$gate_output/tint-js-lower")
        cache_log "cache native-compiler HIT target=$TINT_CI_TARGET compiler_sha256=$TINT_CI_COMPILER_SHA256 stage1_sha256=$stage1_sha js_lower_sha256=$js_lower_sha fixpoint_verified=true"
        output cache-hit true
        output stage1-sha256 "$stage1_sha"
        output js-lower-sha256 "$js_lower_sha"
        pack native-compiler "$gate_output" stage1 tint-js-lower attestation.json
        compiler_cache_hit=true
      else
        cache_log "cache native-compiler INVALID target=$TINT_CI_TARGET compiler_sha256=$TINT_CI_COMPILER_SHA256 (rebuilding)"
      fi
    fi
    if [ "$compiler_cache_hit" != true ]; then
      cache_log "cache native-compiler MISS target=${TINT_CI_TARGET:-${1:-host}} compiler_sha256=${TINT_CI_COMPILER_SHA256:-none} (running full bootstrap + fixpoint)"
      bootstrap unlocked "${1:-}"
      output cache-hit false
      output stage1-sha256 "$(sha256 "$gate_output/stage1")"
      pack stage1 "$gate_output" stage1 source
    fi
    ;;
  js-lower)
    # Cross-compiles tint-js-lower from bootstrap's frozen source snapshot on
    # the bootstrap runner in parallel with fixpoint, packing stage1 +
    # tint-js-lower into native-compiler.tar (without writing a fixpoint cache
    # attestation; cache-compiler writes and saves that only after fixpoint passes).
    test "$#" -le 1 || usage
    ensure_build
    unpack stage1 "${TINT_CI_STAGE1_BUNDLE_SHA256:-}" "$gate_output"
    stage1_actual=$(sha256 "$gate_output/stage1")
    if [ "$stage1_actual" != "${TINT_CI_STAGE1_SHA256:-}" ]; then
      printf 'stage1 has SHA-256 %s; the bootstrap job reported %s.\n' \
        "$stage1_actual" "${TINT_CI_STAGE1_SHA256:-}" >&2
      exit 1
    fi
    echo "stage1 sha256=$stage1_actual verified"
    bootstrap_js_lower unlocked "${1:-}"
    js_lower_sha=$(sha256 "$gate_output/tint-js-lower")
    output js-lower-sha256 "$js_lower_sha"
    pack native-compiler "$gate_output" stage1 tint-js-lower
    ;;
  fixpoint)
    test "$#" -eq 0 || usage
    unpack stage1 "${TINT_CI_STAGE1_BUNDLE_SHA256:-}" "$gate_output"
    stage1_actual=$(sha256 "$gate_output/stage1")
    if [ "$stage1_actual" != "${TINT_CI_STAGE1_SHA256:-}" ]; then
      printf 'stage1 has SHA-256 %s; the bootstrap job reported %s.\n' \
        "$stage1_actual" "${TINT_CI_STAGE1_SHA256:-}" >&2
      exit 1
    fi
    echo "stage1 sha256=$stage1_actual verified"
    fixpoint "$lldb_resource"
    ;;
  cache-compiler)
    # Runs only after bootstrap, js-lower, AND fixpoint (stage1 == stage2) all
    # succeed. Verifies both binary SHA-256s and stages the attested cache dir.
    test "$#" -eq 0 || usage
    unpack native-compiler "${TINT_CI_NATIVE_COMPILER_BUNDLE_SHA256:-}" "$gate_output"
    stage1_actual=$(sha256 "$gate_output/stage1")
    if [ "$stage1_actual" != "${TINT_CI_STAGE1_SHA256:-}" ]; then
      printf 'stage1 has SHA-256 %s; the bootstrap job reported %s.\n' \
        "$stage1_actual" "${TINT_CI_STAGE1_SHA256:-}" >&2
      exit 1
    fi
    js_lower_actual=$(sha256 "$gate_output/tint-js-lower")
    if [ "$js_lower_actual" != "${TINT_CI_JS_LOWER_SHA256:-}" ]; then
      printf 'tint-js-lower has SHA-256 %s; the js-lower job reported %s.\n' \
        "$js_lower_actual" "${TINT_CI_JS_LOWER_SHA256:-}" >&2
      exit 1
    fi
    mkdir -p "$TINT_CI_COMPILER_CACHE_DIR"
    cp "$gate_output/stage1" "$TINT_CI_COMPILER_CACHE_DIR/stage1"
    cp "$gate_output/tint-js-lower" "$TINT_CI_COMPILER_CACHE_DIR/tint-js-lower"
    chmod +x "$TINT_CI_COMPILER_CACHE_DIR/stage1" "$TINT_CI_COMPILER_CACHE_DIR/tint-js-lower"
    node tools/gate/ci-cache-keys.ts write-compiler-attestation \
      "$TINT_CI_COMPILER_CACHE_DIR" "$TINT_CI_TARGET" "$TINT_CI_COMPILER_SHA256" \
      "$TINT_CI_COMPILER_CACHE_DIR/stage1" "$TINT_CI_COMPILER_CACHE_DIR/tint-js-lower"
    cache_log "cache native-compiler SAVE target=$TINT_CI_TARGET compiler_sha256=$TINT_CI_COMPILER_SHA256 stage1_sha256=$stage1_actual js_lower_sha256=$js_lower_actual fixpoint_verified=true"
    ;;
  tests)
    test "$#" -eq 1 || usage
    unpack_build
    find_test262
    workspace_tests "$1"
    ;;
  host-tests)
    test "$#" -eq 0 || usage
    unpack_build
    host_tests
    ;;
  native-prebuild)
    # Pre-compiles heavy sharedFixtureImage suites natively with stage1 +
    # tint-js-lower into a verified fixture-cache bundle for native shards.
    test "$#" -eq 0 || usage
    unpack_build
    unpack_native_compiler
    cache_log "cache fixture-cache status=${TINT_CI_FIXTURE_CACHE_STATUS:-miss} target=${TINT_NATIVE_TARGET:-host} fixture_cache_sha256=${TINT_CI_FIXTURE_CACHE_SHA256:-none} dir=${TINT_CI_FIXTURE_CACHE_DIR:-$gate_output/fixture-cache}"
    native_prebuild
    prebuild_parent=$(dirname -- "$prebuild_cache")
    prebuild_base=$(basename -- "$prebuild_cache")
    pack fixture-cache "$prebuild_parent" "$prebuild_base"
    ;;
  native)
    test "$#" -eq 1 || usage
    unpack_build
    unpack_native_compiler
    if [ -n "${TINT_CI_FIXTURE_CACHE_BUNDLE_SHA256:-}" ]; then
      unpack fixture-cache "$TINT_CI_FIXTURE_CACHE_BUNDLE_SHA256" "$gate_output"
      export TINT_FIXTURE_CACHE_DIRECTORY="$gate_output/fixture-cache"
    fi
    # Export the verified native compiler paths for follow-up steps in the
    # same CI job (e.g. shard 1's pinned Node crypto conformance run).
    if [ -n "${GITHUB_ENV:-}" ]; then
      {
        printf 'TINT_NATIVE_COMPILER=%s\n' "$TINT_NATIVE_COMPILER"
        printf 'TINT_JS_LOWER=%s\n' "$TINT_JS_LOWER"
        printf 'TINT_NATIVE_COMPILER_RUNTIME_ROOT=%s\n' "$TINT_NATIVE_COMPILER_RUNTIME_ROOT"
        if [ -n "${TINT_FIXTURE_CACHE_DIRECTORY:-}" ]; then
          printf 'TINT_FIXTURE_CACHE_DIRECTORY=%s\n' "$TINT_FIXTURE_CACHE_DIRECTORY"
        fi
      } >>"$GITHUB_ENV"
    fi
    native_checks "$1"
    ;;
  test262-host)
    # Any host with the memory for it compiles TINT_NATIVE_TARGET's units host.
    # Restores from actions/cache when the exact transitive test262-host-sha256 matches.
    test "$#" -eq 0 || usage
    ensure_build
    unit_host_dir="${TINT_CI_UNIT_HOST_CACHE_DIR:-$gate_output/unit-host}"
    unit_host_cache_hit=false
    if [ -n "${TINT_CI_UNIT_HOST_CACHE_DIR:-}" ] && [ -n "${TINT_CI_TEST262_HOST_SHA256:-}" ] && [ -n "${TINT_NATIVE_TARGET:-}" ] && [ -f "$unit_host_dir/attestation.json" ]; then
      if verified_host=$(node tools/gate/ci-cache-keys.ts verify-unit-host-attestation \
        "$unit_host_dir" "$TINT_NATIVE_TARGET" "$TINT_CI_TEST262_HOST_SHA256"); then
        host_sha=$(node -p 'JSON.parse(process.argv[1]).unitHostSha256' "$verified_host")
        cache_log "cache test262-host HIT target=$TINT_NATIVE_TARGET test262_host_sha256=$TINT_CI_TEST262_HOST_SHA256 unit_host_sha256=$host_sha"
        output cache-hit true
        output toolchain-sha256 ""
        output unit-host-sha256 "$host_sha"
        pack unit-host "$(dirname -- "$unit_host_dir")" "$(basename -- "$unit_host_dir")"
        unit_host_cache_hit=true
      else
        cache_log "cache test262-host INVALID target=$TINT_NATIVE_TARGET test262_host_sha256=$TINT_CI_TEST262_HOST_SHA256 (recompiling)"
        rm -rf "$unit_host_dir"
      fi
    fi
    if [ "$unit_host_cache_hit" != true ]; then
      cache_log "cache test262-host MISS target=${TINT_NATIVE_TARGET:-host} test262_host_sha256=${TINT_CI_TEST262_HOST_SHA256:-none} (compiling unit host)"
      find_test262
      freeze_toolchain unlocked
      output cache-hit false
      output toolchain-sha256 "$frozen_toolchain"
      test262_unit_host unlocked "$unit_host_dir"
      host_path=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).path' "$host_report")
      host_sha=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).sha256' "$host_report")
      if [ -n "${TINT_CI_TEST262_HOST_SHA256:-}" ] && [ -n "${TINT_NATIVE_TARGET:-}" ]; then
        node tools/gate/ci-cache-keys.ts write-unit-host-attestation \
          "$unit_host_dir" "$TINT_NATIVE_TARGET" "$TINT_CI_TEST262_HOST_SHA256" "$host_path"
        cache_log "cache test262-host SAVE target=$TINT_NATIVE_TARGET test262_host_sha256=$TINT_CI_TEST262_HOST_SHA256 unit_host_sha256=$host_sha"
      fi
      output unit-host-sha256 "$host_sha"
      pack unit-host "$(dirname -- "$unit_host_dir")" "$(basename -- "$unit_host_dir")"
    fi
    ;;
  test262)
    test "$#" -eq 0 || usage
    unpack_build
    unpack unit-host "${TINT_CI_UNIT_HOST_BUNDLE_SHA256:-}" "$gate_output"
    find_test262
    freeze_toolchain unlocked
    if [ -n "${TINT_CI_TEST262_HOST_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ] && [ -f "$gate_output/unit-host/attestation.json" ]; then
      node tools/gate/ci-cache-keys.ts verify-unit-host-attestation \
        "$gate_output/unit-host" "$TINT_CI_TARGET" "$TINT_CI_TEST262_HOST_SHA256" >/dev/null
      echo "unit-host attestation verified for $TINT_CI_TARGET ($TINT_CI_TEST262_HOST_SHA256)"
    elif [ -n "${TINT_CI_UNIT_HOST_TOOLCHAIN:-}" ] && [ "$frozen_toolchain" != "$TINT_CI_UNIT_HOST_TOOLCHAIN" ]; then
      printf 'Frozen toolchain %s differs from the unit host'"'"'s %s.\n' \
        "$frozen_toolchain" "$TINT_CI_UNIT_HOST_TOOLCHAIN" >&2
      exit 1
    fi
    test262_smoke unlocked require "$gate_output/unit-host"
    if [ "${TINT_CI_RUN_HOST_TESTS:-0}" = 1 ]; then
      host_tests
    fi
    ;;
  *) usage ;;
esac
test "$(git rev-parse HEAD)" = "$gate_head"
echo "CI-$job-DONE"
