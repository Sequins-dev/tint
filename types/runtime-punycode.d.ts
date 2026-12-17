declare module "node:punycode" {
  export const version: string;
  export const ucs2: {
    decode(input: string): number[];
    encode(codePoints: readonly number[]): string;
  };
  export function decode(input: string): string;
  export function encode(input: string): string;
  export function toASCII(input: string): string;
  export function toUnicode(input: string): string;
  const punycode: Omit<typeof import("node:punycode"), "default">;
  export default punycode;
}
