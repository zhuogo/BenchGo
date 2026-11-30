/** Immutable profile-local plugin releases. The profile manifest is the only activation pointer. */
import { createHash, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, readFile, rename, rm, symlink, realpath, unlink } from 'node:fs/promises';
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
  const metadata = await json(join(directory, 'release.json'));
  const pluginPath = join(directory, 'node_modules', PLUS_PACKAGE);
  const bundleName = releaseBundleName(version), bundlePath = join(directory, 'node_modules', bundleName);
  const plugin = await json(join(pluginPath, 'package.json'));
  const bundle = await json(join(bundlePath, 'package.json'));
  if (metadata.schemaVersion !== 1 || metadata.version !== version || plugin.name !== PLUS_PACKAGE || plugin.version !== version || bundle.name !== bundleName || bundle.version !== version || bundle.dependencies?.[PLUS_PACKAGE] !== version)
    throw new Error('插件版本目录信息不一致');
  if (metadata.platform && metadata.platform !== process.platform) throw new Error(`此插件包适用于 ${metadata.platform}，当前系统为 ${process.platform}`);
  if (metadata.arch && metadata.arch !== process.arch) throw new Error(`此插件包适用于 ${metadata.arch}，当前架构为 ${process.arch}`);
  const required = new Set(['src/plugin.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'cordis.patch.yml',
    ...Object.values(plugin.exports ?? {}).filter(path => typeof path === 'string' && path.endsWith('.mjs'))]);
  for (const file of required) {
    const path = resolve(pluginPath, file), child = relative(pluginPath, path);
    if (isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) throw new Error('插件入口超出安装目录');
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('插件更新包缺少必要文件');
  }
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
  if (await findOfficialPackage(runtime, PLUS_PACKAGE) || await findOfficialPackage(runtime, LEGACY_PLUGIN_PACKAGE)) throw new Error('此桌面版本仍内置锁定插件，请先安装支持独立插件更新的新版应用');
  const obsolete = [];
  for (const item of release.shared) {
    const name = typeof item === 'string' ? item : item.name;
    if (typeof name !== 'string' || !/^@deepseek-ai\/[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('插件声明了不受支持的共享服务');
    const source = await findOfficialPackage(runtime, name);
    if (!source) throw new Error(`官方引擎缺少共享服务 ${name}`);
    const manifest = await json(join(source, 'package.json'));
    if (manifest.name !== name || typeof item === 'object' && item.version !== manifest.version) throw new Error(`共享服务 ${name} 版本不兼容，请更新应用`);
    for (const base of [release.directory, release.pluginPath]) {
      const target = join(base, 'node_modules', name);
      if (!await present(target)) continue;
      if (!(await lstat(target)).isSymbolicLink()) throw new Error('插件包不得覆盖官方共享服务');
      const linked = await json(join(target, 'package.json'));
      if (linked.name !== name) throw new Error('插件共享服务链接无法验证，原文件已保留');
      obsolete.push(target);
    }
  }
  // Let the official profile resolver fall back to its installation anchor.
  // Native junction lookup can otherwise load an unpacked second Session class.
  for (const target of obsolete) await unlink(target);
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
export async function activateRelease(options) {
  let atomic;
  try { atomic = await import('@deepseek-ai/dsh-atomic-write'); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    const source = await findOfficialPackage(options.runtime, '@deepseek-ai/dsh-atomic-write');
    if (!source) throw new Error('未找到官方原子写入服务，请提供官方引擎目录');
    atomic = await import(pathToFileURL(join(source, 'lib/index.js')).href);
  }
  return atomic.withFileLock(join(resolve(options.profile), 'package.json'), () => activateLocked(options, atomic));
}

async function activateLocked({ profile, release, enabled, appVersion, migrateLegacy = false, enableOfficePreview = false }, atomic) {
  profile = resolve(profile);
  const checked = await describeRelease(resolve(release.directory), release.version);
  const manifestPath = join(profile, 'package.json'), manifest = await json(manifestPath);
  if (!Array.isArray(manifest.dsh?.profile?.bundles)) throw new Error('工作区插件配置无效，原配置已保留');
  const original = JSON.stringify(manifest);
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
  manifest.dsh.plusInstall = { schemaVersion: 1, version: checked.version, directory: checked.directory, bundleName: checked.bundleName, root: checked.root, appVersion: appVersion ?? before.appVersion ?? null,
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
