export const m1p8ProcessLifecycleParitySource = `
import process from "node:process";

function eq(actual: unknown, expected: unknown, label: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      label + ": expected " + String(expected) + ", got " + String(actual),
    );
  }
}

export async function run(): Promise<number> {
  // 1. process.env mutation + readback + delete
  const envKey = "TINT_LIFECYCLE_PARITY_" + String(process.pid);
  process.env[envKey] = "hello-env";
  eq(process.env[envKey], "hello-env", "process.env write/read");
  delete process.env[envKey];
  eq(process.env[envKey], undefined, "process.env delete");

  // 2. process.stdout / process.stderr write
  const outOk = process.stdout.write("LIFECYCLE_STDOUT_OK\\n");
  eq(typeof outOk, "boolean", "stdout.write returns boolean");
  const errOk = process.stderr.write("LIFECYCLE_STDERR_OK\\n");
  eq(typeof errOk, "boolean", "stderr.write returns boolean");

  // 3. process.nextTick forwards arguments in FIFO order
  const tickArgs = await new Promise<string>((resolve) => {
    process.nextTick(
      (a: unknown, b: unknown, c: unknown) => {
        resolve(String(a) + "-" + String(b) + "-" + String(c));
      },
      "alpha",
      42,
      true,
    );
  });
  eq(tickArgs, "alpha-42-true", "process.nextTick forwards arguments");

  // 4. process.memoryUsage() & process.cpuUsage() shapes
  const mem = process.memoryUsage();
  eq(typeof mem.rss, "number", "memoryUsage().rss is number");
  eq(mem.rss > 0, true, "memoryUsage().rss > 0");
  eq(typeof mem.heapUsed, "number", "memoryUsage().heapUsed is number");
  const cpu = process.cpuUsage();
  eq(typeof cpu.user, "number", "cpuUsage().user is number");
  eq(typeof cpu.system, "number", "cpuUsage().system is number");

  // 4. process.exitCode validation and persistence
  const prevCode = process.exitCode;
  process.exitCode = 7;
  eq(process.exitCode, 7, "process.exitCode setter/getter");
  process.exitCode = prevCode;

  // 5. beforeExit / exit listener registration + process metadata
  eq(typeof process.pid, "number", "process.pid is number");
  eq(process.pid > 0, true, "process.pid > 0");
  eq(Array.isArray(process.argv), true, "process.argv is array");
  eq(typeof process.cwd(), "string", "process.cwd() is string");
  eq(typeof process.uptime(), "number", "process.uptime() is number");
  eq(typeof process.hrtime.bigint(), "bigint", "process.hrtime.bigint() is bigint");

  const trace: string[] = [];
  const onBeforeExit = () => {
    trace.push("beforeExit");
  };
  process.on("beforeExit", onBeforeExit);
  eq(
    process.listeners("beforeExit").includes(onBeforeExit),
    true,
    "beforeExit listener registered",
  );
  process.removeListener("beforeExit", onBeforeExit);
  eq(
    process.listeners("beforeExit").includes(onBeforeExit),
    false,
    "beforeExit listener removed",
  );

  return 42;
}
`;
