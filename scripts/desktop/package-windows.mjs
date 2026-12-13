import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { prepareInstallerSources } from './prepare-brand.mjs';
import { serverResourceDelivery } from './payload-policy.mjs';
import { nativeBuildEnvironment } from '../../deepseek-harness/apps/desktop/scripts/native-package-builds.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('BenchGo Windows packaging requires a native Windows x64 build host. Use the Windows installer workflow.');
const { values } = parseArgs({ options: {
  'server-resources': { type: 'string', default: 'full' },
  'preview-dir': { type: 'string' },
} });
const serverResources = serverResourceDelivery(values['server-resources']);
const root = fileURLToPath(new URL('../../', import.meta.url));
const engine = join(root, 'deepseek-harness');
const desktop = join(engine, 'apps/desktop');
const target = join(desktop, '.desktop-build/targets/win-x64');
const pnpm = join(desktop, 'node_modules/pnpm/bin/pnpm.cjs');
const env = { ...process.env, DSH_TELEMETRY_DISABLED: '1', DSH_DESKTOP_APP_ID: 'cn.draftgo.benchgo', DSH_DESKTOP_UNSIGNED: '1', DSH_DESKTOP_TARGET_PLATFORM: 'win32', DSH_DESKTOP_TARGET_ARCH: 'x64', CSC_IDENTITY_AUTO_DISCOVERY: 'false', ELECTRON_BUILDER_7Z_FILTER: 'BCJ' };
for (const key of Object.keys(env)) if (/^(?:DSH_DESKTOP_WINDOWS_|(?:WIN_)?CSC_(?!IDENTITY_AUTO_DISCOVERY)|APPLE_)/.test(key)) delete env[key];
function run(args, cwd = engine, environment = env) {
  console.log(`\n[Plus packaging] ${args.join(' ')}`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: environment, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`Packaging failed (${signal ?? code}): ${args.join(' ')}`)));
  });
}
const pm = (args, cwd) => run([pnpm, ...args], cwd);

// The official release pipeline injects its Windows helper before packing.
// Use the published package that already carries that release's native files.
const { version: harnessVersion, windowsCuaIntegrity } = JSON.parse(await readFile(join(root, 'upstream.json'), 'utf8'));
const windowsCuaTarball = `dsh-cua-windows-${harnessVersion}.tgz`;
const windowsCuaUrl = `https://registry.npmjs.org/@deepseek-ai/dsh-cua-windows/-/${windowsCuaTarball}`;
const packedWindowsCua = join(target, 'packed/dsh', `deepseek-ai-${windowsCuaTarball}`);
const windowsCuaCache = join(target, 'packed', windowsCuaTarball);
async function stageWindowsCua() {
  let bytes = await readFile(windowsCuaCache).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!bytes) {
    const response = await fetch(windowsCuaUrl, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`Official Windows CUA package download failed (${response.status})`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== windowsCuaIntegrity) {
    throw new Error(`Official Windows CUA package integrity mismatch for ${harnessVersion}`);
  }
  await writeFile(windowsCuaCache, bytes);
  await writeFile(packedWindowsCua, bytes);
}
await pm(['run', 'build:official']);
await pm(['run', 'build:native', '--arch', 'x64'], desktop);
// prepare:dsh verifies this helper's CPU, digest and LibreOffice SDK version.
await run([pnpm, '--dir', 'packages/experimental/app-cast', 'run', 'build:native', '--arch', 'x64'],
  engine, nativeBuildEnvironment('x64', env));
await run([join(root, 'scripts/desktop/prepare-tray.mjs')], root);
await pm(['run', 'release:pack', '--family', 'dsh', '--out', join(target, 'packed/dsh')]);
await stageWindowsCua();
await pm(['--dir', 'apps/desktop-host', 'pack', '--pack-destination', join(target, 'packed/dsh')]);
await pm(['run', 'release:pack', '--family', 'vendor', '--out', join(target, 'packed/vendor')]);
await mkdir(join(target, 'packed/landlock'), { recursive: true });
await pm(['--dir', 'native/system', 'run', 'build:ts']);
await pm(['--dir', 'native/system/packages/entry', 'pack', '--pack-destination', join(target, 'packed/landlock')]);
await pm(['run', 'prepare:runtime'], desktop);
await pm(['run', 'prepare:packages'], desktop);
await pm(['run', 'prepare:dsh'], desktop);
await access(join(target, 'dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe'));
await rm(join(target, 'plus-seed'), { recursive: true, force: true });
await run([join(root, 'scripts/desktop/plugin-bundle.mjs'), 'stage', '--runtime', join(target, 'dsh'), '--output', join(target, 'plus-seed'), '--server-resources', serverResources], root);
await pm(['exec', 'tsx', join(root, 'scripts/desktop/seal-runtime.mjs'), join(target, 'dsh')], desktop);

const installerSources = join(root, '.local/desktop/installer');
await prepareInstallerSources(root, installerSources);
const include = (await readFile(join(desktop, 'scripts/installer.nsh'), 'utf8')).replaceAll('\r\n', '\n').replaceAll('${__FILEDIR__}', join(desktop, 'scripts')).replace('!define INSTALLER_SOURCE_DIR', '!define /ifndef INSTALLER_SOURCE_DIR');
if (include.split('!macro customInstall\n').length !== 2) throw new Error('Official installer changed: customInstall hook must be reviewed');
if (include.split('!macro customInit\n').length !== 2) throw new Error('Official installer changed: customInit hook must be reviewed');
const directoryTransactions = (await readFile(join(desktop, 'scripts/installer-directories.nsh'), 'utf8')).replaceAll('\r\n', '\n');
const directoryCommit = '!macro dshFinishDirectories\n  StrCpy $dshNewMoved ""\n  ${If} $dshOldMoved == "1"\n    RMDir /r "\\\\?\\$dshOldDirectory"\n    StrCpy $dshOldMoved ""\n  ${EndIf}\n!macroend';
if (directoryTransactions.split(directoryCommit).length !== 2) throw new Error('Official installer changed: review deferred post-commit cleanup');
const bootstrap = `
!ifndef BUILD_UNINSTALLER
Var dshPreviousInstallLocation
Var dshPreviousShortcutName
Var benchgoRetiredDirectory
!endif

!macro customInit
  ReadRegStr $dshPreviousInstallLocation HKCU "\${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ReadRegStr $dshPreviousShortcutName HKCU "\${INSTALL_REGISTRY_KEY}" "ShortcutName"
  !insertmacro dshOfficialCustomInit
!macroend

!macro customInstall
  ; Keep the official promotion/rollback and commit point. Only retire the
  ; already-replaced tree for cleanup after the new workspace is visible.
  StrCpy $benchgoRetiredDirectory ""
  \${If} $dshOldMoved == "1"
    StrCpy $benchgoRetiredDirectory $dshOldDirectory
    StrCpy $dshOldMoved ""
  \${EndIf}
  ; Keep the status job open through BenchGo profile initialization.
  Push $RestartStatusJob
  StrCpy $RestartStatusJob 0
  !insertmacro dshOfficialCustomInstall
  Pop $RestartStatusJob
  Push $R0
  Push $R1
  Push $R2
  Push $0
  Push $1
  ReadEnvStr $R2 ELECTRON_RUN_AS_NODE
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i("ELECTRON_RUN_AS_NODE", "1").r0'
  nsExec::ExecToStack '"$INSTDIR\\BenchGo.exe" --expose-internals "$INSTDIR\\resources\\benchgo\\plugin-bundle.mjs" init-profile --resources "$INSTDIR\\resources" --runtime "$INSTDIR\\resources\\app.asar.unpacked\\dsh" --retired-directory "$benchgoRetiredDirectory"'
  Pop $R0
  Pop $R1
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i("ELECTRON_RUN_AS_NODE", "$R2").r1'
  \${If} $RestartStatusJob != ""
  \${AndIf} $RestartStatusJob != 0
    System::Call 'kernel32::CloseHandle(p $RestartStatusJob)'
    StrCpy $RestartStatusJob 0
  \${EndIf}
  \${If} $R0 != 0
    MessageBox MB_OK|MB_ICONSTOP "BenchGo 初始化失败。请关闭 BenchGo 后重新运行安装程序。$\\r$\\n$R1" /SD IDOK
    SetErrorLevel 2
    Quit
  \${EndIf}
  ; Current releases use the BenchGo shortcut name. Do not delete it during
  ; same-version repair; there is no older branded shortcut to migrate.
  Pop $1
  Pop $0
  Pop $R2
  Pop $R1
  Pop $R0
!macroend
`;
await mkdir(join(root, '.local/desktop'), { recursive: true });
// Includes in the official text are relative to its original directory.
await writeFile(join(root, '.local/desktop/installer-plus.nsh'), `!addincludedir "${join(desktop, 'scripts')}"\n!define INSTALLER_SOURCE_DIR "${installerSources}"\n!define INSTALLER_BUILD_DIR "${join(root, '.local/desktop/brand')}"\n!define INSTALLER_STRINGS_FILE "${join(root, '.local/desktop/brand/strings-plus.nsh')}"\n${include.replace('!macro customInit\n', '!macro dshOfficialCustomInit\n').replace('!macro customInstall\n', '!macro dshOfficialCustomInstall\n')}${bootstrap}`);
const preview = values['preview-dir'];
await pm(['exec', 'electron-builder', '--config', join(root, 'scripts/desktop/electron-builder.config.mjs'),
  '--win', ...(preview ? ['dir', `--config.directories.output=${resolve(root, preview)}`] : []), '--x64', '--publish', 'never'], desktop);
if (!preview) await pm(['exec', 'tsx', join(root, 'scripts/desktop/smoke-windows.mjs')], desktop);
