import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computeCiCacheKeys,
  defaultCiTargets,
  verifyCompilerAttestation,
  verifyUnitHostAttestation,
  writeCompilerAttestation,
  writeUnitHostAttestation,
} from "./gate/ci-cache-keys.ts";

function mutate(path: string): Map<string, Uint8Array> {
  const original = readFileSync(path);
  const edited = Buffer.concat([original, Buffer.from("\n// 1-byte-edit\n")]);
  return new Map([[path, new Uint8Array(edited)]]);
}

const baseline = computeCiCacheKeys({ test262Sha: "test-pinned-sha" });

test("computeCiCacheKeys is deterministic and distinct per target", () => {
  const second = computeCiCacheKeys({ test262Sha: "test-pinned-sha" });
  assert.deepEqual(second, baseline);
  const mac = baseline.targets["macos-arm64"]!;
  const x64 = baseline.targets["linux-x86-64"]!;
  const arm = baseline.targets["linux-arm64"]!;
  for (const entry of [mac, x64, arm]) {
    assert.match(entry.compilerSha256, /^[a-f0-9]{64}$/);
    assert.match(entry.test262HostSha256, /^[a-f0-9]{64}$/);
    assert.match(entry.fixtureCacheSha256, /^[a-f0-9]{64}$/);
    assert.ok(entry.compilerModuleCount > 350);
    assert.ok(entry.test262HostModuleCount > 700);
  }
  assert.notEqual(mac.compilerSha256, x64.compilerSha256);
  assert.notEqual(mac.compilerSha256, arm.compilerSha256);
  assert.notEqual(x64.compilerSha256, arm.compilerSha256);
});

test("1-byte edit to any compiler, codegen, ir, lower-cli, or bootstrap file invalidates compilerSha256", () => {
  const compilerFiles = [
    "packages/compiler/src/cli.ts",
    "packages/codegen/src/aarch64/isa.ts",
    "packages/ir/src/storage/bytes.ts",
    "packages/js-engine/src/lower-cli.ts",
    "packages/native-runtime/src/node/errors.ts",
    "tools/bootstrap-compiler.ts",
    "tools/gate/jobs.sh",
  ];
  const singleTarget = [defaultCiTargets[0]!];
  for (const file of compilerFiles) {
    const updated = computeCiCacheKeys({
      targets: singleTarget,
      test262Sha: "test-pinned-sha",
      fileOverrides: mutate(file),
    });
    const id = singleTarget[0]!.id;
    assert.notEqual(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
      `${file} must invalidate ${id} compilerSha256`,
    );
    assert.notEqual(
      updated.targets[id]!.test262HostSha256,
      baseline.targets[id]!.test262HostSha256,
      `${file} must invalidate ${id} test262HostSha256`,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
      `${file} must invalidate ${id} fixtureCacheSha256`,
    );
  }
});

test("1-byte edit to packages/native-runtime/src/node/fs.ts preserves compiler + test262-host keys but invalidates fixture-cache", () => {
  const updated = computeCiCacheKeys({
    test262Sha: "test-pinned-sha",
    fileOverrides: mutate("packages/native-runtime/src/node/fs.ts"),
  });
  for (const id of ["macos-arm64", "linux-x86-64", "linux-arm64"]) {
    assert.equal(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
      `node/fs.ts edit should preserve ${id} compilerSha256`,
    );
    assert.equal(
      updated.targets[id]!.test262HostSha256,
      baseline.targets[id]!.test262HostSha256,
      `node/fs.ts edit should preserve ${id} test262HostSha256`,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
      `node/fs.ts edit must invalidate ${id} fixtureCacheSha256`,
    );
  }
});

test("1-byte edit to packages/js-runtime/src/objects/index.ts preserves compilerSha256 but invalidates test262-host and fixture-cache", () => {
  const updated = computeCiCacheKeys({
    test262Sha: "test-pinned-sha",
    fileOverrides: mutate("packages/js-runtime/src/objects/index.ts"),
  });
  for (const id of ["macos-arm64", "linux-x86-64", "linux-arm64"]) {
    assert.equal(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
    );
    assert.notEqual(
      updated.targets[id]!.test262HostSha256,
      baseline.targets[id]!.test262HostSha256,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
    );
  }
});

test("1-byte edit to tools/test262-native-run.ts invalidates only test262HostSha256", () => {
  const singleTarget = [defaultCiTargets[0]!];
  const updated = computeCiCacheKeys({
    targets: singleTarget,
    test262Sha: "test-pinned-sha",
    fileOverrides: mutate("tools/test262-native-run.ts"),
  });
  const id = singleTarget[0]!.id;
  assert.equal(
    updated.targets[id]!.compilerSha256,
    baseline.targets[id]!.compilerSha256,
  );
  assert.notEqual(
    updated.targets[id]!.test262HostSha256,
    baseline.targets[id]!.test262HostSha256,
  );
  assert.equal(
    updated.targets[id]!.fixtureCacheSha256,
    baseline.targets[id]!.fixtureCacheSha256,
  );
});

test("1-byte edit to tools/gate/prebuild-native.ts, tools/node-crypto-conformance.ts, or nodeSourceSha256 invalidates only fixtureCacheSha256", () => {
  const singleTarget = [defaultCiTargets[0]!];
  const id = singleTarget[0]!.id;
  for (const file of [
    "tools/gate/prebuild-native.ts",
    "tools/node-crypto-conformance.ts",
  ]) {
    const updated = computeCiCacheKeys({
      targets: singleTarget,
      test262Sha: "test-pinned-sha",
      fileOverrides: mutate(file),
    });
    assert.equal(
      updated.targets[id]!.compilerSha256,
      baseline.targets[id]!.compilerSha256,
    );
    assert.equal(
      updated.targets[id]!.test262HostSha256,
      baseline.targets[id]!.test262HostSha256,
    );
    assert.notEqual(
      updated.targets[id]!.fixtureCacheSha256,
      baseline.targets[id]!.fixtureCacheSha256,
    );
  }
  const updatedTarball = computeCiCacheKeys({
    targets: singleTarget,
    test262Sha: "test-pinned-sha",
    nodeSourceSha256: "different-node-tarball-sha",
  });
  assert.equal(
    updatedTarball.targets[id]!.compilerSha256,
    baseline.targets[id]!.compilerSha256,
  );
  assert.equal(
    updatedTarball.targets[id]!.test262HostSha256,
    baseline.targets[id]!.test262HostSha256,
  );
  assert.notEqual(
    updatedTarball.targets[id]!.fixtureCacheSha256,
    baseline.targets[id]!.fixtureCacheSha256,
  );
});

test("1-byte edit to an unrelated test file preserves all three cache keys", () => {
  const updated = computeCiCacheKeys({
    test262Sha: "test-pinned-sha",
    fileOverrides: mutate("tools/node-http.test.ts"),
  });
  assert.deepEqual(updated, baseline);
});

test("compiler and unit-host attestations verify integrity and reject tampering", () => {
  const dir = mkdtempSync(join(tmpdir(), "tint-ci-attestation-"));
  try {
    const stage1 = join(dir, "stage1");
    const jsLower = join(dir, "tint-js-lower");
    const hostBin = join(dir, "deadbeef.bin");
    writeFileSync(stage1, "stage1-binary-bytes");
    writeFileSync(jsLower, "js-lower-binary-bytes");
    writeFileSync(hostBin, "unit-host-binary-bytes");

    const compilerSha = "a".repeat(64);
    const writtenCompiler = writeCompilerAttestation(
      dir,
      "darwin-aarch64",
      compilerSha,
      stage1,
      jsLower,
    );
    const verifiedCompiler = verifyCompilerAttestation(
      dir,
      "darwin-aarch64",
      compilerSha,
    );
    assert.deepEqual(verifiedCompiler, writtenCompiler);
    assert.throws(
      () => verifyCompilerAttestation(dir, "linux-aarch64", compilerSha),
      /target mismatch/,
    );
    assert.throws(
      () => verifyCompilerAttestation(dir, "darwin-aarch64", "b".repeat(64)),
      /hash mismatch/,
    );
    writeFileSync(stage1, "tampered-stage1-bytes");
    assert.throws(
      () => verifyCompilerAttestation(dir, "darwin-aarch64", compilerSha),
      /stage1 SHA-256 mismatch/,
    );

    const hostDir = mkdtempSync(join(tmpdir(), "tint-ci-host-attestation-"));
    try {
      const hostCopy = join(hostDir, "deadbeef.bin");
      writeFileSync(hostCopy, "unit-host-binary-bytes");
      const test262Sha = "c".repeat(64);
      const writtenHost = writeUnitHostAttestation(
        hostDir,
        "linux-x86_64",
        test262Sha,
        hostCopy,
      );
      const verifiedHost = verifyUnitHostAttestation(
        hostDir,
        "linux-x86_64",
        test262Sha,
      );
      assert.deepEqual(verifiedHost, writtenHost);
      writeFileSync(hostCopy, "tampered-unit-host");
      assert.throws(
        () => verifyUnitHostAttestation(hostDir, "linux-x86_64", test262Sha),
        /unit-host SHA-256 mismatch/,
      );
    } finally {
      rmSync(hostDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
