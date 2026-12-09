import { posix } from "./path-variants.ts";
export const matchesGlob = posix.matchesGlob;
export {
  default,
  posix,
  win32,
  sep,
  delimiter,
  resolve,
  normalize,
  isAbsolute,
  join,
  relative,
  toNamespacedPath,
  dirname,
  basename,
  extname,
  format,
  parse,
} from "./path-posix.ts";
