import type { CTarget } from "./c/types.ts";
/** Byte offset in the generational allocation state block of the nursery's
 * absolute address (u64: managed base + young base, written before the block is
 * published and fixed afterwards), so the allocation fast path forms an
 * object's address with one load and one add. */
export const nativeGenerationalNurseryAddressOffset = 64;
/** Byte offset in the generational allocation state block of the large-object
 * threshold (u32, written before publication): requests of at least this many
 * bytes go directly to old space, so an inline fast path that matches the
 * allocator's policy compares against it instead of deriving it. */
export const nativeGenerationalLargeObjectOffset = 72;
/** The generational state block's minimum length in uint32 words, through the
 * 64-bit old-space offsets (words 22..27) and 64-bit string-cache offsets
 * (words 28..31); publication rejects a shorter block. */
export const nativeGenerationalStateWords = 32;
/** Byte offset in the generational allocation state block of old-space top
 * (u64, words 22..23), old-space capacity (u64, words 24..25), and young-space
 * base offset from managed base (u64, words 26..27). */
export const nativeGenerationalOldTopOffset = 88;
export const nativeGenerationalOldCapacityOffset = 96;
export const nativeGenerationalYoungBaseOffset = 104;
/** Maximum active generational capacity (32 GiB - 512 bytes): every 8-byte
 * granule index fits in uint32 (covering chunkOffsets in Uint32Array). */
export const nativeGenerationalCapacityLimit = 34359737856;
/** Maximum managed mapping byte length (64 GiB - 1024 bytes). */
export const nativeManagedBytesLimit = 68719475712;
/** Hosted contexts reserve the last word for an opaque process-local domain.
 * The issuer retains a dedicated identity mapping permanently, even after heap
 * teardown, so virtual-address reuse cannot make stale code match a new heap.
 * Realms within one context share this token; it is not an agent identifier.
 * The mapping is a zeroed read-write page whose first two words record the
 * isolate's shared block registry (native-runtime shared-buffers.ts). */
export const nativeContextDomainOffset = 96;
/** Identity page word 2: the address of the isolate's shared string hold
 * table, published by its collector runtime (native-runtime
 * external-memory.ts), or 0. */
export const nativeIdentityHoldTableOffset = 16;
/** Identity page words 3 and 4: the base and byte length of the one region
 * besides the managed mapping whose pages memory-release may return (the
 * process's shared string arena), recorded once by the runtime before any
 * release in it; 0 for none. */
export const nativeIdentityReleasableBaseOffset = 24;
export const nativeIdentityReleasableLengthOffset = 32;
/** Identity page words 5-7: the isolate's shared wait registry
 * (base, byteLength, engineId), published by worker startup or lazily by
 * typed Atomics.wait/notify; 0 until initialized. */
export const nativeIdentityWaitRegistryBaseOffset = 40;
export const nativeIdentityWaitRegistryLengthOffset = 48;
export const nativeIdentityWaitRegistryEngineOffset = 56;
/** Identity page word 8: raw address of the current Worker's lifecycle record
 * (holding stop state and active wait ticket), or 0 in the main isolate. */
export const nativeIdentityWorkerRecordOffset = 64;
/** Identity page word 9: raw address of the isolate's typed SharedArrayBuffer
 * hold table (non-moving open-addressed table swept by the generational
 * collector on collection and shutdown), or 0 until first use. */
export const nativeIdentitySharedBlockHoldTableOffset = 72;
/** Identity page word 10: allocation-free runtime exhaustion code recorded by
 * the managed allocator before throwing its preallocated OOM closure, read by
 * hosted startup when an uncaught throw reaches entry (0 = none). */
export const nativeIdentityExhaustionReasonOffset = 80;
/** Identity page word 11: optional soft old-space major-collection ceiling
 * (bytes, u64) configured via `setManagedSoftLimit`, or 0 for none (default
 * `oldCapacity` ceiling). */
export const nativeIdentitySoftOldLimitOffset = 88;
/** Identity page word 12: non-zero while a perf_hooks GC observer is active
 * in this isolate, so the generational collector records completed cycles into
 * the fixed GC trace ring buffer on this identity page. Zero when inactive. */
export const nativeIdentityGcObserverActiveOffset = 96;
/** Identity page word 13: monotonically increasing sequence count of GC
 * entries written into the identity page's GC trace ring buffer. */
export const nativeIdentityGcWriteSeqOffset = 104;
/** Identity page byte offset of the fixed GC trace ring buffer: 32 slots of
 * 32 bytes each (1024 bytes, offsets 128..1151, well within a 4 KiB page).
 * Each slot holds four 64-bit integer words:
 *   +0: start timestamp in microseconds
 *   +8: duration in microseconds
 *  +16: Node GC kind (NODE_PERFORMANCE_GC_MINOR=1, NODE_PERFORMANCE_GC_MAJOR=4)
 *  +24: Node GC flags (NO=0, FORCED=4, SCHEDULE_IDLE=64) */
export const nativeIdentityGcRingOffset = 128;
export const nativeIdentityGcRingSlots = 32;
export const nativeIdentityGcRecordBytes = 32;
export const nativeIdentityGcWindowBytes =
  nativeIdentityGcRingOffset +
  nativeIdentityGcRingSlots * nativeIdentityGcRecordBytes;
export const nativeExhaustionHeapBytes = 1;
export const nativeExhaustionAllocationCapacity = 2;
/** Hosted context words holding the managed mapping's base and byte length. */
export const nativeContextManagedBaseOffset = 8;
export const nativeContextManagedLengthOffset = 32;
/** Innermost native activation record (a script entry's frame record, see
 * docs/design-general-runtime-rearchitecture.md, "Activation records"), or 0.
 * Script entries link and unlink their record; the runtime walks the chain
 * for stack-trace names and legacy caller and arguments reflection. */
export const nativeActivationTopOffset = 88;
/** A script entry's activation record in its frame: the previous record,
 * the frame pointer with the kind in its low four bits (1 with actual
 * operands, 0 with a materialized list), the callee's general pair, then the
 * actual count and the target's register actuals (general pairs). Stack
 * actuals follow the frame record (frame pointer + 16). */
export const nativeActivationRecordBytes = 32;
export const nativeActivationFrameOffset = 8;
export const nativeActivationCalleeOffset = 16;
export const nativeActivationCountOffset = nativeActivationRecordBytes;
export const nativeActivationArgumentsOffset = nativeActivationCountOffset + 8;

/** One atomic pipe write from a Tint isolate to the Node launch broker.
 * The argument is an unsigned little-endian word, followed by a reply fd. */
export const nodeWorkerLaunchRecordBytes = 12;
export const nodeWorkerLaunchReplyOffset = 8;
export const nativeHostedContextByteLength = 104;
/** The hosted entry sends this to its allocator only after the mutator
 * has returned, before reclaiming the collector's permanent storage. */
export const nativeAllocatorShutdownRequest = -1;
/** Advisory idle memory-reduction request (idle-collect): when the heap has
 * reclaimable old-space garbage or an oversized active nursery, the collector
 * runs one major collection, shrinks the nursery to its minimum, and returns
 * unused pages to the OS. No-op when already compacted/quiet. */
export const nativeAllocatorIdleRequest = -2;
/** Threaded images may accept a tagged startup record (aligned address + 1).
 * Its first word starts at zero, then startup publishes exit status + 1 after
 * releasing the worker's managed storage. Both descriptors are duplicates
 * owned by the worker. Keeping a read end prevents SIGPIPE if the parent
 * consumes the status from another wake and closes its own descriptors. */
export const nativeThreadExitWriteOffset = 8;
export const nativeThreadExitReadOffset = 16;
/** Worker-capable startup reserves a word just before the stack-map registry.
 * It points at the worker's stop state, or is zero in the main isolate. */
export const nativeWorkerStopPointerOffset = -8;
export const nativeWorkerStopStateOffset = 72;
/** Active wait-registry ticket published in the worker lifecycle record while
 * a worker thread is parked in Atomics.wait so requestStop can expire it. */
export const nativeWorkerWaitTicketOffset = 104;
/** Optional size ceilings in a worker startup record. Zero uses the image
 * default. The image retains its reserved virtual address layout. */
export const nativeWorkerStackBytesOffset = 136;
export const nativeWorkerHeapBytesOffset = 144;
/** Worker lifecycle record word recording an allocation-free native failure
 * reason (written directly by the generational allocator on heap exhaustion so
 * unwind and teardown recognize OOM without allocating or relying on cross-unit
 * closure descriptors). */
export const nativeWorkerFailureCodeOffset = 192;
/** Optional young-generation (nursery) cap in a worker startup record (bytes;
 * 0 uses the runtime's default dynamic nursery ceiling). */
export const nativeWorkerYoungBytesOffset = 200;
export const nativeWorkerFailureOutOfMemory = 1;
export const nativeWorkerStopRequested = 1;
export const nativeWorkerStopObserved = 2;
/** A tag-zero general payload reserved for managed worker interruption. */
export const nativeWorkerStopPayload = 0x54e;
/** Lowest stack pointer a managed frame may establish: the stack's low guard
 * page plus headroom. A stack overflow saves it in the engine-throw word and
 * sets it to 0 (emergency mode: no check, the guard page is the last resort)
 * so the throw path can run; the first exception landing pad reached while
 * unwinding restores it. */
export const nativeStackLimitOffset = 72;
/** Saved stack limit while a stack overflow unwinds to its first landing pad
 * (emergency mode), else 0. It never identifies the thrown value. */
export const nativeEngineThrowOffset = 80;
/** A stack overflow throws the general value with tag 0 (undefined) and this
 * payload, and so do the allocators for a request that can never fit (the
 * engine-range-error host operation); JavaScript boundaries turn it into a
 * RangeError. Every other general undefined has payload 0: general values are
 * produced only by general-none (0, 0), general-null (4, 0) and general-wrap
 * (tags 1, 2, 3, 5), and general storage is only written from such values.
 * So no JavaScript value equals it, and it keeps its identity through
 * catches, rethrows and storage. It is
 * odd, so it is never an aligned address. Code that ignores the payload sees
 * undefined. Below 2^53 so codegen materializes it exactly. */
export const nativeStackOverflowPayload = 0x15_7ac6_0f10_4b21;
/** Upper bound on the headroom above the guard page (a quarter of smaller
 * stacks); the throw and conversion path must fit in it. */
export const nativeStackHeadroomBytes = 65536;
/** Stack a C callee may use (docs/native-ffi.md, "C stack headroom"): a
 * function containing c-calls requires this much stack below its frame
 * above the stack limit at entry (frames are fixed-size, so that is the
 * stack every call site sees), on top of the headroom below the limit.
 * Overflow throws the ordinary stack-overflow RangeError before C runs. */
export const nativeCStackReserveBytes = 65536;

/** The `target-os` host operation's result: the operating system an image
 * was compiled for (PosixHostABI.os), fixed at code generation. This module
 * holds constants only: runtime images link it, so a function here would be
 * emitted into every program. */
export const nativeTargetOSDarwin = 1;
export const nativeTargetOSLinux = 2;

/** Compile-time architecture codes for the target-architecture host operation. */
export const nativeTargetArchAArch64 = 1;
export const nativeTargetArchX86_64 = 2;

/** Target policy for POSIX-shaped file and clock calls.
 * Constants, symbol names, variadic mode placement are target
 * facts; image format is separate. */
export interface PosixHostFacts {
  /** The operating system this policy describes; the `target-os` host
   * operation reports it to the compiled program. */
  readonly os: "darwin" | "linux";
  /** Other hosts can add a different publication strategy without leaking Darwin
   * protection rules into the portable code-memory contract. */
  readonly executableMemory?:
    | {
        /** One MAP_JIT mapping; writes toggle the calling thread's
         * protection (pthread_jit_write_protect_np) and invalidate the
         * instruction cache through the named library routine. */
        readonly kind: "darwin-jit";
        readonly mappingFlags: number;
        readonly writeProtectSymbol: string;
        readonly instructionCacheSymbol: string;
      }
    | {
        /** W^X through two views of one anonymous memory file: a
         * read/execute view (the published address) and a read/write view
         * that writes go through, after a read-only header page
         * (docs/native-code-loading.md, "Linux"). No page is ever writable
         * and executable. When the kernel refuses executable memory files
         * (vm.memfd_noexec=2: EACCES) the view is a single anonymous
         * read/execute mapping that each write makes read/write and then
         * read/execute again. Writes maintain the instruction cache inline
         * (CTR_EL0-sized DC CVAU/IC IVAU). Other failures report -errno;
         * there is no RWX fallback. Symbols other than these (mmap,
         * munmap, close, memmove, memcmp) are the usual libc names. */
        readonly kind: "linux-dual-mapping";
        /** memfd_create(name, flags) and its flags (MFD_CLOEXEC). */
        readonly memoryFileSymbol: string;
        readonly memoryFileFlags: number;
        /** MFD_EXEC: requests an executable file explicitly (Linux 6.3+,
         * where vm.memfd_noexec may otherwise seal it non-executable);
         * older kernels reject it with EINVAL and the file is created
         * without it. */
        readonly executableFileFlag: number;
        readonly truncateSymbol: string;
        readonly protectSymbol: string;
        /** MAP_SHARED (the writable view) and MAP_PRIVATE (the executable
         * view, which maps the file's pages until a debugger copies one on
         * write to plant a breakpoint). */
        readonly sharedFlag: number;
        readonly privateFlag: number;
        /** The address-space reservation that the header and both views
         * replace: MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE. */
        readonly reservationFlags: number;
      };
  /** Raw system-thread lifecycle. Entries obey the platform (void*) -> void*
   * ABI and must establish an isolated managed context before running Tint code.
   * No managed callback or object may be passed through this boundary. */
  readonly threads?: {
    readonly createSymbol: string;
    readonly joinSymbol: string;
  };
  /** Kernel compare-and-park/wake ABI. Callers own aligned raw 32-bit cells;
   * kernel wakeups are advisory, never ECMAScript waiter completion authority. */
  readonly parking?:
    | {
        readonly kind: "darwin-ulock";
        readonly waitSymbol: string;
        readonly wakeSymbol: string;
        readonly compareOperation: number;
        readonly noErrnoFlag: number;
        readonly wakeAllFlag: number;
      }
    | {
        /** futex(2) through the C library's variadic `syscall`: waits take
         * a relative timespec (none for an indefinite park); failures
         * report -errno like the Darwin statuses. */
        readonly kind: "linux-futex";
        readonly syscallSymbol: string;
        readonly futexSyscall: number;
        /** FUTEX_WAIT and FUTEX_WAKE with FUTEX_PRIVATE_FLAG: parked cells
         * are only shared between threads of one process. */
        readonly waitOperation: number;
        readonly wakeOperation: number;
      };
  /** How the kernel's process entry reaches the hosted entry, when the
   * image format does not call it as `main` (Mach-O's LC_MAIN does): an
   * ELF `_start` hands it to glibc's `__libc_start_main`. */
  readonly processStart?: {
    readonly kind: "glibc-start-main";
    readonly startMainSymbol: string;
  };
  /** The kernel page size (memory-page-bytes): `fixed` when every kernel
   * of the target uses one size (arm64 macOS: 16 KiB), else `query` calls
   * `symbol()` (getpagesize) for it. */
  readonly pageSize:
    | { readonly kind: "fixed"; readonly bytes: number }
    | { readonly kind: "query"; readonly symbol: string };
  /** CPUs available to the process (processor-count). `sysconf` returns
   * `symbol(name)` (the online CPU count); `affinity` calls
   * `symbol(0, maskBytes, mask)` (sched_getaffinity, 0 on success) and
   * counts the calling thread's allowed CPUs. */
  readonly processors:
    | {
        readonly kind: "sysconf";
        readonly symbol: string;
        readonly name: number;
      }
    | {
        readonly kind: "affinity";
        readonly symbol: string;
        readonly maskBytes: number;
      };
  readonly symbolPrefix: string;
  readonly errnoSymbol: string;
  readonly readFlags: number;
  readonly exclusiveFlags: number;
  readonly creationModeOnStack: boolean;
  readonly anonymousPrivateFlags: number;
  /** MAP_FIXED: combined with anonymousPrivateFlags, a mapping over an
   * existing range replaces its pages with fresh zero pages, which releases
   * them immediately (madvise MADV_FREE does not lower RSS on Darwin).
   * Targets without it cannot emit memory-release. */
  readonly fixedMappingFlag?: number;
  /** `nanoseconds`: `symbol(clockId)` returns 64-bit nanoseconds
   * (Darwin's clock_gettime_nsec_np); `timespec`: POSIX
   * `symbol(clockId, &timespec)` fills seconds and nanoseconds. */
  readonly clock: {
    readonly kind: "nanoseconds" | "timespec";
    readonly symbol: string;
    readonly monotonicId: number;
    readonly wallId: number;
  };
  /** OS entropy: `word` returns an unsigned 32-bit word (arc4random);
   * `fill` fills a buffer as `symbol(buffer, length, 0)` and returns the
   * byte count (getrandom). */
  readonly random: {
    readonly kind: "word" | "fill";
    readonly symbol: string;
  };
  /** Opt-in runtime signposts (docs/runtime-diagnostics.md). */
  readonly signposts?: HostSignpostFacility;
}
/** Host facts and the CPU/C ABI policy used by a native backend. */
export interface PosixHostABI extends PosixHostFacts {
  /** Whether the CPU implements the SHA-256 instructions (cpu-sha256):
   * `baseline` when every CPU the target runs on does (Apple silicon),
   * `hwcap` when `symbol(type) & mask` reports them (getauxval(AT_HWCAP) &
   * HWCAP_SHA2 on Linux). */
  readonly sha256Instructions:
    | { readonly kind: "baseline" }
    | {
        readonly kind: "hwcap";
        readonly symbol: string;
        readonly type: number;
        readonly mask: number;
      };
  /** Whether every CPU the target runs on implements FEAT_JSCVT (FJCVTZS:
   * ECMAScript ToInt32 of a double in one instruction), as Apple silicon
   * does. Absent: generated code converts without it. */
  readonly javascriptConversion?: { readonly kind: "baseline" };
  /** The target's C calling convention for foreign (c-call) calls; targets
   * without it cannot emit them. */
  readonly c?: CTarget;
}

/** How a target exposes runtime intervals to external tracers.
 * `darwin-os-signpost`: the main image's header, log-handle creation and an
 * os_signpost-style emitter whose name/format strings must lie in the
 * image's C-string section. `elf-usdt`: statically defined tracing probes
 * (`nop` sites described by `.note.stapsdt` notes of `provider`), which
 * perf, bpftrace and GDB attach to; no library call is involved. */
export type HostSignpostFacility =
  | {
      readonly kind: "darwin-os-signpost";
      readonly imageHeaderSymbol: string;
      readonly logCreateSymbol: string;
      readonly enabledSymbol: string;
      readonly emitSymbol: string;
    }
  | { readonly kind: "elf-usdt"; readonly provider: string };

/** Hosted context word 0: the permanent stack-map registry that collectors
 * walk the native stack with (layout: native-runtime tracing/scan.ts, which
 * repeats these constants). Each emitted module carries one safepoint table
 * per registered code range; startup registers the image's modules and JIT
 * publication registers each published module through its footer. */
export const nativeStackMapRegistryOffset = 0;
export const nativeStackMapMagic = 0x50414d53;
/** Packed tables: one word per safepoint (map word index * 2^32 + return
 * offset) and maps of full words. Collectors still read them; codegen emits
 * compact tables. */
export const nativeStackMapVersion = 2;
/** Wide tables (for modules whose offsets or records exceed the compact
 * directory's 2^32-byte and 2^23-word ranges): two words per safepoint, its
 * return offset then its map word index, and maps of full words. */
export const nativeStackMapWideVersion = 3;
/** Compact tables (docs/gc-stack-maps.md, "Tables"): a directory of
 * per-function records holding packed return offsets (4-byte instruction
 * units) and a varint stream (frame section, long-lived words as safepoint
 * runs, per-safepoint residual lists). */
export const nativeStackMapCompactVersion = 4;
/** Byte-granular compact tables for variable-length ISAs (x86-64): identical
 * to nativeStackMapCompactVersion except function start offsets and return
 * offset deltas are in bytes rather than 4-byte instruction units. */
export const nativeStackMapCompactByteVersion = 5;
/** Compact directory words: function start / 4 + record word index * 2^30. */
export const nativeStackMapRecordShift = 1073741824;
export const nativeStackMapRecordLimit = 8388608;
/** Varint stream bytes per table word (words stay below 2^53). */
export const nativeStackMapStreamBytes = 6;
/** Registry: count, capacity, walk start, the walk start's save block of
 * x19..x28 (0: unknown); then entries of code start, code byte length and
 * table address (0: transparent frames). */
export const nativeStackMapRegistryHeaderBytes = 32;
export const nativeStackMapSaveBlockOffset = 24;
/** Map register word: bit i when the frame saves x(19 + i), bit
 * nativeStackMapRegisterShift + i when x(19 + i) holds a live reference. */
export const nativeStackMapRegisterShift = 10;
export const nativeStackMapRegistryEntryBytes = 24;
/** A registry entry's table word for callback entry thunks: their frames
 * sit between C frames and Tint, and the walk resumes at the transition
 * record the thunk saved (docs/gc-stack-maps.md, "Transition records").
 * 0 is a transparent range; real tables are aligned addresses. */
export const nativeStackMapTransitionTable = 1;
/** The thunk frame's word (x29-relative) holding its transition record. */
export const nativeCallbackThunkTransitionOffset = 48;
/** Table: magic, version, then the safepoint count (wide) or function
 * count (compact), then entries (wide) or directory words (compact). */
export const nativeStackMapTableHeaderBytes = 24;
/** A module's last 16 bytes: this magic, then its table's byte offset. */
export const nativeStackMapFooterMagic = 0x544f4f46;
export const nativeStackMapFooterBytes = 16;

/** Managed object header: one word. Bits 0-47 hold the layout marker (1
 * string, 2-5 typed arrays of 1-, 2-, 4- and 8-byte elements, 6 reference
 * vector, 7 weak slot) or the address of a record or function descriptor;
 * bits 48-50 hold the kind flags (strings: 0 two-byte, 1 one-byte; arrays:
 * 0 owned, 1 borrowed, 2 view; weak slots: 0 weak, 1 ephemeron). Records,
 * functions and vectors always have flags 0, so their header equals the
 * marker or descriptor.
 * Collectors reserve bit 51 (an evacuation in progress) and bit 52 (a
 * forwarded object: the low bits hold its destination). Every header is
 * below 2^53, so runtime code reads it exactly as a number. */
export const nativeHeaderByteLength = 8;
/** Kind flags start at this bit; also the marker bit width. */
export const nativeHeaderFlagsShift = 48;
/** One kind-flag unit: 2^48. A header is marker + flags * unit. */
export const nativeHeaderFlagUnit = 281474976710656;
/** Collector-only: an evacuation claimed this object (2^51). */
export const nativeHeaderClaimed = 2251799813685248;
/** Collector-only: forwarded to the destination in the low bits (2^52). */
export const nativeHeaderForwarded = 4503599627370496;
/** Built-in layout markers are below this limit; a larger marker is the
 * address of a record or function descriptor. */
export const nativeBuiltinMarkerLimit = 32;
/** Typed-array markers. The low three bits are the element-width class (2:
 * one byte, 3: two, 4: four, 5: eight) and the bits above it the element
 * kind (nativeTypedArrayKinds), so Uint8, Uint16, Uint32 and Float64 keep
 * markers 2-5. Collectors and the cross-isolate path treat every typed
 * array as pointer-free data whose extent follows from its header, through
 * these two functions only. */
export function nativeTypedArrayMarker(marker: number): boolean {
  if (marker < 2 || marker >= nativeBuiltinMarkerLimit) return false;
  const width = marker & 7;
  return width >= 2 && width <= 5;
}
/** The element size of a typed-array marker (nativeTypedArrayMarker). */
export function nativeTypedArrayElementBytes(marker: number): number {
  return 1 << ((marker & 7) - 2);
}
/** Strings: the length in UTF-16 code units, then the code units. A
 * two-byte string (kind flags 0) stores each unit in two bytes; a one-byte
 * string (kind flag 1) stores each unit, all at most 0xFF, in one byte.
 * Strings are canonical: a string is one-byte exactly when every unit is at
 * most 0xFF, so equal strings have equal headers (docs/design-one-byte-strings.md).
 * Every string has at least nativeStringMinimumDataBytes of data space,
 * which inline comparisons read unchecked. */
export const nativeStringLengthOffset = 8;
/** The word at nativeStringLengthOffset holds the length in its low 32
 * bits and the string's index/hash field (a u32 at this offset) in its high
 * ones; readers take the length as 32 bits (the word modulo 2^32). The
 * field stays below 2^21, so the word is an exact number. It is 0 until
 * computed; `(value << 1) | 1` (odd) when the string is the canonical
 * decimal of an array index `value` below nativeStringIndexLimit (digits
 * only, no leading zero but "0" itself), as V8 caches array indices in a
 * string's hash field; `(hash << 1)` (even nonzero, with `1 <= hash <=
 * nativeStringHashMask`) holds the cached 20-bit code-unit hash. Every
 * producer writes the whole word, so a new string's field is 0. It is
 * written lazily, once, by a relaxed 32-bit store of the value its text
 * determines, and only while it is still 0; pool literals, which are
 * read-only, carry it precomputed (array index if applicable, else cached
 * hash). Copies keep it, or clear it to 0. */
export const nativeStringIndexFieldOffset = 12;
/** Array indices cached in a string's index field are below 2^20. */
export const nativeStringIndexLimit = 1048576;
/** Bit mask for the 20-bit cached string hash (stored shifted left by 1,
 * always nonzero in [1, nativeStringHashMask], so the field stays < 2^21). */
export const nativeStringHashMask = 0xfffff;
/** The index field `text` carries: `(value << 1) | 1` when `text` is the
 * canonical decimal of an array index below nativeStringIndexLimit, else
 * 0 (as for pool literals, which are precomputed). */
export function nativeStringIndexField(text: string): number {
  const length = text.length;
  if (length === 0 || length > 7) return 0;
  if (length > 1 && text.charCodeAt(0) === 48) return 0;
  let value = 0;
  for (let i = 0; i < length; i++) {
    const digit = text.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return 0;
    value = value * 10 + digit;
  }
  return value < nativeStringIndexLimit ? value * 2 + 1 : 0;
}
/** Nonzero 20-bit UTF-16 code-unit hash of `text` (in [1, 0xfffff]),
 * matching the native `string-hash` instruction across one-byte, two-byte
 * and sliced representations. */
export function nativeStringHash(text: string): number {
  let raw = 0;
  for (let i = 0; i < text.length; i++)
    raw = (Math.imul(raw, 31) + text.charCodeAt(i)) >>> 0;
  const folded = (raw ^ (raw >>> 20)) & nativeStringHashMask;
  return folded === 0 ? 1 : folded;
}
/** The precomputed offset-12 field for a read-only pool literal: its odd
 * array-index encoding when `text` is a canonical array index below
 * nativeStringIndexLimit, else its even nonzero cached hash (`hash << 1`). */
export function nativeStringLiteralField(text: string): number {
  const indexField = nativeStringIndexField(text);
  return indexField !== 0 ? indexField : nativeStringHash(text) * 2;
}
export const nativeStringDataOffset = 16;
export const nativeStringMinimumDataBytes = 8;
/** Kind flag of a one-byte string. */
export const nativeStringOneByteFlag = 1;
/** Headers of the two flat string kinds. */
export const nativeStringTwoByteHeader = 1;
export const nativeStringOneByteHeader = 281474976710657;
/** Sliced strings (kind flag 2, plus flag 1 for one-byte units) share a flat
 * parent's units, as V8's sliced strings do: the byte offset of their first
 * unit within the parent's units at nativeStringSlicedStartOffset, and the
 * flat parent at nativeStringParentOffset, an ordinary reference slot.
 * Nothing in a slice depends on its own or its parent's address. A slice
 * has at least nativeStringSlicedMinimumLength units, which must exceed
 * eight (inline compares with literals of up to eight data bytes read flat
 * data directly), and its parent's kind, so strings stay canonical. Nine,
 * the smallest allowed, made slicing fastest in a sweep of 9-32
 * (docs/results/string-slice-minimum-v1.md; V8 uses 13). Slices
 * are AArch64-only and never leave their isolate: transfers flatten them
 * (string-flatten-into). */
/** The number-string cache (V8's NumberStringCache), behind
 * numberToString: a direct-mapped table of nativeNumberStringCacheEntries
 * pairs (a number's bits, then its string). A number's entry is the low
 * bits of its truncation (saturating) plus its bits' low 32-bit word and
 * that word's upper 24 bits: like V8's index of a small integer by its low
 * bits, consecutive integers below 2^21, whose low words are zero, take
 * consecutive entries and never evict each other. The 64-bit slot starting at
 * word nativeNumberStringCacheWord (words 28..29, offset 112) of the published
 * allocation state (context +56) holds the table's 64-bit managed offset, 0
 * when there is none. The table is a one-byte string object whose units are
 * those pairs; the first store after a collection allocates it. Every
 * collection clears both words before tracing, so the table is never traced,
 * and it and any string only it references die there: no entry outlives a
 * move, and nothing is retained across collections. */
export const nativeNumberStringCacheWord = 28;
export const nativeNumberStringCacheEntries = 256;
/** The string-split cache (V8's StringSplitCache): a direct-mapped table of
 * nativeStringSplitCacheEntries 32-byte entries (string pointer, separator
 * pointer, immutable snapshot list pointer, 0). The 64-bit slot starting at
 * word nativeStringSplitCacheWord (words 30..31, offset 120) of the published
 * allocation state holds the table's 64-bit managed offset (0 when none);
 * every collection clears both words before tracing so nothing is retained
 * across collections or outlives a move. */
export const nativeStringSplitCacheWord = 30;
export const nativeStringSplitCacheEntries = 16;
/** Monotonic uint32 counter incremented at every moving collection so address-
 * hashed collections can detect reference movement and rehash in place. */
export const nativeGcEpochWord = 20;
export const nativeStringSlicedFlag = 2;
export const nativeStringSlicedStartOffset = 16;
export const nativeStringParentOffset = 24;
export const nativeStringSlicedByteLength = 32;
export const nativeStringSlicedMinimumLength = 9;
export const nativeStringSlicedTwoByteHeader = 562949953421313;
export const nativeStringSlicedOneByteHeader = 844424930131969;
/** Whether a string header is a flat string's, which owns its units. A flat
 * string's object is position-independent and pointer-free: header,
 * length and units, nothing per-isolate, so it can be copied verbatim. */
export function nativeStringIsFlat(header: number): boolean {
  return (
    header === nativeStringTwoByteHeader || header === nativeStringOneByteHeader
  );
}
/** A flat string's byte extent (header, length and at least
 * nativeStringMinimumDataBytes of units, padded to the 8-byte allocation
 * granule) from its header and length alone, or -1 when the header is not
 * a flat string's (slices and other objects). */
export function nativeFlatStringExtent(header: number, length: number): number {
  if (!nativeStringIsFlat(header)) return -1;
  const bytes =
    nativeStringDataOffset +
    nativeStringDataBytes(length, header === nativeStringOneByteHeader);
  return bytes + ((8 - (bytes % 8)) % 8);
}
/** Data bytes of a string with `units` code units of the given width. */
export function nativeStringDataBytes(units: number, oneByte: boolean): number {
  const bytes = oneByte ? units : units * 2;
  return bytes < nativeStringMinimumDataBytes
    ? nativeStringMinimumDataBytes
    : bytes;
}
/** Typed arrays and reference vectors: element count (vectors: capacity),
 * then the data address (vectors: a reserved zero word); owned elements
 * follow inline. A view holds its owner after the data address. */
export const nativeArrayLengthOffset = 8;
export const nativeArrayDataOffset = 16;
export const nativeArrayInlineOffset = 24;
export const nativeArrayOwnerOffset = 24;
/** Extents of borrowed arrays and views. */
export const nativeArrayBorrowedByteLength = 24;
export const nativeArrayViewByteLength = 40;
