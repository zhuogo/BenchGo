import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { ThemePresenter } from '../../../deepseek-harness/packages/client/ui-layout/src/client/theme-presenter.ts';
import { inheritWorkbenchTheme } from '../../link/client/device-theme.mjs';

const require = createRequire(new URL('../../../deepseek-harness/packages/client/ui-sidebar/package.json', import.meta.url));
const React = require('react');
const { createRoot } = createRequire(new URL('../../../deepseek-harness/packages/client/ui-renderer/package.json', import.meta.url))('react-dom/client');
const { JSDOM } = createRequire(new URL('../../../deepseek-harness/package.json', import.meta.url))('jsdom');
const code = transformSync(readFileSync(new URL('../client/theme-launcher.jsx', import.meta.url), 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
const module = { exports: {} };
runInNewContext(code, { module, exports: module.exports, require: id => id === 'react' ? React : {
  Tooltip: ({ children, label }) => React.createElement('span', { title: label }, children),
  IconLightOutlineMedium: () => React.createElement('svg', { 'data-icon': 'light' }),
  IconDarkOutlineMedium: () => React.createElement('svg', { 'data-icon': 'dark' }),
} });
const { ThemeLauncher, createThemeSource } = module.exports;

for (const [preference, scheme] of [['light', 'light'], ['dark', 'dark'], ['system', 'light'], ['system', 'dark']]) {
  test(`theme shortcut toggles resolved ${scheme} from ${preference} and follows external changes`, () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>');
    const previous = new Map();
    for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })) {
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let snapshot = { preference, active: { colorScheme: scheme } };
    const listeners = new Set(), writes = [];
    const publish = (preference, colorScheme) => { snapshot = { preference, active: { colorScheme } }; for (const listener of listeners) listener(); };
    const ctx = {
      theme: { getTheme: () => snapshot, setTheme: value => { writes.push(value); publish(value, value); } },
      on: (event, listener) => { assert.equal(event, 'theme/change'); listeners.add(listener); return () => listeners.delete(listener); },
    };
    const source = createThemeSource(ctx);
    const root = createRoot(dom.window.document.getElementById('root'));
    const button = () => dom.window.document.querySelector('button');
    const click = () => React.act(() => button().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    try {
      React.act(() => root.render(React.createElement(ThemeLauncher, { theme: source })));
      assert.equal(button().getAttribute('aria-label'), scheme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
      assert.equal(listeners.size, 1);
      click();
      const target = scheme === 'dark' ? 'light' : 'dark';
      assert.deepEqual(writes, [target]);
      assert.equal(button().querySelector('svg').getAttribute('data-icon'), scheme);
      click();
      assert.deepEqual(writes, [target, scheme]);
      React.act(() => publish('system', target));
      assert.equal(button().getAttribute('aria-label'), target === 'dark' ? '切换到浅色模式' : '切换到深色模式');
      click();
      assert.equal(writes.at(-1), scheme);
    } finally {
      React.act(() => root.unmount());
      assert.equal(listeners.size, 0);
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    }
  });
}

test('embedded workbench shortcut follows the visible palette and restores its saved choice', async () => {
  const dom = new JSDOM('<iframe></iframe>', { url: 'https://workbench.test/' });
  const parent = dom.window;
  const frame = parent.document.querySelector('iframe');
  let saved = 'system';
  const writes = [];
  async function open(host, lastTheme) {
    host.location.hash = '#themeParentOrigin=https%3A%2F%2Fworkbench.test&theme=' + lastTheme;
    host.document.body.innerHTML = '<div id="root"></div>';
    const { document } = host;
    const previous = new Map();
    for (const [key, value] of Object.entries({ window: host, document, getComputedStyle: host.getComputedStyle.bind(host), IS_REACT_ACT_ENVIRONMENT: true })) {
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    inheritWorkbenchTheme(host);
    const presenter = new ThemePresenter();
    const listeners = new Set();
    const snapshot = () => ({ preference: saved, active: { colorScheme: saved === 'system' ? 'light' : saved, tokens: {} }, fontSizes: {}, fontFamilies: {} });
    const source = createThemeSource({
      theme: { getTheme: snapshot, setTheme: value => {
        saved = value;
        writes.push(value);
        presenter.apply(snapshot());
        for (const listener of listeners) listener();
      } },
      on: (_event, listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    }, host);
    const app = createRoot(document.getElementById('root'));
    await React.act(async () => {
      presenter.apply(snapshot());
      app.render(React.createElement(ThemeLauncher, { theme: source }));
    });
    const button = document.querySelector('button');
    return {
      label: () => button.getAttribute('aria-label'),
      palette: () => [document.documentElement.style.colorScheme, document.body.hasAttribute('data-ds-dark-theme')],
      toggle: () => React.act(async () => button.click()),
      inherit: theme => React.act(async () => host.dispatchEvent(new host.MessageEvent('message', {
        source: parent, origin: parent.location.origin, data: { type: 'dsh-devices:theme', theme },
      }))),
      close() {
        React.act(() => app.unmount());
        for (const [key, descriptor] of previous) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else delete globalThis[key];
        }
      },
    };
  }
  try {
    const remote = await open(frame.contentWindow, 'light');
    try {
      assert.deepEqual(remote.palette(), ['light', false]);
      await remote.inherit('dark');
      assert.deepEqual(remote.palette(), ['dark', true]);
      assert.equal(remote.label(), '切换到浅色模式');
      await remote.toggle();
      assert.deepEqual(remote.palette(), ['light', false]);
      await remote.toggle();
      assert.deepEqual(remote.palette(), ['dark', true]);
      await remote.inherit('light');
      assert.deepEqual(remote.palette(), ['dark', true]);
      assert.deepEqual(writes, ['light', 'dark']);
    } finally { remote.close(); }
    const reloaded = parent.document.body.appendChild(parent.document.createElement('iframe'));
    const restored = await open(reloaded.contentWindow, 'light');
    try { assert.deepEqual(restored.palette(), ['dark', true]); }
    finally { restored.close(); }
  } finally { dom.window.close(); }
});

test('the settings slot sends only the settings trigger to the rail and retains the usage dialog', () => {
  const source = readFileSync(new URL('../client/index.jsx', import.meta.url), 'utf8');
  const code = transformSync(source + '\nexport { SettingsLauncher };', { loader: 'jsx', format: 'cjs' }).code;
  const RailSettings = () => null;
  const UsageDialog = () => null;
  const Stub = () => null;
  const module = { exports: {} };
  runInNewContext(code, { module, exports: module.exports, require: id => {
    if (id === 'react') return { ...React, useSyncExternalStore: (_subscribe, snapshot) => snapshot() };
    if (id === './workbench-destination.mjs') return { currentWorkbenchPage: () => null };
    if (id === './workbench-sidebar.jsx') return { RailSettings };
    if (id === './usage.jsx') return { UsageDialog };
    if (id === './iconsax.jsx') return { UIIcon: Stub };
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Tooltip: Stub };
    return {};
  } });
  let opened = false;
  const tree = module.exports.SettingsLauncher({ openSettings: () => { opened = true; } });
  const [portal, usage] = React.Children.toArray(tree.props.children);
  assert.equal(tree.type, React.Fragment);
  assert.equal(portal.type, RailSettings);
  assert.equal(usage.type, UsageDialog);
  assert.equal(portal.props.children.props.children.type, 'button');
  portal.props.children.props.children.props.onClick();
  assert(opened);
});
