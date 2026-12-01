import { randomUUID } from 'node:crypto';
import { authorizeAssessment } from './assessment-policy.mjs';
import { sendSourceDelivery, deliveryLease } from './source-delivery.mjs';
import { channelSourceAllowed } from './channel-policy.mjs';
import { isDeepStrictEqual } from 'node:util';

/** Durable human-facing answers share channel transports, never invent Tasks. */
export function createDirectReplyDelivery({ database, readPolicy, getAdapter, signal, onDelivered }) {
  const owner = `direct-reply:${randomUUID()}`;
  let running;
  async function cycle() {
    if (signal.aborted) return;
    for (const row of database.claimDirectReplies({ owner, limit: 1, leaseMs: 60000 })) {
      if (signal.aborted) return;
      const lease = deliveryLease(() => database.renewDirectReply(row.id, { owner }));
      try {
      let policy;
      try { policy = await readPolicy(row.threadId); }
      catch {
        database.finishDirectReply(row.id, { owner, error: '当前权限暂不可核实', retryMs: 30000 });
        continue;
      }
      const trigger = database.getTrigger(row.triggerId);
      const routerReply = row.kind === 'router';
      const ownerReply = row.kind === 'owner';
      const target = ownerReply || routerReply ? row.source : trigger?.source;
      const connection = policy.connections?.[target?.channel];
      const currentRouterReply = !routerReply || database.routerReplyCurrent(row);
      const permission = routerReply ? { allowed: currentRouterReply
        && channelSourceAllowed(target.channel === 'feishu' ? policy.connection : connection?.config, target, connection) } : ownerReply ? { allowed: trigger?.actor.id === 'desktop-owner' && trigger.actor.kind === 'human'
        && trigger.source.channel === 'desktop' && trigger.source.kind === 'channel-owner-reply' && trigger.content === row.text
        && isDeepStrictEqual(trigger.source.deliveryTarget, target)
        && channelSourceAllowed(target.channel === 'feishu' ? policy.connection : connection?.config, target, connection) }
        : trigger && authorizeAssessment({ policy, candidate: { gate: row.gate }, trigger, decision: { outcome: row.kind } });
      if (!trigger || trigger.threadId !== row.threadId || !permission?.allowed) {
        database.finishDirectReply(row.id, { owner, suppressed: true,
          error: routerReply && row.gate.relatedSignals && !currentRouterReply ? 'router-result-batch-superseded' : '来源或授权已变更' });
        continue;
      }
      const adapter = getAdapter(target.channel);
      if (!adapter?.send) {
        database.finishDirectReply(row.id, { owner, error: '来源交付服务不可用', retryMs: 30000 });
        continue;
      }
      if (signal.aborted) return;
      lease.check();
      const sendTarget = database.directReplyWindowTarget(row, target);
      const canRefreshWindow = !ownerReply && trigger.actor.kind === 'human' &&
        target.connectionId && Number.isSafeInteger(target.connectionRevision) &&
        (target.accountId || target.appId) && target.messageId === trigger.source.messageId;
      await sendSourceDelivery({ send: () => adapter.send({ source: sendTarget, text: row.text, idempotencyKey: `direct-reply:${row.id}`,
        ...(routerReply && target.channel === 'feishu' && { format: 'markdown' }) }),
        finish: options => database.finishDirectReply(row.id, { owner, ...options }), onDelivered, waitForReplyWindow: Boolean(canRefreshWindow) });
      } finally { lease.stop(); }
    }
  }
  return { tick: () => running ||= cycle().finally(() => { running = undefined; }), stop: () => running };
}
