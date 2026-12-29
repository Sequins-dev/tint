import type {
  ActivationField,
  FunctionDebug,
  FunctionIR,
  Instruction,
  SlotBinding,
  Block,
  ScalarType,
  Span,
  Terminator,
} from "@tint/ir/scalar";

export type RecordOperation =
  | "test"
  | "view"
  | "descriptor"
  | "identity"
  /** `(record: T): unknown`: the JavaScript view held in a viewed record's
   * hidden slot (undefined before the first crossing, or for a record of
   * another layout). */
  | "view-slot"
  /** `(record: T, index: number): F`: field `field + index` of the record's
   * `count` consecutive fields of type F (index checked). */
  | "slot-read"
  /** `(record: T, index: number, value: F): void`: store `value` into mutable
   * field `field + index` of the record's `count` consecutive fields of type F. */
  | "slot-write"
  /** `(...fields): R`: allocate a smaller size-class variant of record `R`
   * truncating trailing general-value fields starting at `field` to `count`
   * inline slots. Parameters map to record fields by name; omitted optional
   * fields are zero-initialized. */
  | "record-variant-new"
  /** `(value: unknown, shape: ScriptShape | undefined): OrdinaryObject | undefined`:
   * returns `value` narrowed to `OrdinaryObject` iff `shape !== undefined`,
   * `value` is tag-5, and its word-0 `internalShape` equals `shape`. */
  | "shape-match"
  /** `(receiver: unknown, site: MethodDispatchSite): number`: epoch-guarded
   * 4-entry shape-keyed dispatch returning `dispatchTarget0..3` or -1 on miss. */
  | "method-dispatch"
  /** `(receiver: unknown, site: CallDispatchSite): number`: epoch-guarded
   * 4-entry shape-keyed dispatch returning entry index 0..3 or -1 on miss. */
  | "call-dispatch"
  /** `(record: T, view: unknown): void`: store the view (ignored for a
   * record of another layout). */
  | "set-view-slot"
  /** `(value: unknown, site: S): unknown`: the cached own (or inherited)
   * property value of an object value, or a miss (IR property-load). The
   * object record layout is read from `site.inheritedObject`. */
  | "property-load"
  | "inherited-property-load"
  /** `(value: unknown, site: S): boolean`: whether a property-load missed
   * (IR general-is "absent"). */
  | "absent-test"
  /** `(value: unknown): ScriptObjectRef | undefined`: extract raw tag-5
   * reference payload without reading the heap descriptor. */
  | "object-tag-view"
  /** `(target: unknown, value: unknown, site: S): boolean`: a cached
   * property store (IR property-store). */
  | "property-store"
  /** `(witness: T): number`: the word index of a named field of T. */
  | "field-word"
  /** `(witness: T, value: unknown, index: number): unknown`: the packed
   * binary64 element of an object value, or a miss (IR element-load). */
  | "element-load"
  /** `(witness: T, target: unknown, index: number, value: unknown):
   * boolean`: overwrite a packed binary64 element (IR element-store). */
  | "element-store"
  /** `(witness: T, value: unknown, index: number): unknown`: the packed
   * general element of an object value, or a miss (IR general-element-load). */
  | "general-element-load"
  /** `(witness: T, value: unknown, index: number): unknown`: unified single-probe
   * packed number/general element read (IR general-element-load with numberCountField). */
  | "any-element-load"
  /** `(witness: T, target: unknown, index: number, value: unknown):
   * boolean`: overwrite a packed general element (IR general-element-store). */
  | "general-element-store"
  /** `(tags: Uint8Array, refs: R, numbers: Float64Array, index: number):
   * unknown`: proven-in-bounds general element read (IR general-slot-load). */
  | "general-slot-load"
  /** `(tags: Uint8Array, refs: R, numbers: Float64Array, index: number,
   * value: unknown): boolean`: proven-in-bounds general element write (IR
   * general-slot-store). */
  | "general-slot-store"
  /** `(capacity: number): R`: allocate a ReferenceVector (IR
   * reference-vector-new). */
  | "reference-vector-new"
  /** `(source: R, target: R, count: number): void`: copy ReferenceVector slots
   * (IR reference-vector-copy, rebase: false). */
  | "reference-vector-copy"
  /** `(vector: R, index: number): void`: clear a ReferenceVector slot to none
   * (IR reference-none + reference-vector-write). */
  | "reference-vector-clear"
  /** `(array: Float64Array, index: number): number`: proven-in-bounds
   * Float64Array element read (IR array-element). */
  | "array-element"
  /** `(array: Float64Array, index: number, value: number): void`:
   * proven-in-bounds Float64Array element write (IR array-store). */
  | "array-store"
  /** `(witness: T, value: unknown): unknown`: the mirrored `length` of a
   * packed array object, or a miss (IR element-length). */
  | "element-length"
  /** Native activation chain reads (IR activation-read), without a record
   * witness: `(): number` the innermost record; `(record: number): F` a
   * record's previous record, kind, actual count (numbers) or callee
   * (unknown); `(record: number, index: number): unknown` an actual. */
  | "activation-top"
  | "activation-previous"
  | "activation-kind"
  | "activation-callee"
  | "activation-count"
  | "activation-argument"
  /** `(callee: unknown, realm: ErrorRealm):
   * ObjectScriptCall<unknown> | undefined`: resolve a native script entry
   * closure for a direct call or ordinary construction (IR script-entry). */
  | "script-call-entry"
  | "script-construct-entry"
  /** `(start: EnvironmentScope, cache: GlobalIdentifierCache):
   * Descriptor | undefined`: read a cached global data cell (IR global-cell). */
  | "global-cell"
  /** `(site: GlobalChainCache): unknown`: read a cached static global-root
   * member chain (IR global-chain). */
  | "global-chain";

/** The record fields a global-chain binding reads (IR global-chain). */
export interface GlobalChainLayout {
  readonly siteRecord: number;
  readonly epochRefField: number;
  readonly epochBoxRecord: number;
  readonly epochValueField: number;
  readonly epochField: number;
  readonly cellField: number;
  readonly cellRecord: number;
  readonly cellValueField: number;
  readonly rootField: number;
  readonly valueField: number;
}

/** The record fields a global-cell binding reads (IR global-cell). */
export interface GlobalCellLayout {
  readonly scopeRecord: number;
  readonly declarativeField: number;
  readonly objectField: number;
  readonly globalField: number;
  readonly globalRecord: number;
  readonly lexicalEpochField: number;
  readonly globalObjectField: number;
  readonly globalObjectRecord: number;
  readonly propertyEpochField: number;
  readonly cacheRecord: number;
  readonly cacheGlobalField: number;
  readonly cacheLexicalEpochField: number;
  readonly cacheObjectEpochField: number;
  readonly cacheCellField: number;
  readonly cellRecord?: number;
  readonly epochBoxRecord?: number;
  readonly epochRefField?: number;
  readonly epochValueField?: number;
  readonly epochField?: number;
}

/** The record fields a script-entry binding reads (IR script-entry). */
export interface ScriptEntryLayout {
  readonly realmRecord: number;
  readonly agentField: number;
  readonly agentRecord: number;
  readonly activeField: number;
  readonly objectRecord: number;
  readonly rareRecord?: number;
  readonly rareField?: number;
  readonly registerCallField: number;
  readonly entryRecord: number;
  readonly invokeField: number;
  readonly contextField: number;
  readonly constructibleField: number;
  readonly contextRecord: number;
  readonly realmField: number;
  readonly scriptOrModuleField: number;
}

/** The record fields a property cache binding reads (see the IR
 * instructions property-load and property-store). */
export interface PropertyCacheLayout {
  readonly record: number;
  readonly field: number;
  readonly count: number;
  readonly siteRecord: number;
  readonly siteField: number;
  readonly spillRecord?: number;
  readonly spillField?: number;
  readonly spillOwnerRecord?: number;
  readonly spillOwnerField?: number;
}
/** A bound body's slots: its parameters only, so the replaced source
 * body's locals cannot keep it from inlining. */
function parameterSlots(fn: FunctionIR): ScalarType[] {
  const slots: ScalarType[] = [];
  for (let index = 0; index < fn.parameters.length; index++) {
    const type = fn.slots[index];
    if (fn.parameters[index] !== index || type === undefined)
      throw "record binding parameter invariant";
    slots.push(type);
  }
  return slots;
}
/** Debug metadata of a bound body: source variables and parameter slots
 * remain; bindings of the replaced body's values and locals do not. */
function parameterDebug(
  debug: FunctionDebug,
  parameters: number,
): FunctionDebug {
  const slots: SlotBinding[] = [];
  for (const binding of debug.slots) {
    if (binding === undefined) throw "record binding debug invariant";
    if (binding.slot < parameters) slots.push(binding);
  }
  return {
    variables: debug.variables,
    slots,
    values: [],
    inlineSites: debug.inlineSites,
  };
}
/** A bound body of one instruction over its parameters. */
function boundBody(
  fn: FunctionIR,
  parameters: readonly number[],
  instruction: (loaded: readonly number[]) => Instruction,
  span: Span,
): FunctionIR {
  const instructions: Instruction[] = [];
  const loaded: number[] = [];
  for (const slot of parameters) {
    loaded.push(instructions.length);
    instructions.push({
      start: span.start,
      end: span.end,
      kind: "load",
      id: instructions.length,
      slot,
    });
  }
  const result = instruction(loaded);
  instructions.push(result);
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions,
        terminator: { ...span, kind: "return", value: loaded.length },
      },
    ],
  };
}
/** The activation field an activation binding reads, or undefined. */
export function activationOperationField(
  operation: RecordOperation,
): ActivationField | undefined {
  switch (operation) {
    case "activation-top":
      return "top";
    case "activation-previous":
      return "previous";
    case "activation-kind":
      return "kind";
    case "activation-callee":
      return "callee";
    case "activation-count":
      return "count";
    case "activation-argument":
      return "argument";
    default:
      return undefined;
  }
}
/** The body of an activation binding: one activation-read of its numeric
 * record (absent for top) and index (argument only) parameters. */
export function bindActivationRead(
  fn: FunctionIR,
  field: ActivationField,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    fn.parameters,
    (loaded): Instruction => {
      const id = loaded.length,
        record = loaded[0],
        index = loaded[1];
      if (record === undefined)
        return {
          start: span.start,
          end: span.end,
          kind: "activation-read",
          id,
          field,
        };
      if (index === undefined)
        return {
          start: span.start,
          end: span.end,
          kind: "activation-read",
          id,
          field,
          record,
        };
      return {
        start: span.start,
        end: span.end,
        kind: "activation-read",
        id,
        field,
        record,
        index,
      };
    },
    span,
  );
}
/** The body of a property-load binding: its value and site parameters, the
 * site's entry count, and the epoch record inherited entries name. */
export function bindPropertyLoad(
  fn: FunctionIR,
  value: number,
  site: number,
  layout: PropertyCacheLayout,
  inherited: boolean,
  entries: number,
  epochRecord: number,
  epochField: number,
  span: Span,
): FunctionIR {
  const spillRecord = layout.spillRecord,
    spillField = layout.spillField,
    spillOwnerRecord = layout.spillOwnerRecord,
    spillOwnerField = layout.spillOwnerField;
  return boundBody(
    fn,
    [value, site],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "property-load",
      id: loaded.length,
      object: loaded[0] ?? -1,
      site: loaded[1] ?? -1,
      record: layout.record,
      field: layout.field,
      count: layout.count,
      siteRecord: layout.siteRecord,
      siteField: layout.siteField,
      inherited,
      entries,
      epochRecord,
      epochField,
      ...(spillRecord !== undefined && spillField !== undefined
        ? {
            spillRecord,
            spillField,
            ...(spillOwnerRecord !== undefined && spillOwnerField !== undefined
              ? { spillOwnerRecord, spillOwnerField }
              : {}),
          }
        : {}),
    }),
    span,
  );
}
/** The record fields element-load and element-store read: the witness
 * record's elements field, and the elements record's count and storage. */
export interface ElementLayout {
  readonly record: number;
  readonly field: number;
  readonly elementsRecord: number;
  readonly countField: number;
  readonly storageField: number;
}
/** The body of an element-load binding: its value and index parameters. */
export function bindElementLoad(
  fn: FunctionIR,
  value: number,
  index: number,
  layout: ElementLayout,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [value, index],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "element-load",
      id: loaded.length,
      object: loaded[0] ?? -1,
      index: loaded[1] ?? -1,
      record: layout.record,
      field: layout.field,
      elementsRecord: layout.elementsRecord,
      countField: layout.countField,
      storageField: layout.storageField,
    }),
    span,
  );
}
/** The body of an element-store binding: its target, index and value
 * parameters. */
export function bindElementStore(
  fn: FunctionIR,
  target: number,
  index: number,
  value: number,
  layout: ElementLayout,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [target, index, value],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "element-store",
      id: loaded.length,
      object: loaded[0] ?? -1,
      index: loaded[1] ?? -1,
      value: loaded[2] ?? -1,
      record: layout.record,
      field: layout.field,
      elementsRecord: layout.elementsRecord,
      countField: layout.countField,
      storageField: layout.storageField,
    }),
    span,
  );
}
/** The record fields general-element-load and general-element-store read. */
export interface GeneralElementLayout {
  readonly record: number;
  readonly field: number;
  readonly elementsRecord: number;
  readonly countField: number;
  readonly tagsField: number;
  readonly refsField: number;
  readonly numbersField: number;
}
export function bindGeneralElementLoad(
  fn: FunctionIR,
  value: number,
  index: number,
  layout: GeneralElementLayout,
  span: Span,
  numberCountField?: number,
): FunctionIR {
  return boundBody(
    fn,
    [value, index],
    (loaded): Instruction => {
      if (numberCountField !== undefined) {
        return {
          start: span.start,
          end: span.end,
          kind: "general-element-load",
          id: loaded.length,
          object: loaded[0] ?? -1,
          index: loaded[1] ?? -1,
          record: layout.record,
          field: layout.field,
          elementsRecord: layout.elementsRecord,
          countField: layout.countField,
          tagsField: layout.tagsField,
          refsField: layout.refsField,
          numbersField: layout.numbersField,
          numberCountField,
        };
      }
      return {
        start: span.start,
        end: span.end,
        kind: "general-element-load",
        id: loaded.length,
        object: loaded[0] ?? -1,
        index: loaded[1] ?? -1,
        record: layout.record,
        field: layout.field,
        elementsRecord: layout.elementsRecord,
        countField: layout.countField,
        tagsField: layout.tagsField,
        refsField: layout.refsField,
        numbersField: layout.numbersField,
      };
    },
    span,
  );
}
export function bindGeneralElementStore(
  fn: FunctionIR,
  target: number,
  index: number,
  value: number,
  layout: GeneralElementLayout,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [target, index, value],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "general-element-store",
      id: loaded.length,
      object: loaded[0] ?? -1,
      index: loaded[1] ?? -1,
      value: loaded[2] ?? -1,
      record: layout.record,
      field: layout.field,
      elementsRecord: layout.elementsRecord,
      countField: layout.countField,
      tagsField: layout.tagsField,
      refsField: layout.refsField,
      numbersField: layout.numbersField,
    }),
    span,
  );
}
export function bindGeneralSlotLoad(
  fn: FunctionIR,
  tags: number,
  refs: number,
  numbers: number,
  index: number,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [tags, refs, numbers, index],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "general-slot-load",
      id: loaded.length,
      tags: loaded[0] ?? -1,
      refs: loaded[1] ?? -1,
      numbers: loaded[2] ?? -1,
      index: loaded[3] ?? -1,
    }),
    span,
  );
}
export function bindGeneralSlotStore(
  fn: FunctionIR,
  tags: number,
  refs: number,
  numbers: number,
  index: number,
  value: number,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [tags, refs, numbers, index, value],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "general-slot-store",
      id: loaded.length,
      tags: loaded[0] ?? -1,
      refs: loaded[1] ?? -1,
      numbers: loaded[2] ?? -1,
      index: loaded[3] ?? -1,
      value: loaded[4] ?? -1,
    }),
    span,
  );
}
export function bindReferenceVectorNew(
  fn: FunctionIR,
  capacity: number,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [capacity],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "reference-vector-new",
      id: loaded.length,
      length: loaded[0] ?? -1,
    }),
    span,
  );
}
export function bindReferenceVectorCopy(
  fn: FunctionIR,
  source: number,
  target: number,
  count: number,
  span: Span,
): FunctionIR {
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 0,
            slot: source,
          },
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 1,
            slot: target,
          },
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 2,
            slot: count,
          },
          {
            start: span.start,
            end: span.end,
            kind: "reference-vector-copy",
            source: 0,
            target: 1,
            count: 2,
            rebase: false,
          },
        ],
        terminator: { ...span, kind: "return", value: undefined },
      },
    ],
  };
}
export function bindReferenceVectorClear(
  fn: FunctionIR,
  vector: number,
  index: number,
  span: Span,
): FunctionIR {
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 0,
            slot: vector,
          },
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 1,
            slot: index,
          },
          {
            start: span.start,
            end: span.end,
            kind: "reference-none",
            id: 2,
          },
          {
            start: span.start,
            end: span.end,
            kind: "reference-vector-write",
            vector: 0,
            index: 1,
            value: 2,
          },
        ],
        terminator: { ...span, kind: "return", value: undefined },
      },
    ],
  };
}
/** The body of an array-element binding: one unchecked IR array-element over
 * its typed-array and index parameters. */
export function bindArrayElement(
  fn: FunctionIR,
  array: number,
  index: number,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [array, index],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "array-element",
      id: loaded.length,
      array: loaded[0] ?? -1,
      index: loaded[1] ?? -1,
    }),
    span,
  );
}
/** The body of an array-store binding: one unchecked IR array-store over its
 * typed-array, index and value parameters. */
export function bindArrayStore(
  fn: FunctionIR,
  array: number,
  index: number,
  value: number,
  span: Span,
): FunctionIR {
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 0,
            slot: array,
          },
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 1,
            slot: index,
          },
          {
            start: span.start,
            end: span.end,
            kind: "load",
            id: 2,
            slot: value,
          },
          {
            start: span.start,
            end: span.end,
            kind: "array-store",
            array: 0,
            index: 1,
            value: 2,
          },
        ],
        terminator: { ...span, kind: "return", value: undefined },
      },
    ],
  };
}
/** The record fields element-length reads: the witness record's elements
 * field and the elements record's length field. */
export interface ElementLengthLayout {
  readonly record: number;
  readonly field: number;
  readonly elementsRecord: number;
  readonly lengthField: number;
}
/** The body of an element-length binding: its value parameter. */
export function bindElementLength(
  fn: FunctionIR,
  value: number,
  layout: ElementLengthLayout,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [value],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "element-length",
      id: loaded.length,
      object: loaded[0] ?? -1,
      record: layout.record,
      field: layout.field,
      elementsRecord: layout.elementsRecord,
      lengthField: layout.lengthField,
    }),
    span,
  );
}
/** The body of an absent-test binding: its value parameter's miss test. */
export function bindAbsentTest(
  fn: FunctionIR,
  value: number,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [value],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "general-is",
      id: loaded.length,
      value: loaded[0] ?? -1,
      type: "absent",
    }),
    span,
  );
}
/** The body of an object-tag-view binding: extracts the raw tag-5 reference
 * payload without a heap descriptor load, or returns reference-none. */
export function bindObjectTagView(
  fn: FunctionIR,
  value: number,
  span: Span,
): FunctionIR {
  const blocks: Block[] = [
    {
      id: 0,
      instructions: [
        { ...span, kind: "load", id: 0, slot: value },
        {
          ...span,
          kind: "general-is",
          id: 1,
          value: 0,
          type: "object",
          branch: true,
        },
      ],
      terminator: {
        ...span,
        kind: "branch",
        condition: 1,
        consequent: 1,
        alternate: 2,
      },
    },
    {
      id: 1,
      instructions: [
        { ...span, kind: "load", id: 2, slot: value },
        {
          ...span,
          kind: "general-value",
          id: 3,
          value: 2,
          type: "reference",
          unchecked: true,
        },
        { ...span, kind: "reference-wrap", id: 4, value: 3 },
      ],
      terminator: { ...span, kind: "return", value: 4 },
    },
    {
      id: 2,
      instructions: [{ ...span, kind: "reference-none", id: 5 }],
      terminator: { ...span, kind: "return", value: 5 },
    },
  ];
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks,
  };
}
/** The body of a property-store binding: its target, value and site
 * parameters, and the epoch record the site's transition entry names. */
export function bindPropertyStore(
  fn: FunctionIR,
  target: number,
  value: number,
  site: number,
  layout: PropertyCacheLayout,
  entries: number,
  epochRecord: number,
  epochField: number,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [target, value, site],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "property-store",
      id: loaded.length,
      object: loaded[0] ?? -1,
      value: loaded[1] ?? -1,
      site: loaded[2] ?? -1,
      record: layout.record,
      field: layout.field,
      count: layout.count,
      siteRecord: layout.siteRecord,
      siteField: layout.siteField,
      entries,
      epochRecord,
      epochField,
    }),
    span,
  );
}
/** The body of a script-entry binding: one IR script-entry over its callee
 * and realm parameters. */
export function bindScriptEntry(
  fn: FunctionIR,
  callee: number,
  realm: number,
  construct: boolean,
  layout: ScriptEntryLayout,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [callee, realm],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "script-entry",
      id: loaded.length,
      callee: loaded[0] ?? -1,
      realm: loaded[1] ?? -1,
      construct,
      realmRecord: layout.realmRecord,
      agentField: layout.agentField,
      agentRecord: layout.agentRecord,
      activeField: layout.activeField,
      objectRecord: layout.objectRecord,
      ...(layout.rareRecord !== undefined && layout.rareField !== undefined
        ? { rareRecord: layout.rareRecord, rareField: layout.rareField }
        : {}),
      registerCallField: layout.registerCallField,
      entryRecord: layout.entryRecord,
      invokeField: layout.invokeField,
      contextField: layout.contextField,
      constructibleField: layout.constructibleField,
      contextRecord: layout.contextRecord,
      realmField: layout.realmField,
      scriptOrModuleField: layout.scriptOrModuleField,
    }),
    span,
  );
}
/** The body of a global-cell binding: one IR global-cell over its scope and
 * cache parameters. */
export function bindGlobalCell(
  fn: FunctionIR,
  scope: number,
  cache: number,
  layout: GlobalCellLayout,
  span: Span,
): FunctionIR {
  const cellRecord = layout.cellRecord;
  const epochBoxRecord = layout.epochBoxRecord;
  const params = epochBoxRecord !== undefined ? [cache] : [scope, cache];
  return boundBody(
    fn,
    params,
    (loaded): Instruction => {
      if (epochBoxRecord !== undefined) {
        const cacheVal = loaded[0] ?? -1;
        return {
          start: span.start,
          end: span.end,
          kind: "global-cell",
          id: loaded.length,
          scope: cacheVal,
          cache: cacheVal,
          scopeRecord: layout.scopeRecord,
          declarativeField: layout.declarativeField,
          objectField: layout.objectField,
          globalField: layout.globalField,
          globalRecord: layout.globalRecord,
          lexicalEpochField: layout.lexicalEpochField,
          globalObjectField: layout.globalObjectField,
          globalObjectRecord: layout.globalObjectRecord,
          propertyEpochField: layout.propertyEpochField,
          cacheRecord: layout.cacheRecord,
          cacheGlobalField: layout.cacheGlobalField,
          cacheLexicalEpochField: layout.cacheLexicalEpochField,
          cacheObjectEpochField: layout.cacheObjectEpochField,
          cacheCellField: layout.cacheCellField,
          epochBoxRecord,
          epochRefField: layout.epochRefField ?? 0,
          epochValueField: layout.epochValueField ?? 0,
          epochField: layout.epochField ?? 0,
          ...(cellRecord === undefined ? {} : { cellRecord }),
        };
      }
      return {
        start: span.start,
        end: span.end,
        kind: "global-cell",
        id: loaded.length,
        scope: loaded[0] ?? -1,
        cache: loaded[1] ?? -1,
        scopeRecord: layout.scopeRecord,
        declarativeField: layout.declarativeField,
        objectField: layout.objectField,
        globalField: layout.globalField,
        globalRecord: layout.globalRecord,
        lexicalEpochField: layout.lexicalEpochField,
        globalObjectField: layout.globalObjectField,
        globalObjectRecord: layout.globalObjectRecord,
        propertyEpochField: layout.propertyEpochField,
        cacheRecord: layout.cacheRecord,
        cacheGlobalField: layout.cacheGlobalField,
        cacheLexicalEpochField: layout.cacheLexicalEpochField,
        cacheObjectEpochField: layout.cacheObjectEpochField,
        cacheCellField: layout.cacheCellField,
        ...(cellRecord === undefined ? {} : { cellRecord }),
      };
    },
    span,
  );
}
/** The body of a global-chain binding: one global-chain instruction. */
export function bindGlobalChain(
  fn: FunctionIR,
  site: number,
  layout: GlobalChainLayout,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [site],
    (loaded): Instruction => ({
      start: span.start,
      end: span.end,
      kind: "global-chain",
      id: loaded.length,
      site: loaded[0] ?? -1,
      siteRecord: layout.siteRecord,
      epochRefField: layout.epochRefField,
      epochBoxRecord: layout.epochBoxRecord,
      epochValueField: layout.epochValueField,
      epochField: layout.epochField,
      cellField: layout.cellField,
      cellRecord: layout.cellRecord,
      cellValueField: layout.cellValueField,
      rootField: layout.rootField,
      valueField: layout.valueField,
    }),
    span,
  );
}
/** The body of a field-word binding: one constant. */
export function bindFieldWord(
  fn: FunctionIR,
  word: number,
  span: Span,
): FunctionIR {
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [{ ...span, kind: "constant", id: 0, value: word }],
        terminator: { ...span, kind: "return", value: 0 },
      },
    ],
  };
}

/** The record fields a method-dispatch or call-dispatch binding reads. */
export interface ShapeDispatchLayout {
  readonly siteRecord: number;
  readonly epochRefField: number;
  readonly epochBoxRecord: number;
  readonly epochValueField: number;
  readonly epochField: number;
  readonly objectRecord: number;
  readonly shape0Field: number;
  readonly shape1Field: number;
  readonly shape2Field: number;
  readonly shape3Field: number;
  readonly target0Field?: number;
  readonly target1Field?: number;
  readonly target2Field?: number;
  readonly target3Field?: number;
}

/** The body of a record-variant-new binding: loads every parameter, fills
 * omitted optional fields with none constants, and allocates the variant
 * record in one `record-new` instruction. */
export function bindRecordVariantNew(
  fn: FunctionIR,
  record: number,
  variant: number,
  fieldTypes: readonly ScalarType[],
  fieldToParam: readonly (number | undefined)[],
  span: Span,
): FunctionIR {
  const instructions: Instruction[] = [];
  const loadedParams: number[] = [];
  for (let i = 0; i < fn.parameters.length; i++) {
    const slot = fn.parameters[i];
    if (slot === undefined) throw "record variant parameter invariant";
    loadedParams.push(instructions.length);
    instructions.push({
      start: span.start,
      end: span.end,
      kind: "load",
      id: instructions.length,
      slot,
    });
  }
  let refNoneId = -1,
    genNoneId = -1,
    strNoneId = -1;
  const args: number[] = [];
  for (let f = 0; f < fieldTypes.length; f++) {
    const paramIndex = fieldToParam[f];
    if (paramIndex !== undefined) {
      const val = loadedParams[paramIndex];
      if (val === undefined) throw "record variant parameter invariant";
      args.push(val);
      continue;
    }
    const type = fieldTypes[f];
    if (type === "optional-reference") {
      if (refNoneId < 0) {
        refNoneId = instructions.length;
        instructions.push({
          start: span.start,
          end: span.end,
          kind: "reference-none",
          id: refNoneId,
        });
      }
      args.push(refNoneId);
    } else if (type === "general") {
      if (genNoneId < 0) {
        genNoneId = instructions.length;
        instructions.push({
          start: span.start,
          end: span.end,
          kind: "general-none",
          id: genNoneId,
        });
      }
      args.push(genNoneId);
    } else if (type === "optional-string") {
      if (strNoneId < 0) {
        strNoneId = instructions.length;
        instructions.push({
          start: span.start,
          end: span.end,
          kind: "string-none",
          id: strNoneId,
        });
      }
      args.push(strNoneId);
    } else {
      throw "record variant default field invariant";
    }
  }
  const resultId = instructions.length;
  instructions.push({
    start: span.start,
    end: span.end,
    kind: "record-new",
    id: resultId,
    record,
    variant,
    arguments: args,
  });
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions,
        terminator: { ...span, kind: "return", value: resultId },
      },
    ],
  };
}

/** The body of a shape-match binding: one IR shape-match instruction checking
 * `shape !== undefined`, tag-5, and word-0 (`internalShape`) equality. */
export function bindShapeMatch(
  fn: FunctionIR,
  value: number,
  shape: number,
  objectRecord: number,
  span: Span,
): FunctionIR {
  return boundBody(
    fn,
    [value, shape],
    (loaded): Instruction => {
      const valueId = loaded[0],
        shapeId = loaded[1];
      if (valueId === undefined || shapeId === undefined)
        throw "shape match parameter invariant";
      return {
        ...span,
        kind: "shape-match",
        id: loaded.length,
        value: valueId,
        shape: shapeId,
        record: objectRecord,
      };
    },
    span,
  );
}

/** The body of a method-dispatch or call-dispatch binding: one IR
 * shape-dispatch instruction checking `propertyEpoch`, tag-5, non-null word-0
 * `internalShape`, and 4 consecutive inline shape entries. */
export function bindShapeDispatch(
  fn: FunctionIR,
  receiver: number,
  site: number,
  layout: ShapeDispatchLayout,
  span: Span,
): FunctionIR {
  if (
    layout.shape1Field !== layout.shape0Field + 1 ||
    layout.shape2Field !== layout.shape0Field + 2 ||
    layout.shape3Field !== layout.shape0Field + 3
  )
    throw "shape dispatch layout invariant";
  const target0Field = layout.target0Field;
  if (
    target0Field !== undefined &&
    (layout.target1Field !== target0Field + 1 ||
      layout.target2Field !== target0Field + 2 ||
      layout.target3Field !== target0Field + 3)
  )
    throw "shape dispatch target invariant";
  return boundBody(
    fn,
    [receiver, site],
    (loaded): Instruction => {
      const receiverId = loaded[0],
        siteId = loaded[1];
      if (receiverId === undefined || siteId === undefined)
        throw "shape dispatch parameter invariant";
      return {
        ...span,
        kind: "shape-dispatch",
        id: loaded.length,
        receiver: receiverId,
        site: siteId,
        objectRecord: layout.objectRecord,
        siteRecord: layout.siteRecord,
        epochRefField: layout.epochRefField,
        epochBoxRecord: layout.epochBoxRecord,
        epochValueField: layout.epochValueField,
        epochField: layout.epochField,
        shape0Field: layout.shape0Field,
        ...(target0Field === undefined ? {} : { target0Field }),
      };
    },
    span,
  );
}

/** The body of a slot-write binding: one IR record-slot-write over its object,
 * index and value parameters. */
export function bindSlotWrite(
  fn: FunctionIR,
  object: number,
  record: number,
  field: number,
  count: number,
  index: number,
  value: number,
  span: Span,
): FunctionIR {
  return {
    ...fn,
    slots: parameterSlots(fn),
    ...(fn.debug === undefined
      ? {}
      : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
    entry: 0,
    blocks: [
      {
        id: 0,
        instructions: [
          { ...span, kind: "load", id: 0, slot: object },
          { ...span, kind: "load", id: 1, slot: index },
          { ...span, kind: "load", id: 2, slot: value },
          {
            ...span,
            kind: "record-slot-write",
            object: 0,
            record,
            field,
            count,
            index: 1,
            value: 2,
          },
        ],
        terminator: { ...span, kind: "return", value: undefined },
      },
    ],
  };
}

/** Signature and semantic result types are validated by the source adapter. */
export function bindRecordOperation(
  fn: FunctionIR,
  input: number,
  record: number,
  operation: RecordOperation,
  span: Span,
  /** The view slot's field index (view-slot and set-view-slot), or the
   * first slot field (slot-read). */
  field: number = -1,
  /** slot-read: the number of consecutive slot fields and the index
   * parameter's slot. */
  count: number = 0,
  index: number = -1,
): FunctionIR {
  if (operation === "slot-read") {
    if (field < 0 || count < 1 || index < 0) throw "record slot invariant";
    return {
      ...fn,
      slots: parameterSlots(fn),
      ...(fn.debug === undefined
        ? {}
        : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { ...span, kind: "load", id: 0, slot: input },
            { ...span, kind: "load", id: 1, slot: index },
            {
              ...span,
              kind: "record-slot-read",
              id: 2,
              object: 0,
              record,
              field,
              count,
              index: 1,
            },
          ],
          terminator: { ...span, kind: "return", value: 2 },
        },
      ],
    };
  }
  if (operation === "view-slot" || operation === "set-view-slot") {
    if (field < 0) throw "record view slot invariant";
    const read = operation === "view-slot";
    // view-slot reads into an added general slot; set-view-slot writes its
    // second parameter. A record of another layout takes the alternate.
    const slot = read ? fn.slots.length : 1;
    const slots: ScalarType[] = [];
    for (const type of fn.slots) {
      if (type === undefined) throw "record view slot type invariant";
      slots.push(type);
    }
    if (read) slots.push("general");
    const direction: "read" | "write" = read ? "read" : "write";
    const access: Terminator = {
      ...span,
      kind: "record",
      object: 0,
      record,
      field,
      operation: direction,
      slot,
      consequent: 1,
      alternate: 2,
    };
    const blocks: Block[] = [
      {
        id: 0,
        instructions: [{ ...span, kind: "load", id: 0, slot: input }],
        terminator: access,
      },
    ];
    if (read) {
      blocks.push({
        id: 1,
        instructions: [{ ...span, kind: "load", id: 1, slot }],
        terminator: { ...span, kind: "return", value: 1 },
      });
      blocks.push({
        id: 2,
        instructions: [{ ...span, kind: "general-none", id: 2 }],
        terminator: { ...span, kind: "return", value: 2 },
      });
    } else
      for (let id = 1; id <= 2; id++)
        blocks.push({
          id,
          instructions: [],
          terminator: { ...span, kind: "return", value: undefined },
        });
    return { ...fn, slots, entry: 0, blocks };
  }
  if (operation === "identity")
    return {
      ...fn,
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { ...span, kind: "record-descriptor-address", id: 0, record },
          ],
          terminator: { ...span, kind: "return", value: 0 },
        },
      ],
    };
  if (operation === "descriptor")
    return {
      ...fn,
      entry: 0,
      blocks: [
        {
          id: 0,
          instructions: [
            { ...span, kind: "load", id: 0, slot: input },
            {
              ...span,
              kind: "general-record-descriptor",
              id: 1,
              value: 0,
              record,
            },
          ],
          terminator: { ...span, kind: "return", value: 1 },
        },
      ],
    };
  const blocks: Block[] = [
    {
      id: 0,
      instructions: [
        { ...span, kind: "load", id: 0, slot: input },
        { ...span, kind: "general-record-is", id: 1, value: 0, record },
      ],
      terminator:
        operation === "test"
          ? { ...span, kind: "return", value: 1 }
          : {
              ...span,
              kind: "branch",
              condition: 1,
              consequent: 1,
              alternate: 2,
            },
    },
  ];
  if (operation === "view") {
    blocks.push({
      id: 1,
      instructions: [
        { ...span, kind: "load", id: 2, slot: input },
        {
          ...span,
          kind: "general-value",
          id: 3,
          value: 2,
          type: "reference",
          unchecked: true,
        },
        { ...span, kind: "reference-wrap", id: 4, value: 3 },
      ],
      terminator: { ...span, kind: "return", value: 4 },
    });
    blocks.push({
      id: 2,
      instructions: [{ ...span, kind: "reference-none", id: 5 }],
      terminator: { ...span, kind: "return", value: 5 },
    });
  }
  if (operation === "test")
    return {
      ...fn,
      slots: parameterSlots(fn),
      ...(fn.debug === undefined
        ? {}
        : { debug: parameterDebug(fn.debug, fn.parameters.length) }),
      entry: 0,
      blocks,
    };
  return { ...fn, entry: 0, blocks };
}
