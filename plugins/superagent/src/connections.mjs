import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { connectionConfig, channelIds } from './channel-catalog.mjs';
import { applySettingsOps, assertSettingsExpected, notifySettings, settingsSnapshot } from '../../base/shared/settings-adapter-utils.mjs';
import { defaultBot } from './bots.mjs';

export const connectionChannels = (botId = defaultBot.id) => botId === defaultBot.id ? channelIds : channelIds.filter(channel => channel !== 'api');
export function connectionId(channel, botId = defaultBot.id) {
  if (!connectionChannels(botId).includes(channel) || !/^[\w-]+$/.test(botId)) throw new Error('未知 BOT 渠道连接');
  return botId === defaultBot.id ? channel : `${botId}:${channel}`;
}
export function parseConnectionId(id) {
  if (typeof id !== 'string') throw new Error('未知 BOT 渠道连接');
  const [first, second] = id.split(':');
  const channel = second || first, botId = second ? first : defaultBot.id;
  if (connectionId(channel, botId) !== id) throw new Error('未知 BOT 渠道连接');
  return { channel, botId };
}
export const connectionNamespace = (channel, botId) => `superagent-connections:${connectionId(channel, botId)}`;

/** Owner-only configuration. Secret values belong to the host credential service. */
export function createAssistantConnections({ directory }) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'assistant.db'));
  const listeners = new Set();
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS assistant_connections (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL)');
  const read = (channel = 'feishu', botId = defaultBot.id) => {
    const id = connectionId(channel, botId);
    const row = db.prepare('SELECT revision,payload FROM assistant_connections WHERE id=?').get(id);
    const saved = row ? JSON.parse(row.payload) : {};
    const config = channel === 'api' && row ? { enabled: saved.enabled, accountId: saved.accountId } : saved;
    return { channel, botId, connectionId: id, revision: row?.revision ?? 0, config: connectionConfig(channel, config) };
  };
  const readById = id => { const { channel, botId } = parseConnectionId(id); return read(channel, botId); };
  return {
    read, readById,
    list: (botId = defaultBot.id) => connectionChannels(botId).map(channel => read(channel, botId)),
    listSaved: () => db.prepare('SELECT id FROM assistant_connections').all().map(row => readById(row.id)),
    settingsSnapshot(channel, botId) { const row = read(channel, botId); return settingsSnapshot(row.config, row.revision, { base: connectionConfig(channel, {}) }); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    update(patch, { revision, channel = 'feishu', botId = defaultBot.id, ops, expected, signal } = {}) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('连接配置补丁无效');
      if (!expected && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error('连接配置需要当前版本');
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = read(channel, botId);
        if (expected) assertSettingsExpected(settingsSnapshot(current.config, current.revision), expected, signal);
        if (revision !== undefined && current.revision !== revision) throw Object.assign(new Error('连接配置已更新，请重新读取'), { code: 'REVISION_CONFLICT', revision: current.revision });
        const config = connectionConfig(channel, ops ? applySettingsOps(current.config, ops) : { ...current.config, ...patch });
        db.prepare('INSERT INTO assistant_connections VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(current.connectionId, current.revision + 1, JSON.stringify(config));
        db.exec('COMMIT');
        notifySettings(listeners, { namespace: connectionNamespace(channel, botId) });
        return { ...current, revision: current.revision + 1, config };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { listeners.clear(); db.close(); },
  };
}
