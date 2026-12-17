declare module "node:v8" {
  import type { Buffer } from "node:buffer";

  export class Serializer {
    writeHeader(): void;
    writeValue(value: unknown): boolean;
    releaseBuffer(): Buffer;
    writeUint32(value: number): void;
    writeUint64(hi: number, lo: number): void;
    writeDouble(value: number): void;
    writeRawBytes(buffer: ArrayBufferView): void;
  }
  export class Deserializer {
    constructor(buffer: ArrayBufferView);
    readHeader(): boolean;
    readValue(): unknown;
    readUint32(): number;
    readUint64(): [number, number];
    readDouble(): number;
    readRawBytes(length: number): Buffer;
  }
  export class DefaultSerializer extends Serializer {}
  export class DefaultDeserializer extends Deserializer {}
  export function serialize(value: unknown): Buffer;
  export function deserialize(buffer: ArrayBufferView): unknown;
  export interface HeapStatistics {
    total_heap_size: number;
    total_heap_size_executable: number;
    total_physical_size: number;
    total_available_size: number;
    used_heap_size: number;
    heap_size_limit: number;
    malloced_memory: number;
    peak_malloced_memory: number;
    does_zap_garbage: number;
    number_of_native_contexts: number;
    number_of_detached_contexts: number;
    total_global_handles_size: number;
    used_global_handles_size: number;
    external_memory: number;
  }
  export interface HeapSpaceStatistics {
    space_name: string;
    space_size: number;
    space_used_size: number;
    space_available_size: number;
    physical_space_size: number;
  }
  export interface HeapCodeStatistics {
    code_and_metadata_size: number;
    bytecode_and_metadata_size: number;
    external_script_source_size: number;
    cpu_profiler_metadata_size: number;
  }
  export function getHeapStatistics(): HeapStatistics;
  export function getHeapSpaceStatistics(): HeapSpaceStatistics[];
  export function getHeapCodeStatistics(): HeapCodeStatistics;
  export function cachedDataVersionTag(): number;
  export function setFlagsFromString(flags: string): void;
  export const startupSnapshot: {
    isBuildingSnapshot(): boolean;
  };
  const v8: Omit<typeof import("node:v8"), "default">;
  export default v8;
}
