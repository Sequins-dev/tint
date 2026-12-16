import { hashMix, hashString, runBenchmarkGroup } from "../harness.ts";

const sampleWords: string[] = [];
for (let i = 0; i < 200; i++) {
  sampleWords.push(`token_${i}_Value_${String.fromCharCode(65 + (i % 26))}`);
}
const sampleParagraph = sampleWords.join(" | ");
const unicodeText =
  "Café résumé naïve Übergröße 東京大阪 日本語テスト — αβγδεζηθ 12345 ".repeat(
    64,
  );
const semverSamples = [
  "1.2.3",
  "2.0.0-alpha.1+build.123",
  "10.20.30-beta.4",
  "0.0.1",
  "v4.12.8-rc.2+meta.99",
  "invalid-version-string",
  "99.88.77-pre.1.2.3",
];
const semverRegex =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const logLine =
  "2026-12-15T10:20:30.123Z INFO [http-server] method=GET path=/api/v2/users/48291 status=200 latency=4.2ms";
const logRegex =
  /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s+(INFO|WARN|ERROR)\s+\[([^\]]+)\]\s+method=(\w+)\s+path=(\S+)\s+status=(\d+)/;
const replaceRegex = /\b(token)_(\d+)_Value_([A-Z])\b/g;

runBenchmarkGroup("strings-regexp", "default", [
  {
    name: "string-concat-and-slice",
    operations: 5_000,
    run: () => {
      let acc = "";
      let h = 0x811c9dc5;
      for (let i = 0; i < 5_000; i++) {
        acc += "ab" + String(i & 63);
        if (acc.length > 256) {
          h = hashMix(h, acc.charCodeAt(10) + acc.slice(4, 36).length);
          acc = acc.slice(-32);
        }
      }
      return hashMix(h, acc.length);
    },
  },
  {
    name: "string-split-join-search",
    operations: 2_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 2_000; i++) {
        const parts = sampleParagraph.split(" | ");
        const idx = sampleParagraph.indexOf("token_142_Value");
        const joined = parts.slice(0, 40).join(",");
        h = hashMix(h, parts.length + idx + joined.length);
      }
      return h >>> 0;
    },
  },
  {
    name: "unicode-case-and-normalize",
    operations: 200,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 200; i++) {
        const lower = unicodeText.toLowerCase();
        const norm = lower.normalize("NFC");
        h = hashMix(h, norm.length + norm.charCodeAt(i % norm.length));
      }
      return h >>> 0;
    },
  },
  {
    name: "regexp-semver-match-20k",
    operations: 20_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 20_000; i++) {
        const s = semverSamples[i % semverSamples.length]!;
        const m = semverRegex.exec(s);
        h = hashMix(h, m ? Number(m[1]) * 100 + Number(m[2]) : 0);
      }
      return h >>> 0;
    },
  },
  {
    name: "regexp-log-parse-20k",
    operations: 20_000,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 20_000; i++) {
        const m = logRegex.exec(logLine);
        if (m) {
          h = hashMix(h, m[4]!.length + Number(m[6]));
        }
      }
      return h >>> 0;
    },
  },
  {
    name: "regexp-global-replace-500",
    operations: 500,
    run: () => {
      let h = 0x811c9dc5;
      for (let i = 0; i < 500; i++) {
        const replaced = sampleParagraph.replace(replaceRegex, "$3:$2");
        h = hashMix(h, replaced.length);
      }
      return hashMix(
        h,
        hashString(sampleParagraph.replace(replaceRegex, "$3:$2")),
      );
    },
  },
]);
