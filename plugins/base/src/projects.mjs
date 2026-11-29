import { homedir } from 'node:os';
import { dirname, isAbsolute, join, normalize, parse } from 'node:path';
import { mkdir, opendir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { manageProjectFolder } from './project-folders.mjs';
import { profileDirectory, readRecentWorkspace } from './recent-workspace.mjs';
import { serializeWorkspaceMutation } from './workspace-mutations.mjs';

export function githubRepository(value) {
  if (typeof value !== 'string' || value.length > 500 || !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/?$/.test(value)) throw new Error('Use an HTTPS GitHub repository URL: https://github.com/owner/repo');
  const [owner, raw] = value.slice('https://github.com/'.length).split('/');
  const name = raw.replace(/\.git$/, '');
  if (!name || name === '.' || name === '..' || name.startsWith('.')) throw new Error('Invalid GitHub repository name');
  return { owner, name, url: `https://github.com/${owner}/${name}.git` };
}

export async function directoryRoots({ platform = process.platform, openDirectory = opendir } = {}) {
  if (platform !== 'win32') return [];
  const roots = await Promise.all(Array.from({ length: 26 }, async (_, index) => {
    const name = `${String.fromCharCode(65 + index)}:`;
    const path = `${name}\\`;
    try {
      const directory = await openDirectory(path);
      await directory.close();
      return { name, path };
    } catch {
      return null;
    }
  }));
  return roots.filter(Boolean);
}

async function cloneGit(url, destination, { timeout = 5 * 60_000 } = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'credential.interactive=false', 'clone', '--', url, destination], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
    });
    let tail = '', timedOut = false;
    child.stderr.on('data', chunk => { tail = (tail + chunk.toString()).slice(-3000); });
    const timer = setTimeout(() => {
      timedOut = true;
      try { if (process.platform === 'win32') child.kill('SIGKILL'); else if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') reject(error); }
    }, timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('Git clone timed out; try again'));
      else if (code !== 0) reject(new Error(`Git clone failed: ${tail.trim() || `exit ${code}`}`));
      else resolve();
    });
  });
}

const projectView = ({ id, path, title }) => ({ id, path, title });
const projectError = (message, code, status = 400) => Object.assign(new Error(message), { code, status });

async function registerWorkspace(registry, path, { createDirectory = false, authorize = () => {} } = {}) {
  let canonical;
  try { canonical = await realpath(path); }
  catch (error) {
    if (error.code !== 'ENOENT' || !createDirectory) throw error;
    authorize();
    await mkdir(normalize(path), { recursive: true });
    canonical = await realpath(path);
  }
  authorize();
  return registry.create(canonical);
}

/** The path belongs to this Host. Deletion removes a registration by exact identity. */
export function workspaceProjectAction(ctx, { operation, path, id, createDirectory } = {}, { directory, authorize = () => {} } = {}) {
  if (typeof path !== 'string' || path.length > 4096 || !isAbsolute(path) || path.includes('\0')
    || process.platform === 'win32' && ['\\', '/'].includes(parse(path).root)) {
    throw projectError('请指定目标设备上的完整绝对路径', 'INVALID_WORKSPACE_PATH');
  }
  const registry = ctx.workspaceRegistry;
  if (operation === 'ensure' && id === undefined && (createDirectory === undefined || typeof createDirectory === 'boolean')) {
    return serializeWorkspaceMutation(registry, async () => {
      authorize();
      const project = await registerWorkspace(registry, path, { createDirectory, authorize }).catch(error => {
        if (error.code === 'ENOENT') throw projectError(`工作区目录不存在：${path}`, 'WORKSPACE_DIRECTORY_MISSING', 404);
        throw error;
      });
      return { project: projectView(project) };
    });
  }
  if (operation === 'delete' && typeof id === 'string' && id.trim() && id.length <= 256 && createDirectory === undefined) {
    return serializeWorkspaceMutation(registry, async () => {
      authorize();
      const project = registry.get(id);
      if (!project || project.path !== path) throw projectError('项目身份已变化，请刷新后重试', 'WORKSPACE_CHANGED', 409);
      const officialDefault = await registry.initializeDefault(() => {
        throw projectError('默认项目身份尚未就绪，请刷新后重试', 'WORKSPACE_DEFAULT_UNAVAILABLE', 409);
      });
      const recent = await readRecentWorkspace(directory);
      if (project.isDefault || id === officialDefault?.id || id === recent?.id) {
        throw projectError('默认项目不可删除', 'WORKSPACE_IS_DEFAULT', 409);
      }
      authorize();
      if (!await registry.delete(id)) throw projectError('项目身份已变化，请刷新后重试', 'WORKSPACE_CHANGED', 409);
      return { deleted: true, id, path };
    });
  }
  throw projectError('无效的工作区操作', 'INVALID_WORKSPACE_ACTION');
}

export function projectActions(ctx, { directory, runClone = cloneGit } = {}) {
  let cloning = false, cloneDestination;
  const pickerFile = directory && join(directory, 'project-picker.json');
  let writes;
  const changeFolders = operation => {
    const task = serializeWorkspaceMutation(ctx.workspaceRegistry, operation);
    writes = task.catch(() => {});
    return task;
  };
  const registerProject = path => changeFolders(async () => {
    const p = await registerWorkspace(ctx.workspaceRegistry, path);
    if (pickerFile) {
      try {
        const temp = `${pickerFile}.${randomUUID()}.tmp`;
        try { await writeFile(temp, JSON.stringify({ path: p.path }), { mode: 0o600 }); await rename(temp, pickerFile); }
        finally { await rm(temp, { force: true }); }
      } catch (error) {
        ctx.logger?.warn?.(`BenchGo project folder could not be remembered: ${error.message}`);
      }
    }
    return { project: projectView(p) };
  });
  const actions = {
    async browse({ path, name = '' } = {}) {
      if (typeof name !== 'string' || name.length > 200) throw new Error('Invalid directory name filter');
      if (path === undefined) {
        if (pickerFile) {
          try {
            await writes;
            const saved = JSON.parse(await readFile(pickerFile, 'utf8'));
            if (typeof saved?.path === 'string') return await actions.browse({ path: saved.path, name });
          } catch { /* A stale or unreadable preference falls back to the usual home directory. */ }
        }
        path = homedir();
      }
      if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096) throw new Error('Directory path must be absolute');
      const current = await realpath(path);
      if (!(await stat(current)).isDirectory()) throw new Error('Path is not a directory');
      const dirents = await readdir(current, { withFileTypes: true });
      const entries = [];
      for (const entry of dirents) {
        if (entry.name.startsWith('.') || !entry.name.toLowerCase().includes(name.toLowerCase())) continue;
        const child = join(current, entry.name);
        if (entry.isDirectory()) entries.push({ name: entry.name, path: child });
        else if (entry.isSymbolicLink()) {
          try { if ((await stat(child)).isDirectory()) entries.push({ name: entry.name, path: child, link: true }); } catch {}
        }
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      return { path: current, parent: dirname(current) === current ? null : dirname(current), home: homedir(), roots: await directoryRoots(), entries, folderManagement: true };
    },
    folder: input => changeFolders(() => manageProjectFolder(ctx, input, cloneDestination)),
    async project({ path } = {}) {
      if (typeof path !== 'string' || !path.trim() || path.length > 4096) throw new Error('Invalid path');
      if (!isAbsolute(path)) throw new Error('Project path must be absolute');
      return registerProject(path);
    },
    async clone({ url } = {}) {
      const repo = githubRepository(url);
      if (cloning) throw new Error('Another repository is being cloned; wait for it to finish');
      cloning = true;
      let destination, reserved = false;
      try {
        const root = join(profileDirectory(ctx), 'workspaces');
        destination = join(root, repo.name);
        await changeFolders(async () => {
          await mkdir(root, { recursive: true });
          // Exclusive reservation also rejects existing symlinks.
          try { await mkdir(destination); reserved = true; }
          catch (error) { if (error.code === 'EEXIST') throw new Error('Repository destination already exists'); throw error; }
          cloneDestination = await realpath(destination);
        });
        // Git accepts an empty reserved directory; no platform-dependent
        // directory replacement or second checkout is needed.
        await runClone(repo.url, destination);
        return await registerProject(destination);
      } catch (error) {
        if (reserved) await changeFolders(() => rm(destination, { recursive: true, force: true }));
        throw error;
      } finally {
        cloning = false;
        cloneDestination = undefined;
      }
    },
  };
  return actions;
}
