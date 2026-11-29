import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { serializeWorkspaceMutation } from './workspace-mutations.mjs';

export function profileDirectory(ctx) {
  const pathService = ctx.get?.('path');
  if (typeof pathService?.baseDir === 'string' && isAbsolute(pathService.baseDir)) return pathService.baseDir;
  // Official app-boot sets baseUrl to the active configuration/profile folder.
  const base = ctx.baseUrl ?? ctx.get?.('baseUrl');
  if (typeof base === 'string' && base.startsWith('file:')) return fileURLToPath(base);
  throw new Error('The active Harness profile directory is unavailable');
}

/** Read the sidebar's durable Recent identity without creating or renaming a workspace. */
export async function readRecentWorkspace(directory) {
  if (!directory) return undefined;
  try {
    const saved = JSON.parse(await readFile(join(directory, 'recent-workspace.json'), 'utf8'));
    if (typeof saved.id !== 'string' || typeof saved.path !== 'string' || !isAbsolute(saved.path)) throw new Error('Invalid recent workspace record');
    return saved;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** Commander owns recovery identity; the official first-use marker is never rewritten. */
export function recentWorkspaceActions(ctx, directory) {
  const file = join(directory, 'recent-workspace.json');
  return {
    ensure({ workspaceId } = {}) {
      return serializeWorkspaceMutation(ctx.workspaceRegistry, async () => {
        const saved = await readRecentWorkspace(directory);
        // A valid official default takes priority; otherwise recover our durable identity.
        const existing = (typeof workspaceId === 'string' && ctx.workspaceRegistry.get(workspaceId))
          || (saved && ctx.workspaceRegistry.get(saved.id));
        const path = existing?.path ?? saved?.path ?? join(profileDirectory(ctx), 'workspaces', 'default-workspace');
        await mkdir(path, { recursive: true });
        const workspace = await ctx.workspaceRegistry.create(path);
        const next = { id: workspace.id, path: workspace.path };
        if (saved?.id !== next.id || saved?.path !== next.path) {
          const temp = `${file}.${randomUUID()}.tmp`;
          try { await writeFile(temp, JSON.stringify(next), { mode: 0o600 }); await rename(temp, file); }
          finally { await rm(temp, { force: true }); }
        }
        return { workspaceId: workspace.id, path: workspace.path, title: workspace.title };
      });
    },
  };
}
