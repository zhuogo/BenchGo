import { sources } from '../../plugins/base/shared/harness-feed.mjs';

const actions = ['install','check','update','rollback','uninstall','status','recover'];

// Copyable commands pin the actual executable bytes, independently of the
// catalog signature that the manager subsequently verifies.
export function installCommand(os, tools, action = 'install') {
  const win = os === 'windows';
  const file = win ? 'benchgo-plugin.exe' : 'benchgo-manager.cjs';
  const digest = tools[file];
  if (!actions.includes(action) || !['windows','mac','linux'].includes(os) || !/^[a-f0-9]{64}$/.test(digest))
    throw Error('Missing verified manager');
  const [primary, backup] = sources.map(url => url + file);
  if (win) return [
    "& { $ErrorActionPreference='Stop'",
    "$f=Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()+'.exe')",
    "try { try { Invoke-WebRequest -UseBasicParsing -Uri '" + primary + "' -OutFile $f } catch { Invoke-WebRequest -UseBasicParsing -Uri '" + backup + "' -OutFile $f }",
    "if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash -ne '" + digest + "') { throw 'SHA256 mismatch' }",
    "& $f " + action, "if ($LASTEXITCODE) { throw 'BenchGo failed' } } finally { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue } }",
  ].join('; ');
  const host = os === 'mac'
    ? 'h="/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"; [ -x "$h" ] || h="$HOME/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"'
    : 'h="$(command -v deepseek-harness || true)"; [ -x "$h" ] || h="/opt/DeepSeek Harness/deepseek-harness"';
  const sum = os === 'mac' ? 'shasum -a 256' : 'sha256sum';
  const fetch = "curl -fsSL --proto '=https' --proto-redir '=https' -o \"$f\" ";
  return [
    '(set -eu',host,'h="$' + '{BENCHGO_HARNESS_EXE:-$h}"',
    '[ -x "$h" ] || { echo "Set BENCHGO_HARNESS_EXE to the official Desktop executable" >&2; exit 1; }',
    'd="$(mktemp -d)"','f="$d/manager.cjs"', 'trap \'rm -f "$f"; rmdir "$d"\' EXIT',
    fetch + primary + ' || ' + fetch + backup,
    'printf \'%s  %s\\n\' ' + digest + ' "$f" | ' + sum + ' -c -',
    'env -u NODE_OPTIONS -u ELECTRON_NO_ASAR ELECTRON_RUN_AS_NODE=1 "$h" "$f" ' + action + ')',
  ].join('; ');
}

export function distribution(tools, files) {
  const setup = 'BenchGo-Plugin-Setup.exe';
  const docs = {};
  for (const [os,targets] of Object.entries({ windows:['win32-x64'], mac:['darwin-x64','darwin-arm64'], linux:['linux-x64'] })) {
    if (!targets.some(t => files[t])) continue;
    if (os === 'windows' && !/^[a-f0-9]{64}$/.test(tools[setup])) throw Error('Missing Windows setup');
    docs[os] = { targets: targets.filter(t=>files[t]),
      commands: Object.fromEntries(actions.map(action=>[action,installCommand(os,tools,action)])),
      ...(os==='windows' && { setup:sources[0]+setup, backup:sources[1]+setup, sha256:tools[setup] }) };
  }
  return docs;
}
