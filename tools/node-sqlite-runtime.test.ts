import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { verifyHostedFixture } from "./hosted-fixture.ts";

const typedSource = `
import { DatabaseSync } from "node:sqlite";
export function run(): number {
  const db = new DatabaseSync(":memory:");
  try {
    const input: bigint = 9007199254740993n;
    const stmt = db.prepare("SELECT ? AS value");
    stmt.setReadBigInts(true);
    return stmt.get(input)?.value === input ? 42 : 2;
  } finally { db.close(); }
}
`;
const untypedSource = stripTypeScriptTypes(typedSource);

const mixedSource = `
import sqlite, { DatabaseSync, constants } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
function expect(test, name) { if (!test) throw new Error(name); }
export function run(rejectEmptySql = true): number {
  expect(sqlite.DatabaseSync === DatabaseSync, "ESM identity");
  const db = new DatabaseSync(":memory:", { readBigInts: true });
  try {
    expect(db.isOpen && !db.isTransaction && db.location() === null, "database state");
    db.exec("CREATE TABLE t (id INTEGER, name TEXT, data BLOB); BEGIN");
    expect(db.isTransaction, "transaction begin");
    const insert = db.prepare("INSERT INTO t VALUES (?, :name, ?)");
    const change = insert.run({name:"sample"}, 9223372036854775807n, new Uint8Array([0, 255]));
    expect(change.changes === 1n, "change count");
    db.exec("COMMIT");
    const select = db.prepare("SELECT id, name, data FROM t");
    const row = select.get();
    expect(Object.getPrototypeOf(row) === null && row.id === 9223372036854775807n, "row and bigint");
    expect(row.data instanceof Uint8Array && row.data[1] === 255, "blob");
    expect(select.columns()[1].name === "name", "columns");
    select.setReturnArrays(true);
    expect(select.all()[0][1] === "sample", "arrays");
    const iterator = select.iterate();
    expect(iterator.next().value[1] === "sample" && iterator.next().done, "iterator");
    const named = db.prepare("SELECT :known AS result");
    named.setAllowUnknownNamedParameters(true);
    expect(named.get({ known:"yes", ignored:1 }).result === "yes", "named options");
    named.setAllowBareNamedParameters(false);
    expect(named.get({ ":known":"explicit" }).result === "explicit", "explicit name");
    expect(named.sourceSQL.includes("SELECT") && named.expandedSQL.includes("'explicit'"), "SQL introspection");
    expect(typeof constants.SQLITE_CHANGESET_ABORT === "number", "constants");
    if (rejectEmptySql) {
      try { db.prepare("  -- empty"); return 4; }
      catch (error) { expect(error instanceof TypeError && error.code === "ERR_INVALID_ARG_VALUE", "empty SQL"); }
    }
    try { db.prepare("SELECT ?").get(9223372036854775808n); return 5; }
    catch (error) { expect(error instanceof TypeError && error.code === "ERR_INVALID_ARG_VALUE", "binding overflow"); }
    try { db.exec("SELECT FROM"); return 2; }
    catch (error) { expect(error.code === "ERR_SQLITE_ERROR" && error.errcode === 1, "coded error"); }
  } finally { db[Symbol.dispose](); }
  expect(!db.isOpen, "disposed");
  const directory = mkdtempSync("/tmp/tint-sqlite-fixture-");
  try {
    const path = pathToFileURL(directory + "/database.sqlite");
    const file = new DatabaseSync(path, {open:false});
    expect(!file.isOpen, "deferred open");
    try { void file.isTransaction; return 3; }
    catch (error) { expect(error.code === "ERR_INVALID_STATE", "closed state"); }
    file.open();
    try {
      file.exec("CREATE TABLE persisted (name TEXT); INSERT INTO persisted VALUES ('file')");
      expect(file.location()?.endsWith("/database.sqlite"), "database URL");
    } finally { file.close(); }
    const reader = new DatabaseSync(path, {readOnly:true});
    try { expect(reader.prepare("SELECT name FROM persisted").get().name === "file", "read only file"); }
    finally { reader[Symbol.dispose](); }
  } finally { rmSync(directory, {recursive:true, force:true}); }
  return 42;
}
`;

for (const [name, source] of [
  ["typed", typedSource],
  ["untyped", untypedSource],
  ["mixed", mixedSource],
] as const)
  test("SQLite matches Node for " + name + " callers", () => {
    const result = spawnSync(
      process.env.NODE26 ?? process.execPath,
      [
        "--input-type=module",
        "-e",
        // The Node 24 bootstrap host accepts a comment-only statement.
        stripTypeScriptTypes(source) +
          '\nconsole.log(run(Number(process.versions.node.split(".")[0]) >= 26));',
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^42\s*$/);
  });

const sqlite = [
  "node:sqlite",
  "packages/native-runtime/src/node/sqlite.ts",
] as [string, string];
const resources = { managedBytes: 134217728, allocationCapacity: 1048576 };
for (const [name, source] of [
  ["typed", typedSource],
  ["untyped", untypedSource],
] as const)
  test("native SQLite binds exact integers for " + name + " callers", () => {
    verifyHostedFixture(
      source,
      "m3p4-" + name,
      [sqlite],
      [],
      [],
      [],
      resources,
    );
  });

test("native SQLite uses the ESM API", () => {
  verifyHostedFixture(
    mixedSource,
    "m3p4-node-sqlite",
    [
      sqlite,
      ["node:fs", "packages/native-runtime/src/node/fs.ts"],
      ["node:url", "packages/native-runtime/src/node/url.ts"],
    ],
    [],
    [],
    [],
    { ...resources, nodeEventLoop: true },
  );
});
