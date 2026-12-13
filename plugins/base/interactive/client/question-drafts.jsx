import React, { useEffect, useMemo, useSyncExternalStore } from 'react';

const SAVE_DELAY = 250;
const SLOT = 'conversation.composer';
const OFFICIAL_MODULE = '@deepseek-ai/dsh-client-ui-user-questions';
const DRAFT_STORE = 'dsh.user-questions.drafts.v1';
const buffers = new WeakMap();

function draftBuffer(actions) {
  let buffer = buffers.get(actions);
  if (buffer) return buffer;
  const pending = new Map();
  const listeners = new Set();
  const notify = () => { for (const listener of listeners) listener(); };
  function discard(key) {
    const draft = pending.get(key);
    if (!draft) return false;
    clearTimeout(draft.timer);
    pending.delete(key);
    return true;
  }
  function flush(key) {
    const draft = pending.get(key);
    if (!draft) return;
    actions.replace(key, draft.progress);
    discard(key);
    notify();
  }
  buffer = {
    get: key => pending.get(key)?.progress,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush,
    actions: {
      replace(key, progress) {
        discard(key);
        pending.set(key, { progress, timer: setTimeout(() => flush(key), SAVE_DELAY) });
        notify();
      },
      clear(key) {
        const changed = discard(key);
        actions.clear(key);
        if (changed) notify();
      },
      prune(keys) {
        const keep = new Set(keys);
        let changed = false;
        for (const key of pending.keys()) {
          if (!keep.has(key)) changed = discard(key) || changed;
        }
        actions.prune(keys);
        if (changed) notify();
      },
    },
  };
  buffers.set(actions, buffer);
  return buffer;
}

function withBufferedDrafts(QuestionComposer) {
  return function BufferedQuestionComposer({ actions, matched, useStore, ...props }) {
    const buffer = draftBuffer(actions);
    const key = matched.key;
    const useBufferedStore = useMemo(() => function useBufferedStore(select) {
      const progress = useSyncExternalStore(buffer.subscribe, () => buffer.get(key));
      return useStore(state => select(progress === undefined ? state : {
        ...state, progressByRequest: { ...state.progressByRequest, [key]: progress },
      }));
    }, [buffer, key, useStore]);
    useEffect(() => {
      const save = () => {
        if (matched.snapshot().closed) buffer.actions.clear(key);
        else buffer.flush(key);
      };
      const onVisibility = () => { if (document.hidden) save(); };
      window.addEventListener('pagehide', save);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        window.removeEventListener('pagehide', save);
        document.removeEventListener('visibilitychange', onVisibility);
        save();
      };
    }, [buffer, key, matched]);
    return <QuestionComposer {...props} matched={matched} useStore={useBufferedStore} actions={buffer.actions} />;
  };
}

export function mountQuestionDrafts(ctx) {
  ctx.slots.inject(SLOT, () => {
    let official, unregister;
    function sync() {
      const next = ctx.slots.entries(SLOT).find(entry => entry.module === OFFICIAL_MODULE &&
        entry.store?.spec?.persist === DRAFT_STORE && typeof entry.component === 'function');
      if (next === official) return;
      unregister?.();
      official = next;
      unregister = undefined;
      if (!next) return;
      // Reuse the official question UI and session store. The plan-review
      // card keeps its own child slots on the upstream registration.
      unregister = ctx.slots.register({
        name: SLOT,
        priority: (next.options.priority ?? 0) - 1,
        select: owner => {
          const question = next.select(owner);
          return question?.kind === 'question' ? question : null;
        },
        locale: next.locale,
        inject: next.inject,
        store: next.store,
      }, withBufferedDrafts(next.component));
    }
    const unsubscribe = ctx.slots.subscribe(SLOT, sync);
    sync();
    return () => { unsubscribe(); unregister?.(); };
  });
}
