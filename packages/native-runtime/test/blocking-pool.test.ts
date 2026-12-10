import assert from "node:assert/strict";
import test from "node:test";
import {
  createNativeBlockingPool,
  defaultBlockingPoolThreads,
  maxBlockingPoolThreads,
  type NativeBlockingPoolHost,
} from "../src/blocking-pool.ts";
import type { NativeSharedMemoryHost } from "../src/shared-memory-host.ts";
import type { NativeWaiterParkingHost } from "../src/shared-waiters.ts";

// Pool construction validates its bounds before touching any host service;
// empty hosts would fail on first use, so no memory is mapped and no thread
// is started here.
const unreachable = {};
const memory = unreachable as NativeSharedMemoryHost;
const parking = unreachable as NativeWaiterParkingHost;
const threads = unreachable as NativeBlockingPoolHost;

test("the shared blocking pool uses libuv's default size within its bound", () => {
  assert.equal(defaultBlockingPoolThreads, 4);
  assert.equal(maxBlockingPoolThreads, 32);
  assert.ok(defaultBlockingPoolThreads <= maxBlockingPoolThreads);
  createNativeBlockingPool(
    memory,
    parking,
    threads,
    defaultBlockingPoolThreads,
    65536,
  );
});

test("blocking pool sizes outside the fixed thread bound are rejected", () => {
  createNativeBlockingPool(
    memory,
    parking,
    threads,
    maxBlockingPoolThreads,
    65536,
  );
  for (const size of [0, -1, 1.5, Number.NaN, maxBlockingPoolThreads + 1])
    assert.throws(
      () => createNativeBlockingPool(memory, parking, threads, size, 65536),
      RangeError,
      String(size),
    );
  assert.throws(
    () => createNativeBlockingPool(memory, parking, threads, 4, 3),
    RangeError,
  );
  assert.throws(
    () => createNativeBlockingPool(memory, parking, threads, 4, 65537),
    RangeError,
  );
});
