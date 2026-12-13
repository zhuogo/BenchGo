import { Loading } from '../../shared/client/ui/loading.jsx';
import { useConfirmation } from '../../shared/client/ui/confirmation.jsx';
import { Disclosure } from '../../shared/client/ui/collapsible.jsx';
import { Button } from '../../shared/client/ui/button.jsx';
import { ModelSettings } from './model-settings.jsx';
import { BotModelSettings } from './bot-model-settings.jsx';
import modelSettingsCss from './model-settings.css';
import { retainAssistantSession, assistantBackgroundSessions } from './session-retain.mjs';
import { roleModelConfigPatch, validateModelSettings } from './model-settings.mjs';
import React, { useCallback, useEffect, useRef, useState, useId, useSyncExternalStore } from 'react';
import { Menu, Modal, Tooltip, IconPinOutlineMedium, IconPinFillMedium, IconArchiveOutlineMedium, IconArchiveOffOutlineMedium, IconEllipsisOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives';
import { UIIcon as BaseIcon } from '../../base/client/iconsax.jsx';
import { BrandLogo } from '../../link/client/brand.jsx';
import { readJsonResponse } from '../../base/client/http-response.mjs';
import { openSettingsSection } from '../../base/client/settings-shell.mjs';
import { perfTrace } from '../../shared/client/perf-trace.mjs';
import { structuralShare } from './structural-share.mjs';
import { assistantModelCatalog, pickerCatalog } from '../../base/client/model-catalog.mjs';
import { providerOption } from '../../base/client/provider-brand-icon.jsx';
import { prioritizeRouterGo } from '../../base/client/provider-options.mjs';
import { routerGo } from '../../base/shared/builtin-providers.mjs';
import { reasoningLevelLabels } from '../../base/client/model-reasoning-state.mjs';
import { ModelEffortPicker } from '../../base/client/model-effort-picker.jsx';
import { ToolBrandIcon } from '../../base/client/tool-brand-icon.jsx';
import css from './style.css';
import documentsCss from './documents.css';
import { AssistantCard } from './card.jsx';
import { PetSettings } from './pet-settings.jsx';
import { petDesignIntent, petActionForSession, petExpressionForAction } from './pet-state.mjs';
import { assistantConfigSync, saveConfigPatch } from './config-sync.mjs';
import { AssistantConversation, assistantConversationChildren, mountAssistantConversation } from './conversation.jsx';
import { sessionStatusSource } from '../../base/client/session-status.mjs';
import { ChatConnectionState } from './chat-notice.jsx';
import { mountSessionRoleControls } from './session-role-controls.jsx';
import { ApprovalReview, reviewApprovalChildren, mountApprovalReview } from './approval-review.jsx';
import { AssistantDocuments } from './documents.jsx';
import { Artifacts } from './artifacts.jsx';
import { createReplyFileOpener } from './reply-file-navigation.mjs';
import { activateWorkbenchSessionSurface } from '../../base/workbench/client/session-surface.jsx';
import { SystemFiles } from './system-files.jsx';
import { ResourceIcon } from '../../shared/client/resource-icon.jsx';
import { CustomSelect } from '../../shared/client/custom-select.jsx';
import { SegmentedControl } from '../../shared/client/segmented-control.jsx';
import { ChannelBrandIcon } from '../../shared/client/channel-brand-icon.jsx';
import { sidebarListStorageKey, readSidebarList, channelIsConnected, isFixedChannelThread, sidebarThreads, channelThreadTitle, createSidebarThreadTimeFormatter } from './sidebar-lists.mjs';
import { MemoryPage } from './memory.jsx';
import { Goals } from './goals.jsx';
import { Tasks } from './tasks.jsx';
import { ExecutionSessionPanel, openExecutionSession } from './execution-session.jsx';
import { executionSessionNavigation, registerExecutionSessionDiscovery } from './execution-session-navigation.mjs';
import { registerChannelMessages } from './channel-session.jsx';
import { ActivityPanel, ActivityProvider } from './activity-panel.jsx';
import { mountAssistantActivity } from './activity-remote.jsx';
import { useDirtyRegistry } from './dirty-registry.mjs';
import { Connections } from './connections.jsx';
import { VaultSettingsSection } from '../../shared/client/vault-settings.jsx';
import { ResourceState } from './resource-state.jsx';
import { NotificationSoundToggle } from './notification-sound.jsx';
import { mountReplySound } from './notification-sound-runtime.mjs';
import { GroupBotChat, groupBotKey, groupBotRef, groupBotSessionKey } from './group-bot-chat.jsx';
import { BotConversationPicker } from './bot-conversation-picker.jsx';

import { ASSISTANT_PANEL } from '../../base/client/workbench-destination.mjs';
export { ASSISTANT_PANEL };
export const PANEL = ASSISTANT_PANEL;
const documentTabs = { soul: 'SOUL.md', 'identity-document': 'IDENTITY.md' };
const botResourceDocuments = ['SOUL.md', 'IDENTITY.md', 'AGENTS.md', 'TOOLS.md'];
let selectedAssistantThread = 'main';
let selectedLocalBotId = null;
let selectedAssistantTab = 'chat';
let selectedAssistantTask = null;
let selectedConnectionsBot = null;
let selectedResourceBot = null;
let selectedGroupBot = null;
let pendingAssistantPanel = null;
const botResourceDrafts = new Map();
function dispatchAssistantEvent(name, detail) {
  const event = () => document.dispatchEvent(new CustomEvent(name, { detail }));
  event();
  queueMicrotask(event);
  setTimeout(event, 0);
}
function openAssistantThread(ctx, threadId, botId = null) {
  executionSessionNavigation.close();
  selectedGroupBot = null;
  selectedAssistantThread = threadId || 'main';
  selectedLocalBotId = botId;
  selectedAssistantTab = 'chat';
  selectedAssistantTask = null;
  ctx.layout.selectPanel(PANEL);
  dispatchAssistantEvent('benchgo:assistant-thread', selectedAssistantThread);
}
function openAssistantTab(ctx, tab, selection) {
  executionSessionNavigation.close();
  selectedGroupBot = null;
  selectedAssistantTab = tab;
  selectedResourceBot = tab === 'bot-resources' ? selection.bot : null;
  if (tab === 'connections') selectedConnectionsBot = selection?.bot ?? null;
  selectedAssistantTask = tab === 'tasks' && typeof selection?.taskId === 'string'
    ? { taskId: selection.taskId, ...(typeof selection.hostId === 'string' ? { hostId: selection.hostId } : {}) } : null;
  ctx.layout.selectPanel(PANEL);
  dispatchAssistantEvent('benchgo:assistant-tab', tab);
}
function openGroupBot(ctx, bot) {
  executionSessionNavigation.close();
  selectedGroupBot = bot;
  ctx.layout.selectPanel(PANEL);
  dispatchAssistantEvent('benchgo:assistant-group-bot', bot);
}
export async function createSidebarBot(ctx) {
  const bot = await api('createBot');
  document.dispatchEvent(new Event('benchgo:assistant-changed'));
  openAssistantThread(ctx, bot.threadId, bot.id);
}

const SIDEBAR_EXPANDED_KEY = 'benchgo.assistant.sidebarExpanded';
function readAssistantSidebarExpanded(initial = false) {
  try { const stored = localStorage.getItem(SIDEBAR_EXPANDED_KEY); return stored == null ? initial : stored === 'true'; } catch { return initial; }
}
const DEFAULT_NAME = '未命名';
export function PersonalSidebarEntry({ ctx, showArchived = false, query = '', workbench = false, onNavigate }) {
  const [confirm, confirmation] = useConfirmation();
  const config = useSyncExternalStore(assistantConfigSync.subscribe, assistantConfigSync.getSnapshot);
  const name = config?.name || DEFAULT_NAME;
  const [threads, setThreads] = useState([]), [expanded, setExpanded] = useState(true), [selected, setSelected] = useState(selectedAssistantThread), [error, setError] = useState(''), [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState(null), [renameTarget, setRenameTarget] = useState(null), [saving, setSaving] = useState(false);
  useEffect(() => { setMenu(null); }, [showArchived]);
  const [mainSessionId, setMainSessionId] = useState(null);
  const [loaded, setLoaded] = useState(false), [loadError, setLoadError] = useState(''), [refreshing, setRefreshing] = useState(false);
  const [assistantExpanded, setAssistantExpanded] = useState(() => readAssistantSidebarExpanded(workbench)), [selectedTab, setSelectedTab] = useState(selectedAssistantTab);
  const [botOpen, setBotOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(null);
  const sectionOpen = query ? searchOpen ?? true : assistantExpanded || (showArchived && !workbench);
  const showBotBody = !workbench || botOpen || !!query || showArchived;
  const assistantBodyId = useId(), sidebarTabsId = useId(), sidebarBodyId = useId();
  const [sidebarList, setSidebarList] = useState(() => readSidebarList(typeof localStorage === 'undefined' ? null : localStorage));
  const [channels, setChannels] = useState([]), [channelsLoaded, setChannelsLoaded] = useState(false), [channelsError, setChannelsError] = useState('');
  const imList = !showArchived && sidebarList === 'im';
  const [integrationExpanded, setIntegrationExpanded] = useState(false);
  const [integrationArchive, setIntegrationArchive] = useState(false);
  const integrationBodyId = useId();
  const integrationTitlesOpen = imList && sectionOpen && expanded && integrationExpanded;
  const listLabel = imList ? 'IM 会话' : '旁聊';
  const selectList = value => {
    setSidebarList(value); setExpanded(true); setMenu(null); setError('');
    try { localStorage.setItem(sidebarListStorageKey, value); } catch { /* Storage may be unavailable. */ }
  };
  const toggleAssistant = () => {
    const next = !assistantExpanded;
    setAssistantExpanded(next); setMenu(null);
    try { localStorage.setItem(SIDEBAR_EXPANDED_KEY, String(next)); } catch { /* Embedded sessions may not provide storage. */ }
  };
  useEffect(() => { if (!query) setSearchOpen(null); }, [query]);
  const toggleSection = () => {
    if (!query) { toggleAssistant(); return; }
    setMenu(null);
    setSearchOpen(!sectionOpen);
  };
  const statusSource = sessionStatusSource(ctx);
  const statuses = useSyncExternalStore(listener => statusSource?.subscribe(listener) || (() => {}), () => statusSource?.getSnapshot() || EMPTY_STATUSES);
  const sessionSource = ctx.sessions?.list;
  const sessions = useSyncExternalStore(listener => sessionSource?.subscribe(listener) || (() => {}), () => sessionSource?.getSnapshot() || EMPTY_SESSIONS);
  const mainSession = statuses.get(mainSessionId);
  const mainAction = petActionForSession({ ...mainSession, running: mainSession?.running ?? sessions.byId[mainSessionId]?.running });
  const mainStatus = mainSession?.openState === 'error' ? 'error' : mainAction === 'waiting' ? 'waiting' : mainAction === 'focus' ? 'running' : 'idle';
  const mainLabel = { idle: '打开主聊天', running: '打开主聊天，正在进行中', waiting: '打开主聊天，等待你的确认', error: '打开主聊天，会话连接异常' }[mainStatus];
  const menuAnchor = useRef(null);
  const refreshRef = useRef(null), selectionRef = useRef(selected);
  const runningSideSessions = useRef(new Set());
  selectionRef.current = selected;
  const panel = useSyncExternalStore(fn => ctx.layout.panelInfo.subscribe(fn), () => ctx.layout.panelInfo.getSnapshot());
  useEffect(() => {
    const controller = new AbortController();
    let latest = 0, pending, queued = false, queuedManual = false, changeTimer;
    const refresh = (force = false) => {
      if (controller.signal.aborted || (document.hidden && force !== true)) return;
      if (force === true) { setLoadError(''); setChannelsError(''); setRefreshing(true); }
      if (pending) { queued = true; queuedManual ||= force === true; return pending; }
      const request = ++latest;
      pending = (async () => {
        try {
          const [stateResult, catalogResult] = await Promise.allSettled([api('state', integrationTitlesOpen ? { integrationTitles: true } : {}, controller.signal), ...(imList ? [api('connectionCatalog', {}, controller.signal)] : [])]);
          if (controller.signal.aborted || request !== latest) return;
          if (imList) {
            if (catalogResult.status === 'fulfilled') { setChannels(previous => structuralShare(previous, catalogResult.value.channels || [])); setChannelsLoaded(true); setChannelsError(''); }
            else setChannelsError(catalogResult.reason.message || '渠道连接状态暂时不可用');
          }
          if (stateResult.status === 'rejected') throw stateResult.reason;
          const value = stateResult.value;
          if (!controller.signal.aborted && request === latest) {
            setThreads(previous => structuralShare(previous, value.state.threads || [])); setMainSessionId(value.state.mainSessionId || null); setLoaded(true); setLoadError('');
          }
        } catch (cause) {
          if (!controller.signal.aborted && request === latest) setLoadError(cause.message || '连接暂时不可用');
        } finally {
          if (!controller.signal.aborted && request === latest) setRefreshing(false);
          pending = null;
          if (queued && !controller.signal.aborted) { const manual = queuedManual; queued = queuedManual = false; await refresh(manual); }
        }
      })();
      return pending;
    };
    const changed = () => { if (changeTimer) return; changeTimer = setTimeout(() => { changeTimer = null; void refresh(); }, 80); };
    refreshRef.current = refresh;
    const selectedThread = event => { setSelected(event.detail); setSelectedTab('chat'); };
    const selectedTabChanged = event => setSelectedTab(event.detail);
    refresh(); const timer = setInterval(refresh, 30000);
    document.addEventListener('benchgo:assistant-thread', selectedThread);
    document.addEventListener('benchgo:assistant-tab', selectedTabChanged);
    const clearArchived = () => { if (!showArchived) return; setSaving(true); setError(''); api('deleteArchivedThreads').then(() => { if (selectionRef.current !== 'main') openAssistantThread(ctx, 'main'); refresh(); }).catch(cause => setError(cause.message)).finally(() => setSaving(false)); };
    document.addEventListener('benchgo:assistant-changed', changed);
    document.addEventListener('benchgo:clear-archived-threads', clearArchived);
    return () => { controller.abort(); refreshRef.current = null; clearInterval(timer); clearTimeout(changeTimer); document.removeEventListener('benchgo:assistant-thread', selectedThread); document.removeEventListener('benchgo:assistant-tab', selectedTabChanged); document.removeEventListener('benchgo:assistant-changed', changed); document.removeEventListener('benchgo:clear-archived-threads', clearArchived); document.dispatchEvent(new CustomEvent('benchgo:archived-thread-count', { detail: 0 })); };
  }, [showArchived, imList, integrationTitlesOpen]);
  useEffect(() => {
    const running = new Set();
    let settled = false;
    if (!showArchived && !imList) for (const thread of threads) {
      if (!thread.sessionId || thread.archived || isFixedChannelThread(thread)) continue;
      const active = statuses.get(thread.sessionId)?.running ?? sessions.byId[thread.sessionId]?.running;
      if (active === true) running.add(thread.sessionId);
      else if (active === false && runningSideSessions.current.has(thread.sessionId)) settled = true;
    }
    runningSideSessions.current = running;
    if (settled) void refreshRef.current?.();
  }, [threads, statuses, sessions, showArchived, imList]);
  const createThread = async () => {
    if (creating) return;
    setCreating(true); setError('');
    try {
      const thread = await api('createThread', { title: '新旁聊' });
      const id = thread.thread?.id || thread.id;
      if (query) setSearchOpen(true);
      else if (workbench && !assistantExpanded) toggleAssistant();
      if (imList) selectList('side');
      setBotOpen(true); setExpanded(true); onNavigate?.(); openAssistantThread(ctx, id); document.dispatchEvent(new Event('benchgo:assistant-changed'));
    } catch (cause) { setError(cause.message); }
    finally { setCreating(false); }
  };
  const mutate = async operation => { setSaving(true); setError(''); try { await operation(); document.dispatchEvent(new Event('benchgo:assistant-changed')); setMenu(null); } catch (cause) { setError(cause.message); } finally { setSaving(false); } };
  const archiveThread = thread => void mutate(async () => {
    const input = { threadId: thread.id, archived: !showArchived };
    try { await api('archiveThread', input); }
    catch (error) {
      if (error.serverCode !== 'workspace/session-active') throw error;
      setMenu(null);
      if (!await confirm({ title: `停止并归档“${thread.title}”？`, description: '正在进行的活动将停止，已有历史和成果会保留。', confirmLabel: '停止并归档' })) return;
      await api('archiveThread', { ...input, stopActivity: true });
    }
    if (input.archived && selected === thread.id) openAssistantThread(ctx, 'main');
  });
  const matchesQuery = (...parts) => !query || parts.filter(Boolean).join(' ').toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const visible = sidebarThreads(threads, { list: imList ? 'im' : 'side', archived: showArchived, channels })
    .filter(thread => matchesQuery(name, 'BOT', thread.title, thread.source?.channel));
  const integrations = imList ? visible.filter(thread => thread.source.channel === 'api') : [];
  const activeIntegrations = integrations.filter(thread => !thread.integrationArchived);
  const archivedIntegrations = integrations.filter(thread => thread.integrationArchived);
  const shownIntegrations = integrationArchive ? archivedIntegrations : activeIntegrations;
  const archiveIntegration = async (entries, archived) => {
    if (entries.length > 1 && !await confirm({
      title: `归档这 ${entries.length} 个会话？`,
      description: '归档后可在「外部集成」中恢复，API 仍可继续使用这些会话。',
      confirmLabel: '全部归档',
    })) return;
    const threadIds = entries.map(thread => thread.id);
    await mutate(async () => {
      await api('archiveIntegrationThreads', { threadIds, archived });
      const changed = new Set(threadIds);
      setThreads(threads => threads.map(thread => changed.has(thread.id) ? { ...thread, integrationArchived: archived } : thread));
    });
  };
  const listError = loadError || (imList && channelsError), listLoading = !loaded || imList && !channelsLoaded;
  const hasConnectedChannels = channels.some(channel => channelIsConnected(channel.status));
  useEffect(() => { document.dispatchEvent(new CustomEvent('benchgo:archived-thread-count', { detail: sidebarThreads(threads, { archived: true }).length })); }, [threads]);
  const current = visible.find(thread => thread.id === menu) || null;
  const formatTime = createSidebarThreadTimeFormatter();
  const row = thread => {
    const fixedSource = isFixedChannelThread(thread);
    const integration = fixedSource && thread.source.channel === 'api';
    const channel = fixedSource && channels.find(item => item.id === thread.source.channel);
    const sourceLabel = integration ? `外部集成 · ${thread.source.conversationId}`
      : fixedSource ? `${channel?.label || thread.source.channel} · ${{ direct: '私聊', group: '群聊', topic: '话题' }[thread.source.sourceType]} · ${thread.source.topicId || thread.source.conversationId}` : undefined;
    const title = fixedSource ? channelThreadTitle(thread, channel) : thread.title;
    const active = panel.activePanelId === PANEL && selectedTab === 'chat' && selected === thread.id;
    const session = sessions.byId[thread.sessionId], status = statuses.get(thread.sessionId);
    const running = status?.running ?? session?.running;
    const state = thread.archived ? 'archived' : !thread.sessionId ? 'idle' : status?.pendingInteraction ? 'pending' : running === true ? 'running' : running === false || status?.completionUnread ? 'idle' : 'unknown';
    const stateLabel = { archived: '已归档', pending: '待确认', running: '忙碌', idle: '空闲', unknown: '状态未知' }[state];
    const updatedAt = session?.updatedAt || thread.createdAt;
    const { hasDate, timeLabel, dateTime, detail } = formatTime(updatedAt);
    return <div className={`cmd-session-row ${showArchived ? 'is-archived' : ''} ${active ? 'is-selected' : ''}`} data-source={fixedSource ? 'im' : 'side'} data-integration={integration || undefined} data-menu-open={menu === thread.id || undefined} key={thread.id}>
      <Button variant="ghost" type="button" className={`cmd-session ${active ? 'cmd-selected' : ''}`} title={fixedSource ? `${title}，${sourceLabel}` : undefined} aria-label={fixedSource ? `${title}，${sourceLabel}` : undefined} aria-current={active ? 'page' : undefined} onClick={() => { setMenu(null); onNavigate?.(); openAssistantThread(ctx, thread.id); }}><span className="ba-thread-copy">{fixedSource && <ChannelBrandIcon channel={thread.source.channel} available={!integration || channelIsConnected(channel?.status)} size={14} />}<span className="ba-thread-title">{title}</span><span className="ba-thread-meta"><Hint label={hasDate ? `${session?.updatedAt ? '最近活动' : '创建于'} ${detail}` : '时间暂不可用'}><time className="ba-thread-time" dateTime={dateTime}>{timeLabel}</time></Hint>{!fixedSource && <span className="ba-thread-status" data-status={state}><i aria-hidden="true" />{stateLabel}</span>}</span></span></Button>
      {integration && <div className="ba-thread-actions"><Hint label={thread.integrationArchived ? '恢复会话' : '归档会话'}>
        <Button variant="ghost" type="button" className="cmd-session-more" disabled={saving}
          aria-label={`${thread.integrationArchived ? '恢复' : '归档'} ${title}`}
          onClick={() => void archiveIntegration([thread], !thread.integrationArchived)}>
          {thread.integrationArchived ? <IconArchiveOffOutlineMedium size={16} /> : <IconArchiveOutlineMedium size={16} />}
        </Button>
      </Hint></div>}
      {!fixedSource && <div className="ba-thread-actions">
        {!showArchived && <Hint label={thread.pinned ? '取消置顶' : '置顶'}><Button variant="ghost" type="button" className="cmd-session-quick" aria-label={thread.pinned ? '取消置顶' : '置顶会话'} aria-pressed={!!thread.pinned} disabled={saving} onClick={event => { event.stopPropagation(); void mutate(() => api('pinThread', { threadId: thread.id, pinned: !thread.pinned })); }}>{thread.pinned ? <IconPinFillMedium size={16} /> : <IconPinOutlineMedium size={16} />}</Button></Hint>}
        <Hint label={showArchived ? '取消归档' : '归档'}><Button variant="ghost" type="button" className="cmd-session-quick" aria-label={showArchived ? '取消归档对话' : '归档对话'} disabled={saving} onClick={event => { event.stopPropagation(); archiveThread(thread); }}>{showArchived ? <IconArchiveOffOutlineMedium size={16} /> : <IconArchiveOutlineMedium size={16} />}</Button></Hint>
        {showArchived && <Hint label="删除"><Button variant="ghost" type="button" className="cmd-session-quick cmd-danger" aria-label="删除旁聊" disabled={saving} onClick={event => { event.stopPropagation(); void mutate(async () => { await api('deleteThread', { threadId: thread.id }); if (selected === thread.id) openAssistantThread(ctx, 'main'); }); }}><UIIcon name="trash" size={14} /></Button></Hint>}
        {!showArchived && <Hint label="对话操作"><Button variant="ghost" type="button" className="cmd-session-more" aria-label={'对话操作：' + thread.title} aria-expanded={menu === thread.id} aria-haspopup="menu" onClick={event => { menuAnchor.current = event.currentTarget; setMenu(menu === thread.id ? null : thread.id); }}><IconEllipsisOutlineMedium size={16} /></Button></Hint>}
      </div>}
    </div>;
  };
  const addThread = <Hint label="新旁聊"><Button variant="ghost" type="button" className={workbench ? 'ba-section-add cmd-sidebar-section-action' : 'ba-section-add'} aria-label="新建旁聊" disabled={creating} onClick={createThread}><UIIcon name="plus" size={16} /></Button></Hint>;
  const openMain = () => { setMenu(null); onNavigate?.(); openAssistantThread(ctx, 'main'); };
  const resources = <Hint label="资源"><Button variant="ghost" type="button" className="ba-assistant-resources" aria-label="打开资源" aria-current={panel.activePanelId === PANEL && selectedTab === 'resources' ? 'page' : undefined} onClick={() => { setMenu(null); onNavigate?.(); openAssistantTab(ctx, 'resources'); }}><UIIcon name="cube" size={16} /></Button></Hint>;
  const mainCurrent = panel.activePanelId === PANEL && selected === 'main' && selectedTab === 'chat';
  const main = <AssistantCard avatarSize={32} pet={config?.pet} name={name} action={mainAction} expression={petExpressionForAction(config?.pet, mainAction)} ariaLabel={mainLabel} current={mainCurrent} onOpen={openMain} />;
  return <section className={`ba-assistant-section${workbench ? ' cmd-sidebar-section cmd-sidebar-bots' : ''}`} data-open={sectionOpen} data-collapsed={!workbench && !sectionOpen} aria-label={workbench ? 'Bots' : '个人助理'}>
    {workbench ? <header className="cmd-sidebar-section-header">
      <button type="button" className="cmd-sidebar-section-toggle" aria-expanded={sectionOpen} aria-controls={assistantBodyId} onClick={toggleSection}><span>Bots</span><UIIcon name="chevronDown" size={13} /></button>
      {!showArchived && addThread}
    </header> : !showArchived && <div className="ba-card-row"><div className="ba-assistant-heading">
      <Hint label={mainLabel}><span className="ba-sidebar-main">{main}</span></Hint>{resources}
      <Hint label={assistantExpanded ? '收起助手' : '展开助手'}><Button variant="ghost" type="button" className="ba-assistant-toggle" aria-label={assistantExpanded ? '收起助手' : '展开助手'} aria-expanded={assistantExpanded} aria-controls={assistantBodyId} onClick={toggleAssistant}><UIIcon name="chevronDown" size={16} /></Button></Hint>
    </div></div>}
    <div id={assistantBodyId} className={workbench ? 'ba-assistant-body cmd-sidebar-section-body' : 'ba-assistant-body'}
      hidden={!workbench && !sectionOpen} inert={workbench && !sectionOpen} aria-hidden={workbench && !sectionOpen || undefined}>
      <div className={workbench ? 'cmd-sidebar-section-content' : undefined}>
      {workbench && !showArchived && <div className="ba-card-row"><div className="ba-assistant-heading">
        <Hint label={mainLabel}><span className="ba-sidebar-main">{main}</span></Hint>{resources}
        <Hint label={showBotBody ? '收起会话列表' : '展开会话列表'}><Button variant="ghost" type="button" className="ba-assistant-toggle" aria-label={showBotBody ? '收起会话列表' : '展开会话列表'} aria-expanded={showBotBody} aria-controls={sidebarTabsId + '-list'} onClick={() => { setBotOpen(!botOpen); setMenu(null); }}><UIIcon name="chevronDown" size={16} /></Button></Hint>
      </div></div>}
      <div className={workbench ? 'ba-workbench-threads' : undefined} id={sidebarTabsId + '-list'} hidden={!showBotBody}>
        <div className="cmd-section-title ba-sidebar-toolbar">
          {!showArchived && <div className="ba-sidebar-tabs"><SegmentedControl options={[{ value: 'side', label: '旁聊' }, { value: 'im', label: 'IM' }]} value={sidebarList} onChange={selectList} label="会话列表" tabIdPrefix={sidebarTabsId} panelId={sidebarTabsId + '-panel'} /></div>}
          {!workbench && !showArchived && !imList && addThread}
          {(!workbench || showArchived) && <Button variant="ghost" type="button" className="cmd-section-toggle" aria-label={showArchived ? `${expanded ? '收起' : '展开'}已归档旁聊` : `${expanded ? '收起' : '展开'}${listLabel}`} aria-expanded={expanded} aria-controls={sidebarBodyId} onClick={() => { setExpanded(!expanded); setMenu(null); }}>{showArchived && <span>已归档旁聊</span>}<UIIcon name="chevronDown" size={14} /></Button>}
        </div>
        <div id={sidebarTabsId + '-panel'} role={showArchived ? undefined : 'tabpanel'} aria-labelledby={showArchived ? undefined : `${sidebarTabsId}-${sidebarList}`}><div id={sidebarBodyId} className="cmd-section-body ba-sidebar-body" data-open={expanded || workbench && !showArchived} inert={!expanded && (!workbench || showArchived)}><div className="cmd-section-inner" aria-busy={(listLoading && !listError) || refreshing}>
      {visible.filter(thread => !imList || thread.source.channel !== 'api').map(row)}
      {!!integrations.length && <div className="ba-integration-group">
        <Button variant="ghost" type="button" className="ba-integration-toggle" aria-expanded={integrationExpanded}
          aria-controls={integrationBodyId} onClick={() => setIntegrationExpanded(open => !open)}>
          <ChannelBrandIcon channel="api" available={channels.some(channel => channel.id === 'api' && channelIsConnected(channel.status))} size={14} />
          <span>外部集成</span><span className="ba-integration-count">{activeIntegrations.length}</span>
          <UIIcon name="chevronDown" size={14} />
        </Button>
        <div id={integrationBodyId} hidden={!integrationExpanded}>
          <div className="ba-integration-toolbar">
            {(archivedIntegrations.length > 0 || integrationArchive) && <Button variant="ghost" type="button"
              onClick={() => setIntegrationArchive(value => !value)}>{integrationArchive ? '返回会话' : `已归档（${archivedIntegrations.length}）`}</Button>}
            {!integrationArchive && activeIntegrations.length > 1 && <Button variant="ghost" type="button" disabled={saving}
              onClick={() => void archiveIntegration(activeIntegrations, true)}>全部归档</Button>}
          </div>
          {shownIntegrations.map(row)}
          {!shownIntegrations.length && <p className="ba-integration-empty">{integrationArchive ? '暂无已归档会话' : '暂无待归档会话'}</p>}
        </div>
      </div>}
      {listLoading && !visible.length && !listError && <Loading label={`正在加载${listLabel}`} compact />}
      {!listLoading && !visible.length && !listError && !error && <div className="ba-sidebar-state" data-kind="empty">{showArchived ? <ResourceState icon="archive" title="暂无归档旁聊" description="归档后的旁聊会保留在这里。" /> : imList ? <ResourceState icon="devices" title={hasConnectedChannels ? '暂无 IM 会话' : '尚未连接渠道'} description={hasConnectedChannels ? '已连接渠道收到消息后，会显示在这里。' : '连接渠道后接收消息，即可在这里查看。'}><Button variant="ghost" type="button" onClick={() => openAssistantTab(ctx, 'connections')}>连接渠道</Button></ResourceState> : <p className="ba-sidebar-quote">“或许你不需要我”</p>}</div>}
      {(listError || error) && <div className="ba-sidebar-state" data-kind="error"><ResourceState kind="error" title={error ? '操作未完成' : listLoading ? `${listLabel}加载失败` : `${listLabel}暂时无法更新`} description={error || (imList && channelsError ? '无法核实渠道连接状态，请重试。已有会话会保留。' : '请检查连接后重试，已有对话会保留。')}><Button variant="ghost" type="button" disabled={refreshing} onClick={() => { setError(''); return refreshRef.current?.(true); }}><UIIcon name="refresh" size={14} />{refreshing ? '正在重试…' : error ? '重新加载' : '重试加载'}</Button></ResourceState></div>}
        </div></div></div>
      </div></div>
    </div><Menu open={!showArchived && sectionOpen && showBotBody && !!current} onClose={() => { if (!saving) setMenu(null); }} anchor={null} anchorRef={menuAnchor} side="right" align="end" portal autoFocus compact listClassName="cmd-actions-popover">{current && <div className="cmd-session-actions">{!showArchived && <Button variant="ghost" type="button" role="menuitem" disabled={saving} onClick={() => void mutate(() => api('pinThread', { threadId: current.id, pinned: !current.pinned }))}>{current.pinned ? <IconPinFillMedium size={16} /> : <IconPinOutlineMedium size={16} />}<span>{current.pinned ? '取消置顶' : '置顶会话'}</span></Button>}<Button variant="ghost" type="button" role="menuitem" disabled={saving} onClick={() => { setRenameTarget(current); setMenu(null); }}><UIIcon name="edit" size={16} /><span>重命名</span></Button><div className="cmd-session-action-divider" role="separator" /><Button variant="ghost" type="button" role="menuitem" disabled={saving} onClick={() => archiveThread(current)}><IconArchiveOutlineMedium size={16} /><span>{showArchived ? '取消归档' : '归档对话'}</span></Button></div>
    }</Menu><AssistantRenameDialog target={renameTarget} onClose={() => setRenameTarget(null)} onError={setError} />{confirmation}</section>;

}
function AssistantRenameDialog({ target, onClose, onError }) {
  const [title, setTitle] = useState(target?.title || ''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { setTitle(target?.title || ''); setError(''); }, [target?.id]);
  const submit = async event => {
    event?.preventDefault();
    const next = title.trim();
    if (!target || !next || busy) return;
    setBusy(true); setError('');
    try { await api('renameThread', { threadId: target.id, title: next }); document.dispatchEvent(new Event('benchgo:assistant-changed')); onClose(); }
    catch (cause) { const message = cause.message; setError(message); onError?.(message); }
    finally { setBusy(false); }
  };
  return <Modal open={!!target} onClose={() => { if (!busy) onClose(); }} title="重命名会话" closeLabel="关闭" footer={<><Button variant="ghost" className="cmd-dialog-button" disabled={busy} onClick={onClose}>取消</Button><Button variant="default" className="cmd-dialog-button cmd-dialog-primary" disabled={busy || !title.trim()} onClick={submit}>{busy ? '保存中…' : '保存'}</Button></>}><form className="cmd-rename-form" onSubmit={submit}><label htmlFor="ba-thread-rename">会话名称</label><input id="ba-thread-rename" aria-label="旁聊名称" autoFocus value={title} disabled={busy} onChange={event => setTitle(event.target.value)} />{error && <p role="alert">{error}</p>}</form></Modal>;
}

export function AssistantSidebarEntry({ ctx, active = true, filter = '' }) {
  const [bots, setBots] = useState(null);
  const [loadError, setLoadError] = useState(''), [actionError, setActionError] = useState('');
  const [pinning, setPinning] = useState(new Set());
  const [expandedBot, setExpandedBot] = useState(null);
  const [menuKey, setMenuKey] = useState(null), menuAnchor = useRef(null);
  const [selection, setSelection] = useState(() => ({ threadId: selectedAssistantThread, botId: selectedLocalBotId, tab: selectedAssistantTab, groupBot: selectedGroupBot }));
  const listRequest = useRef(0), lifetime = useRef(null), opening = useRef(null);
  const panel = useSyncExternalStore(listener => ctx.layout.panelInfo.subscribe(listener), () => ctx.layout.panelInfo.getSnapshot());
  const refresh = useCallback(async signal => {
    if (signal?.aborted || document.hidden) return;
    const request = ++listRequest.current;
    try {
      const value = await api('listBots', {}, signal);
      if (!Array.isArray(value)) throw new Error('服务返回的 BOT 列表无效');
      if (signal?.aborted || request !== listRequest.current) return;
      setBots(previous => structuralShare(previous, value));
      setLoadError('');
    } catch (error) {
      if (!signal?.aborted && request === listRequest.current) setLoadError(error.message);
    }
  }, []);
  useEffect(() => {
    const changed = () => {
      opening.current?.abort();
      setSelection(previous => previous.threadId === selectedAssistantThread && previous.botId === selectedLocalBotId
        && previous.tab === selectedAssistantTab && previous.groupBot === selectedGroupBot
        ? previous : { threadId: selectedAssistantThread, botId: selectedLocalBotId, tab: selectedAssistantTab, groupBot: selectedGroupBot });
    };
    const events = ['benchgo:assistant-thread', 'benchgo:assistant-tab', 'benchgo:assistant-group-bot'];
    events.forEach(name => document.addEventListener(name, changed));
    return () => {
      opening.current?.abort();
      events.forEach(name => document.removeEventListener(name, changed));
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    lifetime.current = controller;
    const read = () => void refresh(controller.signal);
    let timer;
    const changed = () => { clearTimeout(timer); timer = setTimeout(read, 80); };
    const interval = setInterval(read, 30000);
    read();
    document.addEventListener('visibilitychange', read);
    document.addEventListener('benchgo:assistant-changed', changed);
    return () => {
      controller.abort();
      clearInterval(interval);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', read);
      document.removeEventListener('benchgo:assistant-changed', changed);
    };
  }, [active, refresh]);

  const updateBot = bot => {
    listRequest.current++;
    const key = groupBotKey(bot);
    setBots(previous => previous?.some(item => groupBotKey(item) === key)
      ? previous.map(item => groupBotKey(item) === key ? bot : item)
      : [...(previous || []), bot]);
    document.dispatchEvent(new Event('benchgo:assistant-changed'));
  };
  const openBot = async bot => {
    opening.current?.abort();
    setActionError('');
    if (bot.local !== false) return openAssistantThread(ctx, bot.threadId, bot.id);
    const controller = new AbortController();
    opening.current = controller;
    try {
      const result = await api('openBot', groupBotRef(bot), controller.signal);
      controller.signal.throwIfAborted();
      if (result.hostId !== bot.hostId || result.botId !== bot.id || result.threadId !== bot.threadId || !result.sessionId)
        throw new Error('所属设备返回了不匹配的 BOT 会话');
      opening.current = null;
      openGroupBot(ctx, { ...bot, sessionId: result.sessionId });
    } catch (error) {
      if (!controller.signal.aborted) setActionError(`${bot.hostName} · ${error.message}`);
    } finally {
      if (opening.current === controller) opening.current = null;
    }
  };
  const pinBot = async bot => {
    const key = groupBotKey(bot);
    if (pinning.has(key)) return;
    setPinning(previous => new Set(previous).add(key));
    setActionError('');
    try {
      updateBot(await api('pinBot', { ...groupBotRef(bot), pinned: !bot.pinned }));
    } catch (error) {
      setActionError(bot.hostName ? `${bot.hostName} · ${error.message}` : error.message);
    } finally {
      setPinning(previous => new Set([...previous].filter(id => id !== key)));
    }
  };
  const query = filter.trim().toLocaleLowerCase();
  const ordered = bots?.filter(bot => !query || `${bot.name} ${bot.hostName || ''}`.toLocaleLowerCase().includes(query))
    .toSorted((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  const menuBot = active ? ordered?.find(bot => groupBotKey(bot) === menuKey) : null;
  useEffect(() => { if (!menuBot) setMenuKey(null); }, [menuBot]);
  const openMenu = (event, key) => {
    event.preventDefault();
    menuAnchor.current = event.currentTarget.closest('.ba-bot-row')?.querySelector('.ba-bot-icon');
    setMenuKey(key);
  };
  const currentThread = panel.activePanelId === PANEL && !selection.groupBot && selection.tab === 'chat' ? selection.threadId : null;
  return <section className="ba-collaboration" aria-label="BOT 列表">
    {ordered?.map(bot => {
      const key = groupBotKey(bot);
      const remote = bot.local === false;
      const displayName = remote && bot.hostName ? `${bot.name} · ${bot.hostName}` : bot.name;
      const status = remote && bot.online === false ? '离线' : undefined;
      const expanded = expandedBot === key;
      return <div key={key}>
        <div className="ba-bot-row" onContextMenu={event => openMenu(event, key)}>
          <AssistantCard name={displayName} pet={bot.pet} avatarSize={32} status={status}
            ariaLabel={`打开 ${displayName} 对话${status ? `，${status}` : ''}`}
            current={remote ? panel.activePanelId === PANEL && selection.groupBot && key === groupBotKey(selection.groupBot)
              : !!currentThread && (currentThread === bot.threadId || selection.botId === bot.id)} onOpen={() => void openBot(bot)} />
          <Button variant="ghost" className="ba-bot-icon" aria-label={`${displayName} 的更多操作`}
            aria-haspopup="menu" aria-expanded={menuKey === key}
            onClick={event => { if (menuKey === key) setMenuKey(null); else openMenu(event, key); }}><UIIcon name="more" size={16} /></Button>
        </div>
        {expanded && <BotCommunications ctx={ctx} active={active} bot={bot} id={`ba-bot-communications-${bot.id}`}
          currentThread={remote && selection.groupBot && groupBotKey(selection.groupBot) === key ? selection.groupBot.communicationThreadId : currentThread} />}
      </div>;
    })}
    <Menu open={!!menuBot} onClose={() => setMenuKey(null)} anchor={null} anchorRef={menuAnchor} portal compact autoFocus align="end"
      items={menuBot ? [
        { id: 'resources', label: '协作资源', icon: <UIIcon name="cube" size={15} /> },
        { id: 'communications', label: expandedBot === menuKey ? '收起通讯' : '通讯', icon: <UIIcon name="devices" size={15} /> },
        { id: 'pin', label: menuBot.pinned ? '取消置顶' : '置顶', disabled: pinning.has(menuKey), icon: menuBot.pinned ? <IconPinFillMedium size={15} /> : <IconPinOutlineMedium size={15} /> },
      ] : []} onSelect={id => {
        setMenuKey(null);
        if (id === 'resources') openAssistantTab(ctx, 'bot-resources', { bot: menuBot });
        if (id === 'communications') setExpandedBot(value => value === menuKey ? null : menuKey);
        if (id === 'pin') void pinBot(menuBot);
      }} />
    {!bots && active && !loadError && <Loading label="正在加载 BOT" compact />}
    {bots?.length === 0 && <p className="cmd-sidebar-empty">暂无 BOT</p>}
    {bots?.length > 0 && !ordered.length && <p className="cmd-sidebar-empty">没有找到 BOT</p>}
    {actionError && <p className="cmd-error" role="alert">{actionError}</p>}
    {loadError && <div className="ba-sidebar-state"><ResourceState kind="error" title="BOT 列表加载失败" description={loadError}
      onAction={() => void refresh(lifetime.current?.signal)} /></div>}
  </section>;
}

function BotCommunications({ ctx, active, bot, id, currentThread, onNavigate }) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0), [archived, setArchived] = useState(false), [saving, setSaving] = useState(false);
  const opening = useRef(null);
  const [confirm, confirmation] = useConfirmation();
  const defaultBot = bot.threadId === 'main';
  const remote = bot.local === false;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let reading = false;
    const refresh = async () => {
      if (document.hidden || reading || controller.signal.aborted) return;
      reading = true;
      try {
        const [snapshot, catalog] = await Promise.all([
          remote ? api('groupBotCommunications', groupBotRef(bot), controller.signal) : api('state', { integrationTitles: true }, controller.signal),
          remote ? api('groupBotConnection', { ...groupBotRef(bot), connection: { action: 'connectionCatalog' } }, controller.signal)
            : api('connectionCatalog', { botId: bot.id, threadId: bot.threadId }, controller.signal),
        ]);
        if (!controller.signal.aborted) {
          setData(previous => structuralShare(previous, { threads: remote ? snapshot.threads : snapshot.state.threads, channels: catalog.channels }));
          setError('');
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause.message);
      } finally { reading = false; }
    };
    void refresh();
    const timer = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    document.addEventListener('benchgo:assistant-changed', refresh);
    return () => {
      controller.abort();
      opening.current?.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      document.removeEventListener('benchgo:assistant-changed', refresh);
    };
  }, [active, attempt, bot.id, bot.threadId, bot.hostId, bot.hostGeneration, remote]);

  const channels = data?.channels || [];
  // Unassigned channel threads resolve to the default BOT in the current service.
  const owned = data?.threads?.filter(thread => thread.botId == null ? defaultBot : thread.botId === bot.id) || [];
  const entries = sidebarThreads(owned, { list: 'im', channels });
  const integrations = entries.filter(thread => thread.source.channel === 'api');
  const activeIntegrations = integrations.filter(thread => !thread.integrationArchived);
  const archiveCount = integrations.length - activeIntegrations.length;
  const visible = entries.filter(thread => thread.source.channel !== 'api' || !!thread.integrationArchived === archived);
  async function openThread(thread, title) {
    if (!remote) { openAssistantThread(ctx, thread.id, bot.id); onNavigate?.(); return; }
    opening.current?.abort();
    const controller = new AbortController();
    opening.current = controller;
    try {
      const result = await api('openBotChannel', { ...groupBotRef(bot), threadId: thread.id }, controller.signal);
      controller.signal.throwIfAborted();
      openGroupBot(ctx, { ...bot, sessionId: result.sessionId, communicationThreadId: result.threadId, communicationTitle: title, sideThreadId: undefined, sideTitle: undefined });
      onNavigate?.();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause.message);
    } finally {
      if (opening.current === controller) opening.current = null;
    }
  }
  const archive = async (threads, value) => {
    if (saving || (threads.length > 1 && !await confirm({
      title: `归档这 ${threads.length} 个会话？`,
      description: '归档后可以恢复，API 仍可继续使用这些会话。',
      confirmLabel: '全部归档',
    }))) return;
    setSaving(true);
    setError('');
    try {
      const threadIds = new Set(threads.map(thread => thread.id));
      await api('archiveIntegrationThreads', { threadIds: [...threadIds], archived: value });
      setData(previous => ({ ...previous, threads: previous.threads.map(thread =>
        threadIds.has(thread.id) ? { ...thread, integrationArchived: value } : thread) }));
      setAttempt(previous => previous + 1);
    } catch (cause) { setError(cause.message); }
    finally { setSaving(false); }
  };
  return <div id={id} className="ba-bot-communications" aria-label={`${bot.name} 的通讯`}>
    {!data && !error && <Loading label="正在读取通讯" compact />}
    {data && !entries.length && !error && <p className="cmd-sidebar-empty">{defaultBot ? '暂无通讯会话' : '暂无此 BOT 的通讯会话'}</p>}
    {visible.map(thread => {
      const channel = channels.find(item => item.id === thread.source.channel);
      const title = channelThreadTitle(thread, channel);
      const current = currentThread === thread.id;
      return <div className="ba-bot-communication-row" key={thread.id}>
        <Button variant="ghost" className={`cmd-session ${current ? 'cmd-selected' : ''}`} aria-current={current ? 'page' : undefined}
          aria-label={title} onClick={() => void openThread(thread, title)}>
          <ChannelBrandIcon className="ba-bot-channel-icon" channel={thread.source.channel} available={channelIsConnected(channel?.status)} size={14} />
          <span>{title}</span>
        </Button>
        {thread.source.channel === 'api' && <Hint label={archived ? '恢复会话' : '归档会话'}><Button variant="ghost" className="ba-bot-icon"
          aria-label={`${archived ? '恢复' : '归档'} ${title}`} disabled={saving} onClick={() => void archive([thread], !archived)}>
          {archived ? <IconArchiveOffOutlineMedium size={15} /> : <IconArchiveOutlineMedium size={15} />}
        </Button></Hint>}
      </div>;
    })}
    <div className="ba-bot-communications-actions">
      {archiveCount > 0 || archived ? <Button variant="ghost" onClick={() => setArchived(value => !value)}>
        {archived ? '返回通讯' : `已归档（${archiveCount}）`}
      </Button> : null}
      {!archived && activeIntegrations.length > 1 && <Button variant="ghost" disabled={saving} onClick={() => void archive(activeIntegrations, true)}>全部归档集成</Button>}
      <Button variant="ghost" onClick={() => { openAssistantTab(ctx, 'connections', { bot }); onNavigate?.(); }}>渠道设置</Button>
    </div>
    {error && <div className="ba-sidebar-state"><ResourceState kind="error" title="通讯暂时不可用" description={error}
      onAction={() => setAttempt(value => value + 1)} /></div>}
    {confirmation}
  </div>;
}
function loadCatalog() { return assistantModelCatalog.load(); }
function messageText(message) {
  if (typeof message.text === 'string') return message.text;
  if (typeof message.content === 'string') return message.content;
  return Array.isArray(message.content) ? message.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n') : '';
}
function ResourceTabs({ tabs, value, onChange, label, id }) {
  return <SegmentedControl options={tabs.map(([value, label]) => ({ value, label }))} value={value} onChange={onChange} label={label} tabIdPrefix={id} panelId={id + '-panel'} />;
}
// Mount on first visit; preserve drafts when navigating back from chat.
function RetainedPane({ active, children }) {
  const visited = useRef(false);
  if (active) visited.current = true;
  return visited.current ? <div style={{ display: active ? 'contents' : 'none' }} hidden={!active}>{children}</div> : null;
}
function Studio({ snapshot, ctx, refresh, threadId, SessionProvider, renderSlot, initialSection = 'identity', requestedTab, requestedTask, connectionsBot, resourceBot, resourceDrafts, active = true, loadError, onRetryLoad, onDismissLoadError }) {
  const [confirm, confirmation] = useConfirmation();
  const [section, setSection] = useState(documentTabs[requestedTab] ? 'documents' : initialSection), [dirtySections, setDirtySections] = useState([]), [taskTab, setTaskTab] = useState('tasks');
  const [systemPreview, setSystemPreview] = useState(false);
  const artifactSession = useRef(null);
  useEffect(() => () => {
    artifactSession.current?.controller.abort();
    artifactSession.current = null;
  }, [ctx, section, active]);
  const openOffice = ctx.sessions?.retain && ctx.sidebarRight?.openResource ? async path => {
    const existing = artifactSession.current;
    if (existing?.open) return existing.open(path);
    existing?.controller.abort();
    const controller = new AbortController(), { signal } = controller;
    const entry = { controller };
    artifactSession.current = entry;
    try {
      const { sessionId } = await api('ensure', { threadId: 'main' }, signal, { announce: false });
      const reference = await retainAssistantSession(ctx.sessions, sessionId, signal);
      if (signal.aborted) { reference.release(); signal.throwIfAborted(); }
      signal.addEventListener('abort', () => reference.release(), { once: true });
      await reference.ready;
      signal.throwIfAborted();
      const release = activateWorkbenchSessionSurface(ctx, sessionId);
      signal.addEventListener('abort', release, { once: true });
      entry.open = createReplyFileOpener(ctx, sessionId);
      await entry.open(path);
    } catch (error) {
      controller.abort();
      if (artifactSession.current === entry) artifactSession.current = null;
      throw error;
    }
  } : undefined;
  const [taskDetailOpen, setTaskDetailOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(initialSection === 'system-files');
  const body = useRef(null), scrollPositions = useRef(new Map()), restoringScroll = useRef(false);
  useEffect(() => {
    const node = body.current;
    if (!node) return;
    const target = scrollPositions.current.get(section) || 0;
    let observer, deadline;
    restoringScroll.current = target > 0;
    const stop = () => { restoringScroll.current = false; observer?.disconnect(); clearTimeout(deadline); };
    const restore = () => {
      node.scrollTop = target;
      if (Math.abs(node.scrollTop - target) < 1) stop();
    };
    // A revisited list may still be loading. Restore once its content arrives,
    // and yield immediately when the user chooses to scroll elsewhere.
    restore();
    if (restoringScroll.current) {
      observer = new ResizeObserver(restore);
      for (const child of node.children) observer.observe(child);
      deadline = setTimeout(stop, 5000);
    }
    const navigate = event => { if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) stop(); };
    node.addEventListener('wheel', stop, { passive: true });
    node.addEventListener('touchstart', stop, { passive: true });
    node.addEventListener('keydown', navigate);
    return () => { stop(); node.removeEventListener('wheel', stop); node.removeEventListener('touchstart', stop); node.removeEventListener('keydown', navigate); };
  }, [section]);
  useEffect(() => {
    if (['tasks', 'memory', 'connections'].includes(requestedTab)) setSection(requestedTab);
    if (requestedTab === 'goals') { setSection('goals'); }
    if (requestedTab === 'approvals') { setSection('tasks'); setTaskTab('approvals'); }
    if (requestedTab === 'pet') setSection('identity');
    if (documentTabs[requestedTab]) setSection('documents');
  }, [requestedTab]);
  useEffect(() => {
    if (requestedTask?.taskId) { setSection('tasks'); setTaskTab('tasks'); }
  }, [requestedTask]);
  const taskTabsId = useId();
  const dirtyEditor = useDirtyRegistry((_dirty, keys) => setDirtySections(keys));
  const dirty = dirtySections.length > 0;
  useEffect(() => {
    if (!dirty) return;
    const guard = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  const groups = [
    { id: 'configuration', label: '配置', items: [['identity', '身份', 'userlib'], ['documents', '档案', 'document']] },
    { id: 'workspace', label: '工作区', items: [['tasks', '任务', 'experiment'], ['goals', '目标', 'target'], ['memory', '记忆', 'bulb'], ['artifacts', '产物', 'picture']] },
    { id: 'integrations', label: '接入', items: [['connections', '多平台', 'devices'], ['vault', '保险库', 'key']] },
    { id: 'system', label: '高级', items: [['system-files', '系统文件', 'code']] },
  ];
  const items = groups.flatMap(group => group.items);
  const current = items.find(([id]) => id === section) || items[0];
  const descriptions = {
    identity: '设定名字与形象，让助手更懂你的工作方式。',
    documents: '整理关于你和助手的档案，作为每次协作的共同背景。',
    memory: '留下值得记住的偏好、决定与经验。',
    'system-files': '浏览助手的运行文件与目录，查看原始记录。',
  };
  const choose = next => {
    if (next === section) return;
    if (body.current) scrollPositions.current.set(section, body.current.scrollTop);
    if (next === 'system-files') setAdvancedOpen(true);

    setSection(next);
  };
  useEffect(() => {
    if (resourceBot) return;
    const openIdentity = () => {
      if (section === 'identity') return;
      setSection('identity');
    };
    document.addEventListener('benchgo:assistant-open-identity', openIdentity);
    return () => document.removeEventListener('benchgo:assistant-open-identity', openIdentity);
  }, [section, resourceBot]);
  const navigationItem = ([id, label, icon]) => <Button variant="ghost" type="button" key={id} aria-current={section === id ? 'page' : undefined} onClick={() => choose(id)}>
    {['documents', 'vault', 'system-files', 'goals'].includes(id) ? <ResourceIcon name={icon} size={16} /> : <UIIcon name={icon} size={16} />}
    <span><b>{label}{dirtySections.includes(id) && <Hint label="未保存"><span className="ba-draft-dot" aria-label="未保存">●</span></Hint>}</b></span>
  </Button>;
  const panelSource = ctx?.layout?.panelInfo;
  const panelInfo = useSyncExternalStore(listener => panelSource?.subscribe(listener) || (() => {}), () => panelSource?.getSnapshot() || null);
  const visible = active && (!panelInfo || panelInfo.activePanelId === PANEL);
  if (resourceBot) {
    const resourceApi = (_action, args, signal) => api('botDocument', { ...groupBotRef(resourceBot), document: args }, signal);
    return <div className="ba-studio ba-bot-resources">{confirmation}<div className="ba-studio-body" data-section="documents">
      <header className="ba-studio-heading"><div className="ba-studio-heading-main"><h1>{resourceBot.name}</h1><p>协作资源{resourceBot.local === false && resourceBot.hostName ? ` · ${resourceBot.hostName}` : ''}</p></div></header>
      <AssistantDocuments api={resourceApi} refresh={refresh} names={botResourceDocuments} drafts={resourceDrafts} onDirtyChange={dirtyEditor('documents')} />
    </div></div>;
  }
  const taskTabs = <ResourceTabs tabs={[["tasks", "任务"], ["approvals", "审核"]]} value={taskTab} onChange={async next => { if (next !== taskTab && (!dirtySections.includes('tasks') || await confirm({ title: '放弃未保存的修改？', description: '切换分类会放弃当前任务的未保存修改。', confirmLabel: '放弃并切换', cancelLabel: '继续编辑', destructive: true }))) setTaskTab(next); }} label="工作分类" id={taskTabsId} />;
  return <div className="ba-studio">{confirmation}<aside className="ba-studio-nav">
    <div className="ba-studio-nav-title"><BrandLogo size={30} decorative /><div><strong>BenchGo</strong><span>资源与设置</span></div></div>
    <nav aria-label="资源分区">{groups.map(group => group.id === 'system'
      ? <Disclosure key={group.id} className="ba-studio-advanced" title="高级" open={advancedOpen} onOpenChange={setAdvancedOpen}>{group.items.map(navigationItem)}</Disclosure>
      : <div className="ba-studio-nav-group" key={group.id}><span className="ba-studio-nav-group-label">{group.label}</span>{group.items.map(navigationItem)}</div>)}</nav>
  </aside><div className="ba-studio-mobile-nav"><label htmlFor="ba-studio-section">资源分区</label><CustomSelect id="ba-studio-section" aria-label="资源分区" value={section} onChange={choose} options={groups.flatMap(group => group.items.map(([id, label]) => ({ value: id, label: `${group.label} · ${label}${dirtySections.includes(id) ? ' · 未保存' : ''}` })))} /></div>
  <div className="ba-studio-body" ref={body} onScroll={event => { if (!restoringScroll.current) scrollPositions.current.set(section, event.currentTarget.scrollTop); }} data-section={section}>
    {!['artifacts', 'vault', 'goals', 'connections'].includes(section) && !(section === 'system-files' && systemPreview) && !(section === 'tasks' && taskTab === 'tasks' && taskDetailOpen) && <header className="ba-studio-heading"><div className="ba-studio-heading-main"><div className="ba-studio-heading-row"><h1>{section === 'tasks' ? taskTab === 'tasks' ? '任务' : '审核' : current[1]}</h1>{section === 'tasks' && taskTabs}{section === 'identity' && <NotificationSoundToggle />}</div>{descriptions[section] && <p>{descriptions[section]}</p>}</div>{dirtySections.includes(section) && <span className="ba-studio-draft" role="status"><span aria-hidden="true" />草稿已保留</span>}</header>}
    {loadError && <div className="ba-error" role="alert"><span>{loadError}</span><Button variant="ghost" type="button" onClick={onRetryLoad}>重试加载</Button><IconButton icon="close" label="关闭错误" onClick={onDismissLoadError} /></div>}
    <div hidden={section !== 'identity'} style={section !== 'identity' ? { display: 'none' } : undefined}>{(section === 'identity' || dirtySections.includes('identity')) && <Identity snapshot={snapshot} refresh={refresh} onDirtyChange={dirtyEditor('identity')} active={visible && section === 'identity'} requestedTab={requestedTab} onDesign={kind => { petDesignIntent.request(threadId, kind); openAssistantThread(ctx, threadId); }} />}</div>
    <div hidden={section !== 'documents'} style={section !== 'documents' ? { display: 'none' } : undefined}>{(section === 'documents' || dirtySections.includes('documents')) && <AssistantDocuments api={api} refresh={refresh} onDirtyChange={dirtyEditor('documents')} requestedDocument={documentTabs[requestedTab]} />}</div>
    <div hidden={section !== 'tasks'} style={section !== 'tasks' ? { display: 'none' } : undefined}>{(section === 'tasks' || dirtySections.includes('tasks')) && <section className="ba-group"><div id={taskTabsId + '-panel'} role="tabpanel" aria-labelledby={taskTab === 'tasks' && taskDetailOpen ? undefined : taskTabsId + '-' + taskTab} aria-label={taskTab === 'tasks' && taskDetailOpen ? '任务详情' : undefined}>{taskTab === 'tasks' ? <Tasks api={api} onDetailChange={setTaskDetailOpen} onOpenExecution={(execution, options) => openExecutionSession(ctx, execution, options)} onSchedule={() => ctx.layout.selectPanel('schedules')} requestedTask={requestedTask} onDirtyChange={dirtyEditor('tasks')} /> : (visible ? <ApprovalReview ctx={ctx} api={api} SessionProvider={SessionProvider} renderSlot={renderSlot} onOpenReminder={id => openAssistantThread(ctx, id)} /> : null)}</div></section>}</div>
    <div hidden={section !== 'goals'} style={section !== 'goals' ? { display: 'none' } : undefined}>{(section === 'goals' || dirtySections.includes('goals')) && <Goals api={api} onDirtyChange={dirtyEditor('goals')} />}</div>
    <div hidden={section !== 'memory'} style={section !== 'memory' ? { display: 'none' } : undefined}>{(section === 'memory' || dirtySections.includes('memory')) && <MemoryPage api={api} refresh={refresh} onDirtyChange={dirtyEditor('memory')} entries={snapshot.memories || []} threadId={threadId} />}</div>
    <div hidden={section !== 'artifacts'} style={section !== 'artifacts' ? { display: 'none' } : undefined}>{(section === 'artifacts' || dirtySections.includes('artifacts')) && <Artifacts api={api} onOpenOffice={openOffice} />}</div>
    <div hidden={section !== 'connections'} style={section !== 'connections' ? { display: 'none' } : undefined}>{(section === 'connections' || dirtySections.includes('connections')) && <Connections key={connectionsBot ? JSON.stringify([groupBotKey(connectionsBot), connectionsBot.hostGeneration]) : 'main'} bot={connectionsBot} api={api} active={visible && section === 'connections'} onDirtyChange={dirtyEditor('connections')} />}</div>
    <div hidden={section !== 'vault'} style={section !== 'vault' ? { display: 'none' } : undefined}>{(section === 'vault' || dirtySections.includes('vault')) && <VaultSettingsSection onDirtyChange={dirtyEditor('vault')} />}</div>
    <div hidden={section !== 'system-files'} style={section !== 'system-files' ? { display: 'none' } : undefined}>{(section === 'system-files' || dirtySections.includes('system-files')) && <SystemFiles api={api} onPreviewChange={setSystemPreview} />}</div>
  </div></div>;
}

function retainSession(ctx, sessionId, threadId = 'main') {
  const controller = new AbortController();
  let reference;
  const ready = (async () => {
    // Retaining a cold official session also resumes its writer. Let the
    // assistant finish installing its session before the client can retain it.
    let ensured;
    try { ensured = await api('ensure', { threadId }, controller.signal); }
    catch (cause) { if (controller.signal.aborted) return; throw cause; }
    if (controller.signal.aborted || ensured.sessionId !== sessionId) return;
    reference = await retainAssistantSession(ctx.sessions, sessionId, controller.signal);
    if (controller.signal.aborted) { reference.release(); return; }
    await reference.ready;
  })();
  return { ready, release() { controller.abort(); reference?.release(); } };
}
function PendingCard({ pending, title }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [answers, setAnswers] = useState({});
  useSyncExternalStore(pending.subscribe || (() => () => {}), pending.getSnapshot || (() => null));
  async function respond(value) {
    if (busy) return; setBusy(true); setError('');
    try { await pending.answer(value); } catch (cause) { setError(cause.message); setBusy(false); }
  }
  const questions = pending.questions || [];
  const ready = questions.every(question => answers[question.id]?.selected?.length || answers[question.id]?.custom?.trim());
  return <section className="ba-pending" aria-label="等待你的决定"><strong>{title} · 需要回答</strong>{['question', 'plan-review'].includes(pending.kind) ? <>{questions.map(question => <fieldset key={question.id}><legend>{question.question}</legend>{question.detail && <p>{question.detail}</p>}{(question.options || []).map(option => <label className="ba-checkbox" key={option.label}><input type={question.multiSelect ? 'checkbox' : 'radio'} name={`${pending.key}-${question.id}`} checked={(answers[question.id]?.selected || []).includes(option.label)} onChange={event => { pending.engage?.(); const prior = answers[question.id]?.selected || []; const selected = question.multiSelect ? event.target.checked ? [...prior, option.label] : prior.filter(label => label !== option.label) : [option.label]; setAnswers({ ...answers, [question.id]: { ...answers[question.id], selected } }); }} />{option.label}{option.description && <small>{option.description}</small>}</label>)}<textarea aria-label={`${question.question} 补充回答`} rows={2} value={answers[question.id]?.custom || ''} onChange={event => { pending.engage?.(); setAnswers({ ...answers, [question.id]: { ...answers[question.id], custom: event.target.value } }); }} /></fieldset>)}<Button variant="ghost" disabled={busy || !ready} onClick={() => respond({ answers: questions.map(question => ({ id: question.id, selected: answers[question.id]?.selected || [], ...(answers[question.id]?.custom ? { custom: answers[question.id].custom } : {}) })) })}>提交回答</Button></> : <p>此交互暂不支持，请在原会话中处理。</p>}{error && <p role="alert">{error}</p>}</section>;
}
const EMPTY_STATUSES = new Map();
const EMPTY_SESSIONS = { byId: {} };
function PendingInteractions({ ctx, threads, currentSessionId }) {
  const source = sessionStatusSource(ctx);
  const statuses = useSyncExternalStore(listener => source?.subscribe(listener) || (() => {}), () => source?.getSnapshot() || EMPTY_STATUSES);
  return <div className="ba-pending-list">{threads.filter(thread => thread.sessionId !== currentSessionId).map(thread => {
    const pending = statuses.get(thread.sessionId)?.pendingInteraction;
    return pending && pending.kind !== 'approval' ? <PendingCard key={pending.key} pending={pending} title={thread.id === 'main' ? '主聊天' : thread.title || '旁聊'} /> : null;
  })}</div>;
}
function UIIcon({ name, ...props }) {
  const mapped = { 'arrow-up': 'chevronDown', 'arrow-down': 'chevronDown', menu: 'more', stop: 'close' };
  const icon = <BaseIcon name={mapped[name] || name} {...props} />;
  return name === 'arrow-up' ? <span style={{ display: 'inline-flex', transform: 'rotate(180deg)' }}>{icon}</span> : icon;
}
async function request(action, args, signal) {
  const path = action === 'integrationToken' ? 'api/commander-integration/token' : 'api/commander/assistant';
  const url = new URL(path, document.baseURI), done = perfTrace.time('assistant:' + action);
  // These finite reads must release shared state/history promises even when a
  // mobile connection stalls after headers. Mutations keep their own semantics.
  const finiteRead = action === 'botDocument' && args.document.op === 'read' || action === 'groupBotThreads' && args.operation === 'list';
  const deadline = finiteRead || ['state', 'ensure', 'history', 'groupBotHistory', 'replyFileSource', 'listBots', 'botModelCatalog', 'connectionCatalog'].includes(action) ? AbortSignal.timeout(20000) : null;
  if (deadline) signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    if (deadline) signal.throwIfAborted();
    const response = (async () => readJsonResponse(await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...args }), signal }), url))();
    return await (deadline ? abortable(response, signal) : response);
  } catch (cause) {
    if (deadline?.aborted && cause === deadline.reason) throw new Error('连接超时，请检查网络后重试');
    throw cause;
  }
  finally { done(); }
}
// Frequent reads leave the state snapshot valid; every other action may change it.
const STATE_PRESERVING = new Set(['history', 'groupBotHistory', 'groupBotCommunications', 'groupBotChannelHistory', 'groupBotConnection', 'openBotChannel', 'sessionHistory', 'ensure', 'tasks', 'groupTasks', 'groupTaskDetail', 'groupTaskConversation', 'sessionRole', 'approvalOrigins', 'executionSessions', 'nativeWorkerSession', 'executionSummaryActivity', 'petCatalog', 'goalList', 'connectionCatalog', 'connectionStatus', 'listBots', 'botModelCatalog', 'replyFileSource', 'artifacts', 'integrationToken']);
const ensuredSessions = new Map();
let stateEpoch = 0, stateRead = null;
/** A reader arriving after this point never shares a state read that began before it. */
function invalidateAssistantState() { stateEpoch++; }
function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    // The shared read always has a handler, including after this caller left.
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
// Sidebar, page, board and sounds react to the same invalidation; they share its one read.
export function readState(signal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  let read = stateRead;
  if (!read || read.epoch !== stateEpoch) {
    const order = assistantConfigSync.begin();
    read = stateRead = { epoch: stateEpoch };
    read.promise = request('state', {}).then(response => ({ ...response, config: assistantConfigSync.accept(response.config, order) }))
      .finally(() => { if (stateRead === read) stateRead = null; });
  }
  return abortable(read.promise, signal);
}
async function api(action, args = {}, signal, { announce = true } = {}) {
  if (action === 'state' && !Object.keys(args).length) return readState(signal);
  const order = assistantConfigSync.begin();
  let response;
  try { response = await request(action, args, signal); }
  finally {
    if (!STATE_PRESERVING.has(action) && !(action === 'botDocument' && args.document.op === 'read')
      && !(action === 'groupBotThreads' && args.operation === 'list')) invalidateAssistantState();
  }
  if (signal?.aborted && action === 'config') signal.throwIfAborted();
  if (['config', 'petApply', 'petRestore'].includes(action)) return assistantConfigSync.accept(response.config || response, order);
  // Every poll and background retain ensures its thread. Only a first or replaced
  // session changes what the sidebar, ownership and review lists must reread.
  const threadId = args.threadId ?? 'main';
  const reset = action === 'resetMain' || action === 'resetThread';
  if (reset) ensuredSessions.delete(threadId);
  if (reset || (action === 'ensure' && ensuredSessions.get(threadId) !== response.sessionId)) {
    if (action === 'ensure') ensuredSessions.set(threadId, response.sessionId);
    invalidateAssistantState();
    if (announce) document.dispatchEvent(new Event('benchgo:assistant-changed'));
  }
  return response;
}
function Hint({ label, children }) { return <Tooltip label={label} delayMs={450} portal>{children}</Tooltip>; }
function IconButton({ icon, label, ...props }) { return <Button variant="ghost" type="button" className="ba-icon" title={label} aria-label={label} {...props}><UIIcon name={icon} size={17} /></Button>; }
function Field({ label, children }) { return <label className="ba-field"><span>{label}</span>{children}</label>; }
function Picker({ label, value, options, placeholder = '选择', allowCustom = false, disabled = false, searchable = true, onChange }) {
  const id = useId();
  const items = options.map(item => typeof item === 'string' ? { value: item, label: item } : item);
  return <div className="ba-field"><label htmlFor={id}>{label}</label><CustomSelect id={id} aria-label={label} value={value} options={items.map(item => ({ ...item, searchText: item.label + ' ' + item.value }))} placeholder={placeholder} searchable={searchable} allowCustom={allowCustom} disabled={disabled} onChange={onChange} /></div>;
}
const harnesses = [
  { value: 'official', label: 'DeepSeek Harness', icon: <ToolBrandIcon tool="deepseek" size={18} colored /> },
  { value: 'codex', label: 'Codex', icon: <ToolBrandIcon tool="codex" size={18} colored /> },
  { value: 'claude', label: 'Claude Code', icon: <ToolBrandIcon tool="claude" size={18} /> },
];

function ModelFields({ value, harness, canChangeHarness, onChange }) {
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(value), [draftHarness, setDraftHarness] = useState(harness);
  const activeHarness = open ? draftHarness : harness;
  return <ModelSelection open={open} saved={value} harness={activeHarness} draft={draft} canChangeHarness={canChangeHarness}
    onOpen={() => { setDraft(value); setDraftHarness(harness); setOpen(true); }}
    onClose={() => setOpen(false)}
    onHarnessChange={next => {
      if (next === draftHarness) return;
      setDraftHarness(next);
      setDraft(next === harness ? value : { providerId: '', modelId: '' });
    }} onDraftChange={setDraft} onApply={() => { onChange(draft, draftHarness); setOpen(false); }} />;
}

function ModelSelection({ open, saved, harness, draft: value, canChangeHarness, onOpen, onClose, onHarnessChange, onDraftChange: onChange, onApply }) {
  const [catalog, setCatalog] = useState(() => assistantModelCatalog.peek() || { providers: [], models: [] }), [error, setError] = useState('');
  const [toolCatalog, setToolCatalog] = useState(() => pickerCatalog.peek()), [toolError, setToolError] = useState('');
  const revision = useSyncExternalStore(assistantModelCatalog.subscribe, assistantModelCatalog.getSnapshot);
  const toolRevision = useSyncExternalStore(pickerCatalog.subscribe, pickerCatalog.getSnapshot);
  const [loading, setLoading] = useState(() => assistantModelCatalog.peek() === null);
  const errorMessage = harness === 'official' ? error : toolError;
  useEffect(() => {
    let active = true;
    setError(''); setToolError('');
    if (harness !== 'official') {
      setLoading(pickerCatalog.peek() === null);
      pickerCatalog.load().then(next => { if (active) setToolCatalog(next); }).catch(cause => { if (active) setToolError(cause.message); }).finally(() => { if (active) setLoading(false); });
      return () => { active = false; };
    }
    setLoading(assistantModelCatalog.peek() === null);
    loadCatalog().then(next => { if (active) { setCatalog(next); setError(''); } }).catch(cause => { if (active) setError(cause.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision, toolRevision, harness]);
  const routes = harness === 'official' ? [] : (toolCatalog?.routes || []).filter(row => row.tool === harness);
  const allowedProviders = new Set(routes.map(row => row.providerId));
  const externalProviders = toolCatalog?.providers || [];
  const modelProviders = new Set(catalog.models.map(model => model.provider));
  const rows = harness === 'official' ? catalog.providers.filter(provider => !provider.id.startsWith('commander-')) : externalProviders;
  const providers = rows.flatMap(provider => {
    const available = harness === 'official' ? provider.available !== false && modelProviders.has(provider.id) : allowedProviders.has(provider.id);
    if (!available && provider.id !== routerGo.id && provider.id !== value.providerId) return [];
    return [{ ...provider, disabled: !available, reason: available ? undefined : provider.error || provider.unavailableTools?.[harness] || provider.unavailableReason || '暂无兼容模型' }];
  });
  const providerSelected = providers.some(provider => provider.id === value.providerId && !provider.disabled);
  const unavailable = errorMessage ? '供应商目录读取失败' : loading ? '正在读取供应商目录…' : '当前供应商暂不可用';
  if (value.providerId && value.providerId !== routerGo.id && !providers.some(provider => provider.id === value.providerId)) providers.push({ id: value.providerId, disabled: true, reason: unavailable });
  const providerOptions = prioritizeRouterGo(providers, { ...routerGo, disabled: true,
    reason: loading || errorMessage ? unavailable : '暂无可用模型，请检查模型设置' }).map(provider => {
    const option = providerOption(provider);
    return provider.disabled && !loading && !errorMessage ? { ...option, selectedLabel: `${option.label} · 不可用` } : option;
  });
  const officialModels = harness === 'official' && providerSelected ? catalog.models.filter(model => model.provider === value.providerId) : [];
  const models = harness === 'official'
    ? officialModels.map(model => ({ value: model.id, label: model.name || model.id }))
    : routes.filter(row => !value.providerId || row.providerId === value.providerId).map(row => ({ value: row.nativeModelId, label: row.name || row.nativeModelId }));
  const selectedModel = harness === 'official'
    ? officialModels.find(model => model.id === value.modelId)
    : routes.find(route => route.providerId === value.providerId && route.nativeModelId === value.modelId);
  const { reasoning, reasoningUnavailable } = selectedModel ?? {};
  const efforts = (reasoning?.efforts || []).map(({ id, name }) => ({ id, name: Object.hasOwn(reasoningLevelLabels, id) ? reasoningLevelLabels[id] : name || id }));
  const effort = value.options?.reasoningEffort;
  const showReasoning = !loading && !errorMessage && providerSelected && !!value.modelId;
  const unsupportedEffort = showReasoning && !reasoningUnavailable && effort !== undefined && !efforts.some(item => item.id === effort);
  const { reasoningEffort: _oldEffort, ...otherOptions } = value.options ?? {};
  const withEffort = (model, reasoningEffort) => {
    const next = { ...model };
    const options = reasoningEffort ? { ...otherOptions, reasoningEffort } : otherOptions;
    if (Object.keys(options).length) next.options = options;
    else delete next.options;
    return next;
  };
  const selectModel = (providerId, modelId) => {
    if (providerId !== value.providerId || modelId !== value.modelId) onChange(withEffort({ ...value, providerId, modelId }));
  };
  const effortOptions = [{ id: '', name: '默认' }, ...efforts];
  const currentHarness = harnesses.find(item => item.value === harness);
  const savedProvider = providerOptions.find(item => item.value === saved.providerId);
  const savedModel = harness === 'official'
    ? catalog.models.find(model => model.provider === saved.providerId && model.id === saved.modelId)?.name
    : routes.find(row => row.providerId === saved.providerId && row.nativeModelId === saved.modelId)?.name;
  const unavailableCatalog = loading || !!errorMessage;
  const externalModelAvailable = models.some(item => item.value === value.modelId);
  return <>
    <Button className="ba-model-select-trigger" variant="outline" type="button" aria-label="选择工具与模型" aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
      {savedProvider?.icon || <UIIcon name="box" size={16} />}
      <span className="ba-model-selection-summary"><strong>{savedModel || saved.modelId || '选择模型'}</strong>{saved.providerId && <small>{savedProvider?.label || saved.providerId}{saved.options?.reasoningEffort && ` · ${Object.hasOwn(reasoningLevelLabels, saved.options.reasoningEffort) ? reasoningLevelLabels[saved.options.reasoningEffort] : saved.options.reasoningEffort}`}</small>}</span>
      <UIIcon name="chevronDown" size={15} />
    </Button>
    <Modal open={open} onClose={onClose} className="ba-model-dialog" contentClassName="ba-model-dialog-content" title="工具与模型" closeLabel="关闭" backdropBlur={false}
      footer={<><Button variant="ghost" type="button" onClick={onClose}>取消</Button>
        <Button type="button" disabled={unavailableCatalog || !providerSelected || !value.modelId || unsupportedEffort || (harness !== 'official' && !externalModelAvailable)} onClick={onApply}>应用</Button></>}>
      <div className="ba-model-fields">
        {canChangeHarness
          ? <Picker label="执行 Harness" value={harness} options={harnesses} searchable={false} onChange={onHarnessChange} />
          : <div className="ba-field"><span>执行 Harness</span><div className="ba-model-harness">{currentHarness?.icon}{currentHarness?.label}</div></div>}
        <Picker label="供应商" value={value.providerId || ''} options={providerOptions} placeholder="选择供应商" disabled={unavailableCatalog} onChange={providerId => { if (providerId !== value.providerId) selectModel(providerId, ''); }} />
        <Picker label="模型" value={value.modelId || ''} options={models} placeholder={value.modelId || '选择模型'} allowCustom={harness === 'official' && providerSelected} disabled={unavailableCatalog || !providerSelected} onChange={modelId => selectModel(value.providerId, modelId)} />
      </div>
      {loading ? <Loading label="正在读取模型目录" compact /> : errorMessage ? <p className="ba-model-feedback" data-error="true" role="alert"><span>模型目录加载失败：{errorMessage}。</span><Button variant="ghost" type="button" onClick={() => harness === 'official' ? assistantModelCatalog.invalidate() : pickerCatalog.invalidate()}>重试</Button></p> : providers.every(provider => provider.disabled) && <p className="ba-model-feedback" role="status"><UIIcon name="server" size={15} /><span>{harness === 'official' ? '目录中还没有供应商，可在模型设置中配置。' : toolCatalog?.tools?.find(tool => tool.id === harness)?.routeReason || '当前 Harness 没有可用的 API 模型组合。'}</span></p>}
      {unsupportedEffort && <p className="ba-model-feedback" data-error="true" role="alert"><span>原档位已不可用（{effort}）</span><Button variant="ghost" type="button" onClick={() => onChange(withEffort(value))}>恢复默认</Button></p>}
      {efforts.length > 0 && <ModelEffortPicker options={effortOptions} value={effort ?? ''} disabled={unavailableCatalog} onCommit={effortId => onChange(withEffort(value, effortId))} />}
      {showReasoning && reasoningUnavailable && <p className="ba-model-feedback" data-error="true" role="alert"><span>暂时无法读取推理档位。</span><Button variant="ghost" type="button" onClick={() => assistantModelCatalog.invalidate()}>重试</Button></p>}
      {showReasoning && !reasoningUnavailable && !unsupportedEffort && !efforts.length && <p className="ba-model-feedback" role="status">模型目录未提供此模型的推理档位。</p>}
    </Modal>
  </>;
}
function createConfigEditorState() {
  const listeners = new Set();
  let state = {};
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    update(fields) {
      state = { ...state, ...fields };
      for (const listener of listeners) listener();
    },
  };
}

function ConfigEditor({ latestConfig, refresh, onDirtyChange, modelEditor, children }) {
  const [localEditor] = useState(createConfigEditorState);
  const editor = modelEditor || localEditor;
  const { draft, savedConfig, busy, saved, saveError } = useSyncExternalStore(editor.subscribe, editor.getSnapshot);
  const cleanConfig = (savedConfig?.revision > latestConfig.revision) ? savedConfig : latestConfig;
  const baseConfig = draft?.baseConfig || cleanConfig;
  const config = draft?.config || cleanConfig;
  const [confirm, confirmation] = useConfirmation();
  const [discardOpen, setDiscardOpen] = useState(false);
  const errorMessage = useRef(null);
  useEffect(() => { if (saveError) { errorMessage.current?.focus({ preventScroll: true }); errorMessage.current?.scrollIntoView({ block: 'nearest' }); } }, [saveError]);
  const makePatch = modelEditor ? roleModelConfigPatch : (next, base) => next.name === base.name ? {} : { name: next.name };
  const patch = makePatch(config, baseConfig);
  const dirty = Object.keys(patch).length > 0;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const change = update => {
    const next = { ...config, ...update };
    const draft = Object.keys(makePatch(next, baseConfig)).length ? { baseConfig, config: next } : null;
    editor.update({ draft, saved: '', saveError: null });
  };
  const discard = () => {
    setDiscardOpen(false);
    editor.update({ draft: null, saved: '', saveError: null });
  };
  const onDiscard = async () => {
    if (modelEditor) { setDiscardOpen(true); return; }
    if (await confirm({ title: '放弃未保存的修改？', description: '取消后将恢复到已保存的设置。', confirmLabel: '放弃修改', cancelLabel: '继续编辑', destructive: true })) discard();
  };
  async function save(event) {
    event.preventDefault();
    if (editor.getSnapshot().busy || !dirty) return;
    const invalid = modelEditor && validateModelSettings(config);
    if (invalid) { editor.update({ saveError: invalid }); return; }
    editor.update({ busy: true, saved: '', saveError: null });
    try {
      const response = await saveConfigPatch(api, baseConfig, patch);
      editor.update({ draft: null, savedConfig: response.config || response, saved: '已保存' });
      if (modelEditor) document.dispatchEvent(new Event('benchgo:assistant-changed'));
      // The config response already updates every subscriber; a state refresh is
      // independent, so a later network failure cannot turn a successful save into failure.
      if (refresh) void refresh().catch(cause => editor.update({ saved: '已保存，刷新失败：' + cause.message }));
    } catch (cause) { editor.update({ saveError: { message: cause.message || '保存未完成，请重试。' } }); }
    finally { editor.update({ busy: false }); }
  }
  return <form className="ba-identity-pane" onSubmit={save}>{confirmation}<fieldset disabled={busy} aria-label={modelEditor ? '模型设置' : '身份配置'} className="ba-identity-panel" data-tab={modelEditor ? 'models' : 'identity'}>
    {children({ config, change, saveError })}
  </fieldset>{saveError && <div className="ba-identity-error" role="alert" tabIndex={-1} ref={errorMessage}><UIIcon name="close" size={16} /><span>{saveError.message}</span></div>}
    {(dirty || saved || busy || saveError) && <footer className="ba-identity-save" data-dirty={dirty}>
      <span role="status"><UIIcon name={busy ? 'refresh' : dirty ? 'edit' : 'check'} size={16} />{busy ? '正在保存…' : saved || '有未保存的修改'}</span>
      <div className="ba-row-actions">{dirty && <Button variant="ghost" type="button" className="ba-quiet" disabled={busy} onClick={onDiscard}>取消修改</Button>}<Button variant="default" type="submit" className="ba-primary" disabled={busy || !dirty}>{busy ? '保存中…' : saveError ? '重试保存' : '保存更改'}</Button></div>
    </footer>}
    {modelEditor && <Modal open={discardOpen} onClose={() => setDiscardOpen(false)} title="放弃未保存的修改？" description="取消后将恢复到已保存的模型设置。" closeLabel="关闭" tone="warning" backdropBlur={false}
      footer={<><Button variant="ghost" onClick={() => setDiscardOpen(false)}>继续编辑</Button><Button variant="destructive" onClick={discard}>放弃修改</Button></>} />}
  </form>;
}

function Identity({ snapshot, refresh, onDirtyChange, onDesign, requestedTab, active }) {
  return <ConfigEditor latestConfig={snapshot.config} refresh={refresh} onDirtyChange={onDirtyChange}>
    {({ config, change }) => <PetSettings api={api} config={snapshot.config} onChanged={refresh} onDesign={onDesign} active={active} focusAssets={requestedTab === 'pet'}
      identityFields={<Field label="名字"><input placeholder="未命名（可选）" maxLength={100} value={config.name || ''} onChange={event => change({ name: event.target.value })} /></Field>} />}
  </ConfigEditor>;
}

function RoleModelEditor({ config, editor }) {
  return <ConfigEditor latestConfig={config} modelEditor={editor}>
    {({ config, change, saveError }) => <ModelSettings config={config} validationError={saveError} onChange={change} ModelFields={ModelFields} IconButton={IconButton} />}
  </ConfigEditor>;
}

function AssistantModelSettings({ editor }) {
  const config = useSyncExternalStore(assistantConfigSync.subscribe, assistantConfigSync.getSnapshot);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    const load = () => readState(controller.signal).then(({ config }) => {
      if (!config) throw new Error('模型配置暂不可用');
      if (!controller.signal.aborted) setError('');
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    void load();
    document.addEventListener('benchgo:assistant-changed', load);
    return () => { controller.abort(); document.removeEventListener('benchgo:assistant-changed', load); };
  }, [attempt]);
  return <section className="ba-role-model-settings" aria-label="协作模型">
    <style>{modelSettingsCss}</style>
    <h2>协作模型</h2>
    {error && <div className="ba-model-feedback" role="alert" data-error="true"><span>读取协作模型设置失败：{error}</span><Button variant="ghost" onClick={() => setAttempt(value => value + 1)}>重试</Button></div>}
    {config ? <RoleModelEditor config={config} editor={editor} /> : !error && <Loading label="正在读取协作模型设置" compact />}
    <BotModelSettings api={api} />
  </section>;
}

function mountAssistantModelSettings(ctx) {
  const editor = createConfigEditorState();
  ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
    name: 'settings.models.footer', id: 'benchgo-assistant-models', inject: () => ({ editor }),
  }, AssistantModelSettings));
}

function mergeHistory(previous, incoming, earlier = false) {
  if (!earlier && incoming.sessionId && incoming.sessionId !== previous.sessionId) previous = { messages: [], running: false };
  const unique = values => [...new Map(values.map((value, index) => [value.id || value.url || `${value.role || 'message'}:${value.time || index}:${index}`, value])).values()];
  const stable = (previous.messages || []).filter(message => !message.streaming);
  const messages = earlier ? unique([...(incoming.messages || []), ...(previous.messages || [])]) : unique([...stable, ...(incoming.messages || [])]);
  const pagination = earlier || previous.nextBefore === undefined ? incoming : previous;
  const mergeFiles = field => unique(earlier ? [...(incoming[field] || []), ...(previous[field] || [])]
    : [...(previous[field] || []), ...(incoming[field] || [])]);
  return { ...previous, ...(earlier ? {} : incoming), messages,
    images: mergeFiles('images'), media: mergeFiles('media'),
    hasMore: pagination.hasMore, nextBefore: pagination.nextBefore };
}
// Background retention follows every session's status and activity. Owning those
// subscriptions here keeps unrelated sessions from re-rendering the open transcript.
function BackgroundSessions({ ctx, state, selectedSessionId }) {
  const retained = useRef(new Map());
  const statusSource = sessionStatusSource(ctx), sessionSource = ctx.sessions?.list;
  const statuses = useSyncExternalStore(listener => statusSource?.subscribe(listener) || (() => {}), () => statusSource?.getSnapshot() || EMPTY_STATUSES);
  const sessions = useSyncExternalStore(listener => sessionSource?.subscribe(listener) || (() => {}), () => sessionSource?.getSnapshot() || EMPTY_SESSIONS);
  const ensureScope = async (sessionId, id) => {
    if (!sessionId) throw new Error('助手会话尚未准备就绪');
    if (!retained.current.has(sessionId)) retained.current.set(sessionId, retainSession(ctx, sessionId, id));
    const scope = retained.current.get(sessionId);
    try { await scope.ready; }
    catch (cause) {
      if (retained.current.get(sessionId) !== scope) return;
      retained.current.delete(sessionId); scope.release();
      throw cause;
    }
  };
  useEffect(() => () => { for (const scope of retained.current.values()) scope.release(); retained.current.clear(); }, [ctx]);
  useEffect(() => {
    const background = assistantBackgroundSessions(state, selectedSessionId, statuses, sessions);
    for (const [sessionId, scope] of retained.current) if (!background.has(sessionId)) { scope.release(); retained.current.delete(sessionId); }
    for (const [sessionId, id] of background) void ensureScope(sessionId, id).catch(cause => { console.warn('[BenchGo] background session connection failed', cause); });
  }, [state?.threads, state?.mainSessionId, selectedSessionId, statuses, sessions]);
  return null;
}
export function AssistantPage({ ctx, SessionProvider, renderSlot }) {
  const execution = useSyncExternalStore(executionSessionNavigation.subscribe, executionSessionNavigation.getSnapshot);
  const [snapshot, setSnapshot] = useState(null), [error, setError] = useState(''), [tab, setTab] = useState(selectedAssistantTab);
  const [threadId, setThreadId] = useState(selectedAssistantThread), [history, replaceHistory] = useState({ messages: [], running: false });
  const [requestedTask, setRequestedTask] = useState(selectedAssistantTask);
  const [connectionsBot, setConnectionsBot] = useState(selectedConnectionsBot);
  const [resourceBot, setResourceBot] = useState(selectedResourceBot);
  const resourceKey = resourceBot && JSON.stringify([groupBotKey(resourceBot), resourceBot.hostGeneration]);
  const [groupBot, setGroupBot] = useState(selectedGroupBot);
  const [clearingId, setClearingId] = useState(null);
  const clearingThread = useRef(null), clearCommand = useRef(null);
  const threads = snapshot?.state?.threads || [];
  const selected = threads.find(thread => thread.id === threadId);
  const botId = selected?.botId ?? selectedLocalBotId ?? 'default';
  const ownerBot = snapshot?.state?.bots?.find(bot => bot.id === botId);
  const botModel = ownerBot?.modelPreference?.model;
  const localBot = snapshot && {
    ...ownerBot,
    id: botId,
    threadId: ownerBot?.threadId ?? 'main',
    name: (botId === 'default' ? snapshot.config.name : ownerBot?.name || threads.find(row => row.id === ownerBot?.threadId)?.title) || 'BOT',
    pet: botId === 'default' ? snapshot.config.pet : ownerBot?.pet,
  };
  const main = threadId === 'main', chatName = main ? '主聊天' : '旁聊';
  const canClear = main || !!selected && !selected.sourceKey && !selected.archived;
  useEffect(() => {
    const openThread = event => { setGroupBot(null); select(event.detail); };
    document.addEventListener('benchgo:assistant-thread', openThread);
    return () => document.removeEventListener('benchgo:assistant-thread', openThread);
  }, []);
  useEffect(() => {
    const openTab = event => { setGroupBot(null); setTab(event.detail || 'chat'); setRequestedTask(selectedAssistantTask); setConnectionsBot(selectedConnectionsBot); setResourceBot(selectedResourceBot); };
    document.addEventListener('benchgo:assistant-tab', openTab);
    return () => document.removeEventListener('benchgo:assistant-tab', openTab);
  }, []);
  useEffect(() => {
    const selectGroupBot = event => setGroupBot(event.detail);
    document.addEventListener('benchgo:assistant-group-bot', selectGroupBot);
    return () => document.removeEventListener('benchgo:assistant-group-bot', selectGroupBot);
  }, []);
  const current = useRef(threadId), epoch = useRef(0), historyReads = useRef(new Map());
  // Unchanged messages keep their identity, so a poll re-renders only rows whose data moved.
  const setHistory = value => { if (!value.threadId || value.threadId === current.current) replaceHistory(previous => structuralShare(previous, mergeHistory(previous, value))); };
  const readHistory = async id => {
    const requestEpoch = epoch.current;
    const value = await api('history', { threadId: id });
    if (current.current === id && epoch.current === requestEpoch) setHistory(value);
  };
  // One read per thread at a time. Callers arriving meanwhile share a single
  // trailing read, which starts after their change and therefore observes it.
  const refreshHistory = (id, signal) => {
    if (clearingThread.current === id) return Promise.resolve();
    const reads = historyReads.current, active = reads.get(id);
    const requestEpoch = epoch.current;
    const start = () => {
      if (epoch.current !== requestEpoch || clearingThread.current === id) return Promise.resolve();
      const entry = { epoch: requestEpoch, queued: null };
      entry.running = readHistory(id).finally(() => { if (reads.get(id) === entry) reads.delete(id); });
      reads.set(id, entry);
      return entry.running;
    };
    if (!active || active.epoch !== requestEpoch) return abortable(start(), signal);
    active.queued ||= active.running.then(start, start);
    return abortable(active.queued, signal);
  };
  const latestHistory = useRef(history);
  latestHistory.current = history;
  // The conversation context is memoized on these callbacks; they outlive history commits.
  const loadEarlier = useCallback(async () => {
    const { hasMore, nextBefore } = latestHistory.current;
    if (!hasMore || nextBefore == null || clearingThread.current === current.current) return;
    const id = current.current, requestEpoch = epoch.current;
    const page = await api('history', { threadId: id, before: nextBefore });
    if (current.current === id && epoch.current === requestEpoch) replaceHistory(previous => structuralShare(previous, mergeHistory(previous, page, true)));
  }, []);
  const openExecution = useCallback(target => openExecutionSession(ctx, target), [ctx]);
  const openResources = useCallback((next, selection) => openAssistantTab(ctx, next, selection), [ctx]);
  const configureModel = useCallback(() => openSettingsSection(ctx.slots, 'models'), [ctx]);
  useEffect(() => {
    if (tab !== 'chat' || !history.sessionId) return;
    let timer, disposed = false;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.hidden) return;
        void refreshHistory(threadId).catch(cause => { if (!disposed) setError(cause.message); });
      }, 100);
    };
    document.addEventListener('benchgo:assistant-history-changed', changed);
    return () => { disposed = true; clearTimeout(timer); document.removeEventListener('benchgo:assistant-history-changed', changed); };
  }, [threadId, tab, history.sessionId]);
  current.current = threadId;
  const refreshCurrent = useRef(null);
  refreshCurrent.current = () => refreshHistory(threadId);
  // Message controls are memoized on this callback; it must outlive history commits.
  const onRefresh = useCallback(() => refreshCurrent.current(), []);
  const stateRequest = useRef(0);
  const refresh = async (signal) => { const request = ++stateRequest.current; const value = await api('state', {}, signal); if (request === stateRequest.current) setSnapshot(previous => structuralShare(previous, { ...value, config: assistantConfigSync.getSnapshot() || value.config })); return value; };
  const loadErrors = useRef(new Map()), loadAttempts = useRef(new Map());
  const readResource = async (source, operation, signal) => {
    const attempt = (loadAttempts.current.get(source) || 0) + 1, requestEpoch = epoch.current;
    loadAttempts.current.set(source, attempt);
    const report = message => {
      if (signal?.aborted || epoch.current !== requestEpoch || loadAttempts.current.get(source) !== attempt) return;
      const previous = [...new Set(loadErrors.current.values())].join('；');
      if (message) loadErrors.current.set(source, message); else loadErrors.current.delete(source);
      const next = [...new Set(loadErrors.current.values())].join('；');
      // A recovered read only clears its own error, preserving unrelated failures.
      setError(value => (message || value === previous) ? next : value);
    };
    try { const value = await operation(); report(''); return value; }
    catch (cause) { report(cause.message || String(cause)); throw cause; }
  };
  const retryLoad = async () => {
    setError(''); loadErrors.current.clear();
    await Promise.allSettled([
      readResource('state', () => refresh()),
      ...(tab === 'chat' ? [readResource('chat', async () => { await api('ensure', { threadId }); await refreshHistory(threadId); })] : []),
    ]);
  };
  const clearChat = async () => {
    if (!canClear || clearingThread.current || current.current !== threadId) return;
    clearingThread.current = threadId;
    setClearingId(threadId);
    setError('');
    let cleared = false, sessionId;
    const quiet = { announce: false };
    const setChatSession = next => setSnapshot(value => value ? { ...value, state: { ...value.state,
      ...(main ? { mainSessionId: next }
        : { threads: value.state.threads.map(thread => thread.id === threadId ? { ...thread, sessionId: next } : thread) }),
    } } : value);
    try {
      await api(main ? 'resetMain' : 'resetThread', main ? {} : { threadId }, undefined, quiet);
      cleared = true;
      stateRequest.current++;
      historyReads.current.delete(threadId);
      setChatSession(null);
      if (current.current === threadId) {
        loadErrors.current.delete('chat');
        clearCommand.current.sessionId = null;
        epoch.current++;
        replaceHistory({ messages: [], running: false });
      }
      ({ sessionId } = await api('ensure', { threadId }, undefined, quiet));
      if (!sessionId) throw new Error('新会话未就绪');
      if (current.current === threadId) replaceHistory({ sessionId, messages: [], running: false });
      setChatSession(sessionId);
    } catch (cause) {
      const message = cause.message || String(cause);
      if (current.current === threadId) setError(cleared ? `${chatName}已清理，重新加载失败：${message}` : message);
    } finally {
      clearingThread.current = null;
      setClearingId(null);
      if (cleared) {
        stateRequest.current++;
        // Publish once the old transcript has been replaced, outside the reset/open sequence.
        setTimeout(() => {
          document.dispatchEvent(new CustomEvent('benchgo:assistant-changed', { detail: clearCommand }));
          if (sessionId && current.current === threadId) void readResource('chat', () => refreshHistory(threadId)).catch(() => {});
          void refresh().catch(() => {}); // The page poll reports shared state read errors.
        }, 0);
      }
    }
  };
  clearCommand.current = { sessionId: canClear && tab === 'chat' && !execution && !groupBot ? history.sessionId : null, run: clearChat };
  useEffect(() => {
    const registration = ctx.inject(['commandUi'], scope => {
      scope.effect(() => scope.commandUi.register({
        name: 'clear',
        label: () => '清理当前聊天',
        description: () => '清空当前聊天记录并开始新的对话',
        icon: props => <UIIcon name="trash" {...props} />,
        available: session => !clearingThread.current && !!clearCommand.current?.sessionId && clearCommand.current.sessionId === session.sessionId,
        ui: { kind: 'action', run: session => { if (clearCommand.current?.sessionId === session.sessionId) void clearCommand.current.run(); } },
      }));
    });
    return () => { void registration.dispose(); };
  }, [ctx]);
  useEffect(() => {
    let disposed = false, timer, inFlight, opened = false;
    const visible = () => !document.hidden && (!ctx?.layout?.panelInfo || ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL);
    const tick = async () => {
      clearTimeout(timer);
      if (disposed || inFlight || !visible()) return;
      const controller = new AbortController(); inFlight = controller;
      try {
        await Promise.allSettled([
          readResource('state', () => refresh(controller.signal), controller.signal),
          ...(tab === 'chat' && clearingThread.current !== threadId ? [readResource('chat', async () => {
            if (!opened) { await api('ensure', { threadId }, controller.signal); opened = true; }
            if (!disposed) await refreshHistory(threadId, controller.signal);
          }, controller.signal)] : []),
        ]);
      }
      finally {
        inFlight = null;
        if (!disposed && visible()) timer = setTimeout(tick, controller.signal.aborted ? 0 : 30000);
      }
    };
    const wake = event => {
      if (event?.type === 'benchgo:assistant-changed' && event.detail === clearCommand) return;
      clearTimeout(timer);
      if (visible()) void tick(); else inFlight?.abort();
    };
    const unsubscribe = ctx?.layout?.panelInfo?.subscribe(wake);
    document.addEventListener('visibilitychange', wake);
    document.addEventListener('benchgo:assistant-changed', wake);
    window.addEventListener('online', wake);
    void tick();
    return () => { disposed = true; inFlight?.abort(); clearTimeout(timer); unsubscribe?.(); document.removeEventListener('visibilitychange', wake); document.removeEventListener('benchgo:assistant-changed', wake); window.removeEventListener('online', wake); };
  }, [threadId, tab, ctx]);
  const select = (id) => { const next = id || 'main'; selectedAssistantThread = next; setTab('chat'); if (current.current === next) return; epoch.current++; current.current = next; setThreadId(next); replaceHistory({ messages: [], running: false }); loadErrors.current.clear(); setError(''); };
  const view = tab === 'chat' ? 'chat' : 'studio', clearingChat = threadId === clearingId;
  const scopedResources = tab === 'bot-resources' && resourceBot;
  if (scopedResources && !botResourceDrafts.has(resourceKey)) botResourceDrafts.set(resourceKey, new Map());
  const obscured = !!(execution || groupBot);
  const dismissLoadError = () => { loadErrors.current.clear(); setError(''); };
  const picker = (bot, currentThreadId, title, channel, onSelect) => <BotConversationPicker key={groupBotKey(bot)}
    bot={bot} currentThreadId={currentThreadId} title={title} channel={channel} api={api} statusSource={sessionStatusSource(ctx)} onSelect={onSelect}
    renderChannels={onNavigate => <div className="ba-conversation-picker-channels"><BotCommunications
      ctx={ctx} active bot={bot} currentThread={currentThreadId} onNavigate={onNavigate} /></div>} />;
  const localPicker = !obscured && view === 'chat' && localBot && picker(localBot, threadId,
    selected?.sourceKey ? channelThreadTitle(selected) : threadId === localBot.threadId ? '主聊' : selected?.title || '旁聊',
    !!selected?.sourceKey, result => openAssistantThread(ctx, result.threadId, localBot.id));
  const remotePicker = groupBot && !execution && picker(groupBot, groupBot.communicationThreadId || groupBot.sideThreadId || groupBot.threadId,
    groupBot.communicationTitle || groupBot.sideTitle || '主聊', !!groupBot.communicationThreadId,
    result => openGroupBot(ctx, { ...groupBot, sessionId: result.sessionId, communicationThreadId: undefined, communicationTitle: undefined,
      sideThreadId: result.threadId === groupBot.threadId ? undefined : result.threadId, sideTitle: result.title }));
  return <ActivityProvider>
    <BackgroundSessions ctx={ctx} state={snapshot?.state} selectedSessionId={history.sessionId} />
    <div className="ba-root"><main className="ba-main">
      <div className="ba-assistant-content" hidden={obscured}>
        {snapshot && <PendingInteractions ctx={ctx} currentSessionId={tab === 'chat' ? history.sessionId : undefined} threads={[
          ...(snapshot.state.mainSessionId && !threads.some(thread => thread.id === 'main') ? [{ id: 'main', title: '主聊天', sessionId: snapshot.state.mainSessionId }] : []),
          ...threads.filter(thread => thread.sessionId),
          ...(!threads.some(thread => thread.sessionId === history.sessionId) && history.sessionId ? [{ id: threadId, title: selected?.title, sessionId: history.sessionId }] : []),
        ]} />}
        {!snapshot ? (error
          ? <ChatConnectionState message="暂时无法加载助手" description={error} retryLabel="重试加载" onRetry={retryLoad} />
          : <div className="ba-resource-initial"><ResourceState kind="loading" title="正在准备助手" description="正在读取配置与资源，请稍候。" /></div>)
          : <>
            <RetainedPane active={!obscured && view === 'studio' && !scopedResources}>
              <Studio active={!obscured && view === 'studio' && !scopedResources} requestedTab={tab} requestedTask={requestedTask} connectionsBot={connectionsBot}
                initialSection={['tasks', 'goals', 'memory', 'connections'].includes(tab) ? tab : 'identity'}
                snapshot={snapshot} ctx={ctx} refresh={refresh}
                threadId={threadId} SessionProvider={SessionProvider} renderSlot={renderSlot}
                loadError={view === 'studio' ? error : ''} onRetryLoad={retryLoad} onDismissLoadError={dismissLoadError} />
            </RetainedPane>
            {scopedResources && !obscured && <Studio key={resourceKey} snapshot={snapshot} ctx={ctx}
              refresh={refresh} resourceBot={resourceBot} resourceDrafts={botResourceDrafts.get(resourceKey)} initialSection="documents" />}
            {view === 'chat' && <>
              {clearingChat && history.sessionId && <Loading label={`正在清理${chatName}…`} compact />}
              {history.sessionId ? <AssistantConversation key={threadId} active={!obscured} ctx={ctx}
                sessionId={history.sessionId} threadId={threadId} channel={!!selected?.sourceKey} history={history} onLoadEarlier={loadEarlier} onRefresh={onRefresh}
                SessionProvider={SessionProvider} renderSlot={renderSlot} api={api} assistantName={snapshot.config.name}
                assistantConfig={snapshot.config} petExpression={snapshot.petExpression} onOpenResources={openResources} onOpenExecution={openExecution}
                conversationPicker={localPicker}
                loadError={error} onRetryLoad={retryLoad} onDismissLoadError={dismissLoadError}
                onClear={canClear ? clearChat : undefined} clearPending={clearingChat}
                onConfigureModel={!snapshot.config.models?.length && !botModel ? configureModel : undefined} />
                : <>{localPicker && <div className="ba-picker-fallback">{localPicker}</div>}{error
                  ? <ChatConnectionState message="聊天暂未连接" description={error} onRetry={retryLoad} />
                  : <div className="ba-resource-initial"><Loading label={`正在打开${chatName}`} /></div>}</>}
            </>}
          </>}
      </div>
      {execution && <ExecutionSessionPanel ctx={ctx} execution={execution} api={api} SessionProvider={SessionProvider} renderSlot={renderSlot}
        onClose={() => executionSessionNavigation.close()} onOpenTask={taskId => openAssistantTab(ctx, 'tasks', { taskId })} />}
      {groupBot && !execution && <GroupBotChat key={groupBotSessionKey(groupBot)} bot={groupBot} api={api} conversationPicker={remotePicker}
        onClose={() => openGroupBot(ctx, null)} />}
    </main>{!obscured && snapshot && tab === 'chat' && <ActivityPanel onOpenReminder={id => openAssistantThread(ctx, id)} api={api} ctx={ctx}
      sessionId={history.sessionId} SessionProvider={SessionProvider} renderSlot={renderSlot} onOpenExecution={openExecution}
      assistantConfig={snapshot.config} onOpenResources={(next, selection) => openAssistantTab(ctx, next, selection)} />}</div>
  </ActivityProvider>;
}
export function mountAssistant(ctx) {
  mountAssistantModelSettings(ctx);
  ctx.effect(() => {
    const openTask = event => {
      const task = typeof event.detail === 'string' ? { taskId: event.detail } : event.detail;
      if (typeof task?.taskId === 'string' && task.taskId) openAssistantTab(ctx, 'tasks', task);
    };
    document.addEventListener('benchgo:assistant-open-task', openTask);
    return () => document.removeEventListener('benchgo:assistant-open-task', openTask);
  });
  // Other modules announce changes with this event. Capture runs before every
  // consumer's listener, so none of them shares a read older than the change.
  ctx.effect(() => {
    document.addEventListener('benchgo:assistant-changed', invalidateAssistantState, true);
    return () => document.removeEventListener('benchgo:assistant-changed', invalidateAssistantState, true);
  });
  mountReplySound(ctx, api);
  mountAssistantActivity(ctx, api, () => {
    invalidateAssistantState();
    void api('state').catch(() => { /* The existing state readers handle transport failures. */ });
  });
  mountSessionRoleControls(ctx, api, async role => {
    if (role.role === 'router') { openAssistantThread(ctx, role.threadId); return; }
    const entries = (await api('executionSessions', { taskId: role.taskId })).sessions || [];
    const execution = entries.find(row => row.remote !== true && row.sessionId === role.sessionId);
    if (!execution) throw new Error('执行记录暂不可用，请在原任务查看当前执行。');
    await openExecutionSession(ctx, execution);
  });
  mountAssistantConversation(ctx);
  mountApprovalReview(ctx);
  const loadExecutionSessions = async signal => (await api('executionSessions', {}, signal)).sessions || [];
  registerExecutionSessionDiscovery(ctx, loadExecutionSessions);

  registerChannelMessages(ctx);
  ctx.effect(() => { const style = document.createElement('style'); style.textContent = css + '\n' + documentsCss; document.head.append(style); return () => style.remove(); });
  ctx.slots.inject('main', () => {
    const dispose = ctx.slots.register({ name: 'main', key: PANEL, children: { ...assistantConversationChildren, ...reviewApprovalChildren }, inject: () => ({ ctx }) }, AssistantPage);
    const pending = pendingAssistantPanel;
    pendingAssistantPanel = null;
    if (pending?.layout === ctx.layout && pending.signal && !pending.signal.aborted
      && ctx.layout.panelInfo.getSnapshot().activePanelId === null) {
      // Restore only an interrupted panel mount, without resetting its thread/tab.
      // Any subsequent user navigation, even to the native session, cancels this.
      ctx.layout.selectPanel(PANEL);
    }
    return () => {
      pendingAssistantPanel = null;
      if (ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL) {
        ctx.layout.selectPanel(null);
        pendingAssistantPanel = { layout: ctx.layout, signal: ctx.layout.beginNavigation?.() };
      }
      dispose();
    };
  });
}

