import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEntrySourceGraph } from "../packages/compiler/dist/cli.js";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import { createNodeFileHost } from "./node-file-host.ts";

export interface ComparativeGroupSpec {
  readonly name: string;
  readonly kind: "startup" | "bench";
  readonly entries: readonly {
    readonly variant: string;
    readonly file: string;
    readonly requireTyped?: boolean;
  }[];
  readonly nodeEventLoop: boolean;
  readonly nodeWorkers?: boolean;
}

export const COMPARATIVE_GROUPS: readonly ComparativeGroupSpec[] = [
  {
    name: "startup",
    kind: "startup",
    entries: [
      {
        variant: "hello",
        file: "benchmarks/comparative/groups/startup-hello.ts",
      },
      {
        variant: "url-json",
        file: "benchmarks/comparative/groups/startup-runtime.mjs",
      },
    ],
    nodeEventLoop: false,
  },
  {
    name: "language-typed",
    kind: "bench",
    entries: [
      {
        variant: "typed",
        file: "benchmarks/comparative/groups/language-typed.ts",
      },
    ],
    nodeEventLoop: false,
  },
  {
    name: "language-untyped",
    kind: "bench",
    entries: [
      {
        variant: "untyped",
        file: "benchmarks/comparative/groups/language-js.mjs",
      },
    ],
    nodeEventLoop: false,
  },
  {
    name: "strings-regexp",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/strings-regexp.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "json",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/json.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "buffer-encoding",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/buffer-encoding.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "url-web",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/url-web.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "crypto",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/crypto.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "zlib",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/zlib.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "fs-path",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/fs-path.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "streams",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/streams.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "events-timers",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/events-timers.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "net-http-sqlite",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/net-http-sqlite.ts",
      },
    ],
    nodeEventLoop: true,
  },
  {
    name: "worker-threads",
    kind: "bench",
    entries: [
      {
        variant: "default",
        file: "benchmarks/comparative/groups/worker-threads.ts",
      },
    ],
    nodeEventLoop: true,
    nodeWorkers: true,
  },
];

export interface ComparativeCaseResult {
  readonly group: string;
  readonly variant: string;
  readonly name: string;
  readonly operations: number;
  readonly checksum: string;
  readonly equivalenceVerified: boolean;
  readonly nodeMedianMs: number;
  readonly nodeIqrMs: number;
  readonly tintMedianMs: number;
  readonly tintIqrMs: number;
  /** Ratio `nodeMedianMs / tintMedianMs` (> 1.0 means Tint is faster). */
  readonly speedup: number;
  readonly sampleCount: number;
}

export interface ComparativeGroupReport {
  readonly group: string;
  readonly buildMs: number;
  readonly binarySizeBytes: number;
  readonly geoMeanSpeedup: number;
  readonly cases: readonly ComparativeCaseResult[];
}

export interface ComparativeReport {
  readonly protocol: "tint-comparative-bench-v1";
  readonly generatedAt: string;
  readonly rounds: number;
  readonly optimization: "none" | "basic" | "compact";
  readonly environment: {
    readonly platform: string;
    readonly arch: string;
    readonly osRelease: string;
    readonly cpu: string;
    readonly nodeVersion: string;
  };
  readonly overallGeoMeanSpeedup: number;
  readonly fasterCount: number;
  readonly totalCases: number;
  readonly groups: readonly ComparativeGroupReport[];
}

interface RawBenchRecord {
  readonly group: string;
  readonly variant: string;
  readonly name: string;
  readonly operations: number;
  readonly checksum: string;
  readonly samplesMs: readonly number[];
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! * (hi - idx) + sorted[hi]! * (idx - lo);
}

export function summarizeSamples(samples: readonly number[]): {
  readonly median: number;
  readonly iqr: number;
} {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    median: percentile(sorted, 0.5),
    iqr: percentile(sorted, 0.75) - percentile(sorted, 0.25),
  };
}

export function geometricMean(values: readonly number[]): number {
  const positive = values.filter((v) => Number.isFinite(v) && v > 0);
  if (positive.length === 0) return 0;
  let sumLog = 0;
  for (const v of positive) sumLog += Math.log(v);
  return Math.exp(sumLog / positive.length);
}

function buildNativeBenchmark(
  entryFile: string,
  label: string,
  options: {
    readonly nodeEventLoop: boolean;
    readonly nodeWorkers?: boolean;
    readonly optimization: "none" | "basic" | "compact";
  },
): {
  readonly binaryPath: string;
  readonly buildMs: number;
  readonly binarySizeBytes: number;
  readonly dispose: () => void;
} {
  const target = nativeFixtureTarget();
  const host = createNodeFileHost();
  const absEntry = resolve(entryFile);
  const t0 = Date.now();
  const loaded = loadEntrySourceGraph(host, absEntry, {
    target,
    mappings: [],
  });
  if (!loaded.ok) {
    throw new Error(`Failed to load ${entryFile}: ${loaded.error}`);
  }
  const needsLoop = options.nodeEventLoop || loaded.value.usesNodeEventLoop;
  const binaryPath = prepareHostedFixture(
    'import "./entry";\n',
    `comp-bench-${label.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
    [["./entry", loaded.value.entryId]],
    loaded.value.modules,
    [],
    [],
    {
      managedBytes: 512 * 1024 * 1024,
      allocationCapacity: 4 * 1024 * 1024,
      stackBytes: 8 * 1024 * 1024,
      nodeEventLoop: needsLoop,
      ...(options.nodeWorkers ? { nodeWorkers: true, threaded: true } : {}),
      optimization: options.optimization,
    },
  );
  const buildMs = Date.now() - t0;
  const binarySizeBytes = statSync(binaryPath).size;
  return {
    binaryPath,
    buildMs,
    binarySizeBytes,
    dispose: () =>
      rmSync(dirname(binaryPath), { recursive: true, force: true }),
  };
}

function execProcess(
  binary: string,
  args: readonly string[],
  timeoutMs = 180000,
): { readonly stdout: string; readonly elapsedMs: number } {
  const t0 = performance.now();
  const res = spawnSync(binary, [...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  const elapsedMs = performance.now() - t0;
  if (res.error) {
    throw new Error(`Process ${binary} failed: ${res.error.message}`);
  }
  if (res.signal) {
    throw new Error(
      `Process ${binary} terminated by signal ${res.signal}\n${res.stderr}`,
    );
  }
  if (res.status !== 0) {
    throw new Error(
      `Process ${binary} exited ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
  }
  return { stdout: res.stdout, elapsedMs };
}

function parseBenchOutput(stdout: string): RawBenchRecord[] {
  const out: RawBenchRecord[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("BENCH_RESULT:")) {
      out.push(
        JSON.parse(line.slice("BENCH_RESULT:".length)) as RawBenchRecord,
      );
    }
  }
  return out;
}

function runStartupGroup(
  spec: ComparativeGroupSpec,
  rounds: number,
  optimization: "none" | "basic" | "compact",
): ComparativeGroupReport {
  const samplesPerRound = 5;
  let totalBuildMs = 0;
  let maxBinarySize = 0;
  const cases: ComparativeCaseResult[] = [];

  for (const entry of spec.entries) {
    const built = buildNativeBenchmark(
      entry.file,
      `${spec.name}-${entry.variant}`,
      { nodeEventLoop: spec.nodeEventLoop, optimization },
    );
    totalBuildMs += built.buildMs;
    maxBinarySize = Math.max(maxBinarySize, built.binarySizeBytes);
    try {
      const nodeSamples: number[] = [];
      const tintSamples: number[] = [];
      let nodeOut = "";
      let tintOut = "";

      // Warmup 1 each
      execProcess(process.execPath, [resolve(entry.file)]);
      execProcess(built.binaryPath, []);

      for (let r = 0; r < rounds * samplesPerRound; r++) {
        const nodeFirst = (r & 1) === 0;
        if (nodeFirst) {
          const n = execProcess(process.execPath, [resolve(entry.file)]);
          const t = execProcess(built.binaryPath, []);
          nodeSamples.push(n.elapsedMs);
          tintSamples.push(t.elapsedMs);
          nodeOut = n.stdout.trim();
          tintOut = t.stdout.trim();
        } else {
          const t = execProcess(built.binaryPath, []);
          const n = execProcess(process.execPath, [resolve(entry.file)]);
          tintSamples.push(t.elapsedMs);
          nodeSamples.push(n.elapsedMs);
          tintOut = t.stdout.trim();
          nodeOut = n.stdout.trim();
        }
        assert.equal(
          tintOut,
          nodeOut,
          `Startup equivalence mismatch for ${entry.variant}: tint=${tintOut} node=${nodeOut}`,
        );
      }

      const nStat = summarizeSamples(nodeSamples);
      const tStat = summarizeSamples(tintSamples);
      cases.push({
        group: spec.name,
        variant: entry.variant,
        name: `cold-startup-${entry.variant}`,
        operations: 1,
        checksum: nodeOut,
        equivalenceVerified: tintOut === nodeOut,
        nodeMedianMs: nStat.median,
        nodeIqrMs: nStat.iqr,
        tintMedianMs: tStat.median,
        tintIqrMs: tStat.iqr,
        speedup: tStat.median > 0 ? nStat.median / tStat.median : 0,
        sampleCount: nodeSamples.length,
      });
    } finally {
      built.dispose();
    }
  }

  return {
    group: spec.name,
    buildMs: totalBuildMs,
    binarySizeBytes: maxBinarySize,
    geoMeanSpeedup: geometricMean(cases.map((c) => c.speedup)),
    cases,
  };
}

function runStandardGroup(
  spec: ComparativeGroupSpec,
  rounds: number,
  optimization: "none" | "basic" | "compact",
): ComparativeGroupReport {
  let totalBuildMs = 0;
  let maxBinarySize = 0;
  const cases: ComparativeCaseResult[] = [];

  for (const entry of spec.entries) {
    const built = buildNativeBenchmark(
      entry.file,
      `${spec.name}-${entry.variant}`,
      {
        nodeEventLoop: spec.nodeEventLoop,
        ...(spec.nodeWorkers ? { nodeWorkers: true } : {}),
        optimization,
      },
    );
    totalBuildMs += built.buildMs;
    maxBinarySize = Math.max(maxBinarySize, built.binarySizeBytes);

    try {
      const nodeSamplesByCase = new Map<string, number[]>();
      const tintSamplesByCase = new Map<string, number[]>();
      const nodeMeta = new Map<string, RawBenchRecord>();
      const tintMeta = new Map<string, RawBenchRecord>();
      const order: string[] = [];

      for (let r = 0; r < rounds; r++) {
        const nodeFirst = (r & 1) === 0;
        const runNode = () => {
          const out = execProcess(process.execPath, [resolve(entry.file)]);
          for (const rec of parseBenchOutput(out.stdout)) {
            if (!nodeMeta.has(rec.name)) {
              nodeMeta.set(rec.name, rec);
              order.push(rec.name);
            } else {
              assert.equal(
                rec.checksum,
                nodeMeta.get(rec.name)!.checksum,
                `Node checksum drift on ${spec.name}/${rec.name}`,
              );
            }
            const arr = nodeSamplesByCase.get(rec.name) ?? [];
            arr.push(...rec.samplesMs);
            nodeSamplesByCase.set(rec.name, arr);
          }
        };
        const runTint = () => {
          const out = execProcess(built.binaryPath, []);
          for (const rec of parseBenchOutput(out.stdout)) {
            if (!tintMeta.has(rec.name)) {
              tintMeta.set(rec.name, rec);
            } else {
              assert.equal(
                rec.checksum,
                tintMeta.get(rec.name)!.checksum,
                `Tint checksum drift on ${spec.name}/${rec.name}`,
              );
            }
            const arr = tintSamplesByCase.get(rec.name) ?? [];
            arr.push(...rec.samplesMs);
            tintSamplesByCase.set(rec.name, arr);
          }
        };

        if (nodeFirst) {
          runNode();
          runTint();
        } else {
          runTint();
          runNode();
        }
      }

      for (const name of order) {
        const nRec = nodeMeta.get(name)!;
        const tRec = tintMeta.get(name);
        assert.ok(
          tRec !== undefined,
          `Missing Tint result for ${spec.name}/${name}`,
        );
        assert.equal(
          tRec.checksum,
          nRec.checksum,
          `Equivalence mismatch for ${spec.name}/${entry.variant}/${name}: tint=${tRec.checksum} node=${nRec.checksum}`,
        );
        const nStat = summarizeSamples(nodeSamplesByCase.get(name)!);
        const tStat = summarizeSamples(tintSamplesByCase.get(name)!);
        cases.push({
          group: spec.name,
          variant: entry.variant,
          name,
          operations: nRec.operations,
          checksum: nRec.checksum,
          equivalenceVerified: tRec.checksum === nRec.checksum,
          nodeMedianMs: nStat.median,
          nodeIqrMs: nStat.iqr,
          tintMedianMs: tStat.median,
          tintIqrMs: tStat.iqr,
          speedup: tStat.median > 0 ? nStat.median / tStat.median : 0,
          sampleCount: nodeSamplesByCase.get(name)!.length,
        });
      }
    } finally {
      built.dispose();
    }
  }

  return {
    group: spec.name,
    buildMs: totalBuildMs,
    binarySizeBytes: maxBinarySize,
    geoMeanSpeedup: geometricMean(cases.map((c) => c.speedup)),
    cases,
  };
}

export function formatComparativeMarkdown(report: ComparativeReport): string {
  const lines: string[] = [
    `## Weekly Comparative Benchmarks: Tint vs Node.js ${report.environment.nodeVersion}`,
    "",
    `- **Host:** \`${report.environment.platform}/${report.environment.arch}\` (${report.environment.cpu})`,
    `- **Optimization:** \`${report.optimization}\` | **Paired interleaved rounds:** ${report.rounds}`,
    `- **Overall geometric mean speedup:** **${report.overallGeoMeanSpeedup.toFixed(2)}x** (${report.fasterCount}/${report.totalCases} cases >= 1.0x Node.js; 100% checksum equivalence verified)`,
    "",
    "### Subsystem Scorecard",
    "",
    "| Subsystem | Cases | Tint >= Node | Geo-Mean Speedup | Build Time | Binary Size |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const g of report.groups) {
    const faster = g.cases.filter((c) => c.speedup >= 1.0).length;
    const status = g.geoMeanSpeedup >= 1.0 ? "faster" : "slower";
    lines.push(
      `| \`${g.group}\` | ${g.cases.length} | ${faster}/${g.cases.length} | **${g.geoMeanSpeedup.toFixed(2)}x** (${status}) | ${(g.buildMs / 1000).toFixed(1)}s | ${(g.binarySizeBytes / (1024 * 1024)).toFixed(1)} MiB |`,
    );
  }
  lines.push("");
  lines.push("### Per-Benchmark Breakdown");
  lines.push("");
  lines.push(
    "| Subsystem | Variant | Benchmark | Node median | Tint median | Speedup (Node/Tint) | Equiv |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const g of report.groups) {
    for (const c of g.cases) {
      lines.push(
        `| \`${c.group}\` | \`${c.variant}\` | \`${c.name}\` | ${c.nodeMedianMs.toFixed(2)} ms | ${c.tintMedianMs.toFixed(2)} ms | **${c.speedup.toFixed(2)}x** | ${c.equivalenceVerified ? "ok" : "MISMATCH"} |`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function mergeComparativeReports(
  reports: readonly ComparativeReport[],
): ComparativeReport {
  assert.ok(
    reports.length > 0,
    "Cannot merge empty list of comparative reports",
  );
  const first = reports[0]!;
  const groups: ComparativeGroupReport[] = [];
  for (const r of reports) groups.push(...r.groups);
  const groupOrder = new Map(COMPARATIVE_GROUPS.map((g, i) => [g.name, i]));
  groups.sort(
    (a, b) =>
      (groupOrder.get(a.group) ?? Number.MAX_SAFE_INTEGER) -
        (groupOrder.get(b.group) ?? Number.MAX_SAFE_INTEGER) ||
      a.group.localeCompare(b.group),
  );
  const allCases = groups.flatMap((g) => g.cases);
  const fasterCount = allCases.filter((c) => c.speedup >= 1.0).length;
  return {
    protocol: "tint-comparative-bench-v1",
    generatedAt: new Date().toISOString(),
    rounds: first.rounds,
    optimization: first.optimization,
    environment: first.environment,
    overallGeoMeanSpeedup: geometricMean(allCases.map((c) => c.speedup)),
    fasterCount,
    totalCases: allCases.length,
    groups,
  };
}

function main(): void {
  const args = process.argv.slice(2);
  const selectedGroups: string[] = [];
  let rounds = 3;
  let optimization: "none" | "basic" | "compact" = "basic";
  let reportPath: string | undefined;
  let markdownPath: string | undefined;
  let mergeDir: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--group" && args[i + 1]) selectedGroups.push(args[++i]!);
    else if (arg === "--rounds" && args[i + 1]) rounds = Number(args[++i]!);
    else if (arg === "--optimization" && args[i + 1]) {
      const opt = args[++i]!;
      if (opt === "none" || opt === "basic" || opt === "compact") {
        optimization = opt;
      } else {
        throw new Error(`Invalid optimization mode: ${opt}`);
      }
    } else if (arg === "--report" && args[i + 1])
      reportPath = resolve(args[++i]!);
    else if (arg === "--markdown" && args[i + 1])
      markdownPath = resolve(args[++i]!);
    else if (arg === "--merge" && args[i + 1]) mergeDir = resolve(args[++i]!);
  }

  let report: ComparativeReport;
  if (mergeDir !== undefined) {
    const collectJsonFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          out.push(...collectJsonFiles(full));
        } else if (entry.endsWith(".json")) {
          out.push(full);
        }
      }
      return out.sort();
    };
    const jsonFiles = collectJsonFiles(mergeDir);
    const parsed = jsonFiles.map(
      (p) => JSON.parse(readFileSync(p, "utf8")) as ComparativeReport,
    );
    report = mergeComparativeReports(parsed);
  } else {
    const specs =
      selectedGroups.length === 0 || selectedGroups.includes("all")
        ? COMPARATIVE_GROUPS
        : selectedGroups.map((name) => {
            const found = COMPARATIVE_GROUPS.find((g) => g.name === name);
            if (!found)
              throw new Error(`Unknown comparative bench group: ${name}`);
            return found;
          });

    const groups: ComparativeGroupReport[] = [];
    for (const spec of specs) {
      console.log(`\n=== Comparative benchmark group: ${spec.name} ===`);
      const res =
        spec.kind === "startup"
          ? runStartupGroup(spec, rounds, optimization)
          : runStandardGroup(spec, rounds, optimization);
      groups.push(res);
      console.log(
        `[BENCH ${spec.name.padEnd(16)}] geo-mean: ${res.geoMeanSpeedup.toFixed(2)}x (${res.cases.length} cases, build ${(res.buildMs / 1000).toFixed(1)}s)`,
      );
      for (const c of res.cases) {
        console.log(
          `  ${c.variant.padEnd(8)} ${c.name.padEnd(36)} Node=${c.nodeMedianMs.toFixed(2)}ms  Tint=${c.tintMedianMs.toFixed(2)}ms  => ${c.speedup.toFixed(2)}x`,
        );
      }
    }

    const allCases = groups.flatMap((g) => g.cases);
    report = {
      protocol: "tint-comparative-bench-v1",
      generatedAt: new Date().toISOString(),
      rounds,
      optimization,
      environment: {
        platform: platform(),
        arch: arch(),
        osRelease: release(),
        cpu: cpus()[0]?.model ?? "unknown",
        nodeVersion: process.version,
      },
      overallGeoMeanSpeedup: geometricMean(allCases.map((c) => c.speedup)),
      fasterCount: allCases.filter((c) => c.speedup >= 1.0).length,
      totalCases: allCases.length,
      groups,
    };
  }

  const markdown = formatComparativeMarkdown(report);
  if (reportPath !== undefined) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`\nWrote comparative benchmark report: ${reportPath}`);
  }
  if (markdownPath !== undefined) {
    mkdirSync(dirname(markdownPath), { recursive: true });
    writeFileSync(markdownPath, markdown, "utf8");
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + "\n", "utf8");
  }
  if (existsSync("/dev/null")) {
    console.log(
      `\nOverall: ${report.overallGeoMeanSpeedup.toFixed(2)}x geo-mean (${report.fasterCount}/${report.totalCases} cases >= 1.0x Node.js)`,
    );
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
