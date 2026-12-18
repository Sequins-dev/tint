import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type CompatSuiteKind = "wpt" | "citgm" | "citgm-full" | "node-core";

export interface CompatSummaryOptions {
  readonly kind: CompatSuiteKind;
  readonly reportPath?: string;
  readonly mergeDir?: string;
  readonly outReportPath?: string;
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

export interface NodeCoreCategoryJson {
  readonly category: string;
  readonly totalDiscovered: number;
  readonly runnable: number;
  readonly skipped: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipBreakdown?: Readonly<Record<string, number>>;
  readonly buildMs?: number;
  readonly outcomes?: readonly unknown[];
}

export interface NodeCoreReportJson {
  readonly source?: string;
  readonly nodeTag?: string;
  readonly nodeCommit?: string;
  readonly generatedAt?: string;
  readonly categories: readonly NodeCoreCategoryJson[];
}

export function mergeNodeCoreReports(
  reports: readonly NodeCoreReportJson[],
): NodeCoreReportJson {
  if (reports.length === 0) {
    throw new Error("Cannot merge empty list of Node core reports");
  }
  const byCategory = new Map<string, NodeCoreCategoryJson>();
  let source = reports[0]!.source ?? "nodejs/node";
  let nodeTag = reports[0]!.nodeTag;
  let nodeCommit = reports[0]!.nodeCommit;
  for (const r of reports) {
    if (r.source) source = r.source;
    if (r.nodeTag) nodeTag = r.nodeTag;
    if (r.nodeCommit) nodeCommit = r.nodeCommit;
    for (const c of r.categories) {
      byCategory.set(c.category, c);
    }
  }
  const categories = [...byCategory.values()].sort((a, b) =>
    a.category.localeCompare(b.category),
  );
  return {
    source,
    ...(nodeTag === undefined ? {} : { nodeTag }),
    ...(nodeCommit === undefined ? {} : { nodeCommit }),
    generatedAt: new Date().toISOString(),
    categories,
  };
}

export type FullCitgmStatusJson =
  | "pass"
  | "fail"
  | "compile-error"
  | "install-error"
  | "timeout"
  | "no-test-script";

export interface FullCitgmPackageOutcomeJson {
  readonly package: string;
  readonly version: string | null;
  readonly status: FullCitgmStatusJson;
  readonly nativeAddon: boolean;
  readonly scripts: readonly string[];
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly error?: string;
  readonly outputTail?: string;
}

export interface FullCitgmReportJson {
  readonly source?: string;
  readonly citgmCommit?: string;
  readonly mode?: string;
  readonly shard?: { readonly index: number; readonly total: number };
  readonly totalCatalogPackages: number;
  readonly attemptedPackages: number;
  readonly passedPackages: number;
  readonly failedPackages: number;
  readonly generatedAt?: string;
  readonly packages: readonly FullCitgmPackageOutcomeJson[];
}

function collectJsonFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectJsonFiles(full));
    } else if (entry.endsWith(".json")) {
      results.push(full);
    }
  }
  return results.sort();
}

export function mergeFullCitgmReports(
  reports: readonly FullCitgmReportJson[],
): FullCitgmReportJson {
  if (reports.length === 0) {
    throw new Error("Cannot merge empty list of full CITGM reports");
  }
  const byPackage = new Map<string, FullCitgmPackageOutcomeJson>();
  let totalCatalogPackages = 0;
  let source = reports[0]!.source ?? "https://github.com/nodejs/citgm.git";
  let citgmCommit = reports[0]!.citgmCommit ?? "pinned";
  for (const r of reports) {
    if (r.totalCatalogPackages > totalCatalogPackages) {
      totalCatalogPackages = r.totalCatalogPackages;
    }
    if (r.source) source = r.source;
    if (r.citgmCommit) citgmCommit = r.citgmCommit;
    for (const pkg of r.packages) {
      byPackage.set(pkg.package, pkg);
    }
  }
  const packages = [...byPackage.values()].sort((a, b) =>
    a.package.localeCompare(b.package),
  );
  if (packages.length > totalCatalogPackages) {
    totalCatalogPackages = packages.length;
  }
  const passedPackages = packages.filter((p) => p.status === "pass").length;
  return {
    source,
    citgmCommit,
    mode: "full-unmodified",
    totalCatalogPackages,
    attemptedPackages: packages.length,
    passedPackages,
    failedPackages: packages.length - passedPackages,
    generatedAt: new Date().toISOString(),
    packages,
  };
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
  const baselineRaw =
    options.baselinePath !== undefined
      ? (JSON.parse(readFileSync(options.baselinePath, "utf8")) as unknown)
      : undefined;
  const errors: string[] = [];
  const assertPassing = new Set(options.assertPassing ?? []);

  if (options.kind === "citgm-full") {
    let report: FullCitgmReportJson;
    if (options.mergeDir !== undefined) {
      const files = collectJsonFiles(options.mergeDir);
      if (files.length === 0) {
        throw new Error(
          `No full CITGM shard JSON files found under ${options.mergeDir}`,
        );
      }
      const shardReports = files.map(
        (f) => JSON.parse(readFileSync(f, "utf8")) as FullCitgmReportJson,
      );
      report = mergeFullCitgmReports(shardReports);
      if (options.outReportPath !== undefined) {
        mkdirSync(dirname(options.outReportPath), { recursive: true });
        writeFileSync(
          options.outReportPath,
          JSON.stringify(report, null, 2) + "\n",
          "utf8",
        );
      }
    } else if (options.reportPath !== undefined) {
      report = JSON.parse(
        readFileSync(options.reportPath, "utf8"),
      ) as FullCitgmReportJson;
    } else {
      throw new Error(
        "citgm-full summary requires either reportPath or mergeDir",
      );
    }

    const baseline = baselineRaw as FullCitgmReportJson | undefined;
    const statusCounts: Record<FullCitgmStatusJson, number> = {
      pass: 0,
      fail: 0,
      "compile-error": 0,
      "install-error": 0,
      timeout: 0,
      "no-test-script": 0,
    };
    let nativeAddonCount = 0;
    const byPkg = new Map<string, FullCitgmPackageOutcomeJson>();
    for (const p of report.packages) {
      statusCounts[p.status] = (statusCounts[p.status] ?? 0) + 1;
      if (p.nativeAddon) nativeAddonCount++;
      byPkg.set(p.package, p);
    }
    for (const req of assertPassing) {
      const found = byPkg.get(req);
      if (!found) {
        errors.push(`Full CITGM package "${req}" missing from report`);
      } else if (found.status !== "pass") {
        errors.push(
          `Full CITGM package "${req}" regressed: status=${found.status} (${found.error ?? `exit=${found.exitCode}`})`,
        );
      }
    }
    const denominator = Math.max(
      report.totalCatalogPackages,
      report.packages.length,
    );
    if (
      options.minPassed !== undefined &&
      statusCounts.pass < options.minPassed
    ) {
      errors.push(
        `Full CITGM passed packages (${statusCounts.pass}) fell below minimum (${options.minPassed})`,
      );
    }
    if (report.packages.length === 0) {
      errors.push("Full CITGM report contains zero packages");
    }

    const passedList = report.packages
      .filter((p) => p.status === "pass")
      .map((p) => `\`${p.package}\``);
    const pkgRows = report.packages.map((p) => {
      const dur = `${(p.durationMs / 1000).toFixed(1)}s`;
      const detail = (p.error ?? "")
        .replace(/[\r\n|]+/g, " ")
        .trim()
        .slice(0, 100);
      return `| \`${p.package}\` | ${p.version ?? "—"} | \`${p.status}\` | ${p.nativeAddon ? "yes" : "no"} | ${dur} | ${detail || "—"} |`;
    });

    const markdown = [
      `## Full Upstream CITGM Compatibility (No Exclusions, ${report.citgmCommit?.slice(0, 10) ?? "pinned"})`,
      "",
      `Total: **${statusCounts.pass}/${denominator} upstream packages passed (${formatPercent(statusCounts.pass, denominator)})** (${report.packages.length} attempted, ${nativeAddonCount} tagged \`native\`, delta vs baseline: ${formatDelta(statusCounts.pass, baseline?.passedPackages)}).`,
      ...(passedList.length > 0
        ? ["", `Passing: ${passedList.join(", ")}`]
        : []),
      "",
      "| Status | Count |",
      "| --- | --- |",
      `| \`pass\` | ${statusCounts.pass} |`,
      `| \`fail\` | ${statusCounts.fail} |`,
      `| \`compile-error\` | ${statusCounts["compile-error"]} |`,
      `| \`install-error\` | ${statusCounts["install-error"]} |`,
      `| \`timeout\` | ${statusCounts.timeout} |`,
      `| \`no-test-script\` | ${statusCounts["no-test-script"]} |`,
      "",
      "<details><summary>All " + report.packages.length + " packages</summary>",
      "",
      "| Package | Version | Status | Native | Duration | Notes |",
      "| --- | --- | --- | --- | --- | --- |",
      ...pkgRows,
      "",
      "</details>",
      "",
    ].join("\n");

    return {
      markdown,
      passedCount: statusCounts.pass,
      totalCount: denominator,
      errors,
    };
  }

  if (options.kind === "node-core") {
    let report: NodeCoreReportJson;
    if (options.mergeDir !== undefined) {
      const files = collectJsonFiles(options.mergeDir);
      if (files.length === 0) {
        throw new Error(
          `No Node core shard JSON reports found in ${options.mergeDir}`,
        );
      }
      const shards = files.map(
        (f) => JSON.parse(readFileSync(f, "utf8")) as NodeCoreReportJson,
      );
      report = mergeNodeCoreReports(shards);
      if (options.outReportPath !== undefined) {
        mkdirSync(dirname(options.outReportPath), { recursive: true });
        writeFileSync(
          options.outReportPath,
          JSON.stringify(report, null, 2) + "\n",
          "utf8",
        );
      }
    } else if (options.reportPath !== undefined) {
      report = JSON.parse(
        readFileSync(options.reportPath, "utf8"),
      ) as NodeCoreReportJson;
    } else {
      throw new Error("node-core summary requires reportPath or mergeDir");
    }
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

  if (options.reportPath === undefined) {
    throw new Error(`Summary kind "${options.kind}" requires reportPath`);
  }
  const reportRaw = JSON.parse(
    readFileSync(options.reportPath, "utf8"),
  ) as unknown;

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

  throw new Error(`Unsupported summary kind: ${String(options.kind)}`);
}

function main(): void {
  const args = process.argv.slice(2);
  let kind: CompatSuiteKind | undefined;
  let reportPath: string | undefined;
  let mergeDir: string | undefined;
  let outReportPath: string | undefined;
  let baselinePath: string | undefined;
  const assertPassing: string[] = [];
  let minPassed: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--kind" && args[i + 1]) kind = args[++i] as CompatSuiteKind;
    else if (arg === "--report" && args[i + 1])
      reportPath = resolve(args[++i]!);
    else if (arg === "--merge-dir" && args[i + 1])
      mergeDir = resolve(args[++i]!);
    else if (arg === "--out-report" && args[i + 1])
      outReportPath = resolve(args[++i]!);
    else if (arg === "--baseline" && args[i + 1])
      baselinePath = resolve(args[++i]!);
    else if (arg === "--assert-passing" && args[i + 1])
      assertPassing.push(args[++i]!);
    else if (arg === "--min-passed" && args[i + 1])
      minPassed = Number(args[++i]!);
  }

  if (
    kind === undefined ||
    (reportPath === undefined && mergeDir === undefined)
  ) {
    throw new Error(
      "Usage: node tools/compat-ci-summary.ts --kind <wpt|citgm|citgm-full|node-core> (--report <path> | --merge-dir <dir>) [--out-report <path>] [--baseline <path>] [--assert-passing <name> ...] [--min-passed <n>]",
    );
  }

  const result = summarizeCompatReport({
    kind,
    ...(reportPath === undefined ? {} : { reportPath }),
    ...(mergeDir === undefined ? {} : { mergeDir }),
    ...(outReportPath === undefined ? {} : { outReportPath }),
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
