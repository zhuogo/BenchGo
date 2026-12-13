/** Immutable profile-local plugin releases. The profile manifest is the only activation pointer. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, lstat, mkdir, readFile, readdir, rename, rm, symlink, realpath, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { compareVersions } from './update-feed.mjs';

export const PLUS_PACKAGE = 'benchgo-plugin';
export const LEGACY_PLUGIN_PACKAGE = 'benchgo';
export const LEGACY_BUNDLES = ['@dowork/benchgo-desktop', '@dowork/commander', 'benchgo'];
export const releaseBundleName = version => `@benchgo/desktop-${createHash('sha256').update(version).digest('hex').slice(0, 16)}`;
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const present = async file => { try { await lstat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };

function installedChromium() {
  if (process.platform === 'win32') {
    const { ProgramFiles, 'ProgramFiles(x86)': programFilesX86, LOCALAPPDATA } = process.env;
    return [ProgramFiles, programFilesX86, LOCALAPPDATA].filter(Boolean).flatMap(directory => [
      join(directory, 'Google/Chrome/Application/chrome.exe'),
      join(directory, 'Microsoft/Edge/Application/msedge.exe'),
    ]).find(existsSync);
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ].find(existsSync);
  }
  return ['/usr/bin/google-chrome', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
}

/** Defaults passed to the official initializer only when creating a profile. */
export function firstInstallTools(bundles, { desktop = false } = {}) {
  const selected = [...bundles, '@deepseek-ai/dsh-experimental-terminal-bundle'];
  if (desktop && ['win32', 'darwin'].includes(process.platform)) selected.push('@deepseek-ai/dsh-cua-bundle');
  const executablePath = installedChromium();
  const patch = { id: 'browser-use-playwright-mcp', disabled: false };
  if (executablePath) patch.config = { mode: 'launch', headless: true, executablePath };
  return { bundles: [...new Set(selected)], patch };
}

export function assertReleaseVersion(version) {
  compareVersions(version, version);
  if (version.length > 100 || !/^[a-zA-Z0-9][a-zA-Z0-9.+-]*$/.test(version)) throw new Error('插件版本号无效');
  return version;
}

function assertArchivePath(name) {
  if (typeof name !== 'string' || name.length > 2048 || name.includes('\\') || isAbsolute(name)) throw new Error('更新包包含不安全路径');
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('更新包包含不安全路径');
  if (parts[0] !== 'node_modules' && name !== 'release.json') throw new Error('更新包包含非插件文件');
}

async function describeRelease(directory, version) {
  const pluginPath = join(directory, 'node_modules', PLUS_PACKAGE);
  const bundleName = releaseBundleName(version), bundlePath = join(directory, 'node_modules', bundleName);
  const [metadata, plugin, bundle] = await Promise.all([
    json(join(directory, 'release.json')), json(join(pluginPath, 'package.json')), json(join(bundlePath, 'package.json')),
  ]);
  if (metadata.schemaVersion !== 1 || metadata.version !== version || plugin.name !== PLUS_PACKAGE || plugin.version !== version || bundle.name !== bundleName || bundle.version !== version || bundle.dependencies?.[PLUS_PACKAGE] !== version)
    throw new Error('插件版本目录信息不一致');
  if (metadata.platform && metadata.platform !== process.platform) throw new Error(`此插件包适用于 ${metadata.platform}，当前系统为 ${process.platform}`);
  if (metadata.arch && metadata.arch !== process.arch) throw new Error(`此插件包适用于 ${metadata.arch}，当前架构为 ${process.arch}`);
  const required = new Set(['src/plugin.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'cordis.patch.yml',
    ...Object.values(plugin.exports ?? {}).filter(path => typeof path === 'string' && path.endsWith('.mjs'))].map(file => resolve(pluginPath, file)));
  await Promise.all([...required].map(async path => {
    const child = relative(pluginPath, path);
    if (isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) throw new Error('插件入口超出安装目录');
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('插件更新包缺少必要文件');
  }));
  return { directory, version, pluginPath, bundlePath, bundleName, root: dirname(directory), shared: metadata.shared ?? [] };
}

async function findOfficialPackage(runtime, name) {
  if (!runtime) return null;
  try {
    return dirname(createRequire(join(resolve(runtime), 'node_modules/@deepseek-ai/dsh/package.json')).resolve(`${name}/package.json`));
  } catch (error) { if (!['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error; }
  for (let current = await realpath(runtime); ; current = dirname(current)) {
    const candidate = join(current, 'node_modules', name);
    if (await present(join(candidate, 'package.json'))) return candidate;
    if (dirname(current) === current) return null;
  }
}

async function attachOfficialPackages(release, runtime) {
  if (!runtime) {
    if (release.shared.length) throw new Error('未找到官方引擎目录，无法校验插件共享服务');
    return;
  }
  const shadows = await Promise.all([PLUS_PACKAGE, LEGACY_PLUGIN_PACKAGE].map(name => findOfficialPackage(runtime, name)));
  if (shadows.some(Boolean)) throw new Error('此桌面版本仍内置锁定插件，请先安装支持独立插件更新的新版应用');
  const obsolete = await Promise.all(release.shared.map(async item => {
    const name = typeof item === 'string' ? item : item.name;
    if (typeof name !== 'string' || !/^@deepseek-ai\/[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('插件声明了不受支持的共享服务');
    const source = await findOfficialPackage(runtime, name);
    if (!source) throw new Error(`官方引擎缺少共享服务 ${name}`);
    const manifest = await json(join(source, 'package.json'));
    if (manifest.name !== name || typeof item === 'object' && item.version !== manifest.version) throw new Error(`共享服务 ${name} 版本不兼容，请更新应用`);
    return Promise.all([release.directory, release.pluginPath].map(async base => {
      const target = join(base, 'node_modules', name);
      let info;
      try { info = await lstat(target); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
      if (!info.isSymbolicLink()) throw new Error('插件包不得覆盖官方共享服务');
      const linked = await json(join(target, 'package.json'));
      if (linked.name !== name) throw new Error('插件共享服务链接无法验证，原文件已保留');
      return target;
    }));
  }));
  // Let the official profile resolver fall back to its installation anchor.
  // Native junction lookup can otherwise load an unpacked second Session class.
  for (const target of new Set(obsolete.flat().filter(Boolean))) await unlink(target);
}

/** Prepare and validate without changing the running profile. No lifecycle scripts are executed. */
export async function prepareRelease({ archive, directory, root, version, runtime }) {
  assertReleaseVersion(version);
  root = resolve(root);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const destination = join(root, version);
  if (await present(destination)) {
    const release = await describeRelease(destination, version);
    await attachOfficialPackages(release, runtime);
    return release;
  }
  const temporary = join(root, `.prepare-${randomUUID()}`);
  await mkdir(temporary, { mode: 0o700 });
  try {
    if (directory && !archive) {
      await cp(resolve(directory), temporary, { recursive: true, dereference: false, filter: async source => {
        if ((await lstat(source)).isSymbolicLink()) throw new Error('离线种子不得包含符号链接');
        return true;
      } });
    } else {
      const tar = await import('tar');
      let total = 0, count = 0;
      let validationError;
      const seen = new Set();
      await tar.t({ file: archive, strict: true, onReadEntry: entry => {
        try {
          assertArchivePath(entry.path);
          if (!['File', 'Directory'].includes(entry.type)) throw new Error('插件更新包不得包含链接或设备文件');
          const normalized = entry.path.replace(/\/$/, '').toLowerCase();
          if (seen.has(normalized)) throw new Error('插件更新包包含重复路径');
          seen.add(normalized);
          total += entry.size;
          if (++count > 60_000 || total > 1024 * 1024 * 1024 || entry.size < 0) throw new Error('插件更新包解压大小超出限制');
        } catch (error) { validationError ??= error; }
      } });
      if (validationError) throw validationError;
      await tar.x({ file: archive, cwd: temporary, strict: true, preservePaths: false, noMtime: true, noChmod: true,
        filter: (name, entry) => { assertArchivePath(name); if (!['File', 'Directory'].includes(entry.type)) throw new Error('插件更新包不得包含链接'); return true; },
      });
    }
    const prepared = await describeRelease(temporary, version);
    await attachOfficialPackages(prepared, runtime);
    await rename(temporary, destination);
    return await describeRelease(destination, version);
  } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
}

export async function getInstallState(profile) {
  let manifest;
  try { manifest = await json(join(profile, 'package.json')); }
  catch (error) { if (error.code === 'ENOENT') return { managed: false, enabled: false }; throw error; }
  return installState(manifest);
}

function installState(manifest) {
  const state = manifest.dsh?.plusInstall;
  if (!state || state.schemaVersion !== 1) return { managed: false, enabled: (manifest.dsh?.profile?.bundles ?? []).some(name => LEGACY_BUNDLES.includes(name)) };
  return { schemaVersion: state.schemaVersion, version: state.version, directory: state.directory, bundleName: state.bundleName,
    root: state.root, appVersion: state.appVersion, managed: true, enabled: (manifest.dsh?.profile?.bundles ?? []).includes(state.bundleName) };
}

/** Unique immutable wrapper links are created first; one manifest rename activates the whole release. */
async function atomicService(runtime) {
  let atomic;
  try { atomic = await import('@deepseek-ai/dsh-atomic-write'); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    const source = await findOfficialPackage(runtime, '@deepseek-ai/dsh-atomic-write');
    if (!source) throw new Error('未找到官方原子写入服务，请提供官方引擎目录');
    atomic = await import(pathToFileURL(join(source, 'lib/index.js')).href);
  }
  return atomic;
}

export async function activateRelease(options) {
  const atomic = await atomicService(options.runtime);
  return atomic.withFileLock(join(resolve(options.profile), 'package.json'), () => activateLocked(options, atomic));
}

/** Keep optional choices intact while translating the desktop's pre-0.3 bundle list. */
export function migrateHarnessBundles(manifest) {
  const rewind = '@deepseek-ai/dsh-client-ui-rewind';
  const oldHost = '@deepseek-ai/dsh-client-ui-environment';
  const host = '@deepseek-ai/dsh-client-ui-exec-host';
  const bundles = manifest.dsh.profile.bundles;
  const result = [];
  for (const name of bundles) {
    if (name === rewind || name === '@deepseek-ai/dsh-deepseek-chat-import') continue;
    if (name === oldHost && (bundles.includes(host) || result.includes(host))) continue;
    result.push(name === oldHost ? host : name);
  }
  manifest.dsh.profile.bundles = result;
  if (manifest.dependencies) delete manifest.dependencies[rewind];
}

// Called under the same profile manifest lock as bundle activation.
export async function migrateHarnessCompatibility(profile, atomic) {
  const path = join(profile, 'compatibility.json');
  if (!await present(path)) return;
  const bytes = await readFile(path);
  const entries = JSON.parse(bytes);
  const retired = Object.keys(entries).filter(key => key.startsWith('@deepseek-ai/dsh-client-ui-rewind@'));
  if (!retired.length) return;
  for (const key of retired) delete entries[key];
  const options = { mode: 0o600, dirMode: 0o700 };
  const digest = createHash('sha256').update(bytes).digest('hex');
  await atomic.writeFileAtomic(join(profile, '.benchgo', 'before-harness-0.3', digest + '.compatibility.json'), bytes, options);
  if (!bytes.equals(await readFile(path))) throw new Error('工作区兼容性配置已变化，请重新启动 BenchGo');
  await atomic.writeFileAtomic(path, JSON.stringify(entries, null, 2) + '\n', options);
}

async function activateLocked({ profile, runtime, release, enabled, appVersion, migrateLegacy = false, enableOfficePreview = false, refreshShared = false }, atomic) {
  profile = resolve(profile);
  const checked = await describeRelease(resolve(release.directory), release.version);
  if (refreshShared) await attachOfficialPackages(checked, runtime);
  const manifestPath = join(profile, 'package.json'), manifest = await json(manifestPath);
  if (!Array.isArray(manifest.dsh?.profile?.bundles)) throw new Error('工作区插件配置无效，原配置已保留');
  const original = JSON.stringify(manifest);
  if (migrateLegacy && runtime && await present(join(runtime, 'node_modules/@deepseek-ai/dsh-working-directory-context/package.json'))) {
    await migrateHarnessCompatibility(profile, atomic);
    migrateHarnessBundles(manifest);
    if (JSON.stringify(manifest) !== original) {
      const bytes = await readFile(manifestPath);
      if (JSON.stringify(JSON.parse(bytes)) !== original) throw new Error('工作区配置已变化，请重新启动 BenchGo');
      const digest = createHash('sha256').update(bytes).digest('hex');
      await atomic.writeFileAtomic(join(profile, '.benchgo', 'before-harness-0.3', digest + '.json'), bytes, { mode: 0o600, dirMode: 0o700 });
    }
  }
  const before = installState(manifest);
  const target = join(profile, 'node_modules', checked.bundleName);
  await mkdir(dirname(target), { recursive: true });
  if (await present(target)) {
    if (await realpath(target) !== await realpath(checked.bundlePath)) throw new Error('此插件版本的安装位置已被占用');
  } else await symlink(checked.bundlePath, target, process.platform === 'win32' ? 'junction' : 'dir');
  const selected = manifest.dsh.profile.bundles;
  const wasEnabled = enabled ?? (before.managed ? before.enabled : selected.some(name => LEGACY_BUNDLES.includes(name)));
  const isManagedName = name => LEGACY_BUNDLES.includes(name) || name.startsWith('@benchgo/desktop-');
  manifest.dependencies ??= {};
  for (const name of Object.keys(manifest.dependencies)) if (isManagedName(name)) delete manifest.dependencies[name];
  manifest.dependencies[checked.bundleName] = `link:${checked.bundlePath.replaceAll('\\', '/')}`;
  manifest.dsh.profile.bundles = selected.filter(name => !isManagedName(name));
  if (wasEnabled) manifest.dsh.profile.bundles.push(checked.bundleName);
  const officeBundle = '@deepseek-ai/dsh-office-frame-forwarding-bundle';
  const officePreviewEnrolled = manifest.dsh.plusInstall?.officePreviewEnrolled === true;
  if (enableOfficePreview && !officePreviewEnrolled && !selected.includes(officeBundle)) {
    manifest.dsh.profile.bundles.push(officeBundle);
  }
  const previousVersion = before.managed && before.version !== checked.version ? before.version : manifest.dsh.plusInstall?.previousVersion;
  manifest.dsh.plusInstall = { schemaVersion: 1, version: checked.version, directory: checked.directory, bundleName: checked.bundleName, root: checked.root, appVersion: appVersion ?? before.appVersion ?? null,
    ...(previousVersion ? { previousVersion } : {}),
    ...(enableOfficePreview || officePreviewEnrolled ? { officePreviewEnrolled: true } : {}) };
  // Native lookup inside the profile wins over the selected bundle's fallback.
  // Only the offline installer may move an old package a running Host can import.
  const shadows = [LEGACY_PLUGIN_PACKAGE, PLUS_PACKAGE].filter((name, index, names) => names.indexOf(name) === index).map(name => ({ name, path: join(profile, 'node_modules', name) }));
  let shadow, backup;
  for (const candidate of shadows) if (await present(candidate.path)) {
    if (shadow) throw new Error('插件安装位置被其他内容占用，原文件已保留');
    shadow = candidate.path;
    const legacy = await json(join(shadow, 'package.json'));
    if (legacy.name !== candidate.name) throw new Error('插件安装位置被其他内容占用，原文件已保留');
    assertReleaseVersion(legacy.version);
    if (migrateLegacy || await realpath(shadow) !== await realpath(checked.pluginPath)) {
      if (!migrateLegacy) throw new Error('检测到旧版插件残留，请关闭BenchGo并重新运行新版安装程序');
      const migrationRoot = join(profile, '.benchgo');
      await mkdir(migrationRoot, { recursive: true, mode: 0o700 });
      backup = join(migrationRoot, `.legacy-${randomUUID()}`);
      await rename(shadow, backup);
    }
  }
  try {
    if (JSON.stringify(manifest) !== original)
      await atomic.writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
  } catch (error) {
    if (backup) await rename(backup, shadow);
    throw error;
  }
  if (backup) await rm(backup, { recursive: true, force: true });
  return installState(manifest);
}

const retiredPrefix = '.retired-';
const retirementSuffix = '.json';
const managedVersion = name => {
  try { return assertReleaseVersion(name); } catch { return undefined; }
};
const missing = error => {
  if (error.code !== 'ENOENT') throw error;
};

async function readReleaseMarker(file) {
  const stat = await lstat(file).catch(missing);
  if (!stat?.isFile() || stat.size > 65536) return;
  return json(file).catch(error => { if (!(error instanceof SyntaxError)) return missing(error); });
}

async function retirementIdentity(directory) {
  const stat = await lstat(directory, { bigint: true }).catch(missing);
  if (stat?.isDirectory() && await realpath(directory).catch(missing) === directory)
    return `${stat.dev}:${stat.ino}`;
}

/** Run after a successful Host start, while the owning process still holds its profile. */
export async function prunePluginReleases({ profile, runtime, runningVersion, protectedVersions = [], signal }) {
  if (signal?.aborted || !managedVersion(runningVersion)) return;
  const profilePath = resolve(profile);
  profile = await realpath(profile);
  const root = join(profile, '.benchgo', 'releases'), manifestPath = join(profile, 'package.json');
  const atomic = await atomicService(runtime);
  const retired = await atomic.withFileLock(manifestPath, async () => {
    const manifest = await json(manifestPath), state = installState(manifest);
    const expectedRoot = join(profilePath, '.benchgo', 'releases');
    if (signal?.aborted || !state.managed || state.version !== runningVersion
      || typeof state.root !== 'string' || relative(expectedRoot, state.root)
      || typeof state.directory !== 'string' || relative(join(expectedRoot, runningVersion), state.directory)
      || state.bundleName !== releaseBundleName(runningVersion) || await realpath(root).catch(missing) !== root) return [];
    const entries = await readdir(root, { withFileTypes: true });
    const candidates = [], pending = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const version = managedVersion(entry.name);
      if (!version || compareVersions(version, runningVersion) >= 0) continue;
      const metadata = await readReleaseMarker(join(root, version, 'release.json'));
      if (metadata?.schemaVersion === 1 && metadata.version === version) candidates.push(version);
    }
    const previous = managedVersion(manifest.dsh.plusInstall.previousVersion);
    const rollback = candidates.includes(previous) ? previous
      : candidates.reduce((latest, version) => !latest || compareVersions(version, latest) > 0 ? version : latest, undefined);
    const referenced = new Set([...Object.keys(manifest.dependencies ?? {}), ...manifest.dsh.profile.bundles]);
    const keep = version => version === runningVersion || version === rollback
      || protectedVersions.includes(version) || referenced.has(releaseBundleName(version));
    for (const entry of entries) {
      if (signal?.aborted) break;
      if (!entry.isFile() || !entry.name.startsWith(retiredPrefix) || !entry.name.endsWith(retirementSuffix)) continue;
      const name = entry.name.slice(0, -retirementSuffix.length);
      const version = managedVersion(name.slice(retiredPrefix.length));
      if (!version) continue;
      const marker = join(root, entry.name), directory = join(root, name);
      const record = await readReleaseMarker(marker);
      if (record?.version !== version || !/^\d+:\d+$/.test(record.identity)) continue;
      if (!await present(directory)) await unlink(marker).catch(missing);
      else if (!keep(version) && await retirementIdentity(directory) === record.identity)
        pending.push({ directory, marker, identity: record.identity });
    }
    for (const version of candidates) {
      if (signal?.aborted) break;
      if (keep(version)) continue;
      const name = releaseBundleName(version);
      const directory = join(root, version), destination = join(root, retiredPrefix + version);
      const marker = destination + retirementSuffix;
      const identity = await retirementIdentity(directory);
      if (!identity || await present(destination) || await present(marker)) continue;
      const wrapper = join(profile, 'node_modules', name), info = await lstat(wrapper).catch(missing);
      if (info && (!info.isSymbolicLink() || await realpath(dirname(wrapper)).catch(missing) !== dirname(wrapper)
        || await realpath(wrapper).catch(missing) !== join(directory, 'node_modules', name))) continue;
      if (signal?.aborted) break;
      await atomic.writeFileAtomic(marker, JSON.stringify({ version, identity }), { mode: 0o600 });
      if (info) await unlink(wrapper);
      await rename(directory, destination);
      pending.push({ directory: destination, marker, identity });
    }
    return pending;
  });
  let failure;
  for (const { directory, marker, identity } of retired) {
    if (signal?.aborted) break;
    try {
      if (await realpath(root).catch(missing) !== root || signal?.aborted) break;
      if (await retirementIdentity(directory) !== identity) continue;
      if (signal?.aborted) break;
      await rm(directory, { recursive: true, force: true, maxRetries: 2 });
      await unlink(marker).catch(missing);
    } catch (error) { failure ??= error; }
  }
  if (failure) throw failure;
}
