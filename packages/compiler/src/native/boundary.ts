import type { CSignature } from "@tint/abi/c";
import type { HostOperation, Span, WeakOperation } from "@tint/ir/scalar";
import type { RecordOperation } from "@tint/ts-native/closure/lowering";
import type {
  LinkFallback,
  ModuleInstanceFallback,
  SpecializationCapability,
} from "@tint/ts-native/modules";
import type { ClosureFallback } from "@tint/typescript/checker";
import type { SourceModule } from "@tint/typescript/modules/model";
import type { RuntimeSource } from "./runtime-contracts.ts";

export type { RuntimeSource } from "./runtime-contracts.ts";

/** Value classes a checked boundary accepts, as a bit set. `unknown`
 * accepts every value unchanged: typed `unknown` and general values share
 * one representation, so such values cross with their identity. */
export const boundaryNumber = 1,
  boundaryString = 2,
  boundaryBoolean = 4,
  boundaryUndefined = 8,
  boundaryNull = 16,
  boundaryUnknown = 32;

export interface DynamicBoundaryType {
  readonly name: string;
  readonly declarations: string;
}

/** A typed export that general code may use through a checked boundary:
 * a function whose parameters and result are primitives or `unknown`, or a
 * constant of such a type. Arguments are checked against the declared types
 * on entry (an explicit cast; `unknown` accepts any value); results need no
 * conversion. */
export type BoundaryExport =
  | {
      readonly kind: "function";
      readonly name: string;
      readonly local: string;
      /** Accepted classes per parameter; optional parameters accept undefined.
       * A record parameter has no classes (0) and a record use. */
      readonly parameters: readonly number[];
      /** Present when a parameter or the result is a record type, which
       * crosses as a JavaScript view (see BoundaryRecord). */
      readonly records?: {
        readonly parameters: readonly (BoundaryRecordUse | undefined)[];
        readonly result: BoundaryRecordUse | undefined;
      };
    }
  | {
      readonly kind: "constant";
      readonly name: string;
      readonly local: string;
    };

/** A record type that crosses a checked boundary as a JavaScript view: an
 * exported interface whose fields are primitives, `unknown` or such records
 * (docs/unified-pipeline.md, the value bridge). */
export interface BoundaryRecord {
  /** The declaring module and interface name, joined by a NUL. */
  readonly key: string;
  readonly module: string;
  readonly name: string;
  readonly fields: readonly BoundaryField[];
}

export interface BoundaryField {
  readonly name: string;
  readonly readonly: boolean;
  /** Accepted value classes; 0 for a record field. */
  readonly classes: number;
  readonly record?: BoundaryRecordUse;
}

/** A record type use; optional uses also accept undefined. */
export interface BoundaryRecordUse {
  readonly key: string;
  readonly dynamic?: DynamicBoundaryType;
  readonly error?: "Error" | "TypeError" | "RangeError";
  readonly optional: boolean;
}

/** One typed module crossed by general modules through checked wrappers. */
export interface TypedBoundaryModule {
  readonly id: string;
  readonly exports: readonly BoundaryExport[];
}

export interface NativeHostBinding {
  readonly module: string;
  readonly name: string;
  readonly operation: HostOperation;
}

/** Explicitly authorized export; names in source alone grant no capability. */
export interface NativeRecordBinding {
  readonly module: string;
  readonly name: string;
  readonly operation: RecordOperation;
  /** slot-read and the property cache operations: the first slot field's
   * name and the slot count; field-word: the field's name. */
  readonly field?: string;
  readonly count?: number;
  /** Property cache operations: the site's first cache field. */
  readonly siteField?: string;
  /** Property cache reads: the site's consecutive entries (default 1). */
  readonly entries?: number;
}

/** Opaque managed weak storage is available only to declared runtime exports. */
export interface NativeWeakBinding {
  readonly module: string;
  readonly name: string;
  readonly operation: WeakOperation;
}

/** Explicit binding of a declared runtime export to a `tint:ffi`
 * primitive (docs/native-ffi.md, "External storage", "Dynamic calls"): its
 * body becomes one c-memory `address`, `adopt` or `retarget` access, or
 * (`call`) the universal trampoline's dynamic c-call. */
export interface NativeForeignMemoryBinding {
  readonly module: string;
  readonly name: string;
  readonly operation:
    | "address"
    | "adopt"
    | "adopt-words"
    | "address-into"
    | "retarget"
    | "stable"
    | "callback-key"
    | "call"
    | "call-callbacks"
    | "call-scalar"
    | "call-scalar-callbacks"
    | "runtime-callback-address"
    | "call-direct-bytes"
    | "call-static-scalar"
    | "call-direct-scalar";
  readonly staticSignature?: CSignature;
}

export interface ModuleConstructorBinding {
  readonly module: string;
  readonly name: string;
  readonly factory: string;
}

/** One deferred evaluation scope: the top-level statements of `modules` run
 * when `entry`'s `start` export is called, not during image initialization. */
export interface WorkerEvaluation {
  readonly entry: string;
  readonly start: string;
  readonly modules: readonly string[];
}

export interface FallbackTrigger {
  readonly phase: "link" | "check" | "specialize" | "runtime" | "lower";
  readonly code: string;
  readonly capability:
    | ClosureFallback["capability"]
    | LinkFallback["capability"]
    | SpecializationCapability
    | ModuleInstanceFallback["capability"]
    | "native-callable-view"
    | "typed-rejection";
  readonly location: {
    readonly module: string;
    readonly start: number;
    readonly end: number;
  };
  readonly owner: {
    readonly kind: ClosureFallback["ownerKind"];
    readonly module: string;
    readonly start: number;
    readonly end: number;
  };
}

/** Application modules to compile with general JavaScript semantics. */
export interface GeneralProgramRequest {
  /** The application modules, as parsed (TypeScript syntax retained). */
  readonly modules: readonly SourceModule[];
  /** Modules reachable from the application for resolving imports. With an
   * owned-syntax request this may include all modules. */
  readonly available: readonly SourceModule[];
  /** All original IDs when syntax was selectively replayed. */
  readonly availableIds?: readonly string[];
  readonly entry: string;
  /** Optional entry export the generated host calls; when omitted, the host
   * evaluates the entry as a pure top-level ESM module (including top-level
   * `await`) and exits with `process.exitCode ?? 0`. */
  readonly start?: string | undefined;
  /** Typed modules the general modules import, reached through checked
   * entries: the host imports their exports and presents them to general
   * code as synthetic modules. */
  readonly boundaries: readonly TypedBoundaryModule[];
  /** Configured guest entry modules when composing a checked worker program. */
  readonly workerEntries?: readonly string[];
  /** Record types the boundaries use; they cross as JavaScript views. */
  readonly records?: readonly BoundaryRecord[];
  /** Source capability that seeded this retry, where classified. */
  readonly trigger?: FallbackTrigger;
  /** The original graph passed the host checker before representation choice. */
  readonly sourceValidated?: boolean;
}

export interface GeneralFallbackFunction extends Span {
  readonly module: string;
  readonly name: string;
}

export interface GeneralFallbackClass extends Span {
  readonly module: string;
  readonly name: string;
}

export interface GeneralProgramValue {
  /** Generated typed modules (lowered application and its host). */
  readonly modules: readonly SourceModule[];
  /** Generated guest modules that may execute on a product worker. */
  readonly workerModules?: readonly string[];
  readonly moduleConstructors?: readonly ModuleConstructorBinding[];
  readonly workerEvaluation?: readonly WorkerEvaluation[];
  /** The generated host module; it exports `start(): number`. */
  readonly entry: string;
  /** A proved primitive entry uses the general value ABI without the program realm. */
  readonly usesRealm?: boolean;
  readonly functions?: readonly GeneralFallbackFunction[];
  readonly classes?: readonly GeneralFallbackClass[];
  /** Record bindings of generated runtime modules (record view
   * slots), and those runtime modules. */
  readonly recordBindings?: readonly NativeRecordBinding[];
  readonly hostBindings?: readonly NativeHostBinding[];
  readonly weakBindings?: readonly NativeWeakBinding[];
  readonly foreignMemoryBindings?: readonly NativeForeignMemoryBinding[];
  readonly runtimes?: readonly RuntimeSource[];
}

export type GeneralProgram =
  | { readonly ok: true; readonly value: GeneralProgramValue }
  | { readonly ok: false; readonly error: string };

export interface SourceDiagnostic extends Span {
  readonly code: string;
  readonly message: string;
  readonly module: string;
}

/** Lowers application modules to typed modules of runtime-helper calls that
 * implement JavaScript semantics, plus a typed host entry. Provided by the
 * JavaScript engine (it depends on this package). */
export interface GeneralLowering {
  /** Runtime modules the generated code imports; hosts load them. */
  readonly runtimeModules: readonly string[];
  /** A host library that supplies globals when an application can reach them. */
  readonly globalPreludes?: readonly {
    readonly module: string;
    readonly neededBy: (module: SourceModule) => boolean;
  }[];
  /** Representation views and runtime exports the generated code needs. */
  readonly recordBindings: readonly NativeRecordBinding[];
  readonly runtimes: readonly RuntimeSource[];
  /** Image-provided modules materialized by the generated host. */
  readonly syntheticModules?: readonly string[];
  /** Optional host oracle for the captured original source graph. The host
   * supplies source goals, options and module resolution for this entry. */
  readonly validateSource?: (entry: string) => readonly SourceDiagnostic[];
  /** Compose a typed entry with its Worker entries before checking it. With
   * `typedGuests`, the Worker entries are typed start functions in their own
   * deferred scopes (docs/design-worker-runtime.md); otherwise they are guest
   * modules with JavaScript semantics. */
  readonly prepareTypedWorkers?: (
    request: GeneralProgramRequest,
    typedGuests: boolean,
  ) => GeneralProgram;
  /** Wrap a typed entry with the Node event-loop host and any needed lazy
   * Web-global preludes while keeping application modules on the typed path. */
  readonly prepareTypedEventLoop?: (
    request: GeneralProgramRequest,
  ) => GeneralProgram;
  readonly lower: (request: GeneralProgramRequest) => GeneralProgram;
}
