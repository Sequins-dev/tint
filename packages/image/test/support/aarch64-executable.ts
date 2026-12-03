import assert from "node:assert/strict";
import {
  buildExecutable,
  type ExecutableRequest,
} from "@tint/image/darwin/macho";
import {
  aarch64ImageRelocations,
  type AArch64AddressReference,
} from "@tint/codegen/aarch64/image-relocations";
import {
  relativeAddress,
  writeInstruction,
  type Instruction,
} from "@tint/codegen/aarch64/isa";

export type AArch64ExecutableRequest = Omit<
  ExecutableRequest,
  "addressFixups" | "patchAddress"
> & {
  readonly addressFixups?: readonly AArch64AddressReference[];
};

export function buildAArch64Executable(request: AArch64ExecutableRequest) {
  return buildExecutable({
    ...request,
    ...aarch64ImageRelocations(request.addressFixups ?? []),
  });
}

/** An image importing `_getpid` (libSystem), `_zlibVersion` (libz) and a
 * symbol of an absent optional library; its code exits 42 exactly when the
 * first two slots are bound and the weak one is zero. */
export function dylibProbeRequest(): AArch64ExecutableRequest {
  const instructions: Instruction[] = [];
  for (const rd of [0, 1, 2]) {
    const address = relativeAddress(rd, 17, 0);
    assert.ok(address.ok);
    instructions.push(...address.value);
    instructions.push({ op: "ldr", width: 64, rt: rd, rn: rd, offset: 0 });
  }
  // cbz x0/x1 and cbnz x2 jump to the failure exit (two instructions on).
  const branches = instructions.length;
  instructions.push(
    { op: "cbz", width: 64, rt: 0, displacement: 0 },
    { op: "cbz", width: 64, rt: 1, displacement: 0 },
    { op: "cbnz", width: 64, rt: 2, displacement: 0 },
    { op: "movz", width: 32, rd: 0, immediate: 42, shift: 0 },
    { op: "ret", rn: 30 },
    { op: "movz", width: 32, rd: 0, immediate: 1, shift: 0 },
    { op: "ret", rn: 30 },
  );
  const failure = instructions.length - 2;
  for (let index = 0; index < 3; index++) {
    const at = branches + index,
      branch = instructions[at]!;
    instructions[at] = {
      ...branch,
      displacement: (failure - at) * 4,
    } as Instruction;
  }
  const code = new Uint8Array(instructions.length * 4);
  instructions.forEach((instruction, index) =>
    assert.ok(writeInstruction(code, index * 4, instruction).ok),
  );
  return {
    entryOffset: 0,
    identifier: "tint.ffi.dylib-probe",
    minimumOS: { major: 14, minor: 0, patch: 0 },
    sdk: { major: 15, minor: 0, patch: 0 },
    maxByteLength: 1024 * 1024,
    code,
    imports: ["_getpid", "_zlibVersion", "_tint_absent_symbol"],
    libraries: [
      {
        name: "/usr/lib/libz.1.dylib",
        weak: false,
        symbols: ["_zlibVersion"],
      },
      {
        name: "/usr/lib/libtint-absent.dylib",
        weak: true,
        symbols: ["_tint_absent_symbol"],
      },
    ],
    dylibVersions: [
      {
        name: "/usr/lib/libz.1.dylib",
        currentVersion: 0x10000,
        compatibilityVersion: 0x10000,
      },
      {
        name: "/usr/lib/libtint-absent.dylib",
        currentVersion: 0x10000,
        compatibilityVersion: 0x10000,
      },
    ],
    addressFixups: ["_getpid", "_zlibVersion", "_tint_absent_symbol"].map(
      (name, index) => ({
        offset: index * 20,
        rd: index,
        scratch: 17,
        target: { kind: "import" as const, name },
      }),
    ),
  };
}
