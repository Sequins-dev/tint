import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { prepareHostedFixture } from "./hosted-fixture.ts";
import {
  parseFixtureModule,
  runNativeSuiteCase,
} from "./native-suite-runner.ts";

const runtime = "packages/native-runtime/src/node/";

const sqliteSurfaceFixtureSource = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync, StatementSync, constants } from "node:sqlite";

function catchError(fn: () => unknown): {
  threw: boolean;
  name?: string;
  code?: string;
  message?: string;
  errcode?: number;
} {
  try {
    fn();
    return { threw: false };
  } catch (error) {
    const e = error as {
      name?: string;
      code?: string;
      message?: string;
      errcode?: number;
    };
    return {
      threw: true,
      name: e.name,
      code: e.code,
      message: e.message,
      errcode: e.errcode,
    };
  }
}

export function run(node26: boolean = true, isNative: boolean = true): number {
  const dir = mkdtempSync("/tmp/tint-sqlite-surface-");
  try {
    // 1. URI filenames: ?mode=memory, ?mode=ro (URL and file: string), scheme & NUL validation
    {
      const memFile = dir + "/mem-url.db";
      const memUrl = new URL(pathToFileURL(memFile).href + "?mode=memory");
      const db = new DatabaseSync(memUrl);
      if (db.location() !== null) return 101;
      db.close();
      if (existsSync(memFile)) return 102;

      const memStrFile = dir + "/mem-str.db";
      const dbStr = new DatabaseSync("file:" + memStrFile + "?mode=memory");
      if (dbStr.location() !== null) return 103;
      dbStr.close();
      if (existsSync(memStrFile)) return 104;

      const roFile = dir + "/readonly.db";
      const seed = new DatabaseSync(roFile);
      seed.exec("CREATE TABLE items (x INTEGER); INSERT INTO items VALUES (7)");
      seed.close();

      const roUrlDb = new DatabaseSync(
        new URL(pathToFileURL(roFile).href + "?mode=ro"),
      );
      if ((roUrlDb.prepare("SELECT x FROM items").get() as { x: number }).x !== 7)
        return 105;
      const writeUrlErr = catchError(() =>
        roUrlDb.exec("INSERT INTO items VALUES (8)"),
      );
      roUrlDb.close();
      if (
        !writeUrlErr.threw ||
        writeUrlErr.code !== "ERR_SQLITE_ERROR" ||
        writeUrlErr.errcode !== 8
      )
        return 106;

      const roStrDb = new DatabaseSync("file:" + roFile + "?mode=ro");
      if ((roStrDb.prepare("SELECT x FROM items").get() as { x: number }).x !== 7)
        return 107;
      const writeStrErr = catchError(() =>
        roStrDb.exec("INSERT INTO items VALUES (9)"),
      );
      roStrDb.close();
      if (
        !writeStrErr.threw ||
        writeStrErr.code !== "ERR_SQLITE_ERROR" ||
        writeStrErr.errcode !== 8
      )
        return 108;

      const badScheme = catchError(
        () => new DatabaseSync(new URL("http://example.com/a.db")),
      );
      if (
        !badScheme.threw ||
        badScheme.name !== "TypeError" ||
        badScheme.code !== "ERR_INVALID_URL_SCHEME"
      )
        return 109;

      const expectedPathMsg =
        'The "path" argument must be a string, Uint8Array, or URL without null bytes.';
      for (const badPath of [
        "a\\0b",
        new Uint8Array([97, 0, 98]),
        123 as unknown as string,
      ]) {
        const err = catchError(() => new DatabaseSync(badPath));
        if (
          !err.threw ||
          err.name !== "TypeError" ||
          err.code !== "ERR_INVALID_ARG_TYPE" ||
          err.message !== expectedPathMsg
        )
          return 110;
      }
    }

    // 2. Error-shape parity & columns() null prototype
    {
      const noNew = catchError(() =>
        (DatabaseSync as unknown as (p: string) => unknown)(":memory:"),
      );
      if (
        !noNew.threw ||
        noNew.name !== "TypeError" ||
        noNew.code !== "ERR_CONSTRUCT_CALL_REQUIRED" ||
        noNew.message !== "Cannot call constructor without \`new\`"
      )
        return 201;

      const db = new DatabaseSync(":memory:");
      const bind1 = catchError(() =>
        db.prepare("SELECT ?").get(Symbol("x") as unknown as string),
      );
      if (
        !bind1.threw ||
        bind1.name !== "TypeError" ||
        bind1.code !== "ERR_INVALID_ARG_TYPE" ||
        bind1.message !== "Provided value cannot be bound to SQLite parameter 1."
      )
        return 202;

      const bind2 = catchError(() =>
        db.prepare("SELECT ?, ?").get(1, Symbol("y") as unknown as string),
      );
      if (
        !bind2.threw ||
        bind2.name !== "TypeError" ||
        bind2.code !== "ERR_INVALID_ARG_TYPE" ||
        bind2.message !== "Provided value cannot be bound to SQLite parameter 2."
      )
        return 203;

      const cols = db.prepare("SELECT 1 AS a").columns();
      if (cols.length !== 1) return 204;
      if (Object.getPrototypeOf(cols[0]) !== null) return 205;
      const keys = Object.keys(cols[0] as object).join(",");
      if (keys !== "column,database,name,table,type") return 206;
      if (cols[0]?.name !== "a") return 207;
      db.close();
    }

    // 3. StatementSync prototype hygiene, close(), [Symbol.dispose](), stat(), resetStats()
    {
      if ("disposeStatement" in StatementSync.prototype) return 301;
      if (node26) {
        if (!(Symbol.dispose in StatementSync.prototype)) return 302;
        if (typeof StatementSync.prototype.close !== "function") return 303;
        if (typeof StatementSync.prototype.stat !== "function") return 304;
        if (typeof StatementSync.prototype.resetStats !== "function") return 305;

        const db = new DatabaseSync(":memory:");
        db.exec(
          "CREATE TABLE nums (n INTEGER); INSERT INTO nums VALUES (3), (1), (2)",
        );

        let escapedStmt: StatementSync;
        {
          using stmt = db.prepare("SELECT n FROM nums ORDER BY n DESC");
          escapedStmt = stmt;
          const rows = stmt.all();
          if (rows.length !== 3) return 306;
          if (stmt.stat("vmStep") <= 0) return 307;
          if (typeof stmt.stat("fullscanStep") !== "number") return 308;
          if (typeof stmt.stat("sort") !== "number") return 309;
          if (typeof stmt.stat("run") !== "number") return 310;
          if (typeof stmt.stat("memused") !== "number") return 311;

          const badCounterType = catchError(() =>
            stmt.stat(123 as unknown as string),
          );
          if (
            !badCounterType.threw ||
            badCounterType.code !== "ERR_INVALID_ARG_TYPE"
          )
            return 312;

          const badCounterName = catchError(() => stmt.stat("notAStat"));
          if (
            !badCounterName.threw ||
            badCounterName.code !== "ERR_INVALID_ARG_VALUE"
          )
            return 313;

          stmt.resetStats();
          if (stmt.stat("vmStep") !== 0) return 314;
        }
        // Statement was disposed at block exit.
        const afterDispose = catchError(() => escapedStmt.get());
        if (
          !afterDispose.threw ||
          afterDispose.code !== "ERR_INVALID_STATE" ||
          afterDispose.message !== "statement has been finalized"
        )
          return 315;

        // Idempotent Symbol.dispose after close, non-idempotent close().
        const st2 = db.prepare("SELECT 1 AS v");
        st2.close();
        const secondClose = catchError(() => st2.close());
        if (
          !secondClose.threw ||
          secondClose.code !== "ERR_INVALID_STATE" ||
          secondClose.message !== "statement has been finalized"
        )
          return 316;
        st2[Symbol.dispose](); // Must not throw.

        for (const fn of [
          () => st2.get(),
          () => st2.all(),
          () => st2.run(),
          () => st2.iterate(),
          () => st2.columns(),
          () => st2.expandedSQL,
          () => st2.sourceSQL,
          () => st2.setReadBigInts(true),
          () => st2.stat("vmStep"),
          () => st2.resetStats(),
        ]) {
          const err = catchError(fn);
          if (
            !err.threw ||
            err.code !== "ERR_INVALID_STATE" ||
            err.message !== "statement has been finalized"
          )
            return 317;
        }
        db.close();
      }
    }

    // 4. enableDefensive, setAuthorizer, serialize/deserialize, createTagStore, createModule
    {
      const db = new DatabaseSync(":memory:");
      db.exec("CREATE TABLE t (id INTEGER, name TEXT)");

      // enableDefensive
      const badDef = catchError(() =>
        db.enableDefensive(123 as unknown as boolean),
      );
      if (!badDef.threw || badDef.code !== "ERR_INVALID_ARG_TYPE") return 401;
      db.enableDefensive(false);
      db.enableDefensive(true);

      // setAuthorizer
      const badAuth = catchError(() =>
        db.setAuthorizer(123 as unknown as null),
      );
      if (!badAuth.threw || badAuth.code !== "ERR_INVALID_ARG_TYPE") return 402;

      const seenActions: number[] = [];
      db.setAuthorizer((action, _a1, _a2, _a3, _a4) => {
        seenActions.push(action);
        if (action === constants.SQLITE_CREATE_TABLE)
          return constants.SQLITE_DENY;
        return constants.SQLITE_OK;
      });
      const denied = catchError(() => db.exec("CREATE TABLE blocked (a INT)"));
      if (
        !denied.threw ||
        denied.code !== "ERR_SQLITE_ERROR" ||
        denied.errcode !== 23
      )
        return 403;
      if (!seenActions.includes(constants.SQLITE_CREATE_TABLE!)) return 404;

      // Authorizer returning invalid types / out-of-range / throwing
      db.setAuthorizer(() => "bad" as unknown as number);
      const badRetType = catchError(() => db.exec("SELECT 1"));
      if (!badRetType.threw || badRetType.name !== "TypeError") return 405;

      db.setAuthorizer(() => 99);
      const badRetRange = catchError(() => db.exec("SELECT 1"));
      if (!badRetRange.threw || badRetRange.name !== "RangeError") return 406;

      db.setAuthorizer(() => {
        throw new Error("auth-boom");
      });
      const authThrow = catchError(() => db.exec("SELECT 1"));
      if (!authThrow.threw || authThrow.message !== "auth-boom") return 407;

      // Authorizer IGNORE on READ masks column with null
      db.setAuthorizer(null);
      db.exec("INSERT INTO t VALUES (1, 'secret')");
      db.setAuthorizer((action) =>
        action === constants.SQLITE_READ
          ? constants.SQLITE_IGNORE!
          : constants.SQLITE_OK!,
      );
      const masked = db.prepare("SELECT name FROM t").get() as {
        name: string | null;
      };
      if (masked.name !== null) return 408;

      // Clearing authorizer allows CREATE TABLE again
      db.setAuthorizer(null);
      db.exec("CREATE TABLE allowed (a INT)");

      // serialize / deserialize (Node 26+ and native)
      if (node26) {
        const snapshot = db.serialize();
        if (!(snapshot instanceof Uint8Array) || snapshot.byteLength === 0)
          return 409;
        const badSchema = catchError(() => db.serialize("nonexistent"));
        if (!badSchema.threw || badSchema.code !== "ERR_SQLITE_ERROR")
          return 410;

        const restored = new DatabaseSync(":memory:");
        const badBuf = catchError(() =>
          restored.deserialize(snapshot.buffer as unknown as Uint8Array),
        );
        if (!badBuf.threw || badBuf.code !== "ERR_INVALID_ARG_TYPE") return 411;
        const emptyBuf = catchError(() =>
          restored.deserialize(new Uint8Array(0)),
        );
        if (!emptyBuf.threw || emptyBuf.code !== "ERR_INVALID_ARG_VALUE")
          return 412;

        restored.deserialize(snapshot);
        const row = restored.prepare("SELECT id, name FROM t").get() as {
          id: number;
          name: string;
        };
        if (row.id !== 1 || row.name !== "secret") return 413;
        // Restored DB remains writable
        restored.exec("INSERT INTO t VALUES (2, 'added')");
        if (restored.prepare("SELECT id FROM t ORDER BY id").all().length !== 2)
          return 414;
        restored.close();
      }

      // createTagStore
      const tagSize = (s: { size: unknown }): number =>
        typeof s.size === "function"
          ? (s.size as () => number)()
          : (s.size as number);
      const store = db.createTagStore();
      if (node26 && typeof store.size !== "number") return 415;
      if (store.capacity !== 1000 || tagSize(store) !== 0 || store.db !== db)
        return 415;
      store.run\`INSERT INTO t VALUES (\${2}, \${"two"})\`;
      if (tagSize(store) !== 1) return 416;
      const got = store.get\`SELECT name FROM t WHERE id = \${2}\` as {
        name: string;
      };
      if (got.name !== "two") return 417;
      const allRows = store.all\`SELECT id FROM t ORDER BY id\`;
      if (allRows.length !== 2) return 418;
      const iterated = [...store.iterate\`SELECT id FROM t ORDER BY id\`];
      if (iterated.length !== 2) return 419;
      store.clear();
      if (tagSize(store) !== 0) return 420;

      const smallStore = db.createTagStore(2);
      if (smallStore.capacity !== 2) return 421;
      smallStore.get\`SELECT 1\`;
      smallStore.get\`SELECT 2\`;
      smallStore.get\`SELECT 3\`;
      if (tagSize(smallStore) !== 2) return 422;

      if (node26) {
        const zeroCap = catchError(() => db.createTagStore(0));
        if (!zeroCap.threw || zeroCap.code !== "ERR_OUT_OF_RANGE") return 423;
        const strCap = catchError(() =>
          db.createTagStore("x" as unknown as number),
        );
        if (!strCap.threw || strCap.code !== "ERR_INVALID_ARG_TYPE") return 424;
      }

      if (isNative) {
        const modErr = catchError(() => db.createModule("vtab", {}));
        if (!modErr.threw || modErr.code !== "ERR_METHOD_NOT_IMPLEMENTED")
          return 425;
      }

      db.close();
    }

    return 42;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
`;

const nativeEntrySource = `
import process from "node:process";
import console from "node:console";
import { run } from "./surface.ts";

try {
  const code = run(true, true);
  if (code !== 42) console.error("FAILED_STEP:", code);
  process.exitCode = code === 42 ? 42 : 99;
} catch (error) {
  console.error("UNCAUGHT:", error);
  process.exitCode = 98;
}
`;

const nodeMajor = Number(process.versions.node.split(".")[0]);

test("SQLite URI paths, StatementSync lifecycle, and DatabaseSync surface match Node", async () => {
  const js = stripTypeScriptTypes(sqliteSurfaceFixtureSource);
  const fixture = (await import(
    "data:text/javascript," + encodeURIComponent(js)
  )) as { run(node26: boolean, isNative: boolean): number };
  assert.equal(fixture.run(nodeMajor >= 26, false), 42);
});

test("SQLite URI paths, StatementSync lifecycle, and DatabaseSync surface run natively under LLDB", () => {
  const binary = prepareHostedFixture(
    nativeEntrySource,
    "node-sqlite-surface",
    [
      ["node:process", runtime + "process.ts"],
      ["node:console", runtime + "console.ts"],
      ["./surface.ts", "fixture:node-sqlite-surface"],
    ],
    [
      parseFixtureModule(
        "fixture:node-sqlite-surface",
        sqliteSurfaceFixtureSource,
        [
          ["node:fs", runtime + "fs.ts"],
          ["node:url", runtime + "url.ts"],
          ["node:sqlite", runtime + "sqlite.ts"],
        ],
      ),
    ],
    [],
    [],
    {
      nodeEventLoop: true,
      managedBytes: 134217728,
      allocationCapacity: 2097152,
    },
  );
  runNativeSuiteCase(binary, [], {
    expectedStatus: 42,
    cleanup: true,
    runs: 1,
  });
});
