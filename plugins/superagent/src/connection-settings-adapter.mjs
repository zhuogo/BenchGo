import { channelDefinition, connectionConfig, connectionSettingsSchema } from './channel-catalog.mjs';
import { connectionChannels, connectionNamespace, parseConnectionId } from './connections.mjs';
import { applySettingsOps, normalizeSettingsOps } from '../../base/shared/settings-adapter-utils.mjs';
import { defaultBot } from './bots.mjs';
const prefix = 'superagent-connections:';
export function createConnectionSettingsAdapter(connections, { applyConfig, listBots = () => [defaultBot] } = {}) {
  async function resolve(namespace) {
    if (!namespace.startsWith(prefix)) throw new Error('未知链接设置');
    const target = parseConnectionId(namespace.slice(prefix.length));
    if (!(await listBots()).some(bot => bot.id === target.botId)) throw new Error('BOT 不存在');
    return target;
  }
  return {
    id: 'superagent-connections',
    async schema() {
      return (await listBots()).flatMap(bot => connectionChannels(bot.id).map(channel => ({
        namespace: connectionNamespace(channel, bot.id), title: `${bot.name ? `${bot.name} · ` : ''}${channelDefinition(channel).label}链接`,
        schema: connectionSettingsSchema(channel), risk: 'confirm', impact: '变更接入身份、准入范围或凭据引用，使用既有渠道服务重连；不改变原任务授权', sensitivePaths: [], applies: applyConfig ? 'live' : 'reload',
      })));
    },
    async read(namespace) { const { channel, botId } = await resolve(namespace); return connections.settingsSnapshot(channel, botId); },
    async normalizeOps(namespace, { ops, current }) {
      const { channel } = await resolve(namespace);
      const actual = connectionConfig(channel, applySettingsOps(current.value, ops, { base: current.base }));
      return normalizeSettingsOps(current.value, ops, actual, { base: current.base });
    },
    async apply(namespace, { ops, expected, signal }) {
      const { channel, botId } = await resolve(namespace);
      let result;
      if (applyConfig) result = await applyConfig({ channel, botId, ops, expected, signal });
      else connections.update({}, { channel, botId, ops, expected, signal });
      return { ...connections.settingsSnapshot(channel, botId), application: result?.application ?? (applyConfig ? { state: 'pending', reason: '配置已保存，渠道服务未提供即时应用回执' } : { state: 'reload-required', reason: '当前未接入渠道重连服务' }) };
    },
    subscribe: listener => connections.subscribe(listener),
  };
}
