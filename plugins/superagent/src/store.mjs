import { validatePetProfile } from './pet-profile.mjs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { initializeDurableJson, writeDurableJson } from './durable-json.mjs';
import { ASSISTANT_DOCUMENTS, isAssistantDocument, createAssistantDocuments, documentHash } from './documents.mjs';
import { createAssistantMemory } from './memory.mjs';
import { createAssistantReview } from './review.mjs';
import { createLearningCounters } from './learning-counters.mjs';
import { createOwnedSkills } from './owned-skills.mjs';
import { createIdeaStore } from './idea-store.mjs';
import { createAssistantLedger } from './ledger.mjs';
import { createAssistantConnections } from './connections.mjs';
import { loadChannelModules } from './channel-catalog.mjs';
import { createAssistantOrchestrationStore } from './orchestration-store.mjs';
import { migrateTaskState, migrateTaskMemoryDocument } from './task-storage-migration.mjs';
import { createAssistantIdentity, identityName, withIdentityName } from './identity.mjs';
import { createBots, defaultBot } from './bots.mjs';
import { createGroupProfile } from './group-profile.mjs';
import { applySettingsOps, assertSettingsExpected, notifySettings, settingsSnapshot } from '../../base/shared/settings-adapter-utils.mjs';
import { ASSISTANT_BLOCKED_PATHS, ASSISTANT_CONFIG_SCHEMA } from './settings-schema.mjs';

// Windows keeps an open SQLite handle from being removed during test/profile
// replacement. Keep one live store per data directory and release the previous
// handle before opening a replacement store.

const queues = new Map();
const copy = (value) => structuredClone(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function merge(base, patch) {
  const result = copy(base);
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Invalid field');
    result[key] = object(value) && object(result[key]) ? merge(result[key], value) : copy(value);
  }
  return result;
}
function noSecrets(value, depth = 0) {
  if (depth > 16) throw new Error('Configuration nesting exceeds limit');
  if (typeof value === 'string' && (value.length > 16000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))) throw new Error('Invalid configuration string');
  if (!object(value) && !Array.isArray(value)) return;
  if (Object.keys(value).length > 256) throw new Error('Configuration contains too many fields');
  for (const [key, entry] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key) || key.length > 128) throw new Error('Invalid configuration field');
    if (/^(api[-_]?key|secret|password|token|accessToken|authorization|headers)$/i.test(key)) throw new Error('Use credentialRef instead of storing credentials');
    noSecrets(entry, depth + 1);
  }
}
function validateModel(value) {
  if (!object(value) || typeof value.providerId !== 'string' || !value.providerId.trim() || typeof value.modelId !== 'string' || !value.modelId.trim()) throw new Error('Model requires providerId and modelId');
  for (const key of ['providerId', 'modelId']) if (value[key].length > 512 || value[key] !== value[key].trim() || /[\u0000-\u001f\u007f]/u.test(value[key])) throw new Error(`Invalid ${key}`);
}
export function validateAssistantModels(models) {
  if (!Array.isArray(models) || models.length > ASSISTANT_CONFIG_SCHEMA.properties.models.maxItems) throw new Error('Invalid model queue');
  noSecrets(models);
  const seen = new Set();
  for (const model of models) {
    validateModel(model);
    if (model.providerId.startsWith('commander-')) throw new Error('请选择模型供应商，外部 Harness 在 Worker 角色中独立配置');
    if (model.credentialRef !== undefined) throw new Error('文本模型凭据请在供应商设置中配置');
    if (model.options !== undefined) {
      if (!object(model.options) || Object.keys(model.options).some(key => !['reasoningEffort', 'maxTokens'].includes(key))) throw new Error('不支持的文本模型选项');
      if (model.options.reasoningEffort !== undefined && (typeof model.options.reasoningEffort !== 'string' || !model.options.reasoningEffort || model.options.reasoningEffort.length > 100)) throw new Error('无效推理选项');
      if (model.options.maxTokens !== undefined && (!Number.isSafeInteger(model.options.maxTokens) || model.options.maxTokens <= 0)) throw new Error('无效输出长度');
    }
    const key = JSON.stringify([model.providerId, model.modelId]);
    if (seen.has(key)) throw new Error('Duplicate model in queue');
    seen.add(key);
  }
}
export const ASSISTANT_AUXILIARY_CAPABILITIES = Object.freeze([...ASSISTANT_CONFIG_SCHEMA.properties.auxiliary.anyOf[1].properties.capabilities.items.enum]);
export function validateAssistantAuxiliary(value) {
  if (value === null) return;
  if (!object(value) || Object.keys(value).some(key => !['models', 'capabilities'].includes(key))) throw new Error('Invalid auxiliary model configuration');
  validateAssistantModels(value.models);
  if (!value.models.length) throw new Error('Auxiliary model requires a primary model');
  if (!Array.isArray(value.capabilities) || value.capabilities.some(capability => !ASSISTANT_AUXILIARY_CAPABILITIES.includes(capability))
    || new Set(value.capabilities).size !== value.capabilities.length) throw new Error('Invalid auxiliary model capabilities');
}
function validateConfig(value) {
  validateVersion(value, 'configuration');
  delete value.cardHtml;
  delete value.cardMotion;
  delete value.workerConcurrency;
  if (value.pet === undefined) value.pet = null;
  if (value.petPrevious === undefined) value.petPrevious = null;
  if (value.petHasPrevious === undefined) value.petHasPrevious = false;
  validatePetProfile(value.pet);
  validatePetProfile(value.petPrevious);
  if (typeof value.petHasPrevious !== 'boolean') throw new Error('Invalid pet history');
  if (value.auxiliary === undefined) value.auxiliary = null;
  if (value.workerModels === undefined) value.workerModels = [];
  if (value.workerHarness === undefined) value.workerHarness = 'official';
  if (!['official', 'codex', 'claude'].includes(value.workerHarness)) throw new Error('Invalid Worker Harness');
  if (value.maintenance === undefined) value.maintenance = { quietSeconds: 120, intervalHours: 6 };
  if (!object(value.maintenance) || Object.keys(value.maintenance).some(key => !['quietSeconds', 'intervalHours'].includes(key))) throw new Error('Invalid maintenance configuration');
  value.maintenance = { quietSeconds: 120, intervalHours: 6, ...value.maintenance };
  for (const [key, min, max] of [['quietSeconds', 10, 86400], ['intervalHours', 1, 168]]) {
    if (!Number.isSafeInteger(value.maintenance[key]) || value.maintenance[key] < min || value.maintenance[key] > max) throw new Error(`Invalid maintenance ${key}`);
  }
  validateAssistantModels(value.models);
  validateAssistantModels(value.workerModels);
  if (value.workerHarness !== 'official' && value.workerModels.length !== 1)
    throw new Error('外部 Worker 需要一个明确的 API 模型');
  validateAssistantAuxiliary(value.auxiliary);
  noSecrets(value);
  if (typeof value.name !== 'string' || value.name.length > 100) throw new Error('Invalid assistant name');
  for (const field of ['image', 'video', 'tts', 'asr']) if (value[field] != null) {
    validateModel(value[field]);
    if (value[field].credentialRef && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value[field].credentialRef)) throw new Error('Invalid credentialRef');
    if (field === 'asr' && value.asr.language !== undefined) throw new Error('当前语音识别适配器不支持独立语言参数');
    for (const key of ['protocol', 'voice', 'language', 'size', 'quality', 'credentialRef']) if (value[field][key] !== undefined && (typeof value[field][key] !== 'string' || value[field][key].length > 512 || /[\u0000-\u001f\u007f]/u.test(value[field][key]))) throw new Error(`Invalid ${field} ${key}`);
    if (field === 'tts' && value.tts.speed !== undefined && (typeof value.tts.speed !== 'number' || !Number.isFinite(value.tts.speed) || value.tts.speed < 0.25 || value.tts.speed > 4)) throw new Error('Invalid TTS speed');
  }
}
function validateState(value) {
  validateVersion(value, 'state');
  if (!Array.isArray(value.threads) || value.requests !== undefined && !Array.isArray(value.requests)
    || value.groupBotConsultations !== undefined && !Array.isArray(value.groupBotConsultations)) {
    throw Object.assign(new Error('Invalid assistant state'), { code: 'INVALID_ASSISTANT_JSON' });
  }
}
function validateVersion(value, name) {
  if (Number.isSafeInteger(value?.schemaVersion) && value.schemaVersion !== 1) throw new Error(`Unsupported assistant ${name} version`);
  if (value?.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw Object.assign(new Error(`Invalid assistant ${name} version`), { code: 'INVALID_ASSISTANT_JSON' });
  }
}
function restoreState(value) {
  return { ...value, revision: value.revision + 1, ...(value.requests ? { requests: value.requests.map(row =>
    ['queued', 'prepared', 'processing'].includes(row.status)
      ? { ...row, status: 'uncertain', error: '已恢复总助手状态，原消息待核实。' } : row) } : {}) };
}
function serialize(key, operation) {
  const previous = queues.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  queues.set(key, current);
  return current.finally(() => { if (queues.get(key) === current) queues.delete(key); });
}
function checkRevision(value, revision) {
  if (revision !== undefined && revision !== value.revision) {
    const error = new Error('Assistant data changed; reload before saving');
    error.code = 'REVISION_CONFLICT';
    error.revision = value.revision;
    throw error;
  }
}

export async function createAssistantStore({ dataDirectory, onRecovery, profileScope } = {}) {
  if (typeof dataDirectory !== 'string' || !dataDirectory) throw new Error('dataDirectory is required');
  const rootDirectory = resolve(dataDirectory, 'assistant');
  const directory = rootDirectory;
  const paths = { directory, workspace: join(directory, 'workspace'), config: join(directory, 'config.json'), state: join(directory, 'state.json'), identity: join(directory, 'IDENTITY.md'), user: join(directory, 'USER.md'), database: join(directory, 'assistant.db') };
  await Promise.all([mkdir(paths.workspace, { recursive: true }), loadChannelModules()]);
  const defaults = { schemaVersion: 1, revision: 0, name: '', models: [], workerHarness: 'official', tts: null, asr: null, capabilities: { proactive: false } };
  const initialState = { schemaVersion: 1, revision: 0, mainSessionId: null, threads: [], bots: [defaultBot] };
  async function readVersioned(path, validate) {
    const value = JSON.parse(await readFile(path, 'utf8'));
    validate(value);
    return value;
  }
  const write = (path, value) => writeDurableJson(path, value, onRecovery);
  function update(path, validate, patch, { revision } = {}) {
    return serialize(directory, async () => {
      if (!object(patch) || 'schemaVersion' in patch || 'revision' in patch) throw new Error('Invalid update');
      const current = await readVersioned(path, validate);
      checkRevision(current, revision);
      const next = merge(current, patch);
      next.revision = current.revision + 1;
      validate(next);
      await write(path, next);
      return copy(next);
    });
  }
  await serialize(directory, async () => {
    await initializeDurableJson(paths.config, { fallback: defaults, validate: validateConfig, onRecovery });
    const state = await initializeDurableJson(paths.state, { fallback: initialState, validate: validateState, restore: restoreState, onRecovery });
    const migrated = migrateTaskState(state);
    if (migrated.changed) {
      const value = { ...migrated.value, revision: state.revision + 1 };
      validateState(value);
      await write(paths.state, value);
    }
  });
  const getState = async () => {
    const state = await readVersioned(paths.state, validateState);
    return { ...state, bots: state.bots ?? [defaultBot] };
  };
  const updateState = (patch, options) => update(paths.state, validateState, patch, options);
  async function changeState(transform) {
    return serialize(directory, async () => {
      const state = await getState();
      const next = { ...state, ...transform(state), revision: state.revision + 1 };
      validateState(next);
      await write(paths.state, next);
      return next;
    });
  }
  const documents = await createAssistantDocuments({ directory });
  try {
    for (const document of await documents.list({ recursive: true })) {
      const migrated = migrateTaskMemoryDocument(document.content);
      if (migrated.changed) await documents.write(document.name, { content: migrated.content,
        expectedHash: document.hash, source: { type: 'task-schema-migration' } });
    }
  } catch (error) { documents.close(); throw error; }
  const configListeners = new Set();
  const readConfig = () => readVersioned(paths.config, validateConfig);
  const identityService = createAssistantIdentity({ documents });
  async function getConfig() {
    const [config, document] = await Promise.all([readConfig(), documents.read('IDENTITY.md')]);
    const name = identityName(document.content);
    const { image, video, ...current } = config;
    return { ...current, name: name ?? current.name };
  }
  function migrateGenerationSettings(importLegacyMedia) {
    return serialize(directory, async () => {
      const current = await readConfig();
      const { image, video, ...next } = current;
      if (!Object.hasOwn(current, 'image') && !Object.hasOwn(current, 'video')) return;
      if (image || video) await importLegacyMedia({ image, video });
      next.revision++;
      validateConfig(next);
      await write(paths.config, next);
      notifySettings(configListeners, { namespace: 'superagent' });
    });
  }
  function updateConfig(patch, options = {}) {
    return serialize(directory, async () => {
      if (!object(patch) || 'schemaVersion' in patch || 'revision' in patch) throw new Error('Invalid update');
      if (!options.petWrite && ['pet', 'petPrevious', 'petHasPrevious'].some(key => Object.hasOwn(patch, key))) throw new Error('请通过宠物预览与应用操作修改形象');
      if (Object.hasOwn(patch, 'cardHtml')) throw Object.assign(new Error('侧栏 HTML 名片设置已移除'), { code: 'CARD_HTML_REMOVED', status: 400 });
      if (Object.hasOwn(patch, 'cardMotion')) throw Object.assign(new Error('形象动效设置已移除'), { code: 'CARD_MOTION_REMOVED', status: 400 });
      if (Object.hasOwn(patch, 'workerConcurrency')) throw Object.assign(new Error('Worker 并发设置已移除'), { code: 'WORKER_CONCURRENCY_REMOVED', status: 400 });
      if (Object.hasOwn(patch, 'keyPools')) throw Object.assign(new Error('凭据路由池已移除，请使用首选和备用模型'), { code: 'KEY_POOL_REMOVED', status: 400 });
      if (['image', 'video'].some(key => Object.hasOwn(patch, key))) throw Object.assign(new Error('图片和视频模型请在媒体设置中配置'), { code: 'MEDIA_SETTINGS_MOVED', status: 400 });
      const current = await readConfig();
      checkRevision(current, options.revision);
      if (options.expected || options.settingsOps) assertSettingsExpected(await configurationSnapshot(), options.expected, options.signal);
      let next;
      if (options.settingsOps) {
        const projected = configurationValue(await getConfig());
        const base = copy(defaults); validateConfig(base);
        const submitted = applySettingsOps(projected, options.settingsOps, { blockedPaths: ASSISTANT_BLOCKED_PATHS, base: configurationValue(base) });
        if (Object.keys(submitted).some(key => !Object.hasOwn(ASSISTANT_CONFIG_SCHEMA.properties, key))) throw new Error('未知总助手配置字段');
        next = { ...copy(defaults), ...submitted, schemaVersion: current.schemaVersion, revision: current.revision };
        for (const key of ['image', 'video']) if (Object.hasOwn(current, key)) next[key] = current[key];
        patch = Object.fromEntries(options.settingsOps.map(operation => [operation.path[0], next[operation.path[0]]]));
        if (Object.hasOwn(patch, 'name') && patch.name === undefined) patch.name = '';
      } else next = merge(current, patch);
      if (options.petWrite && Object.hasOwn(patch, 'pet')) { next.pet = copy(patch.pet); next.petPrevious = copy(current.pet); next.petHasPrevious = true; }
      next.revision = current.revision + 1;
      validateConfig(next);
      // Keep the config fallback stable; every explicit name write goes through IDENTITY.
      if (Object.hasOwn(patch, 'name')) await identityService.rename(patch.name, { expectedHash: options.expectedHash });
      next.name = current.name;
      await write(paths.config, next);
      const result = await getConfig(); notifySettings(configListeners, { namespace: 'superagent' }); return result;
    });
  }
  function configurationValue(config) { const { schemaVersion, revision, ...value } = config; return value; }
  async function configurationSnapshot() { const config = await getConfig(), base = copy(defaults); validateConfig(base); return settingsSnapshot(configurationValue(config), config.revision, { base: configurationValue(base) }); }
  const bots = createBots({ paths, documents, getState, changeState, getConfig, updateConfig, validateAssistantModels });
  let memory;
  try { memory = await createAssistantMemory({ directory, documents }); }
  catch (error) { documents.close(); throw error; }
  let review;
  try { review = createAssistantReview({ directory }); }
  catch (error) { memory.close(); documents.close(); throw error; }
  let ledger;
  try { ledger = createAssistantLedger({ directory }); }
  catch (error) { review.close(); memory.close(); documents.close(); throw error; }
  let connections;
  try { connections = createAssistantConnections({ directory }); }
  catch (error) { ledger.close(); review.close(); memory.close(); documents.close(); throw error; }
  let orchestration;
  try { orchestration = createAssistantOrchestrationStore({ directory }); }
  catch (error) { connections.close(); ledger.close(); review.close(); memory.close(); documents.close(); throw error; }
  let learning;
  try { learning = createLearningCounters({ directory, review }); }
  catch (error) { orchestration.close(); connections.close(); ledger.close(); review.close(); memory.close(); documents.close(); throw error; }
  let ownedSkills;
  try { ownedSkills = createOwnedSkills({ directory }); }
  catch (error) { learning.close(); orchestration.close(); connections.close(); ledger.close(); review.close(); memory.close(); documents.close(); throw error; }
  let ideas;
  try { ideas = createIdeaStore({ directory }); }
  catch (error) { ownedSkills.close(); learning.close(); orchestration.close(); connections.close(); ledger.close(); review.close(); memory.close(); documents.close(); throw error; }
  const unsubscribeMemory = memory.onChange(change => {
    ideas.invalidate(change);
    ownedSkills.invalidateSources(change);
  });
  const groupProfile = createGroupProfile({ documents, memory, bots, getState, scope: profileScope });
  async function getProfile(signal) {
    const [identity, { document, sharedProfile }] = await Promise.all([
      documents.read('IDENTITY.md'), groupProfile.documents({ op: 'read', name: 'USER.md' }, { kind: 'user' }, signal),
    ]);
    return { identity: identity.content, user: document.content, ...(sharedProfile ? { sharedProfile } : {}) };
  }
  const exportConfig = config => {
    const value = JSON.parse(JSON.stringify(config));
    for (const key of ['tts', 'asr']) if (value[key]) delete value[key].credentialRef;
    delete value.cardHtml;
    delete value.cardMotion;
    delete value.workerConcurrency;
    delete value.image;
    delete value.video;
    delete value.revision;
    delete value.schemaVersion;
    return value;
  };
  async function profileInfo() {
    const config = await getConfig();
    return { id: 'default', name: config.name, schemaVersion: 1, isolated: true };
  }
  async function profileExport() {
    const [config, documentRows, memories] = await Promise.all([
      getConfig(), documents.list({ recursive: true }), memory.list(),
    ]);
    return {
      format: 'benchgo-assistant-profile', version: 2,
      profile: await profileInfo(), exportedAt: new Date().toISOString(), config: exportConfig(config),
      documents: documentRows.map(({ name, content, hash, revision }) => ({ name, content, hash, revision })),
      memories: memories.map(({ id, content, scope, source, createdAt, updatedAt, revision }) => ({ id, content, scope, source, createdAt, updatedAt, revision })),
    };
  }
  async function profileImport(bundle, { apply = false, overwrite = false, includeMemories = true } = {}) {
    if (JSON.stringify(bundle || {}).length > 16 * 1024 * 1024) throw new Error('Profile 包超过大小限制');
    if (!bundle || bundle.format !== 'benchgo-assistant-profile' || bundle.version !== 2) throw new Error('不支持的助手 Profile 包');
    if (!Array.isArray(bundle.documents) || bundle.documents.length < ASSISTANT_DOCUMENTS.length || bundle.documents.length > 10000) throw new Error('Profile 包缺少助手文档');
    const current = await documents.list({ recursive: true }), currentByName = new Map(current.map(row => [row.name, row]));
    const documentsToImport = bundle.documents.map(row => {
      if (!isAssistantDocument(row.name) || typeof row.content !== 'string') throw new Error('Profile 文档无效');
      if (row.content.length > 256 * 1024 || (row.hash !== undefined && row.hash !== documentHash(row.content))) throw new Error('Profile 文档哈希无效');
      return { ...row };
    });
    const importedNames = new Set(documentsToImport.map(row => row.name));
    if (importedNames.size !== documentsToImport.length || ASSISTANT_DOCUMENTS.some(name => !importedNames.has(name))) {
      throw new Error('Profile 包必须包含完整且不重复的助手文档');
    }
    // These documents are the authoritative memory store, not just the export array.
    // Opting out preserves all of the target's personal and derived documents.
    if (!includeMemories) {
      for (let index = documentsToImport.length - 1; index >= 0; index--) {
        if (!['AGENTS.md', 'SOUL.md', 'IDENTITY.md'].includes(documentsToImport[index].name)) documentsToImport.splice(index, 1);
      }
    }
    const importedIdentity = documentsToImport.find(row => row.name === 'IDENTITY.md');
    if (identityName(importedIdentity.content) === null) {
      const fallbackName = bundle.config?.name ?? identityName(currentByName.get('IDENTITY.md').content);
      if (fallbackName !== null && fallbackName !== undefined) importedIdentity.content = withIdentityName(importedIdentity.content, fallbackName);
      importedIdentity.hash = documentHash(importedIdentity.content);
    }
    const importedMemories = includeMemories && Array.isArray(bundle.memories) ? bundle.memories : [];
    for (const row of importedMemories) {
      if (!row || typeof row.content !== 'string' || row.content.length > 16000 || (row.id !== undefined && (typeof row.id !== 'string' || row.id.length > 200))) throw new Error('Profile 记忆无效');
    }
    const conflicts = documentsToImport.filter(row => currentByName.get(row.name)?.content !== row.content).map(row => ({ name: row.name, currentHash: currentByName.get(row.name)?.hash, incomingHash: row.hash || documentHash(row.content) }));
    const result = { profile: await profileInfo(), conflicts, documents: documentsToImport.map(row => row.name), memories: importedMemories.length, applied: false };
    if (!apply) return { ...result, preview: true };
    if (!overwrite && conflicts.length) throw Object.assign(new Error('Profile 与当前资料存在冲突，请预览后选择覆盖'), { code: 'PROFILE_CONFLICT', conflicts });
    if (bundle.config && typeof bundle.config === 'object' && !Array.isArray(bundle.config)) {
      const patch = exportConfig(bundle.config);
      // The imported document owns the name; a missing field is filled from the bundle.
      delete patch.name;
      // Image assets are local and are not included in profile bundles. Preserve this device's appearance.
      delete patch.pet; delete patch.petPrevious; delete patch.petHasPrevious;
      await updateConfig(patch);
    }
    for (const row of documentsToImport) await documents.write(row.name, { content: row.content, expectedHash: currentByName.get(row.name)?.hash, source: { type: 'profile-import', profileId: bundle.profile?.id || null } });
    // Memory annotations inside the managed documents are authoritative; the
    // export's memories array is a read projection and must not be replayed.
    await memory.context();
    return { ...result, applied: true, preview: false, profile: await profileInfo() };
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    unsubscribeMemory();
    ideas.close();
    ownedSkills.close();
    learning.close();
    ledger.close();
    connections.close();
    orchestration.close();
    review.close();
    memory.close();
    documents.close();
  };
  return {
    paths,
    rootDirectory,
    profileId: 'default',
    ledger,
    connections,
    orchestration,
    documents,
    bots,
    memory,
    groupProfile,
    review,
    learning,
    ownedSkills,
    ideas,
    getConfig,
    migrateGenerationSettings,
    updateConfig,
    configurationSnapshot,
    subscribeConfig(listener) { configListeners.add(listener); return () => configListeners.delete(listener); },
    getState,
    updateState,
    getProfile,
    profileInfo,
    profileExport,
    profileImport,
    // Ordered five-document context for the assistant runtime. getProfile is
    // the two-field identity/user projection.
    getContext: groupProfile.context,
    async getSessionContext(sessionId) {
      return await documents.sessionContext(sessionId, memory.redactForgottenContext)
        ?? documents.freezeSessionContext(sessionId, await memory.context(), memory.redactForgottenContext);
    },
    listMemories: async () => (await groupProfile.listMemories()).memories,
    saveMemory: groupProfile.saveMemory,
    deleteMemory: (id, options) => memory.remove(id, options),
    close,
  };
}
