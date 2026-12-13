import { Tooltip } from '../../shared/client/ui/tooltip.jsx';
import { Button } from '../../shared/client/ui/button.jsx';
import { useConfirmation } from '../../shared/client/ui/confirmation.jsx';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDirtyRegistry } from './dirty-registry.mjs';
import { UIIcon } from '../../base/client/iconsax.jsx';
import { SegmentedControl } from '../../shared/client/segmented-control.jsx';
import taskCss from './tasks.css';
import { TaskBoard, TaskViewControls } from './task-board.jsx';
import { filterTasks } from './task-board.mjs';
import { TaskListRow, TaskDetail, TaskIconButton, TaskStatusTitle, TaskFacts } from './task-list.jsx';
import { ResourceState } from './resource-state.jsx';
import { TaskAttention } from './task-attention.jsx';
import { TaskWaiting } from './task-waiting.jsx';
import { continuationRecovery, taskSnapshot, taskWaiting, taskLabels } from './task-state.mjs';
import { normalizeTaskTitle } from '../src/task-title.mjs';
import { assignmentExecutionUncertain } from '../src/task-lifecycle.mjs';
import { activityTask, archivedActivityTask } from './activity-data.mjs';
import { TaskExecution, visibleExecutionActivity } from './task-execution.jsx';
import { useAssistantActivity } from './use-activity.jsx';
import { TaskCleanup } from './task-cleanup.jsx';
import { TaskDocument, TaskMarkdown } from './task-document.jsx';
import { ReplyDeliverables } from './reply-images.jsx';
import { extractReplyDeliverables } from './reply-images.mjs';
import { openRemoteExecutionFile } from './execution-session-navigation.mjs';

const activityTime = row => {
  const updated = Date.parse(row.updatedAt), created = Date.parse(row.createdAt);
  return Number.isFinite(updated) ? updated : Number.isFinite(created) ? created : -Infinity;
};

function useGroupTasks(api) {
  const [hosts, setHosts] = useState([]), [error, setError] = useState('');
  const request = useRef(null);
  const refresh = useCallback(() => {
    if (request.current) return request.current.promise;
    const controller = new AbortController();
    const pending = { controller };
    request.current = pending;
    pending.promise = Promise.resolve().then(async () => {
      try {
        const { hosts } = await api('groupTasks', {}, controller.signal);
        if (!Array.isArray(hosts)) throw new Error('设备组工单响应无效');
        if (!controller.signal.aborted) { setHosts(hosts); setError(''); }
      } catch (cause) {
        if (!controller.signal.aborted) {
          if (cause.status === 403 || cause.status === 409) setHosts([]);
          setError(cause.message);
        }
      } finally {
        if (request.current === pending) request.current = null;
      }
    });
    return pending.promise;
  }, [api]);
  useEffect(() => {
    const update = () => { if (!document.hidden) void refresh(); };
    update();
    const timer = setInterval(update, 15_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      request.current?.controller.abort();
      request.current = null;
    };
  }, [refresh]);
  return { hosts, error, refresh };
}

function TaskConversation({ api, hostId, taskId, sessionId, onClose }) {
  const [page, setPage] = useState(null), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const request = useRef(null);
  const read = useCallback(async cursor => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setError('');
    try {
      const pagination = cursor ? { cursor } : {};
      const next = hostId
        ? await api('groupTaskConversation', { hostId, taskId, ...pagination }, controller.signal)
        : await api('sessionHistory', { sessionId, ...pagination }, controller.signal);
      if (!controller.signal.aborted) setPage(previous => ({ ...next, events: cursor ? [...next.events, ...previous.events] : next.events }));
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause.message);
    } finally {
      if (request.current === controller) { request.current = null; setLoading(false); }
    }
  }, [api, hostId, taskId, sessionId]);
  useEffect(() => {
    void read();
    return () => { request.current?.abort(); request.current = null; };
  }, [read]);
  return <TaskDetail inline open title="原对话" backLabel="返回原工单" onClose={onClose}>
    {error && <ResourceState kind="error" title="暂时无法读取原对话" description={error} actionLabel="重试" onAction={() => read(page?.nextCursor)} />}
    {loading && !page && <ResourceState kind="loading" title="正在读取原对话" />}
    {page?.hasMore && <Button variant="ghost" type="button" disabled={loading} onClick={() => read(page.nextCursor)}>加载更早对话</Button>}
    {page?.events.map(event => <TaskDocument key={event.seq} title={event.role === 'user' ? '你' : 'BOT'} icon="document">
      <TaskMarkdown text={event.text} />
    </TaskDocument>)}
    {page && !page.events.length && <ResourceState title="原对话暂无公开消息" />}
  </TaskDetail>;
}

export function TaskChange({ api, task, reload, onDirtyChange, startOpen = false, hideTrigger = false, onClose }) {
  const [draft, setDraft] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const request = useRef(null);
  useEffect(() => { onDirtyChange?.(!!draft); return () => onDirtyChange?.(false); }, [!!draft, onDirtyChange]);
  const terminal = task.status === 'completed' || task.executionControl?.stopped === true;
  const pending = taskSnapshot(task).safetyWait || task.executionControl?.pauseRequested || task.executionControl?.stopRequested || task.assignments?.some(row => assignmentExecutionUncertain(row));
  const open = () => {
    setDraft({ operation: terminal ? 'adjustment' : 'revise', expectedInstructionRevision: task.instructionRevision, target: task.target, acceptance: task.acceptance || '', reason: '' });
    request.current = null; setError('');
  };
  useEffect(() => { if (startOpen) open(); }, [startOpen]);
  const update = patch => { setDraft({ ...draft, ...patch }); request.current = null; setError(''); };
  const submit = async event => {
    event.preventDefault(); if (busy || !draft?.target.trim() || !draft.reason.trim()) return;
    setBusy(true); setError(''); request.current ||= crypto.randomUUID();
    try { await api('taskChange', { id: task.id, ...draft, requestId: request.current }); setDraft(null); onClose?.(); await reload(); }
    catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  };
  if (hideTrigger && !draft) return null;
  return <section className="ba-stack" aria-label="任务要求管理">
    {draft ? <form className="ba-stack" onSubmit={submit}><h3>{draft.operation === 'adjustment' ? '创建关联调整任务' : '修订任务'} · 要求版本 {draft.expectedInstructionRevision}</h3>
      <p className="ba-note">{terminal ? '保留原任务成果与记录，按当前授权创建关联调整任务。' : '补充会在下一工具边界应用，在途操作继续按已提交要求执行。'}</p>
      <fieldset disabled={busy}><label className="ba-connection-field"><span>任务要求</span><textarea required rows={4} value={draft.target} onChange={event => update({ target: event.target.value })} /></label>
        <label className="ba-connection-field"><span>验收条件</span><textarea rows={3} value={draft.acceptance} onChange={event => update({ acceptance: event.target.value })} /></label>
        <label className="ba-connection-field"><span>变更原因</span><textarea required maxLength={10000} rows={2} value={draft.reason} onChange={event => update({ reason: event.target.value })} /></label></fieldset>
      {task.instructionRevision !== draft.expectedInstructionRevision && <p role="status" className="ba-note">任务已有新版本。请保留所需内容，关闭表单后重新打开。</p>}
      {error && <p role="alert">{error}</p>}<div className="ba-row-actions"><Button variant="ghost" type="button" className="ba-quiet" disabled={busy} onClick={() => { setDraft(null); onClose?.(); }}>取消</Button><Button type="submit" className="ba-primary" disabled={busy || pending || task.instructionRevision !== draft.expectedInstructionRevision || !draft.target.trim() || !draft.reason.trim()}>{busy ? '提交中…' : '保存并排队'}</Button></div>
    </form> : !hideTrigger && <div><TaskIconButton icon={terminal ? 'refresh' : 'edit'} label={terminal ? '创建关联调整任务' : '修订要求'} disabled={pending} onClick={open} />{pending && <p className="ba-note">执行尚未结束或已中断，已有记录保留。</p>}</div>}
  </section>;
}

export function Tasks({ api, onDirtyChange, onDetailChange, onSchedule, onOpenExecution, requestedTask }) {
  const [confirm, confirmation] = useConfirmation();
  const [listDirty, setListDirty] = useState(false);
  const dirtyEditor = useDirtyRegistry((dirty, keys) => { setListDirty(keys.some(key => key.startsWith('rename:'))); onDirtyChange?.(dirty, keys); });
  const { rows: activityRows, error: activityError, refresh, refreshTasks } = useAssistantActivity(api, { live: true });
  const { hosts, error: groupError, refresh: refreshGroup } = useGroupTasks(api);
  const rows = useMemo(() => activityRows === null ? null : [...activityRows.filter(row => row.kind === 'task')
    .map(row => ({ ...row, status: row.domainStatus ?? row.status })),
    ...hosts.flatMap(({ tasks, ...host }) => tasks.map(task => ({ ...task, id: JSON.stringify([host.id, task.id]),
      taskId: task.id, groupHost: host, kind: 'task' })))]
    .sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed') || activityTime(b) - activityTime(a)), [activityRows, hosts]);
  const [actionError, setError] = useState(''), [busy, setBusy] = useState(null);
  const error = actionError || activityError || groupError;
  const [selectedId, setSelectedId] = useState(null), [changeId, setChangeId] = useState(null), [detailDirty, setDetailDirty] = useState(false);
  const [detailTab, setDetailTab] = useState('execution');
  const detailTabsId = useId();
  const detailTabs = [['execution', '记录', '执行记录', 'schedules'], ['requirements', '要求', '任务要求', 'edit'], ['result', '结果', '执行结果', 'box']].map(([value, label, ariaLabel, icon]) => ({ value, label, ariaLabel, icon: <UIIcon name={icon} size={16} />, panelId: `${detailTabsId}-panel-${value}` }));
  const [cleanup, setCleanup] = useState(null);
  useLayoutEffect(() => { onDetailChange?.(!!selectedId || !!cleanup); return () => onDetailChange?.(false); }, [selectedId, cleanup, onDetailChange]);
  const [archiveScope, setArchiveScope] = useState('active');
  const [loadedDetailId, setLoadedDetailId] = useState(null);
  const [view, setView] = useState('list'), [query, setQuery] = useState('');
  const listContainer = useRef(null), listPosition = useRef(null), previousSelection = useRef(null);
  const rememberListPosition = useCallback(() => {
    const scroll = [];
    for (let node = listContainer.current; node; node = node.parentElement) scroll.push([node, node.scrollTop, node.scrollLeft]);
    const focused = document.activeElement;
    listPosition.current = { opener: focused?.closest('.ba-task-open') || focused, scroll };
  }, []);
  const openDetail = useCallback((id, change = false) => {
    rememberListPosition(); setCleanup(null);
    setChangeId(change ? id : null); setDetailTab(change ? 'requirements' : 'execution'); setSelectedId(id); setLoadedDetailId(id); setError('');
  }, [rememberListPosition]);
  const openCleanup = (mode, taskIds) => { rememberListPosition(); setSelectedId(null); setCleanup({ mode, taskIds }); setError(''); };
  const archiveTask = async row => {
    if (busy !== null) return;
    setBusy(row.id); setError('');
    try {
      const { worker } = await api('taskArchiveInfo', { taskId: row.id });
      if (!worker) throw new Error('当前任务还没有可归档的执行会话');
      const label = worker.active ? '停止并归档' : '归档';
      if (!await confirm({ title: `${label}“${worker.title}”？`, description: (worker.active ? '进行中的工作会同时被要求停止。' : '') +
        '执行会话和关联工单将一同归档。历史记录和已有成果会保留。', confirmLabel: label })) return;
      const result = await api('archiveWorkerTask', { taskId: row.id, worker, requestId: crypto.randomUUID() });
      if (!result.archived) throw new Error('关联工单的归档尚未确认，请刷新后核验');
      await refreshTasks([row.id]);
    } catch (cause) { setError(cause.message); }
    finally { setBusy(null); }
  };
  const closeDetail = () => { setSelectedId(null); setChangeId(null); setError(''); };
  useLayoutEffect(() => {
    if (!selectedId && !cleanup && previousSelection.current && listPosition.current) {
      const { opener, scroll } = listPosition.current;
      for (const [node, top, left] of scroll) if (node.isConnected) { node.scrollTop = top; node.scrollLeft = left; }
      if (opener?.isConnected && listContainer.current?.contains(opener)) opener.focus({ preventScroll: true });
      else listContainer.current?.querySelector('input[type="search"]')?.focus({ preventScroll: true });
    }
    previousSelection.current = selectedId || cleanup;
  }, [selectedId, cleanup]);
  useEffect(() => {
    if (!requestedTask?.taskId) return;
    const id = requestedTask.hostId ? JSON.stringify([requestedTask.hostId, requestedTask.taskId]) : requestedTask.taskId;
    let current = true;
    openDetail(id); setLoadedDetailId(null);
    if (requestedTask.hostId) {
      void refreshGroup().finally(() => { if (current) setLoadedDetailId(id); });
      return () => { current = false; };
    }
    void refreshTasks([id]).catch(cause => { if (current) setError(cause.message); })
      .finally(() => { if (current) setLoadedDetailId(id); });
    return () => { current = false; };
  }, [requestedTask, refreshTasks, refreshGroup, openDetail]);
  const viewId = useId();
  const detailDirtyCallback = useRef(null);
  detailDirtyCallback.current = dirty => { setDetailDirty(dirty); dirtyEditor('task-detail')(dirty); };
  const detailChanged = React.useCallback(dirty => detailDirtyCallback.current?.(dirty), []);
  const reload = async () => { setError(''); await Promise.all([refresh(), refreshGroup()]); };
  const lifecycle = async (row, method, input = {}) => { setBusy(row.id); setError(''); try { const response = await api(method, { taskId: row.id, ...input }); if (method === 'taskResume' && response?.queued === false) throw new Error(`系统状态：原任务暂未恢复（${response.code || 'WAITING'}）`); await refreshTasks([row.id]); } catch (cause) { setError(cause.message); } finally { setBusy(null); } };
  const visibleRows = rows?.filter(row => !row.taskMeta?.deleted && archivedActivityTask(row) === (archiveScope === 'archived'));
  const filteredRows = filterTasks(visibleRows || [], query);
  // Any archivable Task qualifies: archival itself stops running work, so
  // completion is not a precondition.
  const cleanupCandidates = filteredRows.filter(row => !!row.executionSession?.sessionId && !row.cleanup?.id && !row.taskMeta?.archived);
  const selectedRow = rows?.find(row => row.id === selectedId && !row.taskMeta?.deleted);
  const [groupDetail, setGroupDetail] = useState(null), [detailRetry, setDetailRetry] = useState(0);
  const [conversationTaskId, setConversationTaskId] = useState(null);
  const [changeGroupTask, setChangeGroupTask] = useState(false);
  const showConversation = selectedRow && conversationTaskId === selectedId;
  const groupHostId = selectedRow?.groupHost?.id, groupTaskId = selectedRow?.taskId;
  const groupTaskUpdatedAt = groupTaskId ? selectedRow.updatedAt : undefined;
  const groupHostUnavailable = !!selectedRow?.groupHost?.error;
  const selectedGroupDetail = groupDetail?.hostId === groupHostId && groupDetail?.taskId === groupTaskId ? groupDetail : null;
  useEffect(() => setConversationTaskId(null), [selectedId]);
  useEffect(() => {
    setGroupDetail(null);
    setChangeGroupTask(false);
  }, [groupHostId, groupTaskId]);
  useEffect(() => {
    if (!groupHostId || !groupTaskId) return;
    const controller = new AbortController();
    api('groupTaskDetail', { hostId: groupHostId, taskId: groupTaskId }, controller.signal)
      .then(({ task }) => { if (!controller.signal.aborted) setGroupDetail({ hostId: groupHostId, taskId: groupTaskId, task }); })
      .catch(cause => { if (!controller.signal.aborted) setGroupDetail({ hostId: groupHostId, taskId: groupTaskId, error: cause.message }); });
    return () => controller.abort();
  }, [api, groupHostId, groupTaskId, groupTaskUpdatedAt, groupHostUnavailable, detailRetry]);
  const switchArchiveScope = value => {
    setError(''); setArchiveScope(value);
  };
  const openChange = id => { setDetailTab('requirements'); setChangeId(id); };
  const controlGroupTask = async command => {
    if (busy !== null || !selectedGroupDetail?.task) return;
    if (command === 'stop' && !await confirm({ title: '停止这张工单？', description: '会向执行设备发送停止请求。', confirmLabel: '停止', destructive: true })) return;
    setBusy(selectedId);
    setError('');
    try {
      const result = await api('groupTaskControl', { hostId: groupHostId, taskId: groupTaskId, command });
      if (result?.queued === false || result?.status === 'blocked') throw new Error(result.reason || '工单暂未恢复');
      setDetailRetry(count => count + 1);
      await refreshGroup();
    } catch (cause) { setError(cause.message); }
    finally { setBusy(null); }
  };
  const ownedGroupTask = selectedGroupDetail?.task;
  const groupControl = ownedGroupTask?.executionControl;
  const canControlGroupTask = ownedGroupTask && ownedGroupTask.status !== 'completed' && !groupControl?.stopRequested && !groupControl?.stopped;
  const groupExecution = ownedGroupTask?.executionSession;
  const groupChangeApi = (action, change) => {
    if (action !== 'taskChange') throw new Error('无效的工单操作');
    return api('groupTaskControl', { hostId: groupHostId, taskId: groupTaskId, command: 'change', change });
  };
  const openGroupExecution = async () => {
    setBusy(selectedId);
    setError('');
    try {
      await onOpenExecution(groupExecution, { onReturn: () => document.dispatchEvent(new CustomEvent('benchgo:assistant-open-task', {
        detail: { taskId: groupTaskId, hostId: groupHostId },
      })) });
    } catch (cause) { setError(cause.message); }
    finally { setBusy(null); }
  };
  const renderGroupTask = row => <TaskListRow key={row.id} kind="task" row={row} title={row.title} readOnly
    summary={<><span className="ba-task-state" data-state={row.status}>{taskLabels[row.status]}</span>
      <span className="ba-task-summary">{row.groupHost.name}{row.targetDeviceName && ` → ${row.targetDeviceName}`}</span>
      {row.groupHost.error && row.groupHost.observedAt && <time className="ba-task-updated" dateTime={row.groupHost.observedAt}>最近同步 {new Date(row.groupHost.observedAt).toLocaleString('zh-CN')}</time>}</>}
    onOpen={() => openDetail(row.id)} />;
  const renderTask = (row, detailOnly = false) => {
      const { result, delivery, safetyWait } = taskSnapshot(row);
      const resultText = result?.summary || result?.delivery?.text;
      const execution = row.executionSession;
      const remoteResult = detailOnly && result && execution?.remote === true;
      const deliverables = remoteResult && extractReplyDeliverables(resultText);
      const openResultFile = remoteResult && execution.runId === result.runId && execution.sessionId === result.sessionId
        && execution.available && !execution.nativeWorker
        ? (path, { line } = {}) => openRemoteExecutionFile(execution, path, { line,
          onReturn: () => document.dispatchEvent(new CustomEvent('benchgo:assistant-open-task', { detail: row.id })) })
        : undefined;
      const activity = activityTask(row, 'task'), status = activity.status;
      const waiting = taskWaiting(row);
      const deliveryLabel = delivery?.receipt?.status === 'suppressed' ? '回复已取消' : delivery?.state === 'sent' ? '已送达'
        : delivery?.state === 'uncertain' ? '发送待核实' : delivery?.payload?.replyState === 'pending' ? '待生成回复' : '待送达';
      const stateLabel = status === 'completed' ? `执行完成${delivery ? ` · ${deliveryLabel}` : ''}` : waiting?.label || taskLabels[status] || '等待';
      const control = row.executionControl || {};
      const uncertain = row.assignments?.some(item => assignmentExecutionUncertain(item));
      const changeBlocked = safetyWait || control.pauseRequested || control.stopRequested || uncertain;
      const changeLabel = row.status === 'completed' || control.stopped ? '创建关联调整任务' : '修订要求';
      const recovery = continuationRecovery(row);
      const title = normalizeTaskTitle(row.taskMeta?.title || row.title, row.target);
      const summary = waiting?.reason || activity.progressSummary || activity.detail || activity.phase;
      const detailSummary = visibleExecutionActivity(summary);
      const updatedLabel = row.updatedAt ? new Date(row.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      const actions = [];
      if (row.status !== 'completed' && !control.stopped) {
        if (recovery) actions.push({ icon: 'play', label: recovery.label, onClick: () => lifecycle(row, 'taskResume', recovery.input), disabled: busy !== null });
        else if (control.paused && !control.stopRequested && !safetyWait) actions.push({ icon: 'play', label: '继续任务', onClick: () => lifecycle(row, 'taskResume'), disabled: busy !== null });
      } else actions.push({ icon: 'refresh', label: '创建关联调整任务', onClick: () => openDetail(row.id, true), disabled: busy !== null });
      return <React.Fragment key={row.id}>{!detailOnly && <TaskListRow api={api} kind="task" row={row} title={title} summary={<><span className="ba-task-state" data-state={status}>{stateLabel}</span><Tooltip label={summary} onlyWhenClipped><span className="ba-task-summary" tabIndex={0}>{summary}</span></Tooltip>{updatedLabel && <time className="ba-task-updated" dateTime={row.updatedAt}>更新 {updatedLabel}</time>}{row.cleanup?.archivedAt && <time className="ba-task-updated" dateTime={row.cleanup.archivedAt}>归档整理于 {new Date(row.cleanup.archivedAt).toLocaleString('zh-CN')}</time>}</>} onChanged={() => refreshTasks([row.id])} onOpen={() => openDetail(row.id)} onArchive={busy === null && !listDirty ? archiveTask : undefined} onRestore={() => openCleanup('restore', [row.id])} actions={actions} onDirtyChange={dirtyEditor(`rename:${row.id}`)} />}
      {detailOnly && <TaskDetail inline open title={<TaskStatusTitle title={title} status={status} label={stateLabel} />} headerActions={<><div className="ba-task-detail-tabs"><SegmentedControl options={detailTabs} value={detailTab} onChange={setDetailTab} label="任务详情内容" tabIdPrefix={detailTabsId} /></div><TaskIconButton icon={row.status === 'completed' || control.stopped ? 'refresh' : 'edit'} label={changeLabel} tooltip={changeBlocked ? '执行尚未结束或已中断，已有记录保留。' : changeLabel} disabled={changeBlocked || detailDirty || busy !== null} onClick={() => openChange(row.id)} />{!row.cleanup?.id && <TaskIconButton icon="archive" label="归档" disabled={detailDirty || busy !== null} onClick={() => archiveTask(row)} />}</>} dirty={detailDirty} onClose={closeDetail} footer={row.executionSession?.available && <div className="ba-row-actions">
        {row.executionSession?.available && <TaskIconButton icon="external" label={busy === `execution:${row.id}` ? '正在打开会话…' : '查看执行会话'} disabled={!onOpenExecution || busy !== null} onClick={async event => {
          event.currentTarget.closest('.ba-task-inline')?.focus({ preventScroll: true });
          setBusy(`execution:${row.id}`); setError('');
          try { await onOpenExecution(row.executionSession); } catch (cause) { setError(`执行会话暂时无法打开：${cause.message || cause}`); }
          finally { setBusy(null); }
        }} />}
      </div>}>
        {row.mandate?.source?.sessionId && <Button variant="ghost" type="button" disabled={detailDirty} onClick={() => setConversationTaskId(row.id)}>原对话</Button>}
        {error && <p role="alert">{error}</p>}
        {row.cleanup?.id && <section className="ba-cleanup-record" aria-label="归档记录"><div><strong>已归档整理</strong>{row.cleanup.archivedAt && <time dateTime={row.cleanup.archivedAt}>{new Date(row.cleanup.archivedAt).toLocaleString('zh-CN')}</time>}<p className="ba-note">成果与执行记录仍保留。恢复展示不会重新执行任务。</p></div><Button variant="outline" disabled={detailDirty || busy !== null} onClick={() => openCleanup('restore', [row.id])}>恢复展示</Button></section>}
        <TaskWaiting singleLine key={`${row.id}:${row.instructionRevision}:${row.resultVersion}`} api={api} task={row} onRefresh={() => refreshTasks([row.id])} onOpenResources={() => openChange(row.id)} showQuestion={false} />
        {!!row.attentions?.length && !safetyWait && !uncertain && <section className="ba-stack" aria-label="待处理交互">{row.attentions.map(attention => <TaskAttention key={`${attention.id}:${row.instructionRevision}`} api={api} task={row} attention={attention} onAnswered={() => refreshTasks([row.id])} />)}</section>}
        <section id={`${detailTabsId}-panel-execution`} role="tabpanel" aria-labelledby={`${detailTabsId}-execution`} hidden={detailTab !== 'execution'} tabIndex={0} className="ba-task-detail-panel">
          {!result && !waiting && detailSummary && !activity.execution?.worker && !activity.execution?.summary?.text && <section className="ba-task-result-summary"><h3>当前进展</h3><p>{detailSummary}</p></section>}
          <TaskExecution key={row.id} execution={activity.execution} executionSession={row.executionSession} taskStatus={status} executionControl={row.executionControl} stale={!!error} sessionAvailable={row.executionSession?.available} />
        </section>
        <section id={`${detailTabsId}-panel-requirements`} role="tabpanel" aria-labelledby={`${detailTabsId}-requirements`} hidden={detailTab !== 'requirements'} tabIndex={0} className="ba-task-detail-panel">
          <TaskFacts key={`requirements:${row.id}`} task={row} />
          <TaskChange key={`change:${row.id}`} api={api} task={row} reload={reload} onDirtyChange={detailChanged} startOpen={changeId === row.id} hideTrigger onClose={() => setChangeId(null)} />
        </section>
        <section id={`${detailTabsId}-panel-result`} role="tabpanel" aria-labelledby={`${detailTabsId}-result`} hidden={detailTab !== 'result'} tabIndex={0} className="ba-task-detail-panel">
          {result ? <>
            {(result.instructionRevision ?? 1) !== (row.instructionRevision ?? 1) && <p className="ba-note">这是旧要求的结果，当前版本尚待执行。</p>}
            <TaskDocument title="结果" icon="document" meta={`要求版本 ${result.instructionRevision ?? 1}`}>
              {(!deliverables || deliverables.text) && <TaskMarkdown text={(deliverables ? deliverables.text : resultText) || '当前结果没有文字内容。'} />}
              {deliverables && <ReplyDeliverables images={deliverables.images} files={deliverables.files} onOpenFile={openResultFile} />}
            </TaskDocument>
          </> : <ResourceState title="尚无结果" description="执行结果保存后会显示在这里。" />}
          {delivery?.lastError && <p role="status" className="ba-note">{delivery.lastError}</p>}
        </section>
      </TaskDetail>}</React.Fragment>;

  };
  return <section className="ba-group ba-tasks" aria-label="任务">{confirmation}<style>{taskCss}</style><div ref={listContainer} hidden={!!selectedId || !!cleanup} style={selectedId || cleanup ? { display: 'none' } : undefined} className="ba-task-list-container">
    <TaskViewControls disabled={listDirty || detailDirty} view={view} onViewChange={setView} archiveScope={archiveScope} onArchiveScopeChange={switchArchiveScope} query={query} onQueryChange={setQuery} archiveAction={<TaskIconButton icon="archive" label="归档任务" tooltip={rows === null ? '正在同步可归档任务' : cleanupCandidates.length ? `归档任务 · ${cleanupCandidates.length} 项可归档` : '暂无可归档任务'} disabled={!cleanupCandidates.length || listDirty || detailDirty || busy !== null} onClick={() => openCleanup('archive', cleanupCandidates.map(row => row.id))} />} panelId={`${viewId}-panel`} tabIdPrefix={`${viewId}-tab`}>{onSchedule && <div className="ba-task-actions ba-task-list-actions"><TaskIconButton icon="schedules" label="定时任务" onClick={onSchedule} /></div>}</TaskViewControls>
    {error && (rows === null ? <ResourceState kind="error" title="任务暂时无法读取" description={error} onAction={reload} /> : <div className="ba-task-feedback" role="alert"><UIIcon name="close" size={18} /><span tabIndex={0} aria-label="任务错误详情">任务未能更新：{error}</span><Button variant="ghost" type="button" className="ba-quiet" onClick={reload}>重试读取</Button></div>)}
    {rows === null && !error && <ResourceState kind="loading" title="正在读取任务" description="正在同步执行进展与交付结果。" />}
    {hosts.filter(host => host.error).map(host => <p key={host.id} className="ba-note" role="status">{host.name}：{host.error.message}</p>)}
    {visibleRows?.length === 0 && !error && <ResourceState icon="box" title={archiveScope === 'archived' ? '暂无归档任务' : '暂无任务'} description={archiveScope === 'archived' ? '手动归档的任务保存在这里，成果与执行记录仍可查看。' : '在协作对话中交办任务。完成的任务会保留在当前列表。'} actionLabel={archiveScope === 'archived' ? '查看当前任务' : undefined} onAction={archiveScope === 'archived' ? () => switchArchiveScope('active') : undefined} />}
    {visibleRows?.length > 0 && <div id={`${viewId}-panel`} role="tabpanel" aria-labelledby={`${viewId}-tab-${view}`}>
      {!filteredRows.length ? <ResourceState icon="search" title="没有匹配的任务" description="换个关键词，或清除搜索查看全部任务。" actionLabel="清除搜索" onAction={() => setQuery('')} />
        : view === 'board' ? <TaskBoard rows={filteredRows} renderTask={row => row.groupHost ? renderGroupTask(row) : renderTask(row)} />
        : <div className="ba-task-list">{filteredRows.map(row => row.groupHost ? renderGroupTask(row) : renderTask(row))}</div>}
    </div>}
    </div>
    {cleanup && <TaskCleanup api={api} mode={cleanup.mode} taskIds={cleanup.taskIds} onClose={() => setCleanup(null)} onProgress={refreshTasks} onChanged={async ids => { await refreshTasks(ids); setCleanup(null); }} />}
    {selectedId && !selectedRow && <TaskDetail inline open title="任务详情" onClose={closeDetail}><ResourceState kind={error || (rows !== null && loadedDetailId === selectedId) ? 'error' : 'loading'} title={error ? '任务详情暂时无法读取' : rows !== null && loadedDetailId === selectedId ? '关联任务暂不可用' : '正在读取任务详情'} description={error || (rows !== null && loadedDetailId === selectedId ? '任务可能已移出列表，或尚未同步。' : '正在读取原任务、成果与执行记录。')} onAction={error || loadedDetailId === selectedId ? async () => {
      setError('');
      await (requestedTask?.hostId ? refreshGroup() : refreshTasks([selectedId]));
      setLoadedDetailId(selectedId);
    } : undefined} /></TaskDetail>}
    {selectedRow && !selectedRow.groupHost && !showConversation && renderTask(selectedRow, true)}
    {showConversation && <TaskConversation key={selectedId} api={api} hostId={groupHostId} taskId={groupTaskId}
      sessionId={selectedRow.mandate?.source?.sessionId} onClose={() => setConversationTaskId(null)} />}
    {selectedRow?.groupHost && !showConversation && <TaskDetail inline open dirty={detailDirty} title={<TaskStatusTitle title={selectedRow.title} status={ownedGroupTask?.status || selectedRow.status} label={taskLabels[ownedGroupTask?.status || selectedRow.status]} />} onClose={closeDetail}
      footer={groupExecution?.available && groupExecution.remote && onOpenExecution && <div className="ba-row-actions">
        <TaskIconButton icon="external" label="查看执行会话" disabled={busy !== null || detailDirty} onClick={openGroupExecution} />
      </div>}
      headerActions={<>
        {ownedGroupTask?.mandate?.source?.sessionId && <Button variant="ghost" type="button" disabled={detailDirty} onClick={() => setConversationTaskId(selectedId)}>原对话</Button>}
        {ownedGroupTask && <TaskIconButton icon="edit" label="修改工单要求" disabled={busy !== null || detailDirty}
          onClick={() => setChangeGroupTask(true)} />}
        {canControlGroupTask && <>
          <TaskIconButton icon={groupControl?.paused ? 'play' : 'pause'} label={groupControl?.paused ? '继续任务' : '暂停任务'}
            disabled={busy !== null || groupControl?.pauseRequested} onClick={() => controlGroupTask(groupControl?.paused ? 'resume' : 'pause')} />
          <TaskIconButton icon="stop" label="停止任务" disabled={busy !== null} onClick={() => controlGroupTask('stop')} />
        </>}
      </>}>
      <p className="ba-note">工单来自 {selectedRow.groupHost.name}</p>
      {actionError && <p role="alert">{actionError}</p>}
      {selectedGroupDetail
        ? ownedGroupTask
          ? <><TaskFacts task={ownedGroupTask} />
            {changeGroupTask && <TaskChange api={groupChangeApi} task={ownedGroupTask} startOpen hideTrigger
              onDirtyChange={detailChanged} onClose={() => setChangeGroupTask(false)}
              reload={async () => { setDetailRetry(count => count + 1); await refreshGroup(); }} />}
            <TaskExecution execution={ownedGroupTask.execution} executionSession={ownedGroupTask.executionSession} taskStatus={ownedGroupTask.status} executionControl={groupControl} stale={!!selectedRow.groupHost.error} sessionAvailable={ownedGroupTask.executionSession?.available} />
            {taskSnapshot(ownedGroupTask).result && <TaskDocument title="结果" icon="document"><TaskMarkdown text={taskSnapshot(ownedGroupTask).result.summary || '当前结果没有文字内容。'} /></TaskDocument>}</>
          : <ResourceState kind="error" title="暂时无法读取原工单" description={selectedGroupDetail.error} actionLabel="重试读取" onAction={() => setDetailRetry(count => count + 1)} />
        : <ResourceState kind="loading" title="正在读取原工单" />}
    </TaskDetail>}
  </section>;
}
