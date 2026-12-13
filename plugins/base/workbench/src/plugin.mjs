import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, sep } from 'node:path';
import { admittedWorkbenchRejection, contextFacade, ownerWebServer } from './boundary.mjs';
import { openPreferences, SIDEBAR_NS } from './preferences.mjs';
import { openSshTrust, probeFingerprint } from './ssh-trust.mjs';
import { mountWorkbenchMedia } from './media.mjs';
import { mountProjectFiles } from './project-files.mjs';

async function readBody(req) {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw new Error('请使用 JSON 请求');
  let bytes = 0; const chunks = [];
  for await (const chunk of req) { bytes += chunk.length; if (bytes > 32768) throw new Error('请求过大'); chunks.push(chunk); }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求格式无效');
  return body;
}

export async function mountWorkbench(ctx, { directory, loadSidebar = () => import('../lib/sidebar-host.mjs'), loadSsh = () => import('../lib/ssh-host.mjs'), probe = probeFingerprint } = {}) {
  const preferences = await openPreferences(directory), trust = await openSshTrust(directory);
  const state = { sidebar: { available: false, status: 'loading' }, ssh: { available: false, status: 'loading' } };
  const challenges = new Map();
  const snapshot = () => ({ ...structuredClone(state), boundary: 'local-owner', trustedHosts: trust.list() });
  let sidebar;
  const projectGit = async (cwd, { repository, path, staged, action }) => {
    if (!sidebar?.projectGitRoots) throw Object.assign(new Error('目标设备的项目 Git 暂不可用'), { status: 503, code: 'UNSUPPORTED' });
    const inside = (root, target) => {
      const child = relative(root, target);
      return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep);
    };
    const repositories = (await sidebar.projectGitRoots(cwd)).filter(root => inside(cwd, root));
    const root = repository === undefined ? repositories[0] : repositories.find(candidate => candidate === repository);
    if (!root && (repository !== undefined || action === 'gitDiff'))
      throw Object.assign(new Error('仓库不在目标会话的工作目录里'), { status: 404, code: 'NOT_FOUND' });
    if (!root) return { isRepo: false, entries: [], repositories };
    if (action === 'gitStatus') return { ...await sidebar.projectGitStatus(cwd, root), repositories };
    if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes('\0') || !inside('', path))
      throw Object.assign(new Error('Git 文件引用无效'), { status: 400, code: 'INVALID_FILE_REFERENCE' });
    const diff = await sidebar.projectGitDiff(cwd, ':(literal)' + path, staged === true, root);
    // The existing JSON carrier caps responses at one MiB, including escaped text.
    if (Buffer.byteLength(JSON.stringify(diff)) > 900 * 1024)
      throw Object.assign(new Error('该文件的 Git 差异超出连接的传输大小'), { status: 413, code: 'DIFF_TOO_LARGE' });
    return { diff };
  };
  ctx.provide('benchgoWorkbench', { snapshot, preferences, projectGit });
  let disposed = false;
  ctx.effect(() => () => { disposed = true; challenges.clear(); return trust.close(); });
  ctx.inject(['connection', 'webServer', 'sessions'], child => { mountWorkbenchMedia(child); });
  ctx.inject(['connection', 'workspaceFiles', 'fs'], child => { mountProjectFiles(child); });
  ctx.inject(['connection', 'webServer'], child => {
    const server = ownerWebServer(child.webServer, child.connection);
    child.effect(() => server.register({ kind: 'exact', path: '/api/benchgo/workbench', async handler(req, res) {
      try {
        let value;
        if (req.method === 'GET') value = snapshot();
        else if (req.method === 'POST') {
          const input = await readBody(req);
          if (input.action === 'ssh.probe') {
            for (const [key, item] of challenges) if (item.expiresAt < Date.now()) challenges.delete(key);
            if (challenges.size >= 16) throw new Error('待确认连接过多，请稍后重试');
            const result = await probe(input), challenge = randomUUID();
            challenges.set(challenge, { ...result, expiresAt: Date.now() + 120000 });
            value = { ...result, challenge };
          } else if (input.action === 'ssh.confirm') {
            const candidate = challenges.get(input.challenge);
            if (!candidate || candidate.expiresAt < Date.now() || input.fingerprint !== candidate.fingerprint) throw new Error('SSH 指纹确认已过期，请重新探测');
            value = await trust.confirm(candidate); challenges.delete(input.challenge);
          } else throw new Error('不支持的工作台操作');
        } else { res.writeHead(405, { Allow: 'GET, POST' }); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value));
      } catch (error) { res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ error: error.message })); }
    } }));
  });
  const mount = (key, load, services, overrides) => {
    state[key] = { available: false, status: 'loading' };
    ctx.inject(services, async child => {
      try {
        if (disposed) return;
        const plugin = await load();
        if (disposed) return;
        const faces = overrides(child);
        const facade = contextFacade(child, { webServer: ownerWebServer(child.webServer, child.connection, { projectOnly: key === 'sidebar' }), ...faces });
        await plugin.apply(facade, key === 'ssh' ? { enabled: true, announceToAgent: false } : {});
        if (key === 'sidebar') sidebar = plugin;
        state[key] = { available: true, status: 'ready' };
        child.effect(() => () => {
          if (key === 'sidebar' && sidebar === plugin) sidebar = undefined;
          state[key] = { available: false, status: 'loading' };
        });
      } catch (error) { state[key] = { available: false, status: 'error', error: key === 'sidebar' ? '文件工作台暂时不可用，请重试' : '远程运维暂时不可用，请重试' }; child.logger?.warn?.(`BenchGo ${key}: ${error.message}`); }
    });
  };
  mount('sidebar', loadSidebar, ['connection', 'webServer', 'sessions', 'tools'], child => ({
    connection: contextFacade(child.connection, { requestRejection: admittedWorkbenchRejection }),
    settings: preferences,
    loader: { entries: () => [{ options: { id: SIDEBAR_NS, name: 'dsh-better-sidebar' }, fiber: child.fiber }], await: async () => {} },
    profileContext: undefined,
  }));
  mount('ssh', loadSsh, ['connection', 'webServer', 'tools', 'systemPrompt'], child => ({
    tools: { ...child.tools, register: () => () => {} },
  }));
  return { snapshot, preferences, projectGit };
}
