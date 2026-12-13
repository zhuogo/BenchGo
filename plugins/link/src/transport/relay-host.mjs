import { request } from 'node:https';
import { WebSocket } from 'ws';
import { isIP } from 'node:net';
import { createPublicKey, randomBytes, sign } from 'node:crypto';
import { remoteAgent } from '../devices/remote.mjs';
import { RELAY_CONTROL_PATH as CONTROL, RELAY_DATA_PATH as DATA, RELAY_CHUNK_BYTES as CHUNK, RELAY_VOICE_PATH as VOICE, RELAY_HTTP_REUSE_HEADER, relayHostClaim, relayPathAllowed, sendRelayFrame as send } from './relay-protocol.mjs';

const targetOrigin = target => new URL(target.url).origin;
function validate(options) {
  const { relayUrl, token, target } = options;
  let relay, local;
  try { relay = new URL(relayUrl); local = new URL(target?.url); } catch { throw new Error('中继或 Link 主机地址无效'); }
  if (relay.protocol !== 'https:' || relay.origin !== relayUrl || relay.username || relay.password || relay.pathname !== '/' || relay.search || relay.hash) throw new Error('中继地址必须是独立 HTTPS origin');
  if (local.protocol !== 'https:' || local.origin !== target.url || local.username || local.password || local.pathname !== '/' || local.search || local.hash || !['localhost', '127.0.0.1', '[::1]'].includes(local.hostname)) throw new Error('Link 上游必须是固定 HTTPS loopback 地址');
  if (typeof token !== 'string' || token.length < 6 || token.length > 256) throw new Error('中继主机密钥至少需要 6 个字符');
  if (typeof target.pin !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(target.pin) || Buffer.from(target.pin, 'base64').length !== 32) throw new Error('Link 主机 SPKI 指纹无效');
  if (options.relayCa !== undefined && typeof options.relayCa !== 'string' && !Buffer.isBuffer(options.relayCa)) throw new Error('中继 CA 证书无效');
  return { relay: relay.origin, target: { url: local.origin, pin: target.pin } };
}
function headersFor(input, target) {
  const headers = {};
  for (const name of ['accept', 'accept-encoding', 'accept-language', 'content-type', 'content-length', 'range', 'if-none-match', 'if-modified-since', 'cookie']) {
    if (typeof input.headers?.[name] === 'string') headers[name] = input.headers[name];
  }
  if (['/link/api/info', '/link/api/rpc', '/link/api/workbench'].includes(input.path.split('?')[0]) && typeof input.headers?.authorization === 'string') headers.authorization = input.headers.authorization;
  headers.host = new URL(target.url).host;
  headers.origin = targetOrigin(target);
  return headers;
}

/** Outbound-only Link host tunnel. The upstream is always its pinned loopback Link listener. */
export function createRelayHost(options) {
  const { relay, target } = validate(options);
  const relayId = 'sha256:' + target.pin;
  const publicKey = options.hostKey && createPublicKey(options.hostKey).export({ type: 'spki', format: 'der' }).toString('base64url');
  const controlHeaders = () => {
    const headers = { authorization: 'Bearer ' + options.token, [RELAY_HTTP_REUSE_HEADER]: '1' };
    if (!publicKey) return headers;
    const expires = Date.now() + 45_000, nonce = randomBytes(16).toString('base64url');
    const proof = sign('sha256', Buffer.from(relayHostClaim(relay, relayId, expires, nonce)), options.hostKey).toString('base64url');
    return { ...headers, 'x-benchgo-relay-target': relayId, 'x-benchgo-relay-proof': [publicKey, expires, nonce, proof].join('.') };
  };
  const agent = remoteAgent(target), sockets = new Set(), work = new Set();
  let closed = false, connected = false, controlError = null, dataError = null, checkedAt = null, control, retryTimer, retryResolve, heartbeat;
  // Only the authenticated relay control channel supplies this socket address.
  // The local listener signs it so direct clients cannot forge forwarded IPs.
  const sourceHeaders = input => options.relayHeaders && isIP(input.clientAddress ?? '')
    ? options.relayHeaders(relay + '\0' + input.clientAddress) : {};
  const failRequest = (ws, error) => {
    if (ws.readyState === WebSocket.OPEN) void send(ws, JSON.stringify({ type: 'error', error: '目标 Link 请求失败' })).catch(() => {});
    ws.close(1011, 'upstream failed'); dataError = new Error(error?.message || '目标 Link 请求失败'); options.onError?.(dataError);
  };
  function awaitHttpRequest(ws) {
    ws.once('message', (raw, binary) => {
      let input;
      if (!binary && raw.length <= 16 * 1024) try { input = JSON.parse(raw.toString()); } catch {}
      if (input?.type !== 'http' || input.reuse !== true) return ws.close(1002, 'invalid HTTP request');
      httpTransaction(ws, input);
    });
  }
  function httpTransaction(ws, input) {
    if (!relayPathAllowed(input.method, input.path)) { ws.close(1008); return; }
    const endpoint = new URL(input.path, target.url);
    if (endpoint.origin !== target.url) { ws.close(1008); return; }
    const previousError = dataError;
    let active = true, requestEnded = false;
    const resumeUpload = () => ws.resume();
    const release = () => {
      active = false;
      upstream.off('drain', resumeUpload);
      ws.off('message', onMessage);
      ws.off('close', cancel);
      ws.off('error', cancel);
    };
    const cancel = () => { release(); upstream.destroy(); };
    const onUpstreamError = error => {
      if (!active) return;
      cancel();
      failRequest(ws, error);
    };
    const upstream = request(endpoint, { agent, method: input.method, headers: { ...headersFor(input, target), ...sourceHeaders(input) }, timeout: 120_000 }, response => {
      void (async () => {
        await send(ws, JSON.stringify({ type: 'response', status: response.statusCode, headers: response.headers }));
        for await (const chunk of response) {
          for (let offset = 0; offset < chunk.length; offset += CHUNK) await send(ws, chunk.subarray(offset, offset + CHUNK), { binary: true });
        }
        if (!active) return;
        const uploadComplete = requestEnded && upstream.writableFinished;
        const reuse = input.reuse === true && uploadComplete;
        release();
        if (!uploadComplete) upstream.destroy();
        if (reuse) { awaitHttpRequest(ws); ws.resume(); }
        try {
          await send(ws, JSON.stringify({ type: 'end', ...(reuse && { reuse }) }));
          if (dataError === previousError) dataError = null;
        } catch { ws.terminate(); }
      })().catch(onUpstreamError);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
    upstream.on('error', onUpstreamError);
    const onMessage = (raw, binary) => {
      if (binary && !requestEnded) {
        if (!upstream.write(raw) && !ws.isPaused) { ws.pause(); upstream.once('drain', resumeUpload); }
        return;
      }
      let frame;
      if (!binary) try { frame = JSON.parse(raw.toString()); } catch {}
      if (requestEnded || frame?.type !== 'request-end') return upstream.destroy(new Error('unexpected relay frame'));
      requestEnded = true;
      upstream.end();
    };
    ws.on('message', onMessage);
    ws.once('close', cancel); ws.once('error', cancel);
  }
  const voiceTransaction = (ws, input) => {
    if (input.path !== VOICE || typeof input.cookie !== 'string' || input.cookie.length > 4096) { ws.close(1008); return; }
    const endpoint = new URL(input.path, target.url); endpoint.protocol = 'wss:';
    const upstream = new WebSocket(endpoint, { agent, origin: targetOrigin(target), headers: { ...(input.cookie ? { cookie: input.cookie } : {}), ...sourceHeaders(input) }, handshakeTimeout: 10_000, maxPayload: 64 * 1024, perMessageDeflate: false });
    sockets.add(upstream); upstream.once('close', () => sockets.delete(upstream));
    const previousError = dataError;
    let ended = false;
    const finish = error => {
      if (ended) return; ended = true;
      if (error) dataError = new Error(error.message);
      if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
      if (upstream.readyState !== WebSocket.CLOSED) upstream.terminate();
    };
    upstream.once('open', () => {
      void send(ws, JSON.stringify({ type: 'voice-ready' })).then(() => {
        if (dataError === previousError) dataError = null;
      }, finish);
    });
    upstream.on('message', (data, binary) => {
      const prefix = Buffer.from([binary ? 1 : 0]);
      void send(ws, Buffer.concat([prefix, Buffer.from(data)]), { binary: true }).catch(finish);
    });
    ws.on('message', (data, binary) => {
      if (binary) {
        const frame = Buffer.from(data);
        if (frame.length < 1 || frame[0] > 1 || upstream.readyState !== WebSocket.OPEN) return finish(new Error('voice frame invalid'));
        if (upstream.bufferedAmount + frame.length - 1 > 256 * 1024) return finish(new Error('voice buffer full'));
        upstream.send(frame.subarray(1), { binary: frame[0] === 1 }, error => { if (error) finish(error); });
      } else if (!binary) finish(new Error('unexpected voice relay frame'));
    });
    ws.once('close', () => finish()); upstream.once('close', () => finish()); ws.on('error', finish); upstream.on('error', finish);
  };
  const onControlMessage = raw => {
    if (raw.length > 16 * 1024) return control?.close(1009, 'control frame too large');
    let input; try { input = JSON.parse(raw.toString()); } catch { return control?.close(1008, 'invalid control frame'); }
    if (!['http', 'voice'].includes(input.type) || typeof input.ticket !== 'string' || input.ticket.length > 128) return control?.close(1008, 'invalid control frame');
    const url = new URL(DATA, relay); url.protocol = 'wss:';
    const ws = new WebSocket(url, { headers: { authorization: 'Bearer ' + input.ticket }, ...(options.relayCa ? { ca: options.relayCa } : {}), handshakeTimeout: 10_000, maxPayload: 128 * 1024, perMessageDeflate: false });
    sockets.add(ws); ws.once('close', () => sockets.delete(ws));
    ws.once('open', () => input.type === 'http' ? httpTransaction(ws, input) : voiceTransaction(ws, input));
    ws.once('error', error => { dataError = new Error(error.message); });
  };
  const run = async () => {
    let delay = 1000;
    while (!closed) {
      try {
        const controlUrl = new URL(CONTROL, relay); controlUrl.protocol = 'wss:';
        control = new WebSocket(controlUrl, { headers: controlHeaders(), ...(options.relayCa ? { ca: options.relayCa } : {}), handshakeTimeout: 10_000, maxPayload: 16 * 1024, perMessageDeflate: false });
        const currentControl = control;
        sockets.add(currentControl); currentControl.once('close', () => sockets.delete(currentControl));
        let opened = false;
        // terminate() during CONNECTING emits an asynchronous error after handshake cleanup.
        currentControl.on('error', error => { if (opened && !closed) { controlError = error.message; options.onError?.(error); } });
        await new Promise((resolve, reject) => {
          let settled = false;
          const finish = error => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            currentControl.off('open', onOpen); currentControl.off('error', onError); currentControl.off('close', onClose);
            if (error) reject(error); else resolve();
          };
          const onOpen = () => { opened = true; connected = true; controlError = null; checkedAt = Date.now(); delay = 1000; finish(); };
          const onError = error => finish(error);
          const onClose = () => finish(new Error('中继在握手完成前关闭'));
          const timer = setTimeout(() => { finish(new Error('中继连接超时')); currentControl.terminate(); }, 10_000); timer.unref?.();
          currentControl.once('open', onOpen); currentControl.once('error', onError); currentControl.once('close', onClose);
        });
        let lastPong = Date.now();
        currentControl.on('pong', () => { lastPong = Date.now(); checkedAt = lastPong; });
        heartbeat = setInterval(() => {
          if (currentControl.readyState !== WebSocket.OPEN) return;
          if (Date.now() - lastPong > 45_000) { currentControl.terminate(); return; }
          currentControl.ping();
        }, 15_000);
        heartbeat.unref?.();
        currentControl.on('message', onControlMessage);
        await new Promise(resolve => currentControl.once('close', resolve));
      } catch (error) { if (!closed) { controlError = error.message; options.onError?.(error); } }
      clearInterval(heartbeat);
      connected = false;
      if (!closed) checkedAt = Date.now();
      if (!closed) await new Promise(resolve => { retryResolve = resolve; retryTimer = setTimeout(() => { retryResolve = undefined; resolve(); }, delay); retryTimer.unref?.(); });
      delay = Math.min(delay * 2, 30_000);
    }
  };
  const running = run(); work.add(running);
  return {
    status: () => ({ connected, lastError: controlError ?? dataError?.message ?? null, checkedAt }),
    async close() {
      if (closed) return;
      closed = true; clearTimeout(retryTimer); retryResolve?.(); retryResolve = undefined; connected = false;
      clearInterval(heartbeat);
      for (const socket of sockets) socket.terminate();
      agent.destroy(); await Promise.allSettled([...work]); work.clear();
    },
  };
}
