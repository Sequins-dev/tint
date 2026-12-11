// The foreign declaration parser materializes each named Callback alias as a
// value-level registration function. Describe those values to the bootstrap
// TypeScript checker as well.
declare module "tint:c/sqlite3" {
  export function TintSqliteCallbacks_authorizer(
    callback: TintSqliteCallbacks_authorizer,
  ): number;
}
