import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { stagePluginBundle } from '../desktop/plugin-bundle.mjs';
import { fileDigest } from '../release/record-artifact.mjs';
import { buildTools } from './tools.mjs';
import { distribution } from './commands.mjs';
import { channel, target, catalog, readRelease, allowedTargets } from '../../plugins/base/shared/harness-feed.mjs';

const here = import.meta.dirname;
const root = resolve(here, '../..');
const req = createRequire(join(root, 'plugins/base/package.json'));
const json = path => JSON.parse(readFileSync(path));
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const pin = json(join(here, 'version.json'));
const upstream = json(join(root, 'upstream.json'));
const official = join(root, 'deepseek-harness');
if (pin.dsh !== upstream.version || pin.commit !== upstream.commit ||
    execFileSync('git', ['rev-parse','HEAD'], { cwd: official, encoding:'utf8' }).trim() !== pin.commit ||
    execFileSync('git', ['status','--porcelain','-uno'], { cwd: official, encoding:'utf8' }).trim())
  throw Error('Expected an unmodified official Harness checkout at ' + pin.commit);

const { values } = parseArgs({ options: { out: { type:'string' }, runtime: { type:'string' },
  release: { type:'boolean' }, pair: { type:'boolean' }, tools: { type:'boolean' } } });
if (values.release && (values.pair || values.tools)) throw Error('Fixture options cannot sign production releases');
const out = resolve(values.out || 'artifacts/harness-plugin/' + (values.release ? 'release' : 'test'));
if (values.release && (!process.env.BENCHGO_UPDATE_PRIVATE_KEY || existsSync(out)))
  throw Error('Production staging requires an unused output directory and release signing key');
const production = readFileSync(join(root, 'plugins/base/shared/update-public-key.pem'), 'utf8');
const keys = values.release ? { publicKey: production, privateKey: process.env.BENCHGO_UPDATE_PRIVATE_KEY }
  : generateKeyPairSync('ed25519', { publicKeyEncoding: { type:'spki', format:'pem' } });
const temp = mkdtempSync(join(tmpdir(), 'bg-pkg-'));
const batch = values.pair ? ['0.0.9', pin.version] : [pin.version];

async function pack() {
  if (!allowedTargets.includes(target)) throw Error('Unsupported platform');
  const seed = stagePluginBundle({ runtime: values.runtime, output: temp, standalone: true });
  const bundle = join(temp, 'package');
  renameSync(join(temp, 'node_modules', seed.bundle), bundle);
  mkdirSync(join(bundle, 'node_modules'));
  const module = join(bundle, 'node_modules/benchgo-plugin');
  renameSync(seed.destination, module);
  if (!existsSync(join(module,'node_modules/@img/sharp-' + target, 'package.json')) ||
      !existsSync(join(module,'node_modules/dsh-ops/runtime', target))) throw Error('Missing native dependencies');
  // A selected composition is not itself a provider in RC1. Keep the real provider
  // and all private dependencies nested, so the resolver shares Cordis with DSH.
  const wrapper = json(join(bundle,'package.json'));
  const payload = json(join(module,'package.json'));
  const engines = { node: '>=24.9.0', dsh: pin.dsh };
  Object.assign(wrapper, { name: channel, engines, cpu:[process.arch], os:[process.platform],
    bundledDependencies: ['benchgo-plugin'] });
  wrapper.dsh.bundle.platforms = [process.platform];
  for (const key of ['scripts','devDependencies','optionalDependencies','peerDependencies','publishConfig','files']) delete payload[key];
  payload.dependencies = Object.fromEntries(Object.entries(payload.dependencies).filter(([name]) => !seed.shared.some(row => row.name === name)));
  payload.private = true;
  payload.engines = engines;
  payload.benchgo = { standalone: true };
  for (const path of [bundle, module]) cpSync(join(here, 'cordis.patch.yml'), join(path, 'cordis.patch.yml'));
  const files = [];
  for (const version of batch) {
    const folder = values.pair ? join(out, version) : out;
    mkdirSync(folder, { recursive:true });
    wrapper.version = payload.version = wrapper.dependencies['benchgo-plugin'] = version;
    write(join(bundle, 'package.json'), wrapper);
    write(join(module, 'package.json'), payload);
    const name = channel + '-' + version + '-' + target + '.tgz';
    const file = join(folder, name);
    await req('tar').c({ cwd:temp, file, gzip:true, portable:true, noMtime:true }, ['package']);
    const artifact = { name, size: statSync(file).size, sha256: await fileDigest(file) };
    const manifest = join(folder,catalog);
    write(manifest, { schema:1, channel, version, dsh:pin.dsh, commit:pin.commit, files:{ [target]:artifact }, tools });
    const bytes = readFileSync(manifest);
    const signature = Buffer.from(sign(null, bytes, keys.privateKey).toString('base64') + '\n');
    readRelease(bytes, signature, keys.publicKey, pin.dsh);
    writeFileSync(manifest + '.sig', signature);
    files.push(file);
    console.log(artifact);
  }
  return files;
}

let tools;
try {
  mkdirSync(out, { recursive:true });
  if (!values.release && !values.tools) writeFileSync(join(out, 'fixture-public.pem'), keys.publicKey);
  await buildTools({ out, production, fixture: values.release ? null : readFileSync(join(out,'fixture-public.pem'),'utf8') });
  tools = Object.fromEntries(Object.entries(json(join(out,'tools.json'))).filter(([name])=>!name.startsWith('TEST-')));
  write(join(out, 'commands.preview.json'), distribution(tools, Object.fromEntries(
    allowedTargets.filter(t=>t !== 'win32-x64' || tools['benchgo-plugin.exe']).map(t=>[t,true]))));
  if (!values.tools) await pack();
} finally { rmSync(temp, { recursive:true, force:true }); }
