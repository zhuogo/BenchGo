import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '../../shared/client/ui/button.jsx';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../../shared/client/ui/dialog.jsx';
import { Loading } from '../../shared/client/ui/loading.jsx';
import { SegmentedControl } from '../../shared/client/segmented-control.jsx';
import { PetAvatar } from '../../shared/client/pet-avatar.jsx';
import { UIIcon } from '../../base/client/iconsax.jsx';
import { petImageUrl } from './pet-state.mjs';
import { sidebarThreads } from './sidebar-lists.mjs';
import css from './bot-conversation-picker.css';

const emptyStatuses = new Map();
const statusLabels = { waiting: '等你回复', running: '回复中', queued: '排队中' };

export function BotConversationPicker({ bot, title, currentThreadId, channel = false, api, statusSource, onSelect, renderChannels }) {
  const id = useId();
  const trigger = useRef(null), command = useRef(null), read = useRef(null);
  const [open, setOpen] = useState(false), [tab, setTab] = useState('threads');
  const [anchor, setAnchor] = useState(null), [motion, setMotion] = useState(false);
  const [book, setBook] = useState(null), [error, setError] = useState(''), [readError, setReadError] = useState('');
  const [showArchived, setShowArchived] = useState(false), [busy, setBusy] = useState(false), [retry, setRetry] = useState(0);
  const statuses = useSyncExternalStore(
    listener => (open && statusSource?.subscribe(listener)) || (() => {}),
    () => (open && statusSource?.getSnapshot()) || emptyStatuses,
  );
  const { id: botId, hostId, hostGeneration, threadId: mainThreadId, local } = bot;
  const botRef = { botId, hostId, hostGeneration };
  useEffect(() => () => command.current?.abort(), []);
  useEffect(() => {
    if (!open || tab !== 'threads') return;
    const lifetime = new AbortController();
    let timer;
    async function load() {
      if (lifetime.signal.aborted) return;
      if (!document.hidden && !command.current) {
        const controller = new AbortController();
        read.current = controller;
        const signal = AbortSignal.any([lifetime.signal, controller.signal]);
        try {
          const next = await api('groupBotThreads', { botId, hostId, hostGeneration, operation: 'list' }, signal);
          if (!signal.aborted) { setBook(next); setReadError(''); }
        } catch (cause) {
          if (!signal.aborted) setReadError(cause.message);
        } finally {
          if (read.current === controller) read.current = null;
        }
      }
      if (!lifetime.signal.aborted) timer = setTimeout(load, 5000);
    }
    void load();
    return () => { lifetime.abort(); clearTimeout(timer); };
  }, [api, botId, hostId, hostGeneration, open, retry, tab]);

  function changeOpen(value) {
    if (value) {
      const rect = trigger.current.getBoundingClientRect();
      setAnchor({ x: rect.left, y: rect.bottom + 6, sheet: window.matchMedia('(max-width: 640px)').matches });
      setTab(channel ? 'channels' : 'threads');
      setShowArchived(false);
      setError('');
    } else {
      command.current?.abort();
      command.current = null;
      setBusy(false);
    }
    setOpen(value);
  }

  async function run(operation) {
    if (command.current) return;
    const controller = new AbortController();
    command.current = controller;
    read.current?.abort();
    setBusy(true);
    setError('');
    try { await operation(controller.signal); }
    catch (cause) { if (!controller.signal.aborted) setError(cause.message); }
    finally {
      if (command.current === controller) {
        command.current = null;
        setBusy(false);
        setRetry(value => value + 1);
      }
    }
  }

  async function mainSelection(signal) {
    if (local !== false) return { threadId: mainThreadId };
    const result = await api('openBot', botRef, signal);
    if (result.threadId !== mainThreadId || result.hostId !== hostId || result.botId !== botId || !result.sessionId)
      throw new Error('BOT 的主聊已变更，请重试');
    return result;
  }

  function navigate(result, signal) {
    signal.throwIfAborted();
    onSelect(result);
    changeOpen(false);
  }

  function select(operation, threadId) {
    if (threadId && threadId === currentThreadId) { changeOpen(false); return; }
    void run(async signal => navigate(operation === 'main' ? await mainSelection(signal)
      : await api('groupBotThreads', { ...botRef, operation, threadId }, signal), signal));
  }

  function archive(thread, archived) {
    void run(async signal => {
      const next = archived && thread.id === currentThreadId ? await mainSelection(signal) : null;
      await api('groupBotThreads', { ...botRef, operation: 'archive', threadId: thread.id, archived }, signal);
      signal.throwIfAborted();
      if (next) { navigate(next, signal); return; }
      setBook(previous => ({ ...previous, threads: previous.threads.map(row => row.id === thread.id ? { ...row, archived } : row) }));
    });
  }

  const threads = book?.threads || [];
  const sideChats = sidebarThreads(threads, { archived: showArchived });
  const archivedCount = threads.filter(thread => thread.archived).length;
  const pet = book?.bot?.pet || bot.pet;
  const tabOptions = [
    { value: 'threads', label: '对话', panelId: `${id}-threads` },
    { value: 'channels', label: '渠道', panelId: `${id}-channels` },
  ];
  return <><style>{css}</style><Dialog open={open} onOpenChange={changeOpen} modal={anchor?.sheet ?? false}>
    <DialogTrigger asChild><Button ref={trigger} variant="ghost" className="ba-conversation-picker-trigger"
      aria-label={`对话切换 · ${title}`} onClick={event => setMotion(event.detail > 0)}>
      <span>{title}</span><UIIcon name="chevronDown" size={14} />
    </Button></DialogTrigger>
    {anchor && <DialogContent className="ba-conversation-picker" aria-describedby={undefined} data-motion={motion}
      onOpenAutoFocus={event => {
        if (motion) { event.preventDefault(); event.currentTarget?.focus(); }
      }}
      style={{ '--ba-picker-x': `${anchor.x}px`, '--ba-picker-y': `${anchor.y}px` }}>
      <div className="ba-conversation-picker-heading">
        <PetAvatar size={36} pet={pet} src={petImageUrl(pet, document.baseURI)} motion={false} alt="" />
        <DialogTitle>{book?.bot?.name || bot.name}</DialogTitle>
      </div>
      <SegmentedControl options={tabOptions} value={tab} onChange={setTab} label="BOT 会话来源" tabIdPrefix={`${id}-tab`} disabled={busy} />
      <div className="ba-conversation-picker-body" role="tabpanel" id={`${id}-threads`} aria-labelledby={`${id}-tab-threads`} hidden={tab !== 'threads'}>
        {!showArchived && <>
          <Button variant="ghost" className="ba-conversation-picker-row" aria-current={currentThreadId === mainThreadId ? 'page' : undefined}
            disabled={busy} onClick={() => select('main', mainThreadId)}><UIIcon name="topic" size={16} /><span>主聊</span></Button>
          <div className="ba-conversation-picker-section"><span>旁聊</span><Button variant="ghost" size="sm" disabled={busy} onClick={() => select('create')}>
            <UIIcon name="plus" size={14} />新建旁聊
          </Button></div>
        </>}
        {!book && !readError && <Loading label="正在读取旁聊" compact />}
        {readError && <div className="ba-conversation-picker-error" role="alert">{readError} <Button variant="ghost" size="sm" onClick={() => setRetry(value => value + 1)}>重试</Button></div>}
        {book && !readError && !sideChats.length && <p className="ba-conversation-picker-empty">{showArchived ? '暂无归档' : '暂无旁聊'}</p>}
        <div className="ba-conversation-picker-list">
          {sideChats.map(thread => {
            const name = thread.title || '旁聊';
            const live = local !== false && statuses.get(thread.sessionId);
            const status = statusLabels[live?.pendingInteraction ? 'waiting' : live?.running ? 'running' : thread.status];
            return <div className="ba-conversation-picker-side" key={thread.id}>
              <Button variant="ghost" className="ba-conversation-picker-row" aria-current={currentThreadId === thread.id ? 'page' : undefined}
                disabled={busy || showArchived} onClick={() => select('open', thread.id)}>
                <span>{name}</span>{status && <small>{status}</small>}
              </Button>
              <Button variant="ghost" className="ba-conversation-picker-archive" size="icon" disabled={busy}
                title={`${showArchived ? '恢复' : '归档'} ${name}`} onClick={() => archive(thread, !showArchived)}>
                <UIIcon name={showArchived ? 'unarchive' : 'archive'} size={15} />
              </Button>
            </div>;
          })}
        </div>
        {error && <p className="ba-conversation-picker-error" role="alert">{error}</p>}
        {(showArchived || archivedCount > 0) && <Button variant="ghost" size="sm" disabled={busy} onClick={() => setShowArchived(value => !value)}>
          {showArchived ? '返回对话' : `已归档（${archivedCount}）`}
        </Button>}
      </div>
      <div className="ba-conversation-picker-body" role="tabpanel" id={`${id}-channels`} aria-labelledby={`${id}-tab-channels`} hidden={tab !== 'channels'}>
        {tab === 'channels' && renderChannels(() => changeOpen(false))}
      </div>
    </DialogContent>}
  </Dialog></>;
}
