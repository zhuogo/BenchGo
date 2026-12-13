/** Keep the tool registry in step with saved media settings. */
export async function includeMediaTools(scope, generation, definitions, owner) {
  if (!scope.tools?.include || !generation) return;
  let available = new Map();
  let revision = 0;
  let disposed = false;
  const refresh = async () => {
    const current = ++revision;
    const entries = await Promise.all(definitions.map(async ({ when, ...definition }) => {
      try { return await when() ? [definition.name, definition] : undefined; }
      catch (error) { scope.logger?.warn?.('媒体工具状态读取失败：%o', error); }
    }));
    if (disposed || current !== revision) return;
    // Keep a definition's identity while it stays available across settings saves.
    available = new Map(entries.filter(Boolean).map(([name, definition]) => [name, available.get(name) ?? definition]));
    scope.emit?.('tools/change');
  };
  scope.tools.include({
    get: (name, agent) => !owner || agent === owner || agent === undefined ? available.get(name) : undefined,
    getAll: agent => !owner || agent === owner || agent === undefined ? [...available.values()] : [],
  });
  const stop = generation.subscribeSettings?.(() => {
    void refresh().catch(error => {
      for (const cause of error instanceof AggregateError ? error.errors : [error]) {
        scope.logger?.warn?.('媒体工具状态更新失败：%o', cause);
      }
    });
  });
  scope.effect(() => () => { disposed = true; stop?.(); });
  await refresh();
}
