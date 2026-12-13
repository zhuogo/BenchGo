import { channelModule, channelDefinition } from './channel-catalog.mjs';
import { connectionChannels, connectionId, parseConnectionId } from './connections.mjs';
import { createUnifiedChannelIngress } from './channel-ingress.mjs';
import { createFeishuAdapter } from './channels/feishu/index.mjs';
import { createFeishuStream } from './channels/feishu/stream.mjs';
import { createDiscordVoice } from './channels/discord/voice.mjs';
import { channelMessageChunks } from './channels/message-chunks.mjs';
import { beforeDelivery, deliveryFailure } from './channels/delivery-outcome.mjs';

/** One lifecycle per saved connection; adapters have no scheduling authority. */
export function createChannelRuntime({ ctx, store, adapterOptions = {}, onInbound, observeSource }) {
  const adapters = new Map(), failures = new Map(), queues = new Map();
  const ingress = createUnifiedChannelIngress({ store, onInbound: onInbound || adapterOptions.onInbound });
  let closed = false, callbacksAvailable = false;
  const get = (channel, id = channel) => {
    const entry = adapters.get(id);
    return entry?.channel === channel ? entry?.adapter : undefined;
  };
  const read = (channel, botId) => store.connections.read(channel, botId);
  async function restart(channel, { botId, waitForConnection = true } = {}) {
    const id = connectionId(channel, botId);
    const previous = queues.get(id) || Promise.resolve();
    const mounted = previous.catch(() => {}).then(async () => {
      await get(channel, id)?.dispose?.();
      adapters.delete(id); failures.delete(id);
      if (closed) return;
      const row = read(channel, botId), module = channelModule(channel);
      const factory = channel === 'feishu' ? createFeishuAdapter
        : Object.entries(module || {}).find(([key, value]) => /^create.*Adapter$/.test(key) && typeof value === 'function')?.[1];
      if (!factory) throw new Error('渠道适配器不存在');
      const assertCurrent = () => {
        if (closed || read(channel, botId).revision !== row.revision) throw new Error('渠道连接配置已更改');
      };
      const authorizeConnection = input => {
        assertCurrent();
        if (row.config.enabled && input.operation === 'receive' && input.actor) observeSource?.(channel, row.revision, input.source, input.actor, id);
        return ingress.authorize(channel, input, { botId, expectedRevision: row.revision });
      };
      const options = { ...adapterOptions, authorizeConnection, getConfig: () => {
          const config = read(channel, botId).config;
          if (channel === 'feishu') return config;
          const definition = module.channelDefinition;
          const keys = new Set(['enabled', 'ownerIds', 'chatIds', ...Object.keys(definition.defaults || {}), ...(definition.fields || []).map(field => field.key)]);
          return Object.fromEntries(Object.entries(config).filter(([key]) => keys.has(key)));
        }, credentials: adapterOptions.credentials || ctx.credentials,
        ingest: async event => {
          const current = read(channel, botId);
          if (closed || !current.config.enabled || current.revision !== row.revision) throw new Error('链接配置已变更，请等待重新连接');
          if (event.channel !== channel || event.source?.channel !== channel) throw new Error('渠道来源不匹配');
          return ingress.receive(channel, event, { botId, expectedRevision: row.revision });
        } };
      if (['weixin', 'telegram'].includes(channel)) {
        options.assertCurrent = assertCurrent;
        options.isSourceAllowed = (source, actor) => {
          assertCurrent();
          try {
            ingress.authorize(channel, { operation: 'receive', source, actor }, { botId, expectedRevision: row.revision });
            return true;
          }
          catch (error) {
            assertCurrent();
            if (error?.status === 403) return false;
            throw error;
          }
        };
        options.observeSource = (source, actor) => {
          assertCurrent();
          if (row.config.enabled) observeSource?.(channel, row.revision, source, actor, id);
        };
        if (options.credentials?.runtimeState) options.runtimeState = identity => options.credentials.runtimeState({
          channel, profileId: store.paths?.directory || store.profileId, connectionId: id, ...identity,
        });
      }
      if (channel === 'discord') options.voice = createDiscordVoice({ getConfig: options.getConfig, ingest: options.ingest, authorizeConnection, transcribe: adapterOptions.transcribe, synthesize: adapterOptions.synthesize });
      const adapter = factory(options);
      if (channel === 'feishu') {
        const stream = createFeishuStream(options), status = adapter.status.bind(adapter), dispose = adapter.dispose?.bind(adapter);
        adapter.start = stream.start;
        adapter.stop = stream.stop;
        adapter.dispose = async () => { await stream.dispose(); await dispose?.(); };
        adapter.status = async () => {
          const current = await status(), streamStatus = stream.status();
          const webhookSeen = current.enabled && current.events === 'verified';
          const connection = webhookSeen && streamStatus.state !== 'connected'
            ? { state: 'connected', transport: 'webhook', authenticated: true } : streamStatus;
          return { ...current, events: webhookSeen ? current.events : streamStatus.events,
            lastEventAt: streamStatus.lastEventAt || current.lastEventAt, connection };
        };
      }
      if (adapter.send && channelDefinition(channel).capabilities.externalActions.includes('external-send')) adapter.prepareExternalSend = (input, context) => ingress.prepareExternalSend(channel, input, context, { botId });
      const send = adapter.send?.bind(adapter);
      if (send) adapter.send = async input => {
        await beforeDelivery(async () => {
          await queues.get(id);
          return authorizeConnection({ operation: 'send', source: input.source });
        });
        const current = read(channel, botId);
        if (!current.config.enabled || (input.source?.connectionRevision !== undefined && input.source.connectionRevision !== current.revision)) throw deliveryFailure('交付来源配置已撤销', 'not_sent');
        if (['api', 'email', 'feishu'].includes(channel)) return send(input);
        const parts = await beforeDelivery(() => channelMessageChunks(input.text)), receipts = [];
        for (let index = 0; index < parts.length; index++) {
          const latest = read(channel, botId);
          if (!latest.config.enabled || latest.revision !== current.revision) throw Object.assign(deliveryFailure('交付期间链接配置已更改', receipts.length ? 'unknown' : 'not_sent'),
            receipts.length ? { receipt: { status: 'unknown', parts: receipts } } : {});
          const source = { ...input.source };
          await beforeDelivery(() => authorizeConnection({ operation: 'send', source }));
          if (index < parts.length - 1) delete source.voiceChannelId;
          try {
            const receipt = await send({ ...input, source, text: parts[index], voiceText: input.text, idempotencyKey: parts.length > 1 ? `${input.idempotencyKey}:${index}` : input.idempotencyKey });
            if (receipt?.status !== 'accepted' || !receipt.messageId) throw deliveryFailure('渠道缺少确定发送回执');
            receipts.push(receipt);
          } catch (error) {
            // A rejected later chunk cannot prove that the entire message was unsent.
            if (receipts.length) throw Object.assign(deliveryFailure('部分正文已发送，剩余发送状态待核实'), { receipt: { status: 'unknown', parts: receipts } });
            throw error;
          }
        }
        const last = receipts.at(-1);
        return { ...last, ...(receipts.length > 1 ? { parts: receipts } : {}) };
      };
      adapters.set(id, { channel, adapter });
      return row.config.enabled ? adapter : undefined;
    });
    const operation = mounted.then(async adapter => {
      if (!closed) await adapter?.start?.();
    }).catch(() => { failures.set(id, '链接启动失败，请核对凭据和服务环境'); ctx.logger?.warn?.(`SuperAgent ${channel} 链接启动失败`); });
    queues.set(id, operation);
    return waitForConnection ? operation : mounted.catch(() => {});
  }
  return {
    get, restart,
    async ready(channel, botId) {
      const id = connectionId(channel, botId);
      if (!queues.has(id) && !closed) await restart(channel, { botId });
      await queues.get(id);
      return closed ? undefined : get(channel, id);
    },
    setCallbacksAvailable(value) { callbacksAvailable = value === true; },
    callbackStatus(channel, botId) {
      const id = connectionId(channel, botId);
      const path = id === channel ? channel : `${channel}/${botId}`;
      return { available: callbacksAvailable, path: `/api/commander/assistant/channels/${path}`, ...(callbacksAvailable ? {} : { reason: '当前载体未提供 HTTP 回调服务，请使用带 Web 服务的主机' }) };
    },
    async start(options) {
      const bots = await store.bots?.list();
      const botIds = new Set(bots?.map(bot => bot.id));
      await Promise.all([
        ...connectionChannels().map(channel => restart(channel, options)),
        ...(store.connections.listSaved?.() || []).filter(row => row.connectionId !== row.channel && botIds.has(row.botId))
          .map(({ channel, botId }) => restart(channel, { ...options, botId })),
      ]);
    },
    async status(channel, botId) {
      const id = connectionId(channel, botId), row = read(channel, botId), adapter = get(channel, id);
      let status;
      try { status = await adapter?.status?.(); } catch { failures.set(id, '链接状态读取失败'); }
      if (channel === 'discord' && adapterOptions.voiceAvailability) {
        const available = await adapterOptions.voiceAvailability();
        if (!available.available?.voiceInput || !available.available?.readAloud) status = { ...status, voice: { ...status?.voice, available: false, reason: '请先在 Voice 中配置可用的语音输入和朗读服务' } };
      }
      const callback = ['feishu', 'whatsapp'].includes(channel) ? this.callbackStatus(channel, botId) : undefined;
      return { enabled: row.config.enabled, configured: false, authentication: 'unverified', events: 'unverified', sending: 'unverified', connection: { state: row.config.enabled ? 'unavailable' : 'disabled' }, ...status, connectionId: id,
        ...(callback ? { callback, ...(channel === 'whatsapp' && !callbacksAvailable && row.config.enabled ? { events: 'unavailable', error: callback.reason, connection: { state: 'unavailable' } } : {}) } : {}),
        ...(failures.has(id) && status?.connection?.state !== 'connected' ? { error: failures.get(id), connection: { state: 'error' } } : {}) };
    },
    async catalog(botId) { return { channels: await Promise.all(connectionChannels(botId).map(async channel => ({ ...channelDefinition(channel), status: await this.status(channel, botId) }))) }; },
    stop() { for (const { adapter } of adapters.values()) adapter.stop?.(); },
    async dispose() { closed = true; this.stop(); await Promise.allSettled(queues.values()); await Promise.allSettled([...adapters.values()].map(({ adapter }) => adapter.dispose?.())); adapters.clear(); },
  };
}

/** Platform adapters verify signatures at their assigned callback URL. */
export function mountChannelCallbacks(ctx, runtime) {
  let mounted = false;
  const mount = child => {
    const server = child.get ? child.get('webServer') : child.webServer;
    if (!server?.register) return;
    for (const channel of ['feishu', 'whatsapp']) {
      const path = `/api/commander/assistant/channels/${channel}`;
      const methods = channel === 'feishu' ? ['POST'] : ['POST', 'GET'];
      const resolveId = pathname => {
        if (pathname === path) return channel;
        const botId = pathname.startsWith(path + '/') ? pathname.slice(path.length + 1) : '';
        if (!/^[\w-]+$/.test(botId)) return;
        const id = connectionId(channel, botId);
        return id === channel ? undefined : id;
      };
      child.effect(() => server.register({ kind: 'prefix', path,
        auth: ({ url, transport, method }) => transport === 'http' && methods.includes(method) && resolveId(url.pathname) ? 'anonymous' : 'deny',
        async handler(req, res) {
          try {
            const id = resolveId(new URL(req.url, 'http://localhost').pathname);
            if (!id) { res.writeHead(404); res.end(); return; }
            if (!methods.includes(req.method)) { res.writeHead(405); res.end(); return; }
            const adapter = runtime.get(channel, id);
            if (!adapter?.handle) { res.writeHead(id === channel ? 503 : 404); res.end(); return; }
            const chunks = []; let size = 0;
            for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) { res.writeHead(413); res.end(); return; } chunks.push(chunk); }
            const request = new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}) });
            const response = await adapter.handle(request);
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(Buffer.from(await response.arrayBuffer()));
          } catch { if (!res.headersSent) res.writeHead(400); res.end('渠道回调失败'); }
        },
      }));
    }
    runtime.setCallbacksAvailable(true);
    mounted = true;
    child.effect(() => () => runtime.setCallbacksAvailable(false));
  };
  // Cordis owns late service availability and removes routes when the carrier stops.
  if (ctx.inject) ctx.inject(['webServer'], mount);
  else mount(ctx);
  return mounted;
}
