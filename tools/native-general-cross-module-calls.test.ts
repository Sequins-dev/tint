// A call between modules runs the callee's native entry in the callee's own
// execution context and restores the caller's on normal and abrupt completion.
// Node computes the expected observations from the same sources; the native
// image runs under LLDB through the shared `general-realm-suite` binary.
import test from "node:test";
import { runGeneralRealmSuiteCase } from "./native-general-suite.ts";

test("calls between modules enter the callee's context and restore the caller's", async () => {
  await runGeneralRealmSuiteCase("cross-module-calls");
});
