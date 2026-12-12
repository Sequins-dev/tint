import assert from "node:assert/strict";
import test from "node:test";
import {
  bindHostOperations,
  type HostOperation,
  type ModuleIR,
} from "@tint/ir/scalar";
import {
  nativeAllocatorIdleRequest,
  nativeContextDomainOffset,
  nativeIdentitySoftOldLimitOffset,
} from "@tint/abi/host";
import { emitModule } from "../src/aarch64/scalar/index.ts";
import { emitModule as emitX64Module } from "../src/x86_64/scalar/index.ts";
import { linuxX86_64HostFacts } from "@tint/platform/linux/host-abi";
import { encode } from "../src/aarch64/isa.ts";
function words(code: Uint8Array): number[] {
  const view = new DataView(code.buffer, code.byteOffset, code.byteLength),
    result: number[] = [];
  for (let offset = 0; offset < view.byteLength; offset += 4)
    result.push(view.getUint32(offset, true));
  return result;
}
function word(instruction: Parameters<typeof encode>[0]): number {
  const encoded = encode(instruction);
  assert.ok(encoded.ok);
  return encoded.value;
}
test("collect-garbage calls the runtime allocator entry with request size 0", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "collectGarbage",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "void",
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
  const bound = bindHostOperations(input, [
    { function: 0, operation: "collect-garbage" as HostOperation },
  ]);
  assert.ok(bound.ok);
  const emitted = emitModule(bound.value);
  assert.ok(emitted.ok, JSON.stringify(emitted));
  const code = words(emitted.value.code);
  // The shared allocate-call kernel loads the allocator code pointer
  // (context +16) and environment (+24) and converts the request in w9 to
  // d0; the function sets w9 = 0 and calls through x16.
  const loadEntry = word({ op: "ldr", width: 64, rt: 16, rn: 0, offset: 16 }),
    loadEnvironment = word({ op: "ldr", width: 64, rt: 1, rn: 0, offset: 24 }),
    zeroRequest = word({ op: "ucvtf-d-w", rd: 0, rn: 9 }),
    call = word({ op: "blr", rn: 16 });
  const at = code.indexOf(call);
  assert.ok(at > 0, "allocator call");
  assert.equal(code.filter((w) => w === call).length, 1);
  const kernel = emitted.value.helpers.find(
    (helper) => helper.kind === "allocate-call",
  );
  assert.ok(kernel, "allocate-call kernel");
  const body = code.slice(
    kernel.offset / 4,
    (kernel.offset + kernel.byteLength) / 4,
  );
  assert.ok(body.includes(loadEntry));
  assert.ok(body.includes(loadEnvironment));
  assert.ok(body.includes(zeroRequest));
  assert.ok(
    code
      .slice(0, at)
      .includes(word({ op: "movz", width: 64, rd: 9, immediate: 0, shift: 0 })),
  );
  assert.deepEqual(emitted.value.imports, []);
});

test("idle-collect calls the runtime allocator with nativeAllocatorIdleRequest on aarch64 and x86-64", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "idleCollectGarbage",
        exported: true,
        parameters: [],
        slots: [],
        returnType: "void",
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
  const bound = bindHostOperations(input, [
    { function: 0, operation: "idle-collect" as HostOperation },
  ]);
  assert.ok(bound.ok);

  // AArch64: loads -nativeAllocatorIdleRequest (2) into w9, converts via allocate-call, and negates d0.
  const aarch64 = emitModule(bound.value);
  assert.ok(aarch64.ok, JSON.stringify(aarch64));
  const code = words(aarch64.value.code);
  const call = word({ op: "blr", rn: 16 });
  const at = code.indexOf(call);
  assert.ok(at > 0, "aarch64 allocator call");
  assert.ok(
    code.slice(0, at).includes(
      word({
        op: "movz",
        width: 64,
        rd: 9,
        immediate: -nativeAllocatorIdleRequest,
        shift: 0,
      }),
    ),
  );
  assert.ok(
    code.slice(0, at).includes(word({ op: "fneg", rd: 0, rn: 0 })),
    "fneg d0, d0 for negative idle sentinel",
  );

  // x86-64: emits cleanly in both generational (calls allocator) and bounded (no-op) modes.
  const x64Gen = emitX64Module(bound.value, undefined, true);
  assert.ok(x64Gen.ok, JSON.stringify(x64Gen));
  const x64Bounded = emitX64Module(bound.value, undefined, false);
  assert.ok(x64Bounded.ok, JSON.stringify(x64Bounded));
  const x64Hosted = emitX64Module(bound.value, linuxX86_64HostFacts(), true);
  assert.ok(x64Hosted.ok, JSON.stringify(x64Hosted));
});

test("set-managed-soft-limit stores into the identity page on aarch64 and x86-64", () => {
  const input: ModuleIR = {
    functions: [
      {
        id: 0,
        name: "setManagedSoftLimit",
        exported: true,
        parameters: [0],
        slots: ["number"],
        returnType: "void",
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
  const bound = bindHostOperations(input, [
    { function: 0, operation: "set-managed-soft-limit" as HostOperation },
  ]);
  assert.ok(bound.ok);

  const aarch64 = emitModule(bound.value);
  assert.ok(aarch64.ok, JSON.stringify(aarch64));
  const code = words(aarch64.value.code);
  assert.ok(
    code.includes(
      word({
        op: "ldr",
        width: 64,
        rt: 10,
        rn: 10,
        offset: nativeContextDomainOffset,
      }),
    ),
    "loads identity page from context",
  );
  assert.ok(
    code.includes(
      word({
        op: "str",
        width: 64,
        rt: 9,
        rn: 10,
        offset: nativeIdentitySoftOldLimitOffset,
      }),
    ),
    "stores soft old-space ceiling to identity page",
  );

  const x64Gen = emitX64Module(bound.value, undefined, true);
  assert.ok(x64Gen.ok, JSON.stringify(x64Gen));
  const x64Bounded = emitX64Module(bound.value, undefined, false);
  assert.ok(x64Bounded.ok, JSON.stringify(x64Bounded));
  const x64Hosted = emitX64Module(bound.value, linuxX86_64HostFacts(), true);
  assert.ok(x64Hosted.ok, JSON.stringify(x64Hosted));
});
