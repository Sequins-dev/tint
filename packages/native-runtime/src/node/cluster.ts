import {
  ChildProcess,
  fork as forkChild,
  type ForkOptions,
} from "./child-process.ts";
import { EventEmitter } from "./events.ts";
import process from "./process-stdio.ts";

export const SCHED_NONE = 1;
export const SCHED_RR = 2;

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
  exitedAfterDisconnect = false;
  #dead = false;

  constructor(options: { id: number; process: ChildProcess }) {
    super();
    this.id = options.id;
    this.process = options.process;
    this.process.once("exit", (code: unknown, signal: unknown) => {
      this.#dead = true;
      this.emit("exit", code, signal);
    });
    this.process.on("disconnect", () => {
      this.emit("disconnect");
    });
    this.process.on("message", (message: unknown, handle: unknown) => {
      this.emit("message", message, handle);
    });
    this.process.on("error", (err: unknown) => {
      this.emit("error", err);
    });
  }

  send(
    message: unknown,
    sendHandleOrCallback?: unknown,
    optionsOrCallback?: unknown,
    callback?: (error: Error | null) => void,
  ): boolean {
    return this.process.send(
      message,
      sendHandleOrCallback,
      optionsOrCallback,
      callback,
    );
  }

  kill(signal?: string | number): void {
    this.exitedAfterDisconnect = true;
    this.process.kill(signal);
  }

  destroy(signal?: string | number): void {
    this.kill(signal);
  }

  disconnect(): this {
    this.exitedAfterDisconnect = true;
    this.process.disconnect();
    return this;
  }

  isConnected(): boolean {
    return this.process.connected;
  }

  isDead(): boolean {
    return (
      this.#dead ||
      this.process.exitCode !== null ||
      this.process.signalCode !== null
    );
  }
}

class Cluster extends EventEmitter {
  readonly SCHED_NONE = SCHED_NONE;
  readonly SCHED_RR = SCHED_RR;
  schedulingPolicy: number = SCHED_RR;
  readonly isWorker: boolean;
  readonly isPrimary: boolean;
  readonly isMaster: boolean;
  settings: ClusterSettings = {};
  readonly workers: Record<number, Worker | undefined> = {};
  readonly worker: Worker | undefined = undefined;
  readonly Worker = Worker;
  #nextId = 1;

  constructor() {
    super();
    this.isWorker = typeof process.env.NODE_UNIQUE_ID === "string";
    this.isPrimary = !this.isWorker;
    this.isMaster = this.isPrimary;
  }

  setupPrimary(settings: ClusterSettings = {}): void {
    const merged: ClusterSettings = {
      ...this.settings,
      ...settings,
    };
    if (merged.exec === undefined) {
      merged.exec = process.argv[1] ?? process.argv[0] ?? "";
    }
    if (merged.args === undefined) {
      merged.args = process.argv.slice(2);
    }
    if (merged.execArgv === undefined) {
      merged.execArgv = [...process.execArgv];
    }
    this.settings = merged;
    const emittedSettings = this.settings;
    const emitSetup = (): void => {
      this.emit("setup", emittedSettings);
    };
    if (typeof process.nextTick === "function") {
      Reflect.apply(process.nextTick, process, [emitSetup]);
    } else {
      void Promise.resolve().then(emitSetup);
    }
  }

  setupMaster(settings: ClusterSettings = {}): void {
    this.setupPrimary(settings);
  }

  fork(env?: Record<string, string | undefined>): Worker {
    if (!this.isPrimary) {
      throw new Error(
        "cluster.fork() can only be called from the primary process",
      );
    }
    if (this.settings.exec === undefined) {
      this.setupPrimary();
    }
    const id = this.#nextId++;
    const workerEnv: Record<string, string | undefined> = {
      ...process.env,
      ...(env ?? {}),
      NODE_UNIQUE_ID: String(id),
    };
    const forkOpts: ForkOptions = {
      env: workerEnv,
      ...(this.settings.cwd !== undefined ? { cwd: this.settings.cwd } : {}),
      ...(this.settings.execArgv !== undefined
        ? { execArgv: this.settings.execArgv }
        : {}),
      ...(this.settings.silent !== undefined
        ? { silent: this.settings.silent }
        : {}),
      ...(this.settings.stdio !== undefined
        ? { stdio: this.settings.stdio }
        : {}),
      ...(this.settings.uid !== undefined ? { uid: this.settings.uid } : {}),
      ...(this.settings.gid !== undefined ? { gid: this.settings.gid } : {}),
      ...(this.settings.serialization !== undefined
        ? { serialization: this.settings.serialization }
        : {}),
    };
    const child = forkChild(
      this.settings.exec ?? "",
      this.settings.args ?? [],
      forkOpts,
    );
    const worker = new Worker({ id, process: child });
    this.workers[id] = worker;

    child.once("spawn", () => {
      worker.emit("online");
      this.emit("online", worker);
    });
    worker.on("message", (message: unknown, handle: unknown) => {
      this.emit("message", worker, message, handle);
    });
    worker.on("disconnect", () => {
      this.emit("disconnect", worker);
    });
    worker.once("exit", (code: unknown, signal: unknown) => {
      delete this.workers[id];
      this.emit("exit", worker, code, signal);
    });

    this.emit("fork", worker);
    return worker;
  }

  disconnect(callback?: () => void): void {
    const keys = Object.keys(this.workers);
    if (keys.length === 0) {
      if (typeof callback === "function") {
        setTimeout(callback, 0);
      }
      return;
    }
    let remaining = 0;
    const onDone = (): void => {
      remaining--;
      if (remaining === 0 && typeof callback === "function") {
        callback();
      }
    };
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === undefined) continue;
      const w = this.workers[Number(key)];
      if (w === undefined || w.isDead()) continue;
      remaining++;
      w.once("exit", onDone);
      w.disconnect();
    }
    if (remaining === 0 && typeof callback === "function") {
      setTimeout(callback, 0);
    }
  }
}

const cluster = new Cluster();

export const isPrimary: boolean = cluster.isPrimary;
export const isMaster: boolean = cluster.isMaster;
export const isWorker: boolean = cluster.isWorker;
export const schedulingPolicy: number = cluster.schedulingPolicy;
export const settings: ClusterSettings = cluster.settings;
export const workers: Record<number, Worker | undefined> = cluster.workers;
export const worker: Worker | undefined = cluster.worker;
export function setupPrimary(nextSettings?: ClusterSettings): void {
  cluster.setupPrimary(nextSettings);
}
export function setupMaster(nextSettings?: ClusterSettings): void {
  cluster.setupMaster(nextSettings);
}
export function fork(env?: Record<string, string | undefined>): Worker {
  return cluster.fork(env);
}
export function disconnect(callback?: () => void): void {
  cluster.disconnect(callback);
}
export default cluster;
