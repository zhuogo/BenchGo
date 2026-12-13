import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleHarness } from '../release/assemble-harness.mjs';
import { Script } from 'node:vm';
import { catalog, channel, target, sources, readRelease, latestRelease, getArchive,
  pluginChecks, verifyArchive, sha256 } from '../../plugins/base/shared/harness-feed.mjs';
import { distribution } from './commands.mjs';
import pin from './version.json' with { type:'json' };

const text = path => readFileSync(new URL(path,import.meta.url),'utf8');
const payload = Buffer.from('local artifact');
const keys = generateKeyPairSync('ed25519',{publicKeyEncoding:{type:'spki',format:'pem'}});
const artifact = {name:channel+'-'+pin.version+'-'+target+'.tgz', size:payload.length, sha256:sha256(payload)};
function fixture(change={}) {
  const bytes = Buffer.from(JSON.stringify({ schema:1, channel, dsh:pin.dsh, version:pin.version, files:{[target]:artifact}, ...change }));
  const signature = Buffer.from(sign(null,bytes,keys.privateKey).toString('base64'));
  return {bytes,signature};
}
const {bytes,signature} = fixture();
const stub = async url => new Response(url.endsWith('.sig')?signature:url.endsWith(catalog)?bytes:payload);

test('official package inserts only five providers with private storage',()=>{
  const patch = text('./cordis.patch.yml');
  assert.deepEqual([...patch.matchAll(/name: (\S+)/g)].map(m=>m[1]),
    ['benchgo-plugin','benchgo-plugin/harness-plugin','benchgo-plugin/superagent-plugin','benchgo-plugin/voice-plugin','benchgo-plugin/link-plugin']);
  assert.doesNotMatch(patch,/permission|approval|preset|sqlite|disabled|session-query|update-channel/i);
  assert.match(patch,/standalone: true/);
  assert.match(patch,/storages\/benchgo-harness\/voice/);
});

test('mismatched key, host, platform, old update format and corrupt payload fail closed',()=>{
  assert.throws(()=>readRelease(bytes,signature,text('../../plugins/base/shared/update-public-key.pem'),pin.dsh));
  assert.throws(()=>readRelease(bytes,signature,keys.publicKey,'0.3.0'));
  assert.throws(()=>readRelease(bytes,signature,keys.publicKey,pin.dsh,'win32-arm64'));
  assert.throws(()=>verifyArchive(Buffer.alloc(payload.length),artifact));
  for (const change of [{channel:'plugin-updates'},{version:'../'},{files:{[target]:{...artifact,name:'benchgo-plugin.tar.gz'}}}]) {
    const f=fixture(change);
    assert.throws(()=>readRelease(f.bytes,f.signature,keys.publicKey,pin.dsh));
  }
});

test('website first, release fallback for transport failure only',async()=>{
  const calls=[];
  const failingWebsite = async url => {
    calls.push(url);
    return url.startsWith(sources[0]) ? new Response('',{status:404}) : stub(url);
  };
  const result=await latestRelease(keys.publicKey,pin.dsh,failingWebsite);
  assert.deepEqual(await getArchive(result.artifact,failingWebsite),payload);
  assert.equal(calls[0],sources[0]+catalog);
  assert.equal(calls.at(-1),sources[1]+artifact.name);
  await assert.rejects(()=>latestRelease(keys.publicKey,pin.dsh,async url=>url.startsWith(sources[0]) ?
    new Response('tampered') : stub(url)));
  await assert.rejects(()=>getArchive(artifact,async url=>url.startsWith(sources[0]) ?
    new Response('short') : stub(url)));
  await assert.rejects(()=>getArchive(artifact,async()=>Response.redirect('http://localhost/')));
});

test('standalone update service checks the plugin only',async()=>{
  const service=pluginChecks('0.0.1',pin.dsh,keys.publicKey,stub);
  assert.equal((await service.dispatch({action:'status'})).release,undefined);
  const checked=await service.dispatch({action:'check'});
  assert.equal(checked.release.plugin.available,true);
  assert.equal(checked.release.app,undefined);
  for(const action of ['install','configure','restart']) await assert.rejects(()=>service.dispatch({action}));
});

test('copy commands pin bytes before invoking the manager and never run remote scripts',()=>{
  const tools=Object.fromEntries(['benchgo-plugin.exe','benchgo-manager.cjs','BenchGo-Plugin-Setup.exe'].map(name=>[name,sha256(payload)]));
  const docs=distribution(tools,{'win32-x64':true,'darwin-arm64':true,'linux-x64':true});
  for(const os of ['windows','mac','linux']) for(const command of Object.values(docs[os].commands)){
    assert.ok(command.includes(sources[0]) && command.includes(sources[1]));
    assert.ok(command.indexOf(sha256(payload))>0 && command.indexOf(sha256(payload))<command.lastIndexOf(os==='windows'?'& $f':'"$h" "$f"'));
    assert.doesNotMatch(command,/ExecutionPolicy|Bypass|iex\b|sudo|\|\s*(bash|sh|node)\b|npm install/i);
  }
  assert.equal(distribution(tools,{'linux-x64':true}).windows,undefined);
});

test('unpublished website has no live plugin URL, embedded JS parses offline',()=>{
  const html=text('../../benchgo-web/site/download.html');
  assert.equal([...html.matchAll(/data-product-id="/g)].length,3);
  assert.match(html,/const pluginDistribution=null;/);
  assert.match(html,/id="copy-command"[^>]*disabled/);
  assert.doesNotMatch(html,/href="[^"]*BenchGo-Plugin-Setup/);
  for (const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(match[1]);
});

test('fixture assembly rejects changed manager bytes and cannot enable release links',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'bg-contract-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const names=target==='win32-x64'?['BenchGo-Plugin-Setup.exe','benchgo-plugin.exe']:['benchgo-manager.cjs'];
  const tools=Object.fromEntries(names.map(name=>[name,sha256(payload)]));
  const f=fixture({commit:pin.commit,tools});
  for(const name of [...names,artifact.name])writeFileSync(join(dir,name),payload);
  writeFileSync(join(dir,catalog),f.bytes);
  writeFileSync(join(dir,catalog+'.sig'),f.signature);
  const opts={directories:[dir],out:join(dir,'release'),...keys};
  await assembleHarness(opts);
  assert.match(readFileSync(join(opts.out,'download.html'),'utf8'),/const pluginDistribution=null;/);
  writeFileSync(join(dir,names[0]),'changed');
  await assert.rejects(()=>assembleHarness({...opts,out:join(dir,'second')}),/inconsistent manager/);
});
