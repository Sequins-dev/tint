import {
  createObject,
  type ObjectHooks,
  type OrdinaryObject,
} from "./operations.ts";
import { createErrorRealm, type ErrorRealm } from "./errors.ts";
import { callObjectValue, scriptSameValue } from "./values.ts";
import { createSymbolRegistry, type ScriptPropertyKey } from "./symbols.ts";
import { createScriptAgent } from "./jobs.ts";

export interface ProgramRealmCore {
  readonly realm: ErrorRealm;
  readonly hooks: ObjectHooks<unknown>;
  readonly object: OrdinaryObject<ScriptPropertyKey, unknown>;
  readonly installed: Set<string>;
  objectInstalled: boolean;
  arrayBufferInstalled: boolean;
  typedArrayInstalled: boolean;
}

let current: ProgramRealmCore | undefined = undefined;

/** The shared realm identity. Embedders install globals on its object once. */
export function programRealmCore(
  canSuspend: boolean = false,
): ProgramRealmCore {
  const existing = current;
  if (existing !== undefined) {
    if (canSuspend) existing.realm.agent.canSuspend = true;
    return existing;
  }
  const initialized = createProgramRealmCore(undefined, canSuspend);
  current = initialized;
  return initialized;
}

/** New intrinsics in the same symbol registry as the parent. When
 * `separateAgent` is true, creates a private ScriptAgent (and job queue, for
 * Node vm `microtaskMode: 'afterEvaluate'`) inheriting host capabilities. */
export function createProgramRealmCore(
  parent: ErrorRealm | undefined,
  canSuspend: boolean = false,
  separateAgent: boolean = false,
): ProgramRealmCore {
  const prototype = createObject<ScriptPropertyKey, unknown>(undefined);
  const object = createObject<ScriptPropertyKey, unknown>(prototype);
  const hooks: ObjectHooks<unknown> = {
    undefinedValue: undefined,
    sameValue: (left, right): boolean => scriptSameValue(left, right),
    call: (callee, receiver, arguments_): unknown => {
      const result = callObjectValue(callee, receiver, arguments_, object);
      if (result.error !== "none") throw result.value;
      return result.value;
    },
  };
  const agent =
    parent === undefined || separateAgent
      ? createScriptAgent(
          parent === undefined ? canSuspend : parent.agent.canSuspend,
        )
      : parent.agent;
  if (parent !== undefined && separateAgent) {
    agent.atomicsCapabilities = parent.agent.atomicsCapabilities;
    agent.weakStorage = parent.agent.weakStorage;
    agent.stackGuard = parent.agent.stackGuard;
  }
  const realm = createErrorRealm(
    prototype,
    hooks,
    parent?.symbolRegistry ?? createSymbolRegistry(),
    agent,
  );
  if (parent !== undefined) {
    realm.sharedBlockService = parent.sharedBlockService;
    realm.namedTimeZones = parent.namedTimeZones;
    realm.availableTimeZoneIdentifiers = parent.availableTimeZoneIdentifiers;
    realm.wallClockMilliseconds = parent.wallClockMilliseconds;
    realm.systemTimeZoneIdentifier = parent.systemTimeZoneIdentifier;
    realm.localTimeOffsetSeconds = parent.localTimeOffsetSeconds;
    realm.localTimeToUTC = parent.localTimeToUTC;
    realm.bufferMaxBytes = parent.bufferMaxBytes;
    realm.bufferAllocator = parent.bufferAllocator;
    realm.regexpMaxSteps = parent.regexpMaxSteps;
    realm.bigIntMaxDigits = parent.bigIntMaxDigits;
    realm.promiseRejectionTracker = parent.promiseRejectionTracker;
  }
  return {
    object,
    hooks,
    realm,
    installed: new Set<string>(),
    objectInstalled: false,
    arrayBufferInstalled: false,
    typedArrayInstalled: false,
  };
}
