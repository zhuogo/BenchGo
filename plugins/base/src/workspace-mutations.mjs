const pending = new WeakMap();

/** Serialize BenchGo filesystem and registration changes for one Host registry. */
export function serializeWorkspaceMutation(registry, operation) {
  const previous = pending.get(registry) ?? Promise.resolve();
  const result = previous.then(operation);
  pending.set(registry, result.catch(() => {}));
  return result;
}
