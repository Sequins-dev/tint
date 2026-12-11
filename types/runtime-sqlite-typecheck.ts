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
    void statement.stat("vmStep");
    statement.resetStats();
    statement.close();
    database.enableDefensive(true);
    database.setAuthorizer(null);
    const snapshot: Uint8Array = database.serialize();
    database.deserialize(snapshot);
    const tagStore = database.createTagStore(16);
    void tagStore.size;
    tagStore.clear();
    return database.prepare("SELECT * FROM example").get();
  } finally {
    database[Symbol.dispose]();
  }
}
