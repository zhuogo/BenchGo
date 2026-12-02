import { createHash } from 'node:crypto';
import { taskExecutionBlocked } from './task-lifecycle.mjs';

const identity = ({ host, port, username, fingerprint }) => createHash('sha256')
  .update(JSON.stringify([host, port, username, fingerprint])).digest('hex');
const beforeDispatch = message => Object.assign(new Error(message), { code: 'ABORTED_BEFORE_DISPATCH' });

export async function resolveWorkerSshTarget(ctx, deviceId, signal) {
  signal?.throwIfAborted();
  const link = ctx.get('benchgoLink');
  if (!link?.sshTarget || !link.sshCommand) throw new Error('当前工作台的 SSH 运维服务不可用');
  const target = await link.sshTarget({ deviceId, signal });
  signal?.throwIfAborted();
  if (typeof target?.revision !== 'string' || !target.revision) throw new Error('服务器 SSH 登记信息不完整，请在设备中心核对');
  return { link, revision: target.revision, binding: { deviceId, identity: identity(target) } };
}

export function workerServerSshTool({ ctx, database, assignment, task, run, signal }) {
  const bound = task.mandate.ssh;
  if (!bound) return;
  const assertCurrent = active => {
    active.throwIfAborted();
    const current = database.getTask(task.id);
    const claimed = database.getAssignment(assignment.id);
    const execution = database.runs(assignment.id).find(row => row.id === run.id);
    if (!current || taskExecutionBlocked(current) || current.mandate.ssh?.deviceId !== bound.deviceId
      || current.mandate.ssh?.identity !== bound.identity || claimed?.state !== 'claimed'
      || claimed.owner !== assignment.owner || claimed.fence !== assignment.fence || claimed.leaseUntil <= Date.now()
      || execution?.fence !== run.fence || execution?.sessionId !== run.sessionId)
      throw beforeDispatch('当前工单的 SSH 运维授权已失效');
  };
  return {
    name: 'assistant_server_ssh',
    description: 'Run an SSH command on the registered server bound to this Task. Use this for diagnosis, maintenance and verification on that server, including when its workbench is offline. Check remote state before retrying an uncertain command.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['command'],
      properties: { command: { type: 'string', minLength: 1, maxLength: 16384 } },
    },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, { signal: caller } = {}) {
      if (Object.keys(args ?? {}).some(key => key !== 'command') || typeof args?.command !== 'string'
        || !args.command.trim() || args.command.length > 16384 || args.command.includes('\0'))
        throw beforeDispatch('请仅提供对当前工单服务器执行的有效 SSH 命令');
      const active = AbortSignal.any([signal, caller].filter(Boolean));
      assertCurrent(active);
      const { link, revision, binding } = await resolveWorkerSshTarget(ctx, bound.deviceId, active);
      if (binding.identity !== bound.identity) throw beforeDispatch('服务器 SSH 身份已变化，请核对登记后重新委派');
      assertCurrent(active);
      return link.sshCommand({ deviceId: bound.deviceId, command: args.command, expectedRevision: revision, signal: active });
    },
  };
}
