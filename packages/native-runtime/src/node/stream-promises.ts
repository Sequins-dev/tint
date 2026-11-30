import {
  Readable,
  Writable,
  finished as observe,
  Transform,
  pipelineStages,
  type FinishedOptions,
  type PipelineOptions,
} from "./stream.ts";
import { invalidArgument } from "./coded-errors.ts";

export function finished(
  stream: Readable | Writable,
  options: FinishedOptions = {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    observe(stream, options, (error): void => {
      if (error !== undefined && error !== null) reject(error);
      else resolve();
    });
  });
}
export function pipeline(
  source: Readable | Iterable<unknown> | AsyncIterable<unknown>,
  ...stages: unknown[]
): Promise<void> {
  const last = stages[stages.length - 1];
  try {
    let options: PipelineOptions | undefined;
    if (!(last instanceof Writable) && !(last instanceof Transform)) {
      stages.pop();
      if (last !== undefined) {
        if (typeof last !== "object" || last === null)
          throw invalidArgument("options", "an object", last);
        const signal: unknown = Reflect.get(last, "signal");
        const end: unknown = Reflect.get(last, "end");
        if (signal !== undefined && !(signal instanceof AbortSignal))
          throw invalidArgument(
            "options.signal",
            "an instance of AbortSignal",
            signal,
          );
        options = {
          ...(signal === undefined ? {} : { signal }),
          end: end !== false,
        };
      }
    }
    return pipelineStages(source, stages, options).completion;
  } catch (error) {
    return Promise.reject(error);
  }
}
export default { finished, pipeline };
