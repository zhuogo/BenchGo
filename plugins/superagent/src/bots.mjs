import { join } from 'node:path';
import { validateIdentityName, identityName, withIdentityName } from './identity.mjs';
import { validatePetProfile } from './pet-profile.mjs';
import { BOT_DOCUMENTS, documentHash } from './documents.mjs';
import { DEFAULT_BOT_NAME } from '../shared/bot-name.mjs';

export const defaultBot = Object.freeze({ id: 'default', threadId: 'main', pinned: false });
export const botWelcome = '你好！我该叫什么，平时帮你做什么？你希望我怎么跟你说话，想让我长什么样？可以一次告诉我，也可以先跳过，以后接着聊。';
export const isBotConsultation = message => message?.source?.kind === 'benchgo-bot-consultation';
const documentPath = (bot, name) => bot.id === defaultBot.id || !BOT_DOCUMENTS.includes(name) ? name : `bots/${bot.id}/${name}`;
const checkedName = name => {
  name = validateIdentityName(name);
  if (!name) throw new Error('请输入 BOT 名称');
  return name;
};

export function createBots({ paths, documents, getState, changeState, getConfig, updateConfig, validateAssistantModels }) {
  function owner(state, threadId = 'main') {
    const thread = state.threads.find(item => item.id === threadId);
    if (!thread && threadId !== defaultBot.threadId) throw new Error('旁聊不存在');
    return state.bots.find(bot => bot.threadId === threadId || bot.id === thread?.botId) ?? state.bots[0];
  }
  const read = (bot, name) => documents.read(documentPath(bot, name)).then(row => ({ ...row, name }));
  async function describe(bot) {
    const [{ content }, config] = await Promise.all([read(bot, 'IDENTITY.md'), bot.id === defaultBot.id ? getConfig() : bot]);
    const fallbackName = bot.id === defaultBot.id ? DEFAULT_BOT_NAME : '新 BOT';
    return { id: bot.id, threadId: bot.threadId, name: identityName(content) || config.name || fallbackName, pinned: bot.pinned,
      ...(config.pet ? { pet: config.pet } : {}), ...(bot.modelPreference && { modelPreference: bot.modelPreference }) };
  }
  function documentView(bot) {
    const result = (name, promise) => promise.then(row => ({ ...row, name }));
    const path = name => documentPath(bot, name);
    return {
      read: name => read(bot, name),
      list: async options => Promise.all((await documents.list(options)).map(row =>
        BOT_DOCUMENTS.includes(row.name) && bot.id !== defaultBot.id ? read(bot, row.name) : row)),
      update: (name, options) => result(name, documents.update(path(name), options)),
      versions: async name => (await documents.versions(path(name))).map(row => ({ ...row, name })),
      restore: (name, options) => result(name, documents.restore(path(name), options)),
    };
  }
  async function change(botId, patch) {
    return changeState(state => {
      const bot = state.bots.find(item => item.id === botId);
      if (!bot) throw new Error('BOT 不存在');
      return { bots: state.bots.map(item => item.id === botId ? { ...item, ...patch(bot) } : item) };
    });
  }
  return {
    defaultId: defaultBot.id,
    owner,
    async forThread(threadId) { return owner(await getState(), threadId); },
    async list() {
      const { bots } = await getState();
      return Promise.all(bots.toSorted((a, b) => Number(b.pinned) - Number(a.pinned)).map(describe));
    },
    async create(bot, name) {
      name = name === undefined ? '' : checkedName(name);
      const source = { type: 'bot-creation', threadId: bot.threadId };
      await documents.write(documentPath(bot, 'IDENTITY.md'), { content: withIdentityName('# BOT 身份\n', name), source });
      await documents.write(documentPath(bot, 'SOUL.md'), { content: '# 性格与工作方式\n', source });
      await changeState(state => ({ bots: [...state.bots, bot], threads: [...state.threads, {
        id: bot.threadId, botId: bot.id, botMain: true, sessionId: null, title: name || '新 BOT', createdAt: bot.createdAt, archived: false,
      }] }));
      return describe(bot);
    },
    async pin(botId, pinned = true) {
      if (typeof pinned !== 'boolean') throw new Error('无效 BOT 置顶状态');
      const state = await change(botId, () => ({ pinned }));
      return describe(state.bots.find(bot => bot.id === botId));
    },
    async setModel(botId, model, revision, checkAvailable) {
      if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('缺少有效的 BOT 模型设置版本');
      if (model !== null) {
        validateAssistantModels([model]);
        if (Object.keys(model).some(key => key !== 'providerId' && key !== 'modelId')) throw new Error('BOT 模型偏好仅保存供应商和模型 ID');
        await checkAvailable?.(model);
      }
      const state = await change(botId, bot => {
        const current = bot.modelPreference?.revision ?? 0;
        if (revision !== current) throw Object.assign(new Error('BOT 模型偏好已更新，请刷新后重试'), {
          code: 'REVISION_CONFLICT', status: 409, revision: current,
        });
        return { modelPreference: { model, revision: current + 1 } };
      });
      return { botId, ...state.bots.find(bot => bot.id === botId).modelPreference };
    },
    async documentsForThread(threadId) { return documentView(owner(await getState(), threadId)); },
    async context(threadId, context) {
      const bot = owner(await getState(), threadId);
      const [summary, rows] = await Promise.all([
        describe(bot), Promise.all(BOT_DOCUMENTS.filter(name => name !== 'TOOLS.md').map(name => read(bot, name))),
      ]);
      const personal = new Map(rows.map(row => [row.name, row]));
      const next = context.documents.map(row => personal.get(row.name) ?? row);
      const hashes = Object.fromEntries(next.map(row => [row.name, row.hash]));
      return { ...context, bot: { ...summary, onboarding: bot.onboarding },
        documents: next, hashes, snapshotId: documentHash(JSON.stringify(hashes)) };
    },
    async updateProfile(threadId, { name, duties, tone, appearance, skills, onboarding }, source) {
      const bot = owner(await getState(), threadId);
      if (name !== undefined) name = checkedName(name);
      if (onboarding !== undefined && !['active', 'deferred', 'complete'].includes(onboarding)) throw new Error('无效 BOT 设置状态');
      if ([duties, tone, appearance].some(value => value !== undefined && (typeof value !== 'string' || !value.trim()))) throw new Error('BOT 资料需要有效文字');
      const update = (document, fields) => {
        const values = Object.entries(fields).filter(([, value]) => value !== undefined);
        if (!values.length && (document !== 'IDENTITY.md' || name === undefined)) return;
        return documents.mutate(documentPath(bot, document), content => {
          for (const [field, value] of values) {
            const line = `${field}: ${JSON.stringify(typeof value === 'string' ? value.trim() : value)}`;
            const pattern = new RegExp(`^${field}: .*$`, 'mu');
            content = pattern.test(content) ? content.replace(pattern, () => line) : `${content.trimEnd()}\n${line}\n`;
          }
          return document === 'IDENTITY.md' && name !== undefined ? withIdentityName(content, name) : content;
        }, { source });
      };
      await update('IDENTITY.md', { '职责': duties });
      await update('SOUL.md', { '语气与工作方式': tone, '形象偏好': appearance, '常用技能': skills });
      if (onboarding !== undefined) await change(bot.id, () => ({ onboarding }));
      return { bot: await describe(bot), onboarding: onboarding ?? bot.onboarding };
    },
    petStore(botId) {
      if (botId === defaultBot.id) return { paths, getConfig, updateConfig };
      return {
        paths: { ...paths, directory: join(paths.directory, 'bots', botId) },
        async getConfig() {
          const bot = (await getState()).bots.find(item => item.id === botId);
          if (!bot) throw new Error('BOT 不存在');
          return { revision: bot.petRevision ?? 0, pet: bot.pet, petPrevious: bot.petPrevious, petHasPrevious: bot.petHasPrevious };
        },
        async updateConfig({ pet }, { revision, petWrite } = {}) {
          if (!petWrite) throw new Error('请通过宠物预览与应用操作修改形象');
          if (pet) validatePetProfile(pet);
          const state = await change(botId, bot => {
            const current = bot.petRevision ?? 0;
            if (current !== revision) throw Object.assign(new Error('BOT 形象已变化，请刷新重试'), { code: 'REVISION_CONFLICT', revision: current });
            return { pet, petPrevious: bot.pet ?? null, petHasPrevious: true, petRevision: current + 1 };
          });
          const bot = state.bots.find(item => item.id === botId);
          return { revision: bot.petRevision, pet: bot.pet, petPrevious: bot.petPrevious, petHasPrevious: bot.petHasPrevious };
        },
      };
    },
  };
}
