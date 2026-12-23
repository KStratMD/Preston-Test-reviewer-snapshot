function freezeGraph(value: unknown, visited: WeakSet<object>): void {
  if (value === null || typeof value !== 'object' || visited.has(value)) return;
  visited.add(value);
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const child of Object.values(value)) freezeGraph(child, visited);
}

/** Freezes plain objects and arrays in place, including enumerable descendants of already-frozen objects. */
export function deepFreeze<T>(value: T): T {
  freezeGraph(value, new WeakSet());
  return value;
}
/** The invariant every public document must satisfy: retained baselines and imported originals are deeply frozen. */
export function freezeHistory<T extends { history: { baselines: unknown[] }; attachments: unknown[] }>(doc: T): T {
  const visited = new WeakSet<object>();
  for (const baseline of doc.history.baselines) freezeGraph(baseline, visited);
  for (const attachment of doc.attachments) freezeGraph(attachment, visited);
  return doc;
}
