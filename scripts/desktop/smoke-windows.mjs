import { access, readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { smokePreparedRuntime } from '../../deepseek-harness/apps/desktop/scripts/smoke-prepared-runtime.ts';
import { DesktopHostProcess } from '../../deepseek-harness/apps/desktop/src/host-process.ts';
import { getInstallState } from '../../plugins/base/shared/plugin-install.mjs';
import { assertPackagedUpdateEngine } from './packaged-profile-probe.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const app = join(root, 'artifacts/windows/win-unpacked');
const resources = join(app, 'resources');
const executable = join(app, 'BenchGo.exe');
const descriptor = JSON.parse(await readFile(join(root, 'deepseek-harness/apps/desktop/.desktop-build/targets/win-x64/dsh/desktop-runtime.json')));
const compatibleEngine = JSON.parse(await readFile(join(root, 'upstream.json'))).version;
const applicationVersion = JSON.parse(await readFile(join(root, 'package.json'))).version;
await smokePreparedRuntime(join(resources, 'app.asar', 'dsh'), executable, join(resources, 'runtime'), descriptor);
// Native ESM imports expand Windows 8.3 names (GitHub's RUNNER~1 temp path).
// Give the official profile resolver the same spelling as the loaded modules.
const temporaryPath = await mkdtemp(join(tmpdir(), 'benchgo-installed-'));
const temporary = realpathSync.native(temporaryPath);
console.log('Packaged smoke profile paths:', JSON.stringify({ requested: temporaryPath, native: temporary }));
const environment = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: temporary, HOME: temporary, USERPROFILE: temporary, APPDATA: temporary, LOCALAPPDATA: temporary, DSH_TELEMETRY_DISABLED: '1' };
let host, desktopOwner;
try {
  await new Promise((resolve, reject) => {
    const child = spawn(executable, ['--expose-internals', join(resources, 'benchgo/plugin-bundle.mjs'), 'init-profile', '--resources', resources, '--runtime', join(resources, 'app.asar.unpacked/dsh')], { env: environment, stdio: 'inherit' });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Packaged Plus enrollment failed: ${code}`)));
  });
  const manifest = JSON.parse(await readFile(join(temporary, 'profiles/desktop/package.json')));
  const profile = join(temporary, 'profiles/desktop');
  const state = await getInstallState(profile);
  if (!state.managed || !state.enabled || !manifest.dependencies?.[state.bundleName]?.startsWith('link:')) throw new Error('Installed profile did not activate managed Plus');
  const officeBundle = '@deepseek-ai/dsh-office-frame-forwarding-bundle';
  if (!manifest.dsh.profile.bundles.includes(officeBundle)) throw new Error('Installed Desktop profile did not enable Office preview');
  const unpacked = join(resources, 'app.asar.unpacked');
  await access(join(unpacked, 'dsh/node_modules', officeBundle, 'package.json'));
  await access(join(unpacked, 'dsh/node_modules/@deepseek-ai/libreoffice-kit-win32-x64/prebuilds.json'));
  await access(join(unpacked, 'lib/native/win32-x64/frame-forwarding.node'));
  await readFile(join(profile, 'node_modules', state.bundleName, 'package.json'));
  const inventory = JSON.parse(await readFile(join(resources, 'app.asar.unpacked/dsh/desktop-runtime.json')));
  if (inventory.sharedPackages.some(item => item.name === 'benchgo' || item.name === '@dowork/benchgo-desktop')) throw new Error('Plugin is still locked inside the sealed engine');
  // Use the shipped default dataDir under the isolated user's home, as real installs do.
  const dataDir = join(temporary, '.benchgo');
  await mkdir(join(dataDir, 'link'), { recursive: true });
  await writeFile(join(dataDir, 'link/devices.json'), JSON.stringify({ host: '127.0.0.1', port: 0 }));
  const probe = join(profile, 'packaging-probe.mjs');
  await writeFile(probe, await readFile(new URL('./packaged-profile-probe.mjs', import.meta.url)));
  await writeFile(join(profile, 'cordis.patch.yml'), `- id: webserver\n  config:\n    host: 127.0.0.1\n    port: 0\n- insert:\n    - id: benchgo-packaging-probe\n      name: ${JSON.stringify(probe)}\n`);
  const { createDesktopWorkbenchOwner } = await import(pathToFileURL(join(resources, 'benchgo/workbench-desktop.mjs')).href);
  const { readWorkbenchInstallation, requestWorkbenchControl, workbenchPaths } = await import(pathToFileURL(join(resources, 'benchgo/shared/workbench-installation.mjs')).href);
  const workbench = { home: temporary };
  const installation = await readWorkbenchInstallation(workbench);
  if (installation?.kind !== 'desktop') throw new Error('Packaged desktop workbench was not registered');
  desktopOwner = await createDesktopWorkbenchOwner({ paths: workbenchPaths(workbench), installation });
  const publishDesktopReady = async ready => {
    await desktopOwner.publish({ url: ready.url, inspect: () => host.inspectQuit() });
    const status = await requestWorkbenchControl(installation, workbench);
    const browserUrl = new URL(ready.url).searchParams.get('token') ? ready.url : undefined;
    if (status.kind !== 'desktop' || status.url !== browserUrl) throw new Error('Packaged desktop readiness status did not match the Host authentication mode');
  };
  const makeHost = () => new DesktopHostProcess(executable, join(resources, 'app.asar', 'dsh'), profile, {
    environment,
    primaryRuntime: join(resources, 'runtime/primary-runtime'),
    packageManager: { pnpm: join(resources, 'runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs'), nodeBin: join(resources, 'runtime/bin') },
    frameReceiverPath: join(unpacked, 'lib/native/win32-x64/frame-forwarding.node'),
  });
  host = makeHost();
  let deadline;
  let ready;
  try { ready = await Promise.race([host.start(), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Packaged Plus Host startup exceeded 120 seconds')), 120_000); })]); }
  finally { clearTimeout(deadline); }
  await publishDesktopReady(ready);
  if (!ready.authenticationCookie) throw new Error('Packaged Host did not provide an authentication cookie');
  const call = async (path, input) => {
    const result = await fetch(new URL(path, ready.url), { method: 'POST', headers: { cookie: ready.authenticationCookie, 'content-type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(15_000) });
    const body = await result.text();
    if (!result.ok || !result.headers.get('content-type')?.includes('application/json')) throw new Error(`Packaged ${path} ${input.action ?? ''} returned HTTP ${result.status}: ${body.slice(0, 500)}`);
    return JSON.parse(body);
  };
  const assertProfile = async () => {
    const report = await call('/api/benchgo-packaging-probe', {});
    if (report.modules.length !== 5 || report.modules.some(row => !row.available || row.state !== 2)) throw new Error(`Packaged module activation failed: ${JSON.stringify(report)}`);
    await call('/api/commander/assistant', { action: 'state' });
    const boot = ready.injections?.find(item => item.kind === 'global' && item.name === '__DSH_BOOT__')?.value;
    if (!boot?.entries?.some(entry => entry.id === 'benchgo-plugin') || boot.entries.some(entry => entry.id === 'benchgo')) throw new Error('Packaged unified BenchGo client registration is missing or uses the retired id');
    const updates = await call('/api/commander/updates', { action: 'status' });
    assertPackagedUpdateEngine(updates, inventory.release.version, compatibleEngine);
    if ((await getInstallState(profile)).appVersion !== applicationVersion) throw new Error('Packaged profile application version differs from the installed application');
  };
  await assertProfile();
  const status = await call('/api/commander-link', { action: 'status' });
  if (status.enabled !== true || status.host !== '127.0.0.1' || !(status.port > 0) || status.error !== null) throw new Error(`Packaged Link listener failed: ${JSON.stringify(status)}`);
  const sidebarCall = input => call('/api/commander', input);
  const sidebar = await sidebarCall({ action: 'state' });
  if (!Array.isArray(sidebar.projects) || !Array.isArray(sidebar.sessions)) throw new Error('Packaged sidebar state is incomplete');
  const recent = await sidebarCall({ action: 'ensureRecent' });
  if (!recent.workspaceId || !recent.path || !(await sidebarCall({ action: 'state' })).projects.some(project => project.id === recent.workspaceId)) throw new Error('Packaged sidebar could not recover its recent workspace');
  const fontManifest = JSON.parse(await readFile(join(state.directory, 'node_modules/benchgo-plugin/assets/fonts/manifest.json')));
  const font = await fetch(new URL('/api/commander-fonts/' + fontManifest[0].file, ready.url), { headers: { cookie: ready.authenticationCookie } });
  if (!font.ok || Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString() !== 'wOF2') throw new Error('Packaged sidebar font could not be loaded');
  console.log('Packaged authenticated sidebar state, recent workspace recovery and font asset passed.');
  const lockPath = join(dataDir, 'owner.lock');
  const owner = JSON.parse(await readFile(lockPath, 'utf8'));
  if (owner.host !== hostname() || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || owner.pid === process.pid) throw new Error('Unexpected packaged Host owner record');
  process.kill(owner.pid, 'SIGKILL');
  const exitedBy = Date.now() + 15_000;
  for (;;) {
    try { process.kill(owner.pid, 0); }
    catch (error) { if (error.code === 'ESRCH') break; throw error; }
    if (Date.now() > exitedBy) throw new Error('Killed packaged Host did not exit');
    await delay(50);
  }
  // The old Host is dead; keep the legacy lock format to exercise existing installations.
  host = undefined;
  await writeFile(lockPath, JSON.stringify({ pid: owner.pid, host: owner.host }));
  const fixture = { version: 1, sessions: [{ id: 'crash-recovery-check', provider: 'codex', cwd: temporary, status: 'disconnected', archived: false, cursor: 0, events: [], receipts: {}, pendingApprovals: [], nativeId: 'preserved-native-handle' }] };
  const saved = JSON.stringify(fixture);
  await writeFile(join(dataDir, 'sessions.json'), saved);
  host = makeHost();
  try { ready = await Promise.race([host.start(), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Packaged Host crash recovery exceeded 120 seconds')), 120_000); })]); }
  finally { clearTimeout(deadline); }
  await publishDesktopReady(ready);
  if (!ready.authenticationCookie) throw new Error('Recovered packaged Host did not provide an authentication cookie');
  await assertProfile();
  const recovered = await sidebarCall({ action: 'state' });
  if (!recovered.sessions.some(session => session.id === 'crash-recovery-check' && session.nativeId === 'preserved-native-handle')) throw new Error('Packaged Host lost sessions after crash recovery');
  if (await readFile(join(dataDir, 'sessions.json'), 'utf8') !== saved) throw new Error('Crash recovery rewrote saved sessions');
  if (!(await sidebarCall({ action: 'ensureRecent' })).workspaceId) throw new Error('Packaged sidebar recent workspace failed after crash recovery');
  console.log('Packaged Host forced-exit recovery with legacy owner.lock, default user dataDir and preserved sessions passed.');
  if (await host.updateTasks('lock')) throw new Error('Packaged Host unexpectedly has active work before the update shutdown probe');
  await host.stop(true);
  host = undefined;
  console.log('Packaged Host update admission lock, graceful exit and shutdown acknowledgement passed.');
  console.log('Packaged DSH runtime, offline Plus enrollment and authenticated Link management passed.');
} finally {
  try { await host?.stop(); }
  finally {
    try { await desktopOwner?.dispose(); }
    finally { await rm(temporary, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); }
  }
}
