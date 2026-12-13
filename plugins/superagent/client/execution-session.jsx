import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../shared/client/ui/button.jsx';
import { CustomSelect } from '../../shared/client/custom-select.jsx';
import { AssistantConversation } from './conversation.jsx';
import { ResourceState } from './resource-state.jsx';
import { executionSessionNavigation } from './execution-session-navigation.mjs';
import { readExecutionResource } from '../../link/client/resource-state.mjs';
export { openExecutionSession } from './execution-session-navigation.mjs';

export function ExecutionSessionPanel(props) {
  const { hostId, executionId, sessionId, authorizationId, taskId, runId, groupHostGeneration } = props.execution;
  if (props.execution.remote) return <RemoteExecutionSession key={JSON.stringify([hostId, executionId, sessionId, authorizationId, taskId, runId, groupHostGeneration])} {...props} />;
  return props.execution.nativeWorker ? <NativeExecutionSession {...props} /> : <OfficialExecutionSession {...props} />;
}

function RemoteExecutionSession({ execution, onClose, onOpenTask }) {
  const [record, setRecord] = useState(null), [older, setOlder] = useState(null);
  const [error, setError] = useState(null), [retry, setRetry] = useState(0), [loadingOlder, setLoadingOlder] = useState(false);
  const read = (signal, before) => readExecutionResource(execution, { before, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  const lifetime = useRef(null);
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    return () => { controller.abort(); lifetime.current = null; };
  }, [execution]);
  useEffect(() => {
    const request = new AbortController();
    let timer;
    const load = async () => {
      try {
        const next = await read(request.signal);
        request.signal.throwIfAborted();
        setRecord(previous => ({ ...next,
          messages: [...new Map([...(previous?.messages || []).filter(message => !message.id.startsWith('live:')), ...next.messages]
            .map(message => [message.id, message])).values()],
          cursor: previous?.cursor ?? next.cursor, hasMore: previous?.hasMore ?? next.hasMore }));
        setError(null);
        if (next.running) timer = setTimeout(load, 2500);
      } catch (reason) {
        if (request.signal.aborted) return;
        if ([401, 403, 404].includes(reason.status)) { setRecord(null); setOlder(null); }
        setError(reason);
      }
    };
    void load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [execution, retry]);
  const returnToTask = () => { onClose(); if (execution.onReturn) execution.onReturn(); else onOpenTask(execution.taskId); };
  const loadOlder = async () => {
    const controller = lifetime.current;
    if (loadingOlder || !controller) return;
    setLoadingOlder(true);
    try {
      const page = await read(controller.signal, older?.cursor ?? record.cursor);
      controller.signal.throwIfAborted();
      setOlder(previous => ({ ...page, messages: [...page.messages, ...(previous?.messages || [])] }));
      setError(null);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if ([401, 403, 404].includes(reason.status)) { setRecord(null); setOlder(null); }
      setError(reason);
    }
    finally { if (!controller.signal.aborted) setLoadingOlder(false); }
  };
  const device = execution.deviceName || execution.deviceId;
  const messages = [...new Map([...(older?.messages || []), ...(record?.messages || [])].map(message => [message.id, message])).values()];
  return <section className="ba-execution-session" aria-label="远端执行会话">
    <header className="ba-execution-heading"><div><h2>{execution.title || '执行会话'}</h2><p>{device} · 只读</p></div><Button variant="ghost" type="button" onClick={returnToTask}>返回原工单</Button></header>
    {error && <ResourceState kind="error" title={`无法读取 ${device} 的执行会话`} description={error.message} actionLabel="重试" onAction={() => setRetry(value => value + 1)} />}
    {!error && !record && <ResourceState kind="loading" title={`正在读取 ${device} 的执行会话`} />}
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
      {(older?.hasMore ?? record?.hasMore) && <Button variant="ghost" type="button" disabled={loadingOlder} onClick={() => void loadOlder()}>加载更早记录</Button>}
      {record?.truncated && <p className="ba-execution-note" role="status">目标设备仅保留了部分执行记录。</p>}
      {messages.map(message => <div className="ba-execution-note" key={message.id}>
        <strong>{({ user: '指令', assistant: 'Worker', tool: '工具结果' })[message.role] || '执行记录'}</strong>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.text}</p>
      </div>)}
      {record && !error && !messages.length && <ResourceState title="暂未收到执行输出" description="可以返回原工单查看派发与执行状态。" />}
    </div>
  </section>;
}

function NativeExecutionSession({ execution, api, onClose, onOpenTask }) {
  const [record, setRecord] = useState(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let cursor = 0, timer;
    setRecord(null); setError('');
    async function load() {
      try {
        const next = await api('nativeWorkerSession', { taskId: execution.taskId, sessionId: execution.sessionId, after: cursor }, controller.signal);
        controller.signal.throwIfAborted();
        const more = next.cursor > cursor;
        cursor = next.cursor;
        setRecord(previous => ({ status: next.status, truncated: !!(next.truncated || previous?.truncated),
          text: ((previous?.text || '') + next.events.map(event => event.text).join('')).slice(-40_000),
          summary: next.status === 'completed' ? next.summary : undefined }));
        setError('');
        if (more || ['running', 'waiting', 'connecting'].includes(next.status)) timer = setTimeout(load, more ? 0 : 2500);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause.message || '请稍后重试');
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, execution.taskId, execution.sessionId, retry]);
  return <section className="ba-execution-session" aria-label="外部执行会话">
    <header className="ba-execution-heading"><Button variant="ghost" type="button" onClick={onClose}>返回</Button><div><h2>{execution.title || '执行会话'}</h2><p>{execution.remote ? execution.deviceName + ' · 只读' : '任务执行记录'}</p></div><Button variant="ghost" type="button" onClick={() => onOpenTask(execution.taskId)}>原任务</Button></header>
    {error && <ResourceState kind="error" title="无法读取执行记录" description={error} actionLabel="重试" onAction={() => setRetry(value => value + 1)} />}
    {!error && !record && <ResourceState kind="loading" title="正在读取执行记录" />}
    {record?.truncated && <p className="ba-execution-note" role="status">仅显示仍可读取的执行输出。</p>}
    {(record?.summary || record?.text) && <p className="ba-execution-note" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.summary || record.text}</p>}
    {record && !error && !record.text && !record.summary && <ResourceState kind="empty" title="暂无执行输出" description="可从原任务查看当前执行状态。" actionLabel="查看原任务" onAction={() => onOpenTask(execution.taskId)} />}
  </section>;
}

function OfficialExecutionSession({ ctx, execution, api, SessionProvider, renderSlot, onClose, onOpenTask }) {
  const [catalog, setCatalog] = useState(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    let disposed = false, timer, controller;
    const load = async () => {
      controller = new AbortController();
      try {
        const value = await api('executionSessions', { taskId: execution.taskId }, controller.signal);
        if (!disposed) { setCatalog(value.sessions || []); setError(''); }
      } catch (cause) { if (!disposed && !controller.signal.aborted) setError(cause.message || '请稍后重试'); }
      finally { if (!disposed) timer = setTimeout(() => { if (!document.hidden) void load(); else timer = setTimeout(load, 2500); }, 2500); }
    };
    setError(''); void load();
    return () => { disposed = true; controller?.abort(); clearTimeout(timer); };
  }, [api, execution.taskId, retry]);
  const entries = catalog?.filter(row => row.remote !== true && execution.remote !== true && row.taskId === execution.taskId) || [];
  const current = entries.find(row => row.sessionId === execution.sessionId);
  const reason = error ? '执行状态暂未刷新，请重试后继续。' : current?.reason || '此执行会话仅供查看。需要继续工作时，请在原任务调整要求。';
  const canPrompt = !error && current?.promptable === true;
  useLayoutEffect(() => {
    const blocks = ctx.conversation?.blocks;
    if (!blocks || canPrompt || execution.remote === true) return;
    const previous = blocks.storeFor(execution.sessionId).getSnapshot(), block = { reason };
    blocks.set(execution.sessionId, block);
    return () => { if (blocks.storeFor(execution.sessionId).getSnapshot() === block) blocks.set(execution.sessionId, previous); };
  }, [ctx, execution.sessionId, canPrompt, reason]);
  const options = entries.map((row, index) => ({ value: row.sessionId, label: `${row.role === 'child-worker' ? '子 Worker' : 'Worker'} · ${row.title || row.sessionId}${row.runId ? ' · ' + (index + 1) : ''}` }));
  return <section className="ba-execution-session" aria-label="执行会话">
    <header className="ba-execution-heading"><Button variant="ghost" type="button" onClick={onClose}>返回</Button><div><h2>{execution.title || '执行会话'}</h2><p>任务执行记录</p></div><Button variant="ghost" type="button" disabled={!execution.taskId} onClick={() => onOpenTask(execution.taskId)}>原任务</Button></header>
    {catalog && entries.length > 1 && <div className="ba-execution-switch"><CustomSelect aria-label="切换执行会话" value={execution.sessionId} options={options} onChange={id => executionSessionNavigation.select(entries.find(row => row.sessionId === id))} /></div>}
    {!catalog ? <ResourceState kind={error ? 'error' : 'loading'} title={error ? '无法读取执行会话' : '正在读取执行会话'} description={error || undefined} actionLabel="重试" onAction={error ? () => setRetry(value => value + 1) : undefined} /> : <>
      {error && <div className="ba-error" role="alert"><span>执行状态刷新失败：{error}</span><Button variant="ghost" type="button" onClick={() => setRetry(value => value + 1)}>重试</Button></div>}
      {!current ? <ResourceState kind="empty" title="执行会话暂不可用" description="未找到这次执行记录，请返回原任务查看当前执行。" actionLabel="查看原任务" onAction={() => onOpenTask(execution.taskId)} /> : <>
        {!canPrompt && <p className="ba-execution-note" role="status">{reason}</p>}
        <AssistantConversation execution ctx={ctx} sessionId={execution.sessionId} SessionProvider={SessionProvider} renderSlot={renderSlot} />
      </>}
    </>}
  </section>;
}
