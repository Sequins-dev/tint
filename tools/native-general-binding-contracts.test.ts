// Annotated parameters and locals of general-path functions live in frame
// slots. Each one still throws a TypeError for a value outside its type,
// whether it arrives as an argument, a default, an initializer or a later
// write. The native image runs under LLDB through the shared
// `general-realm-suite` binary.
import test from "node:test";
import { runGeneralRealmSuiteCase } from "./native-general-suite.ts";

test("annotated bindings reject values outside their types", async () => {
  await runGeneralRealmSuiteCase("binding-contracts");
});
