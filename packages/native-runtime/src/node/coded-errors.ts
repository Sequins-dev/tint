/** Node errors retain the standard error prototype and an enumerable code. */
export type NodeErrorCode =
  | "ABORT_ERR"
  | "ERR_AMBIGUOUS_ARGUMENT"
  | "ERR_ASYNC_CALLBACK"
  | "ERR_INVALID_ARG_TYPE"
  | "ERR_INVALID_ARG_VALUE"
  | "ERR_INVALID_HTTP_TOKEN"
  | "ERR_INVALID_CHAR"
  | "ERR_HTTP_INVALID_HEADER_VALUE"
  | "ERR_HTTP2_INVALID_PSEUDOHEADER"
  | "ERR_HTTP2_INVALID_CONNECTION_HEADERS"
  | "ERR_HTTP2_HEADERS_SENT"
  | "ERR_HTTP2_STREAM_ERROR"
  | "ERR_HTTP2_ERROR"
  | "ERR_HTTP2_INVALID_SESSION"
  | "ERR_HTTP_HEADERS_SENT"
  | "ERR_HTTP_INVALID_STATUS_CODE"
  | "ERR_HTTP_CONTENT_LENGTH_MISMATCH"
  | "ERR_UNESCAPED_CHARACTERS"
  | "ERR_INVALID_PROTOCOL"
  | "ERR_INVALID_RETURN_VALUE"
  | "ERR_INVALID_RETURN_PROPERTY_VALUE"
  | "ERR_MODULE_NOT_FOUND"
  | "MODULE_NOT_FOUND"
  | "ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET"
  | "ERR_IPC_CHANNEL_CLOSED"
  | "ERR_UNKNOWN_MODULE_FORMAT"
  | "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED"
  | "ERR_UNKNOWN_ENCODING"
  | "ERR_UNKNOWN_SIGNAL"
  | "ERR_PARSE_ARGS_UNKNOWN_OPTION"
  | "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL"
  | "ERR_PARSE_ARGS_INVALID_OPTION_VALUE"
  | "ERR_FALSY_VALUE_REJECTION"
  | "ERR_INVALID_FILE_URL_HOST"
  | "ERR_INVALID_FILE_URL_PATH"
  | "ERR_INVALID_URL_SCHEME"
  | "ERR_MISSING_ARGS"
  | "ERR_OUT_OF_RANGE"
  | "ERR_METHOD_NOT_IMPLEMENTED"
  | "ERR_MULTIPLE_CALLBACK"
  | "ERR_STREAM_ALREADY_FINISHED"
  | "ERR_STREAM_DESTROYED"
  | "ERR_STREAM_NULL_VALUES"
  | "ERR_STREAM_PREMATURE_CLOSE"
  | "ERR_STREAM_PUSH_AFTER_EOF"
  | "ERR_STREAM_UNSHIFT_AFTER_END_EVENT"
  | "ERR_STREAM_WRITE_AFTER_END"
  | "ERR_UNHANDLED_ERROR"
  | "ERR_DIR_CLOSED"
  | "ERR_USE_AFTER_CLOSE"
  | "ERR_INVALID_STATE"
  | "ERR_SQLITE_ERROR"
  | "ERR_CRYPTO_INVALID_STATE"
  | "ERR_CRYPTO_INVALID_AUTH_TAG"
  | "ERR_CRYPTO_UNSUPPORTED_OPERATION"
  | "ERR_FS_EISDIR"
  | "ERR_FS_CP_EINVAL"
  | "ERR_FS_CP_EEXIST"
  | "ERR_FS_CP_DIR_TO_NON_DIR"
  | "ERR_FS_CP_NON_DIR_TO_DIR"
  | "ERR_FS_CP_FIFO_PIPE"
  | "ERR_FS_CP_SOCKET"
  | "ERR_FS_CP_UNKNOWN"
  | "ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY"
  | "ERR_TEST_FAILURE"
  | "ERR_INVALID_ASYNC_ID"
  | "ERR_ILLEGAL_CONSTRUCTOR"
  | "ERR_PERFORMANCE_INVALID_TIMESTAMP"
  | "ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS"
  | "ERR_BROTLI_INVALID_PARAM"
  | "ERR_ZSTD_INVALID_PARAM"
  | "ERR_ZLIB_INITIALIZATION_FAILED"
  | "ERR_TRAILING_JUNK_AFTER_STREAM_END";

export function codedError<Failure extends Error, Code extends NodeErrorCode>(
  error: Failure,
  code: Code,
): Failure & { code: Code } {
  return Object.assign(error, { code });
}

function formatStringSpecificType(value: string): string {
  const truncated = value.length > 28 ? value.slice(0, 25) + "..." : value;
  if (truncated.includes("'")) {
    return "type string (" + JSON.stringify(truncated) + ")";
  }
  return "type string ('" + truncated + "')";
}

function hasEnumerableOwnKeys(value: object): boolean {
  const keys = Reflect.ownKeys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === undefined) continue;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc !== undefined && desc.enumerable === true) return true;
  }
  return false;
}

/** Format an invalid value matching Node's `determineSpecificType`. */
export function determineSpecificType(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return formatStringSpecificType(value);
  if (typeof value === "number") {
    return (
      "type number (" +
      (value === 0 && 1 / value < 0 ? "-0" : String(value)) +
      ")"
    );
  }
  if (typeof value === "boolean")
    return value ? "type boolean (true)" : "type boolean (false)";
  if (typeof value === "bigint") return "type bigint (" + String(value) + "n)";
  if (typeof value === "symbol") return "type symbol (" + String(value) + ")";
  if (typeof value === "function") {
    const name: unknown = Reflect.get(value, "name");
    return "function " + String(name);
  }
  if (typeof value === "object") {
    const ctor: unknown = Reflect.get(value, "constructor");
    if (
      ctor !== null &&
      ctor !== undefined &&
      (typeof ctor === "function" || typeof ctor === "object")
    ) {
      const ctorName: unknown = Reflect.get(ctor, "name");
      if (typeof ctorName === "string" && ctorName.length > 0) {
        return "an instance of " + ctorName;
      }
    }
    const proto: unknown = Object.getPrototypeOf(value);
    const rawTag: unknown = Reflect.get(value, Symbol.toStringTag);
    const tag =
      typeof rawTag === "string" && rawTag.length > 0 ? rawTag : undefined;
    const hasKeys = hasEnumerableOwnKeys(value);
    if (proto === null) {
      if (hasKeys) {
        return "[" + (tag ?? "Object") + ": null prototype]";
      }
      return tag !== undefined
        ? "[Object: null prototype] [" + tag + "] {}"
        : "[Object: null prototype] {}";
    }
    if (hasKeys) {
      return tag !== undefined ? "[Object [" + tag + "]]" : "[Object]";
    }
    return tag !== undefined ? "Object [" + tag + "] {}" : "{}";
  }
  return "type " + typeof value + " (" + String(value) + ")";
}

export function describeReceived(value: unknown): string {
  return determineSpecificType(value);
}

export function invalidArgument(
  name: string,
  expected: string,
  value: unknown,
) {
  return codedError(
    new TypeError(
      'The "' +
        name +
        '" argument must be ' +
        expected +
        ". Received " +
        determineSpecificType(value),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
}

export function invalidProperty(
  name: string,
  expected: string,
  value: unknown,
) {
  return codedError(
    new TypeError(
      'The "' +
        name +
        '" property must be ' +
        expected +
        ". Received " +
        determineSpecificType(value),
    ),
    "ERR_INVALID_ARG_TYPE",
  );
}

export function outOfRange(name: string, range: string, value: unknown) {
  return codedError(
    new RangeError(
      'The value of "' +
        name +
        '" is out of range. It must be ' +
        range +
        ". Received " +
        String(value),
    ),
    "ERR_OUT_OF_RANGE",
  );
}

export interface NodeSystemErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
  readonly syscall: string;
  readonly errno: number;
}

export function fsSystemError<Code extends NodeErrorCode>(
  code: Code,
  prefix: string,
  info: NodeSystemErrorInfo,
): Error {
  const full =
    prefix +
    ": " +
    info.syscall +
    " returned " +
    info.code +
    " (" +
    info.message +
    ")" +
    (info.path !== undefined ? " " + info.path : "");
  const error = new Error(full);
  error.name = "SystemError";
  return Object.assign(codedError(error, code), {
    errno: info.errno,
    syscall: info.syscall,
    path: info.path,
    info,
  });
}

export function abortError(reason: unknown) {
  const error = codedError(
    new Error("The operation was aborted", { cause: reason }),
    "ABORT_ERR",
  );
  error.name = "AbortError";
  return error;
}
