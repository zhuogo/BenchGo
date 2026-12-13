import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, readFileSync, realpathSync, mkdirSync, mkdtempSync, lstatSync, renameSync,
  writeFileSync, unlinkSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { x } from 'tar';
import { channel, catalog, getArchive, latestRelease, readRelease, verifyArchive, target } from '../../plugins/base/shared/harness-feed.mjs';
import { compareVersions } from '../../plugins/base/shared/update-feed.mjs';
import pin from './version.json';

// TRUST_ROOT and FIXTURE are compile-time constants. No runtime key switches.
const configured = process.env.DSH_HOME;
const home = resolve(configured?.trim() ? configured.replace(/^~(?=$|[/\\])/, () => homedir()) : join(homedir(), '.dsh'));
const profile = join(home, 'profiles', 'desktop');
// Within the profile RC1 supplies host modules through its installation resolver.
// An external link is a development checkout and uses different peer resolution.
const depot = join(profile, '.benchgo-harness');
const statePath = join(depot, 'state.json');
const pending = join(depot, 'transaction.json');
const manifest = join(profile, 'package.json');
const linked = join(profile, 'node_modules', channel);
const app = join(process.resourcesPath, 'app.asar');
const cli = join(app, 'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const assert = (value, message) => { if (!value) throw Error(message); };
const atomic = (file, bytes) => {
  const temp = file + '.' + randomUUID();
  writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
};
const save = (file, data) => atomic(file, JSON.stringify(data, null, 2) + '\n');
const selected = pkg => pkg.dsh.profile.bundles.includes(channel);
const other = pkg => {
  const rest = structuredClone(pkg);
  rest.dependencies ??= {};
  delete rest.dependencies[channel];
  rest.dsh.profile.bundles = rest.dsh.profile.bundles.filter(id => id !== channel);
  return rest;
};
const slotDir = id => {
  assert(/^v-[A-Za-z0-9]{6}$/.test(id), '本地版本记录无效');
  return join(depot, id);
};
const packageDir = id => join(slotDir(id), 'package');

function acquireLock() {
  const lock = join(profile, 'lock');
  const claim = () => writeFileSync(lock, process.pid + '\n', { flag:'wx', mode:0o600 });
  try { claim(); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert(lstatSync(lock).isFile(), '配置锁无效，已停止操作');
    const pid = Number(readFileSync(lock,'utf8').trim());
    const busy = '配置正在使用，请完全退出 Harness 并等待其他操作结束';
    assert(Number.isSafeInteger(pid) && pid > 0, busy);
    // Same stale-owner rule as DesktopProjectManager. An access error is busy.
    try { process.kill(pid,0); throw Error(busy); }
    catch (failure) { if (failure.code !== 'ESRCH') throw Error(busy); }
    assert(Number(readFileSync(lock,'utf8').trim()) === pid, busy);
    unlinkSync(lock);
    claim();
  }
  return () => {
    if (existsSync(lock) && readFileSync(lock,'utf8').trim() === String(process.pid)) unlinkSync(lock);
  };
}

function detect() {
  const metadata = json(join(app, 'package.json'));
  const runtime = json(join(app, 'dsh/desktop-runtime.json'));
  assert(metadata.name === '@deepseek-ai/dsh-desktop' && existsSync(cli) &&
    existsSync(join(process.resourcesPath, 'runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs')), '请选择原版 DeepSeek Harness');
  assert(metadata.version === pin.dsh && runtime.release.version === pin.dsh &&
    runtime.platform + '-' + runtime.arch === target, '不支持 Harness ' + metadata.version + '，需要 ' + pin.dsh + ' · ' + target);
  assert(existsSync(manifest), '请先打开一次官方桌面并完全退出，未找到 ' + manifest);
  const pkg = json(manifest);
  const layers = pkg.dsh?.profile?.bundles;
  assert(Array.isArray(layers) && layers.includes('@deepseek-ai/dsh-desktop-host'), '未找到官方桌面配置');
  assert(!existsSync(join(profile,'.benchgo-enrolled.json')) &&
    ![...layers, ...Object.keys(pkg.dependencies ?? {})].some(id => /^(benchgo|benchgo-plugin|@dowork\/(commander|benchgo-desktop)|@benchgo\/desktop-.*)$/.test(id)),
    '此配置已有其他 BenchGo 安装，已保留原状。请选择独立的官方配置。');
  return pkg;
}

function command(...args) {
  const result = spawnSync(process.execPath, ['--expose-internals', cli, 'plugin', '--profile', 'desktop', ...args,
    '--config.ignore-scripts=true', '--config.offline=true'], {
    cwd:profile, windowsHide:true, encoding:'utf8', maxBuffer:8*1024*1024,
    env:{ ...process.env, DSH_HOME:home, ELECTRON_RUN_AS_NODE:'1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error((result.stdout + '\n' + result.stderr).trim().slice(-2400));
}

function local(folder) {
  assert(statSync(join(folder,catalog)).size <= 65536 && statSync(join(folder,catalog+'.sig')).size <= 512, '更新清单过大');
  const bytes = readFileSync(join(folder,catalog));
  const signature = readFileSync(join(folder,catalog+'.sig'));
  return { ...readRelease(bytes, signature, TRUST_ROOT, pin.dsh), bytes, signature };
}

function discard(id) {
  if (!id) return;
  const dir = slotDir(id);
  try {
    if (!lstatSync(dir).isDirectory() || !local(dir)) return;
    rmSync(dir, {recursive:true,force:true});
  } catch { console.warn('旧版缓存已保留：' + dir); }
}

function stage(release, bytes) {
  const dir = mkdtempSync(join(depot,'v-'));
  try {
    const archive = join(dir,release.artifact.name);
    writeFileSync(archive, verifyArchive(bytes,release.artifact), { flag:'wx' });
    writeFileSync(join(dir,catalog),release.bytes);
    writeFileSync(join(dir,catalog+'.sig'),release.signature);
    let entries = 0, expanded = 0;
    x({ cwd:dir, file:archive, sync:true, strict:true, preserveOwner:false, filter(path, entry) {
      const parts = path.replace(/\/$/, '').split('/');
      assert(parts[0] === 'package' && !parts.some(p => !p || p === '.' || p === '..' || /[\\:\x00]/.test(p))
        && ['File','Directory'].includes(entry.type) && ++entries <= 60000 &&
        (expanded += entry.size) <= 1024**3, '插件包结构无效');
      return true;
    } });
    const root = join(dir,'package');
    const bundle = json(join(root,'package.json'));
    const payload = join(root,'node_modules/benchgo-plugin');
    const plugin = json(join(payload,'package.json'));
    assert(bundle.name === channel && bundle.version === release.version && bundle.engines.dsh === pin.dsh &&
      bundle.dsh.bundle.patch === './cordis.patch.yml' && plugin.name === 'benchgo-plugin' &&
      plugin.version === bundle.version && plugin.benchgo.standalone === true &&
      readFileSync(join(root,'cordis.patch.yml'),'utf8').replaceAll('\r\n','\n') === PATCH, '组合包与清单不一致');
    for (const key of ['.', './harness-plugin','./superagent-plugin','./voice-plugin','./link-plugin','./client'])
      assert(statSync(join(payload,plugin.exports[key])).isFile(), '缺少插件入口 ' + key);
    for (const name of ['lib/link.mjs','lib/link-web/index.html','lib/client.workbench.js','lib/client.ssh.js','lib/client.fonts.js'])
      assert(statSync(join(payload,name)).size > 0, '缺少插件资源 ' + name);
    return basename(dir);
  } catch (error) {
    rmSync(dir, { recursive:true, force:true });
    throw error;
  }
}

function verifyOwnership(pkg, current) {
  if (!current) {
    assert(!pkg.dependencies?.[channel] && !selected(pkg) && !existsSync(linked), '此插件由其他方式安装，请通过原渠道管理');
    return;
  }
  const spec = pkg.dependencies?.[channel];
  assert(spec?.startsWith('link:') && resolve(profile, spec.slice(5)) === packageDir(current) &&
    realpathSync(linked) === realpathSync(packageDir(current)), '官方插件记录已变更，已停止操作');
}

// pnpm 11 can leave a hoisted link behind after removing the dependency.
// Only unlink our own verified target, never a real directory or another install.
function detach(id) {
  if (id && existsSync(linked) && lstatSync(linked).isSymbolicLink() &&
      realpathSync(linked) === realpathSync(packageDir(id))) unlinkSync(linked);
}

// Journal covers only package-manager files. Never snapshot or rewrite settings,
// profile patches, sessions, credentials, compatibility approvals or app updates.
const files = ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml'];
function restore() {
  const record = json(pending);
  const before = JSON.parse(record.files['package.json']);
  assert(isDeepStrictEqual(other(json(manifest)), other(before)), '配置已被其他程序修改，请手动核对 ' + pending);
  for (const name of files) {
    const data = record.files[name];
    if (data === null) rmSync(join(profile,name), { force:true });
    else atomic(join(profile,name),data);
  }
  detach(record.next);
  command('install', record.files['pnpm-lock.yaml'] === null ? '--config.lockfile=false' : '--frozen-lockfile');
  verifyOwnership(json(manifest), record.state.current);
  save(statePath,record.state);
  unlinkSync(pending);
}

async function main(action = 'status', folder) {
  const pkg = detect();
  const state = existsSync(statePath) ? json(statePath) : {};
  // Respect a removal made from the official plugin page.
  const removed = state.current && !pkg.dependencies?.[channel] && !selected(pkg);
  const current = !removed && state.current && local(slotDir(state.current)).version;
  const summary = 'Harness ' + pin.dsh + ' · ' + target + '\n' + profile + '\nBenchGo ' +
    (current ? current + (selected(pkg) ? ' · 已启用' : ' · 已停用') : '未安装');
  if (action === 'status') return summary + (existsSync(pending) ? '\n操作中断，请执行 recover' : '');
  assert(['check','install','update','rollback','uninstall','recover'].includes(action), 'status | check | install | update | rollback | uninstall | recover');
  assert(!FIXTURE || (process.env.DSH_HOME && process.env.BENCHGO_FIXTURE_HOME === home && existsSync(join(home,'.benchgo-isolated-test'))),
    '测试管理器仅供隔离验证');
  assert(action === 'recover' || !existsSync(pending), '请先执行 recover');
  if (action !== 'recover' && !removed) verifyOwnership(pkg, state.current);
  if (action === 'uninstall' && !current) return summary;
  if (action === 'rollback') {
    assert(state.previous && current, '没有可回退的插件');
    folder = slotDir(state.previous);
  }
  if (action === 'update') assert(current, '请先安装插件');
  let release, archive;
  if (['check','install','rollback','update'].includes(action)) {
    assert(!FIXTURE || folder, '测试包必须使用本地目录');
    release = folder ? local(resolve(folder)) : await latestRelease(TRUST_ROOT,pin.dsh);
    const delta = current ? compareVersions(release.version,current) : 1;
    if (action === 'check') return summary + '\n' + (delta > 0 ? '可用版本 ' + release.version : '当前无需更新');
    if (delta === 0) return summary;
    assert(action === 'rollback' || delta > 0, '旧版清单被拒绝，请使用 rollback');
    if (folder) assert(statSync(join(folder,release.artifact.name)).size === release.artifact.size, '插件文件大小错误');
    archive = folder ? readFileSync(join(folder,release.artifact.name)) : await getArchive(release.artifact);
    verifyArchive(archive,release.artifact);
  }
  mkdirSync(depot, { recursive:true, mode:0o700 });
  assert(!lstatSync(depot).isSymbolicLink(), '插件目录不能是链接');
  const unlock = acquireLock();
  try {
    if (action === 'recover') {
      if (!existsSync(pending)) return '没有需要恢复的操作';
      restore(); return '已恢复，请重新打开 Harness';
    }
    assert(isDeepStrictEqual(detect(),pkg) && !existsSync(pending), '配置已变化，请重新检查');
    if (removed) {
      detach(state.current);
      verifyOwnership(pkg);
      delete state.current;
      delete state.previous;
    }
    const id = release && stage(release,archive);
    assert(isDeepStrictEqual(detect(),pkg), '安装期间配置发生变化，已停止操作');
    const snapshot = Object.fromEntries(files.map(name => [name, existsSync(join(profile,name)) ? readFileSync(join(profile,name),'utf8') : null]));
    save(pending,{ files:snapshot,state,next:id });
    try {
      if (id) command('add','link:' + packageDir(id));
      else {
        command('remove',channel);
        detach(state.current);
      }
      const next = json(manifest);
      assert(isDeepStrictEqual(other(next),other(pkg)), '检测到其他插件配置变化');
      verifyOwnership(next,id);
      assert(selected(next) === Boolean(id && (!current || selected(pkg))), '官方插件启用状态异常');
      save(statePath,{ current:id, previous:id && state.current });
      unlinkSync(pending);
    } catch (failure) {
      try { restore(); }
      catch (error) { throw Error(failure.message + '\n请执行 recover，恢复记录 ' + pending + '\n' + error.message); }
      throw Error(failure.message + '\n已恢复安装前的配置');
    }
    discard(state.previous);
    if (!id) discard(state.current);
    return (id ? '已安装 BenchGo ' + release.version + (selected(json(manifest)) ? ' · 已启用' : ' · 保留停用状态') : '已卸载，保留用户数据') + '\n请重新打开 Harness';
  } finally { unlock(); }
}
main(...process.argv.slice(2)).then(console.log).catch(error => { console.error(error.message); process.exitCode = 1; });
