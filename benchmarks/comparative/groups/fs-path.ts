import { Buffer } from "node:buffer";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize, parse, relative, resolve } from "node:path";
import { hashMix, runBenchmarkGroup } from "../harness.ts";

const benchDir = mkdtempSync(join(tmpdir(), "tint-bench-fs-"));
const sampleBuf = Buffer.alloc(8192);
for (let i = 0; i < sampleBuf.length; i++) sampleBuf[i] = (i * 17 + 5) & 0xff;
for (let i = 0; i < 32; i++) {
  writeFileSync(join(benchDir, `file-${i}.bin`), sampleBuf);
}

runBenchmarkGroup("fs-path", "default", [
  {
    name: "path-ops-20k",
    operations: 20_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 20_000; i++) {
        const j = join(
          "/srv/app",
          "packages",
          `mod-${i & 15}`,
          "../src/index.ts",
        );
        const n = normalize(j);
        const p = parse(n);
        const rel = relative("/srv/app/packages", n);
        const abs = resolve("/srv/app", rel);
        h = hashMix(h, n.length + p.base.length + rel.length + abs.length);
      }
      return h >>> 0;
    },
  },
  {
    name: "fs-sync-write-read-stat-200",
    operations: 200,
    run: () => {
      const target = join(benchDir, "sync-rw.bin");
      let h = 0x811c9dc5;
      for (let i = 0; i < 200; i++) {
        writeFileSync(target, sampleBuf);
        const st = statSync(target);
        const data = readFileSync(target);
        h = hashMix(h, st.size + data.length + data[i % data.length]!);
      }
      return h >>> 0;
    },
  },
  {
    name: "fs-sync-readdir-500",
    operations: 500,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 500; i++) {
        const entries = readdirSync(benchDir);
        h = hashMix(h, entries.length);
      }
      return h >>> 0;
    },
  },
  {
    name: "fs-promises-write-read-stat-100",
    operations: 100,
    run: async () => {
      const target = join(benchDir, "async-rw.bin");
      let h = 0x811c9dc5;
      for (let i = 0; i < 100; i++) {
        await writeFile(target, sampleBuf);
        const st = await stat(target);
        const data = await readFile(target);
        h = hashMix(h, st.size + data.length + data[i % data.length]!);
      }
      return h >>> 0;
    },
  },
]).finally(() => {
  rmSync(benchDir, { recursive: true, force: true });
});
