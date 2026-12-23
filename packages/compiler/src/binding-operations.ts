import type { HostOperation, WeakOperation } from "@tint/ir/scalar";
import type { RecordOperation } from "@tint/ts-native/closure/lowering";
import type {
  FallbackTrigger,
  NativeForeignMemoryBinding,
} from "./native/boundary.ts";

export function parseHostOperation(name: string): HostOperation | undefined {
  switch (name) {
    case "hosted-thread-entry":
    case "word-park":
    case "word-wake":
    case "thread-start":
    case "thread-join":
    case "cpu-pause":
    case "collect-garbage":
    case "idle-collect":
    case "set-managed-soft-limit":
    case "monotonic-time":
    case "wall-clock-time":
    case "random-word":
    case "open-read":
    case "open-exclusive":
    case "read":
    case "write":
    case "close":
    case "chmod":
    case "rename":
    case "unlink":
    case "read-link":
    case "argument-count":
    case "argument-length":
    case "argument-copy":
    case "environment-copy":
    case "native-function-descriptor":
    case "native-function-signature":
    case "native-function-length":
    case "native-value-function-descriptor":
    case "native-value-function-signature":
    case "native-array-detach":
    case "root-head":
    case "context-domain":
    case "stack-overflow-is":
    case "engine-range-error":
    case "generational-state":
    case "external-memory-configure":
    case "external-memory-register":
    case "stack-maps-register":
    case "memory-map":
    case "executable-callback-map":
    case "executable-callback-write":
    case "executable-callback-unmap":
    case "executable-map":
    case "executable-write":
    case "executable-call-number":
    case "executable-call-value":
    case "executable-call-managed":
    case "executable-unmap":
    case "memory-unmap":
    case "memory-release":
    case "memory-read-word":
    case "memory-write-word":
    case "memory-move":
    case "memory-write-bytes":
    case "memory-read-float64":
    case "memory-write-float64":
    case "memory-write-string":
    case "memory-read-string":
    case "string-address":
    case "string-at":
    case "string-copy":
    case "jit-debug-descriptor":
    case "jit-debug-register":
    case "process-id":
    case "memory-page-bytes":
    case "processor-count":
    case "cpu-sha256":
    case "target-os":
    case "target-architecture":
    case "memory-compare-exchange-word":
    case "memory-fetch-add-word":
    case "memory-load-acquire-word":
    case "memory-store-release-word":
    case "collector-worker-entry":
    case "permanent-function-address":
    case "permanent-array-address":
    case "shared-read-unsigned":
    case "shared-write-unsigned":
    case "shared-read-word64":
    case "shared-write-word64":
    case "shared-compare-exchange-unsigned":
    case "shared-compare-exchange-word64":
    case "sha256-rounds":
    case "string-from-latin1":
    case "string-from-utf16":
    case "string-copy-latin1":
    case "string-ascii-prefix":
    case "bytes-ascii-prefix":
    case "string-ascii-upper":
    case "string-ascii-lower":
    case "string-utf8-length":
    case "string-write-utf8":
    case "string-write-utf8-bytes":
    case "string-from-utf8":
    case "string-from-utf8-whole":
    case "number-string-cached":
    case "number-string-cache":
    case "string-index-cached":
    case "string-index-cache":
    case "string-hash":
    case "string-flat":
    case "string-flatten-into":
      return name;
    default:
      return undefined;
  }
}

export function parseRecordOperation(
  name: string,
): RecordOperation | undefined {
  switch (name) {
    case "test":
    case "view":
    case "descriptor":
    case "identity":
    case "view-slot":
    case "slot-read":
    case "slot-write":
    case "record-variant-new":
    case "shape-match":
    case "method-dispatch":
    case "call-dispatch":
    case "set-view-slot":
    case "property-load":
    case "inherited-property-load":
    case "absent-test":
    case "object-tag-view":
    case "property-store":
    case "field-word":
    case "element-load":
    case "element-store":
    case "general-element-load":
    case "any-element-load":
    case "general-element-store":
    case "general-slot-load":
    case "general-slot-store":
    case "reference-vector-new":
    case "reference-vector-copy":
    case "reference-vector-clear":
    case "array-element":
    case "array-store":
    case "element-length":
    case "activation-top":
    case "activation-previous":
    case "activation-kind":
    case "activation-callee":
    case "activation-count":
    case "activation-argument":
    case "script-call-entry":
    case "script-construct-entry":
    case "global-cell":
    case "global-chain":
      return name;
    default:
      return undefined;
  }
}

export function parseWeakOperation(name: string): WeakOperation | undefined {
  switch (name) {
    case "new":
    case "key":
    case "value":
    case "set-value":
    case "clear":
      return name;
    default:
      return undefined;
  }
}

export function parseForeignMemoryOperation(
  name: string,
): NativeForeignMemoryBinding["operation"] | undefined {
  switch (name) {
    case "address":
    case "adopt":
    case "adopt-words":
    case "address-into":
    case "retarget":
    case "stable":
    case "callback-key":
    case "call":
    case "call-callbacks":
    case "call-scalar":
    case "call-scalar-callbacks":
    case "runtime-callback-address":
    case "call-direct-bytes":
    case "call-static-scalar":
    case "call-direct-scalar":
      return name;
    default:
      return undefined;
  }
}

export function parseFallbackCapability(
  name: string,
): FallbackTrigger["capability"] | undefined {
  switch (name) {
    case "generator-suspension":
    case "async-suspension":
    case "class-decorators":
    case "class-heritage":
    case "class-static-block":
    case "class-private-layout":
    case "class-computed-member":
    case "class-generic-method":
    case "class-auto-accessor":
    case "class-field-inference":
    case "class-method-inference":
    case "class-accessor-contract":
    case "class-type-only-member":
    case "class-implements":
    case "class-initialization":
    case "index-key-layout":
    case "intersection-layout":
    case "indexed-access-layout":
    case "tuple-layout":
    case "tuple-rest":
    case "template-call":
    case "generic-contract":
    case "qualified-type-name":
    case "type-query":
    case "import-type":
    case "type-operator":
    case "this-type":
    case "mapped-type":
    case "type-predicate":
    case "unmodelled-type":
    case "type-limit":
    case "conditional-type":
    case "infer-type":
    case "template-literal-type":
    case "bigint-literal-type":
    case "abstract-constructor-type":
    case "accessor-signature":
    case "instantiation-expression":
    case "namespace":
    case "import-equals":
    case "function-signature-inference":
    case "open-binding-write":
    case "checked-index-read":
    case "object-accessor-layout":
    case "binding-initialization":
    case "aggregate-inference":
    case "aggregate-spread":
    case "default-parameter-layout":
    case "rest-call-layout":
    case "optional-call":
    case "iterable-layout":
    case "lexical-receiver":
    case "collection-construction":
    case "realm-library-global":
    case "realm-library-member":
    case "realm-library-construction":
    case "union-member-narrowing":
    case "union-field-write":
    case "realm-aggregate-update":
    case "general-result-projection":
    case "operator-layout":
    case "class-erasure":
    case "arguments-object":
    case "import-meta":
    case "dynamic-import":
    case "named-function-expression":
    case "regexp-literal":
    case "resource-disposal":
    case "iteration-assignment":
    case "default-export":
    case "catch-var-initialization":
    case "direct-eval":
    case "module-evaluation":
    case "nested-type-declaration":
    case "generic-inference":
    case "indirect-generic-call":
    case "generic-function-value":
    case "generic-constraints":
    case "module-class-construction":
    case "module-uninitialized-binding":
    case "native-callable-view":
    case "typed-rejection":
      return name;
    default:
      return undefined;
  }
}
