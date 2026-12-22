/** Host-created callables, stored in isolate-local program state. */
interface NodeScheduling {
  readonly watchFD: unknown;
  readonly getAsyncContext: unknown;
  readonly setAsyncContext: unknown;
  readonly monotonicTime: unknown;
  readonly idleTime: unknown;
  readonly nextTick: unknown;
  readonly setImmediate: unknown;
  readonly clearImmediate: unknown;
  readonly nextAsyncId: unknown;
  readonly executionAsyncId: unknown;
  readonly triggerAsyncId: unknown;
  readonly executionAsyncResource: unknown;
  readonly setAsyncExecution: unknown;
  readonly setAsyncHooks: unknown;
  readonly fatalAsyncHookError: unknown;
}

let scheduling: NodeScheduling | undefined = undefined;
let warningEmitter: unknown = undefined;
let warningDispatch: unknown = undefined;
let workerThreadsPublish: unknown = undefined;
let timingMetricHost: unknown = undefined;
let startUnrefIntervalHost: unknown = undefined;
let setGcObserverHost: unknown = undefined;
let drainGcEntriesHost: unknown = undefined;
let workerArgvHost: readonly string[] | undefined = undefined;
let workerExecArgvHost: readonly string[] | undefined = undefined;
let workerEnvModeHost: string = "";
let workerEnvObjectHost: unknown = undefined;
let workerEnvSnapshotHost: unknown = undefined;
let workerStdioOutHost: unknown = undefined;
let workerStdioErrHost: unknown = undefined;
let workerStdioInSubscribeHost: unknown = undefined;
let workerStdioInStartHost: unknown = undefined;
let workerMessageListenerCountHost = 0;
let workerMessageListenerObserver: ((count: number) => void) | undefined =
  undefined;
let markEventTrustedHost: unknown = undefined;
let eventEmitterEmitFactoryHost: unknown = undefined;

export function installNodeScheduling(functions: NodeScheduling): void {
  scheduling = functions;
  warningEmitter = undefined;
  workerThreadsPublish = undefined;
  timingMetricHost = undefined;
  startUnrefIntervalHost = undefined;
  setGcObserverHost = undefined;
  drainGcEntriesHost = undefined;
  workerArgvHost = undefined;
  workerExecArgvHost = undefined;
  workerEnvModeHost = "";
  workerEnvObjectHost = undefined;
  workerEnvSnapshotHost = undefined;
  workerStdioOutHost = undefined;
  workerStdioErrHost = undefined;
  workerStdioInSubscribeHost = undefined;
  workerStdioInStartHost = undefined;
  workerMessageListenerCountHost = 0;
  workerMessageListenerObserver = undefined;
  markEventTrustedHost = undefined;
  eventEmitterEmitFactoryHost = undefined;
}

export function installNodeEventTrusted(markTrustedFn: unknown): void {
  markEventTrustedHost = markTrustedFn;
}

export function installNodeEventEmitterEmitFactory(factoryFn: unknown): void {
  eventEmitterEmitFactoryHost = factoryFn;
}

export function installWorkerProcessState(
  argv: readonly string[] | undefined,
  execArgv: readonly string[] | undefined,
  envMode: string,
  envObject: unknown,
  stdoutWrite: unknown,
  stderrWrite: unknown,
  stdinSubscribe: unknown,
  stdinStart: unknown,
): void {
  workerArgvHost = argv;
  workerExecArgvHost = execArgv;
  workerEnvModeHost = envMode;
  workerEnvObjectHost = envObject;
  workerStdioOutHost = stdoutWrite;
  workerStdioErrHost = stderrWrite;
  workerStdioInSubscribeHost = stdinSubscribe;
  workerStdioInStartHost = stdinStart;
}

export function workerProcessArgvCount(): number {
  return workerArgvHost === undefined ? -1 : workerArgvHost.length;
}

export function workerProcessArgvAt(index: number): string | undefined {
  return workerArgvHost === undefined ? undefined : workerArgvHost[index];
}

export function workerProcessExecArgvCount(): number {
  return workerExecArgvHost === undefined ? -1 : workerExecArgvHost.length;
}

export function workerProcessExecArgvAt(index: number): string | undefined {
  return workerExecArgvHost === undefined
    ? undefined
    : workerExecArgvHost[index];
}

export function workerProcessEnvMode(): string {
  return workerEnvModeHost;
}

export function workerProcessEnvObject(): unknown {
  return workerEnvObjectHost;
}

export function setWorkerEnvSnapshot(snapshot: unknown): void {
  workerEnvSnapshotHost = snapshot;
}

export function workerEnvSnapshot(): unknown {
  return workerEnvSnapshotHost;
}

export function workerStdioOutput(fd: number): unknown {
  if (fd === 1) return workerStdioOutHost;
  if (fd === 2) return workerStdioErrHost;
  return undefined;
}

export function workerStdioInputSubscribe(): unknown {
  return workerStdioInSubscribeHost;
}

export function workerStdioInputStart(): unknown {
  return workerStdioInStartHost;
}

export function notifyWorkerMessageListeners(count: number): void {
  workerMessageListenerCountHost = count;
  const observer = workerMessageListenerObserver;
  if (observer !== undefined) observer(count);
}

export function setWorkerMessageListenerObserver(
  observer: ((count: number) => void) | undefined,
): void {
  workerMessageListenerObserver = observer;
  if (observer !== undefined && workerMessageListenerCountHost > 0)
    observer(workerMessageListenerCountHost);
}

export function installNodeTimingScheduling(
  timingMetric: unknown,
  startUnrefInterval: unknown,
  setGcObserver?: unknown,
  drainGcEntries?: unknown,
): void {
  timingMetricHost = timingMetric;
  startUnrefIntervalHost = startUnrefInterval;
  setGcObserverHost = setGcObserver;
  drainGcEntriesHost = drainGcEntries;
}

export function setWorkerThreadsChannelPublish(publish: unknown): void {
  workerThreadsPublish = publish;
}

export function workerThreadsChannelPublish(): unknown {
  return workerThreadsPublish;
}

export function setProcessWarningEmitter(emitter: unknown): void {
  warningEmitter = emitter;
}

export function processWarningEmitter(): unknown {
  return warningEmitter;
}

export function setProcessWarningDispatch(dispatch: unknown): void {
  warningDispatch = dispatch;
}

export function processWarningDispatch(): unknown {
  return warningDispatch;
}

export function schedulingFunction(name: string): unknown {
  const current = scheduling;
  if (current === undefined) return undefined;
  switch (name) {
    case "watchFD":
      return current.watchFD;
    case "getAsyncContext":
      return current.getAsyncContext;
    case "setAsyncContext":
      return current.setAsyncContext;
    case "monotonicTime":
      return current.monotonicTime;
    case "idleTime":
      return current.idleTime;
    case "nextTick":
      return current.nextTick;
    case "setImmediate":
      return current.setImmediate;
    case "clearImmediate":
      return current.clearImmediate;
    case "nextAsyncId":
      return current.nextAsyncId;
    case "executionAsyncId":
      return current.executionAsyncId;
    case "triggerAsyncId":
      return current.triggerAsyncId;
    case "executionAsyncResource":
      return current.executionAsyncResource;
    case "setAsyncExecution":
      return current.setAsyncExecution;
    case "setAsyncHooks":
      return current.setAsyncHooks;
    case "fatalAsyncHookError":
      return current.fatalAsyncHookError;
    case "markEventTrusted":
      return markEventTrustedHost;
    case "createEventEmitterEmit":
      return eventEmitterEmitFactoryHost;
    case "timingMetric":
      return timingMetricHost;
    case "startUnrefInterval":
      return startUnrefIntervalHost;
    case "setGcObserver":
      return setGcObserverHost;
    case "drainGcEntries":
      return drainGcEntriesHost;
  }
  return undefined;
}
