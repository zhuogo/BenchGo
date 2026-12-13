/** Generate a local copy for review without enabling any unpublished URL. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { distribution } from './commands.mjs';
import { allowedTargets } from '../../plugins/base/shared/harness-feed.mjs';

const folder=resolve(process.argv[2] || 'artifacts/harness-plugin/test');
const tools=JSON.parse(readFileSync(join(folder,'tools.json')));
const targets=allowedTargets.filter(t=>t !== 'win32-x64' || tools['benchgo-plugin.exe']);
const preview=join(folder,'preview');
mkdirSync(preview,{recursive:true});
writeFileSync(join(preview,'download.html'),readFileSync(new URL('../../benchgo-web/site/download.html',import.meta.url),'utf8')
  .replace('const response=await fetch(catalogUrl,', "if (location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1') throw new Error('local preview');\n  const response=await fetch(catalogUrl,"));
writeFileSync(join(preview,'commands.preview.json'),JSON.stringify({
  warning:'Unpublished command templates. Do not run.',
  templates:distribution(tools,Object.fromEntries(targets.map(t=>[t,true]))),
},null,2)+'\n');
