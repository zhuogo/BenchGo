import { documentHash, isAssistantDocument } from './documents.mjs';
import { cleanMemoryContext } from './memory.mjs';
import { profileDocuments } from './profile-documents.mjs';
import { selectRouterMemories } from './router-context.mjs';

const sharedDocument = name => isAssistantDocument(name)
  && (name === 'USER.md' || name === 'MEMORY.md' || /^(?:memory|dreams)\//u.test(name));
const unavailable = new Set(['GROUP_ASSISTANT_OFFLINE', 'GROUP_ASSISTANT_UNAVAILABLE']);
const errorWithCode = (message, code, status) => Object.assign(new Error(message), { status, code });

export function createGroupProfile({ documents, memory, bots, getState, scope }) {
  const localContext = async threadId => {
    const context = await memory.context();
    return threadId === undefined ? context : bots.context(threadId, context);
  };
  const localStore = { documents, memory, bots, getContext: localContext };
  const authorityStore = { documents, memory, getContext: () => memory.context() };

  async function origin(info, hostId) {
    const threadId = info?.threadId ?? 'main';
    const [bot, snapshot] = await Promise.all([bots.forThread(threadId), getState()]);
    const sessionId = info?.sessionId ?? (threadId === 'main' ? snapshot.mainSessionId : snapshot.threads.find(row => row.id === threadId)?.sessionId);
    return { ...info, threadId, botId: bot.id, ...(sessionId ? { sessionId } : {}), hostId };
  }

  async function local(request, { hostId } = {}) {
    const { op, input = {}, options = {} } = request;
    const source = { ...request.source, hostId };
    switch (op) {
      case 'documents': {
        if (input.op && input.op !== 'list' && !sharedDocument(input.name))
          throw errorWithCode('该文档归所属 BOT 或设备所有', 'INVALID_GROUP_PROFILE_DOCUMENT', 422);
        const result = await profileDocuments(authorityStore, input, source);
        return result.documents ? { ...result, documents: result.documents.filter(row => sharedDocument(row.name)) } : result;
      }
      case 'context': {
        const context = await memory.context();
        const view = { ...context, documents: context.documents.filter(row => sharedDocument(row.name)) };
        const { documents, memories, learning } = view;
        if (input.incoming === undefined) return { documents, memories, learning };
        const clean = cleanMemoryContext(view);
        const overview = (clean.documents.find(row => row.name === 'MEMORY.md')?.content ?? '').slice(0, 3500);
        return { documents, memories: selectRouterMemories(clean.memories, overview, input.incoming), learning, memoriesSelected: true };
      }
      case 'memoryList': return { memories: await memory.list() };
      case 'memorySearch': return { memories: await memory.search(input) };
      case 'learning': return memory.learning();
      case 'learningSettings': return memory.learningSettingsSnapshot();
      case 'configureLearning': return memory.configureLearning(input, { ...options, source });
      case 'memorySave': {
        if (input.id && !Number.isSafeInteger(options.revision))
          throw errorWithCode('请读取当前记忆版本后再保存', 'MEMORY_REVISION_REQUIRED', 409);
        return memory.save({ ...input, source }, options);
      }
      case 'memoryForget': {
        if (!Number.isSafeInteger(options.revision))
          throw errorWithCode('请读取当前记忆版本后再遗忘', 'MEMORY_REVISION_REQUIRED', 409);
        return { removed: await memory.forget(input.id, { ...options, source }) };
      }
      default: throw errorWithCode('未知共享档案操作', 'INVALID_GROUP_PROFILE_OPERATION', 422);
    }
  }

  async function read(group, request, fallback, signal) {
    const authority = group.devices.find(row => row.id === group.authorityId);
    const sharedProfile = { hostId: authority?.id, hostName: authority?.name, online: true };
    try {
      group.assertCurrent();
      if (!authority) throw errorWithCode('共享档案所在设备不可用', 'GROUP_ASSISTANT_UNAVAILABLE', 503);
      const result = authority.id === group.localId ? await local(request, { hostId: group.localId }) : await authority.read(request, signal);
      group.assertCurrent();
      return { ...result, sharedProfile };
    } catch (error) {
      signal?.throwIfAborted();
      group.assertCurrent();
      if (!unavailable.has(error.code)) throw error;
      const result = await fallback();
      group.assertCurrent();
      return { ...result, sharedProfile: { ...sharedProfile, online: false, source: 'local', error: { code: error.code, message: error.message } } };
    }
  }

  async function write(group, request, signal) {
    const authority = group.devices.find(row => row.id === group.authorityId);
    group.assertCurrent();
    if (!authority) throw errorWithCode('共享档案所在设备不可用', 'GROUP_ASSISTANT_UNAVAILABLE', 503);
    const result = authority.id === group.localId ? await local(request, { hostId: group.localId }) : await authority.call(request, signal);
    signal?.throwIfAborted();
    group.assertCurrent();
    return result;
  }

  async function documentOperation(input, source, signal) {
    const group = scope?.();
    const fallback = () => profileDocuments(localStore, input, source);
    if (!group) return fallback();
    const { op = 'list', name } = input;
    if (op !== 'list' && !sharedDocument(name)) return fallback();
    const request = { op: 'documents', input, source: await origin(source, group.localId) };
    if (op === 'update' || op === 'restore') return write(group, request, signal);
    if (op !== 'list') return read(group, request, fallback, signal);
    const localResult = await fallback();
    const result = await read(group, request, () => localResult, signal);
    if (!result.sharedProfile.online) return result;
    const shared = new Map(result.documents.map(row => [row.name, row]));
    const merged = localResult.documents.map(row => sharedDocument(row.name) ? shared.get(row.name) : row).filter(Boolean);
    const seen = new Set(merged.map(row => row.name));
    return { ...result, documents: [...merged, ...result.documents.filter(row => !seen.has(row.name))] };
  }

  return {
    local,
    documents: documentOperation,
    async context(threadId, { incoming, signal } = {}) {
      const group = scope?.();
      const current = await localContext(threadId);
      if (!group || group.authorityId === group.localId) return current;
      const shared = await read(group, { op: 'context', input: { incoming } }, () => ({ documents: [], memories: [] }), signal);
      const byName = new Map(shared.documents.map(row => [row.name, row]));
      const rows = current.documents.flatMap(row => {
        if (!sharedDocument(row.name)) return [row];
        const entry = byName.get(row.name);
        byName.delete(row.name);
        return entry ? [entry] : [];
      });
      rows.push(...byName.values());
      const hashes = Object.fromEntries(rows.map(row => [row.name, row.hash]));
      return { ...current, ...shared, documents: rows, hashes, snapshotId: documentHash(JSON.stringify(hashes)) };
    },
    async listMemories(signal, fallback = true) {
      const group = scope?.(), localList = async () => ({ memories: fallback || !group ? await memory.list() : [] });
      return group ? read(group, { op: 'memoryList' }, localList, signal) : localList();
    },
    async searchMemories(input, signal, fallback = true) {
      const group = scope?.(), localSearch = async () => ({ memories: fallback || !group ? await memory.search(input) : [] });
      return group ? read(group, { op: 'memorySearch', input }, localSearch, signal) : localSearch();
    },
    async learning(signal) {
      const group = scope?.();
      return group ? read(group, { op: 'learning' }, memory.learning, signal) : memory.learning();
    },
    async learningSettings() {
      const group = scope?.();
      return group ? read(group, { op: 'learningSettings' }, memory.learningSettingsSnapshot) : memory.learningSettingsSnapshot();
    },
    async configureLearning(input, { signal, ...options }) {
      const group = scope?.();
      if (!group) return memory.configureLearning(input, { ...options, signal });
      const source = await origin({ kind: 'user' }, group.localId);
      return write(group, { op: 'configureLearning', input, options, source }, signal);
    },
    async saveMemory(input, options, signal) {
      const group = scope?.();
      if (!group) return memory.save(input, options);
      const { source, ...fields } = input;
      return write(group, { op: 'memorySave', input: fields, source: await origin(source, group.localId), options }, signal);
    },
    async forgetMemory(id, options, source, signal) {
      const group = scope?.();
      if (!group) return { removed: await memory.forget(id, options) };
      return write(group, { op: 'memoryForget', input: { id }, source: await origin(source, group.localId), options }, signal);
    },
  };
}
