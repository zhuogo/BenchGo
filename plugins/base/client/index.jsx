import { Button } from '../../shared/client/ui/index.jsx';
import { useConfirmation } from '../../shared/client/ui/confirmation.jsx';
import { sessionStatusSource } from './session-status.mjs';
import { warmDesktopExtensions } from './extension-warmup.mjs';
import { Tooltip as SharedTooltip } from '../../shared/client/ui/tooltip.jsx';
import { readJsonResponse } from './http-response.mjs';
import { mountShellUi } from './shell-ui.jsx';
import { mountAssistant, PersonalSidebarEntry, AssistantSidebarEntry, createSidebarBot, PANEL as ASSISTANT_PANEL, readState as readAssistantState } from '../../superagent/client/index.jsx';
import { SegmentedControl } from '../../shared/client/segmented-control.jsx';
import { projectWorkspaces, recentRows, startSidebarSession, isSidebarSessionSelected, isSidebarSessionVisible, sidebarSessionTitle, sidebarSessionUpdatedAt, sidebarWorkspaces, ensureSidebarWorkspace, indexProjectRows, indexWorkspaceActivity, sidebarSessionStatus, sidebarCapabilityWarning, latestSidebarNativeSessions } from './sidebar-state.mjs';
import { currentWorkbenchPage, isWorkbenchPanel, showWorkbenchPage, subscribeWorkbenchPage } from './workbench-destination.mjs';
import { apply as applyVoice, mountMediaSettings } from '../../media/client/index.jsx';
import { applyMobileWorkbench } from './mobile-workbench.jsx';
import { UsageDialog, mountUsageStyle } from './usage.jsx';
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import icons from './icons.json';
import { FishLogo, Tooltip, Modal, Menu, IconPinOutlineRegular, IconPinFillRegular, IconBranchOutlineRegular, IconAppsAddOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './style.css';
import chatTypographyCss from '../../shared/client/chat-typography.css';
import { UIIcon } from './iconsax.jsx';
import { mountModelPicker, mountNativeActivity } from './model-picker.jsx';
import { mountComposerNotice } from './composer-notice.jsx';
import { moduleSource, startModuleLifecycle } from './modules.mjs';
import { mountProviderSettings } from './provider-settings.jsx';
import { ResourceCreationDialog, RemoteProjectConnection } from './resource-creation.jsx';
import { SessionDevicePicker } from './session-device-picker.jsx';
import { ToolSettingsSection, mountToolSettingsStyle } from './tool-settings.jsx';
import { conversationInfo, copyConversationInfo } from './session-info.mjs';
import { startSidebarPolling } from './sidebar-refresh.mjs';
import { mountUpdatesStyle } from './updates.jsx';
import { BrandLogo, mountBrand } from '../../link/client/brand.jsx';
import { DeviceLauncher } from '../../link/client/device-launcher.jsx';
import { WorkbenchRailTooltip } from './workbench-rail-tooltip.jsx';
import { DeviceSwitch } from '../../link/client/device-switch.jsx';
import { useResourceNavigation, ResourceScope, RemoteProjects, ResourceDeviceState, ResourceProjectGroup, ResourceStage, remoteRecentRows, installResourceReceiver } from '../../link/client/resource-navigation.jsx';
import { resourceKey, sortResourceRecents, sessionActionAccess, resourceRequestId } from '../../link/client/resource-state.mjs';
import { installResourceOpener } from '../../link/client/resource-navigation-store.mjs';
import { mountDiagnosticsSettings } from './diagnostics-settings.jsx';
import { perfTrace } from '../../shared/client/perf-trace.mjs';
import { mountInteractiveClient } from '../interactive/client/official.jsx';
import { mountQuestionDrafts } from '../interactive/client/question-drafts.jsx';
import { mountConversationImages } from './conversation-images.jsx';
import { mountWorkbenchClient } from '../workbench/client/index.jsx';
import { mountWorkbenchRightbarLifecycle } from '../workbench/client/rightbar-lifecycle.jsx';
import { mountWorkbenchSessionSurface } from '../workbench/client/session-surface.jsx';
import { mountBrowserPicker } from '../workbench/client/browser-picker.jsx';
import { mountRightbarHints } from '../workbench/client/rightbar-hints.mjs';
import { mountSessionMascot } from './session-mascot.jsx';
import { mountChatFeedback } from './chat-feedback.jsx';
import { preservePanelOnSessionArchive } from './workspace-navigation.mjs';
import { WorkbenchRail, RailSettings, WorkbenchSections, SidebarSection, matchesSidebarSearch } from './workbench-sidebar.jsx';

const names = { codex: 'Codex', claude: 'Claude Code', pi: 'Pi', opencode: 'OpenCode', gemini: 'Gemini CLI', grok: 'Grok Build', mcode: 'MiniMax Code', deepseek: 'DeepSeek' };
const liveStates = new Set(['running', 'connecting', 'waiting']);
const states = { idle: '就绪', completed: '已完成 · 未读', running: '运行中', connecting: '连接中', disconnected: '未连接', waiting: '等待回复或授权', failed: '失败', closed: '已关闭' };
const listeners = new Set();
let defaultWorkspaceId;
let data = { projects: [], sessions: [], selected: null, projectId: null, error: '', loaded: false };
const NO_FORK_ACCESS = { getSnapshot: () => false, subscribe: () => () => {} };
const EMPTY_SESSION_STATUSES = new Map();
const STATE_TIMEOUT_MS = 45_000;
const connectionMessage = error => {
  const message = String(error?.message || error || '');
  if (error?.name === 'TimeoutError' || /timed out|timeout|failed to fetch|network error|load failed/i.test(message)) return '工作台响应较慢，正在自动重试…';
  return message;
};
function update(patch) { if(patch.projects)patch={...patch,projects:patch.projects.map(project=>({...project,isDefault:project.id===defaultWorkspaceId}))};data = { ...data, ...patch }; for (const fn of listeners) fn(); }
function useData() { return useSyncExternalStore(fn => { listeners.add(fn); return () => listeners.delete(fn); }, () => data); }
async function api(action, args = {}, signal) {
  const done = perfTrace.time('commander:' + action);
  try {
    const res = await fetch(new URL('api/commander', document.baseURI), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...args }), signal });
    return await readJsonResponse(res, new URL('api/commander', document.baseURI));
  } finally { done(); }
}
async function workerArchiveRequest(action, args) {
  const url = new URL('api/commander/assistant', document.baseURI);
  const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...args }), signal: AbortSignal.timeout(15000) });
  return readJsonResponse(response, url);
}
let stateSignature, stateRequest = 0, readOwnershipIds;
async function refresh(signal) {
  const request = ++stateRequest, ownershipVerifiedIds = readOwnershipIds?.();
  let next;
  try { next = await api('state', {}, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(STATE_TIMEOUT_MS)])); }
  catch (error) { if (request !== stateRequest) return; throw error; }
  if (request !== stateRequest) return;
  signal?.throwIfAborted();
  if (ownershipVerifiedIds) next.ownershipVerifiedIds = ownershipVerifiedIds;
  const signature = JSON.stringify(next);
  if (signature === stateSignature && data.loaded && !data.error) return;
  stateSignature = signature; update({ ...next, loaded: true, error: '' });
}
function Icon({ provider, size = 18 }) {
  return <span className={`cmd-icon cmd-${provider}`} aria-label={names[provider]} style={{ width: size, height: size }}>{provider === 'deepseek' ? <FishLogo size={size} /> : icons[provider] ? <img width={size} height={size} src={`data:image/svg+xml,${encodeURIComponent(icons[provider])}`} alt="" /> : 'π'}</span>;
}
function Activity({ status, className = '' }) {
  if (!liveStates.has(status) && status !== 'failed' && status !== 'completed') return null;
  return <Tooltip label={states[status]} delayMs={450} portal><span className={`cmd-activity cmd-status-${status} ${className}`} role="img" aria-label={states[status]} tabIndex={0}><i aria-hidden="true" /></span></Tooltip>;
}
function SessionIcon({ provider, status }) {
  return liveStates.has(status) || status === 'failed' || status === 'completed' ? <Activity status={status} /> : <Icon provider={provider} size={16} />;
}
function ProjectHeader({ title, titleTooltip, expanded, activity, onToggle, onNew, onDelete, newLabel, deleteLabel, deleteDisabled = false }) {
  const toggle = <button type="button" aria-expanded={expanded} onClick={onToggle}><UIIcon name="folder" size={16} selected={expanded}/><span>{title}</span>{activity && <Activity status={activity} className="cmd-project-activity"/>}<UIIcon name="chevronDown" className={expanded ? 'cmd-project-chevron cmd-rotated' : 'cmd-project-chevron'} size={12}/></button>;
  return <div className="cmd-project-name">{titleTooltip ? <Hint label={titleTooltip}>{toggle}</Hint> : toggle}{onNew && <Hint label="新聊天"><button type="button" className="cmd-project-new" onClick={onNew} aria-label={newLabel}><UIIcon name="plus" size={16}/></button></Hint>}{onDelete && <Hint label={deleteDisabled ? '连接所属设备后可删除项目' : '删除项目'}><button type="button" className="cmd-project-delete" onClick={onDelete} aria-label={deleteLabel} disabled={deleteDisabled}><UIIcon name="trash" size={14}/></button></Hint>}</div>;
}
function SettingsLauncher({ settingsOpen, openSettings, settingsShortcut }) {
  const page = useSyncExternalStore(subscribeWorkbenchPage, currentWorkbenchPage);
  const active = settingsOpen && page === 'settings';
  return <><RailSettings><WorkbenchRailTooltip label="设置"><button type="button" className="cmd-settings" aria-label="设置" aria-current={active ? 'page' : undefined} aria-keyshortcuts={settingsShortcut?.aria} onClick={() => openSettings()}><UIIcon name="settings" size={16} selected={active} /></button></WorkbenchRailTooltip></RailSettings><UsageDialog /></>;
}
function Hint({ label, children, side = 'right', gap }) { return <SharedTooltip label={label} side={side} gap={gap}>{children}</SharedTooltip>; }
function ErrorLine({ message }) { return message ? <div className="cmd-error" role="alert">{message}</div> : null; }

export const inject = ['slots', 'layout', 'uiWorkspace', 'uiSession', 'uiConversation', 'sidebarRight', 'sessions', 'locale', 'remote', 'remote.session', 'workspaces', 'modelDirectories', 'conversation', 'theme', 'connection'];
export function apply(ctx) {
  const paired = globalThis.__DSH_LINK_WORKBENCH__ === true;
  const projectReady = Promise.withResolvers();
  const assistantReady = Promise.withResolvers();
  let firstAssistantRead = true;
  mountWorkbenchRightbarLifecycle(ctx);
  mountWorkbenchSessionSurface(ctx);
  const style = mountBaseUi(ctx, paired ? projectReady.resolve : undefined);
  if (!paired && globalThis.dshDesktop && document.documentElement.hasAttribute('data-windows-titlebar')) {
    ctx.inject(['remoteAccess', 'remote.pluginManager'], child => {
      child.remoteAccess.whenAccess('pluginManager/listBundles', () => warmDesktopExtensions(child));
    });
  }
  ctx.effect(() => startModuleLifecycle(ctx, {
    superagent: child => {
      if (paired && firstAssistantRead) {
        firstAssistantRead = false;
        void readAssistantState().then(assistantReady.resolve, assistantReady.resolve);
      }
      mountAssistant(child);
    },
    voice: applyVoice,
    harness: child => {
      mountNativeActivity(child);
      mountToolSettingsStyle(child);
      child.slots.inject('settings.section', () => child.slots.register({ name: 'settings.section', id: 'harness-tools', order: 32, label: () => 'Harness 工具', inject: () => ({ ctx: child }) }, ToolSettingsSection));
    },
  }, paired ? { onSnapshot: next => { if (!next.superagent) assistantReady.resolve(); } } : undefined));
  mountClientFonts(ctx, style, paired ? Promise.all([projectReady.promise, assistantReady.promise]) : undefined);
}

function mountClientFonts(ctx, style, ready) {
  ctx.effect(() => {
    let disposed = false, idle;
    const load = () => {
      if (disposed) return;
      void require.async('./client.fonts.js').then(({ css }) => {
        if (!disposed) style.textContent += css;
      }).catch(error => { if (!disposed) console.warn('[BenchGo] 字体加载失败', error); });
    };
    if (ready) {
      void ready.then(() => {
        if (disposed) return;
        idle = globalThis.requestIdleCallback ? requestIdleCallback(load, { timeout: 2000 }) : setTimeout(load, 0);
      });
    } else load();
    return () => {
      disposed = true;
      if (globalThis.cancelIdleCallback) cancelIdleCallback(idle); else clearTimeout(idle);
    };
  });
}

function mountBaseUi(ctx, onFirstProjects) {
  ctx.effect(() => preservePanelOnSessionArchive(ctx));
  mountBrand(ctx);
  mountSessionMascot(ctx);
  mountChatFeedback(ctx);
  mountShellUi(ctx);
  applyMobileWorkbench(ctx);
  mountUsageStyle(ctx);
  mountUpdatesStyle(ctx);
  mountModelPicker(ctx);
  mountComposerNotice(ctx);
  mountProviderSettings(ctx);
  mountMediaSettings(ctx);
  mountDiagnosticsSettings(ctx);
  mountInteractiveClient(ctx);
  mountQuestionDrafts(ctx);
  mountConversationImages(ctx);
  mountWorkbenchClient(ctx);
  mountBrowserPicker(ctx);
  ctx.effect(mountRightbarHints);
  const lifetime = new AbortController();
  const style = document.createElement('style'); style.textContent = css + chatTypographyCss; document.head.append(style); ctx.effect(() => () => style.remove());
  let ensuringRecent;
  const ensureRecent = () => {
    if (ensuringRecent) return ensuringRecent;
    ensuringRecent = (async () => {
      const workspace = await ensureSidebarWorkspace(ctx, args => api('ensureRecent', args, lifetime.signal));
      lifetime.signal.throwIfAborted();
      defaultWorkspaceId = workspace.workspaceId;
      update({ projects: data.projects });
      return workspace;
    })().finally(() => { ensuringRecent = undefined; });
    return ensuringRecent;
  };
  const prepareRecent = () => void ensureRecent().catch(error => { if (!lifetime.signal.aborted) update({ error: error.message }); });
  if (!onFirstProjects) prepareRecent();
  readOwnershipIds = () => [...ctx.sessions.list.getSnapshot().ids];
  const pollProjects = async signal => {
    try { await refresh(signal); }
    finally {
      if (onFirstProjects && !signal.aborted) {
        onFirstProjects();
        onFirstProjects = undefined;
        prepareRecent();
      }
    }
  };
  const stopPolling = startSidebarPolling({ refresh: pollProjects, onError: error => update({ error: connectionMessage(error) }), isActive: () => data.sessions.some(session => liveStates.has(session.status)) });
  let ownershipPending, ownershipAgain = false;
  const refreshOwnership = () => {
    if (ownershipPending) { ownershipAgain = true; return; }
    ownershipPending = refresh(lifetime.signal).catch(error => { if (!lifetime.signal.aborted) update({ error: connectionMessage(error) }); }).finally(() => {
      ownershipPending = null; if (ownershipAgain && !lifetime.signal.aborted) { ownershipAgain = false; refreshOwnership(); }
    });
  };
  let catalogIds = ctx.sessions.list.getSnapshot().ids.join('\0');
  const stopOwnership = ctx.sessions.list.subscribe(() => {
    const next = ctx.sessions.list.getSnapshot().ids.join('\0');
    if (next !== catalogIds) { catalogIds = next; refreshOwnership(); }
  });
  document.addEventListener('benchgo:assistant-changed', refreshOwnership);
  ctx.effect(() => () => {
    document.removeEventListener('benchgo:assistant-changed', refreshOwnership);
    lifetime.abort(); stopPolling(); stopOwnership(); stateRequest++; readOwnershipIds = undefined; stateSignature = undefined; defaultWorkspaceId = undefined;
    data = { projects: [], sessions: [], selected: null, projectId: null, error: '', loaded: false };
    listeners.clear();
  });
  const opening = new Map();
  const open = id => {
    if (opening.has(id)) return opening.get(id);
    const operation = (async () => {
      const native = data.sessions.find(s => s.id === id);
      if (!native) throw new Error('会话不存在，请刷新后重试');
      if (!native.ownerSessionId?.startsWith('commander-web:') && (!native.parentId || native.harnessAdopted)) { update({ selected: id, projectId: native.projectId }); ctx.uiWorkspace.openSession(native.ownerSessionId); return; }
      if ((!native.parentId && !native.ownerSessionId?.startsWith('commander-web:detached:')) || !native.routeModelId)
        throw new Error('此会话无法继续，请新建对话并选择 API 模型');
      if (['running', 'connecting', 'waiting'].includes(native.status)) throw new Error('请等待委派会话结束后再打开');
      const harnessId = await ctx.sessions.create({ workspaceId: native.projectId });
      await ctx.sessions.using(harnessId, { source: 'workspaceOperation' }, async reference => {
        await reference.ready;
        const selected = await ctx.remote.session.selectModel({ sessionId: harnessId, provider: `commander-${native.provider}`, model: native.routeModelId });
        if (!selected.ok) throw new Error(selected.error.message);
        await api('adopt', { id, harnessSessionId: harnessId });
        update({ selected: id, projectId: native.projectId });
        ctx.uiWorkspace.openSession(harnessId);
      });
      await refresh();
    })();
    opening.set(id, operation);
    operation.finally(() => opening.delete(id)).catch(() => { /* The caller displays the original failure. */ });
    return operation;
  };
  const newSession = (projectId, propagateError = false) => { return startSidebarSession(ctx, data.projects, projectId, defaultWorkspaceId, ensureRecent).then(target => update({ projectId: target, selected: null, error: '' })).catch(error => { update({ error: error.message }); if (propagateError) throw error; }); };
  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark', priority: -10 }, () => null));
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({ name: 'sidebar.brand.name', priority: -10 }, () => null));
  for (const name of ['conversation.hero.brand.mark']) ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -10 }, () => null));
  if (!globalThis.dshDesktop || typeof globalThis.dshDesktop.updates?.apply === 'function') {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'desktop-onboarding', priority: -10 }, () => null));
  }
  for (const [id, name, label] of [['plugins','extensions','扩展'], ['schedules','scheduleClock','定时服务']]) ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id, priority: -10, order: id === 'plugins' ? 0 : 10, label: () => label }, () => <UIIcon name={name} size={16} />));
  ctx.slots.inject('settings.launcher', () => ctx.slots.register({ name: 'settings.launcher', priority: -10 }, SettingsLauncher));
  mountSidebarProjects(ctx, open, newSession, ensureRecent);
  return style;
}

/** The custom sidebar owns its extension slot without changing official entries. */
function mountSidebarProjects(ctx, open, newSession, ensureRecent) {
  return ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
    name: 'sidebar.workspaces', priority: -10,
    children: { 'benchgo.sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true } },
    inject: () => ({ host: ctx, open, newSession, ensureRecent }),
  }, Projects));
}

function Projects({ host, useContextMenu, open, newSession, ensureRecent, expandSidebar, renderSlot, panelNavigation, wide = true }) {
  const contextMenu = useContextMenu?.();
  const activePanel = useSyncExternalStore(listener => host.layout.panelInfo.subscribe(listener), () => host.layout.panelInfo.getSnapshot().activePanelId);
  const lastWorkbenchPanel = useRef(null);
  const workspaceActive = isWorkbenchPanel(activePanel);
  const page = useSyncExternalStore(subscribeWorkbenchPage, currentWorkbenchPage);
  const modules = useSyncExternalStore(moduleSource.subscribe, moduleSource.getSnapshot);
  const [sidebarMode, setSidebarMode] = useState('workbench');
  const collaboration = modules.superagent && sidebarMode === 'collaboration';
  const personalNavigation = useRef(false);
  const workbenchVisible = !collaboration && workspaceActive && page === null;
  if (workspaceActive && !collaboration) lastWorkbenchPanel.current = activePanel;
  const workbenchPanel = useRef(null), collaborationOpened = useRef(false);
  useEffect(() => {
    if (!collaboration && activePanel !== ASSISTANT_PANEL) workbenchPanel.current = activePanel;
  }, [activePanel, collaboration]);
  useEffect(() => {
    if (!modules.superagent) { setSidebarMode('workbench'); collaborationOpened.current = false; return; }
    if (activePanel !== ASSISTANT_PANEL) personalNavigation.current = false;
    else if (!personalNavigation.current) {
      collaborationOpened.current = true;
      setSidebarMode('collaboration');
    }
  }, [activePanel, modules.superagent]);
  const harness = useSyncExternalStore(fn => host.sessions.list.subscribe(fn), () => host.sessions.list.getSnapshot());
  const workspaces = useSyncExternalStore(fn => host.workspaces.list.subscribe(fn), () => host.workspaces.list.getSnapshot());
  const statusSource = sessionStatusSource(host);
  const statuses = useSyncExternalStore(
    listener => statusSource?.subscribe(listener) ?? (() => {}),
    () => statusSource?.getSnapshot() ?? EMPTY_SESSION_STATUSES,
  );
  const archivedIds = useMemo(() => new Set(workspaces.archivedSessionIds), [workspaces.archivedSessionIds]);
  const snapshot = useData();
  const d = useMemo(() => modules.harness ? snapshot : { ...snapshot, sessions: [] }, [modules.harness, snapshot]);
  const workspaceProjects = useMemo(() => sidebarWorkspaces(workspaces, d.projects, defaultWorkspaceId, {
    preferNewerMembership: window.__DSH_LINK_WORKBENCH__ === true,
  }), [workspaces, d.projects, defaultWorkspaceId]);
  const projectsLoaded = workspaces.phase === 'ready' || workspaceProjects.length > 0 || d.loaded;
  const [actionSession, setActionSession] = useState(null), [confirmDelete, setConfirmDelete] = useState(null), [confirmProjectDelete, setConfirmProjectDelete] = useState(null), [confirmClearArchive, setConfirmClearArchive] = useState(false);
  const [confirmArchive, archiveConfirmation] = useConfirmation();
  const [projectDeleteAccess, setProjectDeleteAccess] = useState(null);
  const actionAnchor = useRef(null);
  // Both modes keep their own list mounted, including its scroll position.
  const contentMounted = useRef(wide);
  if (wide) contentMounted.current = true;
  const [busy, setBusy] = useState(false), [copyStatus, setCopyStatus] = useState('');
  const [sections, setSections] = useState(() => {
    try { return { ...JSON.parse(localStorage.getItem('commander.sidebar.sections') || '{}') }; }
    catch { return {}; }
  });
  const toggleSection = name => setSections(value => {
    const next = { ...value, [name]: !(value[name] ?? !modules.superagent) };
    try { localStorage.setItem('commander.sidebar.sections', JSON.stringify(next)); } catch { /* Storage may be unavailable. */ }
    return next;
  });
  const [error, setError] = useState('');
  const [renameTarget, setRenameTarget] = useState(null);
  const [filter, setFilter] = useState(''), [searching, setSearching] = useState(false), [showArchived, setShowArchived] = useState(false);
  const sessionQuery = filter.trim();
  const [searchCollapsedProjects, setSearchCollapsedProjects] = useState({});
  const [botFilter, setBotFilter] = useState(''), [creatingBot, setCreatingBot] = useState(false), [botError, setBotError] = useState('');
  const createBot = async () => {
    if (creatingBot) return;
    setCreatingBot(true); setBotError(''); setBotFilter('');
    try { await createSidebarBot(host); }
    catch (error) { setBotError(error.message); }
    finally { setCreatingBot(false); }
  };
  const [searchSections, setSearchSections] = useState({});
  const [archivedThreadCount, setArchivedThreadCount] = useState(0);
  const [localProjectsExpanded, setLocalProjectsExpanded] = useState(true);
  const [expanded, setExpanded] = useState({});
  const searchRef = useRef(null);
  const searchId = useId();
  const query = sessionQuery;
  const projectsOpen = query ? searchSections.projects ?? true : sections.projects ?? !modules.superagent;
  const recentOpen = query ? searchSections.recent ?? true : sections.recent ?? !modules.superagent;
  const toggleSearchSection = name => {
    if (query) setSearchSections(value => ({ ...value, [name]: !(value[name] ?? true) }));
    else toggleSection(name);
  };
  const navigation = useResourceNavigation(modules.link, showArchived);
  // The open workspace outlives navigation rows: disclosure, filtering and
  // background list reads must never dispose its document, draft or connection.
  const [remoteTarget, setRemoteTarget] = useState(null), [addingProject, setAddingProject] = useState(false);
  const [parentSessionDevices, setParentSessionDevices] = useState(null);
  const sessionDevices = useMemo(() => navigation.enabled && modules.link ? {
    activeId: navigation.activeId,
    devices: navigation.devices.map(({ id, name, kind, deviceType, status }) => ({ id, name, kind, deviceType, status })),
  } : null, [modules.link, navigation.enabled, navigation.activeId, navigation.devices]);
  const projectDeleteKey = confirmProjectDelete?.remote ? JSON.stringify([confirmProjectDelete.deviceId, confirmProjectDelete.device.hostId, confirmProjectDelete.device.authorizationId, confirmProjectDelete.resourceId ?? confirmProjectDelete.id]) : '';
  const projectDeleteDevice = confirmProjectDelete?.remote && navigation.devices.find(device => device.id === confirmProjectDelete.deviceId && device.hostId === confirmProjectDelete.device.hostId && device.authorizationId === confirmProjectDelete.device.authorizationId);
  const projectDeleteReady = !confirmProjectDelete?.remote || !!projectDeleteDevice && projectDeleteAccess?.key === projectDeleteKey;
  useEffect(() => { if (confirmProjectDelete?.remote && !projectDeleteDevice) { setProjectDeleteAccess(null); setError('项目所属设备的身份或授权已变化，请关闭后重新选择'); } }, [projectDeleteKey, projectDeleteDevice]);
  useEffect(() => {
    if (!remoteTarget) return;
    const { id, hostId, authorizationId } = remoteTarget.device;
    if (!navigation.devices.some(device => device.id === id && (!hostId || device.hostId === hostId) && (!authorizationId || device.authorizationId === authorizationId))
      || Object.values(navigation.pages).some(page => page.deviceId === id && ['UNAUTHORIZED', 'IDENTITY_CHANGED'].includes(page.code))) setRemoteTarget(null);
  }, [navigation.devices, navigation.pages, remoteTarget]);
  useEffect(() => {
    if (!remoteTarget) return;
    const selectedPanel = host.layout.panelInfo.getSnapshot().activePanelId;
    return host.layout.panelInfo.subscribe(() => { if (host.layout.panelInfo.getSnapshot().activePanelId !== selectedPanel) setRemoteTarget(null); });
  }, [host, remoteTarget]);
  const openRemote = (device, resource, returnToDraft = false) => setRemoteTarget({ device, resource, returnToDraft, requestId: resourceRequestId() });
  useEffect(() => modules.link ? installResourceOpener((device, resource, onReturn) => setRemoteTarget({ device, resource, onReturn, requestId: resourceRequestId() })) : undefined, [modules.link]);
  const newLocalSession = (projectId, propagateError = false) => { setRemoteTarget(null); return newSession(projectId, propagateError); };
  const selectSessionDevice = id => {
    if (parentSessionDevices) { parentSessionDevices.select(id); return; }
    const device = navigation.devices.find(item => item.id === id);
    if (!device || (remoteTarget ? remoteTarget.device.id === id : navigation.activeId === id)) return;
    if (id === navigation.activeId) {
      if (remoteTarget?.returnToDraft) setRemoteTarget(null);
      else void newLocalSession();
    } else openRemote(device, { kind: 'projects', intent: 'newSession' }, remoteTarget?.returnToDraft ?? !remoteTarget);
  };
  useEffect(() => installResourceReceiver(host, { open, newSession: projectId => newSession(projectId, true), addProject: () => setAddingProject(true), projectApi: api, projectFolderActions: true, getDefaultProjectId: async () => defaultWorkspaceId || (await ensureRecent()).workspaceId, onSessionDevices: setParentSessionDevices }), [host, open, newSession, ensureRecent]);
  const [archivePhase, setArchivePhase] = useState('idle');
  const archiveTimers = useRef([]), archiveSwitching = useRef(false);
  const selectSidebarMode = mode => {
    if (mode === sidebarMode) return;
    setActionSession(null);
    personalNavigation.current = false;
    setSidebarMode(mode);
    if (mode === 'workbench' && activePanel === ASSISTANT_PANEL) host.layout.selectPanel(workbenchPanel.current);
    if (mode === 'collaboration' && collaborationOpened.current && !remoteTarget) host.layout.selectPanel(ASSISTANT_PANEL);
  };
  useEffect(() => () => archiveTimers.current.forEach(clearTimeout), []);
  const switchArchive = () => {
    if (archiveSwitching.current) return;
    setActionSession(null); setCopyStatus('');
    setSections(value => ({ ...value, recent: true }));
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShowArchived(value => !value); return; }
    archiveSwitching.current = true;
    setArchivePhase('out');
    archiveTimers.current = [setTimeout(() => {
      setShowArchived(value => !value); setArchivePhase('in');
      archiveTimers.current.push(setTimeout(() => { setArchivePhase('idle'); archiveSwitching.current = false; }, 190));
    }, 110)];
  };

  useEffect(() => { update({ showArchived, archiveTransitioning: archivePhase !== 'idle' }); }, [showArchived, archivePhase]);
  useEffect(() => {
    const toggle = () => { if (!wide) expandSidebar?.(); selectSidebarMode('workbench'); switchArchive(); };
    const countArchivedThreads = event => setArchivedThreadCount(Number(event.detail) || 0);
    document.addEventListener('commander:toggle-archive', toggle);
    document.addEventListener('benchgo:archived-thread-count', countArchivedThreads);
    return () => { document.removeEventListener('commander:toggle-archive', toggle); document.removeEventListener('benchgo:archived-thread-count', countArchivedThreads); };
  });

  const activeHarnessId = Object.keys(harness.byId).find(id => (harness.byId[id].retainedBy?.mainView ?? 0) > 0);
  const pinnedIds = useMemo(() => new Set(workspaces.pinnedSessionIds), [workspaces.pinnedSessionIds]);
  const deletedIds = useMemo(() => new Set(d.deletedHarnessIds), [d.deletedHarnessIds]);
  const isPrivate = useMemo(() => {
    const privateIds = new Set(d.privateSessionIds), verifiedIds = new Set(d.ownershipVerifiedIds);
    return id => privateIds.has(id) || (modules.superagent && id && harness.byId[id] && (!d.loaded || (d.ownershipVerifiedIds && !verifiedIds.has(id))));
  }, [d.privateSessionIds, d.ownershipVerifiedIds, d.loaded, modules.superagent, harness.byId]);
  const nativeOwners = useMemo(() => latestSidebarNativeSessions(d.sessions), [d.sessions]);
  const rows = useMemo(() => {
    const done = perfTrace.time('sidebar:rows');
    const needle = sessionQuery.toLowerCase();
    const members = workspaceProjects.flatMap(p => p.sessionIds.map(id => ({ id, projectId: p.id })));
    const accounted = new Set(members.map(member => member.id));
    // Recent presents ungrouped sessions without changing their execution cwd.
    if (d.loaded) for (const id of harness.ids) if (harness.byId[id] && !accounted.has(id)) members.push({ id, ungrouped: true });
    const visible = [
      ...d.sessions.filter(s => harness.byId[s.ownerSessionId]?.origin !== 'subagent' && (!harness.byId[s.ownerSessionId] || (s.parentId && !s.harnessAdopted)) && (s.title || ['running', 'waiting', 'connecting', 'failed'].includes(s.status)) && (showArchived ? s.archived : !s.archived)).map(s => ({ ...s, status: sidebarSessionStatus(undefined, statuses.get(s.id), s), native: true })),
      ...members.filter(({ id }) => isSidebarSessionVisible(harness.byId[id]) && !deletedIds.has(id) && archivedIds.has(id) === showArchived).map(member => {
        const official = harness.byId[member.id], native = nativeOwners.get(member.id);
        return { ...member, archived: showArchived, nativeId: native?.id, title: sidebarSessionTitle(official), provider: native?.provider ?? 'deepseek', model: native?.model,
          status: sidebarSessionStatus(official, statuses.get(member.id), native), updatedAt: sidebarSessionUpdatedAt(official) };
      }),
    ].filter(row => !isPrivate(row.id) && !isPrivate(row.ownerSessionId) && (!needle || `${row.title} ${row.provider} ${row.model || ''}`.toLowerCase().includes(needle)))
      .sort((a, b) => Number(pinnedIds.has(b.id)) - Number(pinnedIds.has(a.id))
        || (Number(b.updatedAt) || Date.parse(b.updatedAt) || 0) - (Number(a.updatedAt) || Date.parse(a.updatedAt) || 0));
    done();
    return visible;
  }, [harness, workspaceProjects, d.sessions, d.loaded, statuses, sessionQuery, showArchived, pinnedIds, deletedIds, archivedIds, isPrivate, nativeOwners]);
  const workspaceActivity = useMemo(() => indexWorkspaceActivity([
    ...d.sessions.filter(s => !s.archived && liveStates.has(s.status)),
    ...Object.values(harness.byId).filter(s => !archivedIds.has(s.id) && !deletedIds.has(s.id) && (statuses.get(s.id)?.pendingInteraction || (statuses.get(s.id)?.running ?? s.running)) && !nativeOwners.has(s.id))
      .map(s => ({ ...s, status: statuses.get(s.id)?.pendingInteraction ? 'waiting' : 'running' })),
  ].filter(row => !isPrivate(row.id) && !isPrivate(row.ownerSessionId))), [d.sessions, harness.byId, archivedIds, deletedIds, statuses, nativeOwners, isPrivate]);
  const projects = useMemo(() => projectWorkspaces(workspaceProjects), [workspaceProjects]);
  const projectRows = useMemo(() => {
    const done = perfTrace.time('sidebar:project-rows');
    const index = indexProjectRows(rows, projects);
    done();
    return index;
  }, [rows, projects]);
  const visibleProjects = showArchived || sessionQuery ? projects.filter(project => projectRows.get(project.id).length || (!showArchived && matchesSidebarSearch(sessionQuery, project.title, project.path))) : projects;
  const localRecents = useMemo(() => {
    const recentIds = new Set(recentRows(rows, workspaceProjects).map(row => row.id));
    return rows.filter(row => row.ungrouped || recentIds.has(row.id));
  }, [rows, workspaceProjects]);
  const recents = sortResourceRecents([...(navigation.showLocal ? localRecents.map(row => ({...row, deviceId:navigation.activeId, kind:'sessions',resourceId:row.id,pinned:pinnedIds.has(row.id)})) : []), ...remoteRecentRows(navigation,sessionQuery,showArchived)]);
  const recentLoaded = (!navigation.showLocal || d.loaded) && navigation.remote.every(device => { const page = navigation.pages[device.id+'\0recent']; return page?.available === true && !page.loading; });
  const recentActivity = workspaceActivity(workspaceProjects.find(p => p.isDefault));
  const currentActionSession = actionSession && (actionSession.remote ? actionSession : rows.find(session => session.id === actionSession.id) || actionSession);
  const forkAccess = !currentActionSession?.remote && host.get?.('remoteAccess')?.source('session', currentActionSession?.id || '', 'session/fork') || NO_FORK_ACCESS;
  const canFork = useSyncExternalStore(forkAccess.subscribe, forkAccess.getSnapshot, forkAccess.getSnapshot);
  const pinned = s => s.remote ? !!s.pinned : pinnedIds.has(s.id);
  const copyInfo = s => s.remote
    ? {deviceId:s.deviceId,kind:'sessions',resourceId:s.resourceId??s.id,native:s.native===true,title:s.title||'',projectId:s.projectId||null}
    : conversationInfo(s,data.sessions.find(item=>item.id===(s.native?s.id:s.nativeId)),workspaceProjects.find(item=>item.id===s.projectId));
  const access = (s, operation) => {
    if(s.remote) return sessionActionAccess(navigation,s,operation);
    const available=!s.native || !['pin','unpin','rename','fork'].includes(operation);
    return {available,reason:available?'':'此原生会话不支持该操作'};
  };
  const archiveSession = async (s, stopActivity = false) => {
    const operation = showArchived ? 'unarchive' : 'archive';
    const options = stopActivity ? { stopActivity: true } : {};
    if (s.remote) return navigation.sessionAction(s, operation, undefined, options);
    const nativeSession = d.sessions.find(row => row.id === (s.native ? s.id : s.nativeId));
    if (operation === 'archive' && !stopActivity && liveStates.has(nativeSession?.status)) {
      throw Object.assign(new Error('此会话仍有原生执行活动'), { code: 'workspace/session-active' });
    }
    if (!s.native) {
      if (showArchived) await host.uiWorkspace.unarchiveSession(s.id);
      else await host.uiWorkspace.archiveSession(s.id, options);
    }
    if (s.native || s.nativeId) await api('archive', { id: s.native ? s.id : s.nativeId, archived: !showArchived, ...options });
  };
  const archiveWorker = async s => {
    if (showArchived || !modules.superagent || window.__DSH_LINK_WORKBENCH__) return false;
    const id = s.resourceId ?? s.id;
    const sessionId = s.remote && s.native ? id.slice('native:'.length) : id;
    const device = s.remote ? { deviceId: s.deviceId, hostId: s.device.hostId, authorizationId: s.device.authorizationId } : undefined;
    const { worker } = await workerArchiveRequest('workerArchiveInfo', { sessionId, device }).catch(error => {
      if (error.status === 404 || error.serverCode === 'OWNER_REQUIRED') return {};
      throw error;
    });
    if (!worker) return false;
    const label = worker.active ? '停止并归档' : '归档';
    setActionSession(null);
    const accepted = await confirmArchive({ title: label + '？', confirmLabel: label,
      description: '将归档此会话和工单「' + (worker.title || '未命名工单') + '」。' +
        (worker.active ? '正在进行的活动将停止。' : '') + '历史记录和已有成果会保留。',
      skipPrompt: {
        key: worker.active ? 'worker-stop-and-archive' : 'worker-archive',
        description: worker.active ? '下次直接停止并归档关联工单' : '下次直接归档关联工单',
      },
    });
    if (!accepted) return true;
    const result = await workerArchiveRequest('archiveWorkerTask', { taskId: worker.taskId, worker, requestId: crypto.randomUUID() });
    if (!result.archived) throw new Error('关联工单的归档尚未确认，请刷新后核验');
    if (s.remote) navigation.retry(); else await refresh();
    return true;
  };
  const operate = async (s, action) => {
    if (!s || busy) return;
    setBusy(true); setError('');
    try {
      if (action === 'archive') {
        if (await archiveWorker(s)) return;
        try {
          await archiveSession(s);
        } catch (error) {
          if (showArchived || ![error.code, error.serverCode, error.rpcError?.code].includes('workspace/session-active')) throw error;
          setActionSession(null);
          const accepted = await confirmArchive({
            title: '停止并归档？',
            description: '确认后会归档「' + (s.title || '此对话') + '」并停止正在进行的活动。历史记录和已有成果会保留。',
            confirmLabel: '停止并归档',
          });
          if (!accepted) return;
          await archiveSession(s, true);
        }
      } else if (s.remote) {
        await navigation.sessionAction(s, action);
        if (action === 'delete') {
          setConfirmDelete(null);
          if (remoteTarget?.device.id === s.deviceId && remoteTarget.resource.kind === 'sessions' && remoteTarget.resource.resourceId === (s.resourceId ?? s.id)) setRemoteTarget(null);
        }
      } else if (action === 'delete') {
        if (!s.native) { await host.workspaces.archiveSession(s.id); await api('dismiss', { harnessSessionId: s.id }); }
        if (s.native || s.nativeId) await api('delete', { id: s.native ? s.id : s.nativeId });
        if (isSidebarSessionSelected(s, activeHarnessId)) newSession(s.projectId);
        setConfirmDelete(null);
      }
      setActionSession(null); if (!s.remote) await refresh();
    } catch (e) { setError((s.remote ? s.device.name+'：' : '')+e.message); } finally { setBusy(false); }
  };
  const togglePin = async s => {
    if ((!s.remote && s.native) || busy) return;
    setBusy(true); setError('');
    try {
      if (s.remote) await navigation.sessionAction(s, pinned(s) ? 'unpin' : 'pin');
      else {
        if (pinned(s)) await host.uiWorkspace.unpinSession(s.id); else await host.uiWorkspace.pinSession(s.id);
        await refresh();
      }
      setActionSession(null);
    } catch (e) { setError((s.remote ? s.device.name+'：' : '')+e.message); } finally { setBusy(false); }
  };
  const clearArchive = async () => {
    if (!showArchived || busy) return;
    setBusy(true); setError('');
    const failures = [];
    for (const session of rows.filter(item => item.archived)) {
      try {
        if (!session.native) { await host.workspaces.archiveSession(session.id); await api('dismiss', { harnessSessionId: session.id }); }
        if (session.native || session.nativeId) await api('delete', { id: session.native ? session.id : session.nativeId });
        if (isSidebarSessionSelected(session, activeHarnessId)) newSession(session.projectId);
      } catch (cause) { failures.push(cause.message); }
    }
    try { await refresh(); } catch (cause) { failures.push(cause.message); }
    setConfirmClearArchive(false);
    document.dispatchEvent(new Event('benchgo:clear-archived-threads'));
    setError(failures.length ? `还有 ${failures.length} 项未能清空：${failures[0]}` : '');
    setBusy(false);
  };
  const deleteProject = async project => {
    if (!project || project.isDefault || busy) return;
    setBusy(true); setError('');
    try {
      if (project.remote) {
        if (!projectDeleteReady || projectDeleteAccess?.key !== projectDeleteKey) throw Error('项目所属设备尚未确认删除能力，请重新选择');
        const id = project.resourceId ?? project.id;
        const result = await projectDeleteAccess.bridge.api('deleteProject', { id, path: project.path });
        if (result?.deleted !== true || result.id !== id) throw Error('所属设备未确认项目删除，请刷新后核验');
        if (remoteTarget?.device.id === project.deviceId && (remoteTarget.resource.kind === 'projects' && remoteTarget.resource.resourceId === id || remoteTarget.resource.projectId === id)) setRemoteTarget(null);
        navigation.refreshProjects(project.device);
      } else { await host.workspaces.delete(project.id); if (data.projectId === project.id) newSession(); await refresh(); }
      setConfirmProjectDelete(null); setProjectDeleteAccess(null);
    }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const row = s => {
    const selected = s.remote ? remoteTarget?.device.id === s.deviceId && remoteTarget.resource.kind === 'sessions' && remoteTarget.resource.resourceId === (s.resourceId || s.id)
      : !remoteTarget && activePanel == null && isSidebarSessionSelected(s, activeHarnessId);
    const provider = s.provider || (s.remote ? 'deepseek' : undefined), title = s.title || names[provider] || '新对话';
    const sameAction = actionSession && (s.remote ? actionSession.remote && resourceKey(actionSession) === resourceKey(s) : !actionSession.remote && actionSession.id === s.id);
    const isPinned=pinned(s),pinAccess=access(s,isPinned?'unpin':'pin'),archiveAccess=access(s,showArchived?'unarchive':'archive'),deleteAccess=access(s,'delete');
    const draggable = !s.remote && !s.native && !showArchived && harness.byId[s.id] && !harness.byId[s.id].blank;
    // Native executors and remote devices own their own action and permission checks.
    const menuProps = draggable && !s.nativeId ? contextMenu?.getTriggerProps({
      kind: 'session', value: { sessionId: s.id, displayTitle: title },
    }) : undefined;
    const unread = !showArchived && !s.remote && !s.native && statuses.get(s.id)?.completionUnread;
    return <div key={s.remote ? resourceKey(s) : s.id} draggable={Boolean(draggable)}
      onDragStart={draggable ? event => {
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('application/x-dsh-session', s.id);
      } : undefined} className={`cmd-session-row ${showArchived ? 'is-archived' : ''} ${selected ? 'is-selected' : ''}`}>
    <button {...menuProps} type="button" className={`cmd-session ${liveStates.has(s.status) ? 'cmd-is-active' : ''} ${selected ? 'cmd-selected' : ''}`} aria-current={selected ? 'page' : undefined} onClick={() => { setActionSession(null); if(s.remote) { openRemote(s.device,{kind:'sessions',resourceId:s.resourceId||s.id,native:s.native===true,projectId:s.projectId}); return; } setRemoteTarget(null); if(s.native) open(s.id).catch(e => setError(e.message)); else { update({ selected: null, projectId: s.projectId }); host.uiWorkspace.openSession(s.id); } }}><SessionIcon provider={provider} status={s.status} />{unread && <i className="cmd-unread-dot" role="img" aria-label="未读" />}<span onDoubleClick={event => { event.stopPropagation(); if (access(s,'rename').available) setRenameTarget(s); }}>{title}{!s.remote && !s.native && <small style={{ marginInlineStart: 6, color: 'var(--cmd-muted)' }}>{renderSlot('benchgo.sidebar.session.row.trailing', { sessionId: s.id })}</small>}</span>{modules.link && navigation.scope.mode !== 'current' && <small className="cmd-resource-device-badge">{s.remote ? s.device.name : navigation.devices.find(device=>device.id===navigation.activeId)?.name}</small>}</button>
    <div className="cmd-session-quick-actions">
      {!showArchived && <Hint label={pinAccess.available ? (isPinned ? '取消置顶' : '置顶') : pinAccess.reason}><button type="button" className="cmd-session-quick" aria-label={isPinned ? '取消置顶' : '置顶会话'} disabled={busy || !pinAccess.available} onClick={event => { event.stopPropagation(); void togglePin(s); }}>{isPinned ? <IconPinFillRegular size={14} /> : <IconPinOutlineRegular size={14} />}</button></Hint>}
      <Hint label={archiveAccess.available ? (showArchived ? '取消归档' : '归档') : archiveAccess.reason}><button type="button" className="cmd-session-quick" aria-label={showArchived ? '取消归档对话' : '归档对话'} disabled={busy || !archiveAccess.available} onClick={event => { event.stopPropagation(); void operate(s, 'archive'); }}><UIIcon name={showArchived ? 'unarchive' : 'archive'} size={14} /></button></Hint>
      {showArchived && <Hint label={deleteAccess.available ? '删除' : deleteAccess.reason}><button type="button" className="cmd-session-quick cmd-danger" aria-label="删除对话" disabled={busy || !deleteAccess.available} onClick={event => { event.stopPropagation(); setError(''); setConfirmDelete(s); setActionSession(null); }}><UIIcon name="trash" size={14} /></button></Hint>}
    </div>
    {!showArchived && <Tooltip label="对话操作" delayMs={450} portal><button type="button" className="cmd-session-more" aria-label={'对话操作：' + title} aria-expanded={!!sameAction} aria-haspopup="menu" onClick={event => { actionAnchor.current = event.currentTarget; setActionSession(sameAction ? null : s); setCopyStatus(''); setError(''); }}><UIIcon name="more" size={16} /></button></Tooltip>}
  </div>;
  };
  const localProjects = navigation.showLocal && <>
    {!projectsLoaded && <p className="cmd-sidebar-empty" role="status">正在读取项目…</p>}
    {visibleProjects.map(p => {
      const activity = workspaceActivity(p), children = projectRows.get(p.id);
      const projectOpen = sessionQuery ? !searchCollapsedProjects[p.id] : showArchived || !!expanded[p.id];
      const toggleProject = () => sessionQuery
        ? setSearchCollapsedProjects(value => ({ ...value, [p.id]: !value[p.id] }))
        : setExpanded(value => ({ ...value, [p.id]: !value[p.id] }));
      return <div className="cmd-project" key={p.id}><ProjectHeader title={p.title} expanded={projectOpen} activity={activity} onToggle={toggleProject} onNew={!showArchived ? () => newLocalSession(p.id) : undefined} newLabel={`在 ${p.title} 新聊天`} onDelete={!showArchived && !p.isDefault ? () => setConfirmProjectDelete(p) : undefined} deleteLabel={`删除项目 ${p.title}`}/>{projectOpen && <div className="cmd-project-children">{children.map(row)}{!children.length && <p className="cmd-sidebar-empty">{showArchived ? '暂无归档对话' : '还没有对话'}</p>}</div>}</div>;
    })}
    {projectsLoaded && !visibleProjects.length && <p className="cmd-sidebar-empty">{sessionQuery ? '项目中没有匹配的对话' : showArchived ? '暂无归档项目' : '暂无项目'}</p>}
  </>;
  const currentDevice = navigation.devices.find(device => device.id === navigation.activeId);
  const inSuper = wide && collaboration;
  const newLabel = inSuper ? '新建 BOT' : '创建新聊天';
  const newAction = <Tooltip label={newLabel} delayMs={450} portal><button type="button" className="cmd-new-chat" disabled={inSuper && creatingBot} aria-busy={inSuper && creatingBot} onClick={() => { if (inSuper) void createBot(); else { selectSidebarMode('workbench'); void newLocalSession(); } }} aria-label={newLabel}>{inSuper ? <IconAppsAddOutlineRegular size={18} /> : <UIIcon name="edit" size={18} />}</button></Tooltip>;
  const openWorkbench = () => {
    selectSidebarMode('workbench');
    if (!document.dispatchEvent(new Event('benchgo:workbench-open', { cancelable: true }))) return;
    setRemoteTarget(null);
    if (workbenchVisible && !wide) expandSidebar?.();
    if (!workspaceActive) host.layout.selectPanel(modules.superagent ? lastWorkbenchPanel.current : null);
  };
  const changeSearch = value => { setFilter(value); setSearchSections({}); setSearchCollapsedProjects({}); };
  const clearSearch = () => { changeSearch(''); searchRef.current?.focus(); };
  return <section className={`cmd-projects cmd-workbench-sidebar ${wide ? '' : 'cmd-narrow'}`} aria-label="工作台">
    <WorkbenchRail panelNavigation={panelNavigation} active={workbenchVisible} onWorkspace={openWorkbench}
      onPanelNavigation={() => { setRemoteTarget(null); setSidebarMode('workbench'); }}>
      {modules.link && <DeviceLauncher resourceActions workbench current={page === 'devices'} onPageOpen={showWorkbenchPage} LauncherTooltip={WorkbenchRailTooltip} />}
    </WorkbenchRail>
    <nav className="cmd-sidebar-nav" aria-label="快捷工具栏">
      {!wide && <>
        <Tooltip label="新聊天" delayMs={450} portal><button type="button" className="cmd-new-chat" onClick={() => { selectSidebarMode('workbench'); void newLocalSession(); }} aria-label="创建新聊天"><UIIcon name="edit" size={16} /></button></Tooltip>
        <Tooltip label="搜索对话" delayMs={450} portal><button type="button" className="cmd-search-toggle" onClick={() => { selectSidebarMode('workbench'); setSearching(true); expandSidebar?.(); }} aria-label="搜索对话" aria-expanded={false} aria-controls={searchId}><UIIcon name="search" size={16} /></button></Tooltip>
      </>}
      {modules.link && <DeviceSwitch iconOnly resourceMode={!!modules.superagent} />}
    </nav>
    {wide && <>
      {modules.superagent && <div className="cmd-sidebar-mode"><SegmentedControl
        options={[
          { value: 'workbench', label: '工作台', ariaLabel: '工作台 · Work', iconOnly: true, icon: <UIIcon name="folder" size={19} selected={!collaboration} />, panelId: contentMounted.current ? 'cmd-sidebar-workbench' : undefined },
          { value: 'collaboration', label: '协作', ariaLabel: '协作 · Super', iconOnly: true, icon: <BrandLogo size={21} decorative />, panelId: contentMounted.current ? 'cmd-sidebar-collaboration' : undefined },
        ]} value={sidebarMode} onChange={mode => { selectSidebarMode(mode); if (!wide) expandSidebar?.(); }} label="侧栏模式" tabIdPrefix="cmd-sidebar-mode" orientation="horizontal" navigation />
      </div>}
    </>}
    {wide && !collaboration && <div className="cmd-search-panel">
      <div className="cmd-search-field">
        <UIIcon name="search" size={16} />
        <input ref={searchRef} id={searchId} autoFocus={searching} className="cmd-search" placeholder="搜索" aria-label="搜索 BOT、项目和对话" value={filter}
          onFocus={() => setSearching(false)} onChange={event => changeSearch(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape' && filter) { event.stopPropagation(); clearSearch(); } }} />
        {!!filter && <Hint label="清除搜索"><button type="button" aria-label="清除搜索" onClick={clearSearch}><UIIcon name="plus" size={14} className="cmd-search-close" /></button></Hint>}
        <span className="cmd-search-index" aria-hidden="true" />
      </div>
      {newAction}
    </div>}
    {contentMounted.current && <div id="cmd-sidebar-workbench" className="cmd-sidebar-content cmd-workbench-library" role={modules.superagent ? 'tabpanel' : undefined} aria-labelledby={modules.superagent ? 'cmd-sidebar-mode-workbench' : undefined} aria-hidden={!!collaboration} inert={!!collaboration} hidden={!wide || !!collaboration}>
      {showArchived && <div className="cmd-section-title cmd-archive-toolbar"><span>已归档</span><Hint label="清空归档"><button type="button" aria-label="清空归档" disabled={busy || (!rows.some(item => item.archived) && !archivedThreadCount)} onClick={() => setConfirmClearArchive(true)}><UIIcon name="trash" size={14} /></button></Hint></div>}
      <ErrorLine message={d.error || error || sidebarCapabilityWarning(d.capabilities)} />
      <WorkbenchSections>
        {modules.superagent && <PersonalSidebarEntry ctx={host} showArchived={showArchived} query={query} workbench
          onNavigate={() => { personalNavigation.current = true; setRemoteTarget(null); }} />}
        <SidebarSection section="projects" label={showArchived ? '已归档项目' : '项目'} open={projectsOpen} onToggle={() => toggleSearchSection('projects')}
          action={<>{modules.link && navigation.enabled !== false && <ResourceScope navigation={navigation} iconOnly />}
            {!showArchived && <Hint label="添加项目"><button type="button" className="cmd-sidebar-section-action" aria-label="添加项目目录" aria-haspopup="dialog" onClick={() => setAddingProject(true)}><UIIcon name="plus" size={16} /></button></Hint>}</>}>
          {navigation.scope.mode === 'selected' && !navigation.selected.length && <p className="cmd-sidebar-empty">请选择设备</p>}
    {localProjects && (modules.link && navigation.scope.mode !== 'current' ? <ResourceProjectGroup
      name={currentDevice?.name || '当前设备'} status="当前工作台" expanded={localProjectsExpanded}
      onToggle={() => setLocalProjectsExpanded(value => !value)}
    >{localProjects}</ResourceProjectGroup> : localProjects)}
          <RemoteProjects navigation={navigation} filter={query} onOpen={openRemote} onDelete={project => { setError(''); setProjectDeleteAccess(null); setConfirmProjectDelete(project); }} archived={showArchived} onToggle={() => setActionSession(null)} renderSession={row} renderHeader={props => <ProjectHeader {...props} />} />
        </SidebarSection>
        <SidebarSection section="recent" label={showArchived ? '已归档最近' : '最近'} open={recentOpen} onToggle={() => toggleSearchSection('recent')}
          status={!showArchived && recentActivity && <Activity status={recentActivity} />}
          action={!showArchived && <Hint label="新聊天"><button type="button" className="cmd-sidebar-section-action cmd-recent-new-chat" aria-label="最近新聊天" onClick={() => { if (!recentOpen) toggleSearchSection('recent'); void newLocalSession(); }}><UIIcon name="plus" size={16} /></button></Hint>}>
          <div className="cmd-recents" data-transition={archivePhase}>{recents.map(row)}{navigation.remote.map(device => <ResourceDeviceState key={device.id} navigation={navigation} device={device} kind="recent" hideEmpty />)}{recentLoaded && !recents.length && <p className="cmd-sidebar-empty">{query ? '没有找到对话' : showArchived ? '暂无归档对话' : '暂无最近对话'}</p>}</div>
        </SidebarSection>
      </WorkbenchSections>
    </div>}
    {contentMounted.current && <>
    {modules.superagent && <div id="cmd-sidebar-collaboration" className="cmd-sidebar-deck" role="tabpanel" aria-labelledby="cmd-sidebar-mode-collaboration" hidden={!collaboration || !wide} aria-hidden={!collaboration} inert={!collaboration} data-active={!!collaboration}>
      <header className="cmd-sidebar-header">
        <input className="cmd-search" placeholder="搜索 BOT" aria-label="搜索 BOT 名称" value={botFilter} onChange={event => setBotFilter(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') setBotFilter(''); }} />
        {newAction}
      </header>
      <div className="cmd-sidebar-collaboration">
      {botError && <ErrorLine message={botError} />}
      <AssistantSidebarEntry ctx={host} active={inSuper} filter={botFilter} />
      </div>
    </div>}
    </>}
    <SessionDevicePicker directory={parentSessionDevices || (remoteTarget ? null : sessionDevices)} onSelect={selectSessionDevice} />
    <ResourceStage target={remoteTarget} onClose={() => setRemoteTarget(null)} sessionDevices={sessionDevices} onSessionDevice={selectSessionDevice} />
    {addingProject && <ResourceCreationDialog navigation={modules.link ? navigation : { ...navigation, enabled: false }} api={api} onClose={() => setAddingProject(false)} onSelected={(project, device) => {
      setAddingProject(false);
      changeSearch('');
      setSections(value => ({ ...value, projects: true }));
      if (device.id === navigation.activeId) {
        void newLocalSession(project.id, true).catch(cause => setError(cause.message));
        void refresh().catch(cause => setError(current => current || connectionMessage(cause)));
      } else {
        openRemote(device, { kind: 'projects', resourceId: project.id, intent: 'newSession' });
        navigation.refreshProjects(device);
      }
    }} />}
    <Menu open={wide && !showArchived && !!actionSession} onClose={() => { if(!busy)setActionSession(null); }} anchor={null} anchorRef={actionAnchor} side="right" align="end" portal autoFocus compact listClassName="cmd-actions-popover">
      {currentActionSession && <>
        <div className="cmd-session-details"><Icon provider={currentActionSession.provider} size={16} /><span>{names[currentActionSession.provider] || currentActionSession.provider}{currentActionSession.model ? ' · ' + currentActionSession.model : ''}</span></div>
        {currentActionSession.remote && <p className="cmd-copy-status">{currentActionSession.device.name}{!access(currentActionSession,'archive').available && ' · '+access(currentActionSession,'archive').reason}</p>}
        <div className="cmd-session-actions">
          {!currentActionSession.native && !showArchived && <Hint label={access(currentActionSession,pinned(currentActionSession)?'unpin':'pin').reason}><button type="button" role="menuitem" disabled={busy || !access(currentActionSession,pinned(currentActionSession)?'unpin':'pin').available} onClick={() => void togglePin(currentActionSession)}>{pinned(currentActionSession) ? <IconPinFillRegular size={16} /> : <IconPinOutlineRegular size={16} />}<span>{pinned(currentActionSession) ? '取消置顶' : '置顶会话'}</span></button></Hint>}
          {!currentActionSession.native && <Hint label={access(currentActionSession,'rename').reason}><button type="button" role="menuitem" disabled={busy || !access(currentActionSession,'rename').available} onClick={() => {
            setRenameTarget(currentActionSession); setActionSession(null); setError('');
          }}><UIIcon name="edit" size={16} /><span>重命名</span></button></Hint>}
          {!currentActionSession.native && (currentActionSession.remote || canFork) && <Hint label={currentActionSession.remote ? access(currentActionSession,'fork').reason || '分叉会话' : '分叉会话'}><button type="button" role="menuitem" disabled={busy || !access(currentActionSession,'fork').available || ['running', 'waiting', 'connecting', 'stopping'].includes(currentActionSession.status)} onClick={async () => {
            setBusy(true); setError('');
            try { if(currentActionSession.remote) await navigation.sessionAction(currentActionSession,'fork'); else await host.uiWorkspace.forkSession(currentActionSession.id, undefined, { allowMigration: false }); setActionSession(null); }
            catch (e) { setError(e.message); }
            finally { setBusy(false); }
          }}><IconBranchOutlineRegular size={16} /><span>分叉会话</span></button></Hint>}
          <div className="cmd-session-action-divider" role="separator" />
          <Hint label={access(currentActionSession,'archive').reason}><button type="button" role="menuitem" disabled={busy || !access(currentActionSession,'archive').available} onClick={() => void operate(currentActionSession, 'archive')}><UIIcon name="archive" size={16} /><span>{showArchived ? '取消归档' : '归档对话'}</span></button></Hint>
          <div className="cmd-session-action-divider" role="separator" />
          <button type="button" role="menuitem" disabled={busy} onClick={async () => {
            setBusy(true); setCopyStatus('');
            try {
              await copyConversationInfo(copyInfo(currentActionSession));
              setCopyStatus(currentActionSession.remote ? '已复制会话引用' : '已复制完整会话信息');
            } catch { setCopyStatus('复制失败，请手动复制下方信息'); }
            finally { setBusy(false); }
          }}><UIIcon name="link" size={16} /><span>复制对话 ID</span></button>
          <Hint label={access(currentActionSession,'delete').reason}><button type="button" role="menuitem" className="cmd-danger" disabled={busy || !access(currentActionSession,'delete').available} onClick={() => { setConfirmDelete(currentActionSession); setActionSession(null); }}><UIIcon name="trash" size={16} /><span>删除对话</span></button></Hint>
        </div>
        {copyStatus && <p className="cmd-copy-status" role="status">{copyStatus}</p>}
        {copyStatus.startsWith('复制失败') && <textarea className="cmd-copy-fallback" aria-label={currentActionSession.remote ? '会话引用' : '完整会话信息'} readOnly value={JSON.stringify(copyInfo(currentActionSession),null,2)} onFocus={event => event.target.select()} />}
        <ErrorLine message={error} />
      </>}
    </Menu>
    {archiveConfirmation}
    <SessionRenameDialog target={renameTarget} host={host} onClose={() => setRenameTarget(null)} onRenameRemote={(target,title)=>navigation.sessionAction(target,'rename',title)} onRenamed={() => renameTarget?.remote ? undefined : refresh()} />
    {confirmProjectDelete?.remote && projectDeleteDevice && <RemoteProjectConnection key={projectDeleteKey} device={projectDeleteDevice} onReady={bridge => setProjectDeleteAccess({ key: projectDeleteKey, bridge })} onError={cause => { setProjectDeleteAccess(null); setError(cause.message); }} />}
    <Modal open={!!confirmProjectDelete} onClose={() => { if (!busy) setConfirmProjectDelete(null); }} title="删除这个项目？" closeLabel="关闭" description={(confirmProjectDelete?.remote ? confirmProjectDelete.device.name + ' · ' + (confirmProjectDelete.title || confirmProjectDelete.path) + '。' : '') + '项目会从侧栏移除，项目文件夹和其中的文件不会被删除。'} footer={<><Button variant="ghost" disabled={busy} onClick={() => setConfirmProjectDelete(null)}>取消</Button><Button variant="destructive" disabled={busy || !projectDeleteReady} onClick={() => void deleteProject(confirmProjectDelete)}>{busy ? "删除中…" : "删除项目"}</Button></>}><ErrorLine message={error} /></Modal>
    <Modal open={confirmClearArchive} onClose={() => { if (!busy) setConfirmClearArchive(false); }} title="清空全部归档？" closeLabel="关闭" description="已归档的旁聊、项目对话和最近对话都会从列表移除。服务器日志、原生工具历史和项目文件会保留。" footer={<><Button variant="ghost" disabled={busy} onClick={() => setConfirmClearArchive(false)}>取消</Button><Button variant="destructive" disabled={busy} onClick={() => void clearArchive()}>{busy ? '清空中…' : '清空归档'}</Button></>}><ErrorLine message={error} /></Modal>
    <Modal open={!!confirmDelete} onClose={() => { if(!busy)setConfirmDelete(null); }} title="删除这条对话？" closeLabel="关闭" description={(confirmDelete?.remote ? confirmDelete.device.name+'：' : '')+'从对话列表移除，并释放 BenchGo 管理记录。服务器日志、原生工具历史和项目文件会保留。'} footer={<><Button variant="ghost" disabled={busy} onClick={() => setConfirmDelete(null)}>取消</Button><Button variant="destructive" disabled={busy} onClick={() => void operate(confirmDelete, 'delete')}>{busy ? '删除中…' : '删除对话'}</Button></>}><ErrorLine message={error} /></Modal>
  </section>;
}

function SessionRenameDialog({ target, host, onClose, onRenamed, onRenameRemote }) {
  const [title, setTitle] = useState(target?.title || ''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const targetKey = target?.remote ? resourceKey(target) : target?.id;
  useEffect(() => { setTitle(target?.title || ''); setError(''); }, [targetKey]);
  const submit = async event => {
    event?.preventDefault();
    const nextTitle = title.trim();
    if (!target || !nextTitle || busy) return;
    setBusy(true); setError('');
    try {
      if(target.remote) await onRenameRemote(target,nextTitle);
      else {
        const result = await host.sessions.using(target.id, { source: 'workspaceOperation' }, reference => reference.binding.session.rename(nextTitle));
        if (!result.ok) throw new Error(result.error.message);
      }
      await onRenamed(); onClose();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <Modal open={!!target} onClose={() => { if (!busy) onClose(); }} title="重命名会话" description={target?.remote ? target.device.name : undefined} closeLabel="关闭" footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button><Button variant="default" disabled={busy || !title.trim()} onClick={submit}>{busy ? '保存中…' : '保存'}</Button></>}>
    <form className="cmd-rename-form" onSubmit={submit}><label htmlFor="cmd-session-rename">会话名称</label><input id="cmd-session-rename" autoFocus value={title} disabled={busy} onChange={event => setTitle(event.target.value)} /><ErrorLine message={error} /></form>
  </Modal>;
}
