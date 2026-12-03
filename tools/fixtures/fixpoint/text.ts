function fnv1a(bytes: Uint8Array): number {
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    hash = hash ^ (bytes[i] ?? 0);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

export function runTextCheck(): number {
  const parts: string[] = [
    "tint",
    "fixpoint",
    "café",
    "世界",
    "stage1-eq-node",
  ];
  let combined = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined) continue;
    if (i > 0) combined += "|";
    combined += part;
  }
  const encoded = new TextEncoder().encode(combined);
  const decoded = new TextDecoder().decode(encoded);
  if (decoded !== combined) return 0;
  const sliced = combined.slice(5, 13);
  if (sliced !== "fixpoint") return 0;
  return fnv1a(encoded);
}
