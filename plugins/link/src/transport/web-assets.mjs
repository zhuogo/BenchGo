// Existing relay servers already forward the workbench prefix.
export const LINK_WEB_CHUNKS = 'workbench/web-assets/';
const chunkName = /^[A-Za-z0-9_-]+-[A-Z0-9]{8}\.js$/u;

export function linkWebChunk(path) {
  return path.startsWith(LINK_WEB_CHUNKS) && chunkName.test(path.slice(LINK_WEB_CHUNKS.length));
}

export function linkWebAsset(path) {
  if (path === '' || path === 'index.html') return 'index.html';
  if (path === 'app.js' || path === 'app.css' || linkWebChunk(path)) return path;
}
