import type { BindingSpec, FunctionSpec } from "../spec.ts";

export default {
  library: "sqlite3",
  summary: [
    "SQLite database and statement operations resolved from the selected system library.",
  ],
  targets: ["darwin-arm64", "linux-arm64"],
  linuxX86_64: {},
  headers: ["sqlite3.h"],
  prelude: `
typedef struct {
  int (*authorizer)(void *, int, const char *, const char *, const char *, const char *);
} TintSqliteCallbacks;
`,
  records: ["TintSqliteCallbacks"],
  functions: [
    "sqlite3_open_v2",
    "sqlite3_close_v2",
    "sqlite3_extended_errcode",
    "sqlite3_errmsg",
    "sqlite3_errstr",
    "sqlite3_get_autocommit",
    "sqlite3_busy_timeout",
    "sqlite3_exec",
    "sqlite3_prepare_v2",
    "sqlite3_finalize",
    "sqlite3_reset",
    "sqlite3_clear_bindings",
    "sqlite3_step",
    "sqlite3_bind_parameter_count",
    "sqlite3_bind_parameter_name",
    "sqlite3_bind_null",
    "sqlite3_bind_double",
    "sqlite3_bind_text",
    "sqlite3_bind_blob",
    "sqlite3_bind_zeroblob",
    "sqlite3_column_count",
    "sqlite3_column_name",
    "sqlite3_column_type",
    "sqlite3_column_double",
    "sqlite3_column_text",
    "sqlite3_column_blob",
    "sqlite3_column_bytes",
    "sqlite3_column_database_name",
    "sqlite3_column_table_name",
    "sqlite3_column_origin_name",
    "sqlite3_column_decltype",
    "sqlite3_db_filename",
    "sqlite3_sql",
    "sqlite3_expanded_sql",
    "sqlite3_free",
  ].map((name): FunctionSpec => ({
    name,
    ...(name === "sqlite3_exec" ||
    name === "sqlite3_prepare_v2" ||
    name === "sqlite3_step"
      ? { callClass: "may-callback" as const }
      : {}),
    parameters:
      name === "sqlite3_exec"
        ? { 0: "Address", 2: "Address", 3: "Address", 4: "Address" }
        : name === "sqlite3_open_v2"
          ? { 3: "Address" }
          : name === "sqlite3_prepare_v2"
            ? { 0: "Address", 4: "Address" }
            : name === "sqlite3_bind_text" || name === "sqlite3_bind_blob"
              ? { 0: "Address", 2: "Ptr", 4: "Address" }
              : name === "sqlite3_errstr"
                ? {}
                : { 0: "Address" },
  })),

  availability: [
    "sqlite3_column_database_name",
    "sqlite3_column_origin_name",
    "sqlite3_column_table_name",
  ].map((functionName) => ({
    name: "has_" + functionName,
    function: functionName,
  })),
} satisfies BindingSpec;
