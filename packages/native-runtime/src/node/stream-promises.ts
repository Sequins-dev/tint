import {
  promises,
  type FinishedOptions,
  type Readable,
  type Writable,
} from "./stream.ts";

export function finished(
  stream: Readable | Writable,
  options: FinishedOptions = {},
): Promise<void> {
  return promises.finished(stream, options);
}
export function pipeline(...args: unknown[]): Promise<unknown> {
  return promises.pipeline(...args);
}
export default { finished, pipeline };
