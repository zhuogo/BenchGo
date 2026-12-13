import { createRequire } from 'node:module';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileDigest } from '../release/record-artifact.mjs';

const here = import.meta.dirname;
const req = createRequire(resolve(here,'../../plugins/base/package.json'));
export async function buildTools({ out, production, fixture }) {
  const checksums = {};
  for (const key of [production,fixture].filter(Boolean)) {
    const test = key === fixture;
    const prefix = test ? 'TEST-' : '';
    const file = join(out, prefix + 'benchgo-manager.cjs');
    await req('esbuild').build({ entryPoints:[join(here,'manager.mjs')], bundle:true, platform:'node',
      outfile:file, format:'cjs', target:'node24', minify:true, legalComments:'eof', nodePaths:[resolve(here,'../../plugins/base/node_modules')],
      define: { TRUST_ROOT:JSON.stringify(key), FIXTURE:JSON.stringify(test), 'import.meta.url':'undefined',
        PATCH:JSON.stringify(readFileSync(join(here,'cordis.patch.yml'),'utf8').replaceAll('\r\n','\n')) } });
    const files = [file];
    if (process.platform === 'win32' && existsSync(join(here,'Installer.cs'))) {
      for (const gui of [true,false]) {
        const exe = join(out, prefix + (gui ? 'BenchGo-Plugin-Setup.exe' : 'benchgo-plugin.exe'));
        execFileSync(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
          '/nologo','/target:' + (gui ? 'winexe':'exe'),'/optimize+', '/utf8output',
          '/win32icon:' + resolve(here,'../../assets/brand/favicon.ico'),
          '/define:' + (gui ? 'GUI' : 'CLI') + (test ? ';FIXTURE' : ''),
          '/resource:' + file + ',manager','/out:' + exe,join(here,'Installer.cs')], {stdio:'inherit', windowsHide:true});
        files.push(exe);
      }
    }
    for (const f of files) checksums[f.slice(out.length+1)] = await fileDigest(f);
  }
  writeFileSync(join(out,'tools.json'), JSON.stringify(checksums,null,2) + '\n');
}
