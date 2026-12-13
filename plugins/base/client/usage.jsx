import { readJsonResponse } from './http-response.mjs';
import React, { useEffect, useState } from 'react';
import { Modal, Tooltip, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './usage.css';
import themeCss from './usage-theme.css';
import { UIIcon } from './iconsax.jsx';
import { formatTokens } from './usage-state.mjs';
import { UsageCharts } from './usage-chart.jsx';
import { Loading } from '../../shared/client/ui/loading.jsx';
const names = { codex: 'Codex', claude: 'Claude Code', pi: 'Pi', opencode: 'OpenCode', gemini: 'Gemini CLI', grok: 'Grok Build', mcode: 'MiniMax Code', harness: 'Harness' };
const sources = { harness: 'Harness 会话', 'official-harness': 'Harness 会话', commander: 'BenchGo', 'commander-native': 'BenchGo', 'native-history': '本机工具日志', machine: '本机工具日志' };
const numberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const timeFormatter = new Intl.DateTimeFormat('zh-CN', {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const number = value => value == null ? '未提供' : numberFormatter.format(value);
const syncing = value => value?.coverage?.state === 'scanning' || value?.coverage?.historyState === 'scanning';
const date = value => { const day = new Date(value); return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-'); };
function range(days) { const end = new Date(); end.setHours(0, 0, 0, 0); const start = new Date(end); start.setDate(start.getDate() - days + 1); return { start: date(start), end: date(end) }; }
const pieColors = ['#4d6bfe', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4'];
function UsageGroups({ groups }) {
  const measured = groups.filter(group => group.totalTokens != null), total = measured.length ? measured.reduce((sum, group) => sum + group.totalTokens, 0) : null; let cursor = 0;
  const stops = groups.map((group, index) => { const start = cursor; cursor += total ? (group.totalTokens || 0) / total * 360 : 0; return `${pieColors[index % pieColors.length]} ${start}deg ${cursor}deg`; }).join(', ');
  return <div className="cmd-usage-groups"><div className="cmd-usage-pie-panel"><div className="cmd-usage-pie" style={{ background: total ? `conic-gradient(${stops})` : 'color-mix(in srgb,currentColor 10%,transparent)' }} role="img" aria-label="工具与模型 Token 占比"><span>{formatTokens(total)}<small>Token</small></span></div><div className="cmd-usage-pie-legend">{groups.slice(0, 6).map((group, index) => <span key={JSON.stringify([group.tool, group.model])}><i style={{ background: pieColors[index % pieColors.length] }} />{names[group.tool] || group.tool}</span>)}</div></div><div className="cmd-usage-table-wrap"><table><thead><tr><th>工具 / 模型</th><th>记录</th><th>Token</th><th>缓存读取</th><th>命中率</th><th>Tokens/s</th></tr></thead><tbody>{groups.map(group => <tr key={JSON.stringify([group.tool, group.model])}><td><strong>{names[group.tool] || group.tool}</strong><small>{group.model || '模型未提供'}</small></td><td>{group.calls}</td><td>{formatTokens(group.totalTokens)}</td><td>{formatTokens(group.cacheReadTokens)}</td><td>{group.cacheHitRate === null ? '未提供' : (group.cacheHitRate * 100).toFixed(1) + '%'}</td><td>{number(group.tokensPerSecond)}</td></tr>)}</tbody></table>{!groups.length && <div className="cmd-usage-empty">这个时间段还没有用量记录</div>}</div></div>;
}

export function UsageLauncher() { return <Tooltip label="用量统计" side="top" gap={10} delayMs={450} portal><button type="button" className="cmd-archive-launcher" aria-label="用量统计" aria-haspopup="dialog" onClick={() => document.dispatchEvent(new Event('commander:usage'))}><span className="cmd-usage-bars" aria-hidden="true"><i /><i /><i /></span></button></Tooltip>; }
export function mountUsageStyle(ctx) { const style = document.createElement('style'); style.textContent = css + themeCss; document.head.append(style); ctx.effect(() => () => style.remove()); }
export function UsageDialog() {
  const [view, setView] = useState('overview'), [page, setPage] = useState(1);
  const pageSize = 50;
  const [open, setOpen] = useState(false), [days, setDays] = useState(1), [dates, setDates] = useState(() => range(1));
  const [result, setResult] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [reload, setReload] = useState(0);
  const refreshRequested = React.useRef(false);
  const cache = React.useRef(new Map());
  const requestKey = dates.start + ':' + dates.end + ':' + page;
  const data = result?.key === requestKey ? result.value : null;
  useEffect(() => { const show = () => setOpen(true); document.addEventListener('commander:usage', show); return () => document.removeEventListener('commander:usage', show); }, []);
  useEffect(() => {
    if (!open) return; const controller = new AbortController(); let timer;
    const start = new Date(dates.start + 'T00:00:00'), end = new Date(dates.end + 'T00:00:00'); end.setDate(end.getDate() + 1);
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || end <= start) { setError('请选择有效起止日期'); setResult(null); setBusy(false); return; }
    const refresh = refreshRequested.current; refreshRequested.current = false;
    if (refresh) cache.current.clear();
    const cached = cache.current.get(requestKey);
    setError('');
    if (cached) setResult({ key: requestKey, value: cached.value });
    if (!refresh && cached && !syncing(cached.value) && !cached.value.error && !cached.value.partial && Date.now() - cached.time < 5000) { setBusy(false); return; }
    const url = new URL('api/commander/usage', document.baseURI);
    const input = { start: start.toISOString(), end: end.toISOString(), page, pageSize, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    const load = async (force = false) => {
      setBusy(true);
      try {
        const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...input, ...(force ? { refresh: true } : {}) }), signal: controller.signal });
        const value = await readJsonResponse(response, url);
        if (controller.signal.aborted) return;
        if (syncing(value) || syncing(cache.current.get(requestKey)?.value)) cache.current.clear();
        cache.current.delete(requestKey);
        cache.current.set(requestKey, { value, time: Date.now() });
        if (cache.current.size > 12) cache.current.delete(cache.current.keys().next().value);
        setResult({ key: requestKey, value }); setError(value.error || '');
        if (syncing(value) && !value.error) timer = setTimeout(() => load(), 1000);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message);
      } finally { if (!controller.signal.aborted) setBusy(false); }
    };
    void load(refresh);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [open, dates.start, dates.end, reload, page, requestKey]);
  return <Modal className="cmd-usage-modal" open={open} onClose={() => setOpen(false)} title="用量统计" closeLabel="关闭" description="按工具和模型查看真实用量"><div className="cmd-usage" aria-busy={busy}><div className="cmd-usage-toolbar"><div className="cmd-usage-presets">{[1, 3, 7, 15, 30].map(value => <button type="button" key={value} data-selected={days === value} onClick={() => { setDays(value); setPage(1); setDates(range(value)); }}>{value === 1 ? '今天' : value + ' 天'}</button>)}<button type="button" data-selected={days === null} onClick={() => setDays(null)}>自定义</button></div><div className="cmd-usage-toolbar-right"><div className="cmd-usage-segment" role="tablist" aria-label="用量视图" data-view={view}><span className="cmd-usage-segment-thumb" aria-hidden="true" />{[["overview", "概览"], ["history", "详细使用记录"]].map(([id, label]) => <button id={"usage-tab-" + id} key={id} type="button" role="tab" aria-selected={view === id} aria-controls={"usage-panel-" + id} onClick={() => setView(id)}>{label}</button>)}</div><Tooltip label="刷新" portal><button type="button" className="cmd-usage-refresh" aria-label="刷新用量统计" aria-busy={busy} disabled={busy} onClick={() => { refreshRequested.current = true; setReload(value => value + 1); }}><IconRefreshOutlineRegular size={16} /></button></Tooltip></div></div>{days === null && <div className="cmd-usage-dates"><label>起始日期<input type="date" value={dates.start} max={dates.end} onChange={event => { setPage(1); setDates(value => ({ ...value, start: event.target.value })); }} /></label><span>至</span><label>结束日期<input type="date" value={dates.end} min={dates.start} onChange={event => { setPage(1); setDates(value => ({ ...value, end: event.target.value })); }} /></label></div>}{error && <div role="alert" className="cmd-error">{error} <button type="button" onClick={() => { cache.current.delete(requestKey); setReload(value => value + 1); }}>重试</button></div>}{busy && <Loading compact={!!data} label={data ? "正在刷新用量统计…" : "正在加载用量统计…"} />}{data && <>{data.devices?.length > 0 && <p className="cmd-usage-note">组内设备 {data.devices.map(device => device.name).join("、")}</p>}{data.partial && <p className="cmd-usage-note" role="status">部分设备的用量不可用，汇总不完整。</p>}{syncing(data) && <p className="cmd-usage-note" role="status">正在同步历史用量，已采集数据会持续更新…</p>}<div role="tabpanel" id="usage-panel-overview" aria-labelledby="usage-tab-overview" hidden={view !== "overview"} className="cmd-usage-panel"><div className="cmd-usage-cards"><Metric label="Token 总计" value={formatTokens(data.summary.totalTokens)} /><Metric label="输入 / 输出" value={formatTokens(data.summary.inputTokens) + ' / ' + formatTokens(data.summary.outputTokens)} /><Metric label="缓存命中" value={data.summary.cacheHitRate === null ? '未提供' : (data.summary.cacheHitRate * 100).toFixed(1) + '%'} /><Metric label="Tokens / 秒" value={number(data.summary.tokensPerSecond)} /></div>{data.summary.incompleteCalls > 0 && <p className="cmd-usage-note" role="status">部分记录未提供；仅汇总已知用量。</p>}<UsageCharts timeline={data.timeline} /><h3>工具与模型</h3><UsageGroups groups={data.groups} /></div><div role="tabpanel" id="usage-panel-history" aria-labelledby="usage-tab-history" hidden={view !== "history"} className="cmd-usage-panel"><h3>使用记录</h3><div className="cmd-usage-table-wrap cmd-usage-history-table"><table aria-label="详细使用记录"><thead><tr><th>时间</th><th>工具</th><th>模型</th><th>输入</th><th>输出</th><th>总 Token</th><th>缓存读取</th><th>状态</th><th>来源</th></tr></thead><tbody>{data.records.map(row => <tr key={row.id}><td>{timeFormatter.format(new Date(row.time))}</td><td>{names[row.tool] || row.tool}</td><td className="cmd-usage-model-cell">{row.model || '未提供'}</td><td>{formatTokens(row.inputTokens)}</td><td>{formatTokens(row.outputTokens)}</td><td className="cmd-usage-total-cell">{formatTokens(row.totalTokens)}</td><td>{formatTokens(row.cacheReadTokens)}</td><td>{({completed:'完成',idle:'就绪',running:'运行中',failed:'失败',cancelled:'已停止',error:'失败'})[row.status] || row.status || '未提供'}</td><td>{sources[row.source] || row.source || '未标注'}</td></tr>)}</tbody></table>{!data.records.length && <div className="cmd-usage-empty">这个时间段还没有使用记录</div>}</div><nav className="cmd-usage-pagination" aria-label="使用记录分页"><span></span><div><button type="button" disabled={busy || data.page <= 1} aria-label="上一页" onClick={() => setPage(Math.max(1, data.page - 1))}><UIIcon name="chevronLeft" size={14} /></button><span aria-live="polite">{data.page || 1} / {data.pageCount || 1}</span><button type="button" disabled={busy || data.page >= data.pageCount} aria-label="下一页" onClick={() => setPage(data.page + 1)}><UIIcon name="chevronLeft" size={14} className="cmd-page-next" /></button></div></nav></div></>}</div></Modal>;
}
function Metric({ label, value }) { return <div className="cmd-usage-metric"><small>{label}</small><strong>{value}</strong></div>; }
