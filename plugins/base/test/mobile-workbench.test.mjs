import test from 'node:test';
import { holdInert } from '../../shared/client/inert.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { createModuleSource } from '../client/modules.mjs';
import { trackFrameResize } from '../client/resize-settling.mjs';
import * as responsiveLayout from '../client/responsive-layout.mjs';

const React = createRequire(new URL('../../../deepseek-harness/packages/client/ui-sidebar/package.json', import.meta.url))('react');
const { createPortal } = createRequire(new URL('../../../deepseek-harness/packages/client/ui-renderer/package.json', import.meta.url))('react-dom');
const { createRoot } = createRequire(new URL('../../../deepseek-harness/packages/client/ui-renderer/package.json', import.meta.url))('react-dom/client');
const { JSDOM } = createRequire(new URL('../../../deepseek-harness/package.json', import.meta.url))('jsdom');
const source = readFileSync(new URL('../client/mobile-workbench.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../client/mobile-workbench.css', import.meta.url), 'utf8');
const compiled = transformSync(source, { loader: 'jsx', format: 'cjs' }).code;

test('drawer and device overlays keep shared content inert until both close in either order', () => {
  for (const drawerFirst of [true, false]) {
    const center = { inert: false }, existingModal = { inert: true }, toggle = { inert: false };
    const drawer = holdInert([center, existingModal]);
    const devices = holdInert([center, existingModal, toggle]);
    const [first, last] = drawerFirst ? [drawer, devices] : [devices, drawer];
    first();
    first();
    assert.equal(center.inert, true);
    assert.equal(toggle.inert, drawerFirst);
    last();
    assert.equal(center.inert, false);
    assert.equal(existingModal.inert, true);
    assert.equal(toggle.inert, false);
  }
});

test('shared mobile shell uses official navigation, traps drawer focus, restores interaction and keeps typed input', async () => {
  const dom = new JSDOM('<!doctype html><div class="cmd-shell-frame" data-plus-shell data-sidebar-collapsed><div id="drawer" data-plus-sidebar><div class="cmd-shell-sidebar"><button id="first">收起</button><button class="cmd-session">最近对话</button><button id="last" class="cmd-settings">设置</button></div></div><main data-plus-center><section><header><div data-conversation-header-leading><div data-cmd-mobile-leading></div></div><div class="titleRow"><span>hi</span></div></header><section id="conversation"><input value="保留的草稿"></section></section></main><div data-rightbar-col></div><div data-shell-overlay><div id="react"></div></div></div>', { pretendToBeVisual: true });
  const query = new dom.window.EventTarget(); query.matches = true;
  dom.window.matchMedia = () => query;
  Object.defineProperty(dom.window, 'innerHeight', { value: 720, writable: true });
  dom.window.HTMLElement.prototype.getClientRects = function () { return this.hidden ? [] : [{}]; };
  const previous = new Map();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, MutationObserver: dom.window.MutationObserver, requestAnimationFrame: callback => setTimeout(callback, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const module = { exports: {} }, moduleSource = createModuleSource();
  moduleSource.update({base: true, link: true});
  // Browser-dispatched touch clicks may checkpoint microtasks between native
  // listeners, before React's delegated listener receives the original target.
  runInNewContext(compiled, { module, exports: module.exports, window: dom.window, document: dom.window.document, MutationObserver: dom.window.MutationObserver, requestAnimationFrame: callback => setTimeout(callback, 0), cancelAnimationFrame: clearTimeout, queueMicrotask: callback => callback(), require: id => id.endsWith('inert.mjs') ? { holdInert } : id.endsWith('modules.mjs') ? { moduleSource } : id.endsWith('responsive-layout.mjs') ? responsiveLayout : id === 'react' ? React : id === 'react-dom' ? { createPortal } : id.includes('device-launcher') ? { DeviceLauncher: ({ compact }) => React.createElement('button', { 'data-device-compact': compact }, '设备') } : id.endsWith('.css') ? css : id.includes('resize-settling') ? { trackFrameResize: () => () => {} } : { UIIcon: ({ name, selected }) => React.createElement('span', { 'data-icon': name, 'data-selected': selected }) } });
  const frame = dom.window.document.querySelector('.cmd-shell-frame');
  let starts = 0, toggles = 0, opened = 0;
  document.addEventListener('click', event => {
    if (!event.target.closest('.cmd-session')) return;
    assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, 'the delegated session handler runs before the drawer closes');
    opened++;
  });
  const ctx = { layout: { toggleSidebar: () => { toggles++; frame.toggleAttribute('data-sidebar-collapsed'); } }, uiWorkspace: { startSession: () => { starts++; } } };
  const root = createRoot(dom.window.document.getElementById('react'));
  const flush = fn => React.act(async () => { fn?.(); await new Promise(resolve => setTimeout(resolve, 5)); });
  const click = selector => flush(() => dom.window.document.querySelector(selector).click());
  try {
    await flush(() => root.render(React.createElement(module.exports.MobileWorkbench, { ctx })));
    assert.equal(document.documentElement.style.getPropertyValue('--cmd-mobile-viewport-height'), '720px');
    assert.equal(document.querySelector('[data-conversation-header-leading] .cmd-mobile-navigation')?.tagName, 'DIV');
    assert.equal(document.querySelector('.cmd-mobile-navigation > button').getAttribute('aria-expanded'), 'false');
    await flush(() => moduleSource.update({base: true, link: false}));
    assert.equal(document.querySelector('[data-device-compact]'), null, 'Link disable removes its launcher');
    assert(document.querySelector('.cmd-mobile-navigation > button'), 'base navigation remains mounted');
    await flush(() => moduleSource.update({base: true, link: true}));
    assert(document.querySelector('[data-device-compact]'), 'Link re-enable restores its launcher');
    await click('.cmd-mobile-navigation > button');
    assert.equal(toggles, 1);
    assert.equal(document.querySelector('#drawer').getAttribute('aria-modal'), 'true');
    assert.notEqual(document.querySelector('main').inert, true);
    assert.equal(document.querySelector('#conversation').inert, true);
    assert.equal(document.querySelector('.titleRow').inert, true);
    assert.equal(document.querySelector('.cmd-mobile-device').hasAttribute('inert'), false);
    assert.equal(document.querySelector('[data-device-compact]').dataset.deviceCompact, 'true');
    assert.equal(document.querySelector('[data-shell-overlay] .cmd-mobile-drawer-mask')?.tagName, 'BUTTON');
    assert.equal(document.activeElement.id, 'first');
    document.querySelector('#last').focus();
    await flush(() => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    assert.equal(document.activeElement.getAttribute('aria-label'), '收起侧边栏');
    await flush(() => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    assert.equal(document.activeElement, document.querySelector('[data-device-compact]'));
    await flush(() => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    assert.equal(document.activeElement.id, 'first');
    await flush(() => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    assert.equal(toggles, 2);
    assert.notEqual(document.querySelector('main').inert, true);
    assert.equal(document.querySelector('#drawer').hasAttribute('role'), false);
    assert.equal(document.activeElement.getAttribute('aria-label'), '打开侧边栏');
    assert.equal(document.querySelector('main input').value, '保留的草稿');
    await click('.cmd-mobile-navigation > button');
    await click('.cmd-session');
    assert.equal(toggles, 4);
    assert.equal(opened, 1);
    assert.equal(document.querySelector('.cmd-mobile-toolbar'), null);
    assert.equal(starts, 0, 'new chats stay with the existing sidebar');
    await click('.cmd-mobile-navigation > button');
    await click('.cmd-settings');
    await flush(() => frame.setAttribute('data-sidebar-collapsed', ''));
    await flush(() => new Promise(resolve => setTimeout(resolve, 30)));
    assert.equal(toggles, 5, 'page navigation hides the drawer without toggling its preference');
    assert.notEqual(document.querySelector('main').inert, true);
    await flush(() => frame.removeAttribute('data-sidebar-collapsed'));
    await click('.cmd-mobile-drawer-mask');
    await click('.cmd-mobile-navigation > button');
    await click('.cmd-mobile-drawer-mask');
    assert.equal(toggles, 8);
    await click('.cmd-mobile-navigation > button');
    assert.equal(toggles, 9);
    await click('.cmd-mobile-navigation > button');
    assert.equal(toggles, 10, 'the header toggle stays operable while the drawer is open');
    await flush(() => document.querySelector('[data-cmd-mobile-leading]').remove());
    assert.equal(document.querySelector('[data-shell-overlay] .cmd-mobile-navigation-fallback')?.tagName, 'DIV');
    await click('.cmd-mobile-navigation > button');
    assert.equal(document.querySelector('main').inert, true, 'panels without a conversation header retain modal navigation');
    await click('.cmd-mobile-drawer-mask');
    assert.notEqual(document.querySelector('main').inert, true);
    await flush(() => { window.innerHeight = 420; window.dispatchEvent(new dom.window.Event('resize')); });
    assert.equal(document.documentElement.style.getPropertyValue('--cmd-mobile-viewport-height'), '420px');
    await flush(() => { query.matches = false; query.dispatchEvent(new dom.window.Event('change')); });
    assert.equal(document.querySelector('.cmd-mobile-workbench').hidden, true);
    assert.equal(document.querySelector('[data-device-compact]'), null, 'desktop must not announce a hidden mobile launcher');
    assert.equal(document.documentElement.style.getPropertyValue('--cmd-mobile-viewport-height'), '');
  } finally {
    await flush(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  }
});

test('adapter owns reversible CSS/slot only; official settings and editor remain the source of truth', () => {
  const dom = new JSDOM('<!doctype html>'), module = { exports: {} }, cleanups = [], registrations = [];
  runInNewContext(compiled, { module, exports: module.exports, document: dom.window.document, require: id => id === 'react' ? React : id.endsWith('.css') ? css : {} });
  const ctx = { effect: callback => cleanups.push(callback()), slots: { inject: (name, callback) => { assert(['conversation.header.leading', 'shell.overlay'].includes(name)); callback(); }, register: (options, component) => registrations.push({ options, component }) } };
  module.exports.applyMobileWorkbench(ctx);
  assert.equal(registrations.length, 2);
  assert.equal(registrations[1].options.inject().ctx, ctx);
  assert.equal(registrations[0].options.name, 'conversation.header.leading');
  assert.equal(dom.window.document.querySelectorAll('style[data-commander-mobile-workbench]').length, 1);
  assert.match(css, /> \[data-plus-sidebar\]\s*\{/);
  assert.match(css, /\.cmd-shell-sidebar:has\(\.cmd-projects\) \*:not\(:is\(\.cmd-sidebar-section, \.cmd-sidebar-section-body, [^)]+\)\) \{ animation: none !important; transition: none !important; \}/);
  assert.match(css, /\.cmd-shell-frame\[data-plus-resizing\] \* \{ animation: none !important; transition: none !important; \}/);
  assert.match(css, /data-shortcut-modal="settings"/);
  assert.match(css, /contenteditable="true"/);
  assert.doesNotMatch(source, /fetch[(]|localStorage|setInterval/);
  for (const cleanup of cleanups) cleanup();
  assert.equal(dom.window.document.querySelectorAll('style').length, 0);
  dom.window.close();
});

test('mobile header clears safe areas and cancels the desktop corner overhang', () => {
  assert.match(css, /header:has\(\[data-conversation-header-leading\]\)\s*\{[\s\S]*?padding-inline-start: max\(6px, env\(safe-area-inset-left, 0px\)\);[\s\S]*?padding-inline-end: max\(8px, env\(safe-area-inset-right, 0px\)\);/);
  assert.match(css, /\[data-conversation-header-corner\]\s*\{ margin-inline-end: 0; \}/);
});

test('frame resize holds transitions until width settles and cleans up', () => {
  const dom = new JSDOM('<div class="cmd-shell-frame"></div>'), frame = dom.window.document.querySelector('.cmd-shell-frame');
  let width = 900, callback, timer, cancelled = false, disconnected = false;
  frame.getBoundingClientRect = () => ({ width });
  class Observer { constructor(fn) { callback = fn; } observe() {} disconnect() { disconnected = true; } }
  const stop = trackFrameResize(frame, Observer, (fn, delay) => { timer = { fn, delay }; return timer; }, value => { if (timer === value) cancelled = true; });
  width = 700; callback([{ contentRect: { width } }]);
  assert.equal(frame.hasAttribute('data-plus-resizing'), true);
  assert.equal(timer.delay, 260);
  width = 500; callback([{ contentRect: { width } }]);
  assert.equal(cancelled, true);
  timer.fn();
  assert.equal(frame.hasAttribute('data-plus-resizing'), false);
  stop();
  assert.equal(disconnected, true);
  dom.window.close();
});

// The settings portal is outside the workbench frame: its overlay must own
// safe-area spacing, while the panel and close button stay inside that space.
test('mobile settings portal reserves all system edges inside the visual viewport', () => {
  const overlay = css.match(/\.cmd-settings-overlay\[role="presentation"\]\s*\{([^}]+)\}/)?.[1];
  assert(overlay);
  assert.match(overlay, /height: var\(--cmd-mobile-viewport-height, 100dvh\)/);
  assert.match(overlay, /box-sizing: border-box/);
  for (const edge of ['top', 'right', 'bottom', 'left']) assert(overlay.includes('env(safe-area-inset-' + edge + ', 0px)'));
  const panel = css.match(/\[data-shortcut-modal="settings"\]\[role="dialog"\]\s*\{([^}]+)\}/)?.[1];
  assert.match(panel, /height: 100%; max-height: 100%; min-height: 0/);
  assert.doesNotMatch(panel, /100dvh|100vw/);
  assert.match(css, /:not\(\[data-shortcut-modal="settings"\]\)/);
});
