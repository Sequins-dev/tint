import type { BindingSpec } from "../spec.ts";
import { compressionHeaders } from "../compression-headers.ts";

export default {
  library: "brotlidec",
  summary: ["Streaming Brotli decoder from the system or Homebrew library."],
  targets: ["darwin-arm64", "linux-arm64"],
  linuxX86_64: {},
  headers: ["brotli/decode.h"],
  includeDirectories: compressionHeaders("brotli"),
  functions: [
    {
      name: "BrotliDecoderCreateInstance",
      parameters: { 0: "Address", 1: "Address", 2: "Address" },
    },
    { name: "BrotliDecoderDestroyInstance", parameters: { 0: "Address" } },
    { name: "BrotliDecoderSetParameter", parameters: { 0: "Address" } },
    {
      name: "BrotliDecoderDecompressStream",
      parameters: {
        0: "Address",
        1: "Address",
        2: "Address",
        3: "Address",
        4: "Address",
        5: "Address",
      },
    },
    { name: "BrotliDecoderGetErrorCode", parameters: { 0: "Address" } },
    "BrotliDecoderErrorString",
  ],
} satisfies BindingSpec;
