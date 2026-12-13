import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../shared/client/ui/button.jsx';
import { resourceRequestId } from '../../link/client/resource-state.mjs';
import { ResourceState } from './resource-state.jsx';
import { TaskMarkdown } from './task-document.jsx';

export const groupBotKey = bot => JSON.stringify([bot.hostId || null, bot.id]);
export const groupBotRef = bot => ({ botId: bot.id, hostId: bot.hostId, hostGeneration: bot.hostGeneration,
  ...(bot.communicationThreadId && { threadId: bot.communicationThreadId }) });
export const groupBotSessionKey = bot => JSON.stringify([bot.hostId, bot.hostGeneration, bot.id, bot.sessionId]);
const conversationViews = new Map();

export function GroupBotChat({ bot, api, onClose, conversationPicker }) {
  const key = groupBotSessionKey(bot);
  const view = useRef(conversationViews.get(key) || {});
  const transcript = useRef(null);
  const [page, setPage] = useState(null), [readError, setReadError] = useState(''), [sendError, setSendError] = useState('');
  const [draft, setDraft] = useState(() => view.current.draft || '');
  const [busy, setBusy] = useState(false), [readingOlder, setReadingOlder] = useState(false);
  const [retry, setRetry] = useState(0);
  const lifetime = useRef(null);
  const remember = patch => {
    const current = Object.assign(view.current, patch);
    if (current.draft || current.pending || current.scrollTop) conversationViews.set(key, current);
    else conversationViews.delete(key);
  };
  const transcriptReady = page !== null;
  useLayoutEffect(() => {
    if (transcriptReady && view.current.scrollTop) transcript.current.scrollTop = view.current.scrollTop;
  }, [transcriptReady]);
  const read = useCallback(async (signal, before) => {
    try {
      const next = await api(bot.communicationThreadId ? 'groupBotChannelHistory' : 'groupBotHistory', {
        ...groupBotRef(bot), ...(bot.sideThreadId && { threadId: bot.sideThreadId }), sessionId: bot.sessionId, before,
      }, signal);
      signal.throwIfAborted();
      setPage(previous => {
        const messages = before === undefined ? [...previous?.messages || [], ...next.messages]
          : [...next.messages, ...previous?.messages || []];
        const pagination = before === undefined && previous ? previous : next;
        return { ...next, messages: [...new Map(messages.map(row => [row.seq, row])).values()],
          nextBefore: pagination.nextBefore, hasMore: pagination.hasMore };
      });
      setReadError('');
      return next;
    } catch (cause) {
      if (!signal.aborted) {
        if ([401, 403, 404, 409].includes(cause.status)) setPage(null);
        setReadError(cause.message);
      }
    }
  }, [api, bot]);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    const refresh = async () => {
      const next = document.hidden ? undefined : await read(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(refresh, next?.running ? 1500 : 5000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [read, retry]);
  const loadEarlier = async () => {
    setReadingOlder(true);
    await read(lifetime.current.signal, page.nextBefore);
    setReadingOlder(false);
  };
  const send = async event => {
    event.preventDefault();
    if (busy || !page || !draft.trim()) return;
    const signal = lifetime.current.signal;
    const pending = view.current.pending?.text === draft ? view.current.pending : { text: draft, requestId: resourceRequestId() };
    remember({ pending });
    setBusy(true); setSendError('');
    try {
      await api(bot.communicationThreadId ? 'groupBotChannelSend' : 'groupBotSend', {
        ...groupBotRef(bot), ...(bot.sideThreadId && { threadId: bot.sideThreadId }), sessionId: bot.sessionId, ...pending,
      }, signal);
      signal.throwIfAborted();
      setDraft(''); remember({ draft: '', pending: null });
      setRetry(value => value + 1);
    } catch (cause) {
      if (!signal.aborted) setSendError(cause.message);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  return <section className="ba-execution-session" aria-label="组内 BOT 对话">
    <header className="ba-execution-heading"><div><h2>{bot.communicationTitle || bot.name}</h2><p>{bot.hostName}</p></div>
      {conversationPicker}
      <Button variant="ghost" type="button" onClick={onClose}>返回原工作台</Button></header>
    {readError && <ResourceState kind="error" title={`无法读取 ${bot.hostName} 的 BOT 对话`} description={readError}
      actionLabel="重试" onAction={() => setRetry(value => value + 1)} />}
    {!page && !readError && <ResourceState kind="loading" title="正在读取 BOT 对话" />}
    <div className="ba-group-bot-transcript" ref={transcript} onScroll={event => {
      if (transcriptReady) remember({ scrollTop: event.currentTarget.scrollTop });
    }}>
      {page?.hasMore && <Button variant="ghost" type="button" disabled={readingOlder} onClick={loadEarlier}>加载更早对话</Button>}
      {page?.messages.map(row => <article className="ba-execution-note" key={row.seq}>
        <strong>{row.direction === 'inbound' ? '渠道消息' : row.role === 'user' ? '你' : bot.name}</strong><TaskMarkdown text={row.text} />
      </article>)}
      {page?.error && <p role="status" className="ba-execution-note">{page.error}</p>}
      {page?.running && <p role="status" className="ba-execution-note">正在等待 BOT 回复</p>}
    </div>
    <form className="ba-group-bot-composer" onSubmit={send}>
      {sendError && <p className="ba-execution-note" role="alert">{bot.hostName} · {sendError}</p>}
      <textarea aria-label={`发消息给 ${bot.name}`} value={draft} disabled={busy} onChange={event => {
        const draft = event.target.value;
        setDraft(draft); remember({ draft });
      }} />
      <Button type="submit" disabled={busy || !draft.trim() || !page || !!readError}>{busy ? '正在提交…' : '发送'}</Button>
    </form>
  </section>;
}
