import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { QuotePreview } from '@deepseek-ai/dsh-client-ui-primitives';
import { browserQuoteLabel, browserQuoteRule, elementQuote, inspectBrowserElement } from './browser-element.mjs';
import { defaultDevice, DeviceControls, useDevicePreview } from './browser-preview.jsx';
import { BrowserDevToolsDock } from './browser-devtools.jsx';
import css from './browser-picker.css';

const browserSlot = 'sidebar.right.pane.tab';
const browserKey = '@deepseek-ai/dsh-client-ui-sidebar-browser';
const navigationEvents = ['did-start-loading', 'did-navigate-in-page', 'load'];
const shortcutId = 'benchgo.browser.pickElement';
const screenshotShortcutId = 'benchgo.browser.captureElement';
const defaultBinding = { code: 'KeyE', modifiers: ['control'] };
const screenshotBinding = { code: 'KeyQ', modifiers: ['alt'] };
const noShortcut = () => undefined;
const quotePreview = '[data-quote-preview]';
const composerQuote = '[data-composer-quote]';
const browserQuoteMarker = 'data-bg-browser-quote';
const userTextSlot = 'conversation.user.text.node';

function SentBrowserQuote({ node, raw }) {
  const { summary, before, after } = node.data;
  return <>{before && ' '}<span className="bg-browser-message-quote"><QuotePreview text={raw} summary={summary} /></span>{after && ' '}</>;
}

function markBrowserQuotes() {
  // The native editor renders the same preview for every quote, including restored drafts.
  const mark = preview => {
    if (!preview.closest(composerQuote)) return;
    const label = preview.querySelector('[data-quote-preview-text] > span[aria-hidden="true"]');
    preview.toggleAttribute(browserQuoteMarker, label?.textContent === browserQuoteLabel);
  };
  const scan = node => {
    for (const preview of node.querySelectorAll(quotePreview)) mark(preview);
  };
  scan(document.body);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
      const preview = target?.closest(quotePreview);
      if (preview) mark(preview);
      else for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches(quotePreview)) mark(node);
        else scan(node);
      }
    }
  });
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  return () => {
    observer.disconnect();
    for (const preview of document.querySelectorAll(`[${browserQuoteMarker}]`)) preview.removeAttribute(browserQuoteMarker);
  };
}

function PickerOverlay({ frame, mode, finish, report, insert, copy }) {
  const [box, setBox] = useState(null);
  const pointer = useRef(null);
  const pending = useRef(false);
  const picking = useRef(false);
  const live = useRef(false);
  const overlay = useRef(null);
  useLayoutEffect(() => {
    live.current = true;
    const viewport = frame.parentElement;
    viewport.classList.add('bg-browser-picking');
    overlay.current.focus({ preventScroll: true });
    const cancel = () => finish();
    for (const event of navigationEvents) frame.addEventListener(event, cancel);
    const visibility = new MutationObserver(() => {
      if (!frame.isConnected || !frame.getClientRects().length || frame.closest('[hidden], [inert]')) cancel();
    });
    visibility.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'inert', 'aria-hidden'] });
    return () => {
      live.current = false;
      viewport.classList.remove('bg-browser-picking');
      visibility.disconnect();
      for (const event of navigationEvents) frame.removeEventListener(event, cancel);
    };
  }, [frame, finish]);

  async function read(event, capture) {
    const rect = frame.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const zoom = frame.getZoomFactor?.() ?? 1;
    const x = (event.x - rect.left) * frame.clientWidth / rect.width / zoom;
    const y = (event.y - rect.top) * frame.clientHeight / rect.height / zoom;
    const result = await inspectBrowserElement(frame, x, y, capture);
    if (result?.box && zoom !== 1) {
      for (const key of ['left', 'top', 'width', 'height']) result.box[key] *= zoom;
    }
    return live.current ? result : undefined;
  }

  async function move(event) {
    pointer.current = { x: event.clientX, y: event.clientY };
    if (pending.current || picking.current) return;
    pending.current = true;
    try {
      while (pointer.current && !picking.current && live.current) {
        const position = pointer.current;
        pointer.current = null;
        const result = await read(position, false);
        if (live.current && !picking.current) setBox(result?.box ?? null);
      }
    } catch {
      if (live.current) setBox(null);
    } finally {
      pending.current = false;
    }
  }

  async function select(event) {
    if (picking.current) return;
    picking.current = true;
    const screenshot = mode === 'screenshot';
    const selectionFocus = document.activeElement;
    let selected = false;
    try {
      const result = await read({ x: event.clientX, y: event.clientY }, screenshot ? 'screenshot' : true).catch(() => {
        if (live.current) report('网页暂时无法读取，请加载完成后重试');
      });
      if (!live.current) return;
      if (result?.unavailable) report('浏览器限制了此 iframe 的访问，无法读取元素');
      else if (result === null) report('此处没有可选取的网页元素');
      else if (screenshot && result) {
        selected = await copy(result);
        if (live.current) report(selected ? '元素截图已复制' : '截图失败，请重试');
      } else if (result) {
        selected = insert(result);
        if (!selected) report('当前聊天暂时无法编辑草稿');
      }
    } catch {
      if (live.current) report(screenshot ? '截图失败，请重试' : '当前聊天暂时无法编辑草稿');
    } finally {
      if (live.current) {
        const focus = document.activeElement;
        finish(selected && (focus === selectionFocus || focus === overlay.current));
      }
    }
  }

  return <div ref={overlay} tabIndex={-1} className="bg-browser-picker-overlay" onPointerMove={move} onPointerLeave={() => { pointer.current = null; setBox(null); }}
    onClick={select} aria-label={mode === 'screenshot' ? '网页元素截图区域' : '网页元素选择区域'}>
    {box && <span className="bg-browser-picker-outline" style={box} />}
  </div>;
}

const toolPaths = {
  device: 'M9.5 11.5h-7v-8h10v2m-7 8h3m2-6h4.5v6.5h-4.5z',
  screenshot: 'M2.5 6V2.5H6m4 0h3.5V6m0 4v3.5H10m-4 0H2.5V10m3-.5 1.5-2 1.5 1.5 1-1 1.5 2',
  devtools: 'M5.5 5 2.5 8l3 3m5-6 3 3-3 3m-1.5-7-2 8',
};

function ToolIcon({ name }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d={toolPaths[name]} stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

function BrowserPicker({ ctx, Original, pickers, shortcuts, ...props }) {
  const root = useRef(null);
  const pointerInside = useRef(false);
  const [anchor, setAnchor] = useState(null);
  const [deviceAnchor, setDeviceAnchor] = useState(null);
  const [frame, setFrame] = useState(null);
  const [mode, setMode] = useState(null);
  const [device, setDevice] = useState(null);
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const returnToDraft = useRef(false);
  const finish = React.useCallback((focusDraft = false) => {
    returnToDraft.current = focusDraft;
    setMode(null);
  }, []);
  const { tab } = props.useTabInfo();
  const state = props.useBrowserState(tab.id);
  const loading = state?.frame.loading;
  const desktopBrowser = window.dshDesktop?.browser;
  const desktopToolsDisabled = frame?.localName !== 'webview' || loading || !!state?.frame.error;
  const invokeDevTools = React.useCallback((action, rect) => desktopBrowser.devTools(frame.getAttribute('name'), action, rect),
    [desktopBrowser, frame]);
  useDevicePreview(frame, device, devToolsOpen);
  const shortcut = useSyncExternalStore(shortcuts?.catalog.subscribe ?? noShortcut,
    () => shortcuts?.catalog.getSnapshot().find(item => item.id === shortcutId));
  const screenshotShortcut = useSyncExternalStore(shortcuts?.catalog.subscribe ?? noShortcut,
    () => shortcuts?.catalog.getSnapshot().find(item => item.id === screenshotShortcutId));
  const toggle = (next = 'quote') => { setNotice(''); setMode(value => value === next ? null : next); };
  useLayoutEffect(() => {
    if (!frame || loading) return;
    const picker = {
      hovered: () => pointerInside.current && frame.getClientRects().length && !frame.closest('[hidden], [inert]'),
      toggle,
      screenshot: !desktopToolsDisabled && desktopBrowser?.copyElementScreenshot != null,
    };
    pickers.add(picker);
    return () => { pickers.delete(picker); };
  }, [frame, loading, pickers, desktopToolsDisabled, desktopBrowser]);
  useLayoutEffect(() => {
    const scope = root.current;
    const form = scope.querySelector('form');
    if (!form) return;
    const portal = document.createElement('span');
    portal.className = 'bg-browser-picker-trigger';
    const controls = document.createElement('div');
    form.after(controls);
    form.classList.add('bg-browser-toolbar');
    form.append(portal);
    const input = form.querySelector('input');
    const address = input?.parentElement;
    const external = [...form.children].find(node => node.getAttribute('aria-label') === props.t?.('external'));
    const externalNext = external?.nextSibling;
    if (external && address) {
      address.classList.add('bg-browser-address');
      external.classList.add('bg-browser-open-external');
      address.append(external);
    }
    setAnchor(portal);
    setDeviceAnchor(controls);
    const sync = () => setFrame(scope.querySelector('[data-sidebar-browser-frame]'));
    const observer = new MutationObserver(sync);
    observer.observe(scope, { subtree: true, childList: true });
    // Crossing into an iframe clears CSS :hover, but still delivers the boundary events.
    const enter = event => { pointerInside.current = event.pointerType !== 'touch'; };
    const leave = () => { pointerInside.current = false; };
    pointerInside.current = scope.matches(':hover');
    scope.addEventListener('pointerenter', enter);
    scope.addEventListener('pointerleave', leave);
    sync();
    return () => {
      observer.disconnect();
      scope.removeEventListener('pointerenter', enter);
      scope.removeEventListener('pointerleave', leave);
      form.classList.remove('bg-browser-toolbar');
      if (external && address) {
        address.classList.remove('bg-browser-address');
        external.classList.remove('bg-browser-open-external');
        form.insertBefore(external, externalNext?.parentNode === form ? externalNext : null);
      }
      controls.remove();
      portal.remove();
    };
  }, []);
  useLayoutEffect(() => {
    if (!mode) return;
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [mode, finish]);
  useLayoutEffect(() => { finish(); setNotice(''); }, [frame, loading, finish]);
  useLayoutEffect(() => { setDevToolsOpen(false); }, [frame]);

  const sessionInput = React.useCallback(() => {
    const binding = ctx.sessions.binding(props.sessionId);
    return binding?.ctx.get('conversation')?.input.for(binding.ctx);
  }, [ctx, props.sessionId]);
  useLayoutEffect(() => {
    if (mode || !returnToDraft.current) return;
    returnToDraft.current = false;
    sessionInput()?.focus();
  }, [mode, sessionInput]);

  const insert = result => {
    const { text, summary } = elementQuote(result);
    return sessionInput()?.insertQuote(text, summary) ?? false;
  };
  const copy = ({ crop: { left, top, right, bottom }, viewport }) => {
    const zoom = frame.getZoomFactor?.() ?? 1;
    const x = Math.floor(left * zoom), y = Math.floor(top * zoom);
    return desktopBrowser.copyElementScreenshot(frame.getAttribute('name'), {
      x, y, width: Math.ceil(right * zoom) - x, height: Math.ceil(bottom * zoom) - y,
      viewport: { width: viewport.width * zoom, height: viewport.height * zoom },
    });
  };
  const failDevTools = React.useCallback(() => {
    setDevToolsOpen(false);
    setNotice('无法打开开发者工具，请重试');
  }, []);
  const moveDevTools = async action => {
    finish();
    setNotice('');
    try {
      await invokeDevTools(action);
      setDevToolsOpen(false);
    } catch {
      setNotice('开发者工具操作失败，请重试');
    }
  };
  const label = mode === 'quote' ? '取消选择元素' : '选择网页元素';
  const hint = shortcut?.aria ? label + '（' + shortcut.keys.join('') + '）' : label;
  const screenshotLabel = mode === 'screenshot' ? '取消元素截图' : '截图元素';
  const screenshotHint = screenshotShortcut?.aria ? screenshotLabel + '（' + screenshotShortcut.keys.join('') + '）' : screenshotLabel;
  const devToolsLabel = devToolsOpen ? '关闭开发者工具' : '打开开发者工具';
  return <div ref={root} className="bg-browser-picker-root">
    <Original {...props} />
    {anchor && createPortal(<>
      <button type="button" className="bg-browser-picker-button" aria-label={label} title={hint}
        aria-keyshortcuts={shortcut?.aria} aria-pressed={mode === 'quote'} disabled={!frame || loading}
        onClick={() => toggle()}><span className="bg-browser-picker-crosshair" aria-hidden="true" /></button>
      <button type="button" className="bg-browser-picker-button" aria-label="设备预览" title="设备预览"
        aria-pressed={!!device} disabled={!frame} onClick={() => setDevice(current => current ? null : defaultDevice)}>
        <ToolIcon name="device" />
      </button>
      {desktopBrowser?.copyElementScreenshot && <button type="button" className="bg-browser-picker-button" aria-label={screenshotLabel} title={screenshotHint}
        aria-keyshortcuts={screenshotShortcut?.aria}
        aria-pressed={mode === 'screenshot'} disabled={desktopToolsDisabled} onClick={() => toggle('screenshot')}><ToolIcon name="screenshot" /></button>}
      {desktopBrowser?.devTools && <button type="button" className="bg-browser-picker-button" aria-label={devToolsLabel} title={devToolsLabel}
        aria-pressed={devToolsOpen} disabled={!devToolsOpen && desktopToolsDisabled} onClick={() => {
          if (devToolsOpen) void moveDevTools('close');
          else { finish(); setNotice(''); setDevToolsOpen(true); }
        }}><ToolIcon name="devtools" /></button>}
    </>, anchor)}
    {device && deviceAnchor && createPortal(<DeviceControls device={device} setDevice={setDevice} />, deviceAnchor)}
    {devToolsOpen && desktopBrowser?.devTools && frame?.parentElement?.parentElement
      && createPortal(<BrowserDevToolsDock invoke={invokeDevTools} fail={failDevTools}
        close={() => moveDevTools('close')} detach={() => moveDevTools('detach')} />, frame.parentElement.parentElement)}
    {mode && frame?.parentElement && createPortal(<PickerOverlay key={mode} frame={frame} mode={mode} finish={finish}
      report={setNotice} insert={insert} copy={copy} />, frame.parentElement)}
    {notice && frame?.parentElement?.parentElement && createPortal(<div className="bg-browser-picker-notice" role="status" onClick={() => setNotice('')}>{notice}</div>, frame.parentElement.parentElement)}
  </div>;
}

export function mountBrowserPicker(ctx) {
  ctx.effect(() => ctx.uiConversation.userText.register(browserQuoteRule));
  ctx.effect(() => ctx.slots.inject(userTextSlot, () => ctx.slots.register({
    name: userTextSlot, key: browserQuoteRule.id,
  }, SentBrowserQuote)));
  const pickers = new Set();
  const resolve = mode => ({ modal, source }) => {
    const picker = modal === null && source !== 'menu' && [...pickers].find(item => item.hovered() && (mode === 'quote' || item.screenshot));
    return picker ? { status: 'handled', run: () => picker.toggle(mode) } : { status: 'pass' };
  };
  ctx.inject(['shortcuts'], scope => {
    for (const [id, label, binding, mode] of [
      [shortcutId, '选择网页元素', defaultBinding, 'quote'],
      [screenshotShortcutId, '截图元素', screenshotBinding, 'screenshot'],
    ]) {
      scope.effect(() => scope.shortcuts.register({
        id, label: () => label, aliases: [],
        defaults: { 'desktop:windows': binding, 'desktop:macos': binding, 'desktop:linux': binding },
        regions: ['page', 'editable', 'terminal'], modals: [], resolve: resolve(mode),
      }));
    }
  });
  ctx.effect(() => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const unmarkQuotes = markBrowserQuotes();
    let entry, original, replacement;
    const restore = () => {
      if (entry?.component === replacement && entry) entry.component = original;
    };
    const update = () => {
      const next = ctx.slots.entries(browserSlot).find(item => item.options.key === browserKey);
      if (next === entry) return;
      restore();
      entry = next;
      if (!entry) return;
      original = entry.component;
      const Original = original;
      replacement = props => <BrowserPicker {...props} ctx={ctx} Original={Original} pickers={pickers} shortcuts={ctx.get('shortcuts')} />;
      entry.component = replacement;
    };
    update();
    const unsubscribe = ctx.slots.subscribe(browserSlot, update);
    return () => { unsubscribe(); restore(); unmarkQuotes(); style.remove(); };
  });
}
