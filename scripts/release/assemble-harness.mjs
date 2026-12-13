/** Local, immutable staging only. One verified directory per native target. */
import { sign } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { allowedTargets, catalog, channel, readRelease, verifyArchive } from '../../plugins/base/shared/harness-feed.mjs';
import { distribution } from '../harness-plugin/commands.mjs';
import { fileDigest } from './record-artifact.mjs';
import pin from '../harness-plugin/version.json' with {type:'json'};

const officialKey = readFileSync(new URL('../../plugins/base/shared/update-public-key.pem',import.meta.url),'utf8');
export async function assembleHarness({ directories, out, privateKey, publicKey = officialKey }) {
  if (!directories.length || !privateKey) throw Error('Native builds and signing key required');
  const files = {}, tools = {}, copies = [];
  for (const dir of directories) {
    const raw = readFileSync(join(dir,catalog));
    const sig = readFileSync(join(dir,catalog+'.sig'));
    const platform = allowedTargets.find(t=>{
      try { readRelease(raw,sig,publicKey,pin.dsh,t); return true; } catch { return false; }
    });
    if (!platform || files[platform]) throw Error('Invalid, unsigned or duplicate build');
    const {version,artifact} = readRelease(raw,sig,publicKey,pin.dsh,platform);
    const record = JSON.parse(raw);
    if (record.commit !== pin.commit || version !== pin.version || record.channel !== channel) throw Error('Unexpected version');
    const file = join(dir,artifact.name);
    verifyArchive(readFileSync(file),artifact);
    files[platform] = artifact;
    copies.push([file,artifact.name]);
    const names = platform === 'win32-x64' ? ['BenchGo-Plugin-Setup.exe','benchgo-plugin.exe'] : ['benchgo-manager.cjs'];
    for (const name of names) {
      const path = join(dir,name);
      const digest = await fileDigest(path);
      if (record.tools?.[name] !== digest || (tools[name] && tools[name] !== digest))
        throw Error('Unsigned or inconsistent manager: ' + name);
      if (!tools[name]) copies.push([path,name]);
      tools[name] = digest;
    }
  }
  const raw = Buffer.from(JSON.stringify({schema:1, channel, ...pin, files, tools},null,2)+'\n');
  const signature = Buffer.from(sign(null,raw,privateKey).toString('base64')+'\n');
  for (const platform of Object.keys(files)) readRelease(raw,signature,publicKey,pin.dsh,platform);
  const site = readFileSync(new URL('../../benchgo-web/site/download.html',import.meta.url),'utf8');
  const placeholder = 'const pluginDistribution=null;';
  if (!site.includes(placeholder)) throw Error('Missing website release placeholder');
  // A fixture key never enables production download links.
  const content = publicKey === officialKey ? site.replace(placeholder, ()=>'const pluginDistribution=' +
    JSON.stringify(distribution(tools,files)).replaceAll('<','\\u003c') + ';') : site;
  mkdirSync(out);
  for (const [source,name] of copies) copyFileSync(source,join(out,name));
  writeFileSync(join(out,catalog),raw);
  writeFileSync(join(out,catalog+'.sig'),signature);
  writeFileSync(join(out,'download.html'),content);
  return { files, tools };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const {values,positionals:directories}=parseArgs({options:{out:{type:'string'}},allowPositionals:true});
  await assembleHarness({directories,out:resolve(values.out),privateKey:process.env.BENCHGO_UPDATE_PRIVATE_KEY});
}
