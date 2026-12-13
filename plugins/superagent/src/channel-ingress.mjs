import { ingestChannelEvent } from './intake.mjs';
import { authorizeChannelConnection, channelSessionKey, connectionPolicy, prepareChannelExternalSend } from './channel-policy.mjs';
import { connectionId } from './connections.mjs';
import { defaultBot } from './bots.mjs';

/** Bind every accepted transport event to the connection that received it. */
export function createUnifiedChannelIngress({ store, onInbound }) {
  const read = (channel, botId = defaultBot.id) => ({ ...store.connections.read(channel, botId), channel, botId, connectionId: connectionId(channel, botId) });
  const authorize = (channel, input, { botId, expectedRevision } = {}) => {
    if (expectedRevision !== undefined && read(channel, botId).revision !== expectedRevision) throw Object.assign(new Error('渠道连接配置已更改'), { status: 403 });
    return authorizeChannelConnection(name => read(name, botId), channel, input);
  };
  return {
    authorize,
    prepareExternalSend: (channel, input, context, { botId } = {}) => prepareChannelExternalSend(name => read(name, botId), id => store.orchestration.getTrigger(id), channel, input, context),
    async receive(channel, event, { botId, expectedRevision } = {}) {
      const row = read(channel, botId);
      authorize(channel, { operation: 'receive' }, { botId, expectedRevision });
      if (event?.channel !== channel || event.source?.channel !== channel) throw new Error('渠道来源不匹配');
      const bind = value => {
        if (!value) return value;
        if (!value.sourceKey || !value.threadId) throw new Error('事件缺少来源标识');
        const source = { ...value.source, connectionId: row.connectionId, connectionRevision: row.revision, botId: row.botId };
        const threadId = row.connectionId === channel ? value.threadId : channelSessionKey(source);
        if (source.threadId !== undefined) source.threadId = threadId;
        const sourceKey = row.connectionId === channel ? value.sourceKey : JSON.stringify([row.connectionId, value.sourceKey]);
        return { ...value, threadId, sourceKey, source, actor: { id: value.actor?.id, kind: value.actor?.kind } };
      };
      const trusted = bind(event);
      if (typeof event.normalize === 'function') trusted.normalize = async () => bind(await event.normalize());
      return ingestChannelEvent(store.orchestration, trusted, connectionPolicy(row), {
        recheck: normalized => authorize(channel, { operation: 'receive', source: normalized.source, actor: normalized.actor }, { botId, expectedRevision: row.revision }),
        onInbound: (normalized, result) => onInbound?.(normalized, result, { sessionKey: channelSessionKey(normalized.source) }),
      });
    },
  };
}
