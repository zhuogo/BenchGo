const fileError = (message, status, code) => Object.assign(new Error(message), { status, code });
// Leave room within Link's 256 KiB JSON request for path and device identities.
const editTextBudget = 240 * 1024;

async function resolveResourcePath(ctx, sessionId, path) {
  if (typeof path !== 'string' || !path.trim() || /[\x00-\x1f\x7f]/.test(path))
    throw fileError('文件路径引用无效', 400, 'INVALID_FILE_REFERENCE');
  if (!ctx.workspaceFiles || !ctx.fs)
    throw fileError('目标设备未启用工作区文件服务', 422, 'UNSUPPORTED');
  const signal = AbortSignal.timeout(8_000);
  const scope = await ctx.workspaceFiles.scopeOf(sessionId, signal);
  if (!scope) throw fileError('目标会话的文件工作区不可用', 404, 'NOT_FOUND');
  const root = await ctx.fs.resolve(scope.workspaceRoot, { signal });
  const target = await ctx.fs.resolve(path, { cwd: scope.workspaceRoot, signal });
  const assertInside = entry => {
    if (!ctx.fs.contains(root, entry)) throw fileError('目标文件位于会话工作区之外', 403, 'FILE_OUTSIDE_WORKSPACE');
  };
  assertInside(target);
  return { scope, signal, target, assertInside };
}

/** Resolve and read a page on the filesystem that owns this session. */
export async function readResourceFile(ctx, sessionId, { path, offset = 1 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 1) throw fileError('文件行号引用无效', 400, 'INVALID_FILE_REFERENCE');
  const { scope, signal, target, assertInside } = await resolveResourcePath(ctx, sessionId, path);
  // Read the resolved workspace path and recheck the path reported by the file provider.
  const page = await ctx.workspaceFiles.read(scope, ctx.fs.processPath(target), { offset, limit: 80 }, signal);
  assertInside(await ctx.fs.resolve(page.absolutePath, { cwd: scope.workspaceRoot, signal }));
  const { text, lines, eof } = page;
  return { text, lines, eof, offset };
}

export async function listResourceFiles(ctx, sessionId, path = '.') {
  const { scope, signal, target, assertInside } = await resolveResourcePath(ctx, sessionId, path);
  const absolutePath = ctx.fs.processPath(target);
  const result = await ctx.workspaceFiles.list(scope, absolutePath, signal);
  assertInside(await ctx.fs.resolve(absolutePath, { cwd: scope.workspaceRoot, signal }));
  return result;
}

async function resourceText(ctx, sessionId, path) {
  const resolved = await resolveResourcePath(ctx, sessionId, path);
  const { scope, signal, target, assertInside } = resolved;
  if (!ctx.workspaceFiles.readBytes || !ctx.fs.writeBytes)
    throw fileError('目标设备未启用工作区文本编辑', 422, 'UNSUPPORTED');
  const page = await ctx.workspaceFiles.readBytes(scope, ctx.fs.processPath(target), {
    range: { offset: 0, length: editTextBudget + 1 },
  }, signal);
  const actual = await ctx.fs.resolve(page.absolutePath, { cwd: scope.workspaceRoot, signal });
  assertInside(actual);
  if (!page.eof || page.data.length > editTextBudget)
    throw fileError('文件超出当前连接的编辑传输大小，可继续分页预览', 413, 'FILE_TOO_LARGE');
  let raw;
  try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(page.data); }
  catch { throw fileError('当前编辑器支持 UTF-8 文本文件', 422, 'FILE_NOT_TEXT'); }
  if (raw.includes('\0')) throw fileError('当前编辑器支持 UTF-8 文本文件', 422, 'FILE_NOT_TEXT');
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = raw.slice(bom.length);
  const breaks = new Set(source.match(/\r\n|\r|\n/g));
  const newline = breaks.size === 1 ? breaks.values().next().value : '\n';
  const text = source.replace(/\r\n?/g, '\n');
  if (Buffer.byteLength(JSON.stringify(text)) > editTextBudget)
    throw fileError('文件超出当前连接的编辑传输大小，可继续分页预览', 413, 'FILE_TOO_LARGE');
  return { ...resolved, target: actual, path: page.absolutePath, version: page.version, text, raw, bom, newline, mixedNewlines: breaks.size > 1 };
}

export async function openResourceText(ctx, sessionId, path) {
  const { text, version, path: absolutePath, mixedNewlines } = await resourceText(ctx, sessionId, path);
  return { text, version, path: absolutePath, mixedNewlines };
}

export async function saveResourceText(ctx, sessionId, { path, text, version }, authorize) {
  if (typeof text !== 'string' || text.includes('\0') || typeof version !== 'string' || !version)
    throw fileError('缺少有效的文件内容或版本', 400, 'INVALID_FILE_REFERENCE');
  if (Buffer.byteLength(JSON.stringify(text)) > editTextBudget)
    throw fileError('这次修改超出当前连接的编辑传输大小', 413, 'FILE_TOO_LARGE');
  const current = await resourceText(ctx, sessionId, path);
  const { scope, signal, target, bom, newline } = current;
  if (current.raw === bom + text.replace(/\n/g, newline) || current.version === version && current.text === text)
    return { version: current.version };
  try {
    authorize();
    const written = await ctx.fs.writeBytes(target, Buffer.from(bom + text.replace(/\n/g, newline)), {
      kind: 'replaceIfVersion', version,
    }, signal, { mode: 'workspace-write', workspaceRoot: scope.workspaceRoot, sessionId });
    return { version: written.version };
  } catch (error) {
    if (error.code === 'FS_STALE_VERSION')
      throw fileError('目标文件已被修改，编辑内容仍在。请重新打开文件核对版本', 409, 'FILE_VERSION_CONFLICT');
    throw error;
  }
}
