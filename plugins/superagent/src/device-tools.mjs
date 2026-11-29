import { createHash } from 'node:crypto';
import { currentHumanInstruction } from './desktop-delegation-service.mjs';
import { readRemoteExecutionCatalog } from './execution-catalog.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const linkService = ctx => {
  const service = ctx.get?.('benchgoLink');
  if (!service) throw Object.assign(new Error('Link 服务不可用'), { code: 'LINK_UNAVAILABLE' });
  return service;
};

/** Product directory and finite device management; no peer Task lifecycle. */
export function createDeviceTools({ ctx }) {
  return {
    devices: options => linkService(ctx).devices(options),
    resources: input => linkService(ctx).resources(input),
    executionCatalog: (deviceId, signal) => readRemoteExecutionCatalog(ctx, deviceId, signal),
    async workspace(input, { signal, authorize }) {
      const { deviceId, ...operation } = input;
      const link = linkService(ctx);
      const { hostId, authorizationId } = await link.resolveDeviceIdentity({ deviceId, signal });
      authorize();
      try {
        return await link.callDevice({ deviceId, expectedHostId: hostId, expectedAuthorizationId: authorizationId,
          input: { action: 'workspaceAction', ...operation }, signal });
      } catch (error) {
        if (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' || error.statusCode === 504) {
          throw Object.assign(new Error('目标设备未返回工作区操作回执，请先查询目标项目目录核实结果'), { code: 'WORKSPACE_RESULT_UNKNOWN', cause: error });
        }
        throw error;
      }
    },
    async action(input, exec, { ownerAgent, threadId = 'main' } = {}) {
      if (!ownerAgent || exec.agent !== ownerAgent) throw new Error('只有当前总助手可管理设备');
      const message = currentHumanInstruction(ctx, ownerAgent)?.message;
      const instruction = (message?.content || []).filter(row => row.type === 'text').map(row => row.text || '').join('\n');
      if (!message?.id || !instruction.trim()) throw new Error('设备操作缺少当前真实用户指令');
      const source = { sessionId: ownerAgent.id, messageId: message.id, threadId, instruction };
      const requestId = digest([source, input]);
      if (['settings-read', 'settings-apply', 'operation', 'status'].includes(input.operation)) {
        if (!input.deviceId || input.deviceId === 'local') throw new Error('本机配置请使用 assistant_settings；远端配置需要明确目标设备');
        const { operation, expected, ops, operationId, lookupRequestId } = input;
        const value = { action: 'management', operation, expected, ops, operationId, requestId: operation === 'operation' ? lookupRequestId : requestId,
          ...(['settings-read', 'settings-apply'].includes(operation) ? { namespace: 'benchgo-link-relay' } : {}) };
        try { return await linkService(ctx).callDevice({ deviceId: input.deviceId, input: value, signal: exec.signal }); }
        catch (error) {
          if (operation === 'settings-apply' && !error.statusCode) return { state: 'unknown', requestId, error: { code: error.code, message: error.message } };
          throw error;
        }
      }
      return linkService(ctx).deviceAction({ ...input, requestId, source, signal: exec.signal });
    },
  };
}
