/** Run only through a verified SSH channel. Final stdout JSON is a private protocol response. */
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
const source = process.argv[2] ?? 'mirror', operation = process.argv[3] ?? 'connect';
const [groupClientKey, clientName, groupId] = process.argv.slice(4);
const assets = dirname(fileURLToPath(import.meta.url));
const archive = join(assets, 'server-seed.tar.gz');
const base = join(homedir(), '.local/share/benchgo/server');
const stateFile = join(base, 'installation.json'), ownerFile = join(base, 'owner.json');
const registry = source === 'mirror' ? 'https://registry.npmmirror.com' : 'https://registry.npmjs.org';
const wait = ms => new Promise(r => setTimeout(r, ms));
const present = async path => { try { await readFile(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
async function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, DSH_TELEMETRY_DISABLED: '1', npm_config_registry: registry }, stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-12000); });
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0) return resolve(output);
      const detail = output.trim();
      reject(new Error((command === 'systemctl' ? '服务器服务操作' : '安装依赖') + '失败（' + code + '）' + (detail ? '：\n' + detail : '')));
    });
  });
}
async function atomic(path, value) { const tmp = path + '.' + randomUUID() + '.tmp'; await writeFile(tmp, value, { mode: 0o600 }); await rename(tmp, path); }
async function freePort() { const server = createServer(); await new Promise((r, j) => { server.once('error', j); server.listen(0, '127.0.0.1', r); }); const port = server.address().port; await new Promise(r => server.close(r)); return port; }
if (import.meta.main) await install();

async function install() {
  if (!['mirror', 'github'].includes(source) || !['connect', 'update'].includes(operation)) throw new Error('无效的服务器安装参数');
  const manifest = JSON.parse(await readFile(join(assets, 'manifest.json'), 'utf8'));
  if (manifest.schemaVersion !== 1 || !/^[0-9a-f]{64}$/.test(manifest.sha256) || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(manifest.harnessVersion) || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(manifest.pluginVersion)) throw new Error('服务器安装清单无效');
  if (createHash('sha256').update(await readFile(archive)).digest('hex') !== manifest.sha256) throw new Error('服务器插件包校验失败');
  await mkdir(base, { recursive: true, mode: 0o700 });
  let installed; try { installed = JSON.parse(await readFile(stateFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const lock = join(base, 'install.lock');
  try { await mkdir(lock, { mode: 0o700 }); } catch (e) { if (e.code === 'EEXIST') throw new Error('已有服务器安装正在进行，请稍后重试'); throw e; }
  let requireAssistant = false;
  try {
    if (!installed || operation === 'update') {
      if (installed && installed.harnessVersion !== manifest.harnessVersion) throw new Error('此包需要升级服务器引擎，请由维护者处理，现有数据已保留');
      const runtime = join(base, 'runtimes', manifest.harnessVersion);
      if (!(await present(join(runtime, 'node_modules/@deepseek-ai/dsh/package.json')))) {
        process.stderr.write('安装固定版本 Harness…\n');
        await mkdir(runtime, { recursive: true, mode: 0o700 });
        await atomic(join(runtime, 'package.json'), JSON.stringify({ private: true, dependencies: {
          '@deepseek-ai/dsh': manifest.harnessVersion,
          '@deepseek-ai/dsh-atomic-write': manifest.harnessVersion,
          '@deepseek-ai/dsh-llm': manifest.harnessVersion
        } }));
        await run('npm', ['install', '--prefix', runtime, '--omit=dev', '--no-audit', '--no-fund', '--registry', registry]);
      }
      const incoming = join(base, '.seed-' + randomUUID()); await mkdir(incoming, { mode: 0o700 });
      try {
        await run('tar', ['-xzf', archive, '-C', incoming, '--no-same-owner', '--no-same-permissions']);
        const helper = await import(pathToFileURL(join(incoming, 'node_modules/benchgo-plugin/shared/plugin-install.mjs')).href);
        const profile = join(base, 'home/profiles/web');
        const dataDir = installed?.dataDir ?? join(base, 'data');
        if (!(await present(join(profile, 'package.json')))) {
          const boot = await import(pathToFileURL(join(runtime, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js')).href);
          const { PROFILE_TEMPLATES } = await import(pathToFileURL(join(runtime, 'node_modules/@deepseek-ai/dsh-official-bundles/lib/index.js')).href);
          const defaults = helper.firstInstallTools(PROFILE_TEMPLATES.web.bundles);
          const patchPath = join(profile, 'cordis.patch.yml');
          await mkdir(profile, { recursive: true, mode: 0o700 });
          if (!(await present(patchPath))) {
            await writeFile(patchPath, `${JSON.stringify([
              { id: 'commander', config: { dataDir } },
              { id: 'commander-link', config: { directory: join(dataDir, 'link') } },
              { id: 'session-telemetry-otel', disabled: true },
              defaults.patch,
            ], null, 2)}\n`, { flag: 'wx', mode: 0o600 });
          }
          boot.initProfile(profile, defaults.bundles);
        }
        const release = await helper.prepareRelease({ directory: incoming, root: join(profile, '.benchgo/releases'), version: manifest.pluginVersion, runtime });
        let previousVersion;
        const webPort = installed?.webPort ?? await freePort(), port = installed?.port ?? await initializeServerLink(join(dataDir, 'link'));
        if (installed) {
          previousVersion = (await helper.getInstallState(profile)).version ?? installed.pluginVersion;
          const active = await authorize(installed, false);
          const state = await linkJson(installed, '/link/api/rpc', { action: 'state' }, active.token);
          await ownerAdmin(installed, { action: 'revoke', id: active.deviceId });
          if (state.sessions?.some(session => session.running)) throw new Error('服务器有任务运行中，请结束后再升级');
          const modules = await ownerRequest(installed, '/api/benchgo/modules').catch(() => null);
          const guard = await lstat(join(dataDir, 'assistant/owner-guard.lock')).catch(error => { if (error.code !== 'ENOENT') throw error; });
          requireAssistant = modules?.modules?.superagent?.available === true || guard?.isFile() && guard.size === 0;
        }
        await helper.activateRelease({ profile, runtime, release, enabled: true, appVersion: null, migrateLegacy: true });
        if (previousVersion) await atomic(join(dataDir, 'update-restart.json'), JSON.stringify({
          previous: previousVersion, target: manifest.pluginVersion, assistant: requireAssistant, requested: true,
        }));
        installed = { schemaVersion: 1, harnessVersion: manifest.harnessVersion, pluginVersion: manifest.pluginVersion, runtime, profile, dataDir, webPort, port };
        await atomic(stateFile, JSON.stringify(installed));
        const launcher = '(' + launchServer.toString() + ')(' + [process.execPath, runtime, ownerFile, base, webPort, dataDir].map(value => JSON.stringify(value)).join(',') + ', ' + recoverAssistantGuard.toString() + ');';
        await atomic(join(base, 'start.mjs'), launcher);
        const units = join(homedir(), '.config/systemd/user'); await mkdir(units, { recursive: true, mode: 0o700 });
        const quote = value => JSON.stringify(String(value)).replaceAll('%', '%%');
        // The launcher forwards graceful signals; mixed avoids also signalling its child directly.
        const unit = ['[Unit]', 'Description=BenchGo server', 'After=network-online.target', '', '[Service]', 'Type=simple', 'KillMode=mixed', 'UMask=0077', 'WorkingDirectory=' + base, 'ExecStart=' + quote(process.execPath) + ' ' + quote(join(base, 'start.mjs')), 'Environment=' + quote('PATH=' + process.env.PATH), 'Restart=on-failure', 'RestartSec=3', '', '[Install]', 'WantedBy=default.target', ''].join('\n');
        await atomic(join(units, 'benchgo.service'), unit);
        await run('systemctl', ['--user', 'daemon-reload']); await run('systemctl', ['--user', 'enable', 'benchgo.service']);
        await rm(ownerFile, { force: true }); await run('systemctl', ['--user', 'restart', 'benchgo.service']);
      } finally { await rm(incoming, { recursive: true, force: true }); }
    } else { process.stderr.write('复用已安装的 BenchGo…\n'); await run('systemctl', ['--user', 'start', 'benchgo.service']); }
    if (operation === 'update') await waitForUpdatedService(installed.port, () => ownerAdmin(installed, { action: 'status' }), wait, async () => {
      const state = await ownerRequest(installed, '/api/commander', { action: 'state' });
      if (!Array.isArray(state.projects) || !Array.isArray(state.sessions)) throw new Error('服务器工作台状态异常');
      const update = await ownerRequest(installed, '/api/commander/updates', { action: 'status' });
      if (update.current?.plugin !== installed.pluginVersion || update.restartRequired) throw new Error('服务器尚未加载目标功能包');
      if (requireAssistant) {
        const modules = await ownerRequest(installed, '/api/benchgo/modules');
        if (modules?.modules?.superagent?.available !== true) throw new Error('服务器总助手尚未就绪');
        const assistant = await ownerRequest(installed, '/api/commander/assistant', { action: 'state' });
        if (!assistant.state || !assistant.config) throw new Error('服务器总助手状态异常');
      }
    });
    const result = operation === 'update' ? { port: installed.port, pin: createHash('sha256').update(new X509Certificate(JSON.parse(await readFile(join(installed.dataDir, 'link/tls.json'), 'utf8')).cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64') } :
      await authorize(installed, true, groupClientKey ? { groupClientKey, name: clientName, ...(groupId ? { groupId } : {}) } : undefined);
    const linger = await run('loginctl', ['show-user', String(process.getuid()), '--property=Linger', '--value']).catch(() => 'unknown');
    process.stdout.write(JSON.stringify({ ...result, version: installed.pluginVersion, persistent: linger.trim() === 'yes', ...(linger.trim() !== 'yes' ? { warning: '系统尚未启用用户常驻服务，退出所有 SSH 会话后服务可能停止；维护者可执行 loginctl enable-linger 用户名' } : {}) }) + '\n');
  } finally { await rm(lock, { recursive: true, force: true }); }
}

export async function waitForUpdatedService(port, readStatus, pause = wait, verifyWorkbench) {
  const deadline = Date.now() + 180_000;
  let readinessError;
  for (let attempt = 0; attempt < 360 && Date.now() < deadline; attempt++) {
    const status = await readStatus().catch(() => null);
    if (status?.enabled && status.port === port && status.host === '127.0.0.1') {
      try { await verifyWorkbench?.(); return; }
      catch (error) { readinessError = error; }
    }
    await pause(500);
  }
  throw new Error('服务器升级后未正常就绪，服务可能仍在启动，请查看服务日志' + (readinessError ? '（' + readinessError.message + '）' : ''));
}

/** The managed systemd launcher runs this before starting Harness, after its predecessor has stopped. */
export async function recoverAssistantGuard(dataDir, { uid = process.getuid?.(), now = Date.now } = {}) {
  const [{ lstat, readFile, rename }, { join }, { hostname }, { randomUUID }] = await Promise.all([
    import('node:fs/promises'), import('node:path'), import('node:os'), import('node:crypto'),
  ]);
  const directory = join(dataDir, 'assistant');
  const guard = join(directory, 'owner-guard.lock');
  const owner = join(directory, 'owner.lock');
  const metadata = path => lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const original = await metadata(guard);
  if (!original?.isFile() || original.uid !== uid || original.size !== 0 || original.nlink !== 1) return false;

  // The old writer creates the file before writing its PID. Give a new lock time to finish.
  const settle = 5000 - (now() - original.mtimeMs);
  if (settle > 5000) return false;
  if (settle > 0) await new Promise(resolve => setTimeout(resolve, settle));

  const ownership = await metadata(owner);
  if (ownership) {
    if (!ownership.isFile() || ownership.uid !== uid || ownership.size > 1024) return false;
    let record;
    try { record = JSON.parse(await readFile(owner, 'utf8')); } catch { return false; }
    if (record?.host !== hostname() || !Number.isInteger(record.pid) || record.pid <= 0 || record.pid > 2147483647) return false;
    try { process.kill(record.pid, 0); return false; }
    catch (error) { if (error.code !== 'ESRCH') return false; }
  }

  const current = await metadata(guard);
  if (!current?.isFile() || current.uid !== uid || current.size !== 0 || current.nlink !== 1
    || current.dev !== original.dev || current.ino !== original.ino || current.ctimeMs !== original.ctimeMs) return false;
  await rename(guard, guard + '.recovery-' + randomUUID());
  return true;
}
/** Seed the persistent transport before its first start; never rewrite an existing device store. */
async function initializeServerLink(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'devices.json');
  const existingPort = async () => {
    let bytes;
    try { bytes = await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    let value;
    try { value = JSON.parse(bytes); } catch { throw new Error('已有服务器 Link 配置无效，原文件已保留，请由维护者检查'); }
    if (!value || value.enabled !== true || value.host !== '127.0.0.1' || !Number.isSafeInteger(value.port) || value.port < 1 || value.port > 65535)
      throw new Error('已有服务器 Link 监听配置不符合 loopback 服务要求，原文件已保留，请由维护者检查');
    return value.port;
  };
  const prior = await existingPort();
  if (prior !== null) return prior;
  const port = await freePort();
  try { await writeFile(file, JSON.stringify({ enabled: true, host: '127.0.0.1', port, publicUrl: '', devices: [] }), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code === 'EEXIST') return existingPort(); throw error; }
  return port;
}
function ownerAdmin(state, input) { return ownerRequest(state, '/api/commander-link', input); }
async function ownerRequest(state, path, input) {
  const owner = JSON.parse(await readFile(ownerFile, 'utf8')); const url = new URL(owner.url);
  if (url.hostname !== '127.0.0.1' || Number(url.port) !== state.webPort) throw new Error('服务器启动授权地址无效');
  const login = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); if (!cookie) throw new Error('服务器尚未准备好');
  const response = await fetch(url.origin + path, { method: input === undefined ? 'GET' : 'POST', headers: { cookie, 'content-type': 'application/json', origin: url.origin }, body: JSON.stringify(input), signal: AbortSignal.timeout(10000) });
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? '服务器初始化失败'); return value;
}
async function linkJson(state, path, value, token) {
  const identity = JSON.parse(await readFile(join(state.dataDir, 'link/tls.json'), 'utf8'));
  return new Promise((resolve, reject) => {
    const request = httpsRequest('https://127.0.0.1:' + state.port + path, { method: 'POST', ca: identity.cert, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, timeout: 10000 }, response => {
      let data = ''; response.on('data', chunk => { data += chunk; }); response.on('end', () => { try { const result = JSON.parse(data); response.statusCode < 400 ? resolve(result) : reject(new Error(result.error ?? '服务器授权失败')); } catch (error) { reject(error); } });
    }); request.on('error', reject); request.on('timeout', () => request.destroy(new Error('服务器授权超时'))); request.end(JSON.stringify(value));
  });
}
async function authorize(state, retry, client) {
  let failure;
  for (let i = 0; i < (retry ? 100 : 1); i++) {
    try {
      const status = await ownerAdmin(state, { action: 'status' });
      if (!status.enabled || status.host !== '127.0.0.1' || status.port !== state.port) throw new Error('服务器 Link 监听配置已改变或尚未就绪，请由维护者检查');
      const pair = await ownerAdmin(state, { action: 'pairing', mode: 'lan' });
      const pending = await linkJson(state, '/link/api/pair', { code: pair.code, ...(client ?? { name: 'SSH 设备-' + randomUUID().slice(0, 5) }) });
      if (client && !pending.deviceGroup) throw new Error('请先更新服务器的 BenchGo 以支持设备组');
      await ownerAdmin(state, { action: 'confirm', id: pending.requestId });
      const approved = await linkJson(state, '/link/api/pair/status', pending);
      const tls = JSON.parse(await readFile(join(state.dataDir, 'link/tls.json'), 'utf8'));
      const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
      if (approved.status !== 'approved' || approved.hostId !== 'sha256:' + pin || !approved.token || !approved.deviceId) throw new Error('服务器未返回可核验的设备授权');
      return { port: state.port, pin, token: approved.token, deviceId: approved.deviceId };
    } catch (error) { failure = error; if (retry) await wait(500); }
  }
  throw new Error('服务器启动或授权失败：' + (failure?.message ?? '未知错误'));
}

function launchServer(node, runtime, ownerFile, base, webPort, dataDir, recoverGuard) {
  Promise.all([import('node:child_process'), import('node:fs'), import('node:path')]).then(async ([{ spawn }, { writeFileSync, renameSync }, { join }]) => {
    try {
      if (await recoverGuard(dataDir)) process.stderr.write('已归档 SuperAgent 遗留的空写锁\n');
    } catch { process.stderr.write('无法核验或归档 SuperAgent 遗留写锁，请查看服务器数据目录\n'); }
    const child = spawn(node, [join(runtime, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '--profile', 'web', '--host', '127.0.0.1', '--port', String(webPort), '--no-open'], { env: { ...process.env, DSH_HOME: join(base, 'home'), DSH_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let pending = '';
    function log(data) {
      pending = (pending + data.toString()).slice(-65536);
      const match = pending.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/);
      if (match) { writeFileSync(ownerFile + '.tmp', JSON.stringify({ url: match[1] }), { mode: 0o600 }); renameSync(ownerFile + '.tmp', ownerFile); }
      const lines = pending.split(/\r?\n/); pending = lines.pop();
      for (const line of lines) process.stdout.write(line.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]').replace(/Bearer\s+[A-Za-z0-9._-]+/g, 'Bearer [redacted]') + '\n');
    }
    child.stdout.on('data', log); child.stderr.on('data', log);
    child.on('error', () => process.exit(1)); child.on('exit', code => process.exit(code ?? 1));
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
  }).catch(() => process.exit(1));
}
