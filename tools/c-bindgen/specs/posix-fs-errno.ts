import type { BindingSpec } from "../spec.ts";

/** A nullable POSIX return leaves errno in libc's thread-local slot. */
export default {
  library: "posix-fs-errno",
  summary: [
    "Thread-local errno access for null returns.",
    "The Darwin and glibc accessors have distinct symbols.",
  ],
  targets: ["darwin-arm64", "linux-arm64"],
  linuxX86_64: {},
  headers: ["errno.h"],
  prelude: `
extern int *__error(void);
extern int *__errno_location(void);
`,
  functions: ["__error", "__errno_location"],
  availability: [
    { name: "hasDarwinErrno", function: "__error" },
    { name: "hasLinuxErrno", function: "__errno_location" },
  ],
  optional: true,
} satisfies BindingSpec;
