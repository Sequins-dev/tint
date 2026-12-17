declare module "node:cluster" {
  import type { ChildProcess, ForkOptions } from "node:child_process";
  import type { EventEmitter } from "node:events";

  export const SCHED_NONE: 1;
  export const SCHED_RR: 2;
  export let schedulingPolicy: number;
  export const isPrimary: boolean;
  export const isMaster: boolean;
  export const isWorker: boolean;

  export interface ClusterSettings {
    execArgv?: string[];
    exec?: string;
    args?: string[];
    cwd?: string;
    serialization?: "json" | "advanced";
    silent?: boolean;
    stdio?: ForkOptions["stdio"];
    uid?: number;
    gid?: number;
    inspectPort?: number | (() => number);
    windowsHide?: boolean;
  }

  export class Worker extends EventEmitter {
    readonly id: number;
    readonly process: ChildProcess;
    exitedAfterDisconnect: boolean;
    send(
      message: unknown,
      sendHandleOrCallback?: unknown,
      optionsOrCallback?: unknown,
      callback?: (error: Error | null) => void,
    ): boolean;
    kill(signal?: string | number): void;
    destroy(signal?: string | number): void;
    disconnect(): this;
    isConnected(): boolean;
    isDead(): boolean;
  }

  export const settings: ClusterSettings;
  export const workers: Record<number, Worker | undefined>;
  export const worker: Worker | undefined;
  export function setupPrimary(settings?: ClusterSettings): void;
  export function setupMaster(settings?: ClusterSettings): void;
  export function fork(env?: Record<string, string | undefined>): Worker;
  export function disconnect(callback?: () => void): void;

  interface Cluster extends EventEmitter {
    readonly SCHED_NONE: typeof SCHED_NONE;
    readonly SCHED_RR: typeof SCHED_RR;
    schedulingPolicy: number;
    readonly isPrimary: boolean;
    readonly isMaster: boolean;
    readonly isWorker: boolean;
    settings: ClusterSettings;
    readonly workers: typeof workers;
    readonly worker: typeof worker;
    readonly Worker: typeof Worker;
    setupPrimary: typeof setupPrimary;
    setupMaster: typeof setupMaster;
    fork: typeof fork;
    disconnect: typeof disconnect;
  }
  const cluster: Cluster;
  export default cluster;
}
