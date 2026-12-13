import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initializePluginProfile, stagePluginBundle as stageCompletePluginBundle, officialSourcePackages, assertBrowserPlatformPeer } from './plugin-bundle.mjs';
import { getInstallState, releaseBundleName } from '../../plugins/base/shared/plugin-install.mjs';
// These tests isolate dependency/layout fixtures. Public builds retain the
// default requirement for a validated full or explicitly online resource set.
const stagePluginBundle = options => stageCompletePluginBundle({ ...options, includeServerResources: false });

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'benchgo-bundle-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, value) => { const path = join(root, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); };
  const sidebarFiles = ['sidebar-host.mjs', 'client-editor.js', 'client-mermaid.js', 'client-locale.js', 'client-terminal.js', 'SIDEBAR-RUNTIME-LICENSES.txt'];
  for (const file of sidebarFiles) put(`plugin/lib/modules/workbench/lib/${file}`, 'fixture');
  put('plugin/lib/modules/workbench/lib/sidebar-runtime.json', { schemaVersion: 1, vendor: { name: 'dsh-better-sidebar', version: '0.30.1' },
    files: sidebarFiles.map(path => ({ path, bytes: 7, sha256: createHash('sha256').update('fixture').digest('hex') })) });
  return { root, put };
}

test('installer cleanup receipt survives enrollment failure without deleting either installation', t => {
  const { root, put } = fixture(t);
  const resources = join(root, 'BenchGo/resources');
  const retiredDirectory = join(root, 'BenchGo.old-{11111111-1111-4111-8111-111111111111}');
  put('BenchGo/resources/keep.txt', 'current application');
  put('BenchGo.old-{11111111-1111-4111-8111-111111111111}/keep.txt', 'retired application');
  // Missing app metadata deliberately makes enrollment fail after queuing the
  // committed tree. Retrying startup must still have a durable cleanup receipt.
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./plugin-bundle.mjs', import.meta.url)),
    'init-profile', '--resources', resources, '--retired-directory', retiredDirectory], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 1, child.error?.message || child.stderr);
  assert.match(child.stderr, /ENOENT/);
  assert.equal(readFileSync(join(resources, 'keep.txt'), 'utf8'), 'current application');
  assert.equal(readFileSync(join(retiredDirectory, 'keep.txt'), 'utf8'), 'retired application');
  assert.deepEqual(JSON.parse(readFileSync(`${retiredDirectory}.benchgo-cleanup.json`, 'utf8')), {
    schemaVersion: 1, installRoot: join(root, 'BenchGo'), retiredDirectory,
  });
});

function dependencyFixture(t, dependencies) {
  const result = fixture(t), { put } = result;
  put('plugin/package.json', { name: 'benchgo-plugin', version: '0.1.0', files: ['src', 'lib', 'cordis.patch.yml'], dsh: { bundle: { patch: './cordis.patch.yml' } }, dependencies });
  put('plugin/assets/icon.svg', '<svg/>');
  for (const file of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs', 'lib/modules/interactive/src/prompt.mjs', 'lib/modules/efficiency/src/plugin.mjs', 'lib/modules/workbench/src/plugin.mjs', 'lib/modules/workbench/lib/ssh-host.mjs', 'cordis.patch.yml']) put(`plugin/${file}`, 'fixture');
  return result;
}

test('production dependencies reuse the same source through Node ancestors and reserve direct packages first', t => {
  const { root, put } = dependencyFixture(t, { parent: '1.0.0', common: '1.0.0', other: '1.0.0' });
  put('plugin/node_modules/parent/package.json', { name: 'parent', version: '1.0.0', dependencies: { common: '1.0.0', leaf: '1.0.0' } });
  put('plugin/node_modules/other/package.json', { name: 'other', version: '1.0.0', dependencies: { common: '1.0.0', leaf: '1.0.0' } });
  put('plugin/node_modules/common/package.json', { name: 'common', version: '1.0.0', dependencies: { parent: '1.0.0' } });
  put('plugin/node_modules/leaf/package.json', { name: 'leaf', version: '1.0.0' });
  const staged = stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed') });
  const modules = join(staged.destination, 'node_modules');
  assert.ok(existsSync(join(modules, 'common/package.json')));
  assert.ok(existsSync(join(modules, 'leaf/package.json')));
  for (const parent of ['parent', 'other']) for (const child of ['common', 'leaf']) assert.equal(existsSync(join(modules, parent, 'node_modules', child)), false);
  assert.deepEqual(staged.dependencies, ['common', 'leaf', 'other', 'parent']);
});

test('different sources and nested shadows retain consumer-local packages even with equal versions', t => {
  const { root, put } = dependencyFixture(t, { parent: '1.0.0', common: '1.0.0', child: '9.0.0' });
  put('plugin/node_modules/parent/package.json', { name: 'parent', version: '1.0.0', dependencies: { common: '1.0.0', child: '1.0.0' } });
  put('plugin/node_modules/common/package.json', { name: 'common', version: '1.0.0', identity: 'original' });
  put('plugin/node_modules/child/package.json', { name: 'child', version: '9.0.0' });
  put('plugin/node_modules/parent/node_modules/common/package.json', { name: 'common', version: '1.0.0', identity: 'fork' });
  put('plugin/node_modules/parent/node_modules/child/package.json', { name: 'child', version: '1.0.0', dependencies: { common: '1.0.0' } });
  mkdirSync(join(root, 'plugin/node_modules/parent/node_modules/child/node_modules'), { recursive: true });
  symlinkSync(join(root, 'plugin/node_modules/common'), join(root, 'plugin/node_modules/parent/node_modules/child/node_modules/common'), 'junction');
  const staged = stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed') });
  const modules = join(staged.destination, 'node_modules');
  const read = path => JSON.parse(readFileSync(join(modules, path, 'package.json')));
  assert.equal(read('child').version, '9.0.0');
  assert.equal(read('parent/node_modules/child').version, '1.0.0');
  assert.equal(read('parent/node_modules/common').identity, 'fork');
  assert.equal(read('parent/node_modules/child/node_modules/common').identity, 'original');
});

test('Claude SDK JavaScript and history helpers stay while unused native optional executables are omitted', t => {
  const sdk = '@anthropic-ai/claude-agent-sdk', native = '@anthropic-ai/claude-agent-sdk-win32-x64';
  const { root, put } = dependencyFixture(t, { [sdk]: '0.3.300' });
  put(`plugin/node_modules/${sdk}/package.json`, { name: sdk, version: '0.3.300', optionalDependencies: { [native]: '0.3.300' } });
  put(`plugin/node_modules/${sdk}/sdk.mjs`, 'export function query() {}');
  put(`plugin/node_modules/${sdk}/README.md`, 'SDK copyright and license remain.');
  put(`plugin/node_modules/${native}/package.json`, { name: native, version: '0.3.300', os: ['win32'], cpu: ['x64'] });
  put(`plugin/node_modules/${native}/claude.exe`, 'unused-native');
  const staged = stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed'), platform: 'win32', arch: 'x64' });
  assert.deepEqual(staged.dependencies, [sdk]); assert.deepEqual(staged.omittedOptionalDependencies, [native]);
  assert(existsSync(join(staged.destination, 'node_modules', sdk, 'sdk.mjs')));
  assert(existsSync(join(staged.destination, 'node_modules', sdk, 'README.md')));
  assert(!existsSync(join(staged.destination, 'node_modules', native)));
});

test('ops keeps only executable target runtimes, retaining Linux for Windows WSL and all licenses', t => {
  for (const [platform, arch, kept] of [['win32', 'x64', ['win32-x64', 'linux-x64']], ['linux', 'x64', ['linux-x64']]]) {
    const { root, put } = dependencyFixture(t, { 'dsh-ops': '0.5.0' });
    put('plugin/node_modules/dsh-ops/package.json', { name: 'dsh-ops', version: '0.5.0' });
    put('plugin/node_modules/dsh-ops/LICENSE', 'preserve');
    put('plugin/node_modules/dsh-ops/runtime/NOTICE', 'preserve');
    for (const target of ['win32-x64', 'linux-x64', 'darwin-arm64', 'darwin-x64']) put(`plugin/node_modules/dsh-ops/runtime/${target}/provenance.json`, '{}');
    const staged = stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed'), platform, arch });
    const ops = join(staged.destination, 'node_modules/dsh-ops');
    assert.equal(readFileSync(join(ops, 'LICENSE'), 'utf8'), 'preserve');
    assert.equal(readFileSync(join(ops, 'runtime/NOTICE'), 'utf8'), 'preserve');
    for (const target of ['win32-x64', 'linux-x64', 'darwin-arm64', 'darwin-x64']) assert.equal(existsSync(join(ops, 'runtime', target)), kept.includes(target));
  }
});

test('SSH Pageant bridge is retained on Windows and omitted only on Unix targets', t => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const { root, put } = dependencyFixture(t, { ssh2: '1.17.0' });
    put('plugin/node_modules/ssh2/package.json', { name: 'ssh2', version: '1.17.0' });
    put('plugin/node_modules/ssh2/util/pagent.exe', 'windows-agent-bridge');
    put('plugin/node_modules/ssh2/lib/agent.js', 'unix-agent-and-pageant-source');
    put('plugin/node_modules/ssh2/LICENSE', 'retained');
    const staged = stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed'), platform });
    const ssh = join(staged.destination, 'node_modules/ssh2');
    assert.equal(existsSync(join(ssh, 'util/pagent.exe')), platform === 'win32');
    assert.equal(readFileSync(join(ssh, 'lib/agent.js'), 'utf8'), 'unix-agent-and-pageant-source');
    assert.equal(readFileSync(join(ssh, 'LICENSE'), 'utf8'), 'retained');
  }
});

test('an unrepresentable shadowed dependency cycle fails instead of copying forever', t => {
  const { root, put } = dependencyFixture(t, { a: '1.0.0', b: '2.0.0' });
  put('plugin/node_modules/a/package.json', { name: 'a', version: '1.0.0', dependencies: { b: '1.0.0' } });
  put('plugin/node_modules/b/package.json', { name: 'b', version: '2.0.0', dependencies: { a: '1.0.0' } });
  put('plugin/node_modules/a/node_modules/b/package.json', { name: 'b', version: '1.0.0', dependencies: { a: '2.0.0' } });
  put('plugin/node_modules/a/node_modules/b/node_modules/a/package.json', { name: 'a', version: '2.0.0', dependencies: { b: '2.0.0' } });
  const modules = join(root, 'plugin/node_modules/a/node_modules/b/node_modules/a/node_modules');
  mkdirSync(modules, { recursive: true }); symlinkSync(join(root, 'plugin/node_modules/b'), join(modules, 'b'), 'junction');
  assert.throws(() => stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed') }), /cyclic dependency.*different ancestor/u);
  assert.equal(existsSync(join(root, 'seed/node_modules/benchgo-plugin')), false);
});

test('official source closure follows pinned CLI dependencies and includes CLI itself', t => {
  const { root, put } = fixture(t);
  put('cli/package.json', { name: '@deepseek-ai/dsh', version: '0.2.2-rc.5', dependencies: { '@deepseek-ai/dsh-base': 'workspace:*' } });
  put('cli/node_modules/@deepseek-ai/dsh-base/package.json', { name: '@deepseek-ai/dsh-base', version: '0.2.2-rc.5', peerDependencies: { '@deepseek-ai/cordis': '~4.1.0' }, devDependencies: { '@deepseek-ai/dsh-client-ui-slots': 'workspace:*', '@deepseek-ai/dsh-dev-missing': '*' } });
  put('cli/node_modules/@deepseek-ai/cordis/package.json', { name: '@deepseek-ai/cordis', version: '4.1.0' });
  put('cli/node_modules/@deepseek-ai/dsh-client-ui-slots/package.json', { name: '@deepseek-ai/dsh-client-ui-slots', version: '0.2.2-rc.5' });
  put('node_modules/@deepseek-ai/dsh-unrelated/package.json', { name: '@deepseek-ai/dsh-unrelated', version: '9.0.0' });
  const packages = officialSourcePackages(join(root, 'cli'));
  assert.equal(packages.get('@deepseek-ai/dsh'), realpathSync(join(root, 'cli')));
  assert.equal(JSON.parse(readFileSync(join(packages.get('@deepseek-ai/cordis'), 'package.json'))).version, '4.1.0');
  assert.equal(packages.has('@deepseek-ai/dsh-unrelated'), false);
  assert.ok(packages.has('@deepseek-ai/dsh-client-ui-slots'));
  assert.equal(packages.has('@deepseek-ai/dsh-dev-missing'), false);
});

test('official source closure rejects missing required official dependencies', t => {
  const { root, put } = fixture(t);
  put('cli/package.json', { name: '@deepseek-ai/dsh', dependencies: { '@deepseek-ai/dsh-missing': 'workspace:*' } });
  assert.throws(() => officialSourcePackages(join(root, 'cli')), /missing dependency @deepseek-ai\/dsh-missing/u);
});

test('browser platform peers are supplied by the pinned shell, including injected client services', t => {
  const { root, put } = fixture(t), name = '@deepseek-ai/dsh-client-ui-primitives', slots = '@deepseek-ai/dsh-client-ui-slots';
  put('apps/cli/package.json', { name: '@deepseek-ai/dsh', devDependencies: { [name]: '*', [slots]: '*' } });
  put(`apps/cli/node_modules/${name}/package.json`, { name, version: '0.2.2-rc.5' });
  put(`apps/cli/node_modules/${slots}/package.json`, { name: slots, version: '0.2.2-rc.5' });
  put('packages/client/web/src/platform.ts', `export const PLATFORM_MODULES = ['${name}', '${slots}', '@deepseek-ai/dsh-client-fake'];`);
  put('packages/client/web/src/seed.ts', `import * as UiPrimitives from '${name}'; import * as UiSlots from '${slots}'; const modules = {'${name}': UiPrimitives, '${slots}': UiSlots};`);
  const metadata = { dsh: { client: { platform: 'web', inject: [] } } }, options = { officialRoot: root };
  assert.equal(assertBrowserPlatformPeer(name, '^0.2.2-rc.5', metadata, options), true);
  assert.throws(() => assertBrowserPlatformPeer(name, '^0.3.0', metadata, options), /does not satisfy/u);
  assert.equal(assertBrowserPlatformPeer(slots, '*', { dsh: { client: { platform: 'web', inject: [slots] } } }, options), true);
  for (const other of ['@deepseek-ai/dsh-client-fake', '@deepseek-ai/cordis', 'zod']) {
    assert.equal(assertBrowserPlatformPeer(other, '*', metadata, options), false);
  }
  assert.equal(assertBrowserPlatformPeer(name, '*', {}, options), false);
  put('packages/client/web/src/seed.ts', 'export const modules = {};');
  assert.throws(() => assertBrowserPlatformPeer(name, '*', metadata, options), /browser platform omits/u);
});

test('source-only releases never register shell-static browser peers as Host shared packages', t => {
  const { root, put } = fixture(t);
  put('plugin/package.json', { name: 'benchgo-plugin', version: '0.1.0', files: ['src', 'lib', 'cordis.patch.yml'],
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-slots'] } },
    peerDependencies: { '@deepseek-ai/dsh-client-ui-primitives': '^0.3.0-rc.1', '@deepseek-ai/dsh-client-ui-slots': '^0.3.0-rc.1' } });
  put('plugin/assets/icon.svg', '<svg/>');
  for (const file of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs', 'lib/modules/interactive/src/prompt.mjs', 'lib/modules/efficiency/src/plugin.mjs', 'lib/modules/workbench/src/plugin.mjs', 'lib/modules/workbench/lib/ssh-host.mjs', 'cordis.patch.yml']) put(`plugin/${file}`, 'fixture');
  const staged = stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed') });
  assert.deepEqual(staged.shared, []);
  assert.deepEqual(JSON.parse(readFileSync(join(staged.directory, 'release.json'))).shared, []);
});

for (const [kind, name] of [['dependencies', '@deepseek-ai/dsh-client-ui-primitives'], ['peerDependencies', '@deepseek-ai/dsh-missing']]) {
  test(`desktop rejects a missing Host ${kind} ${name}`, t => {
    const { root, put } = fixture(t);
    put('plugin/package.json', { name: 'benchgo-plugin', version: '0.1.0', files: ['src', 'lib', 'cordis.patch.yml'],
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } }, [kind]: { [name]: '*' } });
    put('plugin/assets/icon.svg', '<svg/>');
    for (const file of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs', 'lib/modules/interactive/src/prompt.mjs', 'lib/modules/efficiency/src/plugin.mjs', 'lib/modules/workbench/src/plugin.mjs', 'lib/modules/workbench/lib/ssh-host.mjs', 'cordis.patch.yml']) put(`plugin/${file}`, 'fixture');
    assert.throws(() => stagePluginBundle({ runtime: join(root, 'runtime'), plugin: join(root, 'plugin'), output: join(root, 'seed') }), error => error.message === `Plus bundle: official runtime omits ${name}`);
    assert.equal(existsSync(join(root, 'seed/release.json')), false);
  });
}

test('the bundled desktop entry loads shared helpers from packaged resources after relocation', t => {
  const { root, put } = fixture(t);
  const entry = join(root, 'resources/app.asar/lib/main.mjs');
  put('resources/app.asar/lib/main.mjs', readFileSync(new URL('./plugin-bundle.mjs', import.meta.url), 'utf8'));
  put('resources/benchgo/payload-policy.mjs', readFileSync(new URL('./payload-policy.mjs', import.meta.url), 'utf8'));
  for (const name of ['plugin-install.mjs', 'update-feed.mjs']) {
    put(`resources/benchgo/shared/${name}`, readFileSync(new URL(`../../plugins/base/shared/${name}`, import.meta.url), 'utf8'));
  }
  const code = `
    import { pathToFileURL } from 'node:url';
    process.resourcesPath = process.argv[1];
    const entry = await import(pathToFileURL(process.argv[2]).href);
    if (typeof entry.initializePluginProfile !== 'function') throw new Error('Packaged enrollment entry is missing');
    console.log('packaged helpers loaded');
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', code, join(root, 'resources'), entry], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stdout.trim(), 'packaged helpers loaded');
});

test('published plugin payload excludes development/private files and contains its required dependency closure', t => {
  const { root, put } = fixture(t);
  const manifest = { name: 'benchgo-plugin', version: '0.1.0', type: 'module', files: ['src', 'lib', 'cordis.patch.yml', 'assets/icon.svg'], dsh: { bundle: { patch: './cordis.patch.yml' } }, dependencies: { 'fixture-required': '1.0.0' }, devDependencies: { 'fixture-dev': '1.0.0' }, optionalDependencies: { 'fixture-linux': '1.0.0' } };
  put('plugin/assets/icon.svg', '<svg>BenchGo</svg>');
  put('plugin/package.json', manifest);
  for (const name of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs', 'lib/modules/interactive/src/prompt.mjs', 'lib/modules/efficiency/src/plugin.mjs', 'lib/modules/workbench/src/plugin.mjs', 'lib/modules/workbench/lib/ssh-host.mjs', 'cordis.patch.yml']) put(`plugin/${name}`, 'fixture');
  put('plugin/private-credentials.txt', 'do-not-package');
  for (const name of ['fixture-required', 'fixture-dev', 'fixture-linux']) {
    put(`plugin/node_modules/${name}/package.json`, { name, version: '1.0.0', ...(name === 'fixture-linux' ? { os: ['linux'] } : {}) });
    put(`plugin/node_modules/${name}/index.js`, 'export default true;');
  }
  const staged = stagePluginBundle({ runtime: join(root, 'runtime'), plugin: join(root, 'plugin'), platform: 'win32', arch: 'x64' });
  assert.equal(existsSync(join(root, 'runtime/node_modules/benchgo-plugin')), false, 'the sealed runtime contains no Plus package');
  assert.ok(existsSync(join(staged.directory, 'release.json')));
  const wrapper = JSON.parse(readFileSync(join(staged.directory, 'node_modules', staged.bundle, 'package.json')));
  assert.equal(wrapper.exports['./locale/*.json'], './locale/*.json');
  assert.equal(wrapper.exports['./icon'], './icon.svg');
  assert.equal(readFileSync(join(staged.directory, 'node_modules', staged.bundle, 'icon.svg'), 'utf8'), '<svg>BenchGo</svg>');
  assert.equal(readFileSync(join(staged.destination, 'assets/icon.svg'), 'utf8'), '<svg>BenchGo</svg>');
  assert.equal(JSON.parse(readFileSync(join(staged.directory, 'node_modules', staged.bundle, 'locale/en.json'))).meta.title, 'BenchGo');
  assert.deepEqual(staged.dependencies, ['fixture-required']);
  assert.deepEqual(staged.omittedOptionalDependencies, ['fixture-linux']);
  assert.equal(existsSync(join(staged.destination, 'private-credentials.txt')), false);
  assert.equal(existsSync(join(staged.destination, 'node_modules/fixture-dev')), false);
  assert.equal(existsSync(join(staged.destination, 'node_modules/fixture-required/index.js')), true);
  for (const file of ['lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs']) assert.equal(readFileSync(join(staged.destination, file), 'utf8'), 'fixture');
  assert.throws(() => stagePluginBundle({ runtime: join(root, 'runtime'), plugin: join(root, 'plugin') }), /already exists/u);
});

for (const omitted of ['harness', 'superagent', 'media', 'interactive', 'efficiency', 'workbench']) test(`packaging rejects an allowlist that omits ${omitted}`, t => {
  const { root, put } = fixture(t);
  const files = ['src', 'lib/client.js', 'lib/link.mjs', 'lib/link-web', 'lib/relay', 'cordis.patch.yml', ...['harness', 'superagent', 'media', 'interactive', 'efficiency', 'workbench'].filter(name => name !== omitted).map(name => `lib/modules/${name}`)];
  put('plugin/package.json', { name: 'benchgo-plugin', version: '0.1.0', files, dsh: { bundle: { patch: './cordis.patch.yml' } } });
  for (const name of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs', 'lib/modules/interactive/src/prompt.mjs', 'lib/modules/efficiency/src/plugin.mjs', 'lib/modules/workbench/src/plugin.mjs', 'lib/modules/workbench/lib/ssh-host.mjs', 'cordis.patch.yml']) put(`plugin/${name}`, 'fixture');
  const required = `lib/modules/${omitted}/src/${omitted === 'interactive' ? 'prompt' : 'plugin'}.mjs`;
  assert.throws(() => stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed') }), error => error.message.includes(`missing built file ${required}`));
  assert.equal(existsSync(join(root, 'seed/node_modules/benchgo-plugin')), false);
});

const officialRoot = resolve(import.meta.dirname, '../../deepseek-harness');
test('SSH optional build-machine addons never enter desktop plugin releases', t => {
  const { root, put } = fixture(t);
  put('plugin/package.json', { name: 'benchgo-plugin', version: '0.1.0', files: ['src', 'lib', 'cordis.patch.yml'], dsh: { bundle: { patch: './cordis.patch.yml' } }, dependencies: { ssh2: '1.17.0' } });
  put('plugin/assets/icon.svg', '<svg>BenchGo</svg>');
  for (const name of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs', 'lib/modules/interactive/src/prompt.mjs', 'lib/modules/efficiency/src/plugin.mjs', 'lib/modules/workbench/src/plugin.mjs', 'lib/modules/workbench/lib/ssh-host.mjs', 'cordis.patch.yml']) put('plugin/' + name, 'fixture');
  put('plugin/node_modules/ssh2/package.json', { name: 'ssh2', version: '1.17.0', optionalDependencies: { 'cpu-features': '0.0.10' } });
  put('plugin/node_modules/ssh2/lib/index.js', 'module.exports = {};');
  put('plugin/node_modules/ssh2/lib/protocol/crypto.js', 'module.exports = {};');
  put('plugin/node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node', 'wrong-node-abi');
  put('plugin/node_modules/ssh2/lib/protocol/crypto/build/Release/obj.target/sshcrypto.node', 'wrong-node-abi');
  put('plugin/node_modules/cpu-features/package.json', { name: 'cpu-features', version: '0.0.10' });
  put('plugin/node_modules/cpu-features/build/Release/cpufeatures.node', 'wrong-node-abi');
  const staged = stagePluginBundle({ plugin: join(root, 'plugin'), output: join(root, 'seed') });
  const ssh = join(staged.destination, 'node_modules/ssh2');
  assert.ok(existsSync(join(ssh, 'lib/protocol/crypto.js')));
  assert.equal(existsSync(join(ssh, 'lib/protocol/crypto/build')), false);
  assert.equal(existsSync(join(ssh, 'node_modules/cpu-features')), false);
  assert.deepEqual(staged.omittedOptionalDependencies, ['cpu-features']);
});

const officialBoot = join(officialRoot, 'packages/boot/app-boot/lib/index.js');
test('official profile loader resolves the preinstalled Plus bundle and respects later user disable', { skip: !existsSync(officialBoot) }, async t => {
  const { root, put } = fixture(t);
  put('resources/app.asar/package.json', { name: 'benchgo-desktop', version: '0.1.3' });
  const modules = join(root, 'resources/app.asar/dsh/node_modules');
  mkdirSync(join(modules, '@deepseek-ai'), { recursive: true });
  for (const [name, source] of [
    ['dsh-app-boot', 'packages/boot/app-boot'], ['dsh-home-paths', 'packages/util/home-paths'],
    ['dsh-official-bundles', 'packages/util/official-bundles'],
    ['dsh', 'apps/cli'],
    ['dsh-base', 'packages/bundle/base'], ['dsh-web-app', 'packages/bundle/web-app'],
  ]) symlinkSync(join(officialRoot, source), join(modules, '@deepseek-ai', name), 'junction');
  seedFixture(put, 'resources/benchgo/seed');
  const profile = join(root, 'home/profiles/desktop');
  put('home/profiles/desktop/package.json', { private: true, dependencies: { 'kept-plugin': '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@dowork/commander'] } } });
  put('home/profiles/desktop/cordis.patch.yml', '[]\n');
  const options = { resources: join(root, 'resources'), profile };
  assert.equal((await initializePluginProfile(options)).enrolled, true);
  const boot = await import(pathToFileURL(officialBoot).href);
  const loaded = boot.loadProfileDirectory('dsh', profile, join(modules, '@deepseek-ai/dsh/package.json'));
  assert.deepEqual(loaded.skippedBundles, [], JSON.stringify(loaded.skippedBundles));
  const state = await getInstallState(profile);
  assert.equal(state.appVersion, '0.1.3');
  const plus = loaded.layers.find(layer => layer.packageName === state.bundleName);
  assert.ok(plus, 'official loader selected the profile-local Plus bundle');
  assert.equal(plus.patches[0].insert[0].id, 'commander');
  const resolution = await boot.createRuntimeResolution({ installAnchor: join(modules, '@deepseek-ai/dsh/package.json'), profile: loaded, home: join(root, 'home') });
  assert.ok(resolution.entries.some(entry => entry.name === 'benchgo-plugin'), 'official runtime resolution supplies the plugin');
  const manifestPath = join(profile, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.dependencies['kept-plugin'], '1.0.0');
  assert.equal(manifest.dsh.profile.bundles.includes('@dowork/commander'), false, 'legacy direct bundle is migrated without inserting Commander twice');
  assert.equal(manifest.dsh.profile.bundles.includes('benchgo'), false);
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== state.bundleName);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.equal((await initializePluginProfile(options)).enrolled, false);
  assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')).dsh.profile.bundles, manifest.dsh.profile.bundles);
  assert.equal(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'), '[]\n');
  assert.equal(existsSync(join(profile, 'lock')), false);
});

function seedFixture(put, prefix, version = '0.1.0', splitModules = true) {
  const bundleName = releaseBundleName(version);
  put(`${prefix}/release.json`, { schemaVersion: 1, version, platform: process.platform, arch: process.arch, shared: [] });
  put(`${prefix}/node_modules/benchgo-plugin/package.json`, { name: 'benchgo-plugin', version, type: 'module', main: './src/plugin.mjs', exports: { '.': './src/plugin.mjs', './client': './lib/client.js', './package.json': './package.json' }, dsh: { bundle: { patch: './cordis.patch.yml' } } });
  for (const file of ['src/plugin.mjs', 'lib/modules/harness/src/plugin.mjs', 'lib/modules/superagent/src/plugin.mjs', 'lib/modules/harness/src/runtime.mjs', 'lib/modules/harness/src/mcp.mjs', 'lib/modules/superagent/src/service.mjs', 'lib/client.js', 'lib/link.mjs', 'lib/link-web/index.html', 'lib/relay/run-relay-server.cjs', 'lib/relay/ip-certificate.mjs', 'lib/relay/relay.example.json', 'lib/modules/media/src/plugin.mjs']) put(`${prefix}/node_modules/benchgo-plugin/${file}`, `export const version = ${JSON.stringify(version)}; export default true;`);
  const rows = [
    { id: 'commander', name: 'benchgo-plugin' },
    ...(splitModules ? ['harness', 'superagent', 'voice'].map(name => ({ id: `commander-${name}`, name: `benchgo-plugin/${name}-plugin` })) : []),
    { id: 'commander-link', name: 'benchgo-plugin/link-plugin' },
  ];
  const patch = JSON.stringify([{ insert: rows }]);
  put(`${prefix}/node_modules/benchgo-plugin/cordis.patch.yml`, patch);
  put(`${prefix}/node_modules/${bundleName}/package.json`, { name: bundleName, displayName: 'BenchGo', version, type: 'module', dependencies: { 'benchgo-plugin': version }, dsh: { bundle: { patch: './cordis.patch.yml' } } });
  put(`${prefix}/node_modules/${bundleName}/cordis.patch.yml`, patch);
}

function enrollmentFixture(t) {
  const { root, put } = fixture(t);
  put('resources/app.asar/package.json', { name: 'benchgo-desktop', version: '0.1.0' });
  const modules = join(root, 'runtime/node_modules/@deepseek-ai'); mkdirSync(modules, { recursive: true });
  symlinkSync(join(officialRoot, 'packages/boot/app-boot'), join(modules, 'dsh-app-boot'), 'junction');
  symlinkSync(join(officialRoot, 'packages/util/home-paths'), join(modules, 'dsh-home-paths'), 'junction');
  symlinkSync(join(officialRoot, 'packages/util/official-bundles'), join(modules, 'dsh-official-bundles'), 'junction');
  seedFixture(put, 'seed');
  return { root, put, options: { resources: join(root, 'resources'), runtime: join(root, 'runtime'), seed: join(root, 'seed'), profile: join(root, 'profile') } };
}

const enrollmentOptions = { skip: !existsSync(officialBoot) };

test('only a new desktop profile defaults to browser use, persistent terminal and supported computer use', enrollmentOptions, async t => {
  const terminal = '@deepseek-ai/dsh-experimental-terminal-bundle';
  const computer = '@deepseek-ai/dsh-cua-bundle';
  const readManifest = profile => JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
  const fresh = enrollmentFixture(t);
  await initializePluginProfile(fresh.options);
  const { profile } = fresh.options;
  const manifest = readManifest(profile);
  assert.equal(manifest.dsh.profile.bundles.filter(name => name === terminal).length, 1);
  assert.equal(manifest.dsh.profile.bundles.includes(computer), ['win32', 'darwin'].includes(process.platform));
  const patchPath = join(profile, 'cordis.patch.yml');
  const [browser] = JSON.parse(readFileSync(patchPath, 'utf8'));
  assert.equal(browser.id, 'browser-use-playwright-mcp');
  assert.equal(browser.disabled, false);

  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== terminal && name !== computer);
  writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest));
  const disabled = JSON.stringify([{ ...browser, disabled: true }]);
  writeFileSync(patchPath, disabled);
  await initializePluginProfile(fresh.options);
  assert.deepEqual(readManifest(profile).dsh.profile.bundles, manifest.dsh.profile.bundles);
  assert.equal(readFileSync(patchPath, 'utf8'), disabled);

  seedFixture(fresh.put, 'seed', '0.1.1');
  const upgraded = await initializePluginProfile(fresh.options);
  assert(!readManifest(profile).dsh.profile.bundles.some(name => name === terminal || name === computer));
  assert.equal(upgraded.version, '0.1.1');
  assert.equal(readFileSync(patchPath, 'utf8'), disabled);

  const existing = enrollmentFixture(t);
  existing.put('profile/package.json', { private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } });
  await initializePluginProfile(existing.options);
  assert(!readManifest(existing.options.profile).dsh.profile.bundles.some(name => name === terminal || name === computer));
  assert(!existsSync(join(existing.options.profile, 'cordis.patch.yml')));
});

test('desktop first enables the shipped Office bundle on install or upgrade and preserves opt-out', enrollmentOptions, async t => {
  const bundle = '@deepseek-ai/dsh-office-frame-forwarding-bundle';
  for (const upgraded of [false, true]) {
    const { put, options } = enrollmentFixture(t);
    const manifestPath = join(options.profile, 'package.json');
    const read = () => JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (upgraded) {
      await initializePluginProfile(options);
      assert(!read().dsh.profile.bundles.includes(bundle));
      assert.equal(read().dsh.plusInstall.officePreviewEnrolled, undefined);
    }
    put(`runtime/node_modules/${bundle}/package.json`, { name: bundle, version: '0.2.3-alpha.3' });
    await initializePluginProfile(options);
    await initializePluginProfile(options);
    const manifest = read();
    assert.equal(manifest.dsh.profile.bundles.filter(name => name === bundle).length, 1);
    assert.equal(manifest.dsh.plusInstall.officePreviewEnrolled, true);
    manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== bundle);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await initializePluginProfile(options);
    assert(!read().dsh.profile.bundles.includes(bundle));
  }
});

test('initial enrollment and same-version repair record the actual app version independently of the feature package', enrollmentOptions, async t => {
  const { root, put, options } = enrollmentFixture(t);
  put('resources/app.asar/package.json', { name: 'benchgo-desktop', version: '0.1.3' });
  seedFixture(put, 'seed', '0.1.4');
  put('profile/package.json', { private: true, dependencies: { 'kept-plugin': '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } });
  const patch = '# existing user config\n';
  put('profile/cordis.patch.yml', patch);
  const initial = await initializePluginProfile(options);
  assert.equal(initial.version, '0.1.4');
  assert.equal(initial.appVersion, '0.1.3');
  const manifestPath = join(options.profile, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dsh.plusInstall.appVersion = '0.1.4';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const repaired = await initializePluginProfile(options);
  assert.equal(repaired.reason, 'already-enrolled');
  assert.equal(repaired.version, '0.1.4');
  assert.equal(repaired.appVersion, '0.1.3');
  const activated = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(activated.dsh.plusInstall.appVersion, '0.1.3');
  assert.equal(activated.dependencies['kept-plugin'], '1.0.0');
  assert.equal(readFileSync(join(root, 'profile/cordis.patch.yml'), 'utf8'), patch);
});

test('unidentified desktop metadata never falls back to the feature package or mutates the profile', enrollmentOptions, async t => {
  for (const manifest of [undefined, { name: 'benchgo-plugin', version: '0.1.4' }, { name: 'benchgo-desktop', version: 'invalid' }, { name: 'benchgo-desktop' }]) {
    const { root, put, options } = enrollmentFixture(t);
    const file = join(options.resources, 'app.asar/package.json');
    if (manifest) writeFileSync(file, JSON.stringify(manifest));
    else rmSync(file);
    const original = JSON.stringify({ private: true, dependencies: { kept: '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } });
    put('profile/package.json', original);
    put('profile/cordis.patch.yml', '# preserved\n');
    await assert.rejects(initializePluginProfile(options));
    assert.equal(readFileSync(join(options.profile, 'package.json'), 'utf8'), original);
    assert.equal(readFileSync(join(options.profile, 'cordis.patch.yml'), 'utf8'), '# preserved\n');
    assert.equal(existsSync(join(root, 'profile/.benchgo-enrolled.json')), false);
    assert.equal(existsSync(join(root, 'profile/lock')), false);
  }
  const { options } = enrollmentFixture(t);
  await assert.rejects(initializePluginProfile({ ...options, resources: undefined }), /application resources are required/u);
});

test('upgrading a two-entry bundle loads all five entries while retaining user module state and config', enrollmentOptions, async t => {
  const { root, put, options } = enrollmentFixture(t);
  seedFixture(put, 'old-seed', '0.0.9', false);
  put('profile/package.json', { private: true, dependencies: {}, dsh: { profile: { bundles: ['@dowork/commander'] } } });
  const config = { dataDir: 'user-data', providers: { opaque: { model: 'unchanged/id' } }, voice: { enabled: false } };
  const overrides = JSON.stringify([
    { id: 'commander', config },
    { id: 'commander-link', disabled: true, config: { directory: 'user-link' } },
  ]);
  put('profile/cordis.patch.yml', overrides);
  const boot = await import(pathToFileURL(officialBoot).href);
  const anchor = join(root, 'runtime/package.json');
  put('runtime/package.json', { name: 'fixture-runtime', version: '0.0.0', dependencies: {} });
  const entries = () => {
    const profile = boot.loadProfileDirectory('dsh', options.profile, anchor);
    assert.deepEqual(profile.skippedBundles, []);
    return boot.composeEntries([...profile.layers.map(layer => layer.patches), profile.patches]);
  };
  await initializePluginProfile({ ...options, seed: join(root, 'old-seed') });
  assert.deepEqual(entries().map(row => row.id), ['commander', 'commander-link']);
  await initializePluginProfile(options);
  const upgraded = entries();
  assert.deepEqual(upgraded.map(row => row.id), ['commander', 'commander-harness', 'commander-superagent', 'commander-voice', 'commander-link']);
  assert.equal(upgraded.find(row => row.id === 'commander').name, 'benchgo-plugin');
  assert.deepEqual(upgraded.find(row => row.id === 'commander').config, config);
  assert.equal(upgraded.find(row => row.id === 'commander-link').disabled, true);
  assert.deepEqual(upgraded.find(row => row.id === 'commander-link').config, { directory: 'user-link' });
  assert.equal(readFileSync(join(options.profile, 'cordis.patch.yml'), 'utf8'), overrides);
});

/** Exercise the official metadata service and both Node resolvers from the profile's own parent. */
function resolvedProfilePlugin(root, profile) {
  const installAnchor = join(root, 'runtime/package.json');
  writeFileSync(installAnchor, JSON.stringify({ name: 'fixture-runtime', version: '0.0.0', dependencies: {} }));
  const code = `
    import { createRequire } from 'node:module';
    import { readFileSync } from 'node:fs';
    import { join, dirname } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const { bootPath, installAnchor, profile } = JSON.parse(process.argv[1]);
    const { PluginPackages, createRuntimeResolution, loadProfileDirectory } = await import(pathToFileURL(bootPath).href);
    const officialRequire = createRequire(bootPath);
    const { Context } = officialRequire('@deepseek-ai/cordis');
    const loaded = loadProfileDirectory('dsh', profile, installAnchor);
    const resolution = await createRuntimeResolution({ installAnchor, profile: loaded, home: dirname(profile) });
    const ctx = new Context();
    try {
      await ctx.plugin(PluginPackages, { resolution });
      const packages = ctx.pluginPackages;
      const parent = pathToFileURL(join(profile, 'package.json')).href;
      const selected = packages.packageOf('benchgo-plugin', parent);
      const requireFromProfile = createRequire(parent);
      const addon = officialRequire('node-addon-require-builtin');
      const loader = addon.requireBuiltin('internal/modules/esm/loader').getOrInitializeCascadedLoader();
      const actual = await loader.import('benchgo-plugin', parent, {});
      const client = await loader.import('benchgo-plugin/client', parent, {});
      console.log(JSON.stringify({
        tableVersion: resolution.entries.find(entry => entry.name === 'benchgo-plugin')?.version,
        metadataVersion: selected?.version,
        metadataPath: selected?.dir,
        manifestVersion: JSON.parse(readFileSync(join(selected.dir, 'package.json'), 'utf8')).version,
        entryPath: requireFromProfile.resolve('benchgo-plugin'),
        loadedVersion: actual.version, clientVersion: client.version,
      }));
    } finally { await ctx.fiber.dispose(); }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', code, JSON.stringify({ bootPath: officialBoot, installAnchor, profile })], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
}

function putLegacyProfilePlugin(put, version = '0.1.6') {
  put('profile/node_modules/benchgo/package.json', { name: 'benchgo', version, type: 'module', main: './src/plugin.mjs', exports: { '.': './src/plugin.mjs', './client': './lib/client.js', './package.json': './package.json' } });
  for (const file of ['src/plugin.mjs', 'lib/client.js']) put(`profile/node_modules/benchgo/${file}`, `export const version = ${JSON.stringify(version)};`);
}

for (const scenario of [
  { name: 'upgrades an old managed release', installed: '0.1.6', seed: '0.1.9', expected: '0.1.9' },
  { name: 'repairs a same-version reinstall', installed: '0.1.9', seed: '0.1.9', expected: '0.1.9' },
  { name: 'preserves a newer independent plugin', installed: '0.2.0', seed: '0.1.9', expected: '0.2.0' },
]) test(`installer ${scenario.name} despite a physical legacy profile package`, enrollmentOptions, async t => {
  for (const enabled of [true, false]) {
    const { root, put, options } = enrollmentFixture(t);
    put('resources/app.asar/package.json', { name: 'benchgo-desktop', version: '0.1.3' });
    seedFixture(put, 'seed', scenario.installed);
    const initial = await initializePluginProfile(options);
    assert.equal(initial.appVersion, '0.1.3');
    const manifestPath = join(options.profile, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dependencies['kept-plugin'] = '1.2.3';
    if (!enabled) manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== initial.bundleName);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    putLegacyProfilePlugin(put);
    if (enabled) {
      const stale = resolvedProfilePlugin(root, options.profile);
      assert.equal(stale.tableVersion, scenario.installed, 'the managed bundle already declares the installed release');
      if (scenario.installed === '0.1.6') {
        assert.equal(stale.metadataVersion, '0.1.6', 'a physical legacy package shadows even an undeclared dependency');
        assert.equal(stale.manifestVersion, '0.1.6');
        assert.equal(stale.loadedVersion, '0.1.6');
        assert.equal(stale.clientVersion, '0.1.6');
      }
    }
    seedFixture(put, 'installer-seed', scenario.seed);
    const result = await initializePluginProfile({ ...options, seed: join(root, 'installer-seed') });
    assert.equal(result.version, scenario.expected);
    assert.equal(result.appVersion, '0.1.3');
    assert.equal(result.enabled, enabled);
    const activated = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(activated.dependencies['kept-plugin'], '1.2.3');
    assert.equal(activated.dsh.plusInstall.appVersion, '0.1.3');
    if (!enabled) continue;
    const actual = resolvedProfilePlugin(root, options.profile);
    assert.equal(actual.tableVersion, scenario.expected, 'official bundle closure names the selected release');
    assert.equal(actual.metadataVersion, scenario.expected, 'metadata must not select the legacy physical package');
    assert.equal(actual.manifestVersion, scenario.expected, 'profile-relative manifest resolution uses the selected release');
    assert.equal(actual.loadedVersion, scenario.expected, 'actual ESM plugin loading uses the selected release');
    assert.equal(actual.clientVersion, scenario.expected, 'client subpath uses the selected release');
    assert.equal(realpathSync.native(actual.metadataPath), realpathSync.native(join(result.directory, 'node_modules/benchgo-plugin')));
    assert.equal(realpathSync.native(actual.entryPath), realpathSync.native(join(result.directory, 'node_modules/benchgo-plugin/src/plugin.mjs')));
  }
});

test('old enrollment migrates physically into profile while preserving enabled and disabled choices', enrollmentOptions, async t => {
  for (const enabled of [false, true]) {
    const { root, put, options } = enrollmentFixture(t);
    put('profile/.benchgo-enrolled.json', { schemaVersion: 1, package: '@dowork/commander', version: '0.1.0' });
    put('profile/package.json', { private: true, dependencies: { '@dowork/commander': '0.1.0', 'kept-plugin': '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', ...(enabled ? ['@dowork/benchgo-desktop'] : [])] } } });
    assert.equal((await initializePluginProfile(options)).reason, 'migrated');
    const state = await getInstallState(options.profile);
    assert.equal(state.enabled, enabled);
    assert.equal(state.appVersion, '0.1.0');
    const manifest = JSON.parse(readFileSync(join(root, 'profile/package.json'), 'utf8'));
    assert.equal(manifest.dependencies['kept-plugin'], '1.0.0');
    assert.equal(manifest.dependencies['@dowork/commander'], undefined);
    assert.equal(manifest.dependencies['benchgo'], undefined);
    assert.ok(manifest.dependencies[state.bundleName].startsWith('link:'));
    assert.equal(existsSync(join(options.profile, 'node_modules', state.bundleName, 'package.json')), true);
    assert.equal((await initializePluginProfile(options)).reason, 'already-enrolled');
    assert.equal(existsSync(join(root, 'profile/lock')), false);
  }
});

test('old sealed runtime cannot claim to support overriding its in-box Plus package', enrollmentOptions, async t => {
  const { put, options } = enrollmentFixture(t);
  put('runtime/node_modules/benchgo-plugin/package.json', { name: 'benchgo-plugin', version: '0.1.0' });
  await assert.rejects(initializePluginProfile(options), /新版桌面应用/);
});

test('a new plugin version migrates the profile when an official shared package changes', enrollmentOptions, async t => {
  const { root, put, options } = enrollmentFixture(t);
  const oldCordis = { name: '@deepseek-ai/cordis', version: '4.0.5-alpha.2' };
  const newCordis = { name: '@deepseek-ai/cordis', version: '4.1.0' };
  put('runtime/node_modules/@deepseek-ai/cordis/package.json', oldCordis);
  seedFixture(put, 'old-seed', '0.1.0');
  put('old-seed/release.json', { schemaVersion: 1, version: '0.1.0', platform: process.platform, arch: process.arch, shared: [oldCordis] });

  const previous = await initializePluginProfile({ ...options, seed: join(root, 'old-seed') });
  const previousMetadataPath = join(previous.directory, 'release.json');
  const previousMetadata = readFileSync(previousMetadataPath, 'utf8');
  const manifestPath = join(options.profile, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dependencies['kept-plugin'] = '1.2.3';
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== previous.bundleName);
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const modules = join(root, 'runtime-next/node_modules/@deepseek-ai');
  mkdirSync(modules, { recursive: true });
  for (const [name, source] of [
    ['dsh-app-boot', 'packages/boot/app-boot'], ['dsh-home-paths', 'packages/util/home-paths'],
    ['dsh-official-bundles', 'packages/util/official-bundles'],
  ]) symlinkSync(join(officialRoot, source), join(modules, name), 'junction');
  put('runtime-next/node_modules/@deepseek-ai/cordis/package.json', newCordis);
  seedFixture(put, 'next-seed', '0.1.1');
  put('next-seed/release.json', { schemaVersion: 1, version: '0.1.1', platform: process.platform, arch: process.arch, shared: [newCordis] });

  const current = await initializePluginProfile({ ...options, seed: join(root, 'next-seed'), runtime: join(root, 'runtime-next') });
  assert.equal(current.version, '0.1.1');
  assert.equal(current.enabled, false);
  const activated = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(activated.dependencies['kept-plugin'], '1.2.3');
  assert.equal(activated.dsh.plusInstall.version, '0.1.1');
  assert.equal(activated.dsh.plusInstall.directory, current.directory);
  assert.equal(activated.dsh.plusInstall.bundleName, current.bundleName);
  assert.equal(activated.dsh.profile.bundles.includes(previous.bundleName), false);
  assert.equal(activated.dsh.profile.bundles.includes(current.bundleName), false);
  assert.equal(readFileSync(previousMetadataPath, 'utf8'), previousMetadata);
  assert.deepEqual(JSON.parse(readFileSync(join(current.directory, 'release.json'), 'utf8')).shared, [newCordis]);
  assert.equal(existsSync(join(current.directory, 'node_modules/@deepseek-ai/cordis')), false);
  assert.equal(current.runtime, join(root, 'runtime-next'));
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(manifestPath)).dsh.plusInstall, 'runtime'), false);
});

test('reinstall refreshes app version and moved shared-runtime links without downgrading or enabling a disabled plugin', enrollmentOptions, async t => {
  const { root, put, options } = enrollmentFixture(t);
  const service = { name: '@deepseek-ai/dsh-llm', version: '0.2.1-alpha.3' };
  put('seed/release.json', { schemaVersion: 1, version: '0.1.0', platform: process.platform, arch: process.arch, shared: [service] });
  put('runtime/node_modules/@deepseek-ai/dsh-llm/package.json', service);
  await initializePluginProfile(options);
  const manifestPath = join(options.profile, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath));
  manifest.dsh.plusInstall.appVersion = '0.0.9';
  manifest.dependencies['kept-plugin'] = '1.2.3';
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== manifest.dsh.plusInstall.bundleName);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  put('profile/cordis.patch.yml', '# preserved after moving the application\n');
  const resources = join(root, 'moved-app/resources'), runtime = join(resources, 'app.asar.unpacked/dsh');
  put('moved-app/resources/app.asar/package.json', { name: 'benchgo-desktop', version: '0.1.3' });
  const moved = join(runtime, 'node_modules/@deepseek-ai');
  mkdirSync(moved, { recursive: true });
  symlinkSync(join(officialRoot, 'packages/boot/app-boot'), join(moved, 'dsh-app-boot'), 'junction');
  symlinkSync(join(officialRoot, 'packages/util/home-paths'), join(moved, 'dsh-home-paths'), 'junction');
  symlinkSync(join(officialRoot, 'packages/util/official-bundles'), join(moved, 'dsh-official-bundles'), 'junction');
  put('moved-app/resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-llm/package.json', service);
  rmSync(join(root, 'runtime/node_modules/@deepseek-ai/dsh-llm'), { recursive: true });
  const result = await initializePluginProfile({ ...options, resources, runtime });
  assert.equal(result.version, '0.1.0');
  assert.equal(result.appVersion, '0.1.3');
  assert.equal(result.enabled, false);
  assert.equal(existsSync(join(result.directory, 'node_modules/@deepseek-ai/dsh-llm')), false);
  assert.equal(result.runtime, runtime);
  const activated = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(activated.dsh.plusInstall.appVersion, '0.1.3');
  assert.equal(activated.dependencies['kept-plugin'], '1.2.3');
  assert.equal(readFileSync(join(options.profile, 'cordis.patch.yml'), 'utf8'), '# preserved after moving the application\n');
});

test('an active profile lock blocks installation before configuration changes', enrollmentOptions, async t => {
  const { root, put, options } = enrollmentFixture(t);
  const owner = `${process.pid}\n`;
  put('profile/lock', owner);
  await assert.rejects(initializePluginProfile(options), /busy/u);
  assert.equal(existsSync(join(root, 'profile/package.json')), false);
  assert.equal(readFileSync(join(root, 'profile/lock'), 'utf8'), owner);
});

test('a lock from a confirmed exited process is reclaimed and enrollment completes', enrollmentOptions, async t => {
  const { root, put, options } = enrollmentFixture(t);
  const exited = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  assert.equal(exited.status, 0);
  assert.throws(() => process.kill(exited.pid, 0), { code: 'ESRCH' });
  put('profile/lock', `${exited.pid}\n`);
  const result = await initializePluginProfile(options);
  assert.equal(result.enrolled, true);
  const manifest = JSON.parse(readFileSync(join(root, 'profile/package.json'), 'utf8'));
  assert.ok(manifest.dsh.profile.bundles.includes(result.bundleName));
  assert.equal(existsSync(join(root, 'profile/lock')), false);
});

test('invalid lock owners and failed permission probes do not authorize lock removal', enrollmentOptions, async t => {
  const { root, put, options } = enrollmentFixture(t);
  for (const owner of ['', 'invalid', '0', '-1', '9007199254740992']) {
    put('profile/lock', owner);
    await assert.rejects(initializePluginProfile(options), /busy/u);
    assert.equal(readFileSync(join(root, 'profile/lock'), 'utf8'), owner);
  }
  put('profile/lock', `${process.pid}\n`);
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error('permission denied'), { code: 'EPERM' }); });
  await assert.rejects(initializePluginProfile(options), /busy/u);
  assert.equal(readFileSync(join(root, 'profile/lock'), 'utf8'), `${process.pid}\n`);
  assert.equal(existsSync(join(root, 'profile/package.json')), false);
});

test('directory and symlink lock entries are rejected without deleting their targets', enrollmentOptions, async t => {
  const { root, options } = enrollmentFixture(t);
  const lock = join(root, 'profile/lock');
  mkdirSync(lock, { recursive: true });
  await assert.rejects(initializePluginProfile(options), /not a regular file/u);
  assert.equal(existsSync(lock), true);
  rmSync(lock, { recursive: true });
  const target = join(root, 'lock-target'); mkdirSync(target);
  symlinkSync(target, lock, 'junction');
  await assert.rejects(initializePluginProfile(options), /not a regular file/u);
  assert.equal(existsSync(lock), true);
  assert.equal(existsSync(target), true);
  assert.equal(existsSync(join(root, 'profile/package.json')), false);
});
