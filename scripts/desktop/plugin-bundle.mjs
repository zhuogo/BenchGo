/** Build-time Plus packaging and one-time profile enrollment using the official bundle API. */
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
const localPayloadPolicy = fileURLToPath(new URL('./payload-policy.mjs', import.meta.url));
const payloadPolicy = existsSync(localPayloadPolicy) ? localPayloadPolicy : join(process.resourcesPath ?? '', 'benchgo', 'payload-policy.mjs');
const { assertEmbeddedServerSeed, assertSidebarPayload, inspectPluginPayload, omitClaudeNative, packedPluginFiles, SERVER_PAYLOAD_FILES } = await import(pathToFileURL(payloadPolicy).href);
const localShared = fileURLToPath(new URL('./shared', import.meta.url));
const checkoutShared = resolve(import.meta.dirname, '../../plugins/base/shared');
const packagedShared = typeof process.resourcesPath === 'string' ? join(process.resourcesPath, 'benchgo', 'shared') : undefined;
const helperRoot = [localShared, checkoutShared, packagedShared]
  .find(path => path && existsSync(join(path, 'plugin-install.mjs'))) ?? checkoutShared;
const importShared = name => import(pathToFileURL(join(helperRoot, name)).href);
const { activateRelease, assertReleaseVersion, firstInstallTools, getInstallState, prepareRelease, prunePluginReleases, releaseBundleName } = await importShared('plugin-install.mjs');
export { prunePluginReleases };
const { compareVersions } = await importShared('update-feed.mjs');

const PLUS = 'benchgo-plugin';
const LEGACY_PLUS = '@dowork/commander';
const LEGACY_NAMES = ['benchgo', LEGACY_PLUS];
const COMPOSITION = '@dowork/benchgo-desktop';
const MARKER = '.benchgo-enrolled.json';
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

function findPackage(name, from) {
  for (let parent = resolve(from); ; parent = dirname(parent)) {
    const candidate = join(parent, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(parent) === parent) throw new Error(`Plus bundle: missing dependency ${name} from ${from}`);
  }
}

// Schemastery is a pure validator using Symbol.for('schemastery') across copies,
// not a Cordis service. Vendors retain their compatible schema library.
const externalBrowserPackages = new Set([
  '@deepseek-ai/dsh-browser-use',
  '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp',
  '@deepseek-ai/dsh-experimental-browser-use-runtime',
]);
export function sharedPackage(name) {
  return name.startsWith('@deepseek-ai/') && !externalBrowserPackages.has(name)
    && !['@deepseek-ai/schemastery', '@deepseek-ai/cosmokit'].includes(name);
}

/** Resolve source builds against the pinned official CLI dependency graph. */
export function officialSourcePackages(cli = resolve(import.meta.dirname, '../../deepseek-harness/apps/cli')) {
  const packages = new Map(), visited = new Set();
  const visit = directory => {
    directory = realpathSync(directory);
    if (visited.has(directory)) return;
    visited.add(directory);
    const manifest = readJson(join(directory, 'package.json'));
    if (sharedPackage(manifest.name)) packages.set(manifest.name, directory);
    for (const name of Object.keys({ ...manifest.devDependencies, ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies })) {
      if (!sharedPackage(name)) continue;
      let dependency;
      try { dependency = findPackage(name, directory); }
      catch (error) {
        const developmentOnly = Object.hasOwn(manifest.devDependencies ?? {}, name) && !Object.hasOwn(manifest.dependencies ?? {}, name) && !Object.hasOwn(manifest.peerDependencies ?? {}, name);
        if (developmentOnly || manifest.peerDependenciesMeta?.[name]?.optional || Object.hasOwn(manifest.optionalDependencies ?? {}, name)) continue;
        throw error;
      }
      visit(dependency);
    }
  };
  visit(cli);
  return packages;
}

const browserPlatformPeers = new Set([
  '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-dockkit',
]);

/** Validate browser peers against the official module packages or shell seed. */
export function assertBrowserPlatformPeer(name, spec, metadata, { officialRoot = resolve(import.meta.dirname, '../../deepseek-harness') } = {}) {
  if (!browserPlatformPeers.has(name) || metadata.dsh?.client?.platform !== 'web') return false;
  const platform = readFileSync(join(officialRoot, 'packages/client/web/src/platform.ts'), 'utf8');
  const seed = readFileSync(join(officialRoot, 'packages/client/web/src/seed.ts'), 'utf8');
  const directory = officialSourcePackages(join(officialRoot, 'apps/cli')).get(name);
  if (!directory) throw new Error(`Plus bundle: official source omits ${name}`);
  const official = readJson(join(directory, 'package.json'));
  const dynamic = official.dsh?.client?.platform === 'web' && official.exports?.['./client'];
  const seeded = seed.includes(`from '${name}'`) && seed.includes(`'${name}':`);
  if (!platform.includes(`'${name}'`) || (!dynamic && !seeded)) {
    throw new Error(`Plus bundle: official browser platform omits ${name}`);
  }
  const semver = createRequire(fileURLToPath(new URL('../../deepseek-harness/package.json', import.meta.url)))('semver');
  if (!semver.satisfies(official.version, spec, { includePrerelease: true })) throw new Error(`Plus bundle: ${name}@${official.version} does not satisfy ${spec}`);
  return true;
}

/** Copy published plugin files and required JS dependencies without duplicating Cordis or official services. */
export function stagePluginBundle({ runtime, output, plugin = resolve(import.meta.dirname, '../../plugins/base'), platform = process.platform, arch = process.arch, serverResources = 'full', includeServerResources = true, standalone = false }) {
  runtime = runtime ? resolve(runtime) : null; plugin = resolve(plugin);
  const manifest = readJson(join(plugin, 'package.json'));
  if (!['benchgo', 'benchgo-plugin'].includes(manifest.name) || !manifest.dsh?.bundle?.patch) throw new Error('Plus bundle: expected the BenchGo bundle package');
  output = resolve(output ?? join(runtime ? dirname(runtime) : dirname(plugin), 'plus-seed'));
  const relativeOutput = runtime ? relative(runtime, output) : '..';
  if (runtime && (!relativeOutput || (relativeOutput !== '..' && !relativeOutput.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(relativeOutput)))) throw new Error('Plus bundle: seed must be outside the sealed engine runtime');
  const bundleName = releaseBundleName(manifest.version);
  const destination = join(output, 'node_modules', manifest.name);
  const composition = join(output, 'node_modules', bundleName);
  if (existsSync(composition)) throw new Error(`Plus bundle: composition already exists: ${composition}`);
  if (existsSync(destination)) throw new Error(`Plus bundle: destination already exists: ${destination}`);
  // npm supplies the package's own files allowlist; never ship the source workspace or private config.
  const files = packedPluginFiles(plugin).filter(path => !standalone || !path.startsWith('lib/server/'));
  for (const required of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs', 'lib/modules/interactive/src/prompt.mjs', 'lib/modules/efficiency/src/plugin.mjs', 'lib/modules/workbench/src/plugin.mjs', 'lib/modules/workbench/lib/ssh-host.mjs', 'cordis.patch.yml']) {
    if (!files.includes(required) || !existsSync(join(plugin, required))) throw new Error(`Plus bundle: missing built file ${required}; run build:plus first`);
  }
  assertSidebarPayload(plugin);
  const serverPayload = standalone ? null : assertEmbeddedServerSeed({ plugin, files, delivery: serverResources, required: includeServerResources });
  const shared = new Map();
  const copied = new Set();
  const omitted = new Set();
  // Reserve every direct dependency before traversing children. Identity is the
  // resolved source directory, never just name/version; nested forks stay apart.
  const placements = new Map(), pendingDependencies = [];
  const sourceLineages = new Map([[destination, new Set([realpathSync(plugin)])]]);
  let sourcePackages;
  const assertShared = (name, spec) => {
    if (!runtime) sourcePackages ??= officialSourcePackages();
    const directory = runtime ? join(runtime, 'node_modules', name) : sourcePackages.get(name);
    if (!directory || !existsSync(join(directory, 'package.json'))) throw new Error(`Plus bundle: official runtime omits ${name}`);
    const version = readJson(join(directory, 'package.json')).version;
    const anchor = runtime ? realpathSync(join(runtime, 'node_modules/@deepseek-ai/dsh-app-boot/package.json')) : fileURLToPath(new URL('../../deepseek-harness/package.json', import.meta.url));
    const semver = createRequire(anchor)('semver');
    if (!semver.satisfies(version, spec, { includePrerelease: true })) throw new Error(`Plus bundle: ${name}@${version} does not satisfy ${spec}`);
    shared.set(name, version);
  };
  function dependencies(source, target) {
    const metadata = readJson(join(source, 'package.json'));
    const optional = metadata.optionalDependencies ?? {};
    for (const [name, spec] of Object.entries({ ...metadata.dependencies, ...optional })) {
      // ssh2 falls back to JS; omit the build machine's optional Node ABI addon.
      if (metadata.name === 'ssh2' && name === 'cpu-features') { omitted.add(name); continue; }
      // Every BenchGo query uses the separately installed, explicitly selected CLI.
      // Keep the SDK JavaScript and history API; omit only its unused native fallback.
      if (omitClaudeNative(metadata, name)) { omitted.add(name); continue; }
      if (sharedPackage(name)) { assertShared(name, spec); continue; }
      let dependency;
      try { dependency = findPackage(name, source); }
      catch (error) { if (Object.hasOwn(optional, name)) { omitted.add(name); continue; } throw error; }
      const dependencyManifest = readJson(join(dependency, 'package.json'));
      const supports = (values, target) => !values || (!values.includes(`!${target}`) && (values.every(value => value.startsWith('!')) || values.includes(target)));
      if (!supports(dependencyManifest.os, platform) || !supports(dependencyManifest.cpu, arch)) {
        if (!Object.hasOwn(optional, name)) throw new Error(`Plus bundle: ${name} is unavailable for ${platform}-${arch}`);
        omitted.add(name); continue;
      }
      let nearest;
      for (let parent = target; ; parent = dirname(parent)) {
        const candidate = join(parent, 'node_modules', name);
        if (placements.has(candidate)) { nearest = placements.get(candidate); break; }
        if (parent === destination) break;
      }
      if (nearest?.source === dependency) continue;
      // A different nearest ancestor shadows any higher copy. Keep this edge
      // consumer-local; otherwise a free root slot can safely be hoisted.
      const container = nearest ? target : destination;
      const output = join(container, 'node_modules', name);
      if (placements.has(output)) throw new Error(`Plus bundle: conflicting dependency placement ${name}`);
      const lineage = sourceLineages.get(container);
      if (lineage.has(dependency)) throw new Error(`Plus bundle: cyclic dependency ${name} is blocked by a different ancestor source`);
      placements.set(output, { source: dependency });
      sourceLineages.set(output, new Set([...lineage, dependency]));
      mkdirSync(dirname(output), { recursive: true });
      cpSync(dependency, output, { recursive: true, dereference: true, filter: path => {
        if (path === dependency) return true;
        const relative = path.slice(dependency.length + 1);
        if (name === 'ssh2' && (relative === join('lib', 'protocol', 'crypto', 'build') || relative.startsWith(join('lib', 'protocol', 'crypto', 'build') + sep))) return false;
        // Pageant is a Windows-only agent bridge; Unix hosts use their native SSH agent socket.
        if (name === 'ssh2' && platform !== 'win32' && relative === join('util', 'pagent.exe')) return false;
        if (name === 'dsh-ops') {
          const [directory, target] = relative.split(/[\\/]/u);
          // Windows' optional WSL read backend also executes the Linux worker.
          const targets = platform === 'win32' && arch === 'x64' ? ['win32-x64', 'linux-x64'] : [`${platform}-${arch}`];
          if (directory === 'runtime' && /^(?:win32|linux|darwin)-(?:x64|arm64)$/.test(target ?? '') && !targets.includes(target)) return false;
        }
        return !relative.split(/[\\/]/u).includes('node_modules') && !/\.(?:[cm]?[jt]s|css)\.map$|\.tsbuildinfo$/u.test(relative);
      } });
      copied.add(name);
      pendingDependencies.push({ source: dependency, target: output });
    }
    for (const [name, spec] of Object.entries(metadata.peerDependencies ?? {})) {
      if (sharedPackage(name) && !metadata.peerDependenciesMeta?.[name]?.optional) {
        // Source and runtime builds share Host services; shell-static client peers are never Host links.
        if (assertBrowserPlatformPeer(name, spec, metadata)) continue;
        assertShared(name, spec);
      }
    }
  }
  try {
    mkdirSync(destination, { recursive: true });
    for (const file of files) {
      if (file.startsWith('/') || file.split(/[\\/]/u).some(part => part === '..' || part === 'node_modules')) throw new Error(`Plus bundle: invalid packed file ${file}`);
      if (serverResources === 'online' && SERVER_PAYLOAD_FILES.some(name => file === `lib/server/${name}`)) continue;
      mkdirSync(dirname(join(destination, file)), { recursive: true });
      copyFileSync(join(plugin, file), join(destination, file));
    }
    if (serverPayload) {
      const descriptor = join(destination, 'lib/server/resources.json');
      writeJson(descriptor, { ...readJson(descriptor), delivery: serverResources });
    }
    dependencies(plugin, destination);
    for (let index = 0; index < pendingDependencies.length; index++) {
      const dependency = pendingDependencies[index];
      dependencies(dependency.source, dependency.target);
    }
    // The official resolver excludes the selected bundle itself. An immutable wrapper carries
    // BenchGo as a dependency, so Host inventory and client injection both resolve it.
    mkdirSync(composition, { recursive: true });
    writeJson(join(composition, 'package.json'), {
      name: bundleName, displayName: 'BenchGo', version: manifest.version, private: true, type: 'module', license: 'MIT',
      dependencies: { [manifest.name]: manifest.version }, dsh: { bundle: { patch: './cordis.patch.yml' } },
      exports: { './package.json': './package.json', './locale/*.json': './locale/*.json', './icon': './icon.svg' },
    });
    copyFileSync(join(plugin, 'assets/icon.svg'), join(composition, 'icon.svg'));
    copyFileSync(join(plugin, 'cordis.patch.yml'), join(composition, 'cordis.patch.yml'));
    if (existsSync(join(plugin, 'locale'))) cpSync(join(plugin, 'locale'), join(composition, 'locale'), { recursive: true });
    else {
      mkdirSync(join(composition, 'locale'), { recursive: true });
      writeJson(join(composition, 'locale/en.json'), { meta: { title: 'BenchGo', description: 'BenchGo plugin updates and desktop features.' } });
    }
    const services = [...shared].sort(([a], [b]) => a.localeCompare(b)).map(([name, version]) => ({ name, version }));
    writeJson(join(output, 'release.json'), { schemaVersion: 1, version: manifest.version, platform, arch, shared: services });
    const inventory = inspectPluginPayload(output);
    writeJson(join(output, 'payload-inventory.json'), inventory);
    return { name: PLUS, bundle: bundleName, version: manifest.version, directory: output, destination, dependencies: [...copied].sort(), shared: services, omittedOptionalDependencies: [...omitted].sort(), serverResources: includeServerResources ? serverResources : 'seed-build', serverPayload, inventory };
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    rmSync(composition, { recursive: true, force: true });
    rmSync(join(output, 'release.json'), { force: true });
    rmSync(join(output, 'payload-inventory.json'), { force: true });
    throw error;
  }
}

/** Enroll or upgrade Plus offline; preserve user settings and later disable/recovery choices. */
export async function initializePluginProfile({ runtime, resources, profile, seed, registerInstallation = profile === undefined }) {
  if (typeof resources !== 'string' || !resources) throw new Error('BenchGo: desktop application resources are required');
  const application = readJson(join(resources, 'app.asar', 'package.json'));
  if (application.name !== 'benchgo-desktop') throw new Error('BenchGo: invalid desktop application metadata');
  compareVersions(application.version, application.version);
  const appVersion = application.version;
  runtime = resolve(runtime ?? [join(resources, 'app.asar.unpacked', 'dsh'), join(resources, 'app.asar', 'dsh')].find(path => existsSync(join(path, 'node_modules/@deepseek-ai/dsh-app-boot/package.json'))) ?? join(resources, 'app.asar.unpacked', 'dsh'));
  const enableOfficePreview = existsSync(join(runtime, 'node_modules/@deepseek-ai/dsh-office-frame-forwarding-bundle/package.json'));
  if (existsSync(join(runtime, 'node_modules', 'benchgo-plugin', 'package.json'))) throw new Error('BenchGo: 此应用仍内置锁定插件，请安装新版桌面应用以迁移');
  seed = resolve(seed ?? join(resources, 'benchgo', 'seed'));
  const seedMetadata = readJson(join(seed, 'release.json'));
  let dshHome;
  if (registerInstallation || profile === undefined) {
    const home = await import(pathToFileURL(join(runtime, 'node_modules/@deepseek-ai/dsh-home-paths/lib/index.js')).href);
    dshHome = home.resolveDshHome();
  }
  profile = resolve(profile ?? join(dshHome, 'profiles', 'desktop'));
  if (registerInstallation) {
    const { assertDesktopEnrollmentAvailable, registerDesktopWorkbench } = await import('./workbench-desktop.mjs');
    const { withWorkbenchInstallLock } = await importShared('workbench-installation.mjs');
    return withWorkbenchInstallLock({ home: dshHome }, async () => {
      await assertDesktopEnrollmentAvailable({ home: dshHome });
      const result = await initializePluginProfile({ runtime, resources, profile, seed, registerInstallation: false });
      await registerDesktopWorkbench({ resources, runtime, profile, home: dshHome });
      return result;
    });
  }
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const marker = join(profile, MARKER);
  const manifestPath = join(profile, 'package.json');
  const lock = join(realpathSync(profile), 'lock');
  let descriptor;
  try { descriptor = openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = lstatSync(lock);
    if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('Plus bundle: Desktop profile lock is not a regular file');
    const owner = Number.parseInt(readFileSync(lock, 'utf8').trim(), 10);
    let active = !Number.isSafeInteger(owner) || owner <= 0;
    if (!active) {
      try { process.kill(owner, 0); active = true; }
      catch (signalError) { active = signalError.code !== 'ESRCH'; }
    }
    if (active) throw new Error('Plus bundle: Desktop profile is busy; close DSH before installing');
    // Match the official Desktop lock policy: only ESRCH confirms that its owner exited.
    unlinkSync(lock);
    descriptor = openSync(lock, 'wx', 0o600);
  }
  try {
    writeFileSync(descriptor, `${process.pid}\n`);
    const enrolled = existsSync(marker);
    const now = await getInstallState(profile);
    if (now.managed && compareVersions(now.version, seedMetadata.version) >= 0) {
      const version = assertReleaseVersion(now.version), directory = join(resolve(now.root), version);
      const installed = existsSync(directory);
      const release = installed ? { version, directory } : await prepareRelease({ directory: seed, root: now.root, version, runtime });
      const state = await activateRelease({ profile, runtime, release, appVersion, migrateLegacy: true, enableOfficePreview, refreshShared: installed });
      return { profile, runtime, enrolled: false, reason: 'already-enrolled', ...state };
    }
    if (!existsSync(manifestPath)) {
      const [boot, { PROFILE_TEMPLATES }] = await Promise.all([
        import(pathToFileURL(join(runtime, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js')).href),
        import(pathToFileURL(join(runtime, 'node_modules/@deepseek-ai/dsh-official-bundles/lib/index.js')).href),
      ]);
      const defaults = firstInstallTools(PROFILE_TEMPLATES.web.bundles, { desktop: true });
      const patchPath = join(profile, 'cordis.patch.yml');
      if (!existsSync(patchPath)) writeFileSync(patchPath, `${JSON.stringify([defaults.patch], null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      boot.initProfile(profile, defaults.bundles);
    }
    const manifest = readJson(manifestPath);
    const bundles = manifest.dsh?.profile?.bundles;
    if (!Array.isArray(bundles) || !bundles.every(name => typeof name === 'string')) throw new Error('BenchGo: invalid desktop profile bundles; existing configuration was preserved');
    const previouslyEnabled = bundles.some(name => [PLUS, ...LEGACY_NAMES, COMPOSITION].includes(name) || name.startsWith('@benchgo/desktop-'));
    const enabled = now.managed ? now.enabled : enrolled ? previouslyEnabled : true;
    const release = await prepareRelease({ directory: seed, root: join(profile, '.benchgo', 'releases'), version: seedMetadata.version, runtime });
    const state = await activateRelease({ profile, runtime, release, enabled, appVersion, migrateLegacy: true, enableOfficePreview });
    writeJson(marker, { schemaVersion: 2, package: PLUS, bundle: state.bundleName, version: state.version });
    return { profile, runtime, enrolled: !enrolled, reason: enrolled ? 'migrated' : 'enabled', ...state };
  } finally {
    closeSync(descriptor);
    unlinkSync(lock);
  }
}

async function main() {
  const { values, positionals } = parseArgs({ options: { output: { type: 'string' }, seed: { type: 'string' }, runtime: { type: 'string' }, platform: { type: 'string' }, arch: { type: 'string' }, resources: { type: 'string' }, plugin: { type: 'string' }, profile: { type: 'string' }, 'server-resources': { type: 'string', default: 'full' }, 'retired-directory': { type: 'string' } }, allowPositionals: true });
  if (positionals.length !== 1 || !['stage', 'init-profile'].includes(positionals[0]) || (positionals[0] === 'init-profile' && !values.resources)) throw new Error('Usage: plugin-bundle.mjs stage --output <seed> [--runtime <prepared-dsh>] [--plugin <plugin>] | init-profile --resources <resources> [--runtime <dsh>] [--profile <directory>]');
  // Persist the committed old tree before enrollment. If enrollment fails, a
  // later successful workspace can still clean it; this command never deletes it.
  if (positionals[0] === 'init-profile' && values['retired-directory']) {
    const { queueRetiredInstall } = await import('./install-cleanup.mjs');
    await queueRetiredInstall({ resources: values.resources, retiredDirectory: values['retired-directory'] });
  }
  const result = positionals[0] === 'stage' ? stagePluginBundle({ ...values, serverResources: values['server-resources'] }) : await initializePluginProfile(values);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
