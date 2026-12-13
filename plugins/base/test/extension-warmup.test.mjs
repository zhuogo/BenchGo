import test from 'node:test';
import assert from 'node:assert/strict';
import { warmDesktopExtensions } from '../client/extension-warmup.mjs';
import { showWorkbenchPage } from '../client/workbench-destination.mjs';

function fixture({ hidden = false, panel = null, manager = true, editor = true, read = async () => ({ ok: true }) } = {}) {
  const calls = [], timers = new Map();
  const document = Object.assign(new EventTarget(), { hidden, querySelector: selector => selector === '[data-composer-input]' && editor });
  const view = { document, setTimeout: (fn, delay) => timers.set(fn, delay) && fn, clearTimeout: handle => timers.delete(handle) };
  const ctx = {
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: panel }) } },
    slots: { entries: name => name === 'main' && manager ? [{ options: { key: 'plugins' }, locale: 'pluginManager' }] : [] },
    remote: { pluginManager: { listBundles(options) { calls.push(options); return read(); } } },
  };
  const dispose = warmDesktopExtensions(ctx, view);
  return {
    calls, document, dispose, timers, mountEditor() { editor = true; },
    tick() {
      assert.equal(timers.size, 1);
      const [fn] = timers.keys();
      timers.delete(fn);
      return fn();
    },
  };
}

test('desktop reads only the two built-in bundles, serially and after the editor mounts', async () => {
  const f = fixture({ editor: false, panel: 'benchgo-assistant' });
  assert.equal(f.calls.length, 0);
  await f.tick();
  assert.equal(f.calls.length, 0);
  f.mountEditor();
  await f.tick();
  assert.deepEqual(f.calls, [{ names: ['@deepseek-ai/dsh-web-app'] }]);
  await f.tick();
  assert.deepEqual(f.calls[1], { names: ['@deepseek-ai/dsh-base'] });
  assert.equal(f.timers.size, 0);
  f.dispose();
});

test('hidden windows, missing slots, other pages and a missing editor stay cold', async () => {
  for (const opts of [{ hidden: true }, { panel: 'plugins' }, { manager: false }, { editor: false }, { panel: 'schedules' }]) {
    const f = fixture(opts);
    for (let i = 0; i < 20 && f.timers.size; i++) await f.tick();
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.calls, []);
  }
  const hide = showWorkbenchPage('settings');
  try {
    const f = fixture();
    await f.tick();
    assert.deepEqual(f.calls, []);
    assert.equal(f.timers.size, 0);
  } finally { hide(); }
});

test('input or access withdrawal cancels pending work, including during the first request', async () => {
  for (const event of ['pointerdown', 'keydown', 'wheel', 'visibilitychange', 'dispose']) {
    for (const inFlight of [false, true]) {
      const gate = Promise.withResolvers();
      const f = fixture({ read: () => gate.promise });
      const started = inFlight ? f.tick() : undefined;
      if (event === 'dispose') f.dispose();
      else f.document.dispatchEvent(new Event(event));
      gate.resolve({ ok: true });
      await started;
      assert.equal(f.calls.length, Number(inFlight));
      assert.equal(f.timers.size, 0);
      f.dispose();
    }
  }
});

test('a denied or failed speculative read stops without retries', async () => {
  for (const read of [async () => ({ ok: false }), async () => { throw Error('offline'); }]) {
    const f = fixture({ read });
    await f.tick();
    assert.equal(f.timers.size, 0);
    assert.equal(f.calls.length, 1);
  }
});
