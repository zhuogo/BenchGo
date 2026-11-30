import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

async function replace(path, content) {
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600, flush: true });
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, path); break; }
      catch (error) {
        if (process.platform !== 'win32' || attempt === 8 || !['EACCES', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
        await wait(Math.min(20 * 2 ** attempt, 200));
      }
    }
    if (process.platform !== 'win32') {
      const handle = await open(directory, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    }
  } finally { await rm(temporary, { force: true }); }
}

async function readCandidate(path, validate) {
  let bytes;
  try { bytes = await readFile(path); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  try {
    const value = JSON.parse(bytes);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError('Expected a JSON object');
    validate(value);
    return { bytes, value };
  } catch (error) { return { bytes, error }; }
}

const recoveryPath = path => `${path}.recovery`;
const encode = value => `${JSON.stringify(value, null, 2)}\n`;

export async function writeDurableJson(path, value, onRecovery) {
  const content = encode(value);
  await replace(path, content);
  try { await replace(recoveryPath(path), content); }
  catch { onRecovery?.(`SuperAgent recovery copy could not be updated: ${basename(path)}`); }
}

export async function initializeDurableJson(path, { fallback, validate, restore = value => value, onRecovery }) {
  const primary = await readCandidate(path, validate);
  if (primary.value) {
    const backup = await readCandidate(recoveryPath(path), validate);
    if (!backup.bytes?.equals(primary.bytes)) await replace(recoveryPath(path), primary.bytes);
    return primary.value;
  }
  // A future schema must fail closed instead of rolling back to an older copy.
  if (primary.error && !(primary.error instanceof SyntaxError || primary.error.code === 'INVALID_ASSISTANT_JSON')) {
    throw new Error(`${basename(path)}: ${primary.error.message}`, { cause: primary.error });
  }
  const backup = await readCandidate(recoveryPath(path), validate);
  if (!primary.bytes && !backup.bytes) {
    const value = structuredClone(fallback);
    validate(value);
    await writeDurableJson(path, value, onRecovery);
    return value;
  }
  if (!backup.value) throw new Error(`${basename(path)} is damaged and has no valid recovery copy`);
  if (primary.bytes) await replace(`${path}.corrupt-${randomUUID()}`, primary.bytes);
  const value = restore(backup.value);
  validate(value);
  await writeDurableJson(path, value, onRecovery);
  onRecovery?.(`SuperAgent restored ${basename(path)} from its recovery copy`);
  return value;
}
