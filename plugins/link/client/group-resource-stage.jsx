import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../shared/client/ui/button.jsx';
import { Loading } from '../../shared/client/ui/loading.jsx';
import { callGroupResource, deviceRequest, resourceRequestId } from './resource-state.mjs';
import { ServerTerminal } from './server-terminal.jsx';

const request = (device, command, signal) => callGroupResource(device, command,
  signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000));

function GroupFileEditor({ device, resource, onClose }) {
  const [snapshot, setSnapshot] = useState(null), [draft, setDraft] = useState('');
  const [error, setError] = useState(''), [saving, setSaving] = useState(false), [saved, setSaved] = useState(false);
  const lifetime = useRef(null);
  const id = resource.resourceId;
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void request(device, { action: 'openFileText', id, path: resource.file.path }, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setSnapshot(value);
      setDraft(value.text);
    }, cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [device, id, resource.file.path]);
  const save = async event => {
    event.preventDefault();
    if (saving || !snapshot || draft === snapshot.text) return;
    const { signal } = lifetime.current;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const { version } = await request(device, { action: 'saveFileText', id, path: snapshot.path, version: snapshot.version, text: draft }, signal);
      if (signal.aborted) return;
      setSnapshot({ ...snapshot, version, text: draft, mixedNewlines: false });
      setSaved(true);
    } catch (cause) { if (!signal.aborted) setError(cause.message); }
    finally { if (!signal.aborted) setSaving(false); }
  };
  return <form className="cmd-group-resource-editor" onSubmit={save}>
    {error && <p role="alert">{error}</p>}
    {!snapshot && !error && <Loading compact label="正在打开编辑器…" />}
    {snapshot && <>
      <textarea aria-label="目标文件内容" spellCheck={false} value={draft} onChange={event => { setDraft(event.target.value); setSaved(false); }} readOnly={saving} />
      {snapshot.mixedNewlines && <p>此文件混用换行格式，保存修改时会统一为 LF。</p>}
    </>}
    <div className="cmd-group-resource-actions">
      {snapshot && <Button type="submit" disabled={saving || draft === snapshot.text}>{saving ? '正在保存…' : '保存到目标设备'}</Button>}
      <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>{snapshot && draft !== snapshot.text ? '放弃编辑' : '关闭编辑器'}</Button>
      {saved && <span role="status">已保存</span>}
    </div>
  </form>;
}

function GroupResourceFile({ device, resource }) {
  const [offset, setOffset] = useState(resource.file.line ?? 1);
  const [page, setPage] = useState(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { path } = resource.file;
    setPage(null); setError('');
    void (async () => {
      if (!resource.ownerTask) return request(device, { action: 'file', id: resource.resourceId, path, offset }, controller.signal);
      const result = await deviceRequest('executionSession', { ...resource.ownerTask, hostId: device.hostId,
        deviceId: resource.ownerTask.deviceId ?? device.id, authorizationId: resource.ownerTask.authorizationId ?? device.authorizationId,
        sessionId: resource.resourceId, native: false, file: { path, offset } }, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (result.hostId !== device.hostId || result.sessionId !== resource.resourceId || !result.file)
        throw Error('文件所属的执行会话已变化');
      return result.file;
    })().then(value => { if (!controller.signal.aborted) setPage(value); }, cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [device, resource, offset, retry]);
  return <div className="cmd-group-resource-body">
    <p title={resource.file.path}>{resource.file.path}</p>
    {editing ? <GroupFileEditor device={device} resource={resource} onClose={() => { setEditing(false); setRetry(value => value + 1); }} /> : <>
      {error && <p role="alert">{error} <Button variant="ghost" onClick={() => setRetry(value => value + 1)}>重试</Button></p>}
      {!page && !error && <Loading compact label="正在读取文件…" />}
      {page && <>
        {page.lines ? <pre className="cmd-group-resource-file">{page.text.split('\n').map((line, index) => <code key={index} data-target-line={offset + index === resource.file.line ? '' : undefined}><span>{offset + index}</span>{line || ' '}</code>)}</pre> : <p>该行没有文件内容</p>}
        <div className="cmd-group-resource-actions">
          {offset > 1 && <Button variant="ghost" onClick={() => setOffset(value => Math.max(1, value - 80))}>上一页</Button>}
          {!page.eof && page.lines > 0 && <Button variant="ghost" onClick={() => setOffset(value => value + page.lines)}>下一页</Button>}
          {!resource.ownerTask && <Button variant="ghost" onClick={() => setEditing(true)}>编辑文件</Button>}
        </div>
      </>}
    </>}
  </div>;
}

function GroupSessionFiles({ device, session, onClose }) {
  const [path, setPath] = useState('.'), [listing, setListing] = useState(null), [error, setError] = useState('');
  const [file, setFile] = useState(null), [retry, setRetry] = useState(0);
  const id = session.resourceId ?? session.id;
  useEffect(() => {
    const controller = new AbortController();
    setListing(null); setError('');
    void request(device, { action: 'files', id, path }, controller.signal).then(
      value => { if (!controller.signal.aborted) setListing(value); },
      cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [device, id, path, retry]);
  const open = name => listing.path ? listing.path + '/' + name : name;
  return <section className="cmd-group-resource-files" aria-label="目标项目文件">
    <div className="cmd-group-resource-actions">
      <Button variant="ghost" onClick={onClose}>关闭文件</Button>
      {file ? <Button variant="ghost" onClick={() => setFile(null)}>返回目录</Button> : path !== '.' && <Button variant="ghost" onClick={() => setPath(path.split('/').slice(0, -1).join('/') || '.')}>上一级</Button>}
    </div>
    {file ? <GroupResourceFile key={file.path} device={device} resource={file} /> : <>
      <p>{path === '.' ? '项目根目录' : path}</p>
      {error && <p role="alert">{error} <Button variant="ghost" onClick={() => setRetry(value => value + 1)}>重试</Button></p>}
      {!listing && !error && <Loading compact label="正在读取项目文件…" />}
      {listing?.entries.filter(entry => entry.type !== 'other').map(entry => <Button key={entry.name} variant="ghost" onClick={() => {
        const path = open(entry.name);
        if (entry.type === 'directory') setPath(path);
        else setFile({ resourceId: id, file: { path } });
      }}>{entry.name}{entry.type === 'directory' ? '/' : ''}</Button>)}
      {listing?.truncated && <p>目标设备限制了此目录的返回条目</p>}
    </>}
  </section>;
}

function GroupSessionInteraction({ interaction, onRespond, busy }) {
  if (interaction.kind === 'permission') return <div className="cmd-group-resource-actions">
    <span>{interaction.title}</span>
    <Button disabled={busy} onClick={() => onRespond({ allow: true })}>允许一次</Button>
    <Button disabled={busy} variant="ghost" onClick={() => onRespond({ allow: false })}>拒绝</Button>
  </div>;
  if (!interaction.questions?.length) return <p>{interaction.title}</p>;
  return <form onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onRespond({ answers: interaction.questions.map(question => {
      const choices = fields.getAll('option:' + question.id), custom = fields.get('custom:' + question.id)?.trim();
      return { id: question.id, selected: choices, ...(custom && { custom }) };
    }) });
  }}>
    {interaction.questions.map(question => <fieldset key={question.id}>
      <legend>{question.question ?? question.header}</legend>
      {question.options?.map(option => <label key={option.label}><input type={question.multiSelect ? 'checkbox' : 'radio'} name={'option:' + question.id} value={option.label} /> {option.label}</label>)}
      <input aria-label={(question.question ?? question.header ?? '问题') + ' 自定义回答'} name={'custom:' + question.id} />
    </fieldset>)}
    <Button type="submit" disabled={busy}>提交回答</Button>
  </form>;
}

const terminalActions = {
  serverTerminal: 'terminalOpen', serverTerminalRead: 'terminalRead', serverTerminalWrite: 'terminalWrite',
  serverTerminalResize: 'terminalResize', serverTerminalClose: 'terminalClose',
};

function GroupProjectTerminal({ device, sessionId }) {
  const runtime = useMemo(() => ({
    call(action, { id: terminalId, data, offset, cols, rows }) {
      return request(device, { action: terminalActions[action], id: sessionId, terminalId, data, offset, cols, rows });
    },
  }), [device, sessionId]);
  return <ServerTerminal runtime={runtime} device={device} allowResize connectingLabel="正在打开目标项目终端…" />;
}

function GroupProjectGit({ device, sessionId }) {
  const [repository, setRepository] = useState(), [status, setStatus] = useState(null);
  const [selection, setSelection] = useState(null), [diff, setDiff] = useState(null);
  const [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setStatus(null);
    void request(device, { action: 'gitStatus', id: sessionId, repository }, controller.signal).then(
      value => { if (!controller.signal.aborted) setStatus(value); },
      cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [device, sessionId, repository, retry]);
  useEffect(() => {
    if (!selection || !status?.root) return;
    const controller = new AbortController();
    setError(''); setDiff(null);
    void request(device, { action: 'gitDiff', id: sessionId, repository: status.root, ...selection }, controller.signal).then(
      value => { if (!controller.signal.aborted) setDiff(value.diff); },
      cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [device, sessionId, status, selection]);
  const refresh = () => { setSelection(null); setRetry(value => value + 1); };
  return <section className="cmd-group-resource-files" aria-label="目标项目 Git">
    <div className="cmd-group-resource-actions">
      {status?.repositories.length > 1 && <label>仓库 <select value={status.root} onChange={event => {
        setSelection(null); setRepository(event.target.value);
      }}>{status.repositories.map(root => <option key={root} value={root}>{root}</option>)}</select></label>}
      {status?.branch && <span>{status.branch}</span>}
      <Button variant="ghost" onClick={refresh}>刷新 Git</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!status && !error && <Loading compact label="正在读取目标项目的 Git 状态…" />}
    {status && <>
      {!status.isRepo && <p>此会话的工作目录下没有 Git 仓库</p>}
      {status.isRepo && !status.entries.length && <p>没有变更</p>}
      {status.entries.map(({ path, xy }) => <div key={path} className="cmd-group-resource-actions">
        <span>{xy} {path}</span>
        {xy === '??' ? <span>未跟踪</span> : <>
          {xy[0] !== '.' && <Button variant="ghost" aria-pressed={selection?.path === path && selection.staged} onClick={() => setSelection({ path, staged: true })}>已暂存差异</Button>}
          {xy[1] !== '.' && <Button variant="ghost" aria-pressed={selection?.path === path && !selection.staged} onClick={() => setSelection({ path, staged: false })}>未暂存差异</Button>}
        </>}
      </div>)}
      {status.truncated && <p>目标设备仅返回了部分 Git 变更</p>}
      {selection && !error && (diff === null ? <Loading compact label="正在读取差异…" /> : <pre className="cmd-group-resource-file">{diff || '没有文本差异'}</pre>)}
    </>}
  </section>;
}

function GroupResourceSession({ device, session }) {
  const [page, setPage] = useState(null), [earlier, setEarlier] = useState(null), [error, setError] = useState('');
  const [draft, setDraft] = useState(''), [working, setWorking] = useState(false), [retry, setRetry] = useState(0);
  const [workspacePanel, setWorkspacePanel] = useState(null);
  const failedSend = useRef(null), lifetime = useRef(null), busy = useRef(false);
  const id = session.resourceId ?? session.id;
  const history = (signal, before) => request(device, { action: 'history', id, before }, signal);
  const refresh = async signal => {
    try {
      const value = await history(signal);
      if (!signal.aborted) { setPage(value); setError(''); }
    } catch (cause) {
      if (!signal.aborted) {
        if ([401, 403, 404, 409].includes(cause.status)) { setPage(null); setEarlier(null); }
        setError(cause.message);
      }
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    let timer;
    const poll = async () => {
      if (!document.hidden) await refresh(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(poll, 2_000);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [device, id, retry]);
  const operate = async operation => {
    if (busy.current) return;
    const signal = lifetime.current.signal;
    busy.current = true; setWorking(true); setError('');
    try { await operation(signal); }
    catch (cause) { if (!signal.aborted) setError(cause.message); }
    finally { busy.current = false; setWorking(false); }
  };
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    void operate(async signal => {
      const submission = failedSend.current?.text === text ? failedSend.current : { text, requestId: resourceRequestId() };
      failedSend.current = submission;
      await request(device, { action: 'send', id, ...submission }, signal);
      failedSend.current = null;
      setDraft(current => current.trim() === text ? '' : current);
      await refresh(signal);
    });
  };
  const cursor = earlier ?? page;
  const messages = [...new Map([...(earlier?.messages || []), ...(page?.messages || [])].map(message => [message.id, message])).values()];
  return <div className="cmd-group-resource-body cmd-group-resource-session">
    {session.title && <h2>{session.title}</h2>}
    {error && <p role="alert">{error} <Button variant="ghost" onClick={() => setRetry(value => value + 1)}>重试</Button></p>}
    {!page && !error && <Loading compact label="正在读取目标会话…" />}
    {page && <>
      {!page.readOnly && <div className="cmd-group-resource-actions">
        {!id.startsWith('native:') && <>
          <Button variant="ghost" aria-expanded={workspacePanel === 'files'} onClick={() => setWorkspacePanel(value => value === 'files' ? null : 'files')}>项目文件</Button>
          <Button variant="ghost" aria-expanded={workspacePanel === 'git'} onClick={() => setWorkspacePanel(value => value === 'git' ? null : 'git')}>Git 变更</Button>
          <Button variant="ghost" aria-expanded={workspacePanel === 'terminal'} onClick={() => setWorkspacePanel(value => value === 'terminal' ? null : 'terminal')}>项目终端</Button>
        </>}
        {(device.sharedTerminal || device.sshManaged) && <Button variant="ghost" onClick={() => document.dispatchEvent(new CustomEvent('benchgo:device-manage', { detail: { deviceId: device.id, hostId: device.hostId, terminal: true } }))}>SSH 终端</Button>}
      </div>}
      {workspacePanel === 'files' && !page.readOnly && <GroupSessionFiles device={device} session={session} onClose={() => setWorkspacePanel(null)} />}
      {workspacePanel === 'git' && !page.readOnly && <GroupProjectGit device={device} sessionId={id} />}
      {workspacePanel === 'terminal' && !page.readOnly && <section className="cmd-group-resource-terminal" aria-label="目标项目终端"><GroupProjectTerminal device={device} sessionId={id} /></section>}
      <div className="cmd-group-resource-history" aria-label="目标会话记录" hidden={!!workspacePanel && !page.readOnly}>
        {cursor?.hasMore && <Button variant="ghost" disabled={working} onClick={() => void operate(async signal => {
          const value = await history(signal, cursor.cursor);
          setEarlier({ ...value, messages: [...value.messages, ...cursor.messages] });
        })}>加载更早的消息</Button>}
        {messages.map(message => <article key={message.id}><strong>{{ user: '用户', assistant: '助手', tool: '工具', system: '系统' }[message.role]}</strong><p>{message.text}</p></article>)}
        {!messages.length && <p>还没有消息</p>}
      </div>
      {page.readOnly ? <p>执行会话只读。请在原工单提交输入或控制。</p> : <>
        {page.interactions?.map(interaction => <GroupSessionInteraction key={interaction.id} interaction={interaction} busy={working} onRespond={answer => void operate(async signal => {
          await request(device, { action: 'respond', id, interactionId: interaction.id, answer }, signal);
          await refresh(signal);
        })} />)}
        <form onSubmit={event => { event.preventDefault(); send(); }}>
          <textarea aria-label="发送到目标会话" value={draft} onChange={event => setDraft(event.target.value)} />
          <div className="cmd-group-resource-actions">
            <Button type="submit" disabled={working || !draft.trim()}>发送</Button>
            {page.running && <Button variant="ghost" disabled={working} onClick={() => void operate(async signal => {
              await request(device, { action: 'cancel', id }, signal); await refresh(signal);
            })}>停止</Button>}
          </div>
        </form>
      </>}
    </>}
  </div>;
}

function GroupResourceProject({ device, resource, openSession, sessionDevices, onSessionDevice }) {
  const [project, setProject] = useState(null), [sessions, setSessions] = useState(null), [models, setModels] = useState([]);
  const [selection, setSelection] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const creation = useRef(null), lifetime = useRef(null), gate = useRef(false);
  const create = resource.intent === 'newSession';
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    lifetime.current = controller;
    setError('');
    void request(device, { action: 'projectDetails', projectId: resource.resourceId }, signal).then(async value => {
      if (signal.aborted) return;
      setProject(value);
      const next = await request(device, create ? { action: 'models' } : { action: 'projectSessions', projectId: value.id, offset: 0 }, signal);
      if (!signal.aborted) (create ? setModels(next.models) : setSessions(next));
    }).catch(reason => { if (!signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [device, resource, retry]);
  const operate = async operation => {
    if (gate.current) return;
    gate.current = true; setBusy(true); setError('');
    const { signal } = lifetime.current;
    try { await operation(signal); }
    catch (cause) { if (!signal.aborted) setError(cause.message); }
    finally { gate.current = false; setBusy(false); }
  };
  return <div className="cmd-group-resource-body">
    {project && <><h2>{project.title || project.path}</h2><p>{project.path}</p></>}
    {error && <p role="alert">{error} <Button variant="ghost" onClick={() => setRetry(value => value + 1)}>重试</Button></p>}
    {!project && !error && <Loading compact label="正在读取目标项目…" />}
    {create && <>
      {!!sessionDevices?.devices?.length && <label>对话设备 <select value={device.id} disabled={busy} onChange={event => onSessionDevice?.(event.target.value)}>
        {sessionDevices.devices.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select></label>}
      {project && <form onSubmit={event => {
        event.preventDefault();
        void operate(async signal => {
          const model = selection ? models[Number(selection)] : undefined;
          const params = { projectId: project.id, ...(model && { provider: model.provider, model: model.model }) };
          const key = JSON.stringify(params);
          if (creation.current?.key !== key) creation.current = { key, requestId: resourceRequestId() };
          const value = await request(device, { action: 'create', ...params, requestId: creation.current.requestId }, signal);
          if (!signal.aborted) openSession(value);
        });
      }}>
        <label>模型 <select value={selection} disabled={busy} onChange={event => setSelection(event.target.value)}>
          <option value="">使用目标设备默认模型</option>
          {models.map((model, index) => <option value={index} key={JSON.stringify([model.provider, model.model])}>{model.label}</option>)}
        </select></label>
        <Button type="submit" disabled={busy}>创建对话</Button>
      </form>}
    </>}
    {sessions && <>
      {!sessions.items.length && <p>还没有对话</p>}
      {sessions.items.map(session => <Button key={session.id} variant="ghost" onClick={() => openSession(session)}>{session.title || session.id}</Button>)}
      {sessions.hasMore && <Button variant="ghost" disabled={busy} onClick={() => void operate(async signal => {
        const page = await request(device, { action: 'projectSessions', projectId: project.id, offset: sessions.items.length }, signal);
        if (!signal.aborted) setSessions(previous => ({ ...page, items: [...previous.items, ...page.items] }));
      })}>加载更多对话</Button>}
    </>}
  </div>;
}

export function GroupResourceStage({ target, onClose, sessionDevices, onSessionDevice }) {
  const { device, resource } = target;
  const [session, setSession] = useState(() => resource.kind === 'sessions' ? resource : null);
  return <>
    <header className="cmd-resource-owner">
      <Button variant="ghost" onClick={() => { target.onReturn?.(); onClose(); }}>{target.onReturn ? '返回原任务' : '关闭资源'}</Button>
      {session && resource.kind === 'projects' && <Button variant="ghost" onClick={() => setSession(null)}>返回项目</Button>}
      <span>{device.name}{resource.ownerTask ? ' · 执行会话只读' : ''}</span>
    </header>
    {resource.file ? <GroupResourceFile device={device} resource={resource} /> : session ? <GroupResourceSession key={session.resourceId ?? session.id} device={device} session={session} /> : <GroupResourceProject device={device} resource={resource} openSession={setSession} sessionDevices={sessionDevices} onSessionDevice={onSessionDevice} />}
  </>;
}
