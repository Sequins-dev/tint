import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createSourceTextView } from "@tint/source/text";
import {
  parseModule,
  parseScript,
  type Expression,
  type Module,
  type Statement,
} from "@tint/typescript/syntax";
import type { SourceModule } from "@tint/typescript/modules/model";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import { nativeFixtureTarget } from "./native-host-target.ts";
import {
  nativeArtifact,
  runNativeBatch,
  type NativeResult,
} from "./native-target-runner.ts";

/** Ensure a pinned commit of an upstream test repository is checked out on
 * demand into a gitignored `.tint-bootstrap/` path using sparse checkout (no
 * git submodules). */
export function ensureSparseCheckout(options: {
  readonly repoUrl: string;
  readonly commit: string;
  readonly targetDir: string;
  readonly sparsePaths: readonly string[];
}): string {
  const dir = resolve(options.targetDir);
  if (existsSync(resolve(dir, ".git"))) {
    try {
      const current = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim();
      if (current === options.commit) {
        const existingSparse = execFileSync(
          "git",
          ["-C", dir, "sparse-checkout", "list"],
          { encoding: "utf8" },
        )
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        const existingSet = new Set(existingSparse);
        const missing = options.sparsePaths.some(
          (p) => !existingSet.has(p) && !existingSet.has(p.replace(/^\//, "")),
        );
        if (missing) {
          execFileSync(
            "git",
            [
              "-C",
              dir,
              "sparse-checkout",
              "set",
              "--no-cone",
              ...options.sparsePaths,
            ],
            { stdio: "inherit" },
          );
        }
        return dir;
      }
    } catch {
      // Re-fetch cleanly below.
    }
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(dirname(dir), { recursive: true });
  execFileSync(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "clone",
      "--depth",
      "1",
      "--filter=blob:none",
      "--sparse",
      options.repoUrl,
      dir,
    ],
    { stdio: "inherit" },
  );
  execFileSync(
    "git",
    ["-C", dir, "sparse-checkout", "set", "--no-cone", ...options.sparsePaths],
    { stdio: "inherit" },
  );
  const head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  if (head !== options.commit) {
    execFileSync(
      "git",
      ["-C", dir, "fetch", "--depth", "1", "origin", options.commit],
      { stdio: "inherit" },
    );
    execFileSync("git", ["-C", dir, "checkout", "--detach", options.commit], {
      stdio: "inherit",
    });
  }
  return dir;
}

function shiftSpanDeep(node: unknown, offset: number): unknown {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    return node.map((item) => shiftSpanDeep(item, offset));
  }
  const record = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    const value = record[key];
    if ((key === "start" || key === "end") && typeof value === "number") {
      out[key] = value + offset;
    } else {
      out[key] = shiftSpanDeep(value, offset);
    }
  }
  return out;
}

/** Parse a classic JavaScript script (preserving sloppy vs `"use strict"`
 * semantics) and wrap it as an ESM module exporting `export const run = ...`. */
export function wrapScriptAsEsmModule(
  id: string,
  rawSource: string,
  params: readonly string[] = [],
):
  | { readonly ok: true; readonly module: SourceModule }
  | { readonly ok: false; readonly error: string } {
  const sanitized = rawSource.startsWith("#!")
    ? "//" + rawSource.slice(2)
    : rawSource;
  const head = "(function(" + params.join(", ") + ") {\n";
  const tail = "\n})";
  const wrapped = head + sanitized + tail;
  const wrappedText = createSourceTextView(wrapped);
  const parsed = parseScript(wrappedText);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error.message };
  }
  const firstStmt = parsed.value.statements[0];
  let expr: Expression | undefined =
    firstStmt?.kind === "expression" ? firstStmt.expression : undefined;
  while (expr?.kind === "group") expr = expr.expression;
  if (
    parsed.value.statements.length !== 1 ||
    expr?.kind !== "function-expression" ||
    expr.start !== 1 ||
    expr.end !== wrapped.length - 1
  ) {
    return { ok: false, error: "script syntax escapes wrapper boundary" };
  }
  const factory: Expression & { readonly kind: "function-expression" } = {
    kind: "function-expression",
    async: false,
    generator: false,
    strict: expr.strict ?? false,
    parameters: expr.parameters,
    returnType: undefined,
    body: expr.body,
    start: expr.start,
    end: expr.end,
  };
  const shellSource = "export const run = __PLACEHOLDER__;\n";
  const shellParsed = parseModule(createSourceTextView(shellSource));
  if (!shellParsed.ok) {
    return {
      ok: false,
      error: "shell parse invariant: " + shellParsed.error.message,
    };
  }
  const shiftedShell = shiftSpanDeep(
    shellParsed.value,
    wrapped.length + 1,
  ) as Module;
  const statements: Statement[] = shiftedShell.statements.map((stmt) => {
    if (stmt.kind === "variable") {
      return {
        ...stmt,
        declarations: stmt.declarations.map((decl) =>
          "name" in decl && decl.name === "run"
            ? { ...decl, initializer: factory }
            : decl,
        ),
      };
    }
    return stmt;
  });
  const finalModule: Module = {
    ...shiftedShell,
    statements,
    start: 0,
    end: wrapped.length + shellSource.length + 2,
  };
  return {
    ok: true,
    module: {
      id,
      module: finalModule,
      dependencies: new Map<string, string>(),
    },
  };
}

export interface NativeCompatRunOptions {
  readonly name: string;
  readonly entrySource: string;
  readonly entryMappings: readonly (readonly [string, string])[];
  readonly extraModules: readonly SourceModule[];
  readonly nodeEventLoop: boolean;
  readonly threaded?: boolean;
  readonly managedBytes?: number;
  readonly allocationCapacity?: number;
  readonly stackBytes?: number;
  readonly timeoutMs?: number;
  readonly optimization?: "none" | "basic" | "compact";
}

export interface BuiltCompatBinary {
  readonly buildMs: number;
  readonly binaryPath: string;
  readonly run: (args?: readonly string[], timeoutMs?: number) => NativeResult;
  readonly dispose: () => void;
}

/** Compile a compatibility test binary once so the caller can invoke it
 * multiple times under LLDB (e.g., resuming after a crashing test item without
 * recompiling). Always call `dispose()` in a `finally` block. */
export function buildNativeCompatBinary(
  options: NativeCompatRunOptions,
): BuiltCompatBinary {
  const target = nativeFixtureTarget();
  const t0 = Date.now();
  const binary = prepareHostedFixture(
    options.entrySource,
    options.name,
    options.entryMappings.map(([specifier, targetId]): [string, string] => [
      specifier,
      targetId,
    ]),
    options.extraModules,
    [],
    [],
    {
      managedBytes: options.managedBytes ?? 256 * 1024 * 1024,
      allocationCapacity: options.allocationCapacity ?? 2 * 1024 * 1024,
      stackBytes: options.stackBytes ?? 8 * 1024 * 1024,
      nodeEventLoop: options.nodeEventLoop,
      threaded: options.threaded ?? options.nodeEventLoop,
      optimization: options.optimization ?? "none",
    },
  );
  const buildMs = Date.now() - t0;
  const artifact = nativeArtifact(
    target.name,
    binary,
    binary + ".manifest.json",
  );
  return {
    buildMs,
    binaryPath: binary,
    run(args?: readonly string[], timeoutMs?: number): NativeResult {
      const results = runNativeBatch([
        {
          artifact,
          ...(args === undefined ? {} : { args }),
          timeoutMs: timeoutMs ?? options.timeoutMs ?? 30000,
        },
      ]);
      const result = results[0];
      if (result === undefined) throw new Error("missing native batch result");
      return result;
    },
    dispose(): void {
      if (process.env.TINT_KEEP_NATIVE !== "1") {
        rmSync(dirname(binary), { recursive: true, force: true });
      }
    },
  };
}

/** Compile and run a compatibility test batch natively under LLDB, capturing
 * build time and execution result while cleaning up temporary images. */
export function runNativeCompatFixture(options: NativeCompatRunOptions): {
  readonly buildMs: number;
  readonly result: NativeResult;
} {
  const built = buildNativeCompatBinary(options);
  try {
    return { buildMs: built.buildMs, result: built.run() };
  } finally {
    built.dispose();
  }
}
