import assert from "node:assert";
import strict, { AssertionError } from "node:assert/strict";
import { StringDecoder } from "node:string_decoder";
import query from "node:querystring";
import util, {
  debug,
  debuglog,
  deprecate,
  diff,
  getCallSites,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  parseArgs,
  promisify,
  styleText,
  TextEncoder as NodeEncoder,
  transferableAbortController,
  transferableAbortSignal,
} from "node:util";
import utilTypes, { isMap, isProxy, isUint8Array } from "node:util/types";

declare const value: string | undefined;
assert(value);
value.toUpperCase();
strict.equal(value, "yes");
const code: "ERR_ASSERTION" = new AssertionError({ actual: "a", expected: "b" })
  .code;
const args = parseArgs({
  options: {
    count: { type: "string", multiple: true },
    quiet: { type: "boolean" },
  },
  tokens: true,
});
const count: string[] | undefined = args.values.count;
const quiet: boolean | undefined = args.values.quiet;
const asyncCount = promisify(
  (name: string, cb: (error: Error | null, count: number) => void) =>
    cb(null, name.length),
);
const pending: Promise<number> = asyncCount("items");
const encoder: TextEncoder = new NodeEncoder();
const decoded: string = new StringDecoder("base64").write(
  encoder.encode("abc"),
);
const raw: Uint8Array = query.unescapeBuffer("%ff");
const formatted: string = util.inspect(raw, {
  compact: 3,
  breakLength: 80,
  showProxy: false,
  numericSeparator: true,
});
const deprecatedFn: (n: number) => number = deprecate(
  (n: number) => n + 1,
  "old",
  "DEP0001",
);
const log = debuglog("test");
const logEnabled: boolean = log.enabled;
const logAlias = debug("test");
const errName: string = getSystemErrorName(-2);
const errMsg: string = getSystemErrorMessage(-2);
const errMap: Map<number, [string, string]> = getSystemErrorMap();
const diffOut: [-1 | 0 | 1, string][] = diff(["a", "b"], ["a", "c"]);
const callSites = getCallSites(2);
const styled: string = styleText(["bold", "red"], "hi", {
  validateStream: false,
});
const ctrl: AbortController = transferableAbortController();
const sig: AbortSignal = transferableAbortSignal(ctrl.signal);
const sharedTypes: typeof util.types = utilTypes;
declare const unknownValue: unknown;
if (isMap(unknownValue)) {
  const mapSize: number = unknownValue.size;
  void mapSize;
}
if (isUint8Array(unknownValue)) {
  const viewLength: number = unknownValue.byteLength;
  void viewLength;
}
const proxied: boolean = isProxy(unknownValue);
void [
  code,
  count,
  quiet,
  pending,
  decoded,
  formatted,
  deprecatedFn,
  logEnabled,
  logAlias,
  errName,
  errMsg,
  errMap,
  diffOut,
  callSites,
  styled,
  sig,
  args.tokens,
  sharedTypes,
  proxied,
];
// @ts-expect-error Decoders accept byte views or strings.
new StringDecoder().write(123);
// @ts-expect-error Option kinds are literal types.
parseArgs({ options: { count: { type: "number" } } });
// @ts-expect-error The callback wrapper preserves its parameter type.
asyncCount(123);
// @ts-expect-error Match requires a RegExp.
strict.match("hello", "he");
