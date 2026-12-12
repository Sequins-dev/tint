import { encodeFloat64, writeUnsigned } from "@tint/foundation/binary/bytes";
/** Numeric register indices are 0..30. Spell register 31 by its role. */
export type DataRegister = number | "zr";
export type BaseRegister = number | "sp";
export type Register = DataRegister | BaseRegister;
export type RegisterWidth = 32 | 64;
export type MemoryAccessWidth = 8 | 16 | 32 | 64;
export type Condition =
  | "eq"
  | "ne"
  | "cs"
  | "cc"
  | "mi"
  | "pl"
  | "vs"
  | "vc"
  | "hi"
  | "ls"
  | "ge"
  | "lt"
  | "gt"
  | "le"
  | "al"
  | "nv";
export type Branch =
  | { readonly op: "b" | "bl" }
  | { readonly op: "b.cond"; readonly condition: Condition }
  | {
      readonly op: "cbz" | "cbnz";
      readonly width: RegisterWidth;
      readonly rt: DataRegister;
    }
  /** Test bit `bit` (0-63) of `rt`: branch when it is clear (tbz) or set
   * (tbnz), within ±32 KiB. */
  | {
      readonly op: "tbz" | "tbnz";
      readonly rt: DataRegister;
      readonly bit: number;
    };
export type Instruction =
  | { readonly op: "clrex" | "yield" | "isb" }
  | {
      readonly op: "dmb" | "dsb";
      readonly domain: "ish" | "ishld" | "ishst" | "sy";
    }
  | {
      readonly op: "ldar" | "stlr" | "ldaxr";
      readonly width: MemoryAccessWidth;
      readonly rt: DataRegister;
      readonly rn: BaseRegister;
    }
  | {
      readonly op: "stlxr";
      readonly width: MemoryAccessWidth;
      /** The status is always a W register, regardless of payload width. */
      readonly rs: DataRegister;
      readonly rt: DataRegister;
      readonly rn: BaseRegister;
    }
  | {
      /** ARMv8.1 LSE sequentially consistent atomic add (LDADDAL/LDADDALB/LDADDALH). */
      readonly op: "ldaddal";
      readonly width: MemoryAccessWidth;
      readonly rs: DataRegister;
      readonly rt: DataRegister;
      readonly rn: BaseRegister;
    }
  | { readonly op: "brk"; readonly immediate: number }
  | { readonly op: "svc"; readonly immediate: number }
  | {
      readonly op: "ccmp-imm";
      readonly width: RegisterWidth;
      readonly rn: DataRegister;
      readonly immediate: number;
      readonly condition: Condition;
      readonly nzcv: number;
    }
  | {
      readonly op: "ccmp-reg";
      readonly width: RegisterWidth;
      readonly rn: DataRegister;
      readonly rm: DataRegister;
      readonly condition: Condition;
      readonly nzcv: number;
    }
  | {
      readonly op: "ldrb" | "strb" | "ldrh" | "strh";
      readonly rt: DataRegister;
      readonly rn: BaseRegister;
      readonly offset: number;
    }
  | {
      readonly op:
        | "and-reg"
        | "orr-reg"
        | "eor-reg"
        | "orn-reg"
        | "lslv"
        | "lsrv"
        | "asrv"
        /** Signed division truncating toward zero; a zero divisor gives 0. */
        | "sdiv";
      readonly width: RegisterWidth;
      readonly rd: DataRegister;
      readonly rn: DataRegister;
      readonly rm: DataRegister;
      /** Optional shifted Rm for and-reg, orr-reg, eor-reg, orn-reg. */
      readonly shift?: "lsl" | "lsr" | "asr" | "ror";
      readonly amount?: number;
    }
  | {
      /** madd: rd = ra + rn * rm (MUL is MADD with the zero register as
       * ra); msub: rd = ra - rn * rm. */
      readonly op: "madd" | "msub";
      readonly width: RegisterWidth;
      readonly rd: DataRegister;
      readonly rn: DataRegister;
      readonly rm: DataRegister;
      readonly ra: DataRegister;
    }
  | {
      /** Bitwise operations with a logical immediate: a run of ones,
       * rotated right by immr within an element and replicated across the
       * register (see logicalImmediate32). ands sets flags (TST with zr). */
      readonly op: "and-imm" | "orr-imm" | "eor-imm" | "ands-imm";
      readonly width: RegisterWidth;
      readonly rd: Register;
      readonly rn: DataRegister;
      readonly n: 0 | 1;
      readonly immr: number;
      readonly imms: number;
    }
  | {
      readonly op: "ubfm" | "sbfm";
      readonly width: RegisterWidth;
      readonly rd: DataRegister;
      readonly rn: DataRegister;
      readonly immr: number;
      readonly imms: number;
    }
  /** EXTR Rd, Rn, Rm, #lsb: bits lsb.. of Rn:Rm; ROR (immediate) when Rn = Rm. */
  | {
      readonly op: "extr";
      readonly width: RegisterWidth;
      readonly rd: DataRegister;
      readonly rn: DataRegister;
      readonly rm: DataRegister;
      readonly lsb: number;
    }
  | {
      readonly op: "fabs" | "fmov-d-d" | "frintp" | "frintz" | "fsqrt";
      readonly rd: number;
      readonly rn: number;
    }
  | {
      readonly op: "ucvtf-d-w" | "ucvtf-d-x";
      readonly rd: number;
      readonly rn: DataRegister;
    }
  /** FCVT between double, single and half precision. */
  | {
      readonly op: "fcvt-s-d" | "fcvt-d-s" | "fcvt-h-d" | "fcvt-d-h";
      readonly rd: number;
      readonly rn: number;
    }
  /** FMOV Sd, Wn and FMOV Wd, Sn: move single-precision bits. */
  | { readonly op: "fmov-s-w"; readonly rd: number; readonly rn: DataRegister }
  | { readonly op: "fmov-w-s"; readonly rd: DataRegister; readonly rn: number }
  | {
      /** FMIN/FMAX return NaN when either input is NaN and order -0 below
       * +0, matching Math.min/Math.max on two numbers. */
      readonly op: "fadd" | "fsub" | "fmul" | "fdiv" | "fmin" | "fmax";
      readonly rd: number;
      readonly rn: number;
      readonly rm: number;
    }
  | { readonly op: "fneg"; readonly rd: number; readonly rn: number }
  /** 128-bit vector register load/store, unsigned offset (multiple of 16).
   * Vector operands use their own field names (qt, vd, vn, vm). */
  | {
      readonly op: "ldr-q" | "str-q";
      readonly qt: number;
      readonly rn: Register;
      readonly offset: number;
    }
  /** ADD Vd.4S, Vn.4S, Vm.4S, the ARMv8 SHA-256 extension (FEAT_SHA256),
   * and the bytewise SUB, CMHI (unsigned higher), AND and EOR on Vd.16B. */
  | {
      readonly op:
        | "add-4s"
        | "sha256h"
        | "sha256h2"
        | "sha256su1"
        | "sub-16b"
        | "cmhi-16b"
        | "and-16b"
        | "eor-16b";
      readonly vd: number;
      readonly vn: number;
      readonly vm: number;
    }
  /** MOV Vd.16B, Vn.16B (ORR with Vm = Vn), SHA256SU0 Vd.4S, Vn.4S, and
   * the string unit conversions UXTL Vd.8H, Vn.8B (USHLL #0: widen eight
   * bytes), XTN Vd.8B, Vn.8H (narrow eight halfwords) and SHRN Vd.8B,
   * Vn.8H, #8 (eight halfwords' high bytes). */
  | {
      readonly op: "mov-16b" | "sha256su0" | "uxtl-8h" | "xtn-8b" | "shrn-8b-8";
      readonly vd: number;
      readonly vn: number;
    }
  /** MOVI Vd.16B, #imm8: the byte in every lane. */
  | { readonly op: "movi-16b"; readonly vd: number; readonly immediate: number }
  | { readonly op: "fcmp"; readonly rn: number; readonly rm: number }
  | { readonly op: "fmov-d-x"; readonly rd: number; readonly rn: DataRegister }
  /** SXTB/SXTH/SXTW Xd, Wn (SBFM): sign-extend the low 8, 16 or 32 bits. */
  | {
      readonly op: "sxtb" | "sxth" | "sxtw";
      readonly rd: number;
      readonly rn: number;
    }
  /** REV (64-bit), REV32 (32-bit W-register byte reverse, zero-extended),
   * REV16 (reverse bytes in each 16-bit halfword of W-register),
   * RBIT Xd, Xn (bit reversal) and CLZ Xd, Xn (leading zeros). */
  | {
      readonly op: "rev" | "rev32" | "rev16" | "rbit" | "clz";
      readonly rd: number;
      readonly rn: number;
    }
  /** FMOV (scalar, immediate); see float64Immediate for the encoding. */
  | { readonly op: "fmov-d-imm"; readonly rd: number; readonly imm8: number }
  | { readonly op: "fmov-x-d"; readonly rd: DataRegister; readonly rn: number }
  | {
      readonly op: "ldr-d" | "str-d";
      readonly rt: number;
      readonly rn: BaseRegister;
      readonly offset: number;
    }
  /** LDP/STP (SIMD&FP, 64-bit, signed offset). */
  | {
      readonly op: "ldp-d" | "stp-d";
      readonly rt: number;
      readonly rt2: number;
      readonly rn: BaseRegister;
      readonly offset: number;
    }
  | {
      readonly op: "cset";
      readonly rd: DataRegister;
      readonly condition: Condition;
    }
  | {
      /** rd = condition ? rn : rm. */
      readonly op: "csel";
      readonly width: RegisterWidth;
      readonly rd: DataRegister;
      readonly rn: DataRegister;
      readonly rm: DataRegister;
      readonly condition: Condition;
    }
  | {
      /** Double-precision floating-point conditional select: Dd = cond ? Dn : Dm. */
      readonly op: "fcsel";
      readonly rd: number;
      readonly rn: number;
      readonly rm: number;
      readonly condition: Condition;
    }
  | {
      /** fcvtnu-w-d rounds to nearest, ties to even, and saturates to
       * [0, 2^32 - 1] (NaN gives 0); fjcvtzs (FEAT_JSCVT) computes
       * Wd = ToInt32(Dn) zero-extended. */
      readonly op:
        | "fcvtzs-w-d"
        | "fcvtzs-x-d"
        | "fcvtzu-w-d"
        | "fcvtzu-x-d"
        | "fcvtnu-w-d"
        | "fjcvtzs";
      readonly rd: DataRegister;
      readonly rn: number;
    }
  | {
      readonly op: "scvtf-d-w" | "scvtf-d-x";
      readonly rd: number;
      readonly rn: DataRegister;
    }
  | { readonly op: "mrs-fpcr" | "msr-fpcr"; readonly rt: DataRegister }
  /** MRS Xt, TPIDR_EL0 (Linux's thread pointer) or TPIDRRO_EL0 (Darwin's,
   * `readOnly`): an identity of the running thread. */
  | {
      readonly op: "mrs-thread";
      readonly rt: DataRegister;
      readonly readOnly: boolean;
    }
  /** MRS Xt, DCZID_EL0 (cache-zeroing block size and permission) and
   * DC ZVA, Xt (zero the aligned block containing Xt). */
  | { readonly op: "mrs-dczid" | "dc-zva"; readonly rt: DataRegister }
  /** Instruction-cache maintenance for code written through data accesses:
   * MRS Xt, CTR_EL0 (cache line sizes and the IDC/DIC coherence bits),
   * DC CVAU, Xt (clean the data line containing Xt to the point of
   * unification) and IC IVAU, Xt (invalidate the instruction line). */
  | {
      readonly op: "mrs-ctr" | "dc-cvau" | "ic-ivau";
      readonly rt: DataRegister;
    }
  | {
      readonly op: "adr";
      readonly rd: DataRegister;
      readonly displacement: number;
    }
  | {
      /** Address of the 4 KiB page `pages` pages from this instruction's page. */
      readonly op: "adrp";
      readonly rd: DataRegister;
      readonly pages: number;
    }
  | { readonly op: "nop" }
  | {
      readonly op: "movz" | "movk";
      readonly width: RegisterWidth;
      readonly rd: DataRegister;
      readonly immediate: number;
      readonly shift: 0 | 16 | 32 | 48;
    }
  | {
      readonly op: "add-imm" | "sub-imm";
      readonly width: RegisterWidth;
      readonly rd: Register;
      readonly rn: BaseRegister;
      readonly immediate: number;
      readonly shift: 0 | 12;
      readonly setFlags: boolean;
    }
  | {
      readonly op: "add-reg" | "sub-reg";
      readonly width: RegisterWidth;
      readonly rd: DataRegister;
      readonly rn: DataRegister;
      readonly rm: DataRegister;
      readonly shift: "lsl" | "lsr" | "asr";
      readonly amount: number;
      readonly setFlags: boolean;
    }
  | {
      readonly op: "ldr" | "str";
      readonly width: RegisterWidth;
      readonly rt: DataRegister;
      readonly rn: BaseRegister;
      readonly offset: number;
    }
  | {
      /** LDR/STR (register offset): [rn, rm, LSL #size] when scaled, else
       * [rn, rm]. size: 0 byte, 1 halfword, 2 word, 3 doubleword; fp selects
       * the SIMD&FP register file (S for size 2, D for size 3). */
      readonly op: "ldr-indexed" | "str-indexed";
      readonly size: 0 | 1 | 2 | 3;
      readonly fp: boolean;
      readonly rt: number;
      readonly rn: BaseRegister;
      readonly rm: DataRegister;
      readonly scaled: boolean;
      /** LDRSB/LDRSH/LDRSW: sign-extend a byte, halfword or word load to
       * 64 bits (general registers, sizes 0-2). */
      readonly signed?: boolean;
    }
  | {
      readonly op: "ldp" | "stp";
      readonly width: RegisterWidth;
      readonly rt: DataRegister;
      readonly rt2: DataRegister;
      readonly rn: BaseRegister;
      readonly offset: number;
      readonly mode: "offset" | "pre" | "post";
    }
  | { readonly op: "br" | "blr" | "ret"; readonly rn: number }
  | (Branch & { readonly displacement: number });
export type EncodingError =
  | "INVALID_REGISTER"
  | "INVALID_WIDTH"
  | "INVALID_IMMEDIATE"
  | "INVALID_SHIFT"
  | "INVALID_CONDITION"
  | "INVALID_MODE"
  | "INVALID_FLAGS"
  | "INVALID_INSTRUCTION"
  | "MISALIGNED"
  | "OUT_OF_RANGE"
  | "OUT_OF_BOUNDS"
  | "INVALID_OFFSET"
  | "UNPREDICTABLE_OPERANDS"
  | "PATCH_MISMATCH";
export type EncodingResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: EncodingError };
/** A resolved branch relocation in one contiguous, 4-byte-aligned address space. */
export interface BranchFixup {
  readonly offset: number;
  readonly targetOffset: number;
  readonly branch: Branch;
}
type Failure = { readonly ok: false; readonly error: EncodingError };
function fail(error: EncodingError): Failure {
  return { ok: false, error };
}
function word(value: number): EncodingResult<number> {
  return { ok: true, value };
}
function integer(n: number, min: number, max: number): boolean {
  return Number.isInteger(n) && n >= min && n <= max;
}
function register(r: Register, special: "sp" | "zr" | "none"): number {
  if (typeof r === "number" && integer(r, 0, 30)) return r;
  if ((special === "sp" && r === "sp") || (special === "zr" && r === "zr"))
    return 31;
  return -1;
}
function condition(c: Condition): number {
  switch (c) {
    case "eq":
      return 0;
    case "ne":
      return 1;
    case "cs":
      return 2;
    case "cc":
      return 3;
    case "mi":
      return 4;
    case "pl":
      return 5;
    case "vs":
      return 6;
    case "vc":
      return 7;
    case "hi":
      return 8;
    case "ls":
      return 9;
    case "ge":
      return 10;
    case "lt":
      return 11;
    case "gt":
      return 12;
    case "le":
      return 13;
    case "al":
      return 14;
    case "nv":
      return 15;
    default:
      return -1;
  }
}
function branchWord(
  branch: Branch,
  displacement: number,
): EncodingResult<number> {
  if (!integer(displacement, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
    return fail("INVALID_IMMEDIATE");
  if (displacement % 4 !== 0) return fail("MISALIGNED");
  const imm = displacement / 4;
  if (branch.op === "b" || branch.op === "bl") {
    if (!integer(imm, -0x2000000, 0x1ffffff)) return fail("OUT_OF_RANGE");
    return word(
      (branch.op === "b" ? 0x14000000 : 0x94000000) +
        (imm < 0 ? imm + 0x4000000 : imm),
    );
  }
  if (branch.op === "tbz" || branch.op === "tbnz") {
    if (!integer(branch.bit, 0, 63)) return fail("INVALID_IMMEDIATE");
    const rt = register(branch.rt, "zr");
    if (rt < 0) return fail("INVALID_REGISTER");
    if (!integer(imm, -0x2000, 0x1fff)) return fail("OUT_OF_RANGE");
    return word(
      (branch.bit >= 32 ? 0x80000000 : 0) +
        (branch.op === "tbnz" ? 0x37000000 : 0x36000000) +
        (branch.bit % 32) * 0x80000 +
        (imm < 0 ? imm + 0x4000 : imm) * 32 +
        rt,
    );
  }
  if (!integer(imm, -0x40000, 0x3ffff)) return fail("OUT_OF_RANGE");
  const field = (imm < 0 ? imm + 0x80000 : imm) * 32;
  if (branch.op === "b.cond") {
    const cond = condition(branch.condition);
    if (cond < 0) return fail("INVALID_CONDITION");
    return word(0x54000000 + field + cond);
  }
  if (branch.op === "cbz" || branch.op === "cbnz") {
    if (branch.width !== 32 && branch.width !== 64)
      return fail("INVALID_WIDTH");
    const rt = register(branch.rt, "zr");
    if (rt < 0) return fail("INVALID_REGISTER");
    return word(
      0x34000000 +
        (branch.width === 64 ? 0x80000000 : 0) +
        (branch.op === "cbnz" ? 0x1000000 : 0) +
        field +
        rt,
    );
  }
  return fail("INVALID_INSTRUCTION");
}

export function encode(instruction: Instruction): EncodingResult<number> {
  const i = instruction;
  switch (i.op) {
    case "clrex":
      return word(0xd5033f5f);
    case "yield":
      return word(0xd503203f);
    case "isb":
      return word(0xd5033fdf);
    case "dmb":
    case "dsb": {
      const domain =
        i.domain === "ish"
          ? 11
          : i.domain === "ishld"
            ? 9
            : i.domain === "ishst"
              ? 10
              : i.domain === "sy"
                ? 15
                : -1;
      if (domain < 0) return fail("INVALID_MODE");
      return word((i.op === "dmb" ? 0xd50330bf : 0xd503309f) + domain * 256);
    }
    case "ldar":
    case "stlr":
    case "ldaxr":
    case "stlxr":
    case "ldaddal": {
      const size =
        i.width === 8
          ? 0
          : i.width === 16
            ? 1
            : i.width === 32
              ? 2
              : i.width === 64
                ? 3
                : -1;
      if (size < 0) return fail("INVALID_WIDTH");
      const rt = register(i.rt, "zr"),
        rn = register(i.rn, "sp");
      if (rt < 0 || rn < 0) return fail("INVALID_REGISTER");
      let base: number;
      if (i.op === "ldaddal") {
        const rs = register(i.rs, "zr");
        if (rs < 0) return fail("INVALID_REGISTER");
        return word(
          (size * 0x40000000 + 0x38e00000 + rs * 65536 + rn * 32 + rt) >>> 0,
        );
      }
      if (i.op === "stlxr") {
        const rs = register(i.rs, "zr");
        if (rs < 0) return fail("INVALID_REGISTER");
        // The exclusive-store status must not overwrite its source or address.
        // Base register 31 denotes SP, while status 31 denotes WZR.
        if (rs === rt || (rs === rn && rn !== 31))
          return fail("UNPREDICTABLE_OPERANDS");
        base = 0x0800fc00 + rs * 65536;
      } else
        base =
          i.op === "ldar"
            ? 0x08dffc00
            : i.op === "stlr"
              ? 0x089ffc00
              : 0x085ffc00;
      return word(base + size * 0x40000000 + rn * 32 + rt);
    }
    case "ccmp-imm": {
      const rn = register(i.rn, "zr");
      if (rn < 0) return fail("INVALID_REGISTER");
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      if (!integer(i.immediate, 0, 31) || !integer(i.nzcv, 0, 15))
        return fail("INVALID_IMMEDIATE");
      return word(
        (i.width === 64 ? 0xfa400800 : 0x7a400800) +
          i.immediate * 65536 +
          condition(i.condition) * 4096 +
          rn * 32 +
          i.nzcv,
      );
    }
    case "ccmp-reg": {
      const rn = register(i.rn, "zr"),
        rm = register(i.rm, "zr");
      if (rn < 0 || rm < 0) return fail("INVALID_REGISTER");
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      if (!integer(i.nzcv, 0, 15)) return fail("INVALID_IMMEDIATE");
      return word(
        (i.width === 64 ? 0xfa400000 : 0x7a400000) +
          rm * 65536 +
          condition(i.condition) * 4096 +
          rn * 32 +
          i.nzcv,
      );
    }
    case "and-reg":
    case "orr-reg":
    case "eor-reg":
    case "orn-reg":
    case "lslv":
    case "lsrv":
    case "asrv":
    case "sdiv": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rd = register(i.rd, "zr"),
        rn = register(i.rn, "zr"),
        rm = register(i.rm, "zr");
      if (rd < 0 || rn < 0 || rm < 0) return fail("INVALID_REGISTER");
      const base =
        i.op === "and-reg"
          ? 0x0a000000
          : i.op === "orr-reg"
            ? 0x2a000000
            : i.op === "eor-reg"
              ? 0x4a000000
              : i.op === "orn-reg"
                ? 0x2a200000
                : i.op === "lslv"
                  ? 0x1ac02000
                  : i.op === "lsrv"
                    ? 0x1ac02400
                    : i.op === "asrv"
                      ? 0x1ac02800
                      : 0x1ac00c00;
      const logical =
        i.op === "and-reg" ||
        i.op === "orr-reg" ||
        i.op === "eor-reg" ||
        i.op === "orn-reg";
      let shiftField = 0,
        amount = 0;
      if (i.shift !== undefined || i.amount !== undefined) {
        if (!logical) return fail("INVALID_SHIFT");
        const s =
          i.shift === undefined || i.shift === "lsl"
            ? 0
            : i.shift === "lsr"
              ? 1
              : i.shift === "asr"
                ? 2
                : i.shift === "ror"
                  ? 3
                  : -1;
        const amt = i.amount ?? 0;
        if (s < 0 || !integer(amt, 0, i.width - 1))
          return fail("INVALID_SHIFT");
        shiftField = s * 0x400000;
        amount = amt * 1024;
      }
      return word(
        base +
          (i.width === 64 ? 0x80000000 : 0) +
          shiftField +
          rm * 65536 +
          amount +
          rn * 32 +
          rd,
      );
    }
    case "and-imm":
    case "orr-imm":
    case "eor-imm":
    case "ands-imm": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rd = register(i.rd, i.op === "ands-imm" ? "zr" : "sp"),
        rn = register(i.rn, "zr");
      if (rd < 0 || rn < 0) return fail("INVALID_REGISTER");
      if (
        (i.n !== 0 && i.n !== 1) ||
        (i.width === 32 && i.n !== 0) ||
        !integer(i.immr, 0, i.width - 1) ||
        !integer(i.imms, 0, 63)
      )
        return fail("INVALID_IMMEDIATE");
      const base =
        i.op === "and-imm"
          ? 0x12000000
          : i.op === "orr-imm"
            ? 0x32000000
            : i.op === "eor-imm"
              ? 0x52000000
              : 0x72000000;
      return word(
        base +
          (i.width === 64 ? 0x80000000 : 0) +
          i.n * 0x400000 +
          i.immr * 65536 +
          i.imms * 1024 +
          rn * 32 +
          rd,
      );
    }
    case "madd":
    case "msub": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rd = register(i.rd, "zr"),
        rn = register(i.rn, "zr"),
        rm = register(i.rm, "zr"),
        ra = register(i.ra, "zr");
      if (rd < 0 || rn < 0 || rm < 0 || ra < 0) return fail("INVALID_REGISTER");
      return word(
        (i.width === 64 ? 0x9b000000 : 0x1b000000) +
          (i.op === "msub" ? 0x8000 : 0) +
          rm * 65536 +
          ra * 1024 +
          rn * 32 +
          rd,
      );
    }
    case "extr": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rd = register(i.rd, "zr"),
        rn = register(i.rn, "zr"),
        rm = register(i.rm, "zr");
      if (rd < 0 || rn < 0 || rm < 0) return fail("INVALID_REGISTER");
      if (!integer(i.lsb, 0, i.width - 1)) return fail("INVALID_IMMEDIATE");
      return word(
        (i.width === 64 ? 0x93c00000 : 0x13800000) +
          rm * 65536 +
          i.lsb * 1024 +
          rn * 32 +
          rd,
      );
    }
    case "ubfm":
    case "sbfm": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rd = register(i.rd, "zr"),
        rn = register(i.rn, "zr");
      if (rd < 0 || rn < 0) return fail("INVALID_REGISTER");
      if (!integer(i.immr, 0, i.width - 1) || !integer(i.imms, 0, i.width - 1))
        return fail("INVALID_IMMEDIATE");
      return word(
        (i.op === "ubfm"
          ? i.width === 64
            ? 0xd3400000
            : 0x53000000
          : i.width === 64
            ? 0x93400000
            : 0x13000000) +
          i.immr * 65536 +
          i.imms * 1024 +
          rn * 32 +
          rd,
      );
    }
    case "fsqrt":
    case "fabs":
    case "frintp":
    case "frintz":
    case "fmov-d-d": {
      if (!integer(i.rd, 0, 31) || !integer(i.rn, 0, 31))
        return fail("INVALID_REGISTER");
      return word(
        (i.op === "fsqrt"
          ? 0x1e61c000
          : i.op === "fabs"
            ? 0x1e60c000
            : i.op === "frintp"
              ? 0x1e64c000
              : i.op === "frintz"
                ? 0x1e65c000
                : 0x1e604000) +
          i.rn * 32 +
          i.rd,
      );
    }
    case "ucvtf-d-w":
    case "ucvtf-d-x":
    case "fmov-s-w": {
      const rn = register(i.rn, "zr");
      if (!integer(i.rd, 0, 31) || rn < 0) return fail("INVALID_REGISTER");
      return word(
        (i.op === "ucvtf-d-x"
          ? 0x9e630000
          : i.op === "fmov-s-w"
            ? 0x1e270000
            : 0x1e630000) +
          rn * 32 +
          i.rd,
      );
    }
    case "fmov-w-s": {
      const rd = register(i.rd, "zr");
      if (rd < 0 || !integer(i.rn, 0, 31)) return fail("INVALID_REGISTER");
      return word(0x1e260000 + i.rn * 32 + rd);
    }
    case "fcvt-s-d":
    case "fcvt-d-s":
    case "fcvt-h-d":
    case "fcvt-d-h": {
      if (!integer(i.rd, 0, 31) || !integer(i.rn, 0, 31))
        return fail("INVALID_REGISTER");
      return word(
        (i.op === "fcvt-s-d"
          ? 0x1e624000
          : i.op === "fcvt-d-s"
            ? 0x1e22c000
            : i.op === "fcvt-h-d"
              ? 0x1e63c000
              : 0x1ee2c000) +
          i.rn * 32 +
          i.rd,
      );
    }
    case "ldr-q":
    case "str-q": {
      const base = register(i.rn, "sp");
      if (!integer(i.qt, 0, 31) || base < 0) return fail("INVALID_REGISTER");
      if (!integer(i.offset, 0, 65520) || i.offset % 16 !== 0)
        return fail("OUT_OF_RANGE");
      return word(
        (i.op === "ldr-q" ? 0x3dc00000 : 0x3d800000) +
          (i.offset / 16) * 1024 +
          base * 32 +
          i.qt,
      );
    }
    case "add-4s":
    case "sha256h":
    case "sha256h2":
    case "sha256su1":
    case "sub-16b":
    case "cmhi-16b":
    case "and-16b":
    case "eor-16b": {
      if (
        !integer(i.vd, 0, 31) ||
        !integer(i.vn, 0, 31) ||
        !integer(i.vm, 0, 31)
      )
        return fail("INVALID_REGISTER");
      const base =
        i.op === "add-4s"
          ? 0x4ea08400
          : i.op === "sha256h"
            ? 0x5e004000
            : i.op === "sha256h2"
              ? 0x5e005000
              : i.op === "sha256su1"
                ? 0x5e006000
                : i.op === "sub-16b"
                  ? 0x6e208400
                  : i.op === "cmhi-16b"
                    ? 0x6e203400
                    : i.op === "and-16b"
                      ? 0x4e201c00
                      : 0x6e201c00;
      return word(base + i.vm * 65536 + i.vn * 32 + i.vd);
    }
    case "movi-16b": {
      if (!integer(i.vd, 0, 31)) return fail("INVALID_REGISTER");
      if (!integer(i.immediate, 0, 255)) return fail("INVALID_IMMEDIATE");
      return word(
        0x4f00e400 +
          Math.floor(i.immediate / 32) * 65536 +
          (i.immediate % 32) * 32 +
          i.vd,
      );
    }
    case "mov-16b":
    case "sha256su0":
    case "uxtl-8h":
    case "xtn-8b":
    case "shrn-8b-8": {
      if (!integer(i.vd, 0, 31) || !integer(i.vn, 0, 31))
        return fail("INVALID_REGISTER");
      if (i.op === "mov-16b")
        return word(0x4ea01c00 + i.vn * 65536 + i.vn * 32 + i.vd);
      const base =
        i.op === "sha256su0"
          ? 0x5e282800
          : i.op === "uxtl-8h"
            ? 0x2f08a400
            : i.op === "xtn-8b"
              ? 0x0e212800
              : 0x0f088400;
      return word(base + i.vn * 32 + i.vd);
    }
    case "fadd":
    case "fsub":
    case "fmul":
    case "fdiv":
    case "fmin":
    case "fmax": {
      if (
        !integer(i.rd, 0, 31) ||
        !integer(i.rn, 0, 31) ||
        !integer(i.rm, 0, 31)
      )
        return fail("INVALID_REGISTER");
      const base =
        i.op === "fadd"
          ? 0x1e602800
          : i.op === "fsub"
            ? 0x1e603800
            : i.op === "fmul"
              ? 0x1e600800
              : i.op === "fmax"
                ? 0x1e604800
                : i.op === "fmin"
                  ? 0x1e605800
                  : 0x1e601800;
      return word(base + i.rm * 65536 + i.rn * 32 + i.rd);
    }
    case "sxtb":
    case "sxth":
    case "sxtw": {
      if (!integer(i.rd, 0, 30) || !integer(i.rn, 0, 30))
        return fail("INVALID_REGISTER");
      return word(
        (i.op === "sxtb"
          ? 0x93401c00
          : i.op === "sxth"
            ? 0x93403c00
            : 0x93407c00) +
          i.rn * 32 +
          i.rd,
      );
    }
    case "rev":
    case "rev32":
    case "rev16":
    case "rbit":
    case "clz": {
      if (!integer(i.rd, 0, 30) || !integer(i.rn, 0, 30))
        return fail("INVALID_REGISTER");
      return word(
        (i.op === "rev"
          ? 0xdac00c00
          : i.op === "rev32"
            ? 0x5ac00800
            : i.op === "rev16"
              ? 0x5ac00400
              : i.op === "rbit"
                ? 0xdac00000
                : 0xdac01000) +
          i.rn * 32 +
          i.rd,
      );
    }
    case "fmov-d-imm": {
      if (!integer(i.rd, 0, 31)) return fail("INVALID_REGISTER");
      if (!integer(i.imm8, 0, 255)) return fail("OUT_OF_RANGE");
      return word(0x1e601000 + i.imm8 * 8192 + i.rd);
    }
    case "fneg": {
      if (!integer(i.rd, 0, 31) || !integer(i.rn, 0, 31))
        return fail("INVALID_REGISTER");
      return word(0x1e614000 + i.rn * 32 + i.rd);
    }
    case "fcmp": {
      if (!integer(i.rn, 0, 31) || !integer(i.rm, 0, 31))
        return fail("INVALID_REGISTER");
      return word(0x1e602000 + i.rm * 65536 + i.rn * 32);
    }
    case "fmov-d-x":
    case "scvtf-d-w":
    case "scvtf-d-x": {
      const rn = register(i.rn, "zr");
      if (!integer(i.rd, 0, 31) || rn < 0) return fail("INVALID_REGISTER");
      return word(
        (i.op === "fmov-d-x"
          ? 0x9e670000
          : i.op === "scvtf-d-x"
            ? 0x9e620000
            : 0x1e620000) +
          rn * 32 +
          i.rd,
      );
    }
    case "fmov-x-d": {
      const rd = register(i.rd, "zr");
      if (rd < 0 || !integer(i.rn, 0, 31)) return fail("INVALID_REGISTER");
      return word(0x9e660000 + i.rn * 32 + rd);
    }
    case "fcvtzs-w-d":
    case "fcvtzs-x-d":
    case "fcvtzu-w-d":
    case "fcvtzu-x-d":
    case "fcvtnu-w-d":
    case "fjcvtzs": {
      const rd = register(i.rd, "zr");
      if (rd < 0 || !integer(i.rn, 0, 31)) return fail("INVALID_REGISTER");
      return word(
        (i.op === "fcvtzs-x-d"
          ? 0x9e780000
          : i.op === "fcvtzu-x-d"
            ? 0x9e790000
            : i.op === "fcvtzu-w-d"
              ? 0x1e790000
              : i.op === "fcvtnu-w-d"
                ? 0x1e610000
                : i.op === "fjcvtzs"
                  ? 0x1e7e0000
                  : 0x1e780000) +
          i.rn * 32 +
          rd,
      );
    }
    case "ldr-d":
    case "str-d": {
      const rn = register(i.rn, "sp");
      if (rn < 0 || !integer(i.rt, 0, 31)) return fail("INVALID_REGISTER");
      if (!Number.isSafeInteger(i.offset)) return fail("INVALID_IMMEDIATE");
      if (i.offset % 8 !== 0) return fail("MISALIGNED");
      if (!integer(i.offset / 8, 0, 4095)) return fail("OUT_OF_RANGE");
      return word(
        (i.op === "ldr-d" ? 0xfd400000 : 0xfd000000) +
          (i.offset / 8) * 1024 +
          rn * 32 +
          i.rt,
      );
    }
    case "ldp-d":
    case "stp-d": {
      const rn = register(i.rn, "sp");
      if (rn < 0 || !integer(i.rt, 0, 31) || !integer(i.rt2, 0, 31))
        return fail("INVALID_REGISTER");
      if (i.op === "ldp-d" && i.rt === i.rt2)
        return fail("UNPREDICTABLE_OPERANDS");
      if (!Number.isSafeInteger(i.offset)) return fail("INVALID_IMMEDIATE");
      if (i.offset % 8 !== 0) return fail("MISALIGNED");
      const imm = i.offset / 8;
      if (!integer(imm, -64, 63)) return fail("OUT_OF_RANGE");
      return word(
        (i.op === "ldp-d" ? 0x6d400000 : 0x6d000000) +
          (imm < 0 ? imm + 128 : imm) * 32768 +
          i.rt2 * 1024 +
          rn * 32 +
          i.rt,
      );
    }
    case "cset": {
      const rd = register(i.rd, "zr"),
        cond = condition(i.condition);
      if (rd < 0) return fail("INVALID_REGISTER");
      if (cond < 0 || cond >= 14) return fail("INVALID_CONDITION");
      return word(0x1a9f07e0 + (cond ^ 1) * 4096 + rd);
    }
    case "csel": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rd = register(i.rd, "zr"),
        rn = register(i.rn, "zr"),
        rm = register(i.rm, "zr"),
        cond = condition(i.condition);
      if (rd < 0 || rn < 0 || rm < 0) return fail("INVALID_REGISTER");
      if (cond < 0 || cond >= 14) return fail("INVALID_CONDITION");
      return word(
        (i.width === 64 ? 0x9a800000 : 0x1a800000) +
          rm * 65536 +
          cond * 4096 +
          rn * 32 +
          rd,
      );
    }
    case "fcsel": {
      const cond = condition(i.condition);
      if (
        !integer(i.rd, 0, 31) ||
        !integer(i.rn, 0, 31) ||
        !integer(i.rm, 0, 31)
      )
        return fail("INVALID_REGISTER");
      if (cond < 0 || cond >= 14) return fail("INVALID_CONDITION");
      return word(0x1e600c00 + i.rm * 65536 + cond * 4096 + i.rn * 32 + i.rd);
    }
    case "mrs-thread": {
      const rt = register(i.rt, "zr");
      if (rt < 0) return fail("INVALID_REGISTER");
      return word((i.readOnly ? 0xd53bd060 : 0xd53bd040) + rt);
    }
    case "mrs-dczid":
    case "dc-zva": {
      const rt = register(i.rt, "zr");
      if (rt < 0) return fail("INVALID_REGISTER");
      return word((i.op === "mrs-dczid" ? 0xd53b00e0 : 0xd50b7420) + rt);
    }
    case "mrs-ctr":
    case "dc-cvau":
    case "ic-ivau": {
      const rt = register(i.rt, "zr");
      if (rt < 0) return fail("INVALID_REGISTER");
      return word(
        (i.op === "mrs-ctr"
          ? 0xd53b0020
          : i.op === "dc-cvau"
            ? 0xd50b7b20
            : 0xd50b7520) + rt,
      );
    }
    case "mrs-fpcr":
    case "msr-fpcr": {
      const rt = register(i.rt, "zr");
      if (rt < 0) return fail("INVALID_REGISTER");
      return word((i.op === "mrs-fpcr" ? 0xd53b4400 : 0xd51b4400) + rt);
    }
    case "adr": {
      const rd = register(i.rd, "zr");
      if (rd < 0) return fail("INVALID_REGISTER");
      if (
        !integer(
          i.displacement,
          -Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER,
        )
      )
        return fail("INVALID_IMMEDIATE");
      if (!integer(i.displacement, -1048576, 1048575))
        return fail("OUT_OF_RANGE");
      const imm =
        i.displacement < 0 ? i.displacement + 2097152 : i.displacement;
      return word(
        0x10000000 + (imm % 4) * 0x20000000 + Math.floor(imm / 4) * 32 + rd,
      );
    }
    case "adrp": {
      const rd = register(i.rd, "zr");
      if (rd < 0) return fail("INVALID_REGISTER");
      if (!integer(i.pages, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
        return fail("INVALID_IMMEDIATE");
      if (!integer(i.pages, -1048576, 1048575)) return fail("OUT_OF_RANGE");
      const imm = i.pages < 0 ? i.pages + 2097152 : i.pages;
      return word(
        0x90000000 + (imm % 4) * 0x20000000 + Math.floor(imm / 4) * 32 + rd,
      );
    }
    case "nop":
      return word(0xd503201f);
    case "b":
    case "bl":
    case "b.cond":
    case "cbz":
    case "cbnz":
    case "tbz":
    case "tbnz":
      return branchWord(i, i.displacement);
    case "br":
    case "blr":
    case "ret": {
      const rn = register(i.rn, "none");
      if (rn < 0) return fail("INVALID_REGISTER");
      const base =
        i.op === "br" ? 0xd61f0000 : i.op === "blr" ? 0xd63f0000 : 0xd65f0000;
      return word(base + rn * 32);
    }
    case "movz":
    case "movk": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rd = register(i.rd, "zr");
      if (rd < 0) return fail("INVALID_REGISTER");
      if (!integer(i.immediate, 0, 65535)) return fail("INVALID_IMMEDIATE");
      if (!integer(i.shift, 0, i.width - 16) || i.shift % 16 !== 0)
        return fail("INVALID_SHIFT");
      return word(
        (i.op === "movz" ? 0x52800000 : 0x72800000) +
          (i.width === 64 ? 0x80000000 : 0) +
          (i.shift / 16) * 0x200000 +
          i.immediate * 32 +
          rd,
      );
    }
    case "add-imm":
    case "sub-imm": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      if (typeof i.setFlags !== "boolean") return fail("INVALID_FLAGS");
      const rd = register(i.rd, i.setFlags ? "zr" : "sp"),
        rn = register(i.rn, "sp");
      if (rd < 0 || rn < 0) return fail("INVALID_REGISTER");
      if (!integer(i.immediate, 0, 4095)) return fail("INVALID_IMMEDIATE");
      if (i.shift !== 0 && i.shift !== 12) return fail("INVALID_SHIFT");
      return word(
        0x11000000 +
          (i.width === 64 ? 0x80000000 : 0) +
          (i.op === "sub-imm" ? 0x40000000 : 0) +
          (i.setFlags ? 0x20000000 : 0) +
          (i.shift === 12 ? 0x400000 : 0) +
          i.immediate * 1024 +
          rn * 32 +
          rd,
      );
    }
    case "add-reg":
    case "sub-reg": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      if (typeof i.setFlags !== "boolean") return fail("INVALID_FLAGS");
      const rd = register(i.rd, "zr"),
        rn = register(i.rn, "zr"),
        rm = register(i.rm, "zr");
      if (rd < 0 || rn < 0 || rm < 0) return fail("INVALID_REGISTER");
      const shift =
        i.shift === "lsl"
          ? 0
          : i.shift === "lsr"
            ? 1
            : i.shift === "asr"
              ? 2
              : -1;
      if (shift < 0 || !integer(i.amount, 0, i.width - 1))
        return fail("INVALID_SHIFT");
      return word(
        0x0b000000 +
          (i.width === 64 ? 0x80000000 : 0) +
          (i.op === "sub-reg" ? 0x40000000 : 0) +
          (i.setFlags ? 0x20000000 : 0) +
          shift * 0x400000 +
          rm * 65536 +
          i.amount * 1024 +
          rn * 32 +
          rd,
      );
    }
    case "brk":
      if (!integer(i.immediate, 0, 65535)) return fail("INVALID_IMMEDIATE");
      return word(0xd4200000 + i.immediate * 32);
    case "svc":
      if (!integer(i.immediate, 0, 65535)) return fail("INVALID_IMMEDIATE");
      return word(0xd4000001 + i.immediate * 32);
    case "ldrb":
    case "strb":
    case "ldrh":
    case "strh": {
      const scale = i.op === "ldrh" || i.op === "strh" ? 2 : 1;
      const rt = register(i.rt, "zr"),
        rn = register(i.rn, "sp");
      if (rt < 0 || rn < 0) return fail("INVALID_REGISTER");
      if (!Number.isInteger(i.offset) || i.offset % scale !== 0)
        return fail("INVALID_IMMEDIATE");
      if (!integer(i.offset, 0, 4095 * scale)) return fail("OUT_OF_RANGE");
      return word(
        (i.op === "ldrb"
          ? 0x39400000
          : i.op === "strb"
            ? 0x39000000
            : i.op === "ldrh"
              ? 0x79400000
              : 0x79000000) +
          (i.offset / scale) * 1024 +
          rn * 32 +
          rt,
      );
    }
    case "ldr":
    case "str": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rt = register(i.rt, "zr"),
        rn = register(i.rn, "sp");
      if (rt < 0 || rn < 0) return fail("INVALID_REGISTER");
      if (!integer(i.offset, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
        return fail("INVALID_IMMEDIATE");
      const scale = i.width / 8;
      if (i.offset % scale !== 0) return fail("MISALIGNED");
      if (!integer(i.offset / scale, 0, 4095)) return fail("OUT_OF_RANGE");
      return word(
        0xb9000000 +
          (i.width === 64 ? 0x40000000 : 0) +
          (i.op === "ldr" ? 0x400000 : 0) +
          (i.offset / scale) * 1024 +
          rn * 32 +
          rt,
      );
    }
    case "ldr-indexed":
    case "str-indexed": {
      const rn = register(i.rn, "sp"),
        rm = register(i.rm, "zr");
      if (rn < 0 || rm < 0) return fail("INVALID_REGISTER");
      if (i.size !== 0 && i.size !== 1 && i.size !== 2 && i.size !== 3)
        return fail("INVALID_WIDTH");
      if (i.fp ? i.size < 1 || !integer(i.rt, 0, 31) : false)
        return fail("INVALID_WIDTH");
      if (i.signed === true && (i.op !== "ldr-indexed" || i.fp || i.size === 3))
        return fail("INVALID_WIDTH");
      const rt = i.fp ? i.rt : register(i.rt, "zr");
      if (rt < 0) return fail("INVALID_REGISTER");
      return word(
        i.size * 0x40000000 +
          0x38200800 +
          (i.fp ? 0x04000000 : 0) +
          (i.signed === true
            ? 0x800000
            : i.op === "ldr-indexed"
              ? 0x400000
              : 0) +
          rm * 65536 +
          0x6000 +
          (i.scaled ? 0x1000 : 0) +
          rn * 32 +
          rt,
      );
    }
    case "ldp":
    case "stp": {
      if (i.width !== 32 && i.width !== 64) return fail("INVALID_WIDTH");
      const rt = register(i.rt, "zr"),
        rt2 = register(i.rt2, "zr"),
        rn = register(i.rn, "sp");
      if (rt < 0 || rt2 < 0 || rn < 0) return fail("INVALID_REGISTER");
      if (i.mode !== "offset" && i.mode !== "pre" && i.mode !== "post")
        return fail("INVALID_MODE");
      if (
        (i.op === "ldp" && rt === rt2) ||
        (i.mode !== "offset" && rn !== 31 && (rn === rt || rn === rt2))
      )
        return fail("UNPREDICTABLE_OPERANDS");
      if (!integer(i.offset, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
        return fail("INVALID_IMMEDIATE");
      const scale = i.width / 8;
      if (i.offset % scale !== 0) return fail("MISALIGNED");
      const imm = i.offset / scale;
      if (!integer(imm, -64, 63)) return fail("OUT_OF_RANGE");
      const mode =
        i.mode === "pre" ? 0x800000 : i.mode === "post" ? -0x800000 : 0;
      return word(
        0x29000000 +
          (i.width === 64 ? 0x80000000 : 0) +
          (i.op === "ldp" ? 0x400000 : 0) +
          mode +
          (imm < 0 ? imm + 128 : imm) * 32768 +
          rt2 * 1024 +
          rn * 32 +
          rt,
      );
    }
    default:
      return fail("INVALID_INSTRUCTION");
  }
}
function site(bytes: Uint8Array, offset: number): EncodingResult<undefined> {
  if (!integer(offset, 0, Number.MAX_SAFE_INTEGER))
    return fail("INVALID_OFFSET");
  if (offset % 4 !== 0) return fail("MISALIGNED");
  if (offset > bytes.length || 4 > bytes.length - offset)
    return fail("OUT_OF_BOUNDS");
  return { ok: true, value: undefined };
}
export function writeInstruction(
  bytes: Uint8Array,
  offset: number,
  instruction: Instruction,
): EncodingResult<undefined> {
  const valid = site(bytes, offset);
  if (!valid.ok) return valid;
  const result = encode(instruction);
  if (!result.ok) return result;
  const written = writeUnsigned(bytes, offset, 4, result.value, "little");
  if (!written.ok) return fail("OUT_OF_BOUNDS");
  return { ok: true, value: undefined };
}
/** The instruction of `branch` at a byte displacement. */
export function branchAt(branch: Branch, displacement: number): Instruction {
  if (branch.op === "b.cond")
    return { op: "b.cond", condition: branch.condition, displacement };
  if (branch.op === "cbz" || branch.op === "cbnz")
    return { op: branch.op, width: branch.width, rt: branch.rt, displacement };
  if (branch.op === "tbz" || branch.op === "tbnz")
    return { op: branch.op, rt: branch.rt, bit: branch.bit, displacement };
  return { op: branch.op, displacement };
}
/** Whether `branch` can encode this byte displacement in its compact form. */
export function branchInReach(branch: Branch, displacement: number): boolean {
  return branchWord(branch, displacement).ok;
}
export function patchBranch(
  bytes: Uint8Array,
  fixup: BranchFixup,
): EncodingResult<undefined> {
  const valid = site(bytes, fixup.offset);
  if (!valid.ok) return valid;
  if (!integer(fixup.targetOffset, 0, Number.MAX_SAFE_INTEGER))
    return fail("INVALID_OFFSET");
  const template = branchWord(fixup.branch, 0);
  if (!template.ok) return template;
  const encoded = branchWord(fixup.branch, fixup.targetOffset - fixup.offset);
  if (!encoded.ok) return encoded;
  const b0 = bytes[fixup.offset],
    b1 = bytes[fixup.offset + 1],
    b2 = bytes[fixup.offset + 2],
    b3 = bytes[fixup.offset + 3];
  if (
    b0 === undefined ||
    b1 === undefined ||
    b2 === undefined ||
    b3 === undefined
  )
    return fail("OUT_OF_BOUNDS");
  const existing = b0 + b1 * 256 + b2 * 65536 + b3 * 0x1000000;
  const mask =
    fixup.branch.op === "b" || fixup.branch.op === "bl"
      ? 0xfc000000
      : 0xff00001f;
  if ((existing & mask) !== (template.value & mask))
    return fail("PATCH_MISMATCH");
  const written = writeUnsigned(
    bytes,
    fixup.offset,
    4,
    encoded.value,
    "little",
  );
  if (!written.ok) return fail("OUT_OF_BOUNDS");
  return { ok: true, value: undefined };
}

export function patchAddress(
  bytes: Uint8Array,
  fixup: {
    readonly offset: number;
    readonly targetOffset: number;
    readonly rd: DataRegister;
  },
): EncodingResult<undefined> {
  const valid = site(bytes, fixup.offset);
  if (!valid.ok) return valid;
  if (!integer(fixup.targetOffset, 0, Number.MAX_SAFE_INTEGER))
    return fail("INVALID_OFFSET");
  const template = encode({ op: "adr", rd: fixup.rd, displacement: 0 });
  if (!template.ok) return template;
  const encoded = encode({
    op: "adr",
    rd: fixup.rd,
    displacement: fixup.targetOffset - fixup.offset,
  });
  if (!encoded.ok) return encoded;
  const b0 = bytes[fixup.offset],
    b1 = bytes[fixup.offset + 1],
    b2 = bytes[fixup.offset + 2],
    b3 = bytes[fixup.offset + 3];
  if (
    b0 === undefined ||
    b1 === undefined ||
    b2 === undefined ||
    b3 === undefined
  )
    return fail("OUT_OF_BOUNDS");
  const existing = b0 + b1 * 256 + b2 * 65536 + b3 * 0x1000000;
  if ((existing & 0x9f00001f) !== (template.value & 0x9f00001f))
    return fail("PATCH_MISMATCH");
  if (!writeUnsigned(bytes, fixup.offset, 4, encoded.value, "little").ok)
    return fail("OUT_OF_BOUNDS");
  return { ok: true, value: undefined };
}
/** Position-independent address sequence; reserves scratch and does not alter flags. */
export function relativeAddress(
  rd: number,
  scratch: number,
  displacement: number,
): EncodingResult<readonly Instruction[]> {
  if (!integer(rd, 0, 30) || !integer(scratch, 0, 30) || rd === scratch)
    return fail("INVALID_REGISTER");
  if (!integer(displacement, -0xffffffff, 0xffffffff))
    return fail("OUT_OF_RANGE");
  const magnitude = displacement < 0 ? -displacement : displacement;
  return {
    ok: true,
    value: [
      { op: "adr", rd, displacement: 0 },
      {
        op: "movz",
        width: 64,
        rd: scratch,
        immediate: magnitude % 65536,
        shift: 0,
      },
      {
        op: "movk",
        width: 64,
        rd: scratch,
        immediate: Math.floor(magnitude / 65536),
        shift: 16,
      },
      {
        op: displacement < 0 ? "sub-reg" : "add-reg",
        width: 64,
        rd,
        rn: rd,
        rm: scratch,
        shift: "lsl",
        amount: 0,
        setFlags: false,
      },
    ],
  };
}
/** Two-instruction address of a target up to 4 GiB away (ADRP+ADD). Only for
 * code whose base address is 4 KiB aligned, so page arithmetic on offsets
 * matches the loaded addresses. */
export function pageAddress(
  rd: number,
  pages: number,
  low: number,
): EncodingResult<readonly Instruction[]> {
  if (!integer(rd, 0, 30)) return fail("INVALID_REGISTER");
  if (!integer(low, 0, 4095)) return fail("INVALID_IMMEDIATE");
  if (!integer(pages, -1048576, 1048575)) return fail("OUT_OF_RANGE");
  return {
    ok: true,
    value: [
      { op: "adrp", rd, pages },
      {
        op: "add-imm",
        width: 64,
        rd,
        rn: rd,
        immediate: low,
        shift: 0,
        setFlags: false,
      },
    ],
  };
}
/** Atomically patch a pageAddress(rd, 0, 0) placeholder at a site whose code
 * base is 4 KiB aligned; offsets share that base. */
export function patchPageAddress(
  bytes: Uint8Array,
  fixup: {
    readonly offset: number;
    readonly targetOffset: number;
    readonly rd: number;
  },
): EncodingResult<undefined> {
  const valid = site(bytes, fixup.offset);
  if (!valid.ok) return valid;
  if (fixup.offset > bytes.length - 8) return fail("OUT_OF_BOUNDS");
  if (!integer(fixup.targetOffset, 0, Number.MAX_SAFE_INTEGER))
    return fail("INVALID_OFFSET");
  const template = pageAddress(fixup.rd, 0, 0);
  if (!template.ok) return template;
  const sequence = pageAddress(
    fixup.rd,
    Math.floor(fixup.targetOffset / 4096) - Math.floor(fixup.offset / 4096),
    fixup.targetOffset % 4096,
  );
  if (!sequence.ok) return sequence;
  const expected: number[] = [],
    replacement: number[] = [];
  for (const instruction of template.value) {
    if (instruction === undefined) throw "page address template invariant";
    const encoded = encode(instruction);
    if (!encoded.ok) return encoded;
    expected.push(encoded.value);
  }
  for (const instruction of sequence.value) {
    if (instruction === undefined) throw "page address sequence invariant";
    const encoded = encode(instruction);
    if (!encoded.ok) return encoded;
    replacement.push(encoded.value);
  }
  for (let index = 0; index < expected.length; index++) {
    const at = fixup.offset + index * 4;
    const current =
      ((bytes[at] ?? 0) |
        ((bytes[at + 1] ?? 0) << 8) |
        ((bytes[at + 2] ?? 0) << 16) |
        ((bytes[at + 3] ?? 0) << 24)) >>>
      0;
    if (current !== expected[index]) return fail("PATCH_MISMATCH");
  }
  for (let index = 0; index < replacement.length; index++) {
    const value = replacement[index] ?? 0,
      at = fixup.offset + index * 4;
    bytes[at] = value & 0xff;
    bytes[at + 1] = (value >>> 8) & 0xff;
    bytes[at + 2] = (value >>> 16) & 0xff;
    bytes[at + 3] = (value >>> 24) & 0xff;
  }
  return { ok: true, value: undefined };
}
/** Displacements a far relative address reaches: MOVZ/MOVK supply 48 bits
 * of magnitude, beyond any user virtual address range. */
export const farRelativeAddressLimit = 281474976710655;
/** Position-independent address of a target beyond the ±4 GiB reach of
 * relativeAddress (the large code model, docs/large-images.md): ADR, then a
 * 48-bit magnitude in `scratch` (MOVZ and two MOVKs), added or subtracted.
 * Reserves scratch and does not alter flags. */
export function farRelativeAddress(
  rd: number,
  scratch: number,
  displacement: number,
): EncodingResult<readonly Instruction[]> {
  if (!integer(rd, 0, 30) || !integer(scratch, 0, 30) || rd === scratch)
    return fail("INVALID_REGISTER");
  if (!integer(displacement, -farRelativeAddressLimit, farRelativeAddressLimit))
    return fail("OUT_OF_RANGE");
  const magnitude = displacement < 0 ? -displacement : displacement;
  return {
    ok: true,
    value: [
      { op: "adr", rd, displacement: 0 },
      {
        op: "movz",
        width: 64,
        rd: scratch,
        immediate: magnitude % 65536,
        shift: 0,
      },
      {
        op: "movk",
        width: 64,
        rd: scratch,
        immediate: Math.floor(magnitude / 65536) % 65536,
        shift: 16,
      },
      {
        op: "movk",
        width: 64,
        rd: scratch,
        immediate: Math.floor(magnitude / 4294967296),
        shift: 32,
      },
      {
        op: displacement < 0 ? "sub-reg" : "add-reg",
        width: 64,
        rd,
        rn: rd,
        rm: scratch,
        shift: "lsl",
        amount: 0,
        setFlags: false,
      },
    ],
  };
}
/** Bytes of a relative address site: 16 for relativeAddress, 20 for
 * farRelativeAddress. */
export function relativeAddressByteLength(far: boolean): number {
  return far ? 20 : 16;
}
function readWord(bytes: Uint8Array, at: number): number | undefined {
  const b0 = bytes[at],
    b1 = bytes[at + 1],
    b2 = bytes[at + 2],
    b3 = bytes[at + 3];
  if (
    b0 === undefined ||
    b1 === undefined ||
    b2 === undefined ||
    b3 === undefined
  )
    return undefined;
  return b0 + b1 * 256 + b2 * 65536 + b3 * 0x1000000;
}
/** Atomically patch a relativeAddress(rd, scratch, 0) placeholder, or a
 * farRelativeAddress one: the site's fourth instruction (MOVK at bit 32)
 * tells the forms apart. A near site whose target is beyond ±4 GiB is
 * OUT_OF_RANGE; it is never truncated. */
export function patchRelativeAddress(
  bytes: Uint8Array,
  fixup: {
    readonly offset: number;
    readonly targetOffset: number;
    readonly siteAddress?: number | undefined;
    readonly rd: number;
    readonly scratch: number;
  },
): EncodingResult<undefined> {
  const valid = site(bytes, fixup.offset);
  if (!valid.ok) return valid;
  if (fixup.offset > bytes.length - 16) return fail("OUT_OF_BOUNDS");
  if (!integer(fixup.targetOffset, 0, Number.MAX_SAFE_INTEGER))
    return fail("INVALID_OFFSET");
  const farTemplate = farRelativeAddress(fixup.rd, fixup.scratch, 0);
  if (!farTemplate.ok) return farTemplate;
  const farMarker = farTemplate.value[3];
  if (farMarker === undefined) throw "far relative address invariant";
  const marker = encode(farMarker);
  if (!marker.ok) return marker;
  const far =
    fixup.offset <= bytes.length - 20 &&
    readWord(bytes, fixup.offset + 12) === marker.value;
  const template = far
    ? farTemplate
    : relativeAddress(fixup.rd, fixup.scratch, 0);
  if (!template.ok) return template;
  const address = fixup.siteAddress ?? fixup.offset;
  if (!integer(address, 0, Number.MAX_SAFE_INTEGER))
    return fail("INVALID_OFFSET");
  const displacement = fixup.targetOffset - address;
  const sequence = far
    ? farRelativeAddress(fixup.rd, fixup.scratch, displacement)
    : relativeAddress(fixup.rd, fixup.scratch, displacement);
  if (!sequence.ok) return sequence;
  const words: number[] = [];
  for (let index = 0; index < template.value.length; index++) {
    const expected = template.value[index],
      instruction = sequence.value[index];
    if (expected === undefined || instruction === undefined)
      throw "relative address invariant";
    const original = encode(expected),
      replacement = encode(instruction);
    if (!original.ok) return original;
    if (!replacement.ok) return replacement;
    const current = readWord(bytes, fixup.offset + index * 4);
    if (current === undefined) return fail("OUT_OF_BOUNDS");
    if (current !== original.value) return fail("PATCH_MISMATCH");
    words.push(replacement.value);
  }
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word === undefined) throw "relative address word invariant";
    if (!writeUnsigned(bytes, fixup.offset + index * 4, 4, word, "little").ok)
      throw "validated relative address invariant";
  }
  return { ok: true, value: undefined };
}

/** The 8-bit FMOV immediate encoding a binary64 value, or undefined. FMOV
 * (scalar, immediate) expands imm8 = a:b:c:d:e:f:g:h to sign a, exponent
 * NOT(b):b:b:b:b:b:b:b:b:c:d and fraction efgh followed by 48 zero bits: the
 * values ±(16 + efgh) / 16 × 2^n for n in [-3, 4], such as 0.5, 1, 2, 10 and
 * -1. Zero is not representable. */
export function float64Immediate(value: number): number | undefined {
  const bits = encodeFloat64(value),
    hi = bits.hi;
  if (bits.lo !== 0 || hi % 65536 !== 0) return undefined;
  const exponent = Math.floor(hi / 1048576) % 2048,
    sign = hi >= 2147483648 ? 1 : 0,
    fraction = Math.floor(hi / 65536) % 16,
    b = exponent >= 1024 ? 0 : 1,
    middle = Math.floor(exponent / 4) % 256;
  if (middle !== (b === 1 ? 255 : 0)) return undefined;
  return sign * 128 + b * 64 + (exponent % 4) * 16 + fraction;
}

/** The 32-bit logical immediate fields encoding `value` (a uint32), or
 * undefined. Encodable values replicate an element of 2, 4, 8, 16 or 32
 * bits that is a run of ones rotated right by immr; imms holds the element
 * size marker and the run length less one. 0 and 0xffffffff are not
 * encodable. */
export function logicalImmediate32(
  value: number,
): { readonly n: 0; readonly immr: number; readonly imms: number } | undefined {
  if (!integer(value, 1, 4294967294)) return undefined;
  // The smallest period: each halving keeps both halves of the element
  // equal. `unit` is 2^(size / 2).
  let size = 32,
    unit = 65536;
  while (size > 2) {
    if (value % unit !== Math.floor(value / unit) % unit) break;
    size /= 2;
    unit = Math.sqrt(unit);
  }
  const modulus = unit * unit,
    element = value % modulus;
  let ones = 0;
  for (let rest = element; rest > 0; rest = Math.floor(rest / 2))
    ones += rest % 2;
  if (ones === size) return undefined;
  // The run rotated right by immr within the element: its low immr bits
  // move to the top.
  let run = 1;
  for (let bit = 0; bit < ones; bit++) run *= 2;
  run -= 1;
  let low = 1;
  for (let immr = 0; immr < size; immr++) {
    const rotated = Math.floor(run / low) + (run % low) * (modulus / low);
    if (rotated === element)
      return { n: 0, immr, imms: ((64 - 2 * size) % 64) + ones - 1 };
    low *= 2;
  }
  return undefined;
}
