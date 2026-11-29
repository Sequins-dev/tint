import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

test("compiler file adapter contract excludes broader Node modules and globals", () => {
  const configPath = fileURLToPath(
    new URL("../tsconfig.host.json", import.meta.url),
  );
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(config.error, undefined);
  const { fileNames, options, errors } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    dirname(configPath),
    undefined,
    configPath,
  );
  assert.deepEqual(errors, []);
  const probe = fileURLToPath(
    new URL("./__host_surface_probe.ts", import.meta.url),
  );
  const source = `import {readFileSync} from "node:fs";import {randomUUID} from "node:crypto";process.pid;`;
  const host = ts.createCompilerHost(options),
    getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, onError, fresh) =>
    name === probe
      ? ts.createSourceFile(name, source, version, true)
      : getSourceFile(name, version, onError, fresh);
  const program = ts.createProgram([...fileNames, probe], options, host);
  const messages = ts
    .getPreEmitDiagnostics(program)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  assert.equal(messages.length, 3, JSON.stringify(messages));
  assert.ok(
    messages.some((m) => m.includes("readFileSync")),
    JSON.stringify(messages),
  );
  assert.ok(
    messages.some((m) => m.includes("node:crypto")),
    JSON.stringify(messages),
  );
  assert.ok(
    messages.some((m) => m.includes("process")),
    JSON.stringify(messages),
  );
});
