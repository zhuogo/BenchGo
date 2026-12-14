import { fileURLToPath } from 'node:url';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { sharedUiStyles, writeUiLicenses } from '../../base/scripts/shared-ui.mjs';
import { copyArtifact, writeArtifact } from '../../base/scripts/write-artifact.mjs';
import { linkPrimitives, officialUiEntries, officialUiLoaders } from './official-ui.mjs';
import { LINK_WEB_CHUNKS, linkWebChunk } from '../src/transport/web-assets.mjs';

const localRequire = createRequire(import.meta.url);
const commanderRequire = createRequire(new URL('../../base/package.json', import.meta.url));
let build;
try { ({ build } = localRequire('esbuild')); } catch { ({ build } = commanderRequire('esbuild')); }

const out = fileURLToPath(new URL('../dist/web/', import.meta.url));
const official = await officialUiEntries();
await mkdir(out, { recursive: true });
const result = await build({
  absWorkingDir: fileURLToPath(new URL('../../../', import.meta.url)),
  entryPoints: { app: fileURLToPath(new URL('../client/main.jsx', import.meta.url)) }, outdir: out,
  chunkNames: LINK_WEB_CHUNKS + '[name]-[hash]', bundle: true, splitting: true, minify: true, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic', write: false, metafile: true,
  nodePaths: [fileURLToPath(new URL('../node_modules/', import.meta.url)), fileURLToPath(new URL('../../base/node_modules/', import.meta.url))],
  alias: { react: fileURLToPath(new URL('../node_modules/react', import.meta.url)), 'react-dom': fileURLToPath(new URL('../node_modules/react-dom', import.meta.url)), ...official },
  plugins: [linkPrimitives(official['@deepseek-ai/dsh-client-ui-primitives']), sharedUiStyles()], loader: { '.css': 'text', '.json': 'json', '.svg': 'text', ...officialUiLoaders }, logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' },
});
export const linkWebInputs = Object.keys(result.metafile.inputs);
const entry = join(out, 'app.js'), chunkDirectory = join(out, LINK_WEB_CHUNKS);
const chunks = result.outputFiles.filter(file => file.path.endsWith('.js') && file.path !== entry);
for (const file of chunks) {
  const name = basename(file.path);
  if (file.path !== join(chunkDirectory, name) || !linkWebChunk(LINK_WEB_CHUNKS + name)) throw Error('Unexpected Link web chunk: ' + file.path);
  await writeArtifact(file.path, file.contents);
}
await writeUiLicenses(`${out}/UI-LICENSES.txt`);
const bridge = await build({
  entryPoints: [fileURLToPath(new URL('../client/workbench-bridge.mjs', import.meta.url))], outfile: `${out}/workbench.js`,
  bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false,
});
await writeArtifact(bridge.outputFiles[0].path, bridge.outputFiles[0].contents);
const [style, mark] = await Promise.all([
  readFile(new URL('../client/style.css', import.meta.url), 'utf8'),
  readFile(new URL('../../../assets/brand/benchgo-mark.svg', import.meta.url), 'utf8'),
]);
await writeArtifact(join(out, 'app.css'), style + '\n' + result.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n'));
await writeArtifact(entry, result.outputFiles.find(file => file.path === entry).contents);
await writeArtifact(join(out, 'index.html'), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#fffdf8"><meta name="color-scheme" content="light dark"><title>BenchGo</title><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(mark)}"><link id="dsh-link-style" rel="stylesheet" href="./app.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./app.js"></script></body></html>`);

const currentChunks = new Set(chunks.map(file => basename(file.path)));
async function pruneChunks(directory) {
  for (const name of await readdir(directory)) {
    if (linkWebChunk(LINK_WEB_CHUNKS + name) && !currentChunks.has(name)) await rm(join(directory, name), { force: true });
  }
}
await pruneChunks(chunkDirectory);

export async function copyLinkWeb(destination) {
  for (const name of currentChunks) {
    const path = LINK_WEB_CHUNKS + name;
    await copyArtifact(join(out, path), new URL(path, destination));
  }
  for (const name of ['UI-LICENSES.txt', 'workbench.js', 'app.css', 'app.js', 'index.html']) {
    await copyArtifact(join(out, name), new URL(name, destination));
  }
  await pruneChunks(fileURLToPath(new URL(LINK_WEB_CHUNKS, destination)));
}
console.log(`Link web built: ${out}`);
