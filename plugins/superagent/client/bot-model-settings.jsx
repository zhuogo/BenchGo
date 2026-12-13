import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { assistantModelCatalog } from '../../base/client/model-catalog.mjs';
import { providerOption } from '../../base/client/provider-brand-icon.jsx';
import { CustomSelect } from '../../shared/client/custom-select.jsx';
import { Button } from '../../shared/client/ui/button.jsx';
import { Disclosure } from '../../shared/client/ui/collapsible.jsx';
import { Loading } from '../../shared/client/ui/loading.jsx';
import { UIIcon } from '../../base/client/iconsax.jsx';
import { groupBotRef } from './group-bot-chat.jsx';

const targetKey = bot => JSON.stringify([bot.hostId, bot.hostGeneration, bot.id]);
const modelKey = model => model ? JSON.stringify([model.providerId, model.modelId]) : '';

export function BotModelSettings({ api }) {
  const [open, setOpen] = useState(false);
  return <Disclosure open={open} onOpenChange={setOpen} className="ba-model-section ba-bot-model-settings"
    title={<span className="ba-model-section-title"><UIIcon name="userlib" size={18} />BOT 模型偏好</span>}
    description="未设置时继承 BOT 所属设备的 Router 模型">
    {open && <BotModelDirectory api={api} />}
  </Disclosure>;
}

function BotModelDirectory({ api }) {
  const [bots, setBots] = useState([]);
  const [selected, setSelected] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reload = () => { setLoading(true); setError(''); setAttempt(value => value + 1); };
  useEffect(() => {
    const refresh = () => setAttempt(value => value + 1);
    document.addEventListener('benchgo:bot-model-changed', refresh);
    return () => document.removeEventListener('benchgo:bot-model-changed', refresh);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api('listBots', {}, controller.signal).then(rows => {
      if (controller.signal.aborted) return;
      setBots(rows);
      setSelected(value => rows.some(bot => targetKey(bot) === value) ? value : rows[0] ? targetKey(rows[0]) : '');
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [api, attempt]);
  const bot = bots.find(row => targetKey(row) === selected);
  return <section aria-label="BOT 模型偏好">
    <div className="ba-bot-model-controls">
      <CustomSelect aria-label="BOT" placeholder="选择 BOT" searchable value={selected} disabled={!bots.length || loading}
        options={bots.map(row => ({ value: targetKey(row), label: row.name, detail: row.hostName,
          selectedLabel: row.hostName ? `${row.name} · ${row.hostName}` : row.name, searchText: [row.name, row.hostName].join(' ') }))}
        onChange={setSelected} />
      <Button variant="ghost" onClick={reload} disabled={loading}>刷新 BOT</Button>
    </div>
    {loading && <Loading label="正在读取 BOT 目录" compact />}
    {error && <p className="ba-model-feedback" data-error="true" role="alert">{error}</p>}
    {!bots.length && !loading && !error && <p className="ba-model-feedback" role="status">暂无 BOT</p>}
    {bot && <BotModelEditor key={selected} bot={bot} api={api} disabled={loading || !!error}
      onSaved={modelPreference => setBots(rows => rows.map(row => targetKey(row) === selected ? { ...row, modelPreference } : row))}
      onConflict={reload} />}
  </section>;
}

function BotModelEditor({ bot, api, disabled, onSaved, onConflict }) {
  const offline = bot.online === false;
  const remote = bot.local === false;
  const target = groupBotRef(bot);
  const saved = bot.modelPreference;
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const [catalog, setCatalog] = useState(null);
  const [catalogError, setCatalogError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const revision = useSyncExternalStore(assistantModelCatalog.subscribe, assistantModelCatalog.getSnapshot);
  useEffect(() => {
    if (offline) return;
    const controller = new AbortController();
    setCatalog(null);
    setCatalogError('');
    const load = remote ? api('botModelCatalog', target, controller.signal) : assistantModelCatalog.load();
    load.then(next => {
      if (!controller.signal.aborted) setCatalog(next);
    }).catch(cause => {
      if (!controller.signal.aborted) setCatalogError(cause.message);
    });
    return () => controller.abort();
  }, [api, target.botId, target.hostId, target.hostGeneration, remote, offline, revision, attempt]);
  const value = draft ? draft.model : saved?.model;
  const providers = (catalog?.providers || []).filter(provider => provider.available !== false && !provider.id.startsWith('commander-'));
  const labels = new Map(providers.map(provider => [provider.id, providerOption(provider)]));
  const options = (catalog?.models || []).flatMap(row => {
    const provider = labels.get(row.provider);
    if (!provider) return [];
    const model = { providerId: row.provider, modelId: row.id };
    return [{ value: modelKey(model), model, label: row.name || row.id, icon: provider.icon,
      selectedLabel: `${provider.label} / ${row.id}`,
      detail: `${row.provider} / ${row.id}`, searchText: [row.name, row.id, provider.label, row.provider].join(' ') }];
  });
  if (value && !options.some(option => option.value === modelKey(value))) {
    options.push({ value: modelKey(value), label: value.modelId, detail: value.providerId, disabled: true,
      selectedLabel: catalog ? `${value.modelId} · 不可用` : value.modelId });
  }
  options.unshift({ value: '', model: null, label: '继承 Router 默认' });
  const currentRevision = saved?.revision ?? 0;
  const dirty = modelKey(value) !== modelKey(saved?.model);
  const conflict = dirty && draft.revision !== currentRevision;
  const select = key => {
    const option = options.find(row => row.value === key);
    setDraft({ model: option.model, revision: currentRevision });
    setSaveError('');
    setNotice('');
  };
  async function save() {
    setBusy(true); setSaveError(''); setNotice('');
    try {
      const { model, revision } = await api('setBotModel', { ...target, model: value, revision: draft.revision });
      onSaved({ model, revision });
      setDraft(null);
      setNotice('已保存');
      document.dispatchEvent(new Event('benchgo:bot-model-changed'));
      document.dispatchEvent(new Event('benchgo:assistant-changed'));
    } catch (cause) {
      setSaveError(cause.message);
      if (cause.serverCode === 'REVISION_CONFLICT' || cause.code === 'REVISION_CONFLICT') onConflict();
    } finally { setBusy(false); }
  }
  const blocked = busy || disabled || offline;
  return <>
    <div className="ba-bot-model-controls">
      <CustomSelect aria-label="偏好模型" searchable value={modelKey(value)} options={options} disabled={blocked}
        onChange={select} />
      <Button onClick={save} disabled={blocked || !dirty || conflict || !!value && !options.some(option => option.value === modelKey(value) && !option.disabled)}>
        {busy ? '保存中…' : '保存偏好'}
      </Button>
      {dirty && <Button variant="ghost" disabled={busy} onClick={() => { setDraft(null); setSaveError(''); }}>取消修改</Button>}
    </div>
    {offline ? <p className="ba-model-feedback" role="status">所属设备离线，恢复连接后可修改。</p>
      : catalogError ? <p className="ba-model-feedback" data-error="true" role="alert"><span>读取模型目录失败：{catalogError}</span><Button variant="ghost" onClick={() => setAttempt(value => value + 1)}>重试</Button></p>
        : !catalog ? <Loading label="正在读取 BOT 模型目录" compact /> : options.length === 1 && <p className="ba-model-feedback" role="status">所属设备暂无可选模型。</p>}
    {saveError && <p className="ba-model-feedback" data-error="true" role="alert">{saveError}</p>}
    {conflict && <p className="ba-model-feedback" role="status">已读取最新设置，请重新选择，或取消修改以查看当前偏好。</p>}
    {notice && <p className="ba-model-feedback" role="status">{notice}</p>}
  </>;
}
