import { resolve } from 'node:path';

const screenshotChannel = 'benchgo-desktop:browser-copy-screenshot';
const devToolsChannel = 'benchgo-desktop:browser-devtools';

/** Clipboard writes and DevTools target only the calling window's approved guest. */
export function registerBrowserTools({ ipcMain, clipboard, BrowserWindow, WebContentsView, assertProductSender, browserGuests, screenshotChannel, devToolsChannel }) {
  const inspectors = new WeakMap();
  const guestFor = (event, lease) => {
    assertProductSender(event);
    return browserGuests.benchgoGuest(event.sender, lease);
  };
  ipcMain.handle(screenshotChannel, async (event, lease, rect) => {
    const guest = guestFor(event, lease);
    if (!rect || !['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(rect[key]) && rect[key] >= 0)
      || !rect.width || !rect.height || rect.x + rect.width > 16384 || rect.y + rect.height > 16384
      || rect.width * rect.height > 16_777_216 || guest.isLoadingMainFrame()) return false;
    const { x, y, width, height } = rect;
    const url = guest.getURL();
    const current = () => !guest.isDestroyed() && !guest.isLoadingMainFrame() && guest.getURL() === url;
    const options = { stayHidden: true, stayAwake: true };
    const capture = async region => {
      try {
        return await guest.capturePage(region, options);
      } catch {
        return undefined;
      }
    };
    let image = await capture({ x, y, width, height });
    const viewport = rect.viewport;
    if ((!image || image.isEmpty()) && current() && viewport
      && [viewport.width, viewport.height].every(size => Number.isFinite(size) && size > 0 && size <= 16384)
      && viewport.width * viewport.height <= 16_777_216) {
      // Chromium can reject a subrect while the full guest surface is available.
      let full = await capture();
      if ((!full || full.isEmpty()) && current()) {
        // A newly loaded guest may not have submitted its first compositor frame yet.
        await new Promise(resolve => setTimeout(resolve, 150));
        if (!current()) return false;
        full = await capture();
      }
      if (!full || full.isEmpty() || !current()) return false;
      const size = full.getSize();
      const scaleX = size.width / viewport.width, scaleY = size.height / viewport.height;
      const left = Math.floor(x * scaleX), top = Math.floor(y * scaleY);
      const right = Math.min(size.width, Math.ceil((x + width) * scaleX));
      const bottom = Math.min(size.height, Math.ceil((y + height) * scaleY));
      if (right <= left || bottom <= top) return false;
      image = full.crop({ x: left, y: top, width: right - left, height: bottom - top });
    }
    if (!image || image.isEmpty() || !current()) return false;
    clipboard.writeImage(image);
    return true;
  });
  ipcMain.handle(devToolsChannel, (event, lease, action, rect) => {
    const window = assertProductSender(event);
    const guest = browserGuests.benchgoGuest(event.sender, lease);
    let inspector = inspectors.get(guest);
    if (action === 'open' && !inspector) {
      const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      view.setVisible(false);
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      view.webContents.on('will-navigate', event => event.preventDefault());
      window.contentView.addChildView(view);
      inspector = { view, detached: null };
      inspectors.set(guest, inspector);
      const close = inspector.close = () => {
        if (inspectors.get(guest) !== inspector) return;
        inspectors.delete(guest);
        if (!guest.isDestroyed()) {
          guest.removeListener('destroyed', close);
          guest.closeDevTools();
        }
        const parent = inspector.detached ?? window;
        if (!parent.isDestroyed()) parent.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed()) view.webContents.close();
        if (inspector.detached && !inspector.detached.isDestroyed()) inspector.detached.destroy();
      };
      guest.once('destroyed', close);
      view.webContents.once('destroyed', close);
      try {
        guest.setDevToolsWebContents(view.webContents);
        guest.openDevTools({ mode: 'detach', activate: false });
      } catch (error) {
        close();
        throw error;
      }
    }
    if (!inspector) return;
    if (action === 'close') return inspector.close();
    if (action === 'detach' && !inspector.detached) {
      const detached = new BrowserWindow({ title: 'BenchGo · DevTools', width: 900, height: 640, show: false, autoHideMenuBar: true });
      const { view } = inspector;
      window.contentView.removeChildView(view);
      inspector.detached = detached;
      detached.contentView.addChildView(view);
      const fit = () => {
        const [width, height] = detached.getContentSize();
        view.setBounds({ x: 0, y: 0, width, height });
      };
      detached.on('resize', fit);
      detached.once('close', inspector.close);
      fit();
      view.setVisible(true);
      detached.show();
      return;
    }
    if (inspector.detached && action === 'open') {
      const { detached, view } = inspector;
      inspector.detached = null;
      detached.contentView.removeChildView(view);
      window.contentView.addChildView(view);
      detached.destroy();
    }
    if (inspector.detached || !['open', 'bounds'].includes(action)) return;
    if (!rect || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key]))) {
      inspector.view.setVisible(false);
      return;
    }
    const [contentWidth, contentHeight] = window.getContentSize();
    const zoom = event.sender.getZoomFactor();
    const x = Math.max(0, Math.round(rect.x * zoom));
    const y = Math.max(0, Math.round(rect.y * zoom));
    const width = Math.min(contentWidth - x, Math.round(rect.width * zoom));
    const height = Math.min(contentHeight - y, Math.round(rect.height * zoom));
    if (width > 0 && height > 0) inspector.view.setBounds({ x, y, width, height });
    inspector.view.setVisible(width > 0 && height > 0);
  });
}

const inputs = {
  'browser-guests.js': [
    ['devTools: !app.isPackaged,', 'devTools: true,'],
    ['    async release(owner, id) {', `    benchgoGuest(owner, id) {
        const lease = this.leases.get(id);
        if (lease?.owner !== owner || !lease.guest || lease.guest.isDestroyed()) {
            throw new Error('Sidebar browser guest is unavailable');
        }
        return lease.guest;
    }
    async release(owner, id) {`],
  ],
  'main.js': [
    ['import { app, BrowserWindow, clipboard,', 'import { app, BrowserWindow, WebContentsView, clipboard,'],
    ['    ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease) => {', `    (${registerBrowserTools.toString()})({
        ipcMain, clipboard, BrowserWindow, WebContentsView, assertProductSender, browserGuests,
        screenshotChannel: '${screenshotChannel}', devToolsChannel: '${devToolsChannel}',
    });
    ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease) => {`],
  ],
  'preload-browser.js': [
    ['        release: lease => ipcRenderer.invoke(DESKTOP_IPC.browserRelease, lease),', `        release: lease => ipcRenderer.invoke(DESKTOP_IPC.browserRelease, lease),
        copyElementScreenshot: (lease, rect) => ipcRenderer.invoke('${screenshotChannel}', lease, rect),
        devTools: (lease, action, rect) => ipcRenderer.invoke('${devToolsChannel}', lease, action, rect),`],
  ],
};

/** Compile into the packaged app using the pinned official lease and preload. */
export function browserToolsPlugin(desktop, preload = false) {
  const files = preload ? ['preload-browser.js'] : ['browser-guests.js', 'main.js'];
  const paths = new Map(files.map(file => [resolve(desktop, 'lib/types', file), file]));
  const pending = new Set();
  return {
    name: 'benchgo-browser-tools',
    buildStart() {
      for (const file of files) pending.add(file);
    },
    transform(source, id) {
      const file = paths.get(resolve(id));
      if (!file) return null;
      if (!pending.delete(file)) throw new Error(`Duplicate browser tools input: ${file}`);
      let code = source.replaceAll('\r\n', '\n');
      for (const [before, after] of inputs[file]) {
        if (code.split(before).length !== 2) throw new Error(`Official ${file} changed; review BenchGo browser tools`);
        code = code.replace(before, after);
      }
      return { code, map: null };
    },
    generateBundle() {
      if (pending.size) throw new Error(`Missing browser tools inputs: ${[...pending].join(', ')}`);
    },
  };
}

export function verifyBrowserToolsBundle(main, preload) {
  for (const channel of [screenshotChannel, devToolsChannel]) {
    if (!main.includes(channel) || !preload.includes(channel)) throw new Error(`Compiled browser tools channel missing: ${channel}`);
  }
  if (!main.includes('benchgoGuest') || !preload.includes('process.isMainFrame')) {
    throw new Error('Compiled browser tools lost the guest ownership or preload boundary');
  }
}
