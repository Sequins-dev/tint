#!/bin/sh
# Runs one job of the CI gate (.github/workflows/gate.yml). The static job
# builds packages/*/dist once and computes content-addressed cache keys; every
# downstream job verifies bundle SHA-256s and cache attestations before use.
# See docs/validation-gate.md.
set -eu
usage() {
  echo 'Usage: ci.sh static|bootstrap [TARGET]|tests SHARD|tint-tests SHARD|node-oracles SHARD|host-tests|native-prebuild [SHARD]|cross-host-bootstrap|cross-prebuild [SHARD]|cross-build SHARD|native SHARD|test262' >&2
  exit 2
}
job=${1:-}
test -n "$job" || usage
shift
gate_tools=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$gate_tools/common.sh"
. "$gate_tools/jobs.sh"
# A CI job owns its runner, so its bundles and memory slots live in the job's
# temporary directory. Direct native execution requires no exclusive launch lock.
ci_temp=${RUNNER_TEMP:-$gate_output}
bundles=${TINT_CI_BUNDLES:-$ci_temp/tint-bundles}
export TINT_GATE_MEMORY_DIRECTORY="${TINT_GATE_MEMORY_DIRECTORY:-$ci_temp/tint-gate/memory}"
unset TINT_GATE_EXCLUSIVE_LOCK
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
    if [ -f "$gate_root/packages/compiler/dist/cli.js" ]; then
      node tools/gate/ci-cache-keys.ts verify-compiler-attestation \
        "$gate_output" "$TINT_CI_TARGET" "$TINT_CI_COMPILER_SHA256" >/dev/null
    else
      # Native-only jobs (such as tint-tests) do not unpack Node's dist/ build:
      # stage1 and tint-js-lower SHA-256s were already verified above, so check
      # the attestation's target, compilerSha256, and binary hashes directly.
      grep -q "\"target\": \"$TINT_CI_TARGET\"" "$gate_output/attestation.json"
      grep -q "\"compilerSha256\": \"$TINT_CI_COMPILER_SHA256\"" "$gate_output/attestation.json"
      grep -q "\"stage1Sha256\": \"$stage1_actual\"" "$gate_output/attestation.json"
      grep -q "\"jsLowerSha256\": \"$js_lower_actual\"" "$gate_output/attestation.json"
    fi
  fi
  chmod +x "$gate_output/stage1" "$gate_output/tint-js-lower"
  export TINT_NATIVE_COMPILER="$gate_output/stage1"
  export TINT_JS_LOWER="$gate_output/tint-js-lower"
  export TINT_NATIVE_COMPILER_RUNTIME_ROOT="$gate_root"
  echo "native-compiler stage1=$stage1_actual js-lower=$js_lower_actual verified"
}

# Verified cross-host compiler binaries (e.g. linux-aarch64 stage1 +
# tint-js-lower reused from bootstrap-linux-arm64 or cross-host-bootstrap).
unpack_host_compiler() {
  host_bundle_name="${TINT_CI_HOST_COMPILER_BUNDLE_NAME:-host-compiler}"
  unpack "$host_bundle_name" "${TINT_CI_HOST_COMPILER_BUNDLE_SHA256:-}" "$gate_output"
  host_stage1_actual=$(sha256 "$gate_output/stage1")
  if [ "$host_stage1_actual" != "${TINT_CI_HOST_STAGE1_SHA256:-}" ]; then
    printf 'host stage1 has SHA-256 %s; expected %s.\n' \
      "$host_stage1_actual" "${TINT_CI_HOST_STAGE1_SHA256:-}" >&2
    exit 1
  fi
  host_js_lower_actual=$(sha256 "$gate_output/tint-js-lower")
  if [ "$host_js_lower_actual" != "${TINT_CI_HOST_JS_LOWER_SHA256:-}" ]; then
    printf 'host tint-js-lower has SHA-256 %s; expected %s.\n' \
      "$host_js_lower_actual" "${TINT_CI_HOST_JS_LOWER_SHA256:-}" >&2
    exit 1
  fi
  chmod +x "$gate_output/stage1" "$gate_output/tint-js-lower"
  export TINT_NATIVE_COMPILER="$gate_output/stage1"
  export TINT_JS_LOWER="$gate_output/tint-js-lower"
  export TINT_NATIVE_COMPILER_RUNTIME_ROOT="$gate_root"
  echo "host-compiler ($host_bundle_name) stage1=$host_stage1_actual js-lower=$host_js_lower_actual verified"
}

# Recursively merges SRC into DST, skipping lock-* files and merging any
# subdirectories shared across shards without dropping existing entries.
merge_directory_tree() {
  merge_src=$1
  merge_dst=$2
  mkdir -p "$merge_dst"
  for merge_entry in "$merge_src"/*; do
    [ -e "$merge_entry" ] || continue
    merge_base=$(basename -- "$merge_entry")
    case "$merge_base" in lock-*) continue ;; esac
    if [ ! -e "$merge_dst/$merge_base" ]; then
      mv "$merge_entry" "$merge_dst/$merge_base"
    elif [ -d "$merge_entry" ] && [ -d "$merge_dst/$merge_base" ]; then
      (merge_directory_tree "$merge_entry" "$merge_dst/$merge_base")
    fi
  done
}

# Merges sharded fixture-cache tarballs produced by native-prebuild or
# cross-prebuild into TINT_FIXTURE_CACHE_DIRECTORY, verifying every shard's
# commit attestation and exact expected shard count.
merge_fixture_cache_shards() {
  mkdir -p "${TINT_FIXTURE_CACHE_DIRECTORY:=$gate_output/fixture-cache}"
  merged_fixture_shards=0
  for shard_tar in "$bundles/fixture-cache-shards"/fixture-cache-*.tar; do
    [ -f "$shard_tar" ] || continue
    shard_tmp="$gate_output/fixture-cache-shard-unpack"
    rm -rf "$shard_tmp"
    mkdir -p "$shard_tmp"
    tar -xmf "$shard_tar" -C "$shard_tmp"
    shard_head=$(cat "$shard_tmp/.tint-bootstrap/"*.head)
    if [ "$shard_head" != "$gate_head" ]; then
      printf 'Fixture cache shard %s was built from %s, not %s.\n' \
        "$shard_tar" "$shard_head" "$gate_head" >&2
      exit 1
    fi
    if [ -d "$shard_tmp/fixture-cache" ]; then
      merge_directory_tree "$shard_tmp/fixture-cache" "$TINT_FIXTURE_CACHE_DIRECTORY"
    fi
    rm -rf "$shard_tmp"
    merged_fixture_shards=$((merged_fixture_shards + 1))
  done
  if [ -n "${TINT_CI_FIXTURE_CACHE_SHARD_COUNT:-}" ] && [ "$merged_fixture_shards" -ne "$TINT_CI_FIXTURE_CACHE_SHARD_COUNT" ]; then
    printf 'Expected %s fixture-cache shard(s), found %s.\n' \
      "$TINT_CI_FIXTURE_CACHE_SHARD_COUNT" "$merged_fixture_shards" >&2
    exit 1
  fi
  export TINT_FIXTURE_CACHE_DIRECTORY
  echo "fixture-cache merged $merged_fixture_shards shard(s) into $TINT_FIXTURE_CACHE_DIRECTORY"
}

case "$job" in
  static)
    test "$#" -eq 0 || usage
    static_checks
    storage_tests
    pack build "$gate_root" packages/*/dist packages/*/tsconfig.tsbuildinfo
    node tools/gate/ci-cache-keys.ts --emit-github-output | tee "$gate_output/cache-keys.txt"
    ;;
  bootstrap)
    # TARGET cross-builds stage1 + sibling tint-js-lower in parallel; Node
    # compiles both identically on any host. Restores stage1 and tint-js-lower
    # independently from actions/cache when their respective transitive keys
    # match, builds only any missing binary, writes per-binary attestations,
    # and packs the combined native-compiler.tar bundle with attestation.json.
    test "$#" -le 1 || usage
    ensure_build
    if [ -n "${TINT_CI_PREBUILT_COMPILER_BUNDLE_SHA256:-}" ]; then
      TINT_CI_NATIVE_COMPILER_BUNDLE_SHA256="$TINT_CI_PREBUILT_COMPILER_BUNDLE_SHA256" \
        unpack_native_compiler
      stage1_sha=$(sha256 "$gate_output/stage1")
      js_lower_sha=$(sha256 "$gate_output/tint-js-lower")
      cache_log "cache native-compiler REUSE target=${TINT_CI_TARGET:-host} stage1_sha256=$stage1_sha js_lower_sha256=$js_lower_sha"
      output cache-hit "${TINT_CI_COMPILER_CACHE_HIT:-true}"
      output stage1-cache-hit "${TINT_CI_COMPILER_CACHE_HIT:-true}"
      output js-lower-cache-hit "${TINT_CI_COMPILER_CACHE_HIT:-true}"
      output stage1-sha256 "$stage1_sha"
      output js-lower-sha256 "$js_lower_sha"
      output native-compiler-bundle-sha256 "$TINT_CI_PREBUILT_COMPILER_BUNDLE_SHA256"
    else
      stage1_cache_hit=false
      if [ -n "${TINT_CI_STAGE1_CACHE_DIR:-}" ] && [ -n "${TINT_CI_STAGE1_KEY_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ] && [ -f "$TINT_CI_STAGE1_CACHE_DIR/attestation.json" ]; then
        if node tools/gate/ci-cache-keys.ts verify-binary-attestation \
          "$TINT_CI_STAGE1_CACHE_DIR" stage1 "$TINT_CI_TARGET" "$TINT_CI_STAGE1_KEY_SHA256" >/dev/null; then
          cp "$TINT_CI_STAGE1_CACHE_DIR/stage1" "$gate_output/stage1"
          chmod +x "$gate_output/stage1"
          stage1_cache_hit=true
        else
          cache_log "cache stage1 INVALID target=$TINT_CI_TARGET stage1_key_sha256=$TINT_CI_STAGE1_KEY_SHA256 (rebuilding)"
        fi
      fi
      js_lower_cache_hit=false
      if [ -n "${TINT_CI_JS_LOWER_CACHE_DIR:-}" ] && [ -n "${TINT_CI_JS_LOWER_KEY_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ] && [ -f "$TINT_CI_JS_LOWER_CACHE_DIR/attestation.json" ]; then
        if node tools/gate/ci-cache-keys.ts verify-binary-attestation \
          "$TINT_CI_JS_LOWER_CACHE_DIR" js-lower "$TINT_CI_TARGET" "$TINT_CI_JS_LOWER_KEY_SHA256" >/dev/null; then
          cp "$TINT_CI_JS_LOWER_CACHE_DIR/tint-js-lower" "$gate_output/tint-js-lower"
          chmod +x "$gate_output/tint-js-lower"
          js_lower_cache_hit=true
        else
          cache_log "cache js-lower INVALID target=$TINT_CI_TARGET js_lower_key_sha256=$TINT_CI_JS_LOWER_KEY_SHA256 (rebuilding)"
        fi
      fi
      if [ "$stage1_cache_hit" != true ] && [ "$js_lower_cache_hit" != true ]; then
        cache_log "cache native-compiler MISS target=${TINT_CI_TARGET:-${1:-host}} stage1_key_sha256=${TINT_CI_STAGE1_KEY_SHA256:-none} js_lower_key_sha256=${TINT_CI_JS_LOWER_KEY_SHA256:-none} (building stage1 + tint-js-lower in parallel)"
        bootstrap unlocked "${1:-}" &
        pid_stage1=$!
        bootstrap_js_lower unlocked "${1:-}" &
        pid_js_lower=$!
        status_stage1=0
        wait "$pid_stage1" || status_stage1=$?
        status_js_lower=0
        wait "$pid_js_lower" || status_js_lower=$?
        if [ "$status_stage1" -ne 0 ]; then
          echo "bootstrap stage1 failed with exit=$status_stage1" >&2
          exit "$status_stage1"
        fi
        if [ "$status_js_lower" -ne 0 ]; then
          echo "bootstrap tint-js-lower failed with exit=$status_js_lower" >&2
          exit "$status_js_lower"
        fi
      elif [ "$stage1_cache_hit" != true ]; then
        cache_log "cache stage1 MISS / js-lower HIT target=${TINT_CI_TARGET:-${1:-host}} stage1_key_sha256=${TINT_CI_STAGE1_KEY_SHA256:-none} (building stage1 only)"
        bootstrap unlocked "${1:-}"
      elif [ "$js_lower_cache_hit" != true ]; then
        cache_log "cache stage1 HIT / js-lower MISS target=${TINT_CI_TARGET:-${1:-host}} js_lower_key_sha256=${TINT_CI_JS_LOWER_KEY_SHA256:-none} (building tint-js-lower only)"
        bootstrap_js_lower unlocked "${1:-}"
      fi
      chmod +x "$gate_output/stage1" "$gate_output/tint-js-lower"
      stage1_sha=$(sha256 "$gate_output/stage1")
      js_lower_sha=$(sha256 "$gate_output/tint-js-lower")
      if [ "$stage1_cache_hit" = true ]; then
        cache_log "cache stage1 HIT target=$TINT_CI_TARGET stage1_key_sha256=$TINT_CI_STAGE1_KEY_SHA256 stage1_sha256=$stage1_sha"
      elif [ -n "${TINT_CI_STAGE1_CACHE_DIR:-}" ] && [ -n "${TINT_CI_STAGE1_KEY_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ]; then
        mkdir -p "$TINT_CI_STAGE1_CACHE_DIR"
        cp "$gate_output/stage1" "$TINT_CI_STAGE1_CACHE_DIR/stage1"
        chmod +x "$TINT_CI_STAGE1_CACHE_DIR/stage1"
        node tools/gate/ci-cache-keys.ts write-binary-attestation \
          "$TINT_CI_STAGE1_CACHE_DIR" stage1 "$TINT_CI_TARGET" "$TINT_CI_STAGE1_KEY_SHA256" \
          "$TINT_CI_STAGE1_CACHE_DIR/stage1" >/dev/null
        cache_log "cache stage1 SAVE target=$TINT_CI_TARGET stage1_key_sha256=$TINT_CI_STAGE1_KEY_SHA256 stage1_sha256=$stage1_sha"
      fi
      if [ "$js_lower_cache_hit" = true ]; then
        cache_log "cache js-lower HIT target=$TINT_CI_TARGET js_lower_key_sha256=$TINT_CI_JS_LOWER_KEY_SHA256 js_lower_sha256=$js_lower_sha"
      elif [ -n "${TINT_CI_JS_LOWER_CACHE_DIR:-}" ] && [ -n "${TINT_CI_JS_LOWER_KEY_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ]; then
        mkdir -p "$TINT_CI_JS_LOWER_CACHE_DIR"
        cp "$gate_output/tint-js-lower" "$TINT_CI_JS_LOWER_CACHE_DIR/tint-js-lower"
        chmod +x "$TINT_CI_JS_LOWER_CACHE_DIR/tint-js-lower"
        node tools/gate/ci-cache-keys.ts write-binary-attestation \
          "$TINT_CI_JS_LOWER_CACHE_DIR" js-lower "$TINT_CI_TARGET" "$TINT_CI_JS_LOWER_KEY_SHA256" \
          "$TINT_CI_JS_LOWER_CACHE_DIR/tint-js-lower" >/dev/null
        cache_log "cache js-lower SAVE target=$TINT_CI_TARGET js_lower_key_sha256=$TINT_CI_JS_LOWER_KEY_SHA256 js_lower_sha256=$js_lower_sha"
      fi
      if [ -n "${TINT_CI_COMPILER_SHA256:-}" ] && [ -n "${TINT_CI_TARGET:-}" ]; then
        node tools/gate/ci-cache-keys.ts write-compiler-attestation \
          "$gate_output" "$TINT_CI_TARGET" "$TINT_CI_COMPILER_SHA256" \
          "$gate_output/stage1" "$gate_output/tint-js-lower" >/dev/null
      fi
      combined_cache_hit=false
      if [ "$stage1_cache_hit" = true ] && [ "$js_lower_cache_hit" = true ]; then
        combined_cache_hit=true
      fi
      output cache-hit "$combined_cache_hit"
      output stage1-cache-hit "$stage1_cache_hit"
      output js-lower-cache-hit "$js_lower_cache_hit"
      output stage1-sha256 "$stage1_sha"
      output js-lower-sha256 "$js_lower_sha"
      if [ -f "$gate_output/attestation.json" ]; then
        pack native-compiler "$gate_output" stage1 tint-js-lower attestation.json
      else
        pack native-compiler "$gate_output" stage1 tint-js-lower
      fi
    fi
    if [ "${TINT_CI_BUILD_TEST_RUNNER:-0}" = 1 ]; then
      runner_cache_hit=false
      if [ -n "${TINT_CI_TEST_RUNNER_CACHE_DIR:-}" ] && [ -s "$TINT_CI_TEST_RUNNER_CACHE_DIR/tint-test-runner" ] && [ -f "$TINT_CI_TEST_RUNNER_CACHE_DIR/runner-key.txt" ]; then
        expected_runner_key="$stage1_sha:$js_lower_sha:${TINT_CI_TEST_RUNNER_SHA256:-}"
        actual_runner_key=$(cat "$TINT_CI_TEST_RUNNER_CACHE_DIR/runner-key.txt")
        if [ "$actual_runner_key" = "$expected_runner_key" ]; then
          cp "$TINT_CI_TEST_RUNNER_CACHE_DIR/tint-test-runner" "$gate_output/tint-test-runner"
          chmod +x "$gate_output/tint-test-runner"
          runner_sha=$(sha256 "$gate_output/tint-test-runner")
          cache_log "cache tint-test-runner HIT sha256=$runner_sha"
          output test-runner-cache-hit true
          runner_cache_hit=true
        fi
      fi
      if [ "$runner_cache_hit" != true ]; then
        cache_log "cache tint-test-runner MISS (compiling self-hosted tint-test-runner natively with stage1)"
        runner_workers=
        case "$(uname -m)" in aarch64|arm64) runner_workers=4 ;; esac
        run_step build-tint-test-runner unlocked env TZ=UTC \
          "$gate_output/stage1" \
          --entry "$gate_root/tools/tint-test-runner.ts" \
          "$gate_output/tint-test-runner" \
          --js-lower "$gate_output/tint-js-lower" \
          --runtime-root "$gate_root" \
          --node-event-loop \
          --optimization none \
          --managed-bytes 68719475712 \
          --allocation-capacity 536870912 \
          --stack-bytes 33554432 \
          ${runner_workers:+--workers "$runner_workers" --worker-heap-mb 2048}
        chmod +x "$gate_output/tint-test-runner"
        runner_sha=$(sha256 "$gate_output/tint-test-runner")
        if [ -n "${TINT_CI_TEST_RUNNER_CACHE_DIR:-}" ]; then
          mkdir -p "$TINT_CI_TEST_RUNNER_CACHE_DIR"
          cp "$gate_output/tint-test-runner" "$TINT_CI_TEST_RUNNER_CACHE_DIR/tint-test-runner"
          chmod +x "$TINT_CI_TEST_RUNNER_CACHE_DIR/tint-test-runner"
          printf '%s\n' "$stage1_sha:$js_lower_sha:${TINT_CI_TEST_RUNNER_SHA256:-}" \
            >"$TINT_CI_TEST_RUNNER_CACHE_DIR/runner-key.txt"
          cache_log "cache tint-test-runner SAVE sha256=$runner_sha"
        fi
        output test-runner-cache-hit false
      fi
      output test-runner-sha256 "$runner_sha"
      pack tint-test-runner "$gate_output" tint-test-runner
    fi
    ;;
  tests)
    test "$#" -eq 1 || usage
    unpack_build
    find_test262
    workspace_tests "$1"
    ;;
  tint-tests)
    test "$#" -eq 1 || usage
    unpack_native_compiler
    unpack tint-test-runner "${TINT_CI_TEST_RUNNER_BUNDLE_SHA256:-}" "$gate_output"
    runner_actual=$(sha256 "$gate_output/tint-test-runner")
    if [ "$runner_actual" != "${TINT_CI_TEST_RUNNER_BINARY_SHA256:-}" ]; then
      printf 'tint-test-runner has SHA-256 %s; the producing job reported %s.\n' \
        "$runner_actual" "${TINT_CI_TEST_RUNNER_BINARY_SHA256:-}" >&2
      exit 1
    fi
    chmod +x "$gate_output/tint-test-runner"
    export TINT_TEST_RUNNER="$gate_output/tint-test-runner"
    echo "tint-test-runner=$runner_actual verified"
    tint_native_tests "$1"
    ;;
  node-oracles)
    test "$#" -eq 1 || usage
    unpack_build
    find_test262
    node_oracle_tests "$1"
    ;;
  host-tests)
    test "$#" -eq 0 || usage
    unpack_build
    host_tests
    ;;
  native-prebuild)
    # Pre-compiles heavy sharedFixtureImage suites natively with stage1 +
    # tint-js-lower into a verified fixture-cache bundle for native shards.
    test "$#" -le 1 || usage
    unpack_build
    unpack_native_compiler
    prebuild_shard="${1:-}"
    if [ -n "$prebuild_shard" ]; then
      export TINT_GATE_PREBUILD_SHARD="$prebuild_shard"
    fi
    case "$(uname -m)" in
      aarch64|arm64)
        export TINT_NATIVE_COMPILER_WORKERS="${TINT_NATIVE_COMPILER_WORKERS:-2}"
        export TINT_NATIVE_COMPILER_WORKER_HEAP_MB="${TINT_NATIVE_COMPILER_WORKER_HEAP_MB:-2048}"
        ;;
    esac
    cache_log "cache fixture-cache status=${TINT_CI_FIXTURE_CACHE_STATUS:-miss} target=${TINT_NATIVE_TARGET:-host} shard=${prebuild_shard:-1/1} fixture_cache_sha256=${TINT_CI_FIXTURE_CACHE_SHA256:-none} dir=${TINT_CI_FIXTURE_CACHE_DIR:-$gate_output/fixture-cache}"
    native_prebuild
    prebuild_parent=$(dirname -- "$prebuild_cache")
    prebuild_base=$(basename -- "$prebuild_cache")
    if [ -n "$prebuild_shard" ]; then
      prebuild_shard_idx=$(echo "$prebuild_shard" | cut -d / -f 1)
      pack "fixture-cache-$prebuild_shard_idx" "$prebuild_parent" "$prebuild_base"
    else
      pack fixture-cache "$prebuild_parent" "$prebuild_base"
    fi
    ;;
  cross-host-bootstrap)
    # Fallback host compiler builder when cross-compile jobs do not receive a
    # prebuilt Linux host compiler artifact from a sibling bootstrap job.
    test "$#" -eq 0 || usage
    unpack_build
    host_target="${TINT_CI_HOST_TARGET:?TINT_CI_HOST_TARGET must be set for cross-host-bootstrap}"
    host_stage1_cache_hit=false
    if [ -n "${TINT_CI_HOST_STAGE1_CACHE_DIR:-}" ] && [ -n "${TINT_CI_HOST_STAGE1_KEY_SHA256:-}" ] && [ -f "$TINT_CI_HOST_STAGE1_CACHE_DIR/attestation.json" ]; then
      if node tools/gate/ci-cache-keys.ts verify-binary-attestation \
        "$TINT_CI_HOST_STAGE1_CACHE_DIR" stage1 "$host_target" "$TINT_CI_HOST_STAGE1_KEY_SHA256" >/dev/null; then
        cp "$TINT_CI_HOST_STAGE1_CACHE_DIR/stage1" "$gate_output/stage1"
        chmod +x "$gate_output/stage1"
        host_stage1_cache_hit=true
      else
        cache_log "cache host-stage1 INVALID target=$host_target stage1_key_sha256=$TINT_CI_HOST_STAGE1_KEY_SHA256 (rebuilding)"
      fi
    fi
    host_js_lower_cache_hit=false
    if [ -n "${TINT_CI_HOST_JS_LOWER_CACHE_DIR:-}" ] && [ -n "${TINT_CI_HOST_JS_LOWER_KEY_SHA256:-}" ] && [ -f "$TINT_CI_HOST_JS_LOWER_CACHE_DIR/attestation.json" ]; then
      if node tools/gate/ci-cache-keys.ts verify-binary-attestation \
        "$TINT_CI_HOST_JS_LOWER_CACHE_DIR" js-lower "$host_target" "$TINT_CI_HOST_JS_LOWER_KEY_SHA256" >/dev/null; then
        cp "$TINT_CI_HOST_JS_LOWER_CACHE_DIR/tint-js-lower" "$gate_output/tint-js-lower"
        chmod +x "$gate_output/tint-js-lower"
        host_js_lower_cache_hit=true
      else
        cache_log "cache host-js-lower INVALID target=$host_target js_lower_key_sha256=$TINT_CI_HOST_JS_LOWER_KEY_SHA256 (rebuilding)"
      fi
    fi
    if [ "$host_stage1_cache_hit" != true ] && [ "$host_js_lower_cache_hit" != true ]; then
      cache_log "cache host-compiler MISS target=$host_target stage1_key_sha256=${TINT_CI_HOST_STAGE1_KEY_SHA256:-none} js_lower_key_sha256=${TINT_CI_HOST_JS_LOWER_KEY_SHA256:-none} (building host stage1 + tint-js-lower in parallel)"
      (
        unset TINT_NATIVE_TARGET
        bootstrap unlocked "$host_target" &
        pid_stage1=$!
        bootstrap_js_lower unlocked "$host_target" &
        pid_js_lower=$!
        status_stage1=0
        wait "$pid_stage1" || status_stage1=$?
        status_js_lower=0
        wait "$pid_js_lower" || status_js_lower=$?
        if [ "$status_stage1" -ne 0 ]; then exit "$status_stage1"; fi
        if [ "$status_js_lower" -ne 0 ]; then exit "$status_js_lower"; fi
      )
    elif [ "$host_stage1_cache_hit" != true ]; then
      cache_log "cache host-stage1 MISS / host-js-lower HIT target=$host_target stage1_key_sha256=${TINT_CI_HOST_STAGE1_KEY_SHA256:-none} (building host stage1 only)"
      (
        unset TINT_NATIVE_TARGET
        bootstrap unlocked "$host_target"
      )
    elif [ "$host_js_lower_cache_hit" != true ]; then
      cache_log "cache host-stage1 HIT / host-js-lower MISS target=$host_target js_lower_key_sha256=${TINT_CI_HOST_JS_LOWER_KEY_SHA256:-none} (building host tint-js-lower only)"
      (
        unset TINT_NATIVE_TARGET
        bootstrap_js_lower unlocked "$host_target"
      )
    fi
    chmod +x "$gate_output/stage1" "$gate_output/tint-js-lower"
    host_stage1_sha=$(sha256 "$gate_output/stage1")
    host_js_lower_sha=$(sha256 "$gate_output/tint-js-lower")
    if [ "$host_stage1_cache_hit" = true ]; then
      cache_log "cache host-stage1 HIT target=$host_target stage1_key_sha256=$TINT_CI_HOST_STAGE1_KEY_SHA256 stage1_sha256=$host_stage1_sha"
    elif [ -n "${TINT_CI_HOST_STAGE1_CACHE_DIR:-}" ] && [ -n "${TINT_CI_HOST_STAGE1_KEY_SHA256:-}" ]; then
      mkdir -p "$TINT_CI_HOST_STAGE1_CACHE_DIR"
      cp "$gate_output/stage1" "$TINT_CI_HOST_STAGE1_CACHE_DIR/stage1"
      chmod +x "$TINT_CI_HOST_STAGE1_CACHE_DIR/stage1"
      node tools/gate/ci-cache-keys.ts write-binary-attestation \
        "$TINT_CI_HOST_STAGE1_CACHE_DIR" stage1 "$host_target" "$TINT_CI_HOST_STAGE1_KEY_SHA256" \
        "$TINT_CI_HOST_STAGE1_CACHE_DIR/stage1" >/dev/null
      cache_log "cache host-stage1 SAVE target=$host_target stage1_key_sha256=$TINT_CI_HOST_STAGE1_KEY_SHA256 stage1_sha256=$host_stage1_sha"
    fi
    if [ "$host_js_lower_cache_hit" = true ]; then
      cache_log "cache host-js-lower HIT target=$host_target js_lower_key_sha256=$TINT_CI_HOST_JS_LOWER_KEY_SHA256 js_lower_sha256=$host_js_lower_sha"
    elif [ -n "${TINT_CI_HOST_JS_LOWER_CACHE_DIR:-}" ] && [ -n "${TINT_CI_HOST_JS_LOWER_KEY_SHA256:-}" ]; then
      mkdir -p "$TINT_CI_HOST_JS_LOWER_CACHE_DIR"
      cp "$gate_output/tint-js-lower" "$TINT_CI_HOST_JS_LOWER_CACHE_DIR/tint-js-lower"
      chmod +x "$TINT_CI_HOST_JS_LOWER_CACHE_DIR/tint-js-lower"
      node tools/gate/ci-cache-keys.ts write-binary-attestation \
        "$TINT_CI_HOST_JS_LOWER_CACHE_DIR" js-lower "$host_target" "$TINT_CI_HOST_JS_LOWER_KEY_SHA256" \
        "$TINT_CI_HOST_JS_LOWER_CACHE_DIR/tint-js-lower" >/dev/null
      cache_log "cache host-js-lower SAVE target=$host_target js_lower_key_sha256=$TINT_CI_HOST_JS_LOWER_KEY_SHA256 js_lower_sha256=$host_js_lower_sha"
    fi
    if [ -n "${TINT_CI_HOST_COMPILER_SHA256:-}" ]; then
      node tools/gate/ci-cache-keys.ts write-compiler-attestation \
        "$gate_output" "$host_target" "$TINT_CI_HOST_COMPILER_SHA256" \
        "$gate_output/stage1" "$gate_output/tint-js-lower" >/dev/null
    fi
    host_combined_cache_hit=false
    if [ "$host_stage1_cache_hit" = true ] && [ "$host_js_lower_cache_hit" = true ]; then
      host_combined_cache_hit=true
    fi
    output host-cache-hit "$host_combined_cache_hit"
    output host-stage1-cache-hit "$host_stage1_cache_hit"
    output host-js-lower-cache-hit "$host_js_lower_cache_hit"
    output host-stage1-sha256 "$host_stage1_sha"
    output host-js-lower-sha256 "$host_js_lower_sha"
    if [ -f "$gate_output/attestation.json" ]; then
      pack host-compiler "$gate_output" stage1 tint-js-lower attestation.json
    else
      pack host-compiler "$gate_output" stage1 tint-js-lower
    fi
    ;;
  cross-prebuild)
    # Cross-compiles one shard of heavy sharedFixtureImage suites (plus
    # Test262 smoke binaries on shard 1) for TINT_NATIVE_TARGET (e.g.
    # darwin-aarch64) using a verified Linux host compiler.
    test "$#" -le 1 || usage
    unpack_build
    unpack_host_compiler
    cross_target="${TINT_NATIVE_TARGET:?TINT_NATIVE_TARGET must be set for cross-prebuild}"
    export TINT_NATIVE_TARGET="$cross_target"
    prebuild_shard="${1:-}"
    if [ -n "$prebuild_shard" ]; then
      export TINT_GATE_PREBUILD_SHARD="$prebuild_shard"
    fi
    case "$(uname -m)" in
      aarch64|arm64)
        export TINT_NATIVE_COMPILER_WORKERS="${TINT_NATIVE_COMPILER_WORKERS:-2}"
        export TINT_NATIVE_COMPILER_WORKER_HEAP_MB="${TINT_NATIVE_COMPILER_WORKER_HEAP_MB:-2048}"
        ;;
    esac
    cache_log "cache fixture-cache status=${TINT_CI_FIXTURE_CACHE_STATUS:-miss} target=$cross_target shard=${prebuild_shard:-1/1} fixture_cache_sha256=${TINT_CI_FIXTURE_CACHE_SHA256:-none} dir=${TINT_CI_FIXTURE_CACHE_DIR:-$gate_output/fixture-cache}"
    native_prebuild
    case "$prebuild_shard" in
      ""|1/*)
        find_test262
        smoke_out="$prebuild_cache/test262-smoke"
        if [ "${TINT_CI_FIXTURE_CACHE_STATUS:-miss}" = exact-hit ] && [ -f "$smoke_out/smoke-manifest.json" ]; then
          echo "test262-smoke-build exact-hit cached at $smoke_out"
        else
          rm -rf "$smoke_out"
          run_step test262-smoke-build unlocked env TZ=UTC \
            node tools/test262-native-smoke.ts "$test262" \
            --stage1 "$TINT_NATIVE_COMPILER" \
            --target "$cross_target" \
            --runtime-cache-dir "$prebuild_cache" \
            --build-only "$smoke_out"
        fi
        ;;
    esac
    prebuild_parent=$(dirname -- "$prebuild_cache")
    prebuild_base=$(basename -- "$prebuild_cache")
    if [ -n "$prebuild_shard" ]; then
      prebuild_shard_idx=$(echo "$prebuild_shard" | cut -d / -f 1)
      pack "fixture-cache-$prebuild_shard_idx" "$prebuild_parent" "$prebuild_base"
    else
      pack fixture-cache "$prebuild_parent" "$prebuild_base"
    fi
    ;;
  cross-build)
    # Cross-compiles one shard of standalone native tests for TINT_NATIVE_TARGET
    # using the verified host-compiler bundle (in parallel with cross-prebuild).
    test "$#" -eq 1 || usage
    unpack_build
    unpack_host_compiler
    if [ -n "${TINT_CI_FIXTURE_CACHE_BUNDLE_SHA256:-}" ]; then
      unpack fixture-cache "$TINT_CI_FIXTURE_CACHE_BUNDLE_SHA256" "$gate_output"
      export TINT_FIXTURE_CACHE_DIRECTORY="$gate_output/fixture-cache"
    else
      mkdir -p "$gate_output/fixture-cache"
      export TINT_FIXTURE_CACHE_DIRECTORY="$gate_output/fixture-cache"
    fi
    cross_export_dir="${TINT_CI_CROSS_SHARD_DIR:-$gate_output/cross-shard-export}"
    mkdir -p "$cross_export_dir"
    cross_shard_idx=$(echo "$1" | cut -d / -f 1)
    gate_step_timeout=${TINT_GATE_NATIVE_TIMEOUT:-3600} \
      run_step "cross-build-$(echo "$1" | tr / -)" watchdog env -u TZ \
      node tools/gate/cross-build-native.ts --shard "$1" --export-dir "$cross_export_dir"
    pack "cross-shard-$cross_shard_idx" "$cross_export_dir" .
    ;;
  native)
    test "$#" -eq 1 || usage
    unpack_build
    unpack_native_compiler
    if [ -d "$bundles/fixture-cache-shards" ]; then
      merge_fixture_cache_shards
    elif [ -n "${TINT_CI_FIXTURE_CACHE_BUNDLE_SHA256:-}" ]; then
      unpack fixture-cache "$TINT_CI_FIXTURE_CACHE_BUNDLE_SHA256" "$gate_output"
      export TINT_FIXTURE_CACHE_DIRECTORY="$gate_output/fixture-cache"
    fi
    if [ -d "$bundles/cross-shards" ]; then
      mkdir -p "${TINT_FIXTURE_CACHE_DIRECTORY:=$gate_output/fixture-cache}"
      merged_cross_shards=0
      for shard_tar in "$bundles/cross-shards"/cross-shard-*.tar; do
        [ -f "$shard_tar" ] || continue
        shard_tmp="$gate_output/cross-shard-unpack"
        rm -rf "$shard_tmp"
        mkdir -p "$shard_tmp"
        tar -xmf "$shard_tar" -C "$shard_tmp"
        shard_head=$(cat "$shard_tmp/.tint-bootstrap/"*.head)
        if [ "$shard_head" != "$gate_head" ]; then
          printf 'Cross shard %s was built from %s, not %s.\n' "$shard_tar" "$shard_head" "$gate_head" >&2
          exit 1
        fi
        for entry in "$shard_tmp"/image-* "$shard_tmp"/spec-* "$shard_tmp"/jit-debug-*; do
          [ -d "$entry" ] || continue
          base=$(basename -- "$entry")
          if [ ! -e "$TINT_FIXTURE_CACHE_DIRECTORY/$base" ]; then
            mv "$entry" "$TINT_FIXTURE_CACHE_DIRECTORY/$base"
          fi
        done
        rm -rf "$shard_tmp"
        merged_cross_shards=$((merged_cross_shards + 1))
      done
      if [ -n "${TINT_CI_CROSS_SHARD_COUNT:-}" ] && [ "$merged_cross_shards" -ne "$TINT_CI_CROSS_SHARD_COUNT" ]; then
        printf 'Expected %s cross-build shard(s), found %s.\n' \
          "$TINT_CI_CROSS_SHARD_COUNT" "$merged_cross_shards" >&2
        exit 1
      fi
      export TINT_FIXTURE_CACHE_DIRECTORY
      export TINT_GATE_EXPECT_PREBUILT=1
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
    if [ "${TINT_CI_RUN_COMBINED_TEST262:-0}" = 1 ]; then
      stage1_fixpoint unlocked
      test262_smoke unlocked "$TINT_FIXTURE_CACHE_DIRECTORY/test262-smoke"
      if [ "${TINT_CI_RUN_HOST_TESTS:-0}" = 1 ]; then
        host_tests
      fi
    fi
    native_checks "$1"
    ;;
  test262)
    test "$#" -eq 0 || usage
    unpack_build
    unpack_native_compiler
    find_test262
    stage1_fixpoint unlocked
    test262_smoke unlocked
    if [ "${TINT_CI_RUN_HOST_TESTS:-0}" = 1 ]; then
      host_tests
    fi
    ;;
  *) usage ;;
esac
test "$(git rev-parse HEAD)" = "$gate_head"
echo "CI-$job-DONE"
