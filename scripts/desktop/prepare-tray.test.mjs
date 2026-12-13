import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { prepareTrayInput, prepareApplicationMenuInput, trayLabelsPlugin, prepareDesktopTray, verifyTrayBundle } from './prepare-tray.mjs';
import { verifyUpdateBridgeBundle } from './prepare-update-bridge.mjs';
import { verifyBrowserStorageBundle } from './prepare-browser-storage.mjs';
import { attachWorkbenchRail } from './prepare-workbench-rail.mjs';
import { railSpans } from '../../plugins/base/client/workbench-rail-geometry.mjs';
import config, { verifyPackagedEnrollment } from './electron-builder.config.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const trayPath = join(root, 'deepseek-harness/apps/desktop/lib/types/tray.js');
const mainInputPath = join(root, 'deepseek-harness/apps/desktop/lib/types/main.js');

test('Windows rail shape follows the toolbar and native window state', () => {
  const window = new EventEmitter();
  const shapes = [], states = [];
  let fullscreen = false, maximized = false;
  window.webContents = Object.assign(new EventEmitter(), {
    send: (_channel, state) => states.push(state),
  });
  Object.assign(window, {
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    isMaximized: () => maximized,
  });
  const position = attachWorkbenchRail(window, (rail, pinned) => shapes.push(pinned ? null : rail));
  position({ top: 75, height: 200 });
  const hits = (x, y) => railSpans(y, 900, 700, shapes.at(-1)).some(([left, right]) => x >= left && x < right);
  assert(hits(0, 180));
  assert(!hits(46, 0));
  assert(hits(46, 8));
  for (const [near, far] of [[74, 64], [276, 286]]) {
    assert(hits(40, near), 'Root is attached to the frame at each end');
    assert(!hits(40, far), 'Root tapers at each end');
    assert(!hits(23, near), 'Outside the shoulder, the hidden grip leaves desktop exposed');
    assert(hits(46, far), 'The main frame retains its edge');
  }
  position({ top: 75, height: 200, grip: true });
  assert(hits(23, 68));
  assert(!hits(10, 68));
  position({ top: -100, height: 200 });
  assert.equal(shapes.length, 3);
  window.webContents.emit('did-start-navigation', { isMainFrame: false, isInPlace: false });
  assert.equal(shapes.length, 3, 'An iframe navigation keeps the current rail region');
  window.webContents.emit('did-start-navigation', { isMainFrame: true, isInPlace: true });
  assert.equal(shapes.length, 3, 'Same-document navigation keeps the current rail region');
  fullscreen = true;
  window.emit('enter-full-screen');
  assert.equal(shapes.at(-1), null);
  fullscreen = false;
  window.emit('leave-full-screen');
  assert(hits(23, 68));
  maximized = true;
  window.emit('maximize');
  assert.equal(shapes.at(-1), null);
  assert.equal(states.at(-1), true);
  maximized = false;
  window.emit('unmaximize');
  window.webContents.emit('did-start-navigation', { isMainFrame: true, isInPlace: false });
  assert.equal(shapes.at(-1), undefined);
  position(null);
  assert.equal(shapes.at(-1), undefined);
});

test('packaged enrollment resources must exactly match the reviewed source', async t => {
  const resources = await mkdtemp(join(tmpdir(), 'benchgo-enrollment-resources-'));
  t.after(() => rm(resources, { recursive: true, force: true }));
  await mkdir(join(resources, 'benchgo/shared'), { recursive: true });
  for (const mapping of config.extraResources.filter(item => typeof item === 'object' && item.to?.startsWith('benchgo/') && item.to.endsWith('.mjs'))) {
    await copyFile(mapping.from, join(resources, mapping.to));
  }
  await verifyPackagedEnrollment(resources);
  await writeFile(join(resources, 'benchgo/shared/plugin-install.mjs'), 'old bundled registration');
  await assert.rejects(verifyPackagedEnrollment(resources), /differs from source: benchgo\/shared\/plugin-install/);
});

test('upstream tray anchor changes or duplicates stop compilation', async () => {
  const source = await readFile(trayPath, 'utf8');
  assert.ok(prepareTrayInput(source.replaceAll('\n', '\r\n')).includes("id === 'zh-CN' ? '主窗口'"));
  for (const invalid of [source.replace('messages.openApplication', 'messages.openWindow'), source.replace('this.options.quit();', 'this.options.exit();'), source.replace('messages.aboutProduct', 'messages.aboutMenu'), source + source]) {
    assert.throws(() => prepareTrayInput(invalid), /Official tray changed/);
  }
});

test('compile transform only accepts the exact official tray input and exactly once', async () => {
  const source = await readFile(trayPath, 'utf8');
  const plugin = trayLabelsPlugin(trayPath);
  plugin.buildStart();
  assert.equal(plugin.transform(source, trayPath + '.other'), null);
  assert.throws(() => plugin.generateBundle(), /got 0/);
  assert.ok(plugin.transform(source, trayPath).code.includes('Main Window'));
  plugin.generateBundle();
  plugin.transform(source, trayPath);
  assert.throws(() => plugin.generateBundle(), /got 2/);
});

test('application menu uses BenchGo branding and the managed restart path', async () => {
  const source = await readFile(mainInputPath, 'utf8');
  const code = prepareApplicationMenuInput(source);
  assert.equal((code.match(/currentDesktopLocale\(\)\.id === 'zh-CN' \? '关于 BenchGo' : 'About BenchGo'/g) ?? []).length, 2);
  assert.match(code, /title: locale\.id === 'zh-CN' \? '关于 BenchGo' : 'About BenchGo', message: 'BenchGo'/);
  assert.match(code, /https:\/\/benchgo\.cn/);
  assert.doesNotMatch(code, /\{ label: currentDesktopLocale\(\)\.messages\.checkUpdatesMenu/);
  assert.match(code, /currentDesktopLocale\(\)\.messages\.cliCommandMenu/);
  assert.equal((code.match(/currentDesktopLocale\(\)\.id === 'zh-CN' \? '重启' : 'Restart'/g) ?? []).length, 1);
  assert.ok(code.indexOf('currentDesktopLocale().messages.cliCommandMenu') < code.indexOf("currentDesktopLocale().id === 'zh-CN' ? '重启' : 'Restart'"));
  assert.ok(code.indexOf("currentDesktopLocale().id === 'zh-CN' ? '重启' : 'Restart'") < code.indexOf("{ role: 'quit'"));
  assert.doesNotMatch(code, /currentDesktopLocale\(\)\.messages\.restartAppHostMenu, click/);
});

test('the actual main bundle preserves show, quit, relabel and disposal through package mapping', async t => {
  const output = await mkdtemp(join(tmpdir(), 'benchgo-tray-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const localEngine = await realpath(join(root, 'deepseek-harness'));
  // A worktree may share an already built dependency installation. Rolldown
  // resolves package lib/ files itself, outside Node's test resolution hooks.
  const engine = dirname(await realpath(join(localEngine, 'node_modules')));
  if (engine !== localEngine) {
    const pin = directory => execFileSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.equal(pin(engine), pin(localEngine), 'shared official build must match the worktree engine pin');
  }
  const officialTray = join(engine, 'apps/desktop/lib/types/tray.js');
  const officialMain = join(engine, 'apps/desktop/lib/main.js');
  const officialPreload = join(engine, 'apps/desktop/lib/preload-app.cjs');
  const originals = await Promise.all([readFile(officialTray), readFile(officialMain), readFile(officialPreload)]);
  const built = await prepareDesktopTray(dirname(engine), join(output, 'compiled'));
  const code = await readFile(built, 'utf8');
  verifyTrayBundle(code);
  const preload = await readFile(join(output, 'compiled/preload-app.cjs'), 'utf8');
  verifyUpdateBridgeBundle(code);
  verifyUpdateBridgeBundle(preload, true);
  assert.match(code, /About BenchGo/);
  assert.match(code, /https:\/\/benchgo\.cn/);
  assert.doesNotMatch(code, /messages\.checkUpdatesMenu/);
  assert.match(code, /messages\.cliCommandMenu/);
  assert.ok(code.includes('重启') && code.includes('Restart'));
  assert.match(code, /createWelcomeWindow\(\{[\s\S]*?platform: process\.platform/);
  const section = code.match(/[/][/]#region [^\n]*lib[/]types[/]tray\.js\n([\s\S]*?)[/][/]#endregion/)[1];
  let nativeTray;
  class Tray {
    constructor(icon) { this.icon = icon; this.events = {}; nativeTray = this; }
    on(event, handler) { this.events[event] = handler; }
    setToolTip(value) { this.tooltip = value; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyed = true; }
  }
  const DesktopTray = runInNewContext(section + '\nDesktopTray;', { Tray, nativeImage: { createFromPath: path => path }, Menu: { buildFromTemplate: items => items } });
  let locale = { id: 'zh-CN', messages: { aboutProduct: 'DeepSeek Harness', openApplication: 'upstream-open', quitApplication: 'upstream-quit' } };
  let opened = 0; let quit = 0;
  const tray = new DesktopTray({ iconPath: 'tray.ico', locale: () => locale, open: () => opened++, quit: () => quit++ });
  assert.equal(nativeTray.menu[0].label, '主窗口');
  assert.equal(nativeTray.menu[1].type, 'separator');
  assert.equal(nativeTray.menu[2].label, '退出');
  assert.equal(nativeTray.tooltip, 'BenchGo');
  nativeTray.events.click(); nativeTray.menu[0].click(); nativeTray.menu[2].click();
  assert.equal(opened, 2); assert.equal(quit, 1);
  locale = { ...locale, id: 'en' }; tray.relabel();
  assert.equal(nativeTray.menu[0].label, 'Main Window');
  assert.equal(nativeTray.menu[2].label, 'Quit');
  tray.dispose(); assert.equal(nativeTray.destroyed, true);
  assert.deepEqual(await Promise.all([readFile(officialTray), readFile(officialMain), readFile(officialPreload)]), originals);
  // Exercise the same staged file mapping and ASAR extraction as the installer.
  const app = join(output, 'app');
  await mkdir(join(app, 'lib'), { recursive: true });
  await writeFile(join(app, 'lib/main.js'), code);
  await writeFile(join(app, 'lib/preload-app.cjs'), preload);
  const require = createRequire(join(engine, 'apps/desktop/package.json'));
  const { createPackage, extractFile } = createRequire(require.resolve('app-builder-lib'))('@electron/asar');
  await createPackage(app, join(output, 'app.asar'));
  const packedMain = extractFile(join(output, 'app.asar'), 'lib/main.js').toString('utf8');
  const packedPreload = extractFile(join(output, 'app.asar'), 'lib/preload-app.cjs').toString('utf8');
  verifyTrayBundle(packedMain);
  verifyUpdateBridgeBundle(packedMain);
  verifyUpdateBridgeBundle(packedPreload, true);
  verifyBrowserStorageBundle(packedMain, packedPreload);
  const browserSection = packedMain.match(/[/][/]#region [^\n]*lib[/]types[/]browser-guests\.js\n([\s\S]*?)[/][/]#endregion/)[1];
  const configuredPartitions = [];
  const DesktopBrowserGuests = runInNewContext(browserSection + '\nDesktopBrowserGuests;', {
    randomUUID,
    session: { fromPartition: partition => {
      configuredPartitions.push(partition);
      return {
        setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
        setDisplayMediaRequestHandler() {}, on() {}, webRequest: { onBeforeRequest() {} },
      };
    } },
  });
  const browser = new DesktopBrowserGuests(() => undefined);
  const owner = {};
  const first = browser.acquire(owner);
  await browser.release(owner, first.lease);
  const second = browser.acquire({});
  const afterRestart = new DesktopBrowserGuests(() => undefined).acquire({});
  assert.notEqual(first.lease, second.lease);
  assert.match(first.partition, /^persist:benchgo-sidebar-browser$/);
  assert.equal(second.partition, first.partition);
  assert.equal(afterRestart.partition, first.partition);
  assert.deepEqual(configuredPartitions, [first.partition, first.partition]);
  assert.throws(() => verifyTrayBundle(code.replace('label: id === "zh-CN" ? "主窗口" : "Main Window"', 'label: messages.openApplication')), /missing localized/);
  assert.throws(() => verifyTrayBundle(code.replace('setToolTip("BenchGo")', 'setToolTip(messages.aboutProduct)')), /missing localized/);
});

test('formal Windows packaging stages the compiled main inside the app dir only while files are collected', async () => {
  const source = await readFile(new URL('./package-windows.mjs', import.meta.url), 'utf8');
  assert.ok(source.indexOf("await pm(['run', 'build:official'])") < source.indexOf("await run([join(root, 'scripts/desktop/prepare-tray.mjs')]"));
  assert.ok(source.indexOf('prepare-tray.mjs') < source.indexOf("await pm(['exec', 'electron-builder'"));
  assert.equal(config.files.includes('lib/main.js'), true);
  assert.equal(config.files.some(file => typeof file === 'object' && file.to === 'lib/main.js'), false);
  assert.equal(typeof config.beforePack, 'function');
  assert.equal(typeof config.afterAllArtifactBuild, 'function');
  const configSource = await readFile(new URL('./electron-builder.config.mjs', import.meta.url), 'utf8');
  assert.ok(configSource.indexOf('await copyFile(stagedMain, desktopMain)') < configSource.indexOf('config.afterAllArtifactBuild'));
  assert.match(configSource, /afterAllArtifactBuild[\s\S]*writeFile\(desktopMain, officialMainBytes\)/);
  assert.match(configSource, /process\.once\('exit'/);
});
