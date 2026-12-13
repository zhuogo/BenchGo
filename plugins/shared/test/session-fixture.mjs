import { Context } from '../../../deepseek-harness/vendor/cordis/lib/index.js';
import { MemorySessionDataService } from '../../../deepseek-harness/packages/test-support/agent-loop-testkit/lib/index.js';
import { randomUUID } from 'node:crypto';
import { buildSessionHeader, checkSessionLog } from '../../../deepseek-harness/packages/core/session/lib/index.js';
import { ArraySessionData } from '../../../deepseek-harness/packages/core/session-data/lib/index.js';
import { Session } from '../../../deepseek-harness/packages/core/session-store/lib/index.js';

export { default as SessionDataProvider } from '../../../deepseek-harness/packages/session/session-data-persisted/lib/index.js';

export function memorySessionData(id = randomUUID(), { service = new MemorySessionDataService(new Context()), seed, meta, header = buildSessionHeader(id, meta) } = {}) {
  return new ArraySessionData(checkSessionLog(id, header, seed, 0, 'snapshot'), service);
}

export function detachedSession(id, options) {
  return Session.fromData(memorySessionData(id, options), { mode: 'create' });
}

export function enterSession(ctx, id, options) {
  const session = ctx.sessions.prepare(memorySessionData(id, { ...options, service: ctx.sessionData }), { mode: 'create' });
  const detach = ctx.sessions.enter(session);
  ctx.effect(() => detach, 'session fixture');
  ctx.sessions.announce(session);
  return session;
}
