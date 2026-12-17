/** RFC 3492 Punycode implementation matching Node.js `node:punycode`. */

const maxInt = 2147483647;
const base = 36;
const tMin = 1;
const tMax = 26;
const skew = 38;
const damp = 700;
const initialBias = 72;
const initialN = 128;
const delimiter = "-";
const regexPunycode = /^xn--/;
const regexNonASCII = /[^\0-\x7F]/;
const regexSeparators = /[\x2E\u3002\uFF0E\uFF61]/g;

function rangeError(message: string): never {
  throw new RangeError(message);
}

function ucs2decode(input: string): number[] {
  const output: number[] = [];
  let counter = 0;
  const length = input.length;
  while (counter < length) {
    const value = input.charCodeAt(counter++);
    if (value >= 0xd800 && value <= 0xdbff && counter < length) {
      const extra = input.charCodeAt(counter++);
      if ((extra & 0xfc00) === 0xdc00) {
        output.push(((value & 0x3ff) << 10) + (extra & 0x3ff) + 0x10000);
      } else {
        output.push(value);
        counter--;
      }
    } else {
      output.push(value);
    }
  }
  return output;
}

function ucs2encode(codePoints: readonly number[]): string {
  let out = "";
  for (let i = 0; i < codePoints.length; i++) {
    const cp = codePoints[i];
    if (cp !== undefined) {
      out += String.fromCodePoint(cp);
    }
  }
  return out;
}

function basicToDigit(codePoint: number): number {
  if (codePoint >= 0x30 && codePoint < 0x3a) return 26 + (codePoint - 0x30);
  if (codePoint >= 0x41 && codePoint < 0x5b) return codePoint - 0x41;
  if (codePoint >= 0x61 && codePoint < 0x7b) return codePoint - 0x61;
  return base;
}

function digitToBasic(digit: number, flag: number): number {
  return digit + 22 + 75 * (digit < 26 ? 1 : 0) - ((flag !== 0 ? 1 : 0) << 5);
}

function adapt(delta: number, numPoints: number, firstTime: boolean): number {
  let d = firstTime ? Math.floor(delta / damp) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  const limit = ((base - tMin) * tMax) >> 1;
  while (d > limit) {
    d = Math.floor(d / (base - tMin));
    k += base;
  }
  return Math.floor(k + ((base - tMin + 1) * d) / (d + skew));
}

export function decode(input: string): string {
  const output: number[] = [];
  const inputLength = input.length;
  let i = 0;
  let n = initialN;
  let bias = initialBias;

  let basic = input.lastIndexOf(delimiter);
  if (basic < 0) basic = 0;

  for (let j = 0; j < basic; j++) {
    const code = input.charCodeAt(j);
    if (code >= 0x80)
      rangeError("Illegal input >= 0x80 (not a basic code point)");
    output.push(code);
  }

  let index = basic > 0 ? basic + 1 : 0;
  while (index < inputLength) {
    const oldi = i;
    let w = 1;
    let k = base;
    while (true) {
      if (index >= inputLength) rangeError("Invalid input");
      const digit = basicToDigit(input.charCodeAt(index++));
      if (digit >= base) rangeError("Invalid input");
      if (digit > Math.floor((maxInt - i) / w)) {
        rangeError("Overflow: input needs wider integers to process");
      }
      i += digit * w;
      const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
      if (digit < t) break;
      const baseMinusT = base - t;
      if (w > Math.floor(maxInt / baseMinusT)) {
        rangeError("Overflow: input needs wider integers to process");
      }
      w *= baseMinusT;
      k += base;
    }

    const out = output.length + 1;
    bias = adapt(i - oldi, out, oldi === 0);
    if (Math.floor(i / out) > maxInt - n) {
      rangeError("Overflow: input needs wider integers to process");
    }
    n += Math.floor(i / out);
    i %= out;
    output.splice(i++, 0, n);
  }

  return ucs2encode(output);
}

export function encode(input: string): string {
  const output: string[] = [];
  const codePoints = ucs2decode(input);
  const inputLength = codePoints.length;

  let n = initialN;
  let delta = 0;
  let bias = initialBias;

  for (let j = 0; j < inputLength; j++) {
    const cp = codePoints[j];
    if (cp !== undefined && cp < 0x80) {
      output.push(String.fromCharCode(cp));
    }
  }

  const basicLength = output.length;
  let handledCPCount = basicLength;
  if (basicLength > 0) output.push(delimiter);

  while (handledCPCount < inputLength) {
    let m = maxInt;
    for (let j = 0; j < inputLength; j++) {
      const cp = codePoints[j];
      if (cp !== undefined && cp >= n && cp < m) m = cp;
    }

    const handledCPCountPlusOne = handledCPCount + 1;
    if (m - n > Math.floor((maxInt - delta) / handledCPCountPlusOne)) {
      rangeError("Overflow: input needs wider integers to process");
    }
    delta += (m - n) * handledCPCountPlusOne;
    n = m;

    for (let j = 0; j < inputLength; j++) {
      const cp = codePoints[j];
      if (cp === undefined) continue;
      if (cp < n && ++delta > maxInt) {
        rangeError("Overflow: input needs wider integers to process");
      }
      if (cp === n) {
        let q = delta;
        let k = base;
        while (true) {
          const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
          if (q < t) break;
          const qMinusT = q - t;
          const baseMinusT = base - t;
          output.push(
            String.fromCharCode(digitToBasic(t + (qMinusT % baseMinusT), 0)),
          );
          q = Math.floor(qMinusT / baseMinusT);
          k += base;
        }
        output.push(String.fromCharCode(digitToBasic(q, 0)));
        bias = adapt(
          delta,
          handledCPCountPlusOne,
          handledCPCount === basicLength,
        );
        delta = 0;
        handledCPCount++;
      }
    }

    delta++;
    n++;
  }

  return output.join("");
}

function mapDomain(
  domain: string,
  callback: (label: string) => string,
): string {
  const parts = domain.split("@");
  let result = "";
  let target = domain;
  if (parts.length > 1) {
    result = (parts[0] ?? "") + "@";
    target = parts[1] ?? "";
  }
  const normalized = target.replace(regexSeparators, "\x2E");
  const labels = normalized.split(".");
  const mapped: string[] = [];
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    if (label !== undefined) mapped.push(callback(label));
  }
  return result + mapped.join(".");
}

export function toUnicode(input: string): string {
  return mapDomain(input, (label) =>
    regexPunycode.test(label) ? decode(label.slice(4).toLowerCase()) : label,
  );
}

export function toASCII(input: string): string {
  return mapDomain(input, (label) =>
    regexNonASCII.test(label) ? "xn--" + encode(label) : label,
  );
}

export const version = "2.1.0";
export const ucs2 = {
  decode: ucs2decode,
  encode: ucs2encode,
};

const punycode = {
  version,
  ucs2,
  decode,
  encode,
  toASCII,
  toUnicode,
};
export default punycode;
