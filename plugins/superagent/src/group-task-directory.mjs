const pageSize = 100;

function taskSummary(task) {
  return {
    id: task.id,
    title: task.taskMeta?.title || task.title,
    status: task.status,
    archived: Boolean(task.archived || task.taskMeta?.archived),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    targetDeviceId: task.mandate?.execution?.hostId,
  };
}

/** The device that accepted a task serves its own records. */
export function readGroupTasks({ database, taskManagement, readTask, readConversation }, input = {}) {
  if (input.taskId !== undefined) {
    const task = readTask(input.taskId);
    if (!task || task.taskMeta?.deleted) {
      throw Object.assign(new Error('原工单不存在'), { code: 'TASK_NOT_FOUND', status: 404 });
    }
    return input.conversation === true ? readConversation(task, input.cursor) : { task };
  }
  const { offset = 0 } = input;
  const rows = database.listTasks({ limit: pageSize + 1, offset });
  const tasks = taskManagement.project('task', rows.slice(0, pageSize))
    .filter(task => !task.taskMeta?.deleted)
    .map(taskSummary);
  return { tasks, nextOffset: rows.length > pageSize ? offset + pageSize : null };
}

/** Cache only summaries for the current group and its current member generations. */
export function createGroupTaskDirectory() {
  const summaries = new Map();
  let readVersion = 0;
  const cacheKey = (group, member) => JSON.stringify([group.groupId, member.id, member.generation]);
  const read = async (scope, hostId, query, signal) => {
    const member = scope?.devices.find(device => device.id === hostId && device.read);
    if (!member || typeof query.taskId !== 'string' || !query.taskId) {
      throw Object.assign(new Error('找不到工单的所属设备'), { code: 'TASK_HOST_UNAVAILABLE', status: 404 });
    }
    scope.assertCurrent();
    const result = await member.read(query, signal);
    signal?.throwIfAborted();
    scope.assertCurrent();
    return { member, result };
  };
  return {
    async list(scope, signal) {
      const peers = scope?.devices.filter(member => member.read) || [];
      const keys = new Set(peers.map(member => cacheKey(scope, member)));
      for (const key of summaries.keys()) {
        if (!keys.has(key)) summaries.delete(key);
      }
      const version = ++readVersion;
      const hosts = await Promise.all(peers.map(async member => {
        const key = cacheKey(scope, member);
        const host = { id: member.id, name: member.name };
        try {
          const tasks = new Map();
          for (let offset = 0; offset !== null;) {
            const page = await member.read({ offset }, signal);
            signal?.throwIfAborted();
            if (!Array.isArray(page?.tasks) || page.tasks.some(task => typeof task?.id !== 'string')
              || (page.nextOffset !== null && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset))) {
              throw new Error('设备返回的工单目录无效');
            }
            for (const task of page.tasks) {
              const targetDeviceName = scope.devices.find(device => device.id === task.targetDeviceId)?.name;
              tasks.set(task.id, { ...task, targetDeviceName });
            }
            offset = page.nextOffset;
          }
          scope.assertCurrent();
          const cached = { tasks: [...tasks.values()], observedAt: new Date().toISOString(), version };
          if ((summaries.get(key)?.version ?? 0) < version) summaries.set(key, cached);
          return { ...host, tasks: cached.tasks, observedAt: cached.observedAt };
        } catch (error) {
          signal?.throwIfAborted();
          scope.assertCurrent();
          const cached = summaries.get(key);
          return { ...host, tasks: cached?.tasks || [], observedAt: cached?.observedAt,
            error: { code: error.code, message: error.message || '工单宿主暂不可达' } };
        }
      }));
      signal?.throwIfAborted();
      scope?.assertCurrent();
      return { hosts };
    },
    async detail(scope, { hostId, taskId }, signal) {
      const { member, result: { task } } = await read(scope, hostId, { taskId }, signal);
      if (task?.id !== taskId) throw new Error('设备返回的工单身份不一致');
      const execution = task.executionSession;
      if (execution?.available && !execution.remote) {
        return { task: { ...task, executionSession: { ...execution, remote: true, promptable: false,
          deviceName: member.name, hostId: member.id, groupHostGeneration: member.generation } } };
      }
      return { task };
    },
    async conversation(scope, { hostId, taskId, cursor }, signal) {
      const { result } = await read(scope, hostId, { taskId, conversation: true, cursor }, signal);
      if (result?.taskId !== taskId || !Array.isArray(result.events)) throw new Error('设备返回的原对话无效');
      return result;
    },
  };
}
