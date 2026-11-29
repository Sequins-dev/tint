declare module "node:sqlite" {
  export interface DatabaseOptions {
    open?: boolean;
    readOnly?: boolean;
    enableForeignKeyConstraints?: boolean;
    enableDoubleQuotedStringLiterals?: boolean;
    allowExtension?: boolean;
    timeout?: number;
    defensive?: boolean;
    readBigInts?: boolean;
    returnArrays?: boolean;
    allowBareNamedParameters?: boolean;
    allowUnknownNamedParameters?: boolean;
  }

  export type SQLInputValue =
    | null
    | undefined
    | number
    | bigint
    | boolean
    | string
    | ArrayBuffer
    | ArrayBufferView;
  export type SQLOutputValue = null | number | bigint | string | Uint8Array;
  export type SQLiteRow = Record<string, SQLOutputValue> | SQLOutputValue[];
  export interface StatementColumnMetadata {
    name: string;
    column: string | null;
    database: string | null;
    table: string | null;
    type: string | null;
  }
  export interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  export class StatementSync {
    private constructor();
    readonly expandedSQL: string;
    readonly sourceSQL: string;
    setAllowBareNamedParameters(enabled: boolean): void;
    setAllowUnknownNamedParameters(enabled: boolean): void;
    setReadBigInts(enabled: boolean): void;
    setReturnArrays(enabled: boolean): void;
    columns(): StatementColumnMetadata[];
    all(...anonymousParameters: SQLInputValue[]): SQLiteRow[];
    all(
      namedParameters: Record<string, SQLInputValue>,
      ...anonymousParameters: SQLInputValue[]
    ): SQLiteRow[];
    get(...anonymousParameters: SQLInputValue[]): SQLiteRow | undefined;
    get(
      namedParameters: Record<string, SQLInputValue>,
      ...anonymousParameters: SQLInputValue[]
    ): SQLiteRow | undefined;
    iterate(
      ...anonymousParameters: SQLInputValue[]
    ): IterableIterator<SQLiteRow>;
    iterate(
      namedParameters: Record<string, SQLInputValue>,
      ...anonymousParameters: SQLInputValue[]
    ): IterableIterator<SQLiteRow>;
    run(...anonymousParameters: SQLInputValue[]): StatementResultingChanges;
    run(
      namedParameters: Record<string, SQLInputValue>,
      ...anonymousParameters: SQLInputValue[]
    ): StatementResultingChanges;
  }

  export class DatabaseSync {
    constructor(path: string | URL | Uint8Array, options?: DatabaseOptions);
    readonly isOpen: boolean;
    readonly isTransaction: boolean;
    open(): void;
    close(): void;
    location(dbName?: string): string | null;
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    loadExtension(path: string): void;
    enableLoadExtension(enabled: boolean): void;
    [Symbol.dispose](): void;
  }

  export interface SQLiteError extends Error {
    code: "ERR_SQLITE_ERROR";
    errcode: number;
    errstr: string;
  }

  export const constants: Readonly<Record<`SQLITE_${string}`, number>>;
  const sqlite: Omit<typeof import("node:sqlite"), "default">;
  export default sqlite;
}
