import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { HttpError } from '../shared/http.mjs';
import { isRouterGo, routerGo } from '../shared/builtin-providers.mjs';
import { isRouterGoAccountReference, routerGoAccountTokenReference } from '../shared/routergo-account.mjs';
import { createRouterGoModelState } from './routergo-model-sync.mjs';

const namespace = 'llm-pi-ai';
const storageKey = 'benchgo-plugin/group-providers';
const validRoute = /^(?=.{1,100}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const validIdentity = /^[a-zA-Z0-9:/+_=-]{1,160}$/u;
const generatedRoute = /^(?:routergo|benchgo-[a-z0-9-]+)-[a-f0-9]{32}$/u;
const credentialName = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/u;
const recordLimit = 2048;
const workflowError = () => new HttpError('供应商同步数据无效', 400, 'PROVIDER_SYNC_INVALID');
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const providers = doc => (doc?.user ?? doc?.value)?.providers ?? {};
const jsonCopy = value => JSON.parse(JSON.stringify(value));
const validRevision = value => Number.isSafeInteger(value) && value > 0;
const validAccountToken = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\s\u0000-\u001f\u007f]/u.test(value);
const canShareAccount = ({ route, managedRouterGo, profile }) => managedRouterGo && isRouterGo(route)
  && typeof profile.baseURL === 'string' && profile.baseURL.replace(/\/$/u, '') === routerGo.baseURL;
const storedCredential = credential => !credential?.source || credential.source === 'file';

function configuration(profile) {
  const { apiKeyEnv, ...fields } = profile;
  return jsonCopy(fields);
}

function entryVersion(entry, previous) {
  if (!previous) return true;
  if (entry.deleted !== previous.deleted) return entry.deleted === true;
  if (entry.revision !== previous.revision) return entry.revision > previous.revision;
  return entry.writer > previous.writer;
}

const version = ({ revision, writer }) => ({ revision, writer });
const appliedVersion = entry => ({ ...version(entry), ...(entry.account && { account: version(entry.account) }) });
const isApplied = (binding, entry) => isDeepStrictEqual(binding?.applied, appliedVersion(entry));

function mergeEntry(entry, previous) {
  const result = entryVersion(entry, previous) ? entry : previous;
  if (result.deleted || !canShareAccount(result) || !previous || previous.deleted || entry.deleted || previous.key !== entry.key) return result;
  // An older host omits account authorization when it sends a config edit.
  const account = entry.account && entryVersion(entry.account, previous.account) ? entry.account : previous.account;
  return account ? { ...result, account } : result;
}

function validateEntries(entries) {
  if (!Array.isArray(entries) || entries.length > recordLimit) throw workflowError();
  const seen = new Set();
  return entries.map(entry => {
    if (!plain(entry) || typeof entry.id !== 'string' || !validRoute.test(entry.id)
      || typeof entry.writer !== 'string' || !validIdentity.test(entry.writer)
      || typeof entry.route !== 'string' || !validRoute.test(entry.route) || !validRevision(entry.revision)
      || typeof entry.deleted !== 'boolean' || seen.has(entry.id)) throw workflowError();
    seen.add(entry.id);
    const { id, route, revision, writer, deleted } = entry;
    if (deleted) return { id, route, revision, writer, deleted };
    const { profile, key, managedRouterGo, account } = entry;
    if (!plain(profile) || Object.hasOwn(profile, 'apiKeyEnv') || JSON.stringify(profile).length > 524288
      || typeof key !== 'string' || !key || key.length > 65536 || typeof managedRouterGo !== 'boolean') {
      throw workflowError();
    }
    const result = { id, route, revision, writer, deleted, profile: jsonCopy(profile), key, managedRouterGo };
    if (account !== undefined) {
      if (!canShareAccount(result) || !plain(account) || !validAccountToken(account.token) || !validRevision(account.revision)
        || typeof account.writer !== 'string' || !validIdentity.test(account.writer)) throw workflowError();
      result.account = { ...version(account), token: account.token };
    }
    return result;
  });
}

function aliasFor(entry) {
  const family = isRouterGo(entry.route) ? 'routergo' : 'benchgo-shared';
  return family + '-' + digest(entry.id);
}

function referenceFor(groupId, entry) {
  const family = entry.managedRouterGo ? 'BENCHGO_ROUTERGO_KEY_' : 'BENCHGO_GROUP_PROVIDER_';
  return family + digest(JSON.stringify([groupId, entry.id, entry.revision, entry.writer, ...(entry.account ? [entry.account.revision, entry.account.writer] : [])]));
}

function projection(entry) {
  return { profile: entry.profile, key: entry.key, managedRouterGo: entry.managedRouterGo };
}

/**
 * Host-side replication. The caller must authenticate membership and protect
 * snapshots as credentials.
 */
export function createGroupProviders(ctx, { directory } = {}) {
  const modelState = directory && createRouterGoModelState(directory);
  let operations = Promise.resolve();
  const serial = operation => {
    const next = operations.then(operation);
    operations = next.catch(() => {});
    return next;
  };
  const settings = () => ctx.settings.describe().find(row => row.ns === namespace);
  const read = async () => structuredClone((await ctx.credentials.readRecord(storageKey))?.payload ?? { groups: {} });
  const save = current => ctx.credentials.modifyRecord(storageKey, () => ({ kind: 'grant', payload: current }));

  async function readProjection(route, profile) {
    const ref = profile.apiKeyEnv;
    if (typeof ref !== 'string' || !credentialName.test(ref)) return null;
    const credential = await ctx.credentials.resolve(ref);
    if (typeof credential?.value !== 'string' || !credential.value || credential.value.length > 65536) return null;
    // Environment bindings are provisioned outside BenchGo and stay on the host.
    if (!storedCredential(credential)) return null;
    const fields = { profile: configuration(profile), key: credential.value, managedRouterGo: isRouterGoAccountReference(ref) };
    const proof = canShareAccount({ route, ...fields }) ? await ctx.credentials.resolve(routerGoAccountTokenReference(ref)) : undefined;
    return { fields, token: storedCredential(proof) && validAccountToken(proof?.value) ? proof.value : undefined };
  }

  function writeEntry(group, entry, hostId, fields) {
    group.entries[entry.id] = { id: entry.id, route: entry.route, revision: ++group.revision, writer: hostId, ...fields };
  }

  function captureEntry(group, entry, hostId, { fields, token }) {
    const changed = !isDeepStrictEqual(fields, projection(entry));
    let account = fields.key === entry.key && canShareAccount({ route: entry.route, ...fields }) ? entry.account : undefined;
    if (token && token !== account?.token) account = { revision: ++group.revision, writer: hostId, token };
    if (changed) writeEntry(group, entry, hostId, { deleted: false, ...fields, ...(account && { account }) });
    else if (account !== entry.account) group.entries[entry.id] = { ...entry, account };
    return appliedVersion(group.entries[entry.id]);
  }

  async function capture(group, rows, hostId, migratedRoutes) {
    const occupied = new Set();
    for (const [id, binding] of Object.entries(group.bindings)) {
      const entry = group.entries[id];
      const row = Object.hasOwn(rows, binding.route) ? rows[binding.route] : undefined;
      occupied.add(binding.route);
      if (!entry || entry.deleted) continue;
      if (!row) {
        if (binding.applied) writeEntry(group, entry, hostId, { deleted: true });
        continue;
      }
      const found = await readProjection(binding.route, row);
      if (!found) continue;
      if (found.fields.managedRouterGo && isRouterGo(binding.route) && row.apiKeyEnv !== binding.pendingRef && row.apiKeyEnv !== binding.ref) {
        binding.accountRef = row.apiKeyEnv;
      }
      if (isApplied(binding, entry)) binding.applied = captureEntry(group, entry, hostId, found);
    }
    for (const [route, profile] of Object.entries(rows)) {
      if (occupied.has(route) || !validRoute.test(route)) continue;
      const found = await readProjection(route, profile);
      if (!found) continue;
      let stableRoute = generatedRoute.test(route) ? route : 'provider-' + digest(JSON.stringify([hostId, route]));
      if (migratedRoutes.has(route) || group.entries[stableRoute]?.deleted) stableRoute = 'provider-' + randomUUID().replaceAll('-', '');
      group.bindings[stableRoute] = {
        route, owned: true, applied: captureEntry(group, { id: stableRoute, route }, hostId, found),
        ...(found.fields.managedRouterGo && isRouterGo(route) ? { accountRef: profile.apiKeyEnv } : {}),
      };
    }
  }

  async function prepare(groupId, group, doc) {
    const rows = providers(doc);
    const routes = new Set([...Object.keys(rows), ...Object.values(group.bindings).map(binding => binding.route)]);
    const operations = [];
    const writes = [];
    const obsoleteRefs = new Set();
    for (const [id, binding] of Object.entries(group.bindings)) {
      if (!group.entries[id]?.deleted) continue;
      if (Object.hasOwn(rows, binding.route)) operations.push({ op: 'unset', path: ['providers', binding.route] });
      routes.delete(binding.route);
      if (binding.ref) obsoleteRefs.add(binding.ref);
      if (binding.pendingRef) obsoleteRefs.add(binding.pendingRef);
      if (binding.accountRef) obsoleteRefs.add(binding.accountRef);
    }
    for (const entry of Object.values(group.entries)) {
      if (entry.deleted) continue;
      let binding = group.bindings[entry.id];
      if (isApplied(binding, entry)) continue;
      if (!binding) {
        const route = routes.has(entry.route) ? aliasFor(entry) : entry.route;
        if (routes.has(route)) throw new HttpError('供应商连接 ID 冲突', 409, 'PROVIDER_SYNC_CONFLICT');
        routes.add(route);
        binding = group.bindings[entry.id] = { route };
      }
      const row = Object.hasOwn(rows, binding.route) ? rows[binding.route] : undefined;
      const local = row && await readProjection(binding.route, row);
      const reusableRef = local?.fields.key === entry.key && local.fields.managedRouterGo === entry.managedRouterGo
        && local.token === entry.account?.token ? row.apiKeyEnv : undefined;
      const ref = reusableRef ?? referenceFor(groupId, entry);
      const managedRef = !reusableRef || binding.ref === ref || binding.pendingRef === ref;
      const sourceRef = entry.managedRouterGo && local?.fields.managedRouterGo && local.fields.key === entry.key ? row.apiKeyEnv : undefined;
      writes.push({ binding, entry, ref, sourceRef });
      if (binding.ref && binding.ref !== ref) obsoleteRefs.add(binding.ref);
      if (binding.pendingRef && binding.pendingRef !== ref) obsoleteRefs.add(binding.pendingRef);
      if (managedRef) binding.pendingRef = ref;
      else delete binding.pendingRef;
      const value = { ...entry.profile, apiKeyEnv: ref };
      if (!Object.hasOwn(rows, binding.route) || !isDeepStrictEqual(rows[binding.route], value)
        || operations.some(operation => operation.path[1] === binding.route)) {
        operations.push({ op: 'set', path: ['providers', binding.route], value });
      }
    }
    return { operations, writes, obsoleteRefs };
  }

  async function clearUnusedCredentials(refs) {
    if (!refs.size) return;
    const current = settings();
    const activeRefs = new Set(Object.values(current?.value?.providers ?? providers(current)).map(row => row.apiKeyEnv));
    for (const ref of refs) {
      if (activeRefs.has(ref)) continue;
      await ctx.credentials.unset(ref);
      if (isRouterGoAccountReference(ref)) await ctx.credentials.unset(routerGoAccountTokenReference(ref));
    }
  }

  async function apply(group, doc, { operations, writes, obsoleteRefs }) {
    for (const { ref, entry, sourceRef } of writes) {
      if (sourceRef && sourceRef !== ref) await modelState?.copy(sourceRef, ref);
      if ((await ctx.credentials.resolve(ref))?.value !== entry.key) await ctx.credentials.set(ref, entry.key);
      if (entry.account) {
        const tokenRef = routerGoAccountTokenReference(ref);
        if ((await ctx.credentials.resolve(tokenRef))?.value !== entry.account.token) await ctx.credentials.set(tokenRef, entry.account.token);
      }
    }
    if (operations.length) await ctx.settings.mutate(namespace, operations, doc.revision);
    await clearUnusedCredentials(obsoleteRefs);
    for (const { binding, entry } of writes) {
      binding.ref = binding.pendingRef;
      if (!binding.ref) delete binding.ref;
      binding.applied = appliedVersion(entry);
      delete binding.pendingRef;
    }
    for (const id of Object.keys(group.bindings)) {
      if (group.entries[id]?.deleted) delete group.bindings[id];
    }
  }

  async function reconcile({ groupId, hostId, entries = [] }) {
    if (typeof groupId !== 'string' || !validIdentity.test(groupId)
      || typeof hostId !== 'string' || !validIdentity.test(hostId)) throw workflowError();
    const incoming = validateEntries(entries);
    const doc = settings();
    if (!doc || ctx.settings.writable === false) throw new HttpError('模型配置暂不可写入', 503, 'PROVIDER_SYNC_UNAVAILABLE');
    const current = await read();
    const group = Object.hasOwn(current.groups, groupId)
      ? current.groups[groupId]
      : current.groups[groupId] = { revision: 0, entries: {}, bindings: {} };
    const before = jsonCopy(current);
    // Former local connections may have a tombstone for their previous shared ID.
    const migratedRoutes = new Set([...(current.localOnly ?? []), ...Object.keys(current.shareAgain ?? {})]);
    await capture(group, providers(doc), hostId, migratedRoutes);
    delete current.localOnly;
    delete current.shareAgain;
    for (const entry of incoming) {
      const prior = Object.hasOwn(group.entries, entry.id) ? group.entries[entry.id] : undefined;
      group.entries[entry.id] = mergeEntry(entry, prior);
      group.revision = Math.max(group.revision, entry.revision, entry.account?.revision ?? 0);
    }
    if (Object.keys(group.entries).length > recordLimit || group.revision >= Number.MAX_SAFE_INTEGER) {
      throw new HttpError('设备组的供应商同步记录已达上限', 409, 'PROVIDER_SYNC_LIMIT');
    }
    const changes = await prepare(groupId, group, doc);
    const durable = jsonCopy(current);
    if (!isDeepStrictEqual(durable, before)) await save(durable);
    await apply(group, doc, changes);
    if (!isDeepStrictEqual(current, durable)) await save(current);
    return Object.values(group.entries);
  }

  return {
    snapshot: identity => serial(() => reconcile(identity)),
    exchange: input => serial(() => reconcile(input)),
    bindings: groupId => serial(async () => {
      const { groups } = await read();
      const group = Object.hasOwn(groups, groupId) && groups[groupId];
      return new Map(Object.entries(group?.bindings ?? {}).flatMap(([id, binding]) => {
        const entry = group.entries[id];
        return entry && !entry.deleted && !binding.pendingRef && isApplied(binding, entry) ? [[id, binding.route]] : [];
      }));
    }),
    leave: ({ groupId }) => serial(async () => {
      const current = await read();
      const group = Object.hasOwn(current.groups, groupId) && current.groups[groupId];
      if (!group) return;
      const doc = settings();
      if (!doc || ctx.settings.writable === false) throw new HttpError('模型配置暂不可写入', 503, 'PROVIDER_SYNC_UNAVAILABLE');
      const rows = providers(doc);
      const ops = [], obsoleteRefs = new Set();
      for (const [id, binding] of Object.entries(group.bindings)) {
        const { route, ref, pendingRef, accountRef, owned } = binding;
        if (ref) obsoleteRefs.add(ref);
        if (pendingRef) obsoleteRefs.add(pendingRef);
        if (!owned && accountRef) obsoleteRefs.add(accountRef);
        if (!Object.hasOwn(rows, route)) {
          if (accountRef) obsoleteRefs.add(accountRef);
          continue;
        }
        if (owned && ![ref, pendingRef].includes(rows[route].apiKeyEnv)) continue;
        const local = owned && accountRef && await ctx.credentials.resolve(accountRef);
        if (local?.value && local.value === group.entries[id]?.key) {
          ops.push({ op: 'set', path: ['providers', route, 'apiKeyEnv'], value: accountRef });
        } else {
          if (accountRef) obsoleteRefs.add(accountRef);
          ops.push({ op: 'unset', path: ['providers', route] });
        }
      }
      if (ops.length) await ctx.settings.mutate(namespace, ops, doc.revision);
      await clearUnusedCredentials(obsoleteRefs);
      delete current.groups[groupId];
      await save(current);
    }),
  };
}
