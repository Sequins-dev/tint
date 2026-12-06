import type { Condition, Gpr, Memory, Xmm } from "../isa.ts";
import {
  bits,
  byte,
  gpr,
  imm,
  label,
  setBoolean,
  word,
  xmm,
  type Emit,
} from "./machine.ts";

const eax = word(0);
const ecx = word(1);
const edx = word(2);
const r11d = word(11);
const rax = gpr(0);
const rcx = gpr(1);
const rdx = gpr(2);
const r10 = gpr(10);
const r11 = gpr(11);
const x0 = xmm(0);
const x1 = xmm(1);
const x2 = xmm(2);
const x3 = xmm(3);
const toWordLabel = "number-to-word";
const remainderLabel = "number-remainder";
const toFloat16Label = "number-to-float16";
const fromFloat16Label = "float16-to-number";

export function floatBits(emit: Emit, dst: Gpr<64>, src: Xmm): void {
  const insn: {
    readonly op: "movq";
    readonly dst: Gpr<64>;
    readonly src: Xmm;
  } = { op: "movq", dst, src };
  emit(insn);
}
/** MOVD: the low 32 bits of an XMM register (a binary32's bits). */
export function float32Bits(emit: Emit, dst: Gpr<32>, src: Xmm): void {
  const insn: {
    readonly op: "movd";
    readonly dst: Gpr<32>;
    readonly src: Xmm;
  } = { op: "movd", dst, src };
  emit(insn);
}
export function bitsFloat(emit: Emit, dst: Xmm, src: Gpr<64>): void {
  const insn: {
    readonly op: "movq";
    readonly dst: Xmm;
    readonly src: Gpr<64>;
  } = { op: "movq", dst, src };
  emit(insn);
}

export type FloatOperand = Xmm | Memory<64>;

function scalarDouble(
  emit: Emit,
  op: "addsd" | "subsd" | "mulsd" | "divsd" | "minsd" | "maxsd",
  dst: Xmm,
  src: FloatOperand,
): void {
  const insn: {
    readonly op: "addsd" | "subsd" | "mulsd" | "divsd" | "minsd" | "maxsd";
    readonly dst: Xmm;
    readonly src: FloatOperand;
  } = { op, dst, src };
  emit(insn);
}

function compare(emit: Emit, cc: Condition, ordered: boolean): void {
  if (ordered) emit({ op: "setcc", cc: "np", dst: byte(2) });
  emit({ op: "setcc", cc, dst: byte(0) });
  if (ordered) emit({ op: "and", dst: byte(0), src: byte(2) });
  emit({ op: "movzx", dst: eax, src: byte(0) });
}

interface NumberEmission {
  readonly unary: (
    operator: string,
    src: FloatOperand,
    dst?: FloatOperand,
  ) => boolean;
  readonly binary: (
    operator: string,
    left: FloatOperand,
    right: FloatOperand,
    leftConstant?: number,
    rightConstant?: number,
    dst?: FloatOperand,
  ) => boolean;
  readonly toWord: (src: FloatOperand) => void;
  readonly toFloat16: (src: FloatOperand) => void;
  readonly fromFloat16: () => void;
  readonly helpers: () => void;
}

export function createNumberEmission(emit: Emit): NumberEmission {
  let needsWord = false,
    needsRemainder = false,
    needsToFloat16 = false,
    needsFromFloat16 = false,
    nextLabel = 0;

  function loadRawBits(dst: Gpr<64>, src: FloatOperand): void {
    if (src.kind === "xmm") floatBits(emit, dst, src);
    else emit({ op: "mov", dst, src });
  }

  function storeRawBits(dst: FloatOperand | undefined, src: Gpr<64>): void {
    if (dst === undefined) {
      if (src.index !== 0) emit({ op: "mov", dst: rax, src });
      return;
    }
    if (dst.kind === "xmm") bitsFloat(emit, dst, src);
    else emit({ op: "mov", dst, src });
  }

  function finishFloat(dst: FloatOperand | undefined, src: Xmm): void {
    if (dst === undefined) {
      floatBits(emit, rax, src);
      return;
    }
    if (dst.kind === "xmm") {
      if (dst.index !== src.index) emit({ op: "movsd", dst, src });
    } else {
      emit({ op: "movsd", dst, src });
    }
  }

  function toWord(src: FloatOperand): void {
    needsWord = true;
    loadRawBits(rax, src);
    emit({ op: "call", target: label(toWordLabel) });
  }

  function toFloat16(src: FloatOperand): void {
    needsToFloat16 = true;
    loadRawBits(rax, src);
    emit({ op: "call", target: label(toFloat16Label) });
  }

  function fromFloat16(): void {
    needsFromFloat16 = true;
    emit({ op: "call", target: label(fromFloat16Label) });
  }

  function unary(
    operator: string,
    src: FloatOperand,
    dst?: FloatOperand,
  ): boolean {
    const targetXmm = dst !== undefined && dst.kind === "xmm" ? dst : x0;
    switch (operator) {
      case "+":
      case "uint32": // The IR producer promises an exact uint32 already.
        if (dst !== undefined) {
          if (dst.kind === "xmm") {
            if (src.kind !== "xmm" || src.index !== dst.index)
              emit({ op: "movsd", dst, src });
          } else if (src.kind === "xmm") {
            emit({ op: "movsd", dst, src });
          } else {
            emit({ op: "mov", dst: rax, src });
            emit({ op: "mov", dst, src: rax });
          }
        } else {
          loadRawBits(rax, src);
        }
        return true;
      case "-":
        loadRawBits(rax, src);
        emit({ op: "mov", dst: rdx, src: bits(0, 0x80000000) });
        emit({ op: "xor", dst: rax, src: rdx });
        storeRawBits(dst, rax);
        return true;
      case "~":
        toWord(src);
        emit({ op: "not", dst: eax });
        emit({ op: "cvtsi2sd", dst: targetXmm, src: eax });
        break;
      case "sqrt":
        emit({ op: "sqrtsd", dst: targetXmm, src });
        break;
      case "fround":
        emit({ op: "cvtsd2ss", dst: x0, src });
        emit({ op: "cvtss2sd", dst: targetXmm, src: x0 });
        break;
      case "f16round":
        toFloat16(src);
        fromFloat16();
        storeRawBits(dst, rax);
        return true;
      case "boolean-number":
        if (src.kind === "xmm") throw "x86-64 boolean-number xmm invariant";
        emit({ op: "cvtsi2sd", dst: targetXmm, src });
        break;
      case "truthy":
      case "!":
        emit({ op: "xorpd", dst: x0, src: x0 });
        emit({ op: "ucomisd", dst: x0, src });
        compare(emit, operator === "!" ? "e" : "ne", false);
        return true;
      case "ceil":
      case "trunc":
      case "is-integer":
        round(operator, src, operator === "is-integer" ? undefined : dst);
        return true;
      default:
        return false;
    }
    finishFloat(dst, targetXmm);
    return true;
  }

  function round(
    operator: string,
    src: FloatOperand,
    dst?: FloatOperand,
  ): void {
    const prefix = "round:" + String(nextLabel++);
    const large = prefix + ":large";
    const done = prefix + ":done";
    const save = prefix + ":save";
    // Binary64 values of magnitude >= 2^52 have no fractional bits.
    loadRawBits(rax, src);
    emit({ op: "mov", dst: rdx, src: rax });
    emit({ op: "shl", dst: rdx, count: 1 });
    emit({ op: "shr", dst: rdx, count: 53 });
    emit({ op: "cmp", dst: edx, src: imm(1023 + 52) });
    emit({ op: "jcc", cc: "ae", target: label(large) });
    bitsFloat(emit, x0, rax);
    emit({ op: "cvttsd2si", dst: rdx, src: x0 });
    emit({ op: "cvtsi2sd", dst: x1, src: rdx });
    if (operator === "is-integer") {
      emit({ op: "ucomisd", dst: x0, src: x1 });
      setBoolean(emit, "e", 0);
      emit({ op: "jmp", target: label(done) });
    } else {
      if (operator === "ceil") {
        emit({ op: "ucomisd", dst: x0, src: x1 });
        emit({ op: "jcc", cc: "be", target: label(save) });
        emit({ op: "add", dst: rdx, src: imm(1) });
        emit({ op: "cvtsi2sd", dst: x1, src: rdx });
      }
      emit({ op: "label", name: save });
      floatBits(emit, rdx, x1);
      // Preserve the sign even when conversion through int64 produced zero.
      emit({ op: "shr", dst: rax, count: 63 });
      emit({ op: "shl", dst: rax, count: 63 });
      emit({ op: "or", dst: rax, src: rdx });
      emit({ op: "jmp", target: label(done) });
    }
    emit({ op: "label", name: large });
    if (operator === "is-integer") {
      emit({ op: "cmp", dst: edx, src: imm(2047) });
      setBoolean(emit, "ne", 0);
    }
    emit({ op: "label", name: done });
    if (operator !== "is-integer") storeRawBits(dst, rax);
  }

  function binary(
    operator: string,
    left: FloatOperand,
    right: FloatOperand,
    leftConstant?: number,
    rightConstant?: number,
    dst?: FloatOperand,
  ): boolean {
    switch (operator) {
      case "&":
      case "|":
      case "^":
      case "<<":
      case ">>":
      case ">>>":
      case "imul":
        if (rightConstant !== undefined)
          wordBinaryImmediate(operator, left, rightConstant, dst);
        else if (
          leftConstant !== undefined &&
          (operator === "&" ||
            operator === "|" ||
            operator === "^" ||
            operator === "imul")
        )
          wordBinaryImmediate(operator, right, leftConstant, dst);
        else wordBinary(operator, left, right, dst);
        return true;
      case "===":
      case "==":
      case "!==":
      case "!=":
      case "<":
      case "<=":
      case ">":
      case ">=": {
        if (operator === "<" || operator === "<=") {
          // Swapping operands lets `a` / `ae` reject NaN in one flag check
          // because UCOMISD sets CF=1 and ZF=1 on unordered inputs.
          if (right.kind === "xmm") {
            emit({ op: "ucomisd", dst: right, src: left });
          } else {
            emit({ op: "movsd", dst: x0, src: right });
            emit({ op: "ucomisd", dst: x0, src: left });
          }
          compare(emit, operator === "<" ? "a" : "ae", false);
          return true;
        }
        if (left.kind === "xmm") {
          emit({ op: "ucomisd", dst: left, src: right });
        } else {
          emit({ op: "movsd", dst: x0, src: left });
          emit({ op: "ucomisd", dst: x0, src: right });
        }
        if (operator === "!==" || operator === "!=") {
          // Unordered is unequal even though UCOMISD sets ZF.
          emit({ op: "setcc", cc: "p", dst: byte(2) });
          emit({ op: "setcc", cc: "ne", dst: byte(0) });
          emit({ op: "or", dst: byte(0), src: byte(2) });
          emit({ op: "movzx", dst: eax, src: byte(0) });
        } else {
          const cc: Condition =
            operator === ">" ? "a" : operator === ">=" ? "ae" : "e";
          compare(emit, cc, cc === "e");
        }
        return true;
      }
      case "+":
      case "-":
      case "*":
      case "/": {
        const op =
          operator === "+"
            ? "addsd"
            : operator === "-"
              ? "subsd"
              : operator === "*"
                ? "mulsd"
                : "divsd";
        if (dst !== undefined && dst.kind === "xmm") {
          if (left.kind === "xmm" && left.index === dst.index) {
            scalarDouble(emit, op, dst, right);
          } else if (
            (operator === "+" || operator === "*") &&
            right.kind === "xmm" &&
            right.index === dst.index
          ) {
            scalarDouble(emit, op, dst, left);
          } else if (right.kind !== "xmm" || right.index !== dst.index) {
            emit({ op: "movsd", dst, src: left });
            scalarDouble(emit, op, dst, right);
          } else {
            emit({ op: "movsd", dst: x0, src: left });
            scalarDouble(emit, op, x0, right);
            emit({ op: "movsd", dst, src: x0 });
          }
          return true;
        }
        emit({ op: "movsd", dst: x0, src: left });
        scalarDouble(emit, op, x0, right);
        finishFloat(dst, x0);
        return true;
      }
      case "%":
        needsRemainder = true;
        emit({ op: "movsd", dst: x0, src: left });
        emit({ op: "movsd", dst: x1, src: right });
        emit({ op: "call", target: label(remainderLabel) });
        finishFloat(dst, x0);
        return true;
      case "min":
      case "max":
        minMax(operator, left, right, dst);
        return true;
      default:
        return false;
    }
  }

  function minMax(
    operator: string,
    left: FloatOperand,
    right: FloatOperand,
    dst?: FloatOperand,
  ): void {
    const prefix = "minmax:" + String(nextLabel++);
    const unordered = prefix + ":unordered";
    const distinct = prefix + ":distinct";
    const done = prefix + ":done";
    emit({ op: "movsd", dst: x0, src: left });
    emit({ op: "ucomisd", dst: x0, src: right });
    emit({ op: "jcc", cc: "p", target: label(unordered) });
    emit({ op: "jcc", cc: "ne", target: label(distinct) });
    loadRawBits(rax, left);
    // Numerically equal nonzero operands have identical bits. For zero,
    // min retains either negative sign and max retains either positive sign.
    if (right.kind === "xmm") {
      floatBits(emit, rdx, right);
      if (operator === "min") emit({ op: "or", dst: rax, src: rdx });
      else emit({ op: "and", dst: rax, src: rdx });
    } else {
      if (operator === "min") emit({ op: "or", dst: rax, src: right });
      else emit({ op: "and", dst: rax, src: right });
    }
    storeRawBits(dst, rax);
    emit({ op: "jmp", target: label(done) });
    emit({ op: "label", name: distinct });
    scalarDouble(emit, operator === "min" ? "minsd" : "maxsd", x0, right);
    finishFloat(dst, x0);
    emit({ op: "jmp", target: label(done) });
    emit({ op: "label", name: unordered });
    emit({ op: "mov", dst: rax, src: bits(0, 0x7ff80000) });
    storeRawBits(dst, rax);
    emit({ op: "label", name: done });
  }

  function wordBinaryImmediate(
    operator: string,
    operand: FloatOperand,
    constant: number,
    dst?: FloatOperand,
  ): void {
    const imm32 = constant | 0;
    toWord(operand);
    if (operator === "<<" || operator === ">>" || operator === ">>>") {
      const shift = imm32 & 31;
      if (shift !== 0) {
        if (operator === "<<") emit({ op: "shl", dst: eax, count: shift });
        else if (operator === ">>") emit({ op: "sar", dst: eax, count: shift });
        else emit({ op: "shr", dst: eax, count: shift });
      } else if (operator === ">>>") {
        // Ensure zero-extension from EAX to RAX before signed-64bit CVTSI2SD.
        emit({ op: "mov", dst: eax, src: eax });
      }
    } else if (operator === "imul") {
      emit({ op: "imul-imm", dst: eax, src: eax, immediate: imm(imm32) });
    } else if (operator === "&") {
      if (imm32 !== -1) emit({ op: "and", dst: eax, src: imm(imm32) });
    } else if (operator === "|") {
      if (imm32 !== 0) emit({ op: "or", dst: eax, src: imm(imm32) });
    } else if (imm32 !== 0) {
      emit({ op: "xor", dst: eax, src: imm(imm32) });
    }
    const targetXmm = dst !== undefined && dst.kind === "xmm" ? dst : x0;
    emit({
      op: "cvtsi2sd",
      dst: targetXmm,
      src: operator === ">>>" ? rax : eax,
    });
    finishFloat(dst, targetXmm);
  }

  function wordBinary(
    operator: string,
    left: FloatOperand,
    right: FloatOperand,
    dst?: FloatOperand,
  ): void {
    toWord(left);
    emit({ op: "mov", dst: word(10), src: eax });
    toWord(right);
    if (operator === "<<" || operator === ">>" || operator === ">>>") {
      emit({ op: "mov", dst: ecx, src: eax });
      const dstReg = word(10);
      if (operator === "<<") emit({ op: "shl", dst: dstReg, count: "cl" });
      else if (operator === ">>") emit({ op: "sar", dst: dstReg, count: "cl" });
      else emit({ op: "shr", dst: dstReg, count: "cl" });
    } else if (operator === "imul")
      emit({ op: "imul", dst: word(10), src: eax });
    else if (operator === "&") emit({ op: "and", dst: word(10), src: eax });
    else if (operator === "|") emit({ op: "or", dst: word(10), src: eax });
    else emit({ op: "xor", dst: word(10), src: eax });
    // A 32-bit destination zero-extends. Use the full zero-extended register
    // for an unsigned shift result and a signed 32-bit operand otherwise.
    const targetXmm = dst !== undefined && dst.kind === "xmm" ? dst : x0;
    emit({
      op: "cvtsi2sd",
      dst: targetXmm,
      src: operator === ">>>" ? r10 : word(10),
    });
    finishFloat(dst, targetXmm);
  }

  function helpers(): void {
    if (needsWord) emitToWord(emit);
    if (needsRemainder) emitRemainder(emit);
    if (needsToFloat16) emitToFloat16(emit);
    if (needsFromFloat16) emitFromFloat16(emit);
  }
  return { unary, binary, toWord, toFloat16, fromFloat16, helpers };
}

/** Truncate binary64 and return the low 32 bits, without a trapping conversion.
 * For 2^84 and above, even the least significant mantissa bit shifts past bit
 * 31. The exponent also excludes tiny values, NaN and infinities. */
function emitToWord(emit: Emit): void {
  const zero = toWordLabel + ":zero";
  const left = toWordLabel + ":left";
  const sign = toWordLabel + ":sign";
  const done = toWordLabel + ":done";
  emit({ op: "label", name: toWordLabel });
  // Fast path: hardware CVTTSD2SI truncates every finite double in
  // (-2^31, 2^31) directly in a few cycles. Only -2^31, out-of-range
  // values, NaN, and infinities produce the 0x80000000 sentinel and fall
  // through to the exact IEEE-754 mantissa unpacker below.
  emit({ op: "mov", dst: r11, src: rax });
  bitsFloat(emit, x0, rax);
  emit({ op: "cvttsd2si", dst: eax, src: x0 });
  emit({ op: "cmp", dst: eax, src: imm(-2147483648) });
  emit({ op: "jcc", cc: "ne", target: label(done) });
  emit({ op: "mov", dst: rax, src: r11 });
  emit({ op: "mov", dst: rdx, src: rax });
  emit({ op: "shl", dst: rdx, count: 1 });
  emit({ op: "shr", dst: rdx, count: 53 });
  emit({ op: "sub", dst: edx, src: imm(1023) });
  emit({ op: "cmp", dst: edx, src: imm(84) });
  emit({ op: "jcc", cc: "ae", target: label(zero) });
  emit({ op: "shl", dst: rax, count: 12 });
  emit({ op: "shr", dst: rax, count: 12 });
  emit({ op: "mov", dst: ecx, src: imm(52) });
  emit({ op: "sub", dst: ecx, src: edx });
  emit({ op: "mov", dst: rdx, src: bits(0, 0x00100000) });
  emit({ op: "or", dst: rax, src: rdx });
  emit({ op: "cmp", dst: ecx, src: imm(0) });
  emit({ op: "jcc", cc: "l", target: label(left) });
  emit({ op: "shr", dst: rax, count: "cl" });
  emit({ op: "jmp", target: label(sign) });
  emit({ op: "label", name: left });
  emit({ op: "neg", dst: ecx });
  emit({ op: "shl", dst: eax, count: "cl" });
  emit({ op: "label", name: sign });
  emit({ op: "test", dst: r11, src: r11 });
  emit({ op: "jcc", cc: "ns", target: label(done) });
  emit({ op: "neg", dst: eax });
  emit({ op: "label", name: done });
  emit({ op: "ret" });
  emit({ op: "label", name: zero });
  emit({ op: "xor", dst: eax, src: eax });
  emit({ op: "ret" });
}

/** ECMAScript remainder uses the dividend's sign, including exact zero.
 * With finite magnitudes, double the divisor up to the dividend's highest
 * usable scale, then subtract at descending scales. Each subtraction is
 * between magnitudes within a factor of two and is exact, including subnormals. */
function emitRemainder(emit: Emit): void {
  const invalid = remainderLabel + ":invalid";
  const grow = remainderLabel + ":grow";
  const reduce = remainderLabel + ":reduce";
  const subtract = remainderLabel + ":subtract";
  const descend = remainderLabel + ":descend";
  const signed = remainderLabel + ":signed";
  emit({ op: "label", name: remainderLabel });
  floatBits(emit, r10, x0);
  floatBits(emit, rax, x1);
  emit({ op: "mov", dst: rdx, src: r10 });
  emit({ op: "shl", dst: rdx, count: 1 });
  emit({ op: "shr", dst: rdx, count: 1 });
  emit({ op: "shl", dst: rax, count: 1 });
  emit({ op: "shr", dst: rax, count: 1 });
  emit({ op: "jcc", cc: "e", target: label(invalid) });
  emit({ op: "mov", dst: r11, src: bits(0, 0x7ff00000) });
  emit({ op: "cmp", dst: rdx, src: r11 });
  emit({ op: "jcc", cc: "ae", target: label(invalid) });
  emit({ op: "cmp", dst: rax, src: r11 });
  emit({ op: "jcc", cc: "a", target: label(invalid) });
  bitsFloat(emit, x0, rdx);
  bitsFloat(emit, x1, rax);
  emit({ op: "ucomisd", dst: x0, src: x1 });
  emit({ op: "jcc", cc: "b", target: label(signed) });
  emit({ op: "movsd", dst: x2, src: x1 });
  emit({ op: "label", name: grow });
  emit({ op: "movsd", dst: x3, src: x2 });
  emit({ op: "addsd", dst: x3, src: x2 });
  emit({ op: "ucomisd", dst: x3, src: x0 });
  emit({ op: "jcc", cc: "a", target: label(reduce) });
  emit({ op: "movsd", dst: x2, src: x3 });
  emit({ op: "jmp", target: label(grow) });
  emit({ op: "label", name: reduce });
  emit({ op: "mov", dst: rax, src: bits(0, 0x3fe00000) });
  bitsFloat(emit, x3, rax);
  emit({ op: "label", name: subtract });
  emit({ op: "ucomisd", dst: x0, src: x2 });
  emit({ op: "jcc", cc: "b", target: label(descend) });
  emit({ op: "subsd", dst: x0, src: x2 });
  emit({ op: "label", name: descend });
  emit({ op: "ucomisd", dst: x2, src: x1 });
  emit({ op: "jcc", cc: "e", target: label(signed) });
  emit({ op: "mulsd", dst: x2, src: x3 });
  emit({ op: "jmp", target: label(subtract) });
  emit({ op: "label", name: signed });
  emit({ op: "shr", dst: r10, count: 63 });
  emit({ op: "shl", dst: r10, count: 63 });
  floatBits(emit, rax, x0);
  emit({ op: "or", dst: rax, src: r10 });
  bitsFloat(emit, x0, rax);
  emit({ op: "ret" });
  emit({ op: "label", name: invalid });
  emit({ op: "mov", dst: rax, src: bits(0, 0x7ff80000) });
  bitsFloat(emit, x0, rax);
  emit({ op: "ret" });
}

/** Convert IEEE-754 binary64 bits in RAX to IEEE-754 binary16 bits in EAX
 * using exact round-to-nearest, ties-to-even (no double rounding). Preserves
 * R9 and R10. */
function emitToFloat16(emit: Emit): void {
  const subnormal = toFloat16Label + ":subnormal";
  const underflow = toFloat16Label + ":underflow";
  const overflow = toFloat16Label + ":overflow";
  const special = toFloat16Label + ":special";
  emit({ op: "label", name: toFloat16Label });
  emit({ op: "mov", dst: r11, src: rax });
  emit({ op: "shr", dst: r11, count: 48 });
  emit({ op: "and", dst: r11d, src: imm(0x8000) });
  emit({ op: "shl", dst: rax, count: 1 });
  emit({ op: "shr", dst: rax, count: 1 });
  emit({ op: "mov", dst: rdx, src: rax });
  emit({ op: "shr", dst: rdx, count: 52 });
  emit({ op: "shl", dst: rax, count: 12 });
  emit({ op: "shr", dst: rax, count: 12 });
  emit({ op: "cmp", dst: edx, src: imm(2047) });
  emit({ op: "jcc", cc: "e", target: label(special) });
  emit({ op: "cmp", dst: edx, src: imm(1039) });
  emit({ op: "jcc", cc: "ae", target: label(overflow) });
  emit({ op: "cmp", dst: edx, src: imm(1009) });
  emit({ op: "jcc", cc: "b", target: label(subnormal) });
  // Normal binary16: biased exponent 1..30. Adding (2^41 - 1) + lsb rounds
  // to nearest ties-to-even and carries naturally into exponent (and Infinity).
  emit({ op: "sub", dst: edx, src: imm(1008) });
  emit({ op: "shl", dst: edx, count: 10 });
  emit({ op: "mov", dst: rcx, src: rax });
  emit({ op: "shr", dst: rcx, count: 42 });
  emit({ op: "and", dst: ecx, src: imm(1) });
  emit({ op: "add", dst: rax, src: rcx });
  emit({ op: "mov", dst: rcx, src: bits(0xffffffff, 0x000001ff) });
  emit({ op: "add", dst: rax, src: rcx });
  emit({ op: "shr", dst: rax, count: 42 });
  emit({ op: "add", dst: eax, src: edx });
  emit({ op: "or", dst: eax, src: r11d });
  emit({ op: "ret" });
  emit({ op: "label", name: subnormal });
  emit({ op: "cmp", dst: edx, src: imm(998) });
  emit({ op: "jcc", cc: "b", target: label(underflow) });
  emit({ op: "mov", dst: ecx, src: imm(1051) });
  emit({ op: "sub", dst: ecx, src: edx });
  emit({ op: "mov", dst: rdx, src: bits(0, 0x00100000) });
  emit({ op: "or", dst: rax, src: rdx });
  emit({ op: "mov", dst: rdx, src: rax });
  emit({ op: "shr", dst: rdx, count: "cl" });
  emit({ op: "and", dst: edx, src: imm(1) });
  emit({ op: "add", dst: rax, src: rdx });
  emit({ op: "dec", dst: ecx });
  emit({ op: "mov", dst: edx, src: imm(1) });
  emit({ op: "shl", dst: rdx, count: "cl" });
  emit({ op: "dec", dst: rdx });
  emit({ op: "add", dst: rax, src: rdx });
  emit({ op: "inc", dst: ecx });
  emit({ op: "shr", dst: rax, count: "cl" });
  emit({ op: "or", dst: eax, src: r11d });
  emit({ op: "ret" });
  emit({ op: "label", name: underflow });
  emit({ op: "mov", dst: eax, src: r11d });
  emit({ op: "ret" });
  emit({ op: "label", name: overflow });
  emit({ op: "mov", dst: eax, src: imm(0x7c00) });
  emit({ op: "or", dst: eax, src: r11d });
  emit({ op: "ret" });
  emit({ op: "label", name: special });
  emit({ op: "test", dst: rax, src: rax });
  emit({ op: "jcc", cc: "e", target: label(overflow) });
  emit({ op: "mov", dst: eax, src: imm(0x7e00) });
  emit({ op: "or", dst: eax, src: r11d });
  emit({ op: "ret" });
}

/** Widen IEEE-754 binary16 bits in EAX (zero-extended) to binary64 bits in
 * RAX. Any binary16 NaN produces the canonical quiet NaN 0x7ff80000_00000000,
 * never optional-number absence. Preserves R9 and R10. */
function emitFromFloat16(emit: Emit): void {
  const assemble = fromFloat16Label + ":assemble";
  const zeroOrSub = fromFloat16Label + ":zero-or-sub";
  const subnormal = fromFloat16Label + ":subnormal";
  const norm = fromFloat16Label + ":norm";
  const special = fromFloat16Label + ":special";
  const nan = fromFloat16Label + ":nan";
  emit({ op: "label", name: fromFloat16Label });
  emit({ op: "mov", dst: r11d, src: eax });
  emit({ op: "and", dst: r11d, src: imm(0x8000) });
  emit({ op: "shl", dst: r11, count: 48 });
  emit({ op: "mov", dst: edx, src: eax });
  emit({ op: "shr", dst: edx, count: 10 });
  emit({ op: "and", dst: edx, src: imm(31) });
  emit({ op: "and", dst: eax, src: imm(0x3ff) });
  emit({ op: "test", dst: edx, src: edx });
  emit({ op: "jcc", cc: "e", target: label(zeroOrSub) });
  emit({ op: "cmp", dst: edx, src: imm(31) });
  emit({ op: "jcc", cc: "e", target: label(special) });
  emit({ op: "add", dst: edx, src: imm(1008) });
  emit({ op: "label", name: assemble });
  emit({ op: "shl", dst: rdx, count: 52 });
  emit({ op: "shl", dst: rax, count: 42 });
  emit({ op: "or", dst: rax, src: rdx });
  emit({ op: "or", dst: rax, src: r11 });
  emit({ op: "ret" });
  emit({ op: "label", name: zeroOrSub });
  emit({ op: "test", dst: eax, src: eax });
  emit({ op: "jcc", cc: "ne", target: label(subnormal) });
  emit({ op: "mov", dst: rax, src: r11 });
  emit({ op: "ret" });
  emit({ op: "label", name: subnormal });
  emit({ op: "mov", dst: edx, src: imm(1009) });
  emit({ op: "label", name: norm });
  emit({ op: "shl", dst: eax, count: 1 });
  emit({ op: "dec", dst: edx });
  emit({ op: "test", dst: eax, src: imm(0x400) });
  emit({ op: "jcc", cc: "e", target: label(norm) });
  emit({ op: "and", dst: eax, src: imm(0x3ff) });
  emit({ op: "jmp", target: label(assemble) });
  emit({ op: "label", name: special });
  emit({ op: "test", dst: eax, src: eax });
  emit({ op: "jcc", cc: "ne", target: label(nan) });
  emit({ op: "mov", dst: rax, src: bits(0, 0x7ff00000) });
  emit({ op: "or", dst: rax, src: r11 });
  emit({ op: "ret" });
  emit({ op: "label", name: nan });
  emit({ op: "mov", dst: rax, src: bits(0, 0x7ff80000) });
  emit({ op: "ret" });
}
