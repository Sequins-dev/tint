// The file set `frozen-workload.ts build --runtime-tree` copies from the tree
// into a frozen snapshot. The native runtime is linked into the frozen program
// and must agree with the current code generator on the host ABI: the
// `@tint/abi` data contracts (header layouts, startup records, stack maps,
// weak slots, shared blocks, C descriptors). So the set is the snapshot's
// runtime files plus every `@tint/abi` source they reach through imports.
// Other packages the runtime imports (foundation, js-runtime) are libraries
// the frozen compiler also uses; they stay frozen unless named with --tree.
//
// Sources fall into two classes. Runtime-side files (the runtime directory and
// the contract package's sources) follow the tree, including files the tree
// added after the freeze: they become extra build inputs, outside the frozen
// catalog that the program compiles in and uses to select its own workload.
// Every other file is workload: it stays exactly as frozen, and a runtime file
// importing a workload file the snapshot lacks cannot build (refreeze).
import ts from "typescript";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { compiledPackageExports } from "./package-exports.ts";

export const runtimeDirectory = "packages/native-runtime/src";
/** The package that owns the host-ABI contract shared by codegen and runtime. */
export const contractPackage = { name: "@tint/abi", directory: "packages/abi" };

/** Whether `file` follows the tree under --runtime-tree, even when new. */
export function isRuntimeSide(file: string): boolean {
  return (
    file.startsWith(runtimeDirectory + "/") ||
    file.startsWith(contractPackage.directory + "/src/")
  );
}

function sources(root: string, directory: string): string[] {
  if (!existsSync(join(root, directory))) return [];
  return (
    readdirSync(join(root, directory), {
      recursive: true,
      encoding: "utf8",
    }) as string[]
  )
    .filter((file) => file.endsWith(".ts"))
    .map((file) => directory + "/" + file.split("\\").join("/"));
}

export interface RuntimeTreeFiles {
  /** Workspace-relative sources to copy from the tree into the snapshot,
   * including the `added` ones. */
  readonly files: readonly string[];
  /** Runtime-side files the snapshot lacks: the build must take them as
   * inputs beyond the frozen catalog, which cannot grow. */
  readonly added: readonly string[];
  /** Imports the snapshot cannot satisfy, as "importer -> file": workload
   * files it lacks, and new contract files reached through a package
   * specifier the frozen import mappings do not know. A build that reaches
   * one fails to resolve it and needs a fresh freeze. Runtime modules the
   * frozen program never loads may list some. */
  readonly missing: readonly string[];
}

/** The snapshot's runtime files plus the `@tint/abi` sources they import,
 * transitively through relative and contract-package imports, and the new
 * runtime-side files those imports reach. A file that (transitively) imports
 * a file the build cannot have is not part of a successful frozen build, so
 * its contract imports are not followed: they would only change the frozen
 * compiler's own copy of those modules. */
export function runtimeTreeFiles(
  tree: string,
  snapshot: string,
): RuntimeTreeFiles {
  const manifest = JSON.parse(
    readFileSync(join(tree, contractPackage.directory, "package.json"), "utf8"),
  ) as { exports: unknown };
  const contracts = new Map(
    compiledPackageExports(
      contractPackage.name,
      contractPackage.directory,
      manifest.exports,
      sources(tree, contractPackage.directory + "/src"),
    ).map((entry) => [entry.specifier, entry.source]),
  );
  interface Import {
    readonly file: string;
    /** Relative imports resolve by path; package specifiers need a frozen
     * import mapping, which exists only for files the snapshot has. */
    readonly relative: boolean;
  }
  /** The followed import, or undefined for other packages. */
  function resolveImport(file: string, specifier: string): Import | undefined {
    if (specifier.startsWith("."))
      return {
        file: posix.normalize(posix.join(posix.dirname(file), specifier)),
        relative: true,
      };
    const { name } = contractPackage;
    if (specifier !== name && !specifier.startsWith(name + "/"))
      return undefined;
    const source = contracts.get(specifier);
    if (source === undefined)
      throw Error(`--runtime-tree: ${file} imports unknown ${specifier}`);
    return { file: source, relative: false };
  }
  // Followed imports of every reached file the build can have.
  const imports = new Map<string, string[]>(),
    added = new Set<string>(),
    missing = new Set<string>(),
    runtime = sources(snapshot, runtimeDirectory).filter((file) =>
      existsSync(join(tree, file)),
    ),
    pending = runtime.map((file) => ({ file, from: "", relative: true }));
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { file, from, relative } = item;
    if (!existsSync(join(tree, file)))
      throw Error(`--runtime-tree: ${from} imports missing ${file}`);
    if (!existsSync(join(snapshot, file))) {
      if (!relative || !isRuntimeSide(file)) {
        missing.add(from + " -> " + file);
        continue;
      }
      added.add(file);
    }
    if (imports.has(file)) continue;
    const targets: string[] = [];
    imports.set(file, targets);
    const text = readFileSync(join(tree, file), "utf8");
    for (const { fileName } of ts.preProcessFile(text, true, true)
      .importedFiles) {
      const target = resolveImport(file, fileName);
      if (target === undefined) continue;
      targets.push(target.file);
      pending.push({ ...target, from: file });
    }
  }
  // An import the build cannot satisfy: a file outside the snapshot reached
  // other than as an added runtime-side file.
  const unsatisfied = (from: string, target: string): boolean =>
    missing.has(from + " -> " + target);
  // Files that cannot build against the snapshot: importers of unsatisfied
  // files and, to a fixpoint (import cycles), every file importing them.
  const broken = new Set<string>();
  for (let changed = true; changed;) {
    changed = false;
    for (const [file, targets] of imports)
      if (
        !broken.has(file) &&
        targets.some(
          (target) => broken.has(target) || unsatisfied(file, target),
        )
      ) {
        broken.add(file);
        changed = true;
      }
  }
  // All of the snapshot's runtime files are copied, as before; other files
  // only when a buildable runtime file reaches them through buildable files.
  const files = new Set(runtime),
    reached = runtime.filter((file) => !broken.has(file));
  for (let file = reached.pop(); file !== undefined; file = reached.pop())
    for (const target of imports.get(file) ?? [])
      if (!files.has(target) && !broken.has(target) && imports.has(target)) {
        files.add(target);
        reached.push(target);
      }
  const included = [...added].filter((file) => files.has(file));
  return {
    files: [...files].sort(),
    added: included.sort(),
    missing: [...missing].sort(),
  };
}
