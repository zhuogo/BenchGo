import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWindowsRailShape } from './workbench-rail-win32.mjs';

const positionChannel = 'benchgo-desktop:rail-position';
const windowStateChannel = 'benchgo-desktop:rail-window-state';

export function attachWorkbenchRail(window, apply = createWindowsRailShape(window)) {
  let rail;
  const update = () => {
    if (!window.isDestroyed()) apply(rail, window.isFullScreen() || window.isMaximized());
  };
  const sync = () => {
    update();
    if (!window.isDestroyed()) window.webContents.send(windowStateChannel, window.isMaximized());
  };
  for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) window.on(event, sync);
  let pending;
  const schedule = () => {
    pending ??= setImmediate(() => { pending = undefined; update(); });
  };
  for (const event of ['resize', 'move', 'restore', 'show']) window.on(event, schedule);
  // Device Center loads an iframe in the same window. Only replacing the
  // primary document invalidates the resident workbench rail coordinates.
  window.webContents.on('did-start-navigation', (details, _url, isInPlace, isMainFrame) => {
    if ((details.isMainFrame ?? isMainFrame) && !(details.isInPlace ?? isInPlace)) {
      rail = undefined;
      update();
    }
  });
  window.webContents.on('did-finish-load', sync);
  update();
  return value => {
    if (value === null) rail = undefined;
    else if (value && Number.isFinite(value.top) && Number.isFinite(value.height) &&
      value.top >= 0 && value.top <= 10000 && value.height > 0 && value.height <= 620) {
      rail = { top: value.top, height: value.height, grip: value.grip === true };
    } else return;
    update();
  };
}

export function workbenchRailPlugin(path, preload = false) {
  const target = resolve(path);
  const anchor = preload ? '        protocolVersion: 1,' : '    const textures = createDesktopSharedTextures';
  const mainWindow = '        const window = createWindow(appPreload, false, true);';
  const after = preload ? `        workbenchRail: process.platform === 'win32' ? {
            position: (top, height, grip) => { void ipcRenderer.invoke('${positionChannel}', { top, height, grip: grip === true }).catch(() => {}); },
            clear: () => { void ipcRenderer.invoke('${positionChannel}', null).catch(() => {}); },
        } : undefined,
${anchor}` : `    const benchgoRails = new WeakMap();
    ipcMain.handle('${positionChannel}', (event, value) => {
        const window = assertProductSender(event);
        benchgoRails.get(window)?.(value);
    });
${anchor}`;
  return {
    name: preload ? 'benchgo-workbench-rail-preload' : 'benchgo-workbench-rail-main',
    transform(source, id) {
      if (resolve(id) !== target) return null;
      let code = source.replaceAll('\r\n', '\n');
      if (code.split(anchor).length !== 2 || (!preload && code.split(mainWindow).length !== 2)) {
        throw Error('Official desktop changed: review the BenchGo rail integration');
      }
      const helper = preload ? `ipcRenderer.on('${windowStateChannel}', (_event, maximized) => {
    document.documentElement?.toggleAttribute('data-benchgo-maximized', maximized === true);
});` : `import { attachWorkbenchRail as attachBenchgoRail } from ${JSON.stringify(fileURLToPath(import.meta.url))};`;
      if (!preload) code = code.replace(mainWindow, `${mainWindow}\n        if (process.platform === 'win32') benchgoRails.set(window, attachBenchgoRail(window));`);
      return { code: helper + '\n' + code.replace(anchor, after), map: null };
    },
  };
}
