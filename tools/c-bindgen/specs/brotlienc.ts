import type { BindingSpec } from "../spec.ts";
import { compressionHeaders } from "../compression-headers.ts";

export default {
  library: "brotlienc",
  summary: ["Streaming Brotli encoder from the system or Homebrew library."],
  targets: ["darwin-arm64", "linux-arm64"],
  linuxX86_64: {},
  headers: ["brotli/encode.h"],
  includeDirectories: compressionHeaders("brotli"),
  prelude: "typedef struct { size_t available; void *next; } TintBrotliWindow;",
  records: ["TintBrotliWindow"],
  functions: [
    {
      name: "BrotliEncoderCreateInstance",
      parameters: { 0: "Address", 1: "Address", 2: "Address" },
    },
    { name: "BrotliEncoderDestroyInstance", parameters: { 0: "Address" } },
    { name: "BrotliEncoderSetParameter", parameters: { 0: "Address" } },
    {
      name: "BrotliEncoderCompressStream",
      parameters: {
        0: "Address",
        2: "Address",
        3: "Address",
        4: "Address",
        5: "Address",
        6: "Address",
      },
    },
    { name: "BrotliEncoderHasMoreOutput", parameters: { 0: "Address" } },
    { name: "BrotliEncoderIsFinished", parameters: { 0: "Address" } },
  ],
} satisfies BindingSpec;
