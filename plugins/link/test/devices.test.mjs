import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { openDeviceRegistry, normalizeTarget } from '../src/devices/registry.mjs';
import { loadIdentity } from '../src/transport/tls.mjs';
import { createDeviceProxy } from '../src/devices/proxy.mjs';
import { remoteJson } from '../src/devices/remote.mjs';
import { createDeviceCenter, parsePairingUri } from '../src/devices/center.mjs';
import { WebSocket, WebSocketServer } from 'ws';

const temp = async t => { const directory = await mkdtemp(join(tmpdir(), 'dsh-devices-')); t.after(() => rm(directory, { recursive: true, force: true })); return directory; };
test('pairing accepts full cloud HTTPS links and existing pinned Link URIs', () => {
  const cloud = parsePairingUri('https://cloud.example/link/#code=one-use');
  assert.equal(cloud.target.url, 'https://cloud.example'); assert.equal(cloud.target.pin, ''); assert.equal(cloud.code, 'one-use');
  const pin = Buffer.alloc(32, 1).toString('base64');
  const local = parsePairingUri('dshlink://pair?' + new URLSearchParams({ url: 'https://127.0.0.1:17770', pin, code: 'local-code' }));
  assert.equal(local.target.pin, pin); assert.equal(local.code, 'local-code');
  const branded = parsePairingUri('benchgo://pair?' + new URLSearchParams({ url: 'https://127.0.0.1:17770', pin, code: 'local-code' }));
  assert.deepEqual(branded, local);
  for (const uri of ['benchgo://other?code=x', 'benchgo://pair/other?code=x', 'benchgo://user@pair?code=x', 'benchgo://pair:123?code=x', 'benchgo://pair?code=x#extra']) assert.throws(() => parsePairingUri(uri));
  for (const uri of ['http://cloud.example/link/#code=x', 'https://u:p@cloud.example/link/#code=x', 'https://cloud.example/other/#code=x', 'https://cloud.example/link/?token=x#code=x', 'https://cloud.example/link/#code=x&code=y', 'https://cloud.example/link/#code=x&token=y', 'https://cloud.example/link/']) assert.throws(() => parsePairingUri(uri));
});
test('connections preserve credentials independently and removing one never removes another', async t => {
  const directory = await temp(t), store = await openDeviceRegistry(directory);
  const a = await store.upsert({ name: 'A', url: 'https://a.test', token: 'secret-a' });
  const b = await store.upsert({ name: 'B', url: 'https://b.test', token: 'secret-b' });
  await store.select(a.id); await store.rename(b.id, '电脑 B');
  assert.equal(store.get(a.id).token, 'secret-a'); assert.equal(store.get(b.id).token, 'secret-b');
  assert.equal(JSON.stringify(store.list()).includes('secret-'), false);
  await store.remove(a.id); assert.equal(store.list().activeId, 'local'); assert.equal(store.get(b.id).name, '电脑 B');
  const restored = await openDeviceRegistry(directory); assert.equal(restored.get(b.id).status, 'unknown');
  if (process.platform !== 'win32') assert.equal((await stat(join(directory, 'connections.json'))).mode & 0o777, 0o600);
});
test('an SSH registration and group membership with the same fingerprint share one server entry', async t => {
  const directory = await temp(t);
  const hostId = 'sha256:' + Buffer.alloc(32, 1).toString('base64');
  const localId = 'sha256:' + Buffer.alloc(32, 2).toString('base64');
  const rows = [{ id: localId, name: 'A', routes: [] }, {
    id: hostId, name: '服务器', generation: 'first', routes: [{ kind: 'direct', url: 'https://server.test', pin: hostId.slice(7) }],
  }];
  const group = { localId, members: () => rows, member: id => rows.find(row => row.id === id && !row.removed), enabled: () => true, token: id => 'group-' + id };
  const registry = await openDeviceRegistry(directory, { group });
  await registry.select(hostId);
  await registry.setScope({ mode: 'selected', deviceIds: [hostId] });
  await registry.upsert({ id: 'ssh-id', kind: 'ssh', hostId, name: '旧服务器别名', token: 'paired', authorizationId: 'old', ssh: { host: 'server.test' } });

  const snapshot = registry.list();
  assert.equal(snapshot.activeId, 'ssh-id');
  assert.deepEqual(snapshot.devices.slice(1).map(({ id, kind, name, authorizationId }) => ({ id, kind, name, authorizationId })),
    [{ id: 'ssh-id', kind: 'ssh', name: '服务器', authorizationId: localId }]);
  assert.deepEqual(registry.scope(), { mode: 'selected', deviceIds: ['ssh-id'] });
  const target = registry.get('ssh-id');
  assert.equal(registry.get(hostId), target);
  assert.equal(registry.isGroup('ssh-id'), true);
  assert.equal(target.authorize(), 'group-' + hostId);
  assert.equal(registry.sshRecords()[0].token, 'paired');
  registry.markRoute('ssh-id', { kind: 'direct' });
  registry.mark('ssh-id', 'online');
  rows[1].name = '襄阳服务器';
  assert.equal(registry.get('ssh-id'), target);
  assert.equal(registry.list().devices[1].name, '襄阳服务器');
  assert.equal(registry.list().devices[1].currentPath, 'direct');
  assert.equal(registry.list().devices[1].status, 'online');

  const restored = await openDeviceRegistry(directory, { group });
  assert.equal(restored.list().activeId, 'ssh-id');
  assert.equal(restored.list().devices[1].kind, 'ssh');
  rows[1].removed = true;
  assert.equal(restored.list().devices.length, 1);
  assert.throws(() => restored.get('ssh-id'), /设备不存在/);
  assert.throws(() => restored.get(hostId), /设备不存在/);
});
test('group removal clears local SSH credentials and allows re-adding with the same Link identity', async t => {
  for (const previouslyRemoved of [false, true]) {
    const directory = await temp(t), hostId = 'sha256:' + Buffer.alloc(32, 1).toString('base64');
    const localId = 'sha256:' + Buffer.alloc(32, 2).toString('base64');
    const member = { id: hostId, name: '服务器', generation: 'first', routes: [], removed: previouslyRemoved };
    const group = {
      localId, enabled: () => true, members: () => [member],
      member: id => id === hostId && !member.removed ? member : undefined,
      status: () => ({ enabled: true }),
      async remove(id) { assert.equal(id, hostId); member.removed = true; },
    };
    const ssh = { host: 'server.test', port: 22, username: 'ubuntu', fingerprint: 'SHA256:' + 'A'.repeat(43) };
    await writeFile(join(directory, 'connections.json'), JSON.stringify({
      version: 1, activeId: 'old', devices: [{ id: 'old', kind: 'ssh', hostId, token: 'old-token', ssh }],
    }));
    const key = 'benchgo-plugin/link-ssh-' + createHash('sha256').update('old').digest('hex');
    const saved = new Set([key, 'unrelated-credential']);
    const credentials = { async deleteRecord(id) { saved.delete(id); } };
    const center = await createDeviceCenter({ directory, webRoot: new URL('../dist/web/', import.meta.url), group, credentials });
    t.after(() => center.close());
    if (!previouslyRemoved) {
      await center.api({ action: 'groupRemove', deviceId: hostId });
      assert.equal(saved.has(key), false);
    }
    assert.equal(center.devices().devices.some(device => device.hostId === hostId), false);
    if (previouslyRemoved) {
      await center.api({ action: 'sshConnect', host: ssh.host, port: ssh.port, username: ssh.username, password: 'test-password' });
    }
    assert.deepEqual([...saved], ['unrelated-credential']);
    await assert.rejects(center.sshTarget({ deviceId: 'old' }), { code: 'SSH_NOT_CONFIGURED' });
    const registry = await openDeviceRegistry(directory, { group });
    assert.deepEqual(registry.sshRecords(), []);
    await registry.upsert({ id: 'fresh', kind: 'ssh', hostId, token: 'new-token', ssh: { ...ssh, fingerprint: 'SHA256:' + 'B'.repeat(43) } });
    assert.equal(registry.get('fresh').token, 'new-token');
    assert.equal(registry.isGroup('fresh'), false);
    const restored = await openDeviceRegistry(directory, { group });
    assert.equal(restored.get('fresh').token, 'new-token');
    member.generation = 'second';
    assert.equal(restored.isRetiredSsh(restored.sshRecords()[0]), true);
    assert.throws(() => restored.get('fresh'), /设备不存在/);
  }
});
test('group resources use the SSH registration while device selection stays in the current workbench', async t => {
  const directory = await temp(t), identity = await loadIdentity(directory);
  const hostId = 'sha256:' + identity.pin;
  const localId = 'sha256:' + Buffer.alloc(32, 2).toString('base64');
  const relay = createServer({ key: identity.key, cert: identity.cert }, () => assert.fail('no request should use the relay'));
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => relay.close());
  const members = [{ id: hostId, name: '服务器', generation: 'current', routes: [{ kind: 'relay', url: 'https://127.0.0.1:' + relay.address().port, relayTarget: hostId }] }];
  const group = { localId, enabled: () => true, members: () => members, member: id => members.find(row => row.id === id), snapshot: () => ({ id: 'group' }), token: () => 'group-token' };
  let resourceCalls = 0;
  const server = createServer({ key: identity.key, cert: identity.cert }, (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer group-token');
    assert.equal(req.url, '/link/api/rpc');
    resourceCalls++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ hostId, authorizationId: localId, value: { id: 'project-on-ssh' } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'https://127.0.0.1:' + server.address().port;
  const registry = await openDeviceRegistry(directory, { group });
  await registry.upsert({ id: 'ssh-id', kind: 'ssh', hostId, name: '服务器', token: 'old-token', ssh: { host: 'server.test' } });
  const center = await createDeviceCenter({
    directory, webRoot: new URL('../dist/web/', import.meta.url), group,
    managerFactory: ({ registry }) => ({
      state: () => ({ sshManaged: true }),
      async workbenchTarget(id) { return { ...registry.get(id), kind: 'ssh', url, pin: identity.pin }; },
      async close() {},
    }),
  });
  t.after(() => center.close());
  await assert.rejects(center.api({ action: 'select', deviceId: 'ssh-id' }), { code: 'GROUP_RESOURCE_REQUIRED' });
  assert.equal(center.devices().activeId, 'local');
  const opened = await center.api({ action: 'groupResource', deviceId: 'ssh-id', expectedHostId: hostId,
    expectedAuthorizationId: localId, command: { action: 'projectDetails', projectId: 'project-on-ssh' } });
  assert.equal(opened.authorizationId, localId);
  assert.equal(opened.value.id, 'project-on-ssh');
  assert.equal(resourceCalls, 1);
});
test('pairing two hosts through one relay keeps their credentials and aliases independent', async t => {
  const directory = await temp(t);
  const registry = await openDeviceRegistry(directory);
  const url = 'https://shared-relay.example';
  const hostA = 'sha256:' + Buffer.alloc(32, 1).toString('base64');
  const hostB = 'sha256:' + Buffer.alloc(32, 2).toString('base64');
  const first = { url, hostId: hostA, relayTarget: hostA, name: 'A' };
  const second = { url, hostId: hostB, relayTarget: hostB, name: 'B' };
  const a = await registry.upsert({ ...first, token: 'a-first' });
  await registry.rename(a.id, '工作机 A');
  const b = await registry.upsert({ ...second, token: 'b-first' });
  assert.notEqual(a.id, b.id);
  assert.equal((await registry.upsert({ ...first, token: 'a-new' })).id, a.id);
  const restored = await openDeviceRegistry(directory);
  assert.equal(restored.get(a.id).name, '工作机 A');
  assert.equal(restored.get(a.id).token, 'a-new');
  assert.equal(restored.get(b.id).name, 'B');
  assert.equal(restored.get(b.id).token, 'b-first');
});
test('target rejects insecure addresses, embedded credentials and malformed pins', () => {
  for (const url of ['http://a.test', 'https://u:p@a.test', 'https://a.test/path', 'https://a.test/?token=bad']) assert.throws(() => normalizeTarget({ url }));
  assert.throws(() => normalizeTarget({ url: 'https://a.test', pin: 'invalid' }));
});

test('remote aliases remain local and survive new pairing while unnamed devices get stable names', async t => {
  const directory = await temp(t), registry = await openDeviceRegistry(directory);
  const device = await registry.upsert({ url: 'https://unnamed.example', token: 'first' });
  assert.match(device.name, /^BenchGo-/);
  assert.equal((await registry.upsert({ url: 'https://unnamed.example', token: 'second' })).name, device.name);
  await registry.rename(device.id, '我的工作电脑');
  assert.equal((await registry.upsert({ url: 'https://unnamed.example', token: 'third', name: '被控端名称' })).name, '我的工作电脑');
  const restored = await openDeviceRegistry(directory);
  assert.equal(restored.get(device.id).name, '我的工作电脑');
});

test('renaming the local device updates host identity through the owner contract', async t => {
  const calls = [], directory = await temp(t);
  const center = await createDeviceCenter({ directory, webRoot: new URL('../dist/web/', import.meta.url), managerFactory: () => null, hostAdmin: async input => { calls.push(input); return { hostName: input.name }; } });
  t.after(() => center.close());
  const result = await center.api({ action: 'rename', deviceId: 'local', name: '书房电脑' });
  assert.deepEqual(calls, [{ action: 'configure', name: '书房电脑' }]);
  assert.equal(result.device.name, '书房电脑');
  assert.equal((await center.api({ action: 'list' })).devices[0].name, '书房电脑');
});

test('pairing sends the local identity and saves the approved remote identity', async t => {
  const directory = await temp(t), identity = await loadIdentity(directory), requests = [];
  const server = createServer({ key: identity.key, cert: identity.cert }, async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/link/api/pair'
      ? { requestId: 'remote', pollToken: 'private-poll', expiresAt: Date.now() + 300000 }
      : { status: 'approved', token: 'private-device', hostName: '远端电脑', name: '远端电脑' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const center = await createDeviceCenter({ directory, webRoot: new URL('../dist/web/', import.meta.url), managerFactory: () => null, localName: () => '本地电脑' });
  t.after(async () => { await center.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const uri = 'benchgo://pair?' + new URLSearchParams({ url: 'https://127.0.0.1:' + server.address().port, pin: identity.pin, code: 'one-use', name: '二维码名称' });
  const pair = await center.api({ action: 'pair', uri, name: '不得覆盖的旧客户端名称' });
  assert.equal(requests[0].name, '本地电脑');
  const approved = await center.api({ action: 'pairStatus', requestId: pair.requestId });
  assert.equal(approved.device.name, '远端电脑');
});
test('device center exposes only explicit local host administration fields', async t => {
  const calls = [], directory = await temp(t);
  const center = await createDeviceCenter({ directory, webRoot: new URL('../dist/web/', import.meta.url), managerFactory: () => null, hostAdmin: async input => { calls.push(input); return { enabled: true }; } });
  t.after(() => center.close());
  assert.equal((await center.api({ action: 'list' })).capabilities.hostAdmin, true);
  for (const [action, expected] of [['hostStatus', 'status'], ['hostConfigure', 'configure'], ['hostPairing', 'pairing'], ['hostConfirm', 'confirm'], ['hostReject', 'reject']]) {
    assert.deepEqual(await center.api({ action, id: 'device', enabled: true, mode: 'lan', token: 'forbidden', operation: 'shell' }), { enabled: true });
    assert.equal(calls.at(-1).action, expected); assert.equal(calls.at(-1).token, undefined); assert.equal(calls.at(-1).operation, undefined);
  }
  assert.deepEqual(calls[0], { action: 'status' });
  assert.deepEqual(calls[1], { action: 'configure', enabled: true });
  assert.deepEqual(calls[2], { action: 'pairing', mode: 'lan' });
  await center.api({ action: 'hostRelayTest', id: 'primary', url: 'https://relay.example', token: '', operation: 'shell', enabled: true });
  assert.deepEqual(calls.at(-1), { action: 'relay-test', id: 'primary', url: 'https://relay.example', token: '' });
  await assert.rejects(center.api({ action: 'unknown-host-action' }), /不支持 SSH/);
});
test('local centre requires one-use entry and same-origin JSON, without third-party cookies', async t => {
  const directory = await temp(t);
  const webRoot = join(directory, 'web'), chunk = 'workbench/web-assets/voice-ABCDEFGH.js';
  await mkdir(join(webRoot, 'workbench/web-assets'), { recursive: true });
  await writeFile(join(webRoot, 'index.html'), '<html><head></head><body></body></html>');
  await writeFile(join(webRoot, chunk), 'export const loaded = true;');
  const center = await createDeviceCenter({ directory, webRoot: pathToFileURL(webRoot + '/'), managerFactory: () => null }); t.after(() => center.close());
  const entry = center.launch('http://127.0.0.1:12345').url;
  const unauthorized = await fetch(center.origin + '/api/devices', { method: 'POST' }); assert.equal(unauthorized.status, 401);
  const login = await fetch(entry, { redirect: 'manual' }); assert.equal(login.status, 303); const base = new URL(login.headers.get('location'), center.origin);
  assert.equal((await fetch(entry)).status, 401);
  const page = await fetch(base); assert.equal(page.status, 200); assert.match(await page.text(), /device-config.js/);
  const module = await fetch(new URL(chunk, base));
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type'), /^text\/javascript/u);
  assert.equal(await module.text(), 'export const loaded = true;');
  assert.equal((await fetch(new URL(chunk, center.origin))).status, 401);
  const call = (origin, body) => fetch(new URL('api/devices', base), { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await call('http://evil.test', { action: 'list' })).status, 403);
  const result = await (await call(center.origin, { action: 'list' })).json(); assert.equal(result.devices[0].id, 'local'); assert.equal(result.capabilities.ssh, false);
});
test('successful resource reads recover proxy failures and device lifecycle closes pooled TLS sockets', async t => {
  const directory = await temp(t), identity = await loadIdentity(directory), rpcSockets = new Map();
  let failPage = false, rpcStatus = 200;
  const server = createServer({ key: identity.key, cert: identity.cert }, (req, res) => {
    if (req.url === '/link/api/info') {
      assert.equal(req.headers.authorization, 'Bearer private-a');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ hostId: 'sha256:' + identity.pin, routes: [
        { kind: 'direct', url: 'https://' + req.headers.host, pin: identity.pin },
        { kind: 'relay', relayId: 'backup', url: 'https://backup.test', priority: 1 },
      ] }));
      return;
    }
    if (req.url === '/link/api/rpc') {
      rpcSockets.set(req.headers.authorization, req.socket);
      req.resume();
      res.writeHead(rpcStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(rpcStatus === 200 ? { available: true, items: [{ resourceId: 'project', title: 'Remote project' }] } : { code: rpcStatus === 401 ? 'UNAUTHORIZED' : 'UNSUPPORTED', error: 'Resource unavailable' }));
      return;
    }
    if (req.url === '/link/api/workbench') {
      req.resume();
      res.writeHead(200, { 'set-cookie': 'dsh_link_workbench=private-cookie; HttpOnly; Secure; Path=/link/workbench/' });
      res.end(JSON.stringify({ url: '/link/workbench/', hostId: 'sha256:' + identity.pin, authorizationId: 'paired-a', routes: [
        { kind: 'direct', url: 'https://' + req.headers.host, pin: identity.pin },
        { kind: 'relay', relayId: 'backup', url: 'https://backup.test', priority: 1 },
      ] })); return;
    }
    if (failPage) { req.socket.destroy(); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><head></head><body>Remote</body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const registry = await openDeviceRegistry(join(directory, 'connections'));
  const target = { url: 'https://127.0.0.1:' + server.address().port, pin: identity.pin };
  const a = await registry.upsert({ ...target, id: 'a', name: 'A', token: 'private-a' });
  const b = await registry.upsert({ ...target, id: 'b', name: 'B', token: 'private-b' });
  let center = await createDeviceCenter({ directory: join(directory, 'connections'), webRoot: new URL('../dist/web/', import.meta.url), managerFactory: () => null });
  t.after(() => center?.close());
  const state = id => center.devices().devices.find(device => device.id === id);
  const read = id => center.resources({ deviceId: id, kind: 'projects' });
  const selected = await center.select(a.id, 'http://127.0.0.1:8080');
  const reopened = await openDeviceRegistry(join(directory, 'connections'));
  assert.equal(reopened.get(a.id).routes[1].relayId, 'backup', 'already paired devices persist the refreshed routes');
  failPage = true;
  assert.equal((await fetch(selected.url)).status, 502);
  assert.equal(state(a.id).status, 'offline');
  assert.equal((await read(a.id)).devices[0].available, true);
  assert.equal(state(a.id).status, 'online'); assert.equal(state(a.id).lastError, null);
  rpcStatus = 422;
  assert.equal((await read(a.id)).devices[0].code, 'UNSUPPORTED');
  assert.equal(state(a.id).status, 'online', 'unsupported resources do not mean the host is offline');
  rpcStatus = 401;
  assert.equal((await read(a.id)).devices[0].code, 'UNAUTHORIZED');
  assert.equal(state(a.id).status, 'failed');
  rpcStatus = 200;
  assert.equal((await read(a.id)).devices[0].available, true);
  assert.equal(state(a.id).status, 'online');
  const aSocket = rpcSockets.get('Bearer private-a');
  const aClosed = once(aSocket, 'close', { signal: AbortSignal.timeout(2000) });
  await center.api({ action: 'remove', deviceId: a.id });
  await aClosed;
  assert.equal(state(a.id), undefined);
  assert.equal((await read(b.id)).devices[0].available, true);
  const bClosed = once(rpcSockets.get('Bearer private-b'), 'close', { signal: AbortSignal.timeout(2000) });
  await center.close(); center = null;
  await bClosed;
});

test('unreachable workbench selection preserves device identity and returns an actionable connection error', async t => {
  const directory = await temp(t), registry = await openDeviceRegistry(directory);
  const listener = createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const url = 'https://127.0.0.1:' + listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const device = await registry.upsert({ name: '襄阳服务器', url, token: 'private-token' });
  const center = await createDeviceCenter({ directory, webRoot: new URL('../dist/web/', import.meta.url), managerFactory: () => null });
  t.after(() => center.close());
  await assert.rejects(center.select(device.id, 'http://127.0.0.1:8080'), error => error.code === 'OFFLINE' && /设备暂不可达.*重试/.test(error.message) && !error.message.includes('127.0.0.1'));
  const saved = center.devices().devices.find(row => row.id === device.id);
  assert.equal(saved.name, '襄阳服务器'); assert.equal(saved.status, 'offline');
});
test('pinned TLS proxy isolates credentials, rewrites base and multiplexes persistent streams', async t => {
  const directory = await temp(t), identity = await loadIdentity(directory); let authenticated = 0;
  const hostId = 'sha256:' + identity.pin;
  let authorizationId = 'paired-sidebar';
  const server = createServer({ key: identity.key, cert: identity.cert }, async (req, res) => {
    if (req.url === '/link/api/info') { assert.equal(req.headers.authorization, 'Bearer private-token'); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ hostName: 'Legacy host', hostId, authorizationId })); return; }
    if (req.url === '/link/api/workbench') { assert.equal(req.headers.authorization, 'Bearer private-token'); authenticated++; res.writeHead(200, { 'set-cookie': 'dsh_link_workbench=private-cookie; HttpOnly; Secure; Path=/link/workbench/' }); res.end(JSON.stringify({ url: '/link/workbench/', hostId, authorizationId })); return; }
    assert.equal(req.headers.cookie, 'dsh_link_workbench=private-cookie'); assert.equal(req.headers.authorization, undefined);
    if (req.url.endsWith('/remote/open')) { res.writeHead(200, { 'content-type': 'application/x-ndjson' }); res.write('{"type":"ready"}\n'); const interval = setInterval(() => res.write('{"type":"heartbeat"}\n'), 200); res.on('close', () => clearInterval(interval)); return; }
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'", 'set-cookie': 'should-not-escape=1' }); res.end('<html><head><base href="/link/workbench/"></head><body>ok</body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const target = { url: 'https://127.0.0.1:' + server.address().port, pin: identity.pin, token: 'private-token' };
  await assert.rejects(remoteJson({ ...target, pin: Buffer.alloc(32, 1).toString('base64') }, '/link/api/workbench', {}), /指纹/); assert.equal(authenticated, 0);
  let successfulProxyRequests = 0;
  const proxy = await createDeviceProxy(target, { parentOrigin: 'http://127.0.0.1:4444', onSuccess: () => { successfulProxyRequests++; } }); t.after(() => proxy.close());
  const login = await fetch(await proxy.enter(), { redirect: 'manual' }), path = login.headers.get('location');
  assert.equal(authenticated, 1, 'opening the proxy uses one admission request');
  const response = await fetch(proxy.origin + path); assert.equal(response.headers.get('set-cookie'), null); assert.match(await response.text(), /href="\/s\/[A-Za-z0-9_-]+\/link\/workbench\//); assert.equal(successfulProxyRequests, 1, 'successful proxy responses notify the device center');
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self' http:\/\/127.0.0.1:4444 dsh-app:/);
  const publicProxy = await createDeviceProxy(target, { parentOrigin: 'https://owner.test', publicOrigin: 'https://work.test', publicPrefix: '/p/cloud-route', webRoot: new URL('../dist/web/', import.meta.url) });
  t.after(() => publicProxy.close());
  const publicEntry = new URL(await publicProxy.enter());
  assert.equal(publicEntry.origin, 'https://work.test'); assert.equal(publicEntry.pathname, '/p/cloud-route/enter');
  const publicLogin = await fetch(publicProxy.origin + '/enter' + publicEntry.search, { redirect: 'manual' });
  const publicLocation = publicLogin.headers.get('location'); assert.match(publicLocation, /^\/p\/cloud-route\/s\//);
  const publicPage = await fetch(publicProxy.origin + publicLocation.slice('/p/cloud-route'.length));
  assert.match(await publicPage.text(), /href="\/p\/cloud-route\/s\//);
  const pickerTicket = new URL(publicProxy.enter());
  pickerTicket.searchParams.set('projectPicker', '1');
  const pickerLogin = await fetch(publicProxy.origin + '/enter' + pickerTicket.search, { redirect: 'manual' });
  const pickerPath = pickerLogin.headers.get('location').slice('/p/cloud-route'.length);
  assert.match(pickerPath, /\/link\/workbench\/project-picker$/);
  const pickerPage = await fetch(publicProxy.origin + pickerPath);
  assert.match(await pickerPage.text(), /<script src="\.\/workbench\.js" data-project-picker><\/script>/);
  assert.match(pickerPage.headers.get('content-security-policy'), /frame-ancestors 'self' https:\/\/owner\.test/);
  assert.equal((await fetch(publicProxy.origin + '/enter' + pickerTicket.search, { redirect: 'manual' })).status, 401);
  assert.equal((await fetch(publicProxy.origin + pickerPath.replace(/\/s\/[^/]+/, '/s/' + 'x'.repeat(43)))).status, 403);
  const centerDirectory = join(directory, 'sidebar-owner'), registry = await openDeviceRegistry(centerDirectory);
  const saved = await registry.upsert({ ...target, name: '远端电脑', hostId: 'sha256:' + identity.pin, authorizationId: 'paired-sidebar' });
  const center = await createDeviceCenter({ directory: centerDirectory, webRoot: new URL('../dist/web/', import.meta.url), managerFactory: () => null });
  t.after(() => center.close());
  const selected = await center.select(saved.id, 'http://127.0.0.1:8080');
  assert.equal(selected.device.id, saved.id);
  assert.equal(selected.device.hostId, saved.hostId);
  assert.equal(selected.device.authorizationId, saved.authorizationId);
  const selectedPage = await fetch(selected.url);
  assert.match(selectedPage.headers.get('content-security-policy'), /frame-ancestors[^;]*http:\/\/127\.0\.0\.1:8080/);
  assert.equal((await selectedPage.text()).includes('private-token'), false);
  const legacyDirectory = join(directory, 'legacy-sidebar-owner'), legacyRegistry = await openDeviceRegistry(legacyDirectory);
  const legacy = await legacyRegistry.upsert({ ...target, name: '旧配对记录' });
  const legacyCenter = await createDeviceCenter({ directory: legacyDirectory, webRoot: new URL('../dist/web/', import.meta.url), managerFactory: () => null });
  t.after(() => legacyCenter.close());
  const legacySelected = await legacyCenter.select(legacy.id, 'http://127.0.0.1:8080');
  assert.equal(legacySelected.device.hostId, hostId);
  assert.equal(legacySelected.device.authorizationId, authorizationId);
  const reopened = await openDeviceRegistry(legacyDirectory);
  assert.equal(reopened.get(legacy.id).authorizationId, authorizationId);
  authorizationId = 'changed-authorization';
  await assert.rejects(center.select(saved.id, 'http://127.0.0.1:8080'), { code: 'IDENTITY_CHANGED' });
  assert.equal((await fetch(proxy.origin + '/link/workbench/')).status, 403);
  for (let i = 0; i < 18; i++) { const repeated = await fetch(await proxy.enter(), { redirect: 'manual' }); assert.equal(repeated.headers.get('location'), path); }
  assert.equal((await fetch(proxy.origin + path)).status, 200, 'retained workbench survives repeated host selection');
  const prefix = path.split('/link/workbench/')[0]; const ws = new WebSocket(proxy.origin.replace('http:', 'ws:') + prefix + '/socket', { origin: proxy.origin }); t.after(() => ws.terminate());
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const ready = new Set(); const complete = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('multiplex timeout')), 5000); ws.on('message', raw => { const frame = JSON.parse(raw); if (frame.type === 'data' && frame.value.type === 'ready') ready.add(frame.id); if (ready.size === 8) { clearTimeout(timer); resolve(); } }); });
  for (let i = 0; i < 8; i++) ws.send(JSON.stringify({ type: 'open', id: 'stream-' + i, body: { id: 'stream-' + i, endpoint: 'state', payload: {} } }));
  await complete; assert.equal(ready.size, 8);
});

async function voiceProxy(t, { delay = 0 } = {}) {
  const directory = await temp(t), identity = await loadIdentity(directory), accepted = [], failures = [];
  const server = createServer({ key: identity.key, cert: identity.cert }, (req, res) => {
    assert.equal(req.url, '/link/api/workbench'); assert.equal(req.headers.authorization, 'Bearer private-token');
    res.writeHead(200, { 'set-cookie': 'dsh_link_workbench=voice-cookie; HttpOnly; Secure; Path=/link/workbench/' });
    res.end(JSON.stringify({ url: '/link/workbench/', hostId: 'sha256:' + identity.pin, authorizationId: 'voice-device' }));
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    assert.equal(req.url, '/link/workbench/api/voice/realtime');
    assert.equal(req.headers.cookie, 'dsh_link_workbench=voice-cookie'); assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.origin, `https://127.0.0.1:${server.address().port}`);
    const upgrade = () => { if (socket.destroyed) return; wss.handleUpgrade(req, socket, head, ws => { accepted.push(ws); ws.on('error', () => {}); ws.on('message', (data, binary) => ws.send(data, { binary })); }); };
    if (delay) setTimeout(upgrade, delay); else upgrade();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const target = { url: 'https://127.0.0.1:' + server.address().port, pin: identity.pin, token: 'private-token' };
  const proxy = await createDeviceProxy(target, { parentOrigin: 'http://127.0.0.1:4444', onFailure: error => failures.push(error) });
  t.after(async () => { await proxy.close(); for (const ws of wss.clients) ws.terminate(); wss.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const login = await fetch(await proxy.enter(), { redirect: 'manual' }), prefix = login.headers.get('location').split('/link/workbench/')[0];
  const connect = (path = prefix + '/link/workbench/api/voice/realtime', options = {}) => new WebSocket(proxy.origin.replace('http:', 'ws:') + path, { origin: proxy.origin, ...options });
  return { proxy, accepted, failures, connect, prefix };
}

test('voice proxy forwards attach and binary PCM with pinned TLS and private remote cookie', async t => {
  const f = await voiceProxy(t), ws = f.connect(); t.after(() => ws.terminate()); await once(ws, 'open');
  for (const [payload, binary] of [[JSON.stringify({ type: 'attach', id: 'asr-1', ticket: 'one-use', callId: 'call-1' }), false], [Buffer.from([0, 255, 9, 0]), true]]) {
    const result = once(ws, 'message'); ws.send(payload, { binary }); const [data, isBinary] = await result;
    assert.deepEqual(data, Buffer.from(payload)); assert.equal(isBinary, binary);
  }
  assert.equal(f.accepted.length, 1);
  const closed = once(ws, 'close'); f.accepted[0].close(); await closed;
  const second = f.connect(); t.after(() => second.terminate()); await once(second, 'open');
  const reply = once(second, 'message'); second.send('ready'); await reply;
  const remoteClosed = once(f.accepted.at(-1), 'close'); second.close(); await remoteClosed;
  const third = f.connect(); t.after(() => third.terminate()); await once(third, 'open');
  const ended = once(third, 'close'); await f.proxy.close(); await ended;
});

test('voice proxy rejects invalid local session, Origin, Host and unlisted paths', async t => {
  const f = await voiceProxy(t);
  for (const [path, options] of [
    ['/link/workbench/api/voice/realtime', {}],
    ['/s/' + 'a'.repeat(43) + '/link/workbench/api/voice/realtime', {}],
    [f.prefix + '/link/workbench/api/voice/realtime', { origin: 'https://evil.example' }],
    [f.prefix + '/link/workbench/api/voice/realtime', { origin: undefined }],
    [f.prefix + '/link/workbench/api/voice/realtime', { headers: { host: 'evil.example' } }],
    [f.prefix + '/link/workbench/api/voice/other', {}],
  ]) await assert.rejects(once(f.connect(path, options), 'open'), /socket hang up/);
  assert.equal(f.accepted.length, 0);
});

test('voice proxy closes excessive preconnect backlog instead of accumulating audio', async t => {
  const f = await voiceProxy(t, { delay: 100 }), ws = f.connect(); t.after(() => ws.terminate()); await once(ws, 'open');
  const ended = once(ws, 'close');
  for (let i = 0; i < 41; i++) ws.send(Buffer.from([i]));
  await ended; assert.match(f.failures[0]?.message, /实时语音连接尚未就绪/);
});

test('relay deployment owner callback saves credentials without exposing them in jobs', async t => {
  const directory = await temp(t), calls = [];
  let options;
  const center = await createDeviceCenter({ directory, webRoot: new URL('../dist/web/', import.meta.url), hostAdmin: async value => { calls.push(value); return { relay: { connected: false, fingerprint: 'version' } }; }, managerFactory: value => { options = value; return { close: async () => {}, relayProbe: async () => ({ fingerprint: 'SHA256:test' }), deployRelay: async () => { await value.onRelay({ url: 'https://relay.test:24680', token: 'private-relay-secret' }); return { jobId: 'job' }; }, manageRelay: async input => ({ operation: input.operation }) }; } });
  t.after(() => center.close());
  assert.equal((await center.api({ action: 'list' })).capabilities.relayDeploy, true);
  assert.deepEqual(await center.api({ action: 'relayDeploy' }), { jobId: 'job' });
  assert.deepEqual(calls[0], { action: 'status' });
  assert.equal(calls[1].action, 'relay-pool-configure');
  assert.deepEqual(calls[1], { action: 'relay-pool-configure', expected: { fingerprint: 'version' }, operation: 'add', id: calls[1].id, url: 'https://relay.test:24680', token: 'private-relay-secret', enabled: true });
  await center.api({ action: 'hostRelayPoolConfigure', enabled: false, operation: 'update', id: calls[1].id, expected: { fingerprint: 'version' }, password: 'discard' });
  assert.deepEqual(calls[2], { action: 'relay-pool-configure', operation: 'update', id: calls[1].id, expected: { fingerprint: 'version' }, enabled: false });
});
