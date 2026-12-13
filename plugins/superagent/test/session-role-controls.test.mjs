import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionRoleDirectory } from '../client/session-role-controls.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const role = (sessionId, extra = {}) => ({ sessionId, role: 'router', status: 'ready', actual: { model: { provider: 'p', model: 'opaque/id' } }, ...extra });
const roleSource = (directory, id) => ({
  getSnapshot: () => directory.getSnapshot(id),
  subscribe: listener => directory.subscribe(id, listener),
  refresh: () => directory.retry(id),
});

test('role reads share a session request, ordinary is explicit and failures never imply ordinary', async () => {
  const reads = [];
  const directory = createSessionRoleDirectory((sessionId, signal) => new Promise((resolve, reject) => reads.push({ sessionId, signal, resolve, reject })));
  const owned = roleSource(directory, 'owned'), ordinary = roleSource(directory, 'ordinary');
  assert.equal(directory.getSnapshot(undefined).phase, 'ready');
  assert.equal(owned.getSnapshot().phase, 'loading');
  const stopA = owned.subscribe(() => {}), stopB = owned.subscribe(() => {}), stopC = ordinary.subscribe(() => {});
  await tick(); assert.deepEqual(reads.map(row => row.sessionId), ['owned', 'ordinary']);
  reads[0].resolve({ role: role('owned') }); reads[1].resolve({ role: null }); await tick();
  assert.equal(owned.getSnapshot().role.role, 'router'); assert.equal(ordinary.getSnapshot().role, null);
  assert.equal(ordinary.getSnapshot().phase, 'ready');
  const before = ordinary.getSnapshot(); ordinary.refresh(); await tick();
  assert.equal(ordinary.getSnapshot(), before, 'background read keeps the confirmed ordinary component mounted');
  reads[2].reject(new Error('offline')); await tick(); assert.equal(ordinary.getSnapshot().phase, 'error');
  ordinary.refresh(); await tick(); assert.equal(ordinary.getSnapshot().phase, 'loading');
  reads[3].resolve({}); await tick(); assert.equal(ordinary.getSnapshot().phase, 'error');
  assert.match(ordinary.getSnapshot().error, /归属/);
  stopA(); stopB(); stopC(); directory.dispose();
});

test('session switches, re-entry and connection generations discard stale role responses', async () => {
  const reads = [];
  const directory = createSessionRoleDirectory((sessionId, signal) => new Promise(resolve => reads.push({ sessionId, signal, resolve })));
  const source = roleSource(directory, 'one'); let stop = source.subscribe(() => {});
  await tick(); stop(); await tick(); assert(reads[0].signal.aborted);
  stop = source.subscribe(() => {}); await tick();
  reads[0].resolve({ role: null }); await tick(); assert.equal(source.getSnapshot().phase, 'loading');
  reads[1].resolve({ role: role('other') }); await tick(); assert.equal(source.getSnapshot().phase, 'error');
  source.refresh(); await tick(); directory.setConnected(false);
  assert(reads[2].signal.aborted); assert.equal(source.getSnapshot().phase, 'loading');
  reads[2].resolve({ role: null }); await tick(); assert.equal(source.getSnapshot().phase, 'loading');
  assert.equal(reads.length, 3, 'disconnect invalidates without starting another request');
  directory.setConnected(true); await tick();
  reads[3].resolve({ role: role('one', { status: 'pending', actual: null }) }); await tick();
  assert.equal(source.getSnapshot().role.status, 'pending');
  stop(); directory.dispose();
});

test('confirmed independent sessions reopen immediately until their projection or connection changes', async () => {
  let revision = 1, reads = 0;
  const directory = createSessionRoleDirectory(async () => {
    reads++;
    return { role: null, cacheable: true };
  }, { getRevision: () => revision });
  const source = roleSource(directory, 'ordinary'); let stop = source.subscribe(() => {});
  await tick(); stop(); await tick();
  assert.equal(source.getSnapshot().phase, 'ready');
  stop = source.subscribe(() => {});
  await tick(); assert.equal(reads, 1);
  stop(); await tick();
  revision++;
  assert.equal(source.getSnapshot().phase, 'loading');
  stop = source.subscribe(() => {});
  await tick(); assert.equal(reads, 2);
  stop(); await tick();
  directory.setConnected(false);
  stop = source.subscribe(() => {});
  await tick(); assert.equal(reads, 2);
  assert.equal(source.getSnapshot().phase, 'loading');
  directory.setConnected(true);
  await tick(); assert.equal(reads, 3);
  assert.equal(source.getSnapshot().phase, 'ready');
  stop(); directory.dispose();
});

test('ordinary turn updates keep the verified snapshot while ownership changes reject stale replies', async () => {
  let revision = 0, ownership = 'root';
  const reads = [];
  const directory = createSessionRoleDirectory((sessionId, signal) => new Promise(resolve => reads.push({ signal, resolve })), {
    getRevision: () => revision, getOwnershipRevision: () => ownership,
  });
  const source = roleSource(directory, 'one'), stop = source.subscribe(() => {});
  await tick();
  revision++; directory.refreshChanged();
  assert.equal(reads[0].signal.aborted, false, 'activity does not restart the initial query');
  reads[0].resolve({ role: null, cacheable: true }); await tick();
  const verified = source.getSnapshot();
  assert.equal(verified.phase, 'ready');
  for (let change = 0; change < 3; change++) {
    revision++; directory.refreshChanged(); await tick();
    assert.equal(source.getSnapshot(), verified);
  }
  assert.equal(reads.length, 1);
  source.refresh(); await tick();
  ownership = 'subagent'; directory.refreshChanged(); await tick();
  assert.equal(reads[1].signal.aborted, true);
  assert.equal(source.getSnapshot().phase, 'loading');
  reads[1].resolve({ role: null, cacheable: true }); await tick();
  assert.equal(source.getSnapshot().phase, 'loading');
  reads[2].resolve({ role: role('one') }); await tick();
  assert.equal(source.getSnapshot().role.role, 'router');
  stop(); directory.dispose();
});

test('repeated invalidations coalesce and unmount prevents the queued read', async () => {
  const reads = [];
  const directory = createSessionRoleDirectory(() => new Promise(resolve => reads.push(resolve)));
  const source = roleSource(directory, 'one'), stop = source.subscribe(() => {});
  await tick(); source.refresh(); source.refresh(); source.refresh();
  reads[0]({ role: null }); await tick(); assert.equal(reads.length, 2);
  source.refresh(); stop(); await tick(); reads[1]({ role: null }); await tick();
  assert.equal(reads.length, 2); assert.equal(source.getSnapshot().phase, 'loading'); directory.dispose();
});

test('a stalled role query remains unknown and can refresh without accepting its late reply', async () => {
  const reads = [];
  const directory = createSessionRoleDirectory((sessionId, signal) => new Promise(resolve => reads.push({ signal, resolve })), { timeoutMs: 15 });
  const source = roleSource(directory, 'one'), stop = source.subscribe(() => {});
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(source.getSnapshot().phase, 'error'); assert.match(source.getSnapshot().error, /超时/); assert(reads[0].signal.aborted);
  source.refresh(); await tick(); reads[0].resolve({ role: null }); await tick(); assert.equal(source.getSnapshot().phase, 'loading');
  reads[1].resolve({ role: role('one') }); await tick(); assert.equal(source.getSnapshot().role.role, 'router');
  stop(); directory.dispose();
});
