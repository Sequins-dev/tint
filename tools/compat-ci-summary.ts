import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type CompatSuiteKind = "wpt" | "citgm" | "node-core";

export interface CompatSummaryOptions {
  readonly kind: CompatSuiteKind;
  readonly reportPath: string;
  readonly baselinePath?: string;
  readonly assertPassing?: readonly string[];
  readonly minPassed?: number;
}

export interface CompatSummaryResult {
  readonly markdown: string;
  readonly passedCount: number;
  readonly totalCount: number;
  readonly errors: readonly string[];
}

interface WptReportJson {
  readonly commit?: string;
  readonly wptCommit?: string;
  readonly group?: "wintertc" | "extra";
  readonly slices: readonly {
    readonly slice: string;
    readonly runnable: number;
    readonly filesPassed: number;
    readonly filesFailed: number;
    readonly subtestsPassed: number;
    readonly subtestsFailed: number;
  }[];
}

interface CitgmReportJson {
  readonly citgmCommit?: string;
  readonly packages: readonly {
    readonly package: string;
    readonly totalFiles: number;
    readonly filesPassed: number;
    readonly filesFailed: number;
    readonly casesPassed: number;
    readonly casesFailed: number;
  }[];
}

interface NodeCoreReportJson {
  readonly nodeTag?: string;
  readonly categories: readonly {
    readonly category: string;
    readonly totalDiscovered: number;
    readonly runnable: number;
    readonly skipped: number;
    readonly passed: number;
    readonly failed: number;
  }[];
}

function formatDelta(current: number, baseline: number | undefined): string {
  if (baseline === undefined) return "—";
  const diff = current - baseline;
  if (diff === 0) return "0";
  return diff > 0 ? `+${diff}` : String(diff);
}

function formatPercent(passed: number, total: number): string {
  if (total === 0) return "0.0%";
  return `${((passed / total) * 100).toFixed(1)}%`;
}

export function summarizeCompatReport(
  options: CompatSummaryOptions,
): CompatSummaryResult {
  const reportRaw = JSON.parse(
    readFileSync(options.reportPath, "utf8"),
  ) as unknown;
  const baselineRaw =
    options.baselinePath !== undefined
      ? (JSON.parse(readFileSync(options.baselinePath, "utf8")) as unknown)
      : undefined;
  const errors: string[] = [];
  const assertPassing = new Set(options.assertPassing ?? []);

  if (options.kind === "wpt") {
    const report = reportRaw as WptReportJson;
    const baseline = baselineRaw as WptReportJson | undefined;
    const baseBySlice = new Map(
      (baseline?.slices ?? []).map((s) => [s.slice, s]),
    );
    let totalPassed = 0;
    let totalSubtests = 0;
    let totalFilesPassed = 0;
    let totalRunnable = 0;
    const rows: string[] = [];

    for (const s of report.slices) {
      const subTotal = s.subtestsPassed + s.subtestsFailed;
      totalPassed += s.subtestsPassed;
      totalSubtests += subTotal;
      totalFilesPassed += s.filesPassed;
      totalRunnable += s.runnable;
      const base = baseBySlice.get(s.slice);
      rows.push(
        `| \`${s.slice}\` | ${s.filesPassed}/${s.runnable} | ${s.subtestsPassed}/${subTotal} (${formatPercent(s.subtestsPassed, subTotal)}) | ${formatDelta(s.subtestsPassed, base?.subtestsPassed)} |`,
      );
      if (assertPassing.has(s.slice)) {
        if (s.runnable === 0 || s.filesFailed > 0 || s.subtestsFailed > 0) {
          errors.push(
            `WPT slice "${s.slice}" regressed: ${s.filesPassed}/${s.runnable} files, ${s.subtestsPassed}/${subTotal} subtests`,
          );
        }
      }
    }
    for (const req of assertPassing) {
      if (!report.slices.some((s) => s.slice === req)) {
        errors.push(`WPT slice "${req}" missing from report`);
      }
    }
    if (options.minPassed !== undefined && totalPassed < options.minPassed) {
      errors.push(
        `WPT subtests passed (${totalPassed}) fell below minimum (${options.minPassed})`,
      );
    }
    if (report.slices.length === 0 || totalSubtests === 0) {
      errors.push("WPT report contains zero subtests");
    }

    const heading =
      report.group === "extra"
        ? "Extra WPT Compatibility (Non-WinterTC)"
        : "WinterTC WPT Compatibility";
    const commitTag =
      (report.wptCommit ?? report.commit)?.slice(0, 10) ?? "pinned";
    const markdown = [
      `## ${heading} (${commitTag})`,
      "",
      `Total: **${totalPassed}/${totalSubtests} subtests passed (${formatPercent(totalPassed, totalSubtests)})**, **${totalFilesPassed}/${totalRunnable} runnable files passed**.`,
      "",
      "| Slice | Files | Subtests | Delta vs Baseline |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n");
    return {
      markdown,
      passedCount: totalPassed,
      totalCount: totalSubtests,
      errors,
    };
  }

  if (options.kind === "citgm") {
    const report = reportRaw as CitgmReportJson;
    const baseline = baselineRaw as CitgmReportJson | undefined;
    const baseByPkg = new Map(
      (baseline?.packages ?? []).map((p) => [p.package, p]),
    );
    let totalCasesPassed = 0;
    let totalCases = 0;
    let totalFilesPassed = 0;
    let totalFiles = 0;
    const rows: string[] = [];

    for (const p of report.packages) {
      const caseTotal = p.casesPassed + p.casesFailed;
      totalCasesPassed += p.casesPassed;
      totalCases += caseTotal;
      totalFilesPassed += p.filesPassed;
      totalFiles += p.totalFiles;
      const base = baseByPkg.get(p.package);
      rows.push(
        `| \`${p.package}\` | ${p.filesPassed}/${p.totalFiles} | ${p.casesPassed}/${caseTotal} (${formatPercent(p.casesPassed, caseTotal)}) | ${formatDelta(p.casesPassed, base?.casesPassed)} |`,
      );
      if (assertPassing.has(p.package)) {
        if (p.totalFiles === 0 || p.filesFailed > 0 || p.casesFailed > 0) {
          errors.push(
            `CITGM package "${p.package}" regressed: ${p.filesPassed}/${p.totalFiles} files, ${p.casesPassed}/${caseTotal} cases`,
          );
        }
      }
    }
    for (const req of assertPassing) {
      if (!report.packages.some((p) => p.package === req)) {
        errors.push(`CITGM package "${req}" missing from report`);
      }
    }
    if (
      options.minPassed !== undefined &&
      totalCasesPassed < options.minPassed
    ) {
      errors.push(
        `CITGM cases passed (${totalCasesPassed}) fell below minimum (${options.minPassed})`,
      );
    }
    if (report.packages.length === 0 || totalCases === 0) {
      errors.push("CITGM report contains zero cases");
    }

    const markdown = [
      `## CITGM Compatibility (${report.citgmCommit?.slice(0, 10) ?? "pinned"})`,
      "",
      `Total: **${totalFilesPassed}/${totalFiles} files passed (${formatPercent(totalFilesPassed, totalFiles)})**, **${totalCasesPassed}/${totalCases} cases passed (${formatPercent(totalCasesPassed, totalCases)})**.`,
      "",
      "| Package | Files | Cases | Delta vs Baseline |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n");
    return {
      markdown,
      passedCount: totalCasesPassed,
      totalCount: totalCases,
      errors,
    };
  }

  const report = reportRaw as NodeCoreReportJson;
  const baseline = baselineRaw as NodeCoreReportJson | undefined;
  const baseByCat = new Map(
    (baseline?.categories ?? []).map((c) => [c.category, c]),
  );
  let totalPassed = 0;
  let totalRunnable = 0;
  let totalDiscovered = 0;
  const rows: string[] = [];

  for (const c of report.categories) {
    totalPassed += c.passed;
    totalRunnable += c.runnable;
    totalDiscovered += c.totalDiscovered;
    const base = baseByCat.get(c.category);
    rows.push(
      `| \`${c.category}\` | ${c.passed}/${c.runnable} (${formatPercent(c.passed, c.runnable)}) | ${c.skipped}/${c.totalDiscovered} | ${formatDelta(c.passed, base?.passed)} |`,
    );
    if (assertPassing.has(c.category)) {
      if (c.runnable === 0 || c.failed > 0) {
        errors.push(
          `Node core category "${c.category}" regressed: ${c.passed}/${c.runnable} passed`,
        );
      }
    }
  }
  for (const req of assertPassing) {
    if (!report.categories.some((c) => c.category === req)) {
      errors.push(`Node core category "${req}" missing from report`);
    }
  }
  if (options.minPassed !== undefined && totalPassed < options.minPassed) {
    errors.push(
      `Node core passed files (${totalPassed}) fell below minimum (${options.minPassed})`,
    );
  }
  if (report.categories.length === 0 || totalRunnable === 0) {
    errors.push("Node core report contains zero runnable tests");
  }

  const markdown = [
    `## Node.js Core Public-API Compatibility (${report.nodeTag ?? "pinned"})`,
    "",
    `Total: **${totalPassed}/${totalRunnable} runnable files passed (${formatPercent(totalPassed, totalRunnable)})** (${totalDiscovered - totalRunnable} excluded / ${totalDiscovered} discovered).`,
    "",
    "| Category | Passed / Runnable | Excluded / Total | Delta vs Baseline |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
  return {
    markdown,
    passedCount: totalPassed,
    totalCount: totalRunnable,
    errors,
  };
}

function main(): void {
  const args = process.argv.slice(2);
  let kind: CompatSuiteKind | undefined;
  let reportPath: string | undefined;
  let baselinePath: string | undefined;
  const assertPassing: string[] = [];
  let minPassed: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--kind" && args[i + 1]) kind = args[++i] as CompatSuiteKind;
    else if (arg === "--report" && args[i + 1])
      reportPath = resolve(args[++i]!);
    else if (arg === "--baseline" && args[i + 1])
      baselinePath = resolve(args[++i]!);
    else if (arg === "--assert-passing" && args[i + 1])
      assertPassing.push(args[++i]!);
    else if (arg === "--min-passed" && args[i + 1])
      minPassed = Number(args[++i]!);
  }

  if (kind === undefined || reportPath === undefined) {
    throw new Error(
      "Usage: node tools/compat-ci-summary.ts --kind <wpt|citgm|node-core> --report <path> [--baseline <path>] [--assert-passing <name> ...] [--min-passed <n>]",
    );
  }

  const result = summarizeCompatReport({
    kind,
    reportPath,
    ...(baselinePath === undefined ? {} : { baselinePath }),
    assertPassing,
    ...(minPassed === undefined ? {} : { minPassed }),
  });

  process.stdout.write(result.markdown);
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    appendFileSync(summaryFile, result.markdown + "\n", "utf8");
  }
  if (result.errors.length > 0) {
    for (const err of result.errors) {
      console.error(`ERROR: ${err}`);
    }
    process.exitCode = 1;
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
