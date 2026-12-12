import assert from "node:assert/strict";
import test from "node:test";
import {
  bindHostOperations,
  type HostOperation,
  type ModuleIR,
} from "@tint/ir/scalar";
import { darwinHostABI } from "@tint/platform/darwin/host-abi";
import {
  linuxHostABI,
  linuxX86_64HostFacts,
} from "@tint/platform/linux/host-abi";
import { emitModule } from "../src/aarch64/scalar/index.ts";
import { emitModule as emitX64Module } from "../src/x86_64/scalar/index.ts";
function bound(operation: HostOperation, count: number): ModuleIR {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "thread",
        exported: true,
        parameters: Array.from({ length: count }, (_, i) => i),
        slots: Array.from({ length: count }, () => "number" as const),
        returnType: "number",
        entry: 0,
        blocks: [
          {
            id: 0,
            instructions: [],
            terminator: { kind: "return", value: undefined, start: 0, end: 0 },
          },
        ],
      },
    ],
  };
  const result = bindHostOperations(input, [{ function: 0, operation }]);
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}
test("native thread leaves require explicit platform lifecycle authority", () => {
  for (const [operation, count, symbol] of [
    ["thread-start", 2, "_pthread_create"],
    ["thread-join", 1, "_pthread_join"],
    ["word-park", 3, "___ulock_wait2"],
    ["word-wake", 2, "___ulock_wake"],
  ] as const) {
    const ir = bound(operation as HostOperation, count);
    assert.equal(emitModule(ir).ok, false);
    const result = emitModule(ir, { hostABI: darwinHostABI() });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(
      [...new Set(result.value.imports.map((r) => r.target.name))],
      [symbol],
    );
  }
});
test("glibc thread leaves use pthread and futex(2) through syscall", () => {
  for (const [operation, count, symbols] of [
    ["thread-start", 2, ["pthread_create"]],
    ["thread-join", 1, ["pthread_join"]],
    ["word-park", 3, ["syscall", "__errno_location"]],
    ["word-wake", 2, ["syscall", "__errno_location"]],
  ] as const) {
    const result = emitModule(bound(operation as HostOperation, count), {
      hostABI: linuxHostABI(),
    });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(
      [...new Set(result.value.imports.map((r) => r.target.name))],
      symbols,
    );
  }
});
test("Linux thread-start wraps pthread_create with rt_sigprocmask syscalls on aarch64 and x86-64", () => {
  const ir = bound("thread-start", 2);
  const armLinux = emitModule(ir, { hostABI: linuxHostABI() });
  assert.ok(armLinux.ok, JSON.stringify(armLinux));
  const armWords = new Uint32Array(
    armLinux.value.code.buffer,
    armLinux.value.code.byteOffset,
    armLinux.value.code.byteLength / 4,
  );
  const armSvcCount = Array.from(armWords).filter(
    (w) => w === 0xd4000001,
  ).length;
  assert.equal(armSvcCount, 2);

  const armDarwin = emitModule(ir, { hostABI: darwinHostABI() });
  assert.ok(armDarwin.ok, JSON.stringify(armDarwin));
  const darwinWords = new Uint32Array(
    armDarwin.value.code.buffer,
    armDarwin.value.code.byteOffset,
    armDarwin.value.code.byteLength / 4,
  );
  const darwinSvcCount = Array.from(darwinWords).filter(
    (w) => w === 0xd4000001,
  ).length;
  assert.equal(darwinSvcCount, 0);

  const x64Linux = emitX64Module(ir, linuxX86_64HostFacts());
  assert.ok(x64Linux.ok, JSON.stringify(x64Linux));
  assert.deepEqual([...new Set(x64Linux.value.imports)], ["pthread_create"]);
  // 0f 05 = syscall; expect two rt_sigprocmask calls around pthread_create.
  const code = x64Linux.value.code;
  let syscallCount = 0;
  for (let i = 0; i + 1 < code.length; i++) {
    if (code[i] === 0x0f && code[i + 1] === 0x05) syscallCount++;
  }
  assert.ok(syscallCount >= 2, `expected >= 2 syscalls, got ${syscallCount}`);
});
