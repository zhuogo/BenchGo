import { TaskDetail, TaskIconButton, TaskStatusGlyph as StatusGlyph, TaskStatusTitle } from './task-list.jsx';
import { TaskWaiting } from './task-waiting.jsx';
import { TaskExecution } from './task-execution.jsx';
import { taskProgressText, taskWaiting } from './task-state.mjs';
import taskCss from './task-list.css';
import { Button } from '../../shared/client/ui/button.jsx';
import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives';
import { UIIcon } from '../../base/client/iconsax.jsx';
import { PetAvatar } from '../../shared/client/pet-avatar.jsx';
import { ResourceIcon } from '../../shared/client/resource-icon.jsx';
import { SegmentedControl } from '../../shared/client/segmented-control.jsx';
import { ResourceState } from './resource-state.jsx';
import { petImageUrl } from './pet-state.mjs';
import { assistantConfigSync } from './config-sync.mjs';
import css from './activity-panel.css';
import { activityLabels as labels, boardTaskRows } from './activity-data.mjs';
import { useAssistantActivity } from './use-activity.jsx';
import { normalizeTaskTitle } from '../src/task-title.mjs';
import { ApprovalReview } from './approval-review.jsx';
import { Artifacts } from './artifacts.jsx';
import { createReplyFileOpener } from './reply-file-navigation.mjs';

const taskTitle = row => row?.kind === 'task' ? normalizeTaskTitle(row.taskMeta?.title || row.title, row.target) : row?.taskMeta?.title || row?.title || '任务详情';

const dateValue = value => { const date = new Date(value); return value && Number.isFinite(date.getTime()) ? date : null; };
const stamp = value => dateValue(value)?.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) || '时间未知';
const timeShort = value => {
  const date = dateValue(value); if (!date) return '';
  const today = new Date();
  const hm = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return date.toDateString() === today.toDateString() ? hm : `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
};
const TabIcon = ({ path, size = 17 }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg>;
const tabIcons = {
  tasks: <TabIcon path={<><path d="M8 6h13M8 12h13M8 18h13" /><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></>} />,
  approvals: <TabIcon path={<><path d="m12 3 8 4v6c0 4-8 8-8 8s-8-4-8-8V7Z" /><path d="m8 12 3 3 5-6" /></>} />,
  artifacts: <TabIcon path={<><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" /><path d="M14 3v6h6M8 14h8M8 17h5" /></>} />,
  identity: <TabIcon path={<><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" /><circle cx="12" cy="12" r="3.2" /></>} />,
};
function BoardPet({ identity, size = 56 }) {
  return <PetAvatar pet={identity?.pet} src={petImageUrl(identity?.pet, document.baseURI)} size={size} motion={false} alt={identity?.name ? `${identity.name}的宠物形象` : '未命名助手的宠物形象'} />;
}
function BoardIdentityCards({ identity, onOpen }) {
  const arrow = <UIIcon name="chevronLeft" className="ba-board-arrow" size={15} />;
  return <div className="ba-board-cards">
    <Button variant="ghost" className="ba-board-card ba-board-card-pet" aria-label="形象" onClick={() => onOpen('pet')}>
      <span className="ba-board-card-copy"><strong>形象</strong><small>让陪伴有个模样</small><span className="ba-board-card-action">选择形象{arrow}</span></span>
      <span className="ba-board-card-portrait" aria-hidden="true">{identity ? <BoardPet identity={identity} size={88} /> : <UIIcon name="picture" size={42} />}</span>
    </Button>
    <Button variant="ghost" className="ba-board-card ba-board-card-soul" aria-label="SO" onClick={() => onOpen('soul')}>
      <span className="ba-board-card-top"><strong>SO</strong>{arrow}</span>
      <span className="ba-board-card-copy"><span className="ba-board-card-rule" aria-hidden="true" /><small>性格、表达与原则</small></span>
    </Button>
    <Button variant="ghost" className="ba-board-card ba-board-card-goals" aria-label="目标" onClick={() => onOpen('goals')}>
      <span className="ba-board-card-top"><ResourceIcon name="target" size={30} />{arrow}</span>
      <span className="ba-board-card-copy"><strong>目标</strong><small>把方向变成行动</small></span>
    </Button>
    <Button variant="ghost" className="ba-board-card ba-board-card-memory" aria-label="记忆" onClick={() => onOpen('memory')}>
      <span className="ba-board-card-book" aria-hidden="true"><ResourceIcon name="book" size={34} /></span>
      <span className="ba-board-card-copy"><strong>记忆</strong><small>留住偏好、决定与经验</small></span>{arrow}
    </Button>
    <Button variant="ghost" className="ba-board-card ba-board-card-identity" aria-label="Identity" onClick={() => onOpen('identity-document')}>
      <span className="ba-board-card-monogram" aria-hidden="true">ID</span>
      <span className="ba-board-card-copy"><strong>Identity</strong><small>身份与角色</small></span>{arrow}
    </Button>
  </div>;
}
function BoardEmpty({ identity, onReturn }) {
  return <div className="ba-board-empty" role="status">
    <BoardPet identity={identity} size={88} />
    <strong>下一件事，一起完成</strong>
    <p>进行、等待和已完成的任务会显示在这里，归档记录可在任务管理查看。</p>
    <Button variant="outline" onClick={onReturn}>回到聊天<UIIcon name="chevronLeft" className="ba-board-arrow" size={14} /></Button>
  </div>;
}
const BoardRow = React.memo(function BoardRow({ row, onOpen }) {
  const title = taskTitle(row);
  const children = row.execution?.children || [];
  const childCounts = row.execution?.childCounts || { total: children.length, completed: children.filter(child => child.status === 'completed').length, failed: children.filter(child => child.status === 'failed').length };
  const hasChildren = childCounts.total > 0;
  const progress = row.executionNotice?.reasonCode === 'session-interrupted'
    ? row.execution?.summary?.text || row.execution?.worker?.activity || '执行中断'
    : row.summaryText || (hasChildren && row.progressSummary
    ? row.execution.worker?.status === 'completed' ? '执行已结束' : row.execution.summary?.text || row.execution.worker?.activity || row.phase : row.progressSummary);
  const summary = taskProgressText(progress) || row.detail || row.phase;
  const childLabel = `${childCounts.total} 个子任务，${childCounts.completed || 0} 个已完成${childCounts.failed ? `，${childCounts.failed} 个失败` : ''}`;
  return <article className="ba-activity-task ba-board-row" data-task-key={row.key}>
    <button type="button" className="ba-board-task-open" aria-label={title} onClick={() => onOpen(row.key)}>
      <span className="ba-board-iconbox" data-status={row.status} aria-hidden="true"><StatusGlyph status={row.status} /></span>
      <span className="ba-board-task-content">
        <span className="ba-board-task-heading"><strong title={title}>{title}</strong><time dateTime={dateValue(row.time)?.toISOString()} title={stamp(row.time)}>{timeShort(row.time) || '时间未知'}</time></span>
        <span className="ba-board-task-meta"><span className="ba-board-chip" data-status={row.status}>{row.stateLabel || labels[row.status] || row.status || '状态未知'}</span><span className="ba-board-summary" title={summary}>{summary}</span>{hasChildren && <span className="ba-board-children-count" data-failed={childCounts.failed > 0 || undefined} aria-label={childLabel} title={childLabel}>子任务 {childCounts.completed || 0}/{childCounts.total}</span>}</span>
      </span>
    </button>
  </article>;
});
const ActivityContext = createContext(null);
const minDockedWidth = 360 + 400; // Board width plus the workbench's minimum conversation width.
export function ActivityProvider({ children }) {
  const [open, setOpen] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [overlayTarget, setOverlayTarget] = useState(null);
  const trigger = useRef(null), id = useId();
  const close = () => { setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); };
  return <ActivityContext.Provider value={{ open, setOpen, trigger, id, close, overlay, setOverlay, overlayTarget, setOverlayTarget }}><style>{css}</style>{children}</ActivityContext.Provider>;
}
export function ActivityTrigger({ api }) {
  const { open, setOpen, trigger, id, close, overlay, overlayTarget } = useContext(ActivityContext);
  const { rows } = useAssistantActivity(api);
  const count = boardTaskRows(rows || []).length;
  const label = open ? '收起看板' : '展开看板';
  const button = <Tooltip label={label} side="bottom" delayMs={450} portal><Button variant="ghost" ref={trigger} type="button" className="ba-activity-trigger" aria-label={label} aria-expanded={open} aria-controls={id} onClick={() => open ? close() : setOpen(true)}><UIIcon name={open ? 'chevronLeft' : 'category'} className={open ? 'ba-board-arrow' : ''} size={16} />{count > 0 && <span className="ba-activity-count" aria-hidden="true">{count}</span>}</Button></Tooltip>;
  // Keep the single toggle reachable when the narrow overlay makes the chat inert.
  return open && overlay && overlayTarget ? createPortal(button, overlayTarget) : button;
}
export function ActivityPanel({ api, assistantConfig, onOpenResources, sessionId, ctx, SessionProvider, renderSlot, onOpenExecution, onOpenReminder }) {
  const { open, id, close, overlay, setOverlay, overlayTarget, setOverlayTarget } = useContext(ActivityContext);
  const openFile = useMemo(() => createReplyFileOpener(ctx, sessionId), [ctx, sessionId]);
  const openArtifact = openFile ? async path => { await openFile(path); close(); } : undefined;
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [openingExecution, setOpeningExecution] = useState(false), [actionError, setActionError] = useState(null), [selectedKey, setSelectedKey] = useState(null);
  const [tab, setTab] = useState('tasks'), [fetchedIdentity, setIdentity] = useState(null), [activeOpen, setActiveOpen] = useState(true);
  const [approvalCount, setApprovalCount] = useState(null);
  const [reviewStarted, setReviewStarted] = useState(false);
  const listPosition = useRef({ top: 0, opener: null });
  const [identityError, setIdentityError] = useState(''), [identityLoading, setIdentityLoading] = useState(false);
  const syncedIdentity = useSyncExternalStore(assistantConfigSync.subscribe, assistantConfigSync.getSnapshot);
  const identity = syncedIdentity || fetchedIdentity || assistantConfig;
  const { rows, error, loading, updated, refresh, refreshTasks, connection, completeness } = useAssistantActivity(api);
  const panel = useRef(null), backdrop = useRef(null), motion = useRef([]), openNow = useRef(open);
  const motionOverlay = useRef(overlay);
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  const previous = useRef(null);
  const selectTask = useCallback(key => { listPosition.current = { top: panel.current?.querySelector('.ba-activity-body')?.scrollTop || 0, opener: document.activeElement }; setSelectedKey(key); }, []);
  const returnToList = () => { setSelectedKey(null); requestAnimationFrame(() => { const body = panel.current?.querySelector('.ba-activity-body'); if (body) body.scrollTop = listPosition.current.top; listPosition.current.opener?.focus({ preventScroll: true }); }); };
  useEffect(() => { setSelectedKey(null); }, [sessionId]);
  useEffect(() => { if (open && tab === 'approvals') setReviewStarted(true); }, [open, tab]);
  const identityRequest = useRef(null);
  useEffect(() => { if (assistantConfig) setIdentity(assistantConfig); }, [assistantConfig]);
  const refreshIdentity = useCallback(async () => {
    identityRequest.current?.abort();
    const controller = new AbortController(); identityRequest.current = controller;
    setIdentityLoading(true);
    try {
      const value = await api('state', {}, controller.signal);
      if (!controller.signal.aborted) { setIdentity(value.config || {}); setIdentityError(''); }
    } catch (cause) {
      if (!controller.signal.aborted) setIdentityError(cause.message || '身份信息读取失败');
    } finally {
      if (!controller.signal.aborted) setIdentityLoading(false);
    }
  }, [api]);
  useEffect(() => {
    if (!open) return;
    void refreshIdentity();
    return () => identityRequest.current?.abort();
  }, [open, refreshIdentity]);
  const refreshWithFeedback = async read => {
    if (manualRefreshing) return;
    setManualRefreshing(true);
    try { await Promise.all([read(), new Promise(resolve => setTimeout(resolve, 600))]); } finally { setManualRefreshing(false); }
  };
  const refreshAll = () => refreshWithFeedback(() => Promise.all([refresh(), refreshIdentity()]));
  const openResource = (resource, selection) => { setSelectedKey(null); close(); onOpenResources?.(resource, selection); };
  useLayoutEffect(() => {
    const region = panel.current?.parentElement;
    if (!region) return;
    const narrowViewport = window.matchMedia('(max-width: 1000px)');
    const update = () => setOverlay(narrowViewport.matches || region.clientWidth < minDockedWidth);
    const observer = new ResizeObserver(update);
    update();
    observer.observe(region);
    narrowViewport.addEventListener('change', update);
    return () => {
      observer.disconnect();
      narrowViewport.removeEventListener('change', update);
    };
  }, [setOverlay]);
  useLayoutEffect(() => {
    const before = previous.current;
    const keys = rows === null ? null : new Set(rows.map(row => row.key));
    previous.current = { open, tab, keys };
    if (!open || tab !== 'tasks' || selectedKey || !before?.open || !before.keys || before.tab !== tab || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Existing task updates need no layout animation. Measuring every row here
    // blocked paint on each execution event, even when the board was closed.
    if (!rows?.some(row => !before.keys.has(row.key))) return;
    const inserted = [...(panel.current?.querySelectorAll('[data-task-key]') || [])].filter(element => !before.keys.has(element.dataset.taskKey));
    const animations = [];
    for (const element of inserted) {
      if (!element.animate) continue;
      animations.push(element.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [rows, open, tab, selectedKey]);
  useEffect(() => { if (open) panel.current?.focus({ preventScroll: true }); }, [open ]);
  useLayoutEffect(() => {
    openNow.current = open;
    const layoutChanged = motionOverlay.current !== overlay;
    motionOverlay.current = overlay;
    const running = motion.current.filter(animation => animation.playState === 'running');
    if (running.length && !layoutChanged) { running.forEach(animation => animation.reverse()); return; }
    motion.current.forEach(animation => animation.cancel()); motion.current = [];
    const element = panel.current;
    if (!present || !element) return;
    if (layoutChanged || !element.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { if (!open) setPresent(false); return; }
    const shown = overlay ? { transform: 'translateX(0)' } : { marginRight: '0px', opacity: 1 };
    const gone = overlay ? { transform: 'translateX(100%)' } : { marginRight: `${-element.offsetWidth}px`, opacity: 0 };
    const timing = open ? { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' } : { duration: 200, easing: 'cubic-bezier(.4,0,.9,.6)', fill: 'both' };
    const list = [element.animate(open ? [gone, shown] : [shown, gone], timing)];
    if (overlay && backdrop.current?.animate) list.push(backdrop.current.animate(open ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], timing));
    motion.current = list;
    list[0].finished.then(() => {
      if (motion.current !== list) return;
      if (openNow.current) { list.forEach(animation => animation.cancel()); motion.current = []; } else setPresent(false);
    }, () => {});
  }, [open, overlay]);
  useLayoutEffect(() => { if (!present) { motion.current.forEach(animation => animation.cancel()); motion.current = []; } }, [present]);
  useLayoutEffect(() => {
    if (!open || !overlay) return;
    const main = panel.current?.parentElement?.querySelector(':scope > .ba-main');
    if (!main) return;
    const wasInert = main.inert;
    if (main.contains(document.activeElement)) panel.current.focus({ preventScroll: true });
    main.inert = true;
    return () => { main.inert = wasInert; };
  }, [open, overlay]);
  const selected = rows?.find(row => row.key === selectedKey);
  const selectedWaiting = selected?.kind === 'task' ? taskWaiting(selected) : null;
  const selectedInterrupted = selectedWaiting?.executionNotice?.reasonCode === 'session-interrupted';
  const sorted = boardTaskRows(rows || []).sort((a, b) => (dateValue(b.time)?.getTime() || 0) - (dateValue(a.time)?.getTime() || 0));
  const active = sorted.filter(row => row.status === 'running');
  const attention = sorted.filter(row => row.status === 'waiting');
  const completed = sorted.filter(row => row.status === 'completed');
  const name = identity?.name || '未命名';
  const renderRow = row => <BoardRow key={row.key} row={row} onOpen={selectTask} />;
  const syncState = error || identityError ? 'error' : rows === null || (!identity && identityLoading) ? 'loading' : 'ready';
  const syncLabel = syncState === 'error' ? '连接待恢复' : syncState === 'loading' ? '正在读取' : connection === 'live' ? '实时执行动态' : '最近任务记录';
  const onKeyDown = event => {
    if (selected) { if (event.key === 'Escape') { event.stopPropagation(); returnToList(); } return; }
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
    if (event.key === 'Tab' && overlay) {
      const buttons = [...panel.current.querySelectorAll('button:not(:disabled), a[href], summary, [tabindex="0"]')].filter(element => element.tabIndex >= 0 && element.getClientRects().length);
      const first = buttons[0], last = buttons.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  };
  useEffect(() => {
    if (!open || !overlayTarget) return;
    // Portal events follow the chat's React ancestry, so handle the toggle at its DOM host.
    overlayTarget.addEventListener('keydown', onKeyDown);
    return () => overlayTarget.removeEventListener('keydown', onKeyDown);
  }, [open, overlayTarget, onKeyDown]);
  const tabs = [['tasks', '任务', sorted.length], ['approvals', '审核', approvalCount], ['artifacts', '产物', 0], ['identity', '身份', 0]].map(([value, label, count]) => ({ value, icon: tabIcons[value], label: <>{label}{(count > 0 || value === 'approvals') && <span className="ba-board-tab-count">{count ?? '—'}</span>}</> }));
  const loadingState = <ResourceState kind="loading" title="正在读取任务" description="正在同步进度与结果，请稍候。" />;
  const closing = present && !open ? 'closing' : undefined;
  return <><div ref={backdrop} className="ba-activity-backdrop" hidden={!present} data-overlay={overlay || undefined} data-state={closing} onClick={close} aria-hidden="true" />
    <aside id={id} ref={panel} hidden={!present} data-overlay={overlay || undefined} data-state={closing} tabIndex={-1} className="ba-activity-panel ba-board" aria-label="助手看板" onKeyDown={onKeyDown}>
      <header className="ba-board-head"><div className="ba-board-heading"><span>助手看板</span><span ref={setOverlayTarget} /></div>
        <div className="ba-board-companion"><BoardPet identity={identity} /><div className="ba-board-identity"><strong title={name}>{name}</strong><span className="ba-board-sync" data-state={syncState}><i aria-hidden="true" />{syncLabel}</span></div></div>
      </header>
      <nav hidden={!!selected} className="ba-board-tabs" aria-label="看板分页"><SegmentedControl options={tabs} value={tab} onChange={setTab} label="看板分页" panelId={`${id}-content`} tabIdPrefix={`${id}-tab`} /></nav>
      <div hidden={!!selected} id={`${id}-content`} role="tabpanel" aria-labelledby={`${id}-tab-${tab}`} tabIndex={0} className="ba-activity-body ba-board-body">
        {actionError && <ResourceState kind="error" title="操作未能完成" description={actionError.message} actionLabel="重新读取" onAction={async () => { setActionError(null); await refresh(); }} />}
        {error && tab === 'tasks' && <ResourceState kind="error" title="暂时无法更新任务" description={`${rows !== null ? '已保留上次的任务记录，请重试。' : '任务记录暂时无法读取，请检查连接后重试。'} ${error}`} onAction={refresh} />}
        {tab === 'tasks' && completeness?.truncated && <p className="ba-activity-detail-note" role="status">当前仅同步了部分任务，未读取到的记录仍未知。</p>}
        {tab === 'tasks' && <>{rows === null && !error && loadingState}
          {attention.length > 0 && <section className="ba-board-section"><h3 className="ba-board-day">等待<span>{attention.length}</span></h3>{attention.map(renderRow)}</section>}
          {rows !== null && active.length > 0 && <section className="ba-board-section"><button type="button" className="ba-board-section-head" aria-expanded={activeOpen} aria-controls={`${id}-active`} onClick={() => setActiveOpen(value => !value)}><span>进行中</span><span className="ba-board-section-count">{active.length}</span><UIIcon name="chevronDown" size={13} /></button><div id={`${id}-active`} hidden={!activeOpen}>{active.map(renderRow)}</div></section>}
          {completed.length > 0 && <section className="ba-board-section"><h3 className="ba-board-day">已完成<span>{completed.length}</span></h3>{completed.map(renderRow)}</section>}
          {rows !== null && !sorted.length && !error && <BoardEmpty identity={identity} onReturn={close} />}</>}
        {ctx && SessionProvider && renderSlot ? (reviewStarted || (open && tab === 'approvals')) && <div hidden={tab !== 'approvals'}><ApprovalReview ctx={ctx} api={api} SessionProvider={SessionProvider} renderSlot={renderSlot} compact active={open && tab === 'approvals'} onCountChange={setApprovalCount} onOpenReminder={id => { close(); onOpenReminder?.(id); }} /></div> : tab === 'approvals' && <ResourceState kind="error" title="审核会话暂不可用" description="请前往任务管理连接原审批会话。" actionLabel="前往审核" onAction={() => openResource('approvals')} />}
        {open && tab === 'artifacts' && <Artifacts api={api} compact onOpenFile={openArtifact} />}
        {tab === 'identity' && <section className="ba-board-section" aria-label="身份卡片">
          {identityError && <ResourceState kind="error" title="暂时无法更新身份" description={identity ? '当前显示上次的身份信息，请重试。' : '身份信息暂时无法读取，请检查连接后重试。'} onAction={refreshIdentity} />}
          {!identity && !identityError && <ResourceState kind="loading" title="正在读取身份" description="正在同步助手形象与配置。" />}
          {(identity || identityError) && <BoardIdentityCards identity={identity} onOpen={openResource} />}
        </section>}
      </div><footer hidden={!!selected} className="ba-board-footer"><TaskIconButton icon="category" label="前往任务管理" onClick={() => openResource('tasks')} /><span className="ba-board-updated" title={updated ? `上次同步：${stamp(updated)}` : undefined}>{error || identityError ? '连接待恢复' : updated ? `${timeShort(updated)} 更新` : '尚未同步'}</span><TaskIconButton icon="refresh" label="刷新看板" spinning={manualRefreshing} aria-disabled={loading || identityLoading || manualRefreshing} onClick={() => { if (!loading && !identityLoading) void refreshAll(); }} /></footer>
    <style>{taskCss}</style>
    <TaskDetail inline open={!!selected && present} title={selected && <TaskStatusTitle title={taskTitle(selected)} status={selected.status} label={labels[selected.status]} />} onClose={returnToList} footer={selected && <div className="ba-activity-detail-actions">
      {selectedInterrupted && <TaskWaiting actionsOnly compact hideRefresh key={`${selected.id}:${selected.instructionRevision}:${selected.resultVersion}`} api={api} task={selected} onRefresh={() => refreshTasks([selected.id])} onOpenResources={openResource} />}
      {selected.kind === 'task' && selected.executionSession?.available && <TaskIconButton icon="external" label={openingExecution ? '正在打开执行会话…' : '查看执行会话'} disabled={openingExecution || !onOpenExecution} onClick={async event => {
        event.currentTarget.closest('.ba-task-inline')?.focus({ preventScroll: true });
        setOpeningExecution(true); setActionError(null);
        try {
          await onOpenExecution(selected.executionSession);
        } catch (cause) { setActionError({ row: selected, message: `执行会话暂时无法打开：${cause.message || cause}` }); }
        finally { setOpeningExecution(false); }
      }} />}
      <TaskIconButton icon="refresh" label="刷新记录" spinning={manualRefreshing} aria-disabled={manualRefreshing} onClick={() => refreshWithFeedback(() => refreshTasks([selected.id]))} />
      <TaskIconButton icon="category" label="前往任务管理" onClick={() => openResource('tasks', { taskId: selected.id })} /></div>}>{selected && <>
      {actionError?.row.key === selected.key && <ResourceState kind="error" title="操作未能完成" description={actionError.message} actionLabel="重新读取" onAction={async () => { setActionError(null); await refreshTasks([selected.id]); }} />}
      {selected.kind === 'task' && <TaskExecution key={selected.key} execution={selected.execution} executionSession={selected.executionSession} taskStatus={selected.status} executionControl={selected.executionControl} stale={!!error} sessionAvailable={selected.executionSession?.available} outcome={selected.status === 'completed' ? selected.detail : undefined} />}
      {selected.kind === 'task' && selectedWaiting && !selectedInterrupted && <TaskWaiting compact hideRefresh key={`${selected.id}:${selected.instructionRevision}:${selected.resultVersion}`} api={api} task={selected} onRefresh={() => refreshTasks([selected.id])} onOpenResources={openResource} />}
    </>}</TaskDetail></aside></>;
}
