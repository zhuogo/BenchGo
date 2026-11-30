import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { ComposerNotice } from '../../shared/client/model-setup-notice.jsx';

export const ComposerContext = createContext(null);

function connectionFailure(error) {
  const message = typeof error === 'string' ? error : error?.message;
  if (error?.name === 'TimeoutError' || /\b(?:timed?\s*out|ETIMEDOUT|(?:HTTP|status(?: code)?)[^\w\n]*504)\b|超时/i.test(message ?? '')) return 'timeout';
  if (/\b(?:failed to fetch|fetch failed|network\s*error|network request failed|load failed|offline|ECONNREFUSED|ECONNRESET|ERR_(?:INTERNET_DISCONNECTED|CONNECTION_\w+))\b|连接(?:失败|中断)/i.test(message ?? '')) return 'connection';
}

function submissionMessage(kind, op) {
  if (op === 'stop') return kind === 'timeout' ? '停止请求超时，请查看当前回复状态。' : '连接失败，请查看当前回复状态。';
  return kind === 'timeout' ? '发送超时，未确认消息是否送达。' : '连接失败，未确认消息是否送达。';
}

function useSteeringMode(select) {
  return select('steer');
}

function withComposerNotice(OfficialComposer) {
  return function ComposerWithNotice(props) {
    const options = useContext(ComposerContext);
    const promptError = props.useSession(session => session?.promptError);
    const notice = props.useNotices(value => value);
    const phase = props.useInput(input => input?.phase);
    const promptKind = connectionFailure(promptError?.error);
    const noticeKind = notice?.level === 'error' ? connectionFailure(notice.text) : undefined;
    const [dismissedPrompt, setDismissedPrompt] = useState(null);
    const [dismissedNotice, setDismissedNotice] = useState(null);

    // The resident notice store retains its last value when a new send succeeds.
    useLayoutEffect(() => {
      if (['adjudicating', 'sending', 'submitting'].includes(phase) && noticeKind) setDismissedNotice(notice);
    }, [phase, notice, noticeKind]);

    const useSession = useCallback(select => props.useSession(session =>
      connectionFailure(session?.promptError?.error) ? select({ ...session, promptError: null }) : select(session)
    ), [props.useSession]);
    const useNotices = useCallback(select => props.useNotices(value =>
      select(value?.level === 'error' && connectionFailure(value.text) ? null : value)
    ), [props.useNotices]);

    const steer = options?.submitMode === 'steer';
    const keyboard = useMemo(() => {
      if (!steer || !props.keyboard) return props.keyboard;
      const submit = (_mode, source) => props.keyboard.submit('steer', source);
      return new Proxy(props.keyboard, {
        get(target, key) {
          if (key === 'submit') return submit;
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }, [steer, props.keyboard]);

    let message, onDismiss, onAction;
    const showPrompt = promptKind && promptError !== dismissedPrompt;
    const showNotice = noticeKind && notice !== dismissedNotice;
    if (showPrompt || showNotice) {
      message = showPrompt
        ? submissionMessage(promptKind, promptError.op)
        : noticeKind === 'timeout' ? '操作超时，请确认状态后重试。' : '连接失败，请检查连接后重试。';
      onDismiss = () => { setDismissedPrompt(promptError); setDismissedNotice(notice); };
    } else if (options?.loadError) {
      const kind = connectionFailure(options.loadError);
      message = kind === 'timeout' ? '聊天加载超时。' : kind === 'connection' ? '聊天连接失败。' : options.loadError;
      onAction = options.onRetryLoad;
      onDismiss = options.onDismissLoadError;
    }

    return <div className="bg-chat-composer">
      {message && <ComposerNotice error message={message} icon={<IconWarningOutlineRegular size={16} />}
        actionLabel="重试加载" onAction={onAction} onDismiss={onDismiss} />}
      <OfficialComposer {...props} useSession={useSession} useNotices={useNotices}
        keyboard={keyboard} useBusyEnter={steer ? useSteeringMode : props.useBusyEnter} />
    </div>;
  };
}

export function mountComposerNotice(ctx) {
  ctx.effect(() => {
    const name = 'conversation.composer.bar';
    let current, restore;
    function update() {
      const entry = ctx.slots.entries(name).find(item => item.children?.['conversation.input.attachments']);
      if (entry === current) return;
      restore?.();
      current = entry;
      restore = undefined;
      if (!entry) return;
      const original = entry.component;
      const wrapped = withComposerNotice(original);
      entry.component = wrapped;
      restore = () => { if (entry.component === wrapped) entry.component = original; };
    }
    const unsubscribe = ctx.slots.subscribe(name, update);
    update();
    return () => { unsubscribe(); restore?.(); };
  });
}
