import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { prepareInstallerSources, prepareDesktopRenderer, startupArtwork } from './prepare-brand.mjs';

for (const newline of ['\n', '\r\n']) test('installer migration retains registered-directory guard: ' + JSON.stringify(newline), async t => {
  const root = await mkdtemp(join(tmpdir(), 'benchgo-installer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'deepseek-harness/apps/desktop/installer');
  const output = join(root, 'packaging');
  await mkdir(source, { recursive: true });
  const contents = [
    '    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"',
    '    ${If} $0 != $INSTDIR',
    '    ${OrIfNot} ${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
    '        RejectNonEmptyDirectory',
    '    ${EndIf}',
  ].join(newline);
  await writeFile(join(source, 'path.nsh'), contents);
  await writeFile(join(source, 'pages.nsh'), 'unchanged');
  await writeFile(join(source, 'uninstall.nsh'), 'File "${__FILEDIR__}\\..\\scripts\\command-path.ps1"');
  await writeFile(join(source, 'window-frame.cpp'), 'not an include');
  await prepareInstallerSources(root, output);
  const prepared = await readFile(join(output, 'path.nsh'), 'utf8');
  assert.ok(prepared.includes('${OrIf} ${FileExists} "$INSTDIR\\BenchGo.exe"'));
  assert.ok(prepared.includes('${If} $0 != $INSTDIR\n    ${OrIf} $1 != 1'));
  assert.equal(await readFile(join(source, 'path.nsh'), 'utf8'), contents);
  assert.equal(await readFile(join(output, 'pages.nsh'), 'utf8'), 'unchanged');
  assert.equal(await readFile(join(output, 'uninstall.nsh'), 'utf8'), `File "${join(root, 'deepseek-harness/apps/desktop/scripts')}\\command-path.ps1"`);
  await assert.rejects(readFile(join(output, 'window-frame.cpp')), { code: 'ENOENT' });
  await writeFile(join(source, 'path.nsh'), 'upstream changed ownership semantics');
  await assert.rejects(prepareInstallerSources(root, output), /ownership check changed/);
});


test('startup renderer embeds the unchanged transparent master with local animation hooks', async t => {
  const output = await mkdtemp(join(tmpdir(), 'benchgo-startup-renderer-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  await writeFile(join(output, 'startup-progress.css'), 'previous build output');
  await prepareDesktopRenderer(root, output);
  assert.deepEqual(await readFile(join(output, 'loading.css')), await readFile(join(root, 'plugins/shared/client/ui/loading.css')));
  await assert.rejects(readFile(join(output, 'startup-progress.css')), { code: 'ENOENT' });
  const master = await readFile(join(root, 'assets/brand/benchgo-mark.svg'), 'utf8');
  const artwork = startupArtwork(master);
  assert.equal(artwork.replace(' class="startup-mascot" aria-hidden="true" focusable="false"', ''), master.trim());
  for (const name of ['welcome.html', 'splash.html']) {
    const html = await readFile(join(output, name), 'utf8');
    assert.equal(html.split(artwork).length, 2);
    assert.doesNotMatch(html, /benchgo-app|<img|(?:src|href)="https?:/);
    assert.match(html, /data-part="eyes"/);
  }
  assert.throws(() => startupArtwork('<svg></svg>'), /transparent brand master changed/);
});
