const totals = ['calls', 'inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'incompleteCalls', 'measuredCalls', 'cacheHitTokens', 'cachePromptTokens', 'timedOutputTokens', 'durationMs'];

const addKnown = values => {
  const known = values.filter(Number.isFinite);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
};

function mergeSummaries(summaries) {
  const merged = Object.fromEntries(totals.map(field => [field, addKnown(summaries.map(summary => summary[field]))]));
  const context = summaries.reduce((largest, summary) => summary.contextTokens !== null
    && (largest.contextTokens === null || summary.contextTokens > largest.contextTokens) ? summary : largest,
  { contextTokens: null, contextWindow: null });
  return {
    ...merged, calls: merged.calls ?? 0, incompleteCalls: merged.incompleteCalls ?? 0, measuredCalls: merged.measuredCalls ?? 0,
    contextTokens: context.contextTokens, contextWindow: context.contextWindow,
    cacheHitRate: merged.cachePromptTokens > 0 && merged.cacheHitTokens !== null ? merged.cacheHitTokens / merged.cachePromptTokens : null,
    tokensPerSecond: merged.durationMs > 0 ? merged.timedOutputTokens * 1000 / merged.durationMs : null,
  };
}

export const compareUsageTimes = (a, b) => Date.parse(b.time) - Date.parse(a.time);

function validPage(value, page, pageSize) {
  if (!Number.isSafeInteger(value?.recordCount) || value.recordCount < 0) return false;
  const length = Math.min(pageSize, Math.max(0, value.recordCount - (page - 1) * pageSize));
  return value.page === page && typeof value.snapshot === 'string'
    && Array.isArray(value.records) && value.records.length === length;
}

export async function groupUsage(input, local, scope, signal) {
  const firstInput = { ...input, page: 1, pageSize: 100 };
  const first = local(firstInput);
  const sources = [{ value: first, records: first.records, id: scope.localId }];
  const peers = scope.devices.filter(device => device.read);
  let partial = !!first.error;
  let syncing = false, cursor = 0;
  await Promise.all(Array.from({ length: Math.min(peers.length, 4) }, async () => {
    while (cursor < peers.length) {
      const peer = peers[cursor++];
      try {
        const value = await peer.read(firstInput, signal);
        if (!validPage(value, 1, firstInput.pageSize) || !value.summary || !Array.isArray(value.groups)
          || value.timeline?.interval !== first.timeline.interval || value.timeline?.timeZone !== first.timeline.timeZone
          || !Array.isArray(value.timeline.buckets) || value.timeline.buckets.length !== first.timeline.buckets.length
          || value.timeline.buckets.some((bucket, index) => bucket?.time !== first.timeline.buckets[index].time)) {
          throw new Error('设备用量响应无效');
        }
        sources.push({ value, records: value.records, id: peer.id, read: peer.read });
      } catch {
        signal?.throwIfAborted();
        partial = true;
      }
    }
  }));
  sources.sort((a, b) => a.id.localeCompare(b.id));
  const { page = 1, pageSize = 50 } = input;
  const cap = Math.min(page, Math.max(1, Math.ceil(sources.reduce((n, { value }) => n + value.recordCount, 0) / pageSize))) * pageSize;
  cursor = 0;
  await Promise.all(Array.from({ length: Math.min(sources.length, 4) }, async () => {
    while (cursor < sources.length) {
      const source = sources[cursor++];
      const { value } = source;
      syncing ||= value.coverage?.state === 'scanning' || value.coverage?.historyState === 'scanning';
      partial ||= !!value.error || value.coverage?.state === 'error' || value.coverage?.historyState === 'error';
      const read = source.read || local;
      try {
        const pages = Math.ceil(Math.min(cap, value.recordCount) / firstInput.pageSize);
        if (pages < 2) continue;
        const records = [...source.records];
        for (let nextPage = 2; nextPage <= pages; nextPage++) {
          const next = await read({ ...firstInput, page: nextPage, refresh: false }, signal);
          if (!validPage(next, nextPage, firstInput.pageSize) || next.snapshot !== value.snapshot || next.recordCount !== value.recordCount) {
            throw new Error('设备用量记录已更新');
          }
          records.push(...next.records);
        }
        source.records = records;
      } catch {
        signal?.throwIfAborted();
        source.incomplete = true;
        partial = true;
      }
    }
  }));
  signal?.throwIfAborted();
  scope.assertCurrent();
  const available = sources.filter(source => !source.incomplete);
  const groups = new Map();
  for (const { value } of available) for (const group of value.groups) {
    const key = JSON.stringify([group.tool, group.model]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(group);
  }
  const recordCount = available.reduce((n, { value }) => n + value.recordCount, 0);
  const pageCount = Math.max(1, Math.ceil(recordCount / pageSize)), currentPage = Math.min(page, pageCount);
  const records = available.flatMap(source => source.records.map((row, index) => ({ ...row, id: source.id + ':' + index }))).sort(compareUsageTimes);
  const buckets = first.timeline.buckets.map((bucket, index) => {
    const matches = available.map(({ value }) => value.timeline.buckets[index]).filter(row => row?.time === bucket.time);
    const calls = matches.reduce((n, row) => n + row.calls, 0);
    const measuredCalls = matches.reduce((n, row) => n + row.measuredCalls, 0);
    return { time: bucket.time, calls, measuredCalls, totalTokens: calls ? addKnown(matches.filter(row => row.measuredCalls).map(row => row.totalTokens)) : 0 };
  });
  return {
    start: first.start, end: first.end, timeline: { ...first.timeline, buckets },
    summary: mergeSummaries(available.map(({ value }) => value.summary)),
    groups: [...groups.values()].map(rows => ({ tool: rows[0].tool, model: rows[0].model, ...mergeSummaries(rows) })),
    page: currentPage, pageSize, pageCount, recordCount, records: records.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    error: first.error, coverage: { state: syncing ? 'scanning' : 'idle' }, partial,
    devices: scope.devices.map(({ id, name }) => ({ id, name })),
  };
}
