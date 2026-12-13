import { invalidArgument } from "./coded-errors.ts";

const dispose = Symbol.dispose;
const abortSubscription = Symbol.for("tint.web.subscribeAbort");

export type AbortSubscription = Record<symbol, () => void>;

export function addAbortListener(
  signal: AbortSignal,
  listener: (event?: Event) => unknown,
): AbortSubscription {
  if (signal === undefined || !(signal instanceof AbortSignal))
    throw invalidArgument("signal", "an instance of AbortSignal", signal);
  if (typeof listener !== "function")
    throw invalidArgument("listener", "of type function", listener);
  const subscribe: unknown = Reflect.get(signal, abortSubscription);
  if (typeof subscribe !== "function")
    throw invalidArgument("signal", "an instance of AbortSignal", signal);
  const remove: unknown = Reflect.apply(subscribe, signal, [listener]);
  return {
    [dispose](): void {
      if (typeof remove === "function") remove();
    },
  };
}
