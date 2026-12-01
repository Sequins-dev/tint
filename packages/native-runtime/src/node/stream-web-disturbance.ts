// Locking is reversible. Reading or canceling permanently disturbs the stream.
const disturbed = new WeakSet<object>();

export function isReadableStreamDisturbed(stream: object): boolean {
  return disturbed.has(stream);
}

export function disturbReadableStream(stream: object): void {
  disturbed.add(stream);
}
