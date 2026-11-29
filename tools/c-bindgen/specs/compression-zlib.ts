import type { BindingSpec, FunctionSpec } from "../spec.ts";
import zlib from "./zlib.ts";

export default {
  ...zlib,
  library: "compression-zlib",
  summary: ["Node compression backed by lazily resolved system zlib."],
  linuxX86_64: {},
  records: [{ name: "z_stream", opaque: ["zalloc", "zfree"] }],
  functions: (
    [
      ...zlib.functions,
      "deflateReset",
      "deflateParams",
      "deflateSetDictionary",
      "inflateSetDictionary",
      { name: "crc32", parameters: { 1: "Ptr" } },
    ] satisfies (string | FunctionSpec)[]
  ).map((fn): FunctionSpec => ({
    ...(typeof fn === "string" ? { name: fn } : fn),
    callClass: "leaf",
  })),
} satisfies BindingSpec;
