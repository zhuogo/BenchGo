import { build } from 'esbuild';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyArtifact, copyArtifacts, writeArtifact } from './write-artifact.mjs';
const require = createRequire(import.meta.url);
export async function buildPreview() {
  const out = new URL('../lib/preview/', import.meta.url);
  await mkdir(out, { recursive: true });
  const result = await build({ entryPoints: ['markdown', 'pdf'].map(name => fileURLToPath(new URL(`../client/preview/${name}.mjs`, import.meta.url))), outdir: fileURLToPath(out), bundle: true, write: false, format: 'esm', platform: 'browser', minify: true, target: 'es2022', legalComments: 'eof' });
  for (const file of result.outputFiles) await writeArtifact(file.path, file.contents);
  await copyArtifact(require.resolve('pdfjs-dist/build/pdf.worker.min.mjs'), new URL('pdf-worker.js', out));
  const resources = [];
  const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));
  for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
    await copyArtifacts(join(pdfRoot, folder), new URL(folder + '/', out));
    for (const file of await readdir(join(pdfRoot, folder))) resources.push(`${folder}/${file}`);
  }
  await writeArtifact(fileURLToPath(new URL('resources.json', out)), JSON.stringify(resources));
  const licenses = [];
  for (const [name, file] of [['marked', 'LICENSE'], ['dompurify', 'LICENSE'], ['pdfjs-dist', 'LICENSE']]) {
    let base;
    try { base = dirname(require.resolve(`${name}/package.json`)); }
    catch (error) {
      if (error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
        base = dirname(require.resolve(name));
        while (true) {
          try { const pkg = JSON.parse(await readFile(join(base, 'package.json'), 'utf8')); if (pkg.name === name) break; } catch {}
          const parent = dirname(base); if (parent === base) throw error; base = parent;
        }
      } else throw error;
    }
    licenses.push(`## ${name}\n\n${await readFile(join(base, file), 'utf8')}`);
  }
  await writeArtifact(fileURLToPath(new URL('LICENSES.txt', out)), licenses.join('\n\n'));
  for (const file of ['docx.js', 'sheet-worker.js', 'pptx.js']) await rm(new URL(file, out), { force: true });
  await rm(new URL('notices/pptx-renderer/', out), { recursive: true, force: true });
  console.log('BenchGo preview renderers built (lazy assets)');
}
