import { createHash, randomBytes } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { gzipStatic } from './static-encoding.mjs';
import { linkWebAsset } from './web-assets.mjs';

export const WORKBENCH_PATH = '/link/workbench/';
const COOKIE = 'dsh_link_workbench';
const MAX_BODY = 300 * 1024 * 1024;
const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const mime = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

/** Resolve the installed web app's frontend through its own composition. */
function frontendRoot(ctx, configured) {
  if (configured) return configured instanceof URL ? fileURLToPath(configured) : resolve(configured);
  const bases = [ctx.baseUrl, ...Array.from(ctx.loader?.entries?.() ?? [], entry => entry.parent?.tree?.ctx?.baseUrl)].filter(Boolean);
  for (const base of bases) {
    try {
      const direct = createRequire(base);
      try { return join(dirname(direct.resolve('@deepseek-ai/dsh-web-frontend/package.json')), 'dist'); } catch {}
      const internal = ctx.loader?.internal;
      const name = '@deepseek-ai/dsh-web-app';
      const module = internal?.resolveSync ? (internal.version === 'v2' ? internal.resolveSync(base, { specifier: name, attributes: {} }) : internal.resolveSync(name, base, {})).url : createRequire(base).resolve(name);
      const require = createRequire(module);
      return join(dirname(require.resolve('@deepseek-ai/dsh-web-frontend/package.json')), 'dist');
    } catch { /* A loader can contain several independent compositions. */ }
  }
  throw fail('网页工作台资源尚未就绪，请先构建官方网页前端', 503);
}
async function readBody(req, limit = 256 * 1024) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > limit) throw fail('请求过大', 413); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function json(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw fail('需要 application/json', 415);
  const value = JSON.parse((await readBody(req)).toString());
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('请求必须是对象');
  return value;
}
async function writeChunk(res, chunk, signal) {
  if (signal.aborted || res.destroyed) return;
  if (!res.write(chunk)) await new Promise(resolve => {
    const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
    res.once('drain', done); res.once('close', done);
  });
}

/** Same installed UI and Gateway, admitted exclusively by a paired device. */
export function createWorkbench(ctx, store, { webRoot, workbenchRoot, deviceCenter, resourceNavigation, usage, hostName = () => store.state.name } = {}) {
  const peers = new Map();
  const resolveAsset = async path => {
    const root = await realpath(frontendRoot(ctx, workbenchRoot));
    let asset;
    try { asset = await realpath(join(root, decodeURIComponent(path || 'index.html'))); } catch (error) { if (error.code === 'ENOENT') throw fail('未找到', 404); throw error; }
    const child = relative(root, asset);
    if (child === '..' || child.startsWith('..' + sep) || resolve(root, child) !== asset) throw fail('未找到', 404);
    const entry = await stat(asset);
    if (!entry.isFile()) throw fail('未找到', 404);
    return { asset, size: entry.size };
  };
  const realtime = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  let closed = false;
  const authenticate = req => {
    const cookie = req.headers.cookie?.split(';').map(row => row.trim()).find(row => row.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    if (!cookie || cookie.length > 128) return;
    const session = store.workbenchSession(digest(cookie));
    if (!session) return;
    const device = store.principal?.(session.id) ?? store.state.devices.find(row => row.id === session.id);
    if (device?.tokenHash !== session.tokenHash || session.expires <= Date.now()) return;
    device.lastSeenAt = Date.now();
    return device;
  };
  const peerFor = device => {
    let record = peers.get(device.id);
    if (!record) {
      if (peers.size >= 32) throw fail('连接设备过多', 429);
      record = { peer: ctx.connection.createPeer({ principal: { kind: 'owner', deviceId: device.id, deviceName: device.alias || device.name || device.id }, interactions: 'answer' }), abort: new AbortController(), streams: new Map(), realtime: new Set() };
      peers.set(device.id, record);
    }
    return record;
  };
  const disposePeer = async id => {
    const record = peers.get(id);
    if (!record) return;
    peers.delete(id); record.abort.abort();
    for (const ws of record.realtime) ws.terminate();
    record.realtime.clear();
    for (const stream of record.streams.values()) { stream.abort.abort(); stream.wake?.(); }
    await record.peer.dispose();
  };
  const revoke = async id => {
    await store.removeWorkbenchSessions({ id });
    await disposePeer(id);
  };
  const upgrade = (req, socket, head) => {
    if (closed) throw fail('Link 已关闭', 503);
    const device = authenticate(req);
    if (!device) throw fail('设备授权已失效，请重新配对', 401);
    const voice = ctx.get('voice');
    if (typeof voice?.acceptRealtimeSocket !== 'function') throw fail('实时语音尚未就绪', 503);
    const record = peerFor(device);
    realtime.handleUpgrade(req, socket, head, ws => {
      record.realtime.add(ws);
      ws.on('error', () => {});
      ws.once('close', () => record.realtime.delete(ws));
      try { voice.acceptRealtimeSocket(ws); } catch { ws.terminate(); }
    });
  };
  const begin = async (device, res, { groupAssetLease } = {}) => {
    if (closed) throw fail('Link 已关闭', 503);
    try {
      const { size } = await resolveAsset('');
      if (!size || typeof ctx.webServer?.renderIndex !== 'function') throw new Error('missing entry');
    } catch { throw fail('网页工作台尚未就绪', 503); }
    if (closed) throw fail('Link 已关闭', 503);
    if ((store.principal?.(device.id) ?? store.state.devices.find(row => row.id === device.id))?.tokenHash !== device.tokenHash) throw fail('设备授权已失效，请重新配对', 401);
    const token = randomBytes(32).toString('base64url');
    const age = groupAssetLease ? 120_000 : SESSION_AGE;
    await store.saveWorkbenchSession(digest(token), { id: device.id, tokenHash: device.tokenHash, expires: Date.now() + age });
    res.setHeader('set-cookie', COOKIE + '=' + token + '; Path=' + WORKBENCH_PATH + '; HttpOnly; Secure; SameSite=Strict; Max-Age=' + age / 1000);
    return { url: WORKBENCH_PATH, ...(groupAssetLease ? { groupAssetLease: true } : {}) };
  };
  const handle = async (req, res, url, headers) => {
    if (closed) throw fail('Link 已关闭', 503);
    const device = authenticate(req);
    if (!device) {
      if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === WORKBENCH_PATH || url.pathname === WORKBENCH_PATH + 'index.html')) {
        res.writeHead(303, { ...headers, location: '/link/' }); res.end(); return;
      }
      res.setHeader('x-benchgo-workbench-session', 'expired');
      throw fail('设备授权已失效，请重新配对', 401);
    }
    const path = url.pathname.slice(WORKBENCH_PATH.length);
    const record = peerFor(device);
    const abort = new AbortController();
    const signal = AbortSignal.any([record.abort.signal, abort.signal]);
    const onClose = () => { if (!res.writableEnded) abort.abort(); };
    res.once('close', onClose);
    const onAbort = () => { if (!res.writableEnded) res.destroy(); };
    record.abort.signal.addEventListener('abort', onAbort, { once: true });
    const sendResponse = async (response, staticAsset = false) => {
      const compress = staticAsset && gzipStatic(req, response);
      const outgoing = { ...headers, ...Object.fromEntries(response.headers), 'cache-control': 'no-store', 'x-accel-buffering': 'no' };
      if (staticAsset) outgoing.vary = [...new Set((outgoing.vary || '').split(',').map(value => value.trim()).filter(Boolean).concat('Accept-Encoding'))].join(', ');
      if (compress) {
        outgoing['content-encoding'] = 'gzip'; delete outgoing['content-length'];
        if (outgoing.etag && !outgoing.etag.startsWith('W/')) outgoing.etag = 'W/' + outgoing.etag;
      }
      res.writeHead(response.status, outgoing);
      if (compress && req.method !== 'HEAD' && response.body) {
        await pipeline(Readable.fromWeb(response.body), createGzip({ level: 4 }), res, { signal }); return;
      }
      if (req.method !== 'HEAD' && response.body) for await (const chunk of response.body) await writeChunk(res, chunk, signal);
      res.end();
    };
    try {
      if (path.startsWith('device-center/') && deviceCenter) {
        if (!device.groupMember) throw fail('请加入设备组后打开设备中心', 403);
        const centerPath = path.slice('device-center/'.length);
        if (centerPath === 'api/devices' && req.method === 'POST') {
          const value = await deviceCenter(await json(req), device);
          await sendResponse(Response.json(value)); return;
        }
        if (!['GET', 'HEAD'].includes(req.method)) throw fail('不支持的方法', 405);
        const file = linkWebAsset(centerPath);
        if (centerPath === 'device-config.js') {
          await sendResponse(new Response('globalThis.__DSH_DEVICE_CENTER__=true;globalThis.__DSH_PAIRED_DEVICE_CENTER__=true;globalThis.__DSH_DEVICE_PARENT_ORIGIN__=location.origin;', { headers: { 'content-type': mime['.js'] } })); return;
        }
        if (!file) throw fail('未找到', 404);
        let data = await readFile(new URL(file, webRoot));
        const outgoing = { 'content-type': mime[extname(file)] };
        if (file === 'index.html') {
          data = Buffer.from(data.toString().replace('<head>', '<head><script src="./device-config.js"></script>'));
          outgoing['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'";
          outgoing['x-frame-options'] = 'SAMEORIGIN';
        }
        await sendResponse(new Response(data, { headers: outgoing }), file !== 'index.html'); return;
      }
      if (path === 'remote/open' && req.method === 'POST') {
        ctx.get('benchgo')?.restartAdmission?.check();
        const input = await json(req);
        ctx.get('benchgo')?.restartAdmission?.check();
        if (typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.id) || typeof input.endpoint !== 'string' || !/^[a-zA-Z0-9_$.-]+(?:\/[a-zA-Z0-9_$.-]+)*$/.test(input.endpoint)) throw fail('流请求无效');
        if (record.streams.has(input.id) || record.streams.size >= 64) throw fail('活跃流过多或重复', 429);
        const stream = { abort: new AbortController(), items: [], bytes: 0, ended: false, wake: undefined };
        const streamSignal = AbortSignal.any([signal, stream.abort.signal]);
        record.streams.set(input.id, stream);
        const uplink = { async *[Symbol.asyncIterator]() {
          while (!streamSignal.aborted) {
            if (stream.items.length) { const next = stream.items.shift(); stream.bytes -= next.bytes; yield next.value; }
            else if (stream.ended) break;
            else await new Promise(resolve => {
              const done = () => { streamSignal.removeEventListener('abort', done); stream.wake = undefined; resolve(); };
              stream.wake = done; streamSignal.addEventListener('abort', done, { once: true });
              if (streamSignal.aborted) done();
            });
          }
        } };
        res.writeHead(200, { ...headers, 'content-type': 'application/x-ndjson', 'x-accel-buffering': 'no' });
        res.flushHeaders?.();
        await writeChunk(res, '{"type":"ready"}\n', streamSignal);
        const heartbeat = setInterval(() => { if (!streamSignal.aborted && !res.destroyed && res.writableLength < 65536) res.write('{"type":"heartbeat"}\n'); }, 15000);
        heartbeat.unref?.();
        try {
          const admission = ctx.get('benchgo')?.restartAdmission;
          const open = () => ctx.typertGateway.wireStream.open(input.endpoint, input.payload, uplink, record.peer, streamSignal);
          const source = admission ? await admission.run(open) : await open();
          for await (const value of source) await writeChunk(res, JSON.stringify({ type: 'item', value }) + '\n', streamSignal);
          await writeChunk(res, '{"type":"end"}\n', streamSignal);
        } catch (error) {
          if (!streamSignal.aborted) await writeChunk(res, JSON.stringify({ type: 'error', error: ctx.typertGateway.wireStream.failure(error) }) + '\n', streamSignal);
        } finally { clearInterval(heartbeat); stream.abort.abort(); stream.wake?.(); if (record.streams.get(input.id) === stream) record.streams.delete(input.id); res.end(); }
        return;
      }
      if (path === 'remote/uplink' && req.method === 'POST') {
        ctx.get('benchgo')?.restartAdmission?.check();
        const input = await json(req), stream = record.streams.get(input.id);
        ctx.get('benchgo')?.restartAdmission?.check();
        if (!stream) throw fail('流已结束', 410);
        if (input.type === 'cancel') stream.abort.abort();
        else if (input.type === 'end') stream.ended = true;
        else if (input.type === 'item' && !stream.ended) {
          const bytes = Buffer.byteLength(JSON.stringify(input.value) ?? 'null');
          if (stream.items.length >= 64 || stream.bytes + bytes > 1024 * 1024) { stream.abort.abort(); throw fail('流缓冲区已满', 429); }
          stream.items.push({ value: input.value, bytes }); stream.bytes += bytes;
        } else throw fail('流帧无效');
        stream.wake?.(); res.writeHead(200, { ...headers, 'content-type': 'application/json' }); res.end('{"ok":true}'); return;
      }
      if (path === 'disconnect' && req.method === 'POST') {
        const cookie = req.headers.cookie?.split(';').map(row => row.trim()).find(row => row.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
        if (cookie) await store.removeWorkbenchSessions({ digest: digest(cookie) });
        res.setHeader('set-cookie', COOKIE + '=; Path=' + WORKBENCH_PATH + '; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
        res.writeHead(200, { ...headers, 'content-type': 'application/json' }); res.end('{"ok":true}'); return;
      }
      if (path === 'open-in-app/apps' && req.method === 'GET') {
        // The mobile carrier has no desktop app launcher; keep the shared shell's optional discovery UI honest.
        res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' }); res.end('{"apps":[]}'); return;
      }
      if (path.startsWith('api/')) {
        if (path === 'api/commander/usage' && usage && req.method === 'POST') {
          if (req.headers['sec-fetch-site'] === 'cross-site') throw fail('来源未授权', 403);
          const input = await json(req);
          const value = await usage(input, device, signal);
          await sendResponse(Response.json(value)); return;
        }
        if (path === 'api/group-resources' || path === 'api/commander-devices' && req.method === 'POST' && resourceNavigation) {
          if (req.method !== 'POST') throw fail('不支持的方法', 405);
          if (!resourceNavigation) throw fail('当前工作台未开放资源导航', 403);
          const value = await resourceNavigation(await json(req), device, { signal, origin: url.origin });
          await sendResponse(Response.json(value)); return;
        }
        if (['api/commander-link', 'api/commander-devices'].some(route => path === route || path.startsWith(route + '/'))) throw fail('请在电脑上管理配对设备', 403);
        if (!['GET', 'HEAD', 'POST'].includes(req.method)) throw fail('不支持的方法', 405);
        const target = new URL('/' + path + url.search, url.origin);
        const api = ctx.connection.createSharedFetchHandler('/api');
        const mode = api.requestBodyMode?.({ method: req.method, url: target }) ?? 'buffered';
        const incomingHeaders = new Headers();
        for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string' && !key.startsWith(':') && !['authorization', 'cookie'].includes(key)) incomingHeaders.set(key, value);
        const options = { method: req.method, headers: incomingHeaders, signal };
        if (!['GET', 'HEAD'].includes(req.method)) {
          if (mode === 'streaming') { options.body = Readable.toWeb(req); options.duplex = 'half'; }
          else options.body = await readBody(req, MAX_BODY);
        }
        if ((store.principal?.(device.id) ?? store.state.devices.find(row => row.id === device.id))?.tokenHash !== device.tokenHash) throw fail('设备授权已失效', 401);
        const admission = ctx.get('benchgo')?.restartAdmission;
        const dispatch = () => api.fetch(new Request(target, options), record.peer);
        const response = admission && req.method === 'POST' && path !== 'api/commander/updates'
          ? await admission.run(dispatch) : await dispatch();
        await sendResponse(response); return;
      }
      if (!['GET', 'HEAD'].includes(req.method)) throw fail('不支持的方法', 405);
      if (path.startsWith('plugins/')) {
        if (!ctx.clientModules?.fetchBundle) throw fail('网页模块尚未就绪', 503);
        await sendResponse(await ctx.clientModules.fetchBundle(new Request(new URL('/' + path + url.search, url.origin), { method: req.method, signal })), true); return;
      }
      if (path === 'workbench.js') {
        const bytes = await readFile(new URL('workbench.js', webRoot));
        res.writeHead(200, { ...headers, 'content-type': mime['.js'] }); res.end(req.method === 'HEAD' ? undefined : bytes); return;
      }
      const { asset } = await resolveAsset(path);
      let data = await readFile(asset);
      let policy = headers['content-security-policy'];
      if (path === '' || path === 'index.html') {
        const name = JSON.stringify(hostName() || '当前设备').replaceAll('<', '\\u003c');
        const groupNavigation = '<script>globalThis.__DSH_LINK_HOST_NAME__=' + name + ';' +
          (resourceNavigation ? 'globalThis.__DSH_LINK_RESOURCES__=true;' : '') +
          (resourceNavigation && device.groupMember ? 'globalThis.__DSH_LINK_GROUP_RESOURCES__=true;' : '') + '</script>';
        const html = ctx.webServer.renderIndex(data.toString(), record.peer).replace(/<base\b[^>]*>/gi, '').replace(/(["'])\/(plugins|api)\//g, (_, quote, route) => quote + WORKBENCH_PATH + route + '/').replace(/<head(?:\s[^>]*)?>/i, open => open + '<base href="' + WORKBENCH_PATH + '">' + groupNavigation + '<script src="' + WORKBENCH_PATH + 'workbench.js"></script>').replace('width=device-width, initial-scale=1', 'width=device-width, initial-scale=1, viewport-fit=cover');
        const hashes = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(match => "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'");
        policy = "default-src 'self'; script-src 'self' 'unsafe-eval' " + hashes.join(' ') + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
        data = Buffer.from(html);
      }
      await sendResponse(new Response(req.method === 'HEAD' ? null : data, { headers: { 'content-security-policy': policy, 'permissions-policy': 'microphone=(self), camera=(self)', 'content-type': mime[extname(asset)] ?? 'application/octet-stream', 'content-length': String(data.length) } }), path !== '' && path !== 'index.html');
    } finally { record.abort.signal.removeEventListener('abort', onAbort); res.off('close', onClose); }
  };
  return { authenticate, begin, handle, upgrade, revoke, close: async () => { closed = true; await Promise.all([...peers.keys()].map(disposePeer)); realtime.close(); } };
}
