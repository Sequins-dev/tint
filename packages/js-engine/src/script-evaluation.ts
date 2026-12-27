import { createSourceTextView } from "@tint/source/text";
import {
  parseScript,
  parseEvalScript,
  parseDynamicFunction,
  expectedArgumentCount,
  type Module,
  type Expression,
  type DynamicFunctionSyntax,
} from "@tint/typescript/syntax";
import {
  collectScriptDeclarations,
  validateJavaScriptBindings,
  type ScriptDeclarations,
} from "@tint/typescript/binding";
import {
  admitGlobalDeclarations,
  type GlobalEnvironment,
} from "@tint/js-runtime/environments/global";
import {
  constructorPrototype,
  createScriptRecord,
  createSourceAsyncDispatchFunction,
  createSourceAsyncGeneratorFunction,
  createSourceFunction,
  createSourceGeneratorFunction,
  enterExecutionName,
  invokeObjectCallRaw,
  leaveExecutionName,
  registerScriptOrigin,
  retainFunctionSource,
  setPrototype,
  takeAsyncGeneratorStart,
  takeGeneratorStart,
  viewObjectValue,
  type AsyncGeneratorContinuation,
  type DynamicFunctionCompiler,
  type GeneratorContinuation,
  type OrdinaryObject,
  type SourceFunctionCall,
  createRuntimeError,
  createRegExpLiteral,
  rejectUnsupportedExecution,
  isEngineAbort,
  throwIfRuntimeError,
  type ErrorRealm,
  type ScriptOrigin,
  type ScriptPropertyKey,
  type ScriptSourceLocations,
  type ScriptCompletionRecord,
  type DirectEvalCompiler,
  type ShadowRealmEvaluation,
} from "@tint/js-runtime/objects";
import { extractScriptLocations } from "./script-locations.ts";
import {
  lowerScript,
  lowerEvalScript,
  lowerDirectEvalScript,
  directEvalStrict,
  directEvalInFunction,
  directEvalInMethod,
  directEvalInDerivedConstructor,
  directEvalInClassFieldInitializer,
  directEvalInPrivateEnvironment,
  directEvalCapabilitiesConsistent,
  lowerDynamicFunctionImplementation,
} from "./lowering/index.ts";
import type { EngineCodeStorage } from "./native/code-storage.ts";
import type { ScriptEntryFrame } from "./native/script-entry.ts";

export interface ScriptEvaluationContext {
  readonly realm: ErrorRealm;
  readonly global: GlobalEnvironment<ScriptPropertyKey, unknown>;
}
export type ScriptCompileFailure =
  | "profile"
  | "prepare"
  | "lower"
  | "emit"
  | "select"
  | "link"
  | "budget"
  | "publish";
/** `literals` are the parse's string-literal values when the entry is shared
 * with other parses of the same shape; the evaluator places them in the
 * ScriptRecord the entry receives. */
export type ScriptEntryCompilation =
  | {
      readonly ok: true;
      readonly address: number;
      readonly literals?: readonly string[];
      /** The entry keeps no per-evaluation state: template sites and literal
       * values are reached through each evaluation's fresh Script record, so
       * it may stand for any later parse of the same source and shape. */
      readonly reusable?: true;
    }
  | { readonly ok: false; readonly stage: ScriptCompileFailure };
/** Everything that selected the lowered module besides its own syntax: the
 * entry kind and, for direct eval, the caller capability flags and context.
 * A compiler may share entries only between equal shapes and equal syntax. */
export type ScriptEntryShape = string;
export type ScriptEvaluationFault =
  | "compile-threw"
  | "invoke-threw"
  | "completion-view"
  | "completion-kind"
  | "context-leak";
export interface ScriptInterruptHost {
  /** Current monotonic clock in milliseconds. */
  readonly now: () => number;
  /** Arm or update the watchdog deadline (monotonic ms), or disarm when undefined. */
  readonly setDeadline: (deadlineMs: number | undefined) => void;
  /** Whether a thrown value from `invoke` was caused by an execution interrupt. */
  readonly isInterrupted: (error: unknown) => boolean;
  /** Whether the active interrupt was caused by SIGINT rather than a timeout. */
  readonly isSigint?: () => boolean;
  /** Clear the observed interrupt flag after handling it. */
  readonly clearInterrupt: () => void;
}
/** Embedding authority. Code publication belongs to compile; realms share the
 * existing engine arena, while each evaluator owns its paired realm/global. */
export interface ScriptEvaluationHost {
  readonly domain: () => number;
  readonly storage: EngineCodeStorage;
  readonly table: () => unknown;
  readonly compile: (
    lowered: Module,
    shape?: ScriptEntryShape,
  ) => ScriptEntryCompilation;
  readonly invoke: (address: number, frame: ScriptEntryFrame) => unknown;
  readonly completion: (value: unknown) => ScriptCompletionRecord | undefined;
  readonly fault: (reason: ScriptEvaluationFault) => void;
  readonly interrupt?: ScriptInterruptHost;
}
export type ScriptEvaluator = (
  source: unknown,
  hostDefined?: unknown,
) => unknown;
/** Host Script evaluation: no caller environment, inherited strictness, job
 * checkpoint or code cache. Unsupported execution remains sticky across catches. */
export function createScriptEvaluator(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): ScriptEvaluator {
  return createEntryEvaluator(context, host, "script");
}
export type IndirectEvaluator = (source: string) => unknown;
/** ShadowRealm uses the existing eval lexical/variable environments, with a
 * fresh lexical environment and no inherited Script/module referrer. Parsing
 * and early errors remain distinct from exceptions produced by execution. */
type ShadowRealmEntry =
  | { readonly kind: "empty" }
  | { readonly kind: "syntax" }
  | { readonly kind: "completed"; readonly done: ScriptCompletionRecord };
export function createShadowRealmEvaluator(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): (source: string) => ShadowRealmEvaluation {
  const realm = context.realm,
    runner = createEntryRunner(context, host);
  return (source: string): ShadowRealmEvaluation => {
    if (realm.unsupported) return rejectUnsupportedExecution(realm);
    runner.ensureDomain();
    const retained = runner.cached("shadow-realm", source);
    const outcome: ShadowRealmEntry =
      retained !== undefined
        ? {
            kind: "completed",
            done: runner.runCached(retained, undefined, false),
          }
        : compileAndRun(source);
    if (outcome.kind === "empty") return { error: "none", value: undefined };
    if (outcome.kind === "syntax") return { error: "syntax", value: undefined };
    const done = outcome.done;
    if (done.error === "none" || done.error === "throw")
      return { error: done.error, value: done.value };
    if (done.error === "unsupported") return rejectUnsupportedExecution(realm);
    return runner.fault("completion-kind");
  };
  function compileAndRun(source: string): ShadowRealmEntry {
    const parsed = parseScript(createSourceTextView(source));
    if (!parsed.ok) {
      if (
        parsed.error.code === "SYNTAX_ERROR" ||
        parsed.error.code === "LEXICAL_ERROR"
      )
        return { kind: "syntax" };
      return rejectUnsupportedExecution(realm);
    }
    if (parsed.value.statements.length === 0) return { kind: "empty" };
    const lowered = lowerEvalScript(parsed.value, source);
    if (!lowered.ok) {
      if (lowered.error.code === "EARLY_ERROR") return { kind: "syntax" };
      return rejectUnsupportedExecution(realm);
    }
    return {
      kind: "completed",
      done: runner.run(lowered.value, undefined, false, "shadow-realm", source),
    };
  }
}
/** Indirect eval owns its realm/global, but retains the effective active Script
 * identity. The ScriptRecord passed through the frame is a private carrier, not
 * a new parse identity; lowering reads only its realm and hostDefined fields. */
export function createIndirectEvaluator(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): IndirectEvaluator {
  const evaluate = createEntryEvaluator(context, host, "indirect-eval");
  // Keep the exported string-argument ABI explicit instead of returning an
  // unknown-argument closure through a variance-compatible function type.
  return (source: string): unknown => evaluate(source);
}
const directEvalSupported =
  directEvalStrict |
  directEvalInFunction |
  directEvalInMethod |
  directEvalInDerivedConstructor |
  directEvalInClassFieldInitializer |
  directEvalInPrivateEnvironment;
/** Direct PerformEval uses its caller's typed site through the existing frame.
 * Caller capabilities are checked before parsing their source. */
export function createDirectEvaluator(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): DirectEvalCompiler {
  const realm = context.realm,
    runner = createEntryRunner(context, host);
  return (source: string, flags: number, site: unknown): unknown => {
    if (
      realm.unsupported ||
      site === undefined ||
      (flags & ~directEvalSupported) !== 0 ||
      !directEvalCapabilitiesConsistent(flags)
    )
      return rejectUnsupportedExecution(realm);
    runner.ensureDomain();
    // Lowering's only inputs are the source, these flags and this context;
    // caller bindings are reached at run time through the site.
    const shape =
      "direct-eval:" +
      String(flags) +
      ":" +
      String((flags & directEvalInPrivateEnvironment) !== 0) +
      ":" +
      String((flags & directEvalInClassFieldInitializer) !== 0);
    const retained = runner.cached(shape, source);
    if (retained !== undefined)
      return completeEntry(
        realm,
        runner,
        runner.runCached(retained, site, false),
      );
    const parsed = parseEvalScript(createSourceTextView(source), {
      strict: (flags & directEvalStrict) !== 0,
      newTarget: (flags & directEvalInFunction) !== 0,
      superProperty: (flags & directEvalInMethod) !== 0,
      superCall: (flags & directEvalInDerivedConstructor) !== 0,
    });
    if (!parsed.ok) return rejectSource(realm, parsed.error.code);
    if (parsed.value.statements.length === 0) return undefined;
    const literal = solePrimitiveLiteral(parsed.value);
    if (literal !== undefined) return literal.value;
    const regexp = soleRegExpLiteral(parsed.value);
    if (regexp !== undefined) return evaluateRegExpLiteral(context, regexp);
    const lowered = lowerDirectEvalScript(parsed.value, source, flags, {
      privateEnvironment: (flags & directEvalInPrivateEnvironment) !== 0,
      fieldInitializer: (flags & directEvalInClassFieldInitializer) !== 0,
    });
    if (!lowered.ok) return rejectLowering(realm, lowered.error.code);
    return completeEntry(
      realm,
      runner,
      runner.run(lowered.value, site, false, shape, source),
    );
  };
}
export type DynamicFunctionBodyCompiler = (
  syntax: DynamicFunctionSyntax,
  identity: unknown,
) => OrdinaryObject<ScriptPropertyKey, unknown>;
/** Compile and instantiate one hidden body carrier. The constructor owns caching. */
export function createDynamicFunctionBodyCompiler(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): DynamicFunctionBodyCompiler {
  const runner = createEntryRunner(context, host),
    realm = context.realm;
  return (
    syntax: DynamicFunctionSyntax,
    identity: unknown,
  ): OrdinaryObject<ScriptPropertyKey, unknown> => {
    if (realm.unsupported) return rejectUnsupportedExecution(realm);
    runner.ensureDomain();
    const lowered = lowerDynamicFunctionImplementation(syntax);
    if (!lowered.ok) return rejectUnsupportedExecution(realm);
    const done = runner.run(lowered.value, identity, false, "function-body");
    if (done.error !== "none") return runner.fault("completion-kind");
    const carrier = viewObjectValue(done.value, context.global.object);
    if (
      carrier === undefined ||
      carrier.internalRareSlots?.internalCall === undefined
    )
      return runner.fault("completion-view");
    return carrier;
  };
}
/** Creates a realm-local dynamic Function compiler backed by the shared
 * ScriptEvaluationHost (same executable-code storage and domain as eval).
 * Grammar/binding validation is eager; native body compilation stays lazy. */
export function createScriptDynamicFunctionCompiler(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): DynamicFunctionCompiler {
  const realm = context.realm,
    object = context.global.object,
    hooks = context.global.hooks,
    domain = host.domain(),
    general = createDynamicFunctionBodyCompiler(context, host);
  const ensureDomain = (): void => {
    if (
      !Number.isSafeInteger(domain) ||
      domain <= 0 ||
      host.domain() !== domain ||
      host.storage.domain !== domain
    )
      rejectUnsupportedExecution(realm);
  };
  ensureDomain();
  return (
    kind,
    parameters,
    body,
    target,
  ): OrdinaryObject<ScriptPropertyKey, unknown> => {
    ensureDomain();
    const parsed = parseDynamicFunction(kind, parameters, body);
    if (!parsed.ok) {
      if (
        parsed.error.code === "LIMIT" ||
        parsed.error.code === "UNSUPPORTED_SYNTAX"
      )
        return rejectUnsupportedExecution(realm);
      throw createRuntimeError(realm, "syntax");
    }
    const error = validateJavaScriptBindings(parsed.value.module, "script");
    if (error !== undefined) {
      if (error.code === "LIMIT" || error.code === "UNSUPPORTED")
        return rejectUnsupportedExecution(realm);
      throw createRuntimeError(realm, "syntax");
    }
    const prototype = constructorPrototype(
      target,
      kind === "async"
        ? "async-function"
        : kind === "generator"
          ? "generator-function"
          : kind === "async-generator"
            ? "async-generator-function"
            : "function",
      realm,
      hooks,
    );
    const active = realm.agent.activeContext;
    const identity = active === undefined ? undefined : active.scriptOrModule;
    const syntax = parsed.value;
    const statement = syntax.module.statements[0];
    const expression =
      statement?.kind === "expression" ? statement.expression : undefined;
    if (expression === undefined || expression.kind !== "function-expression")
      throw "DYNAMIC_FUNCTION_SYNTAX_INVARIANT";
    const strict = expression.strict ?? false;
    const length = expectedArgumentCount(expression.parameters);
    const state: {
      carrier: OrdinaryObject<ScriptPropertyKey, unknown> | undefined;
    } = { carrier: undefined };
    const ensureCarrier = (): OrdinaryObject<ScriptPropertyKey, unknown> => {
      ensureDomain();
      const cached = state.carrier;
      if (cached !== undefined) return cached;
      const carrier = general(syntax, identity);
      ensureDomain();
      state.carrier = carrier;
      return carrier;
    };
    const callCarrier = (
      receiver: unknown,
      args: readonly unknown[],
      callee: unknown,
      newTarget: unknown,
    ): unknown => {
      const carrier = ensureCarrier();
      if (carrier.internalRareSlots?.internalCall === undefined)
        throw "DYNAMIC_BODY_CARRIER_INVARIANT";
      const packed: unknown[] = [callee, newTarget];
      for (const value of args) packed.push(value);
      return invokeObjectCallRaw<ScriptPropertyKey, unknown>(
        carrier,
        receiver,
        packed,
        undefined,
      );
    };
    const execute: SourceFunctionCall = (
      receiver,
      args,
      callee,
      newTarget,
    ): unknown => callCarrier(receiver, args, callee, newTarget);
    const fn =
      kind === "normal"
        ? createSourceFunction(
            execute,
            true,
            realm,
            hooks,
            "anonymous",
            length,
            undefined,
            strict ? "opaque" : "legacy",
          )
        : kind === "async"
          ? createSourceAsyncDispatchFunction(
              (receiver, args, callee) => {
                const value = viewObjectValue(
                  callCarrier(receiver, args, callee, undefined),
                  object,
                );
                if (value === undefined)
                  throw "DYNAMIC_ASYNC_CARRIER_INVARIANT";
                return value;
              },
              (_receiver, _args): unknown => {
                throw "DYNAMIC_ASYNC_CARRIER_INVARIANT";
              },
              realm,
              hooks,
              "anonymous",
              length,
            )
          : kind === "async-generator"
            ? createSourceAsyncGeneratorFunction(
                (
                  receiver: unknown,
                  args: readonly unknown[],
                  callee: unknown,
                ): AsyncGeneratorContinuation<unknown> =>
                  takeAsyncGeneratorStart(
                    callCarrier(receiver, args, callee, undefined),
                    realm,
                  ),
                realm,
                hooks,
                "anonymous",
                length,
              )
            : createSourceGeneratorFunction(
                (
                  receiver: unknown,
                  args: readonly unknown[],
                  callee: unknown,
                ): GeneratorContinuation =>
                  takeGeneratorStart(
                    callCarrier(receiver, args, callee, undefined),
                    realm,
                  ),
                realm,
                hooks,
                "anonymous",
                length,
              );
    if (!setPrototype<ScriptPropertyKey, unknown>(fn, prototype))
      throw "DYNAMIC_FUNCTION_PROTOTYPE_INVARIANT";
    return retainFunctionSource(fn, parsed.value.sourceText);
  };
}
/** Exact-source eval cache bounds. A retained entry holds its key (entry
 * shape + source, flat UTF-16) and its literal table, so with these limits one
 * entry stays below about 13 KB and one runner below about 3.3 MB. */
export const maxCachedEvalSources = 256;
export const maxCachedEvalSourceLength = 2048;
export const maxCachedEvalLiterals = 64;
/** Prepared VM script cache bounds. VM scripts are reusable across contexts in
 * the same host domain and may be larger than typical eval strings. */
export const maxCachedPreparedScriptSources = 256;
export const maxCachedPreparedScriptSourceLength = 8192;
export const maxCachedPreparedScriptLiterals = 128;

export type PreparedScript =
  | { readonly kind: "literal"; readonly value: unknown }
  | { readonly kind: "regexp"; readonly literal: RegExpLiteral }
  | { readonly kind: "unsupported" }
  | {
      readonly kind: "lowered";
      readonly source: string;
      readonly lowered: Module;
      readonly declarations: ScriptDeclarations;
      readonly locations: ScriptSourceLocations;
    }
  | {
      readonly kind: "compiled";
      readonly address: number;
      readonly literals: readonly string[] | undefined;
      readonly declarations: ScriptDeclarations;
      readonly locations: ScriptSourceLocations;
    };

export type PrepareScriptResult =
  | { readonly ok: true; readonly value: PreparedScript }
  | {
      readonly ok: false;
      readonly message: string;
      readonly line: number;
      readonly column: number;
    };

export interface PreparedScriptRunner {
  readonly prepare: (source: string) => PrepareScriptResult;
  readonly run: (
    prepared: PreparedScript,
    context: ScriptEvaluationContext,
    hostDefined?: unknown,
    origin?: ScriptOrigin,
    onBeforeInvoke?: () => void,
  ) => unknown;
}

/** Shared prepared-script runner for host APIs (such as `node:vm`) that
 * compile a Script once and execute it across one or more contexts within the
 * same fixed host domain. GlobalDeclarationInstantiation still runs against
 * each target context's global environment on every execution. */
export function createPreparedScriptRunner(
  host: ScriptEvaluationHost,
): PreparedScriptRunner {
  const domain = host.domain();
  const cache = new Map<string, PreparedScript>();

  function ensureDomain(realm: ErrorRealm): void {
    if (
      !Number.isSafeInteger(domain) ||
      domain <= 0 ||
      host.domain() !== domain ||
      host.storage.domain !== domain
    )
      rejectUnsupportedExecution(realm);
  }
  function fault(realm: ErrorRealm, reason: ScriptEvaluationFault): never {
    host.fault(reason);
    return rejectUnsupportedExecution(realm);
  }
  function cached(source: string): PreparedScript | undefined {
    if (source.length > maxCachedPreparedScriptSourceLength) return undefined;
    const entry = cache.get(source);
    if (entry === undefined) return undefined;
    cache.delete(source);
    cache.set(source, entry);
    return entry;
  }
  function retain(source: string, entry: PreparedScript): void {
    if (source.length > maxCachedPreparedScriptSourceLength) return;
    if (
      entry.kind === "compiled" &&
      entry.literals !== undefined &&
      entry.literals.length > maxCachedPreparedScriptLiterals
    )
      return;
    cache.delete(source);
    cache.set(source, entry);
    while (cache.size > maxCachedPreparedScriptSources) {
      let oldest: string | undefined;
      for (const [candidate, unused] of cache) {
        if (unused === undefined) throw "PREPARED_SCRIPT_CACHE_INVARIANT";
        oldest = candidate;
        break;
      }
      if (oldest === undefined) throw "PREPARED_SCRIPT_CACHE_INVARIANT";
      cache.delete(oldest);
    }
  }
  function invokeCompiled(
    context: ScriptEvaluationContext,
    address: number,
    literals: readonly string[] | undefined,
    hostDefined: unknown,
    origin: ScriptOrigin | undefined,
  ): unknown {
    const realm = context.realm;
    ensureDomain(realm);
    const record = createScriptRecord(realm, hostDefined, literals, origin);
    if (origin !== undefined) registerScriptOrigin(realm.agent, record, origin);
    const frame: ScriptEntryFrame = {
      $imports: host.table(),
      $argument0: context.global,
      $argument1: record,
    };
    const agent = realm.agent;
    const outer = agent.activeContext;
    const outerDepth = agent.executionContextDepth;
    const outerSourceCallDepth = agent.sourceCallDepth;
    const outerExecutionNameTop = agent.executionNameTop;
    const outerTailCallFrame = agent.activeTailCallFrame;
    const trace =
      origin !== undefined && origin.wrapperLineOffset === 0
        ? enterExecutionName(agent, "", record)
        : undefined;
    let raw: unknown;
    try {
      raw = host.invoke(address, frame);
    } catch (error) {
      if (host.interrupt !== undefined && host.interrupt.isInterrupted(error)) {
        agent.activeContext = outer;
        agent.executionContextDepth = outerDepth;
        agent.activeTailCallFrame = outerTailCallFrame;
        while (agent.sourceCallDepth > outerSourceCallDepth) {
          const top = agent.sourceCallTop;
          const previous = top.previous;
          if (previous === undefined) break;
          top.callee = undefined;
          top.legacyArguments = undefined;
          if (top.argumentCount >= 0) {
            top.argumentCount = -1;
            top.firstArgument = undefined;
            top.secondArgument = undefined;
          }
          agent.sourceCallTop = previous;
          agent.sourceCallDepth = agent.sourceCallDepth - 1;
        }
        while (agent.executionNameTop !== outerExecutionNameTop) {
          const previous = agent.executionNameTop.previous;
          if (previous === undefined) break;
          leaveExecutionName(agent, previous);
        }
        throw error;
      }
      return fault(realm, "invoke-threw");
    } finally {
      if (
        trace !== undefined &&
        agent.executionNameTop !== outerExecutionNameTop
      )
        leaveExecutionName(agent, trace);
    }
    if (agent.activeContext !== outer) return fault(realm, "context-leak");
    const done = host.completion(raw);
    if (done === undefined) return fault(realm, "completion-view");
    if (done.error === "none") return done.value;
    if (done.error === "throw") throw done.value;
    if (done.error === "unsupported") return rejectUnsupportedExecution(realm);
    return fault(realm, "completion-kind");
  }
  function prepare(source: string): PrepareScriptResult {
    const existing = cached(source);
    if (existing !== undefined) return { ok: true, value: existing };
    const view = createSourceTextView(source);
    const parsed = parseScript(view);
    if (!parsed.ok) {
      return {
        ok: false,
        message: parsed.error.message,
        line: parsed.error.position.line,
        column: parsed.error.position.column,
      };
    }
    const literal = solePrimitiveLiteral(parsed.value);
    if (literal !== undefined) {
      const entry: PreparedScript = { kind: "literal", value: literal.value };
      retain(source, entry);
      return { ok: true, value: entry };
    }
    const regexp = soleRegExpLiteral(parsed.value);
    if (regexp !== undefined) {
      const entry: PreparedScript = { kind: "regexp", literal: regexp };
      retain(source, entry);
      return { ok: true, value: entry };
    }
    const lowered = lowerScript(parsed.value, source, {
      runtimeCompiled: true,
    });
    if (!lowered.ok) {
      if (lowered.error.code === "EARLY_ERROR") {
        const location = view.positionAt(lowered.error.start);
        return {
          ok: false,
          message: lowered.error.message,
          line: location.ok ? location.value.line : 1,
          column: location.ok ? location.value.column : 1,
        };
      }
      return { ok: true, value: { kind: "unsupported" } };
    }
    return {
      ok: true,
      value: {
        kind: "lowered",
        source,
        lowered: lowered.value,
        declarations: collectScriptDeclarations(parsed.value),
        locations: extractScriptLocations(parsed.value, view),
      },
    };
  }
  function run(
    prepared: PreparedScript,
    context: ScriptEvaluationContext,
    hostDefined?: unknown,
    origin?: ScriptOrigin,
    onBeforeInvoke?: () => void,
  ): unknown {
    const realm = context.realm;
    if (realm.unsupported) return rejectUnsupportedExecution(realm);
    ensureDomain(realm);
    if (prepared.kind === "unsupported")
      return rejectUnsupportedExecution(realm);
    if (prepared.kind === "literal") return prepared.value;
    if (prepared.kind === "regexp")
      return evaluateRegExpLiteral(context, prepared.literal);
    throwIfRuntimeError(
      realm,
      admitGlobalDeclarations<ScriptPropertyKey, unknown>(
        context.global,
        prepared.declarations,
      ),
    );
    if (prepared.kind === "compiled") {
      if (onBeforeInvoke !== undefined) onBeforeInvoke();
      return invokeCompiled(
        context,
        prepared.address,
        prepared.literals,
        hostDefined,
        origin,
      );
    }
    const source = prepared.source;
    const declarations = prepared.declarations;
    const locations = prepared.locations;
    const lowered = prepared.lowered;
    const existing = cached(source);
    if (existing !== undefined && existing.kind === "compiled") {
      if (onBeforeInvoke !== undefined) onBeforeInvoke();
      return invokeCompiled(
        context,
        existing.address,
        existing.literals,
        hostDefined,
        origin,
      );
    }
    let compiled: ScriptEntryCompilation;
    try {
      compiled = host.compile(lowered, "script");
    } catch (error) {
      const guard = realm.agent.stackGuard;
      if (guard !== undefined && guard.isOverflow(error))
        throw createRuntimeError(realm, "range");
      if (isEngineAbort(realm, error)) return rejectUnsupportedExecution(realm);
      return fault(realm, "compile-threw");
    }
    if (!compiled.ok) return rejectUnsupportedExecution(realm);
    ensureDomain(realm);
    if (compiled.reusable === true) {
      retain(source, {
        kind: "compiled",
        address: compiled.address,
        literals: compiled.literals,
        declarations,
        locations,
      });
    }
    if (onBeforeInvoke !== undefined) onBeforeInvoke();
    return invokeCompiled(
      context,
      compiled.address,
      compiled.literals,
      hostDefined,
      origin,
    );
  }
  return { prepare, run };
}
interface CachedEvalSource {
  readonly address: number;
  readonly literals: readonly string[] | undefined;
}
interface EntryRunner {
  readonly ensureDomain: () => void;
  readonly fault: (reason: ScriptEvaluationFault) => never;
  readonly run: (
    lowered: Module,
    identity: unknown,
    inheritActive: boolean,
    shape: ScriptEntryShape,
    source?: string,
  ) => ScriptCompletionRecord;
  /** A compiled entry for this exact source and shape, if one is retained. */
  readonly cached: (
    shape: ScriptEntryShape,
    source: string,
  ) => CachedEvalSource | undefined;
  readonly runCached: (
    entry: CachedEvalSource,
    identity: unknown,
    inheritActive: boolean,
  ) => ScriptCompletionRecord;
}
function createEntryRunner(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
): EntryRunner {
  const realm = context.realm,
    global = context.global,
    domain = host.domain();
  function ensureDomain(): void {
    if (
      !Number.isSafeInteger(domain) ||
      domain <= 0 ||
      host.domain() !== domain ||
      host.storage.domain !== domain
    )
      rejectUnsupportedExecution(realm);
  }
  function fault(reason: ScriptEvaluationFault): never {
    host.fault(reason);
    return rejectUnsupportedExecution(realm);
  }
  // Parsing and lowering are functions of the source text and the entry
  // shape alone (flags, private environment, field initializer, entry kind);
  // caller bindings and realms are reached at run time through the site. An
  // entry the compiler marks reusable also reaches template sites and literal
  // values through the fresh per-evaluation Script record, so a retained
  // entry for the same text and shape stands for a fresh parse. Only such
  // successful compilations are retained, within this runner's fixed domain.
  const sources = new Map<string, CachedEvalSource>();
  function sourceKey(shape: ScriptEntryShape, source: string): string {
    return shape + "\u0000" + source;
  }
  function cached(
    shape: ScriptEntryShape,
    source: string,
  ): CachedEvalSource | undefined {
    if (source.length > maxCachedEvalSourceLength) return undefined;
    const key = sourceKey(shape, source),
      entry = sources.get(key);
    if (entry === undefined) return undefined;
    sources.delete(key);
    sources.set(key, entry);
    return entry;
  }
  function retain(
    shape: ScriptEntryShape,
    source: string,
    entry: CachedEvalSource,
  ): void {
    const literals = entry.literals;
    if (
      source.length > maxCachedEvalSourceLength ||
      (literals !== undefined && literals.length > maxCachedEvalLiterals)
    )
      return;
    const key = sourceKey(shape, source);
    sources.delete(key);
    sources.set(key, entry);
    while (sources.size > maxCachedEvalSources) {
      let oldest: string | undefined;
      for (const [candidate, unused] of sources) {
        if (unused === undefined) throw "EVAL_SOURCE_CACHE_INVARIANT";
        oldest = candidate;
        break;
      }
      if (oldest === undefined) throw "EVAL_SOURCE_CACHE_INVARIANT";
      sources.delete(oldest);
    }
  }
  function run(
    lowered: Module,
    identity: unknown,
    inheritActive: boolean,
    shape: ScriptEntryShape,
    source?: string,
  ): ScriptCompletionRecord {
    let compiled: ScriptEntryCompilation;
    try {
      compiled = host.compile(lowered, shape);
    } catch (error) {
      // A stack overflow while compiling (deeply nested source) is the
      // RangeError engines raise for it, thrown into the calling Script.
      const guard = realm.agent.stackGuard;
      if (guard !== undefined && guard.isOverflow(error))
        return { error: "throw", value: createRuntimeError(realm, "range") };
      // The embedded compiler shares the managed heap. Exhausting it is a
      // resource limit with the same outcome as the per-entry code budget,
      // not a compiler invariant fault.
      if (isEngineAbort(realm, error)) return rejectUnsupportedExecution(realm);
      return fault("compile-threw");
    }
    if (!compiled.ok) return rejectUnsupportedExecution(realm);
    ensureDomain();
    const entry: CachedEvalSource = {
      address: compiled.address,
      literals: compiled.literals,
    };
    if (source !== undefined && compiled.reusable === true)
      retain(shape, source, entry);
    return runCached(entry, identity, inheritActive);
  }
  function runCached(
    compiled: CachedEvalSource,
    identity: unknown,
    inheritActive: boolean,
  ): ScriptCompletionRecord {
    ensureDomain();
    const active = realm.agent.activeContext;
    const inherited =
      inheritActive && active !== undefined ? active.scriptOrModule : identity;
    const record = createScriptRecord(realm, inherited, compiled.literals);
    const frame: ScriptEntryFrame = {
      $imports: host.table(),
      $argument0: global,
      $argument1: record,
    };
    const agent = realm.agent;
    const outer = agent.activeContext;
    const outerDepth = agent.executionContextDepth;
    const outerSourceCallDepth = agent.sourceCallDepth;
    const outerExecutionNameTop = agent.executionNameTop;
    const outerTailCallFrame = agent.activeTailCallFrame;
    let raw: unknown;
    try {
      raw = host.invoke(compiled.address, frame);
    } catch (error) {
      if (host.interrupt !== undefined && host.interrupt.isInterrupted(error)) {
        agent.activeContext = outer;
        agent.executionContextDepth = outerDepth;
        agent.activeTailCallFrame = outerTailCallFrame;
        while (agent.sourceCallDepth > outerSourceCallDepth) {
          const top = agent.sourceCallTop;
          const previous = top.previous;
          if (previous === undefined) break;
          top.callee = undefined;
          top.legacyArguments = undefined;
          if (top.argumentCount >= 0) {
            top.argumentCount = -1;
            top.firstArgument = undefined;
            top.secondArgument = undefined;
          }
          agent.sourceCallTop = previous;
          agent.sourceCallDepth = agent.sourceCallDepth - 1;
        }
        while (agent.executionNameTop !== outerExecutionNameTop) {
          const previous = agent.executionNameTop.previous;
          if (previous === undefined) break;
          leaveExecutionName(agent, previous);
        }
        throw error;
      }
      return fault("invoke-threw");
    }
    if (agent.activeContext !== outer) return fault("context-leak");
    const done = host.completion(raw);
    if (done === undefined) return fault("completion-view");
    return done;
  }
  return { ensureDomain, fault, run, cached, runCached };
}
function createEntryEvaluator(
  context: ScriptEvaluationContext,
  host: ScriptEvaluationHost,
  kind: "script" | "indirect-eval",
): ScriptEvaluator {
  const realm = context.realm,
    runner = createEntryRunner(context, host);
  return (source: unknown, hostDefined?: unknown): unknown => {
    if (realm.unsupported || typeof source !== "string")
      return rejectUnsupportedExecution(realm);
    runner.ensureDomain();
    // Scripts always reparse: GlobalDeclarationInstantiation admission below
    // reads the current global object from the parsed declarations.
    const retained =
      kind === "indirect-eval" ? runner.cached(kind, source) : undefined;
    if (retained !== undefined)
      return completeEntry(
        realm,
        runner,
        runner.runCached(retained, undefined, true),
      );
    // Source strings are UTF-16, including lone surrogates inside literals.
    // Encoding them as UTF-8 here would silently replace those code units.
    const parsed = parseScript(createSourceTextView(source));
    if (!parsed.ok) return rejectSource(realm, parsed.error.code);
    if (kind === "indirect-eval" && parsed.value.statements.length === 0)
      return undefined;
    const literal = solePrimitiveLiteral(parsed.value);
    if (literal !== undefined) return literal.value;
    const regexp = soleRegExpLiteral(parsed.value);
    if (regexp !== undefined) return evaluateRegExpLiteral(context, regexp);
    const lowered =
      kind === "script"
        ? lowerScript(parsed.value, source, { runtimeCompiled: true })
        : lowerEvalScript(parsed.value, source);
    if (!lowered.ok) return rejectLowering(realm, lowered.error.code);
    // GlobalDeclarationInstantiation admission only reads the ordinary global
    // object, so a Script rejected by it fails here without compiling a body
    // that could never run; compiled code repeats the same checks otherwise.
    if (kind === "script")
      throwIfRuntimeError(
        realm,
        admitGlobalDeclarations<ScriptPropertyKey, unknown>(
          context.global,
          collectScriptDeclarations(parsed.value),
        ),
      );
    const done = runner.run(
      lowered.value,
      kind === "script" ? hostDefined : undefined,
      kind === "indirect-eval",
      kind,
      kind === "indirect-eval" ? source : undefined,
    );
    return completeEntry(realm, runner, done);
  };
}

type RegExpLiteral = Expression & { readonly kind: "regexp" };
/** A program consisting only of one RegExp literal statement has no bindings,
 * declarations or binding-phase early errors; the parser has already validated
 * its pattern and flags. Its completion is one fresh RegExpCreate result, so
 * entries skip native compilation, whose cost would dominate eval of such
 * sources. Other literal programs stay on the shared compiled path. */
/** A program that is exactly one number, string, boolean or null literal
 * statement evaluates to that literal: it declares nothing and has no
 * effects, so its completion value needs no compiled entry. Lowering emits
 * these literals unchanged, so the value is the one compiled code returns.
 * BigInt, template, grouped and signed literals take the ordinary path. */
function solePrimitiveLiteral(
  script: Module,
): { readonly value: unknown } | undefined {
  if (script.statements.length !== 1) return undefined;
  const statement = script.statements[0];
  if (statement === undefined || statement.kind !== "expression")
    return undefined;
  const expression = statement.expression;
  switch (expression.kind) {
    case "number":
    case "boolean":
      return { value: expression.value };
    case "string":
      return expression.template === true
        ? undefined
        : { value: expression.value };
    case "null":
      return { value: null };
    default:
      return undefined;
  }
}
function soleRegExpLiteral(script: Module): RegExpLiteral | undefined {
  if (script.statements.length !== 1) return undefined;
  const statement = script.statements[0];
  if (statement === undefined || statement.kind !== "expression")
    return undefined;
  const expression = statement.expression;
  return expression.kind === "regexp" ? expression : undefined;
}
function evaluateRegExpLiteral(
  context: ScriptEvaluationContext,
  literal: RegExpLiteral,
): unknown {
  return createRegExpLiteral(
    literal.pattern,
    literal.flags,
    context.realm,
    context.global.hooks,
  );
}
function rejectSource(realm: ErrorRealm, code: string): never {
  if (code === "SYNTAX_ERROR" || code === "LEXICAL_ERROR")
    throw createRuntimeError(realm, "syntax");
  return rejectUnsupportedExecution(realm);
}
function rejectLowering(realm: ErrorRealm, code: string): never {
  if (code === "EARLY_ERROR") throw createRuntimeError(realm, "syntax");
  return rejectUnsupportedExecution(realm);
}
function completeEntry(
  realm: ErrorRealm,
  runner: EntryRunner,
  done: ScriptCompletionRecord,
): unknown {
  if (done.error === "none") return done.value;
  if (done.error === "throw") throw done.value;
  if (done.error === "unsupported") return rejectUnsupportedExecution(realm);
  return runner.fault("completion-kind");
}
