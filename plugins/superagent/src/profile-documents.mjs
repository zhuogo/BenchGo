import { ASSISTANT_DOCUMENTS, BOT_DOCUMENTS, isAssistantDocument } from './documents.mjs';

export async function botResourceDocument(store, bot, input, origin) {
  if (!BOT_DOCUMENTS.includes(input?.name) || !['read', 'update'].includes(input.op))
    throw Object.assign(new Error('无效 BOT 档案操作'), { code: 'INVALID_BOT_DOCUMENT', status: 422 });
  const documents = await store.bots.documentsForThread(bot.threadId);
  const document = input.op === 'read' ? await documents.read(input.name) : await documents.update(input.name, {
    content: input.content, expectedHash: input.expectedHash, source: { type: 'user-edit', botId: bot.id, threadId: bot.threadId, hostId: origin?.hostId },
  });
  return { botId: bot.id, document };
}

/** Fixed profiles and recursive memory files are separate; model reads always use the privacy projection. */
export async function profileDocuments(store, input, source) {
  const { op = 'list', name, content, expectedHash, versionId, recursive = false } = input;
  if (typeof recursive !== 'boolean') throw new Error('Invalid document listing mode');
  if (op !== 'list' && !isAssistantDocument(name)) throw new Error('未知助手文档或不安全路径');
  const documents = (await store.bots?.documentsForThread(source?.threadId)) ?? store.documents;
  const filteredContext = async () => {
    const context = await store.getContext(source?.threadId);
    const byName = new Map(context.documents.map(row => [row.name, row]));
    const rows = await Promise.all(ASSISTANT_DOCUMENTS.map(name => byName.get(name) || store.memory.readDocument(name, documents)));
    return rows.map(row => {
      const content = String(row.content || '');
      return content.length > 12000 ? { ...row, content: content.slice(0, 12000), truncated: true } : row;
    });
  };
  const modelSafe = source?.kind === 'conversation';
  const protectedDocument = name => ['USER.md', 'MEMORY.md', 'TOOLS.md'].includes(name) || /^(?:memory|dreams)\//u.test(name || '');
  if (op === 'list') {
    if (recursive) return { documents: (await documents.list({ recursive: true })).map(({ name, hash, revision }) => ({ name, hash, revision })), recursive: true };
    return { documents: modelSafe ? await filteredContext() : await documents.list(), recursive: false };
  }
  if (op === 'read') {
    if (modelSafe && protectedDocument(name)) {
      const document = await store.memory.readDocument(name, documents);
      return { document };
    }
    return { document: await documents.read(name) };
  }
  if (modelSafe && op === 'versions' && protectedDocument(name)) return { versions: [] };
  if (modelSafe && ['update', 'restore'].includes(op) && protectedDocument(name)) {
    if (name === 'MEMORY.md' || /^(?:memory|dreams)\//u.test(name)) throw new Error('请使用助手记忆工具修改记忆，派生视图由维护处理器生成');
    const raw = await documents.read(name), visible = await store.memory.readDocument(name, documents);
    if (visible?.content !== raw.content) throw new Error('该文档包含受保护记忆，请使用助手记忆工具修改');
  }
  if (op === 'versions') return { versions: await documents.versions(name) };
  if (op === 'update') return { document: await documents.update(name, { content, expectedHash, source }) };
  if (op === 'restore') return { document: await documents.restore(name, { versionId, expectedHash, source }) };
  throw new Error('未知档案操作');
}
