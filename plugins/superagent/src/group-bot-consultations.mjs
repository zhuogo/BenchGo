import { createHash } from 'node:crypto';

const terminal = new Set(['processed', 'failed', 'cancelled']);
const failure = (message, code, status = 400) => Object.assign(new Error(message), { code, status });
const validText = value => typeof value === 'string' && value.trim().length > 0;
const requestId = (binding, row) => `group-bot-consultation:${createHash('sha256').update(JSON.stringify([
  binding.groupId, binding.hostId, binding.generation, row.originSessionId, row.originMessageId, row.targetBotId, row.question,
])).digest('hex')}`;

export function createGroupBotConsultations({ scope, getState, updateState, listBots, enqueueIncoming, publish, isOriginCurrent, signal, now }) {
  const flights = new Map();
  const findHost = (group, id) => group?.devices.find(row => row.id === id);
  const localBinding = group => ({ groupId: group.groupId, hostId: group.localId, generation: findHost(group, group.localId)?.generation });
  const records = state => state.groupBotConsultations ?? [];
  const update = (id, patch) => updateState(state => ({ groupBotConsultations: records(state).map(row => row.id === id ? { ...row, ...patch } : row) }));

  async function process(row) {
    signal.throwIfAborted();
    if (!await isOriginCurrent(row)) { await update(row.id, { delivered: true }); return; }
    const group = scope(), peer = findHost(group, row.targetHostId);
    if (group === undefined) return;
    const sameGroup = group?.groupId === row.binding.groupId && localBinding(group).generation === row.binding.generation;
    if (!sameGroup || !peer?.call || peer.generation !== row.targetGeneration) {
      await publish(row, { error: '咨询 BOT 的所属设备已退出设备组' });
      signal.throwIfAborted();
      await update(row.id, { delivered: true });
      return;
    }
    let result;
    try {
      if (row.accepted) result = await peer.read({ op: 'consultationResult', id: row.id }, signal);
      else {
        const { id, question, originBotId, originName, originThreadId, originSessionId, originMessageId, targetBotId } = row;
        result = await peer.call({ op: 'consult', consultation: {
          id, question, originBotId, originName, originThreadId, originSessionId, originMessageId, targetBotId,
        } }, signal);
      }
    } catch (error) {
      if (!['BOT_NOT_FOUND', 'BOT_CONSULTATION_NOT_FOUND'].includes(error.code)) throw error;
      result = { requestId: row.id, status: 'failed', error: error.message };
    }
    group.assertCurrent();
    signal.throwIfAborted();
    if (result?.requestId !== row.id) throw failure('咨询回执身份不一致', 'BOT_CONSULTATION_RECEIPT_INVALID', 502);
    if (terminal.has(result.status)) {
      await publish(validText(result.authorName) ? { ...row, targetName: result.authorName } : row, result);
      signal.throwIfAborted();
      await update(row.id, { accepted: true, delivered: true });
    } else if (!row.accepted) await update(row.id, { accepted: true });
  }

  function schedule(row) {
    if (flights.has(row.id)) return flights.get(row.id);
    const task = process(row).finally(() => flights.delete(row.id));
    flights.set(row.id, task);
    return task;
  }

  async function enqueue(consultation, target) {
    const group = scope(), peer = findHost(group, target.hostId);
    if (!group || !peer?.call || target.hostGeneration !== peer.generation)
      throw failure('咨询 BOT 的所属设备已变更，请重新读取目录', 'BOT_HOST_UNAVAILABLE', 409);
    const binding = localBinding(group);
    const id = requestId(binding, consultation);
    const record = { ...consultation, id, binding, targetHostId: target.hostId, targetGeneration: target.hostGeneration,
      createdAt: new Date(now()).toISOString() };
    const state = await updateState(state => records(state).some(row => row.id === id) ? {} : { groupBotConsultations: [...records(state), record] });
    const saved = records(state).find(row => row.id === id);
    if (!saved.delivered) void schedule(saved).catch(() => {});
    return { requestId: id, bot: target, status: saved.delivered ? 'completed' : target.online === false ? 'waiting-for-device' : 'queued' };
  }

  async function receive(query, origin) {
    if (![origin?.groupId, origin?.hostId, origin?.generation].every(validText))
      throw failure('无法核验咨询来源设备', 'INVALID_BOT_CONSULTATION', 403);
    const prior = async id => (await getState()).requests?.find(row => row.requestId === id
      && row.botConsultation?.originHost?.hostId === origin.hostId && row.botConsultation.originHost.generation === origin.generation
      && row.botConsultation.originHost.groupId === origin.groupId);
    const receipt = row => ({ requestId: row.requestId, status: row.consultationResult ? row.status : 'queued',
      authorName: row.botConsultation.targetName, ...row.consultationResult });
    if (query.op === 'consultationResult') {
      const row = await prior(query.id);
      if (!row) throw failure('目标设备找不到此咨询回执', 'BOT_CONSULTATION_NOT_FOUND', 404);
      return receipt(row);
    }
    const item = query.consultation;
    if (!item || ![item.question, item.originBotId, item.originName, item.originThreadId, item.originSessionId, item.originMessageId, item.targetBotId].every(validText)
      || requestId(origin, item) !== item.id) throw failure('BOT 咨询来源或标识无效', 'INVALID_BOT_CONSULTATION');
    const previous = await prior(item.id);
    if (previous) return receipt(previous);
    const target = (await listBots()).find(row => row.id === item.targetBotId);
    if (!target) throw failure('所属设备上找不到被咨询的 BOT', 'BOT_NOT_FOUND', 404);
    await enqueueIncoming({ ...item, originHost: origin, targetThreadId: target.threadId, targetName: target.name });
    return { requestId: item.id, status: 'queued' };
  }

  return { enqueue, receive,
    async retry() {
      if (signal.aborted) return;
      await Promise.allSettled(records(await getState()).filter(row => !row.delivered).map(schedule));
    },
    async dispose() { await Promise.allSettled(flights.values()); },
  };
}
