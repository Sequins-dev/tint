import { existsSync } from "node:fs";
import { join } from "node:path";

export function compressionHeaders(formula: string): string[] {
  if (process.platform !== "darwin") return [];
  return [process.env.HOMEBREW_PREFIX, "/opt/homebrew", "/usr/local"]
    .filter((prefix): prefix is string => prefix !== undefined)
    .map((prefix) => join(prefix, "opt", formula, "include"))
    .filter((directory) => existsSync(directory));
}
