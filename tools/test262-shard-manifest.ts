import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeSelectionOrder } from "./native-selection-order.ts";
import { test262Checkout, test262Source } from "./test262-checkout.ts";
import { syntaxVariants, testMetadata, type SyntaxVariant } from "./test262.ts";

export interface Test262ShardEntry {
  readonly path: string;
  readonly variant: SyntaxVariant;
  readonly sha256: string;
}

export function buildTest262ShardEntries(
  items: readonly Test262ShardEntry[],
  shardIndex: number,
  shardCount: number,
): Test262ShardEntry[] {
  if (
    !Number.isInteger(shardIndex) ||
    !Number.isInteger(shardCount) ||
    shardCount < 1 ||
    shardIndex < 1 ||
    shardIndex > shardCount
  ) {
    throw new Error(
      `Invalid shard ${shardIndex}/${shardCount}: expected 1 <= shard <= total`,
    );
  }
  const out: Test262ShardEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    if (i % shardCount === shardIndex - 1) {
      const entry = items[i];
      if (entry !== undefined) out.push(entry);
    }
  }
  return out;
}

function main(): void {
  const [checkout, selection = ".", shardSpec = "1/1", outputPath] =
    process.argv.slice(2);
  if (checkout === undefined || outputPath === undefined) {
    throw new Error(
      "Usage: node tools/test262-shard-manifest.ts <test262-checkout> <selection> <shard>/<total> <output.json>",
    );
  }
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(shardSpec);
  if (match === null) {
    throw new Error(`Invalid shard spec "${shardSpec}" (expected e.g. 1/8)`);
  }
  const shardIndex = Number(match[1]);
  const shardCount = Number(match[2]);

  const suite = test262Checkout(checkout, selection);
  const ordered = nativeSelectionOrder(
    suite.files.map((file) => {
      const { source, sha256 } = test262Source(file.filename);
      return { ...file, sha256, metadata: testMetadata(source) };
    }),
  );
  const allEntries: Test262ShardEntry[] = [];
  for (const file of ordered) {
    for (const variant of syntaxVariants(file.metadata)) {
      allEntries.push({ path: file.path, variant, sha256: file.sha256 });
    }
  }
  const shardEntries = buildTest262ShardEntries(
    allEntries,
    shardIndex,
    shardCount,
  );
  const resolvedOut = resolve(outputPath);
  mkdirSync(dirname(resolvedOut), { recursive: true });
  writeFileSync(resolvedOut, JSON.stringify(shardEntries) + "\n", "utf8");
  console.log(
    `Shard ${shardIndex}/${shardCount} (${selection}): ${shardEntries.length}/${allEntries.length} variants -> ${resolvedOut}`,
  );
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
