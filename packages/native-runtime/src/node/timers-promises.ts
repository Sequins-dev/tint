import { abortError, invalidArgument } from "./coded-errors.ts";
import { addAbortListener } from "./events.ts";
import { schedulingFunction } from "./scheduling.ts";

const startTimeout = globalThis.setTimeout;
const stopTimeout = globalThis.clearTimeout;
const startInterval = globalThis.setInterval;
const stopInterval = globalThis.clearInterval;
const startImmediate = schedulingFunction("setImmediate");
const stopImmediate = schedulingFunction("clearImmediate");

export interface TimerOptions {
  readonly signal?: AbortSignal;
  readonly ref?: boolean;
}
interface ValidatedOptions {
  readonly signal: AbortSignal | undefined;
  readonly ref: boolean | undefined;
}

function optionsFor(
  delay: number | undefined,
  options: TimerOptions,
): ValidatedOptions {
  if (delay !== undefined && typeof delay !== "number")
    throw invalidArgument("delay", "of type number", delay);
  if (options === null || typeof options !== "object" || Array.isArray(options))
    throw invalidArgument("options", "of type object", options);
  const { signal, ref } = options;
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw invalidArgument(
      "options.signal",
      "an instance of AbortSignal",
      signal,
    );
  if (ref !== undefined && typeof ref !== "boolean")
    throw invalidArgument("options.ref", "of type boolean", ref);
  if (signal?.aborted === true) throw abortError(signal.reason);
  return { signal, ref };
}

function wait<T>(
  value: T,
  options: ValidatedOptions,
  start: (ready: () => void) => () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let remove: (() => void) | undefined;
    const cancel = start((): void => {
      remove?.();
      resolve(value);
    });
    const signal = options.signal;
    if (signal !== undefined) {
      const subscription = addAbortListener(signal, (): void => {
        cancel();
        remove?.();
        reject(abortError(signal.reason));
      });
      remove = (): void => subscription[Symbol.dispose]?.();
    }
  });
}

async function setTimeoutFallback<T = void>(
  delay?: number,
  value?: T,
  options: TimerOptions = {},
): Promise<T | undefined> {
  const validated = optionsFor(delay, options);
  return wait(value, validated, (ready) => {
    const handle = startTimeout(ready, delay);
    if (validated.ref === false) handle.unref();
    return (): void => stopTimeout(handle);
  });
}

async function setImmediateFallback<T = void>(
  value?: T,
  options: TimerOptions = {},
): Promise<T | undefined> {
  const validated = optionsFor(undefined, options);
  return wait(value, validated, (ready) => {
    const stop = stopImmediate;
    if (typeof startImmediate !== "function" || typeof stop !== "function")
      throw new Error("Immediate scheduling is unavailable");
    const handle: unknown = startImmediate(ready);
    if (
      validated.ref === false &&
      typeof handle === "object" &&
      handle !== null
    ) {
      const unref: unknown = Reflect.get(handle, "unref");
      if (typeof unref === "function") Reflect.apply(unref, handle, []);
    }
    return (): void => {
      stop(handle);
    };
  });
}

const promisifyCustom = Symbol.for("nodejs.util.promisify.custom");
const installedTimeout: unknown = Reflect.get(startTimeout, promisifyCustom);
const installedImmediate: unknown =
  typeof startImmediate === "function"
    ? Reflect.get(startImmediate, promisifyCustom)
    : undefined;

export const setTimeout =
  typeof installedTimeout === "function"
    ? installedTimeout
    : setTimeoutFallback;

export const setImmediate =
  typeof installedImmediate === "function"
    ? installedImmediate
    : setImmediateFallback;

export async function* setInterval<T = void>(
  delay?: number,
  value?: T,
  options: TimerOptions = {},
): AsyncIterableIterator<T | undefined> {
  const { signal, ref } = optionsFor(delay, options);
  let queued = 0;
  let wake: (() => void) | undefined = undefined;
  const handle = startInterval((): void => {
    queued++;
    wake?.();
  }, delay);
  if (ref === false) handle.unref();
  const abort =
    signal === undefined
      ? undefined
      : addAbortListener(signal, (): void => {
          stopInterval(handle);
          wake?.();
        });
  try {
    while (signal?.aborted !== true) {
      if (queued === 0)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      wake = undefined;
      while (queued > 0) {
        queued--;
        yield value;
      }
    }
    throw abortError(signal.reason);
  } finally {
    stopInterval(handle);
    abort?.[Symbol.dispose]?.();
  }
}

export const scheduler = {
  async wait(delay?: number, options?: TimerOptions): Promise<void> {
    await Reflect.apply(setTimeout, undefined, [delay, undefined, options]);
  },
  async yield(): Promise<void> {
    await Reflect.apply(setImmediate, undefined, []);
  },
};
export default { setTimeout, setImmediate, setInterval, scheduler };
