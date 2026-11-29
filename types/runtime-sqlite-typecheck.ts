import {
  DatabaseSync,
  type StatementResultingChanges,
  type SQLiteRow,
} from "node:sqlite";

export function sqliteTypes(path: URL): SQLiteRow | undefined {
  const database = new DatabaseSync(path, { timeout: 250, readBigInts: true });
  try {
    const statement = database.prepare("INSERT INTO example VALUES (:name, ?)");
    const result: StatementResultingChanges = statement.run(
      { name: "Tint" },
      new Uint8Array([255]),
    );
    void result.changes;
    return database.prepare("SELECT * FROM example").get();
  } finally {
    database[Symbol.dispose]();
  }
}
