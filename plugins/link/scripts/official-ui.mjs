import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Link runs without the desktop module loader. Bundle only the original public
// source roots explicitly exported by the pinned official packages; never copy
// a primitive or reach through one of its private component files.
export async function officialUiEntries() {
  const entries = {};
  for (const directory of ['client/ui-primitives', 'client/store', 'util/workspace-path', 'util/code-language']) {
    const root = new URL(`../../../deepseek-harness/packages/${directory}/`, import.meta.url);
    const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
    if (manifest.exports?.['./src/*'] !== './src/*') throw new Error(`官方 UI 包不再公开源入口：${manifest.name}`);
    const source = directory === 'client/ui-primitives' ? 'src/client/index.ts' : 'src/index.ts';
    const entry = new URL(source, root);
    await readFile(entry);
    entries[manifest.name] = fileURLToPath(entry);
    if (directory === 'client/ui-primitives' && manifest.exports['./client']) {
      entries[`${manifest.name}/client`] = entries[manifest.name];
    }
  }
  return entries;
}

export const officialUiLoaders = { '.module.css': 'local-css', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl' };

/** Keep the public exports Link uses without initializing the markdown and code preview stack. */
export function linkPrimitives(entry) {
  return { name: 'link-primitives', setup(build) {
    build.onLoad({ filter: /ui-primitives[\\/]src[\\/]client[\\/]index\.ts$/ }, async ({ path }) => {
      if (resolve(path) !== resolve(entry)) return;
      const source = await readFile(path, 'utf8');
      const contents = ['Menu', 'Tooltip'].map(name => {
        const match = source.match(new RegExp(`^export \\{ ${name}(?:, [^}]+)? \\} from '([^']+)'$`, 'm'));
        if (!match) throw new Error(`Review the Link bundle's public primitive export for ${name}`);
        return `export { ${name} } from ${JSON.stringify(match[1])};`;
      }).join('\n');
      return { contents, loader: 'ts', resolveDir: dirname(path) };
    });
  } };
}
