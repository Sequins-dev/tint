import type { BindingSpec } from "../spec.ts";
import { compressionHeaders } from "../compression-headers.ts";

export default {
  library: "zstd",
  summary: ["Streaming Zstandard from the system or Homebrew library."],
  targets: ["darwin-arm64", "linux-arm64"],
  linuxX86_64: {},
  headers: ["stdint.h", "zstd.h", "zstd_errors.h"],
  prelude: "typedef struct { uint32_t low; uint32_t high; } TintZstdResult;",
  includeDirectories: compressionHeaders("zstd"),
  records: ["ZSTD_inBuffer", "ZSTD_outBuffer", "TintZstdResult"],
  functions: [
    "ZSTD_createCCtx",
    "ZSTD_createDCtx",
    { name: "ZSTD_freeCCtx", parameters: { 0: "Address" } },
    { name: "ZSTD_freeDCtx", parameters: { 0: "Address" } },
    {
      name: "ZSTD_CCtx_setParameter",
      result: { record: "TintZstdResult" },
      parameters: { 0: "Address" },
    },
    {
      name: "ZSTD_DCtx_setParameter",
      result: { record: "TintZstdResult" },
      parameters: { 0: "Address" },
    },
    {
      name: "ZSTD_CCtx_setPledgedSrcSize",
      result: { record: "TintZstdResult" },
      parameters: { 0: "Address" },
    },
    {
      name: "ZSTD_CCtx_loadDictionary",
      result: { record: "TintZstdResult" },
      parameters: { 0: "Address", 1: "Ptr" },
    },
    {
      name: "ZSTD_DCtx_loadDictionary",
      result: { record: "TintZstdResult" },
      parameters: { 0: "Address", 1: "Ptr" },
    },
    {
      name: "ZSTD_compressStream2",
      result: { record: "TintZstdResult" },
      parameters: { 0: "Address", 1: "Address", 2: "Address" },
    },
    {
      name: "ZSTD_decompressStream",
      result: { record: "TintZstdResult" },
      parameters: { 0: "Address", 1: "Address", 2: "Address" },
    },
    {
      name: "ZSTD_getErrorCode",
      parameters: { 0: { record: "TintZstdResult" } },
    },
    {
      name: "ZSTD_getErrorName",
      parameters: { 0: { record: "TintZstdResult" } },
    },
  ],
} satisfies BindingSpec;
