import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { resolve } from "node:path";
import {
  acquireGateLock,
  acquireGateLockSync,
  gateMemorySlots,
  withGateLock,
  type GateLock,
} from "./lock.ts";
import { crossBuildExcludedFollowers } from "./cross-build-native.ts";

function record(
  output: string,
  phase: string,
  started: number,
  fields: {
    path?: string;
    bytes?: number;
    sha256?: string;
    fixture?: string;
    general?: string;
    cacheHit?: boolean;
    peakRssMiB?: number;
    failed?: boolean;
    memoryWaitMs?: number;
  },
  worker = Number(process.env.TINT_GATE_NATIVE_WORKER_PID) || undefined,
) {
  const elapsedMs = performance.now() - started;
  appendFileSync(
    output,
    JSON.stringify({
      phase,
      elapsedMs,
      pid: process.pid,
      worker,
      endedAt: Date.now(),
      ...fields,
    }) + "\n",
  );
}

/** SHA-256 of a built image, so the journal names exactly what ran. */
function fileSha256(path: string): string {
  const fd = openSync(path, "r");
  try {
    const hash = createHash("sha256"),
      chunk = Buffer.allocUnsafe(1 << 20);
    for (let length; (length = readSync(fd, chunk)) !== 0;)
      hash.update(chunk.subarray(0, length));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

export function withNativeFixtureMemory<T>(
  run: (waitMs: number) => T,
  env = process.env,
): T {
  const output = env.TINT_GATE_NATIVE_IMAGES;
  if (!output) return run(0);
  const queued = performance.now();
  record(output, "memory-wait-start", queued, {});
  return withGateLock(
    gateMemorySlots(env),
    "fixture-build",
    env.TINT_GATE_LOCK_TIMING,
    () => {
      record(output, "memory-wait", queued, {});
      return run(performance.now() - queued);
    },
  );
}

/** A built image, with the reason its program took the general fallback. */
export interface NativeFixtureBuild {
  readonly path: string;
  readonly generalFallback?: string;
  /** True when the image was restored from the fixture cache rather than freshly compiled. */
  readonly cacheHit?: boolean;
}

export function buildNativeFixture(
  fixture: string,
  build: () => string | NativeFixtureBuild,
  env = process.env,
): string {
  const output = env.TINT_GATE_NATIVE_IMAGES;
  if (!output) {
    const built = build();
    return typeof built === "string" ? built : built.path;
  }
  return withNativeFixtureMemory((memoryWaitMs) => {
    const started = performance.now();
    record(output, "build-start", started, { fixture, memoryWaitMs });
    try {
      const built = build();
      const path = resolve(typeof built === "string" ? built : built.path);
      const general =
        typeof built === "string" ? undefined : built.generalFallback;
      const cacheHit =
        typeof built === "string" ? false : built.cacheHit === true;
      record(output, "build", started, {
        fixture,
        path,
        bytes: statSync(path).size,
        sha256: fileSha256(path),
        ...(general === undefined ? {} : { general }),
        ...(cacheHit ? { cacheHit: true } : {}),
        // The building process's peak resident size so far (memory slots).
        peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
        memoryWaitMs,
      });
      return path;
    } catch (error) {
      record(output, "build", started, {
        fixture,
        failed: true,
        memoryWaitMs,
      });
      throw error;
    }
  }, env);
}

// Only paths that still identify the admitted executable can skip admission.
const admitted = new Map<
  string,
  { dev: number; ino: number; ctimeMs: number }
>();

function queueNativeFixture(
  image: string,
  admit: (() => void) | undefined,
  env: NodeJS.ProcessEnv,
  output: string,
) {
  const file = env.TINT_GATE_EXCLUSIVE_LOCK;
  const path = resolve(image);
  const stat = statSync(path);
  const worker = Number(env.TINT_GATE_NATIVE_WORKER_PID) || undefined;
  const fields = { path, bytes: stat.size };
  const queued = performance.now();
  if (file) record(output, "lock-wait-start", queued, fields, worker);
  function begin(
    lock: GateLock | undefined,
    admissionOnly = false,
  ): () => void {
    const acquired = performance.now();
    function releaseLock() {
      if (!lock) return;
      try {
        record(output, "lock-release", acquired, fields, worker);
      } finally {
        lock.release();
      }
    }
    let started: number;
    try {
      if (lock) record(output, "lock-wait", queued, fields, worker);
      const previous = admitted.get(path);
      if (
        admit &&
        !(
          previous?.dev === stat.dev &&
          previous.ino === stat.ino &&
          previous.ctimeMs === stat.ctimeMs
        )
      ) {
        const admissionStarted = performance.now();
        record(output, "admission-start", admissionStarted, fields, worker);
        try {
          admit();
          admitted.set(path, {
            dev: stat.dev,
            ino: stat.ino,
            ctimeMs: stat.ctimeMs,
          });
          record(output, "admission", admissionStarted, fields, worker);
        } catch (error) {
          record(
            output,
            "admission",
            admissionStarted,
            { ...fields, failed: true },
            worker,
          );
          throw error;
        }
      }
      started = performance.now();
      if (!admissionOnly)
        record(output, "execution-start", started, fields, worker);
    } catch (error) {
      releaseLock();
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      try {
        if (!admissionOnly)
          record(output, "execution", started, fields, worker);
      } finally {
        releaseLock();
      }
    };
  }
  return { file, begin };
}

export async function beginNativeFixtureExecution(
  image: string,
  admit: (() => void) | undefined,
  env = process.env,
): Promise<() => void> {
  const output = env.TINT_GATE_NATIVE_IMAGES;
  if (!output) {
    admit?.();
    return () => {};
  }
  const { file, begin } = queueNativeFixture(image, admit, env, output);
  return begin(
    file
      ? await acquireGateLock(
          [file],
          "fixture-launch",
          env.TINT_GATE_LOCK_TIMING,
        )
      : undefined,
  );
}

export function runNativeFixture<T>(
  image: string,
  execute: () => T,
  admit?: () => void,
  env = process.env,
  admissionOnly = false,
): T {
  const output = env.TINT_GATE_NATIVE_IMAGES;
  if (!output) {
    admit?.();
    return execute();
  }
  // When an exclusive launch lock is configured, synchronize admission and
  // execution across concurrent workers; otherwise log phases and run directly.
  const { file, begin } = queueNativeFixture(image, admit, env, output);
  const release = begin(
    file
      ? acquireGateLockSync([file], "fixture-launch", env.TINT_GATE_LOCK_TIMING)
      : undefined,
    admissionOnly,
  );
  try {
    return execute();
  } finally {
    release();
  }
}

/** In the gate, callers with their own launch path defer admission to it. */
export function nativeFixtureBuildOnlyMode(): string {
  return process.env.TINT_GATE_NATIVE_IMAGES ? "defer-admission" : "1";
}

/** Images at least this large link the general runtime surface or the
 * in-image compiler; each costs minutes to build on the CI runner. */
const largeImageBytes = 16 * 1024 * 1024;

if (import.meta.main) {
  const journal = process.argv[2];
  if (!journal) throw Error("Expected a native fixture journal");
  const images = {
    built: new Set<string>(),
    admitted: new Set<string>(),
    launched: new Set<string>(),
  };
  /** Fixtures whose program took the general fallback, and large images. */
  const general = new Map<string, string>(),
    large = new Map<string, string>(),
    freshLarge = new Map<string, string>(),
    peaks: [number, string][] = [],
    workerFiles = new Map<number, string>(),
    followerBuilds: string[] = [];
  if (statSync(journal, { throwIfNoEntry: false })) {
    for (const line of readFileSync(journal, "utf8").trimEnd().split("\n")) {
      if (!line) continue;
      const event = JSON.parse(line) as {
        phase: string;
        worker?: number;
        file?: string;
        path?: string;
        bytes?: number;
        fixture?: string;
        general?: string;
        cacheHit?: boolean;
        peakRssMiB?: number;
        failed?: boolean;
      };
      if (
        event.phase === "worker-start" &&
        event.worker !== undefined &&
        event.file !== undefined
      ) {
        workerFiles.set(event.worker, event.file);
      }
      if (event.path && !event.failed) {
        if (event.phase === "build") {
          images.built.add(event.path);
          const fixture = event.fixture ?? event.path;
          const workerFile =
            event.worker !== undefined
              ? workerFiles.get(event.worker)
              : undefined;
          const isCacheHit = event.cacheHit === true;
          if (
            !isCacheHit &&
            workerFile !== undefined &&
            crossBuildExcludedFollowers.has(workerFile)
          ) {
            followerBuilds.push(
              `${workerFile} (${fixture}, ${event.bytes ?? 0} bytes)`,
            );
          }
          if (event.general !== undefined)
            general.set(event.path, fixture + ": " + event.general);
          if ((event.bytes ?? 0) >= largeImageBytes) {
            const label = fixture + ": " + event.bytes + " bytes";
            large.set(event.path, label);
            if (!isCacheHit) freshLarge.set(event.path, label);
          }
          if (event.peakRssMiB !== undefined)
            peaks.push([event.peakRssMiB, fixture]);
        }
        if (event.phase === "admission") images.admitted.add(event.path);
        if (event.phase === "execution-start") images.launched.add(event.path);
      }
    }
  }
  console.log(
    `native-images built=${images.built.size} admitted=${images.admitted.size} launch-attempted=${images.launched.size} general-fallbacks=${general.size} large-images=${large.size} journal=${journal}`,
  );
  for (const entry of general.values())
    console.log("native-images general fallback: " + entry);
  for (const entry of large.values())
    console.log("native-images large image: " + entry);
  // Peak resident sizes of building processes, for sizing memory slots.
  peaks.sort((a, b) => b[0] - a[0]);
  for (const [mib, fixture] of peaks.slice(0, 5))
    console.log(
      "native-images peak build RSS: " + fixture + ": " + mib + " MiB",
    );
  const expectPrebuilt = process.env.TINT_GATE_EXPECT_PREBUILT === "1";
  const warnPrefix =
    process.env.GITHUB_ACTIONS === "true" ? "::warning::" : "WARNING: ";
  for (const entry of followerBuilds) {
    console.log(
      `${warnPrefix}crossBuildExcluded follower triggered a fresh native build: ${entry}`,
    );
  }
  if (expectPrebuilt) {
    for (const entry of freshLarge.values()) {
      console.log(
        `${warnPrefix}fresh large native image built on prebuilt host: ${entry}`,
      );
    }
    if (followerBuilds.length > 0) {
      console.error(
        `FAIL: ${followerBuilds.length} crossBuildExcluded follower(s) triggered fresh build(s) on prebuilt host`,
      );
      process.exitCode = 1;
    }
  }
}
