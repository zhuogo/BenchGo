import { useConfirmation } from '../../shared/client/ui/confirmation.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../../shared/client/ui/button.jsx';
import { Dialog, DialogContent, DialogTitle } from '../../shared/client/ui/dialog.jsx';
import { LoadingText } from '../../shared/client/ui/loading.jsx';
import { UIIcon } from '../../base/client/iconsax.jsx';
import css from './task-list.css';
import { Tooltip } from '../../shared/client/ui/tooltip.jsx';
import { normalizeTaskTitle, TASK_TITLE_MAX_CHARS } from '../src/task-title.mjs';
import { taskLabels } from './task-state.mjs';
import { activeActivityStates } from './activity-data.mjs';
import { Disclosure } from '../../shared/client/ui/collapsible.jsx';
import { TaskMarkdown } from './task-document.jsx';

export function TaskStatusGlyph({ status }) {
  if (status === 'completed') return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11" /></svg>;
  if (['failed', 'blocked', 'uncertain'].includes(status)) return <span className="ba-board-glyph-text" aria-hidden="true">!</span>;
  if (status === 'waiting') return <span className="ba-board-glyph-text" aria-hidden="true">?</span>;
  if (status === 'cancelling') return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>;
  if (['paused', 'pausing'].includes(status)) return <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>;
  if (activeActivityStates(status)) return <span className="ba-board-pulse" aria-hidden="true" />;
  return <span className="ba-board-dot" aria-hidden="true" />;
}

export function TaskStatusTitle({ title, status, label }) {
  return <span className="ba-activity-detail-title"><Tooltip label={label}><span className="ba-activity-detail-status" data-status={status} role="img" aria-label={label} tabIndex={0}><TaskStatusGlyph status={status} /></span></Tooltip><span>{title}</span></span>;
}

export function TaskIconButton({ label, tooltip = label, icon, spinning = false, ...props }) {
  const paths = {
    play: <path d="m8 5 11 7-11 7Z" />,
    pause: <path d="M9 5v14m6-14v14" />,
    stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  };
  return <Tooltip label={tooltip}><Button variant="ghost" size="icon" type="button" className="ba-task-icon" aria-label={label} aria-busy={spinning || undefined} {...props}>{spinning ? <span aria-hidden="true"><LoadingText label="…" /></span> : paths[icon] ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">{paths[icon]}</svg> : <UIIcon name={icon} size={18} />}</Button></Tooltip>;
}

export function TaskDetail({ open, title, onClose, dirty = false, children, footer, headerActions, inline = false, backLabel = '返回列表' }) {
  const [confirm, confirmation] = useConfirmation();
  const opener = useRef(null);
  const container = useRef(null);
  useEffect(() => { if (inline && open) { opener.current = document.activeElement; container.current?.focus(); } }, [inline, open]);
  const close = async () => { if (!dirty || await confirm({ title: '放弃未保存的修改？', description: '关闭后，此处尚未保存的修改将丢失。', confirmLabel: '放弃并关闭', cancelLabel: '继续编辑', destructive: true })) onClose(); };
  if (inline) return open ? <>{confirmation}<style>{css}</style><section className="ba-task-inline" ref={container} tabIndex={-1} aria-label="任务详情" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); void close(); } }}><header className="ba-task-inline-head"><TaskIconButton icon="chevronLeft" label={backLabel} onClick={close} /><h2>{title}</h2>{headerActions && <div className="ba-task-inline-actions">{headerActions}</div>}</header><div className="ba-root ba-task-dialog-body">{children}</div>{footer && <footer className="ba-root ba-task-dialog-footer">{footer}</footer>}</section></> : null;
  return <><Dialog open={open} onOpenChange={value => { if (!value) close(); }}><style>{css}</style><DialogContent className="ba-task-dialog" aria-describedby={undefined} onOpenAutoFocus={() => { opener.current = document.activeElement; }} onCloseAutoFocus={event => { if (opener.current?.isConnected) { event.preventDefault(); opener.current.focus(); } }}><DialogTitle>{typeof title === 'string' ? <Tooltip label={title} onlyWhenClipped><span className="ba-task-dialog-title-text" tabIndex={0}>{title}</span></Tooltip> : title}</DialogTitle><div className="ba-root ba-task-dialog-body">{children}</div>{footer && <footer className="ba-root ba-task-dialog-footer">{footer}</footer>}</DialogContent></Dialog>{confirmation}</>;
}

export function TaskFacts({ task }) {
  const begin = Date.parse(task.createdAt), end = Date.parse(task.closedAt || task.completedAt || task.execution?.updatedAt || task.updatedAt);
  const elapsed = Number.isFinite(begin) && Number.isFinite(end) && end >= begin ? Math.floor((end - begin) / 60000) : null;
  const currentRevision = task.instructionRevision ?? 1;
  const versions = [...new Map((task.revisions || []).filter(row => row.instructionRevision < currentRevision).map(row => [row.instructionRevision, row])).values()]
    .sort((a, b) => b.instructionRevision - a.instructionRevision);
  versions.unshift({ ...task.revisions?.find(row => row.instructionRevision === currentRevision), instructionRevision: currentRevision, target: task.target, acceptance: task.acceptance });
  return <section className="ba-task-instructions" aria-label="任务要求">{versions.map(row => <Disclosure key={row.instructionRevision} className="ba-task-document ba-task-requirement" defaultOpen={row.instructionRevision === currentRevision} title={<span className="ba-task-requirement-title"><UIIcon name="edit" size={18} /><span>要求版本 {row.instructionRevision}</span>{row.instructionRevision === currentRevision && <span className="ba-task-version">当前</span>}</span>}>
    <TaskMarkdown text={row.target || '原始要求未记录'} />
    {row.acceptance && <section className="ba-task-document-section"><h3>验收条件</h3><TaskMarkdown text={row.acceptance} /></section>}
    {row.reason && <section className="ba-task-document-section"><h3>变更原因</h3><TaskMarkdown text={row.reason} /></section>}
    {row.createdAt && <time className="ba-note" dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString('zh-CN')}</time>}
  </Disclosure>)}<span className="ba-note">截至最近记录 · {elapsed === null ? '耗时未知' : elapsed < 1 ? '不到 1 分钟' : elapsed < 60 ? `${elapsed} 分钟` : `${Math.floor(elapsed / 60)} 小时 ${elapsed % 60} 分钟`}</span></section>;
}

export function TaskListRow({ api, kind, row, title: inputTitle, summary, completed = false, completionLocked = false, onChanged, onOpen, onArchive, onRestore, actions = [], onDirtyChange, readOnly = false }) {
  const [confirm, confirmation] = useConfirmation();
  const title = kind === 'task' ? normalizeTaskTitle(inputTitle, row.target) : inputTitle;
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [editing, setEditing] = useState(false), [draft, setDraft] = useState(title);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const checked = kind === 'task' ? row.status === 'completed' : row.taskMeta?.completed || completed;
  const pending = row.taskCanOrganize === false;
  const cleanup = !!(row.cleanup?.id || row.taskMeta?.archived);
  // Archiving stops and hides the Task in one official action, so a running
  // execution no longer blocks it. Only a Task with no session cannot be filed.
  const archiveDisabled = kind === 'task' && !cleanup && !row.executionSession?.sessionId;
  const change = async (operation, extra = {}) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await api('taskUpdate', { kind, id: row.id, operation, version: row.taskMeta?.version ?? 0, ...extra }); setEditing(false); onDirtyChange?.(false); await onChanged?.(); }
    catch (cause) { setError(cause.message || '操作失败，请重试'); }
    finally { setBusy(false); }
  };
  const remove = async () => { if (await confirm({ title: `删除“${title}”？`, description: '该条目将从任务列表移除，执行记录仍会保留。', confirmLabel: '删除', destructive: true })) void change('delete'); };
  const rename = () => { if (draft.trim()) return change('rename', { title: kind === 'task' ? normalizeTaskTitle(draft) : draft.trim() }); };
  return <article className={`ba-task-list-row${checked && kind !== 'task' ? ' is-complete' : ''}`}>{confirmation}<style>{css}</style>
    {kind === 'task' ? <span className="ba-task-check ba-activity-detail-status" data-status={row.status} role="img" aria-label={row.stateLabel || taskLabels[row.status] || '等待'}><TaskStatusGlyph status={row.status} /></span> : <Tooltip label={pending ? '请先停止任务，等待执行结束' : completionLocked ? '目标已完成' : checked ? '取消完成标记' : '标记已完成'}><label className="ba-task-check" tabIndex={pending || completionLocked ? 0 : undefined}><input type="checkbox" checked={!!checked} disabled={busy || completionLocked || pending} aria-label={`${completionLocked ? '已完成' : checked ? '取消完成' : '标记完成'}：${title}`} onChange={() => change(checked ? 'reopen' : 'complete')} /></label></Tooltip>}
    <div className="ba-task-list-content">{editing ? <form className="ba-task-rename" onSubmit={event => { event.preventDefault(); void rename(); }}><input autoFocus aria-label="任务名称" maxLength={kind === 'task' ? undefined : 200} value={draft} disabled={busy} onChange={event => { setDraft(kind === 'task' ? Array.from(event.target.value).slice(0, TASK_TITLE_MAX_CHARS).join('') : event.target.value); onDirtyChange?.(true); }} /><TaskIconButton icon="check" label="保存名称" disabled={busy || !draft.trim()} onClick={rename} /><TaskIconButton icon="close" label="取消重命名" disabled={busy} onClick={() => { setEditing(false); onDirtyChange?.(false); }} /></form> : <button type="button" className="ba-task-open" onClick={onOpen}><strong>{title}</strong>{summary && <span>{summary}</span>}</button>}{error && <p role="alert" className="ba-task-list-error">{error}</p>}</div>
    {!readOnly && <div className="ba-task-row-actions">{actions.map(action => <TaskIconButton key={action.label} {...action} disabled={busy || action.disabled} />)}<TaskIconButton icon="edit" label="重命名" disabled={busy || editing} onClick={() => { setDraft(title); setEditing(true); onDirtyChange?.(true); }} />{kind === 'task' ? <TaskIconButton icon={cleanup ? 'refresh' : 'archive'} label={cleanup ? '恢复展示' : archiveDisabled ? '任务还没有执行会话' : '归档'} disabled={busy || editing || archiveDisabled || !(cleanup ? onRestore : onArchive)} onClick={() => (cleanup ? onRestore : onArchive)?.(row)} /> : <TaskIconButton icon="trash" label={pending ? '请先停止任务，等待执行结束' : '删除'} disabled={busy || pending} onClick={remove} />}</div>}
  </article>;
}
