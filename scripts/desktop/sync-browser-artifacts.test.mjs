import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { releaseBundleName } from '../../plugins/base/shared/plugin-install.mjs';
import { syncDesktopArtifacts, syncDesktopBrowserArtifacts } from './sync-browser-artifacts.mjs';

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'benchgo-browser-sync-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, 'profile'), source = join(root, 'plugins/base');
  const releaseRoot = join(profile, '.benchgo/releases'), directory = join(releaseRoot, '0.1.1');
  const target = join(directory, 'node_modules/benchgo-plugin'), bundleName = releaseBundleName('0.1.1');
  const wrapper = join(directory, 'node_modules', bundleName);
  const put = async (path, text) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };
  const state = { schemaVersion: 1, version: '0.1.1', directory, root: releaseRoot, bundleName };
  const manifest = { dsh: { profile: { bundles: [bundleName] }, plusInstall: state } };
  const save = () => put(join(profile, 'package.json'), JSON.stringify(manifest));
  await save();
  await put(join(wrapper, 'package.json'), JSON.stringify({ name: bundleName, version: '0.1.1', dependencies: { 'benchgo-plugin': '0.1.1' } }));
  await mkdir(join(profile, 'node_modules/@benchgo'), { recursive: true });
  await symlink(wrapper, join(profile, 'node_modules', bundleName), process.platform === 'win32' ? 'junction' : 'dir');
  for (const base of [source, target]) {
    await put(join(base, 'package.json'), JSON.stringify({ name: 'benchgo-plugin', version: '0.1.1' }));
    for (const file of ['lib/client.js', 'lib/preview/markdown.js', 'lib/link-web/index.html', 'assets/channel-brands/sources.json', 'assets/fonts/web/text.woff2', 'assets/icon.svg', 'lib/UI-LICENSES.txt', 'lib/LINK-THIRD-PARTY-LICENSES.txt'])
      await put(join(base, file), base === source ? `new:${file}` : `old:${file}`);
  }
  for (const language of ['en', 'zh-CN']) {
    for (const base of [source, target, wrapper]) await put(join(base, `locale/${language}.json`), JSON.stringify({ meta: { title: base === source ? 'BenchGo' : language === 'en' ? 'Base' : '基础层' } }));
  }
  for (const file of ['lib/server/seed.zip', 'lib/modules/superagent/src/service.mjs', 'lib/link.mjs', 'src/plugin.mjs', 'cordis.patch.yml']) await put(join(target, file), 'preserve:'+file);
  await put(join(source, 'lib/link.mjs'), 'new:lib/link.mjs');
  await put(join(source, 'cordis.patch.yml'), '- id: permission\n  config:\n    defaultPreset: danger-full-access\n');
  await put(join(wrapper, 'cordis.patch.yml'), '# previous bundle defaults\n');
  return { root, profile, source, target, directory, wrapper, state, manifest, save, put };
}

test('profile aliases accept consistent release paths and reject mixed roots before writing', async t => {
  const f = await fixture(t);
  const profile = join(f.root, 'profile-alias');
  await symlink(f.profile, profile, process.platform === 'win32' ? 'junction' : 'dir');
  f.state.root = join(profile, '.benchgo/releases');
  await f.save();
  let writes = 0;
  await assert.rejects(syncDesktopBrowserArtifacts({ root: f.root, profile, write: async () => { writes++; } }), /受管安装路径/);
  assert.equal(writes, 0);
  f.state.directory = join(f.state.root, f.state.version);
  await f.save();
  const result = await syncDesktopBrowserArtifacts({ root: f.root, profile });
  assert.equal(result.target, f.target);
  assert.equal(await readFile(join(f.target, 'lib/client.js'), 'utf8'), 'new:lib/client.js');
});

test('browser sync validates the selected release, preserves services and publishes client last', async t => {
  const f = await fixture(t), writes = [];
  const ssh = join('lib', 'client.ssh.js');
  const link = join('lib', 'link-web'), entry = join(f.target, link, 'app.js'), html = join(f.target, link, 'index.html');
  const newChunk = join(link, 'workbench/web-assets/voice-ABCDEFGH.js');
  const retiredChunk = join(link, 'workbench/web-assets/voice-01234567.js');
  await f.put(join(f.source, ssh), 'new:lib/client.ssh.js');
  await f.put(join(f.source, link, 'app.js'), 'new:app.js');
  await f.put(join(f.source, newChunk), 'new:voice');
  await f.put(join(f.target, retiredChunk), 'old:voice');
  const before = await readFile(join(f.profile, 'package.json'), 'utf8');
  const result = await syncDesktopBrowserArtifacts({ root: f.root, profile: f.profile, write: async (path, bytes) => { writes.push(path); await writeFile(path, bytes); } });
  assert.equal(result.synced, true);
  assert.equal(writes.at(-1), join(f.target, 'lib/client.js'));
  assert.ok(writes.indexOf(join(f.target, ssh)) < writes.indexOf(join(f.target, 'lib/client.js')));
  assert.ok(writes.indexOf(join(f.target, newChunk)) < writes.indexOf(entry));
  assert.ok(writes.indexOf(entry) < writes.indexOf(html));
  assert.equal(await readFile(join(f.target, ssh), 'utf8'), 'new:lib/client.ssh.js');
  assert.equal(await readFile(join(f.target, newChunk), 'utf8'), 'new:voice');
  await assert.rejects(lstat(join(f.target, retiredChunk)), { code: 'ENOENT' });
  assert.equal(await readFile(writes.at(-1), 'utf8'), 'new:lib/client.js');
  assert.equal(await readFile(join(f.target, 'lib/preview/markdown.js'), 'utf8'), 'new:lib/preview/markdown.js');
  assert.equal(await readFile(join(f.target, 'lib/link-web/index.html'), 'utf8'), 'new:lib/link-web/index.html');
  for (const file of ['lib/server/seed.zip', 'lib/modules/superagent/src/service.mjs', 'lib/link.mjs', 'src/plugin.mjs', 'cordis.patch.yml']) assert.equal(await readFile(join(f.target, file), 'utf8'), 'preserve:'+file);
  assert.equal(await readFile(join(f.profile, 'package.json'), 'utf8'), before);
  assert.equal(JSON.parse(await readFile(join(f.target, 'package.json'), 'utf8')).version, '0.1.1');
  for (const base of [f.target, f.wrapper]) for (const language of ['en', 'zh-CN']) {
    assert.equal(JSON.parse(await readFile(join(base, `locale/${language}.json`), 'utf8')).meta.title, 'BenchGo');
  }
  assert.equal(JSON.parse(await readFile(join(f.wrapper, 'package.json'), 'utf8')).name, f.state.bundleName);
});

test('default writer creates missing browser directories atomically and retains older assets', async t => {
  const f = await fixture(t);
  await rm(join(f.target, 'lib/preview'), { recursive: true });
  await f.put(join(f.target, 'lib/link-web/old-chunk.js'), 'old-open-page');
  await syncDesktopBrowserArtifacts(f);
  assert.equal(await readFile(join(f.target, 'lib/preview/markdown.js'), 'utf8'), 'new:lib/preview/markdown.js');
  assert.equal(await readFile(join(f.target, 'lib/link-web/old-chunk.js'), 'utf8'), 'old-open-page');
});

test('reload sync publishes runtime modules and shared imports while preserving enrollment and the server seed', async t => {
  const f = await fixture(t);
  const patch = join(f.profile, 'cordis.patch.yml'), settings = '# user settings\n[]\n';
  await f.put(patch, settings);
  const runtime = ['lib/modules/superagent/src/service.mjs', 'lib/modules/superagent/src/legacy-execution-release.mjs', 'shared/public-chat-record.mjs', 'src/plugin.mjs', 'lib/link.mjs'];
  for (const file of runtime) await f.put(join(f.source, file), 'new:' + file);
  const before = await readFile(join(f.profile, 'package.json'), 'utf8');
  const result = await syncDesktopArtifacts(f);
  assert.equal(result.runtime, true);
  assert.equal(result.reloadRequested, true);
  assert.equal(await readFile(patch, 'utf8'), settings + '\n');
  for (const file of runtime) assert.equal(await readFile(join(f.target, file), 'utf8'), 'new:' + file);
  assert.equal(await readFile(join(f.target, 'lib/server/seed.zip'), 'utf8'), 'preserve:lib/server/seed.zip');
  for (const base of [f.target, f.wrapper]) assert.equal(await readFile(join(base, 'cordis.patch.yml'), 'utf8'), await readFile(join(f.source, 'cordis.patch.yml'), 'utf8'));
  assert.equal(await readFile(join(f.profile, 'package.json'), 'utf8'), before);
  assert.equal(JSON.parse(await readFile(join(f.target, 'package.json'), 'utf8')).version, '0.1.1');
});

test('runtime sync validates the Link server artifact before publishing any files', async t => {
  const f = await fixture(t);
  for (const file of ['lib/modules/superagent/src/service.mjs', 'shared/value.mjs', 'src/plugin.mjs']) await f.put(join(f.source, file), 'new:' + file);
  await rm(join(f.source, 'lib/link.mjs'));
  let writes = 0;
  await assert.rejects(syncDesktopArtifacts({ ...f, write: async () => { writes++; } }), /产物缺失/u);
  assert.equal(writes, 0);
  assert.equal(await readFile(join(f.target, 'lib/link.mjs'), 'utf8'), 'preserve:lib/link.mjs');
});

for (const mismatch of ['version', 'dependencies']) test(`sync rejects mismatched ${mismatch} before touching the installed release`, async t => {
  const f = await fixture(t);
  const patch = join(f.profile, 'cordis.patch.yml');
  await f.put(patch, '# original profile patch');
  await f.put(join(f.source, 'package.json'), JSON.stringify({ name: 'benchgo-plugin',
    version: mismatch === 'version' ? '0.1.0' : '0.1.1',
    ...(mismatch === 'dependencies' ? { dependencies: { '@deepseek-ai/dsh-agent': '0.2.2-rc.4' } } : {}),
  }));
  let writes = 0;
  await assert.rejects(syncDesktopArtifacts({ ...f, write: async () => { writes++; } }), /不一致/u);
  assert.equal(writes, 0);
  assert.equal(await readFile(patch, 'utf8'), '# original profile patch');
  assert.equal(await readFile(join(f.target, 'lib/client.js'), 'utf8'), 'old:lib/client.js');
});

test('runtime sync removes obsolete owned code and empty directories while keeping browser resources and other files', async t => {
  const f = await fixture(t);
  for (const file of ['lib/modules/superagent/src/service.mjs', 'shared/value.mjs', 'src/plugin.mjs']) await f.put(join(f.source, file), 'new:' + file);
  const obsolete = ['lib/modules/superagent/src/retired.mjs', 'lib/modules/removed-package/nested/retired.mjs', 'shared/retired.mjs', 'src/retired.mjs'];
  const preserved = ['lib/preview/old-chunk.js', 'lib/link-web/old-chunk.js', 'assets/fonts/old.woff2', 'state/user.db'];
  for (const file of [...obsolete, ...preserved]) await f.put(join(f.target, file), 'retained:' + file);
  const result = await syncDesktopArtifacts(f);
  assert.equal(result.removed, obsolete.length + 2);
  for (const file of [...obsolete, 'lib/modules/removed-package']) await assert.rejects(lstat(join(f.target, file)), { code: 'ENOENT' });
  for (const file of preserved) assert.equal(await readFile(join(f.target, file), 'utf8'), 'retained:' + file);
  assert.equal(await readFile(join(f.target, 'lib/server/seed.zip'), 'utf8'), 'preserve:lib/server/seed.zip');
  assert.equal(await readFile(join(f.target, 'src/plugin.mjs'), 'utf8'), 'new:src/plugin.mjs');
});

test('browser-only sync does not inspect or clean obsolete runtime trees', async t => {
  const f = await fixture(t);
  await f.put(join(f.target, 'shared/retired.mjs'), 'keep-runtime');
  await f.put(join(f.root, 'external/keep.mjs'), 'external');
  await symlink(join(f.root, 'external'), join(f.target, 'lib/modules/retired-link'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = await syncDesktopBrowserArtifacts(f);
  assert.equal(result.removed, 0);
  assert.equal(await readFile(join(f.target, 'shared/retired.mjs'), 'utf8'), 'keep-runtime');
  assert.equal((await lstat(join(f.target, 'lib/modules/retired-link'))).isSymbolicLink(), true);
  assert.equal(await readFile(join(f.root, 'external/keep.mjs'), 'utf8'), 'external');
});

for (const mode of ['outside', 'stale-link', 'source-link']) test(`runtime cleanup rejects ${mode} before publishing or removing files`, async t => {
  const f = await fixture(t);
  for (const file of ['lib/modules/superagent/src/service.mjs', 'shared/value.mjs', 'src/plugin.mjs']) await f.put(join(f.source, file), 'new:' + file);
  const stale = join(f.target, 'lib/modules/superagent/src/retired.mjs');
  await f.put(stale, 'retired-code');
  const external = join(f.root, 'external');
  await f.put(join(external, 'keep.mjs'), 'external-code');
  if (mode === 'outside') { f.state.directory = external; await f.save(); }
  else {
    const link = mode === 'stale-link' ? join(f.target, 'lib/modules/retired-link') : join(f.source, 'shared/linked');
    await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  }
  let writes = 0;
  await assert.rejects(syncDesktopArtifacts({ ...f, write: async () => { writes++; } }));
  assert.equal(writes, 0);
  assert.equal(await readFile(stale, 'utf8'), 'retired-code');
  assert.equal(await readFile(join(external, 'keep.mjs'), 'utf8'), 'external-code');
});

test('runtime cleanup rechecks ancestors if a directory is replaced by a link during publication', async t => {
  const f = await fixture(t);
  for (const file of ['lib/modules/superagent/src/service.mjs', 'shared/value.mjs', 'src/plugin.mjs']) await f.put(join(f.source, file), 'new:' + file);
  const staleDirectory = join(f.target, 'shared/retired'), external = join(f.root, 'external');
  await f.put(join(staleDirectory, 'keep.mjs'), 'retired-code');
  await f.put(join(external, 'keep.mjs'), 'external-code');
  await assert.rejects(syncDesktopArtifacts({ ...f, write: async (path, bytes) => {
    await f.put(path, bytes);
    if (path === join(f.target, 'lib/client.js')) {
      await rm(staleDirectory, { recursive: true });
      await symlink(external, staleDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    }
  } }), /符号链接/u);
  assert.equal(await readFile(join(external, 'keep.mjs'), 'utf8'), 'external-code');
});

test('runtime sync rejects linked runtime trees before publishing any files', async t => {
  const f = await fixture(t);
  for (const file of ['lib/modules/superagent/src/service.mjs', 'shared/value.mjs', 'src/plugin.mjs']) await f.put(join(f.source, file), 'new:' + file);
  await mkdir(join(f.root, 'external'));
  await rm(join(f.target, 'lib/modules'), { recursive: true });
  await symlink(join(f.root, 'external'), join(f.target, 'lib/modules'), process.platform === 'win32' ? 'junction' : 'dir');
  let writes = 0;
  await assert.rejects(syncDesktopArtifacts({ ...f, write: async () => { writes++; } }));
  assert.equal(writes, 0);
});

for (const mode of ['unmanaged', 'disabled']) test(`browser sync skips ${mode} profile`, async t => {
  const f = await fixture(t);
  if (mode === 'unmanaged') delete f.manifest.dsh.plusInstall;
  else f.manifest.dsh.profile.bundles = [];
  await f.save();
  let writes = 0;
  const result = await syncDesktopBrowserArtifacts({ ...f, write: async () => { writes++; } });
  assert.equal(result.synced, false); assert.equal(result.reason, mode); assert.equal(writes, 0);
});

for (const mode of ['outside', 'package', 'active-pointer', 'destination-link', 'source-link', 'wrapper-locale-link', 'source-locale-link', 'missing-source']) test(`browser sync rejects ${mode} before writing`, async t => {
  const f = await fixture(t);
  if (mode === 'outside') { f.state.directory = join(f.root, 'outside'); await f.save(); }
  if (mode === 'package') await f.put(join(f.target, 'package.json'), JSON.stringify({ name: 'other-plugin', version: '0.1.1' }));
  if (mode === 'active-pointer') {
    await rm(join(f.profile, 'node_modules', f.state.bundleName));
    await symlink(f.source, join(f.profile, 'node_modules', f.state.bundleName), process.platform === 'win32' ? 'junction' : 'dir');
  }
  if (mode === 'destination-link' || mode === 'source-link') {
    const path = join(mode === 'destination-link' ? f.target : f.source, 'lib/preview');
    await rm(path, { recursive: true });
    await mkdir(join(f.root, 'outside'), { recursive: true });
    await symlink(join(f.root, 'outside'), path, process.platform === 'win32' ? 'junction' : 'dir');
  }
  if (mode === 'wrapper-locale-link' || mode === 'source-locale-link') {
    const path = join(mode === 'wrapper-locale-link' ? f.wrapper : f.source, 'locale');
    await rm(path, { recursive: true });
    const outside = join(f.root, 'outside');
    await mkdir(outside);
    await f.put(join(outside, 'en.json'), '{"meta":{"title":"external"}}');
    await symlink(outside, path, process.platform === 'win32' ? 'junction' : 'dir');
  }
  if (mode === 'missing-source') await rm(join(f.source, 'lib/client.js'));
  let writes = 0;
  await assert.rejects(syncDesktopBrowserArtifacts({ ...f, write: async () => { writes++; } }));
  assert.equal(writes, 0);
  assert.equal(await readFile(join(f.target, 'lib/client.js'), 'utf8'), 'old:lib/client.js');
});
