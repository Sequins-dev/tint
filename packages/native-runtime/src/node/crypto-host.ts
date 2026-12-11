import {
  createNativeBlockingPool,
  defaultBlockingPoolThreads,
  runNativeBlockingHelper,
} from "../blocking-pool.ts";
import type { ReactorEventLoop } from "../event-loop-reactor.ts";
import {
  hostedThreadEntry,
  joinNativeThread,
  startNativeThread,
} from "../intrinsics/memory.ts";
import {
  nativeSharedMemoryHost,
  nativeWaiterParkingHost,
} from "../shared-blocks.ts";
import {
  initializeCryptoJobs,
  performCryptoJob,
  type CryptoJobs,
} from "./crypto-jobs.ts";
export type { CryptoJobs } from "./crypto-jobs.ts";

export function createCryptoJobHost(events: ReactorEventLoop): CryptoJobs {
  const pool = createNativeBlockingPool(
    nativeSharedMemoryHost(),
    nativeWaiterParkingHost(),
    {
      entry: hostedThreadEntry(),
      wakeTarget: (): number => events.wakeTarget(),
      start: (entry: number, argument: number): number =>
        startNativeThread(entry, argument),
      join: (handle: number): number => joinNativeThread(handle),
    },
    defaultBlockingPoolThreads,
    65536,
  );
  return initializeCryptoJobs(events.loop, pool);
}

export function runCryptoBlockingHelper(
  address: number,
  signal: (owner: number) => void,
  performCompression?: (request: string) => string,
  performDns?: (request: string) => string,
): number {
  // A program without the compression performer never submits "z:" requests;
  // one without the resolver performer never enables lookup jobs.
  const compression =
    performCompression ??
    ((request: string): string => performCryptoJob("z:" + request));
  const dns =
    performDns ??
    ((request: string): string => {
      throw new Error("no resolver helper for " + request);
    });
  return runNativeBlockingHelper(
    nativeSharedMemoryHost(),
    nativeWaiterParkingHost(),
    address,
    (request: string): string => {
      if (request.startsWith("d:")) return dns(request.slice(2));
      if (request.startsWith("z:")) return compression(request.slice(2));
      return performCryptoJob(request);
    },
    signal,
  );
}
