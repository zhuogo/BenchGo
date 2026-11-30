import assert from 'node:assert/strict';
import test from 'node:test';
import { registerBrowserTools } from './prepare-browser-tools.mjs';

test('element screenshot crops the full guest surface if Chromium cannot capture the region', async () => {
  const handlers = new Map();
  const captured = { isEmpty: () => false };
  const writes = [];
  const calls = [];
  let url = 'https://example.org/';
  let navigateDuringCapture = false;
  let rejectRegion = false;
  let fullFramePending = true;
  const guest = {
    getURL: () => url, isDestroyed: () => false, isLoadingMainFrame: () => false,
    capturePage(region) {
      calls.push(region);
      if (region) {
        const error = new Error('UnknownVizError');
        if (rejectRegion) return Promise.reject(error);
        throw error;
      }
      if (navigateDuringCapture) url = 'https://example.org/next';
      if (fullFramePending) {
        fullFramePending = false;
        return Promise.resolve({ isEmpty: () => true });
      }
      return Promise.resolve({
        isEmpty: () => false, getSize: () => ({ width: 320, height: 160 }),
        crop(rect) {
          assert.deepEqual(rect, { x: 20, y: 40, width: 300, height: 120 });
          return captured;
        },
      });
    },
  };
  const sender = {};
  registerBrowserTools({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    clipboard: { writeImage: image => writes.push(image) },
    assertProductSender: event => assert.equal(event.sender, sender),
    browserGuests: { benchgoGuest: (owner, lease) => { assert.equal(owner, sender); assert.equal(lease, 'fixture'); return guest; } },
    screenshotChannel: 'capture', devToolsChannel: 'devtools',
  });
  const region = { x: 10, y: 20, width: 151, height: 61 };
  const request = () => handlers.get('capture')({ sender }, 'fixture', { ...region, viewport: { width: 160, height: 80 } });
  assert.equal(await request(), true);
  assert.deepEqual(calls, [region, undefined, undefined]);
  assert.deepEqual(writes, [captured]);
  rejectRegion = true;
  assert.equal(await request(), true);
  assert.deepEqual(calls, [region, undefined, undefined, region, undefined]);
  navigateDuringCapture = true;
  assert.equal(await request(), false);
  assert.deepEqual(writes, [captured, captured]);
});
