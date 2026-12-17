/** Built-in test reporters for `node:test/reporters`. */

export interface TestReporterEvent {
  readonly type: string;
  readonly data?: Record<string, unknown>;
}

function readString(
  data: Record<string, unknown> | undefined,
  key: string,
  fallback = "",
): string {
  if (data === undefined) return fallback;
  const val: unknown = Reflect.get(data, key);
  return typeof val === "string" ? val : fallback;
}

function readNumber(
  data: Record<string, unknown> | undefined,
  key: string,
  fallback = 0,
): number {
  if (data === undefined) return fallback;
  const val: unknown = Reflect.get(data, key);
  return typeof val === "number" ? val : fallback;
}

function readDurationMs(data: Record<string, unknown> | undefined): number {
  if (data === undefined) return 0;
  const details: unknown = Reflect.get(data, "details");
  if (
    details !== null &&
    details !== undefined &&
    typeof details === "object"
  ) {
    const dur: unknown = Reflect.get(details, "duration_ms");
    if (typeof dur === "number") return dur;
  }
  return 0;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function* tap(
  source: AsyncIterable<TestReporterEvent>,
): AsyncGenerator<string, void, undefined> {
  yield "TAP version 13\n";
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let todo = 0;
  let count = 0;

  for await (const event of source) {
    const data = event.data;
    const indent = "    ".repeat(readNumber(data, "nesting", 0));
    if (event.type === "test:pass") {
      count++;
      const name = readString(data, "name", "<anonymous>");
      const num = readNumber(data, "testNumber", count);
      const isSkip = data !== undefined && Boolean(Reflect.get(data, "skip"));
      const isTodo = data !== undefined && Boolean(Reflect.get(data, "todo"));
      if (isSkip) skipped++;
      else if (isTodo) todo++;
      else passed++;
      const directive = isSkip ? " # SKIP" : isTodo ? " # TODO" : "";
      const duration = readDurationMs(data);
      yield indent +
        "ok " +
        String(num) +
        " - " +
        name +
        directive +
        "\n" +
        indent +
        "  ---\n" +
        indent +
        "  duration_ms: " +
        String(duration) +
        "\n" +
        indent +
        "  ...\n";
    } else if (event.type === "test:fail") {
      count++;
      failed++;
      const name = readString(data, "name", "<anonymous>");
      const num = readNumber(data, "testNumber", count);
      const duration = readDurationMs(data);
      yield indent +
        "not ok " +
        String(num) +
        " - " +
        name +
        "\n" +
        indent +
        "  ---\n" +
        indent +
        "  duration_ms: " +
        String(duration) +
        "\n" +
        indent +
        "  ...\n";
    } else if (event.type === "test:diagnostic") {
      const message = readString(data, "message");
      yield indent + "# " + message + "\n";
    }
  }

  yield "1.." + String(count) + "\n";
  yield "# tests " + String(count) + "\n";
  yield "# pass " + String(passed) + "\n";
  yield "# fail " + String(failed) + "\n";
  yield "# skipped " + String(skipped) + "\n";
  yield "# todo " + String(todo) + "\n";
}

export async function* spec(
  source: AsyncIterable<TestReporterEvent>,
): AsyncGenerator<string, void, undefined> {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let todo = 0;
  let count = 0;

  for await (const event of source) {
    const data = event.data;
    const indent = "  ".repeat(readNumber(data, "nesting", 0));
    if (event.type === "test:pass") {
      count++;
      const name = readString(data, "name", "<anonymous>");
      const duration = readDurationMs(data);
      const isSkip = data !== undefined && Boolean(Reflect.get(data, "skip"));
      const isTodo = data !== undefined && Boolean(Reflect.get(data, "todo"));
      if (isSkip) {
        skipped++;
        yield indent +
          "﹣ " +
          name +
          " (" +
          duration.toFixed(3) +
          "ms) # SKIP\n";
      } else if (isTodo) {
        todo++;
        yield indent +
          "﹣ " +
          name +
          " (" +
          duration.toFixed(3) +
          "ms) # TODO\n";
      } else {
        passed++;
        yield indent + "✔ " + name + " (" + duration.toFixed(3) + "ms)\n";
      }
    } else if (event.type === "test:fail") {
      count++;
      failed++;
      const name = readString(data, "name", "<anonymous>");
      const duration = readDurationMs(data);
      yield indent + "✖ " + name + " (" + duration.toFixed(3) + "ms)\n";
    } else if (event.type === "test:diagnostic") {
      const message = readString(data, "message");
      yield indent + "ℹ " + message + "\n";
    }
  }

  yield "ℹ tests " + String(count) + "\n";
  yield "ℹ pass " + String(passed) + "\n";
  yield "ℹ fail " + String(failed) + "\n";
  yield "ℹ skipped " + String(skipped) + "\n";
  yield "ℹ todo " + String(todo) + "\n";
}

export async function* dot(
  source: AsyncIterable<TestReporterEvent>,
): AsyncGenerator<string, void, undefined> {
  let printed = false;
  for await (const event of source) {
    if (event.type === "test:pass") {
      printed = true;
      yield ".";
    } else if (event.type === "test:fail") {
      printed = true;
      yield "X";
    }
  }
  if (printed) yield "\n";
}

export async function* junit(
  source: AsyncIterable<TestReporterEvent>,
): AsyncGenerator<string, void, undefined> {
  const cases: string[] = [];
  let total = 0;
  let failures = 0;
  let skipped = 0;

  for await (const event of source) {
    const data = event.data;
    if (event.type === "test:pass") {
      total++;
      const name = escapeXml(readString(data, "name", "<anonymous>"));
      const secs = (readDurationMs(data) / 1000).toFixed(6);
      const isSkip = data !== undefined && Boolean(Reflect.get(data, "skip"));
      if (isSkip) {
        skipped++;
        cases.push(
          '    <testcase name="' +
            name +
            '" time="' +
            secs +
            '"><skipped/></testcase>\n',
        );
      } else {
        cases.push('    <testcase name="' + name + '" time="' + secs + '"/>\n');
      }
    } else if (event.type === "test:fail") {
      total++;
      failures++;
      const name = escapeXml(readString(data, "name", "<anonymous>"));
      const secs = (readDurationMs(data) / 1000).toFixed(6);
      cases.push(
        '    <testcase name="' +
          name +
          '" time="' +
          secs +
          '"><failure message="test failed"/></testcase>\n',
      );
    }
  }

  yield '<?xml version="1.0" encoding="utf-8"?>\n';
  yield "<testsuites>\n";
  yield '  <testsuite name="root" tests="' +
    String(total) +
    '" failures="' +
    String(failures) +
    '" skipped="' +
    String(skipped) +
    '">\n';
  for (let i = 0; i < cases.length; i++) {
    const line = cases[i];
    if (line !== undefined) yield line;
  }
  yield "  </testsuite>\n";
  yield "</testsuites>\n";
}

export async function* lcov(
  source: AsyncIterable<TestReporterEvent>,
): AsyncGenerator<string, void, undefined> {
  for await (const event of source) {
    if (event.type === "test:coverage") {
      const data = event.data;
      const summary: unknown =
        data !== undefined ? Reflect.get(data, "summary") : undefined;
      if (
        summary !== null &&
        summary !== undefined &&
        typeof summary === "object"
      ) {
        const files: unknown = Reflect.get(summary, "files");
        if (Array.isArray(files)) {
          for (let i = 0; i < files.length; i++) {
            const file: unknown = files[i];
            if (
              file !== null &&
              file !== undefined &&
              typeof file === "object"
            ) {
              const filePath = Reflect.get(file, "path");
              if (typeof filePath === "string") {
                yield "TN:\nSF:" + filePath + "\nend_of_record\n";
              }
            }
          }
        }
      }
    }
  }
}

export default {
  tap,
  spec,
  dot,
  junit,
  lcov,
};
