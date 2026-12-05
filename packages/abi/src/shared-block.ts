/** Scalar-only engine-lifetime shared registry ABI. All cells are aligned uint64;
 * no control/payload mapping contains a managed pointer. Handles are positive
 * 1-based descriptor indices; freed descriptors are recycled through the
 * intrusive free list once their reference count reaches zero, and overflow
 * descriptor segments chain off the registry header without a fixed lifetime cap.
 * The mapping-derived engine identity is private runtime metadata, never a Script
 * address capability. Publication, refcounts and quotas are authoritative here,
 * independently of moving service/wrapper objects. */
export const sharedRegistryMagic = 0x54425331;
export const sharedRegistryHeaderBytes = 96;
export const sharedRegistryMagicOffset = 0;
export const sharedRegistryEngineOffset = 8;
export const sharedRegistryBlockLimitOffset = 16;
export const sharedRegistryReservationLimitOffset = 24;
export const sharedRegistryPageSizeOffset = 32;
export const sharedRegistryPublishedCountOffset = 40;
export const sharedRegistryReservedBytesOffset = 48;
export const sharedRegistryLockOffset = 56;
export const sharedRegistryFreeHeadOffset = 64;
export const sharedRegistryLiveCountOffset = 72;
export const sharedRegistrySegmentCapacityOffset = 80;
export const sharedRegistryNextSegmentOffset = 88;
export const sharedSegmentHeaderBytes = 8;
export const sharedSegmentNextOffset = 0;
export const sharedBlockDescriptorBytes = 72;
export const sharedBlockStateOffset = 0;
export const sharedBlockAddressOffset = 8;
export const sharedBlockReservationOffset = 16;
export const sharedBlockMaximumOffset = 24;
export const sharedBlockLengthOffset = 32;
export const sharedBlockGrowableOffset = 40;
export const sharedBlockRefsOffset = 48;
export const sharedBlockNextFreeOffset = 56;
export const sharedBlockGenerationOffset = 64;
export const sharedBlockFree = 0;
export const sharedBlockPublished = 1;
