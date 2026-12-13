import { SUPERAGENT_ROLE_PROFILE } from './session-role-assembly.mjs';

const remotePlacement = (database, task, assignment) => (assignment && database.remoteExecution?.(assignment.id))
  || assignment?.remoteExecution || task.mandate?.execution || null;

function remoteSessionProjection(database, task, assignment, run) {
  const location = remotePlacement(database, task, assignment);
  if (!location) return null;
  const target = task.mandate?.execution || {};
  const sessionId = location.sessionId || null;
  const identity = { deviceId: location.deviceId || target.deviceId, hostId: location.hostId || target.hostId,
    authorizationId: location.authorizationId || target.authorizationId };
  const ownerHostId = task.ownerHostId || database.ownerHostId?.();
  const harness = target.config?.harness;
  const detachedStop = assignment?.remoteStopDetached ? database.remoteControlCommand?.(assignment.id) : null;
  const pendingStop = detachedStop && detachedStop.receipt?.phase !== 'cancelled';
  const phase = pendingStop ? 'verifying' : location.phase || 'prepared';
  const statusReason = pendingStop ? (detachedStop.state === 'pending' ? '发起设备已停止，等待向执行设备投递停止命令'
    : detachedStop.receipt?.phase || detachedStop.receipt?.inactive ? '发起设备已停止，目标执行已结束' : '停止命令已送达，等待执行设备确认退出')
    : location.observed?.error?.message || (location.available === false
    ? `${location.observedAt ? '回执待同步' : '等待连接执行设备'}${location.connectionError ? `：${location.connectionError}` : ''}`
    : ({ prepared: '原工单已保存，等待派发', submitted: '执行设备已收件，等待 Worker 启动', running: 'Worker 已启动',
      verifying: '正在核对执行回执', waiting: '等待原工单处理请求', paused: 'Worker 已暂停', completed: '执行已完成', failed: '执行失败',
      cancelled: '执行已停止', uncertain: location.observed?.reason || '执行结果待核实' })[phase]);
  return { available: !!(location.sessionOwned && sessionId && location.executionId && ownerHostId && identity.deviceId && identity.hostId && identity.authorizationId), remote: true,
    taskId: task.id, title: task.title || task.target, ownerHostId,
    ...identity, deviceName: target.deviceName || target.name || identity.deviceId,
    executionId: location.executionId || null, sessionId, assignmentId: assignment?.id, runId: location.runId || run?.id,
    status: task.status, phase, observedAt: location.observedAt || null,
    observed: location.available === true && !!location.observedAt, code: location.observed?.error?.code || location.code,
    reason: statusReason,
    ...(['codex', 'claude'].includes(harness) ? { nativeWorker: true, harness } : {}),
    placement: task.mandate?.project ? 'project' : 'ungrouped', promptable: false };
}

/** Product entry ownership includes previous Router sessions, never Worker runs. */
export function privateRouterSessionIds(state) {
  const threads = state.threads || [];
  const channels = new Set(threads.filter(thread => thread.sourceKey || thread.source?.channel && thread.source.channel !== 'desktop').map(thread => thread.id));
  return [...new Set([state.mainSessionId,
    ...threads.filter(thread => !channels.has(thread.id)).map(thread => thread.sessionId),
    ...Object.entries(state.sessionLineage || {}).filter(([threadId]) => !channels.has(threadId)).flatMap(([, ids]) => ids),
  ].filter(id => typeof id === 'string' && id))];
}

/** Router surfaces stay private; execution ownership never hides official sessions.
 * Only official subagents inherit execution ownership. Ordinary forks stay native. */
function routerOwnership(state, database) {
  const owned = new Set([state.mainSessionId, ...(state.threads || []).map(thread => thread.sessionId),
    ...Object.values(state.sessionLineage || {}).flat()].filter(id => typeof id === 'string' && id));
  const roles = new Map(database.listSessionRoles().map(role => [role.sessionId, role]));
  for (const id of roles.keys()) if (typeof id === 'string' && id) owned.add(id);
  const privateSessionIds = [...owned].filter(id => !roles.has(id) || roles.get(id).role === 'router');
  return { owned, roles, privateSessionIds };
}

export function sidebarPrivateSessionIds(state, database) {
  return routerOwnership(state, database).privateSessionIds;
}

export function superagentSessionInventory({ state, database, records = [], taskId }) {
  const { owned, roles, privateSessionIds } = routerOwnership(state, database);
  const executions = new Map(), remoteSessions = [];
  const add = id => { if (typeof id === 'string' && id) owned.add(id); };
  const headers = new Map(records.map(row => [row.header.id, row.header]));
  const projections = new Map(database.executionProjections().map(row => [row.sessionId, row]));
  for (const id of projections.keys()) add(id);
  for (let offset = 0; ; offset += 100) {
    const tasks = taskId === undefined ? database.listTasks({ limit: 100, offset }) : [database.getTask(taskId)].filter(Boolean);
    for (const task of tasks) for (const assignment of database.assignments(task.id)) {
      const runs = database.runs(assignment.id);
      if (remotePlacement(database, task, assignment)) {
        const run = runs.findLast(item => item.fence === assignment.fence) || runs.at(-1);
        const entry = remoteSessionProjection(database, task, assignment, run);
        if (entry.sessionId) remoteSessions.push({ ...entry, role: 'worker', parentSessionId: null, runState: run?.state });
        continue;
      }
      for (const run of runs) {
        add(run.sessionId);
        const role = roles.get(run.sessionId);
        if (!role || role.role === 'worker' && role.taskId === task.id && role.assignmentId === assignment.id && role.runId === run.id)
          executions.set(run.sessionId, { task, assignment, run, role: 'worker', parentSessionId: null });
      }
    }
    if (tasks.length < 100) break;
  }
  const children = new Map();
  for (const header of headers.values()) {
    if (header.origin !== 'subagent' || !header.parentSession) continue;
    const siblings = children.get(header.parentSession) || [];
    siblings.push(header); children.set(header.parentSession, siblings);
  }
  const privateQueue = [...owned];
  for (let index = 0; index < privateQueue.length; index++) for (const header of children.get(privateQueue[index]) || []) {
    if (!owned.has(header.id)) { owned.add(header.id); privateQueue.push(header.id); }
  }
  // Separate traversal: historical role rows may list a child before its parent.
  const executionQueue = [...executions.keys()];
  for (let index = 0; index < executionQueue.length; index++) for (const header of children.get(executionQueue[index]) || []) {
    const parent = executions.get(header.parentSession), role = roles.get(header.id);
    if (executions.has(header.id)) continue;
    if (role && (role.role !== 'child-worker' || role.parentSessionId !== header.parentSession
      || role.runId !== parent.run.id || role.taskId !== parent.task.id || role.assignmentId !== parent.assignment.id)) continue;
    const projection = projections.get(header.id);
    if (projection && (projection.parentSessionId !== header.parentSession || projection.runId !== parent.run.id
      || projection.taskId !== parent.task.id || projection.assignmentId !== parent.assignment.id)) continue;
    executions.set(header.id, { ...parent, role: 'child-worker', parentSessionId: header.parentSession });
    executionQueue.push(header.id);
  }
  const sessions = [];
  for (const [sessionId, { task, assignment, run, role, parentSessionId }] of executions) {
    if (!headers.has(sessionId)) continue;
    // Input admission belongs to the original official session, including cold runs.
    const promptable = true;
    sessions.push({ available: true, sessionId, taskId: task.id, title: task.title || task.target,
      assignmentId: assignment.id, runId: run.id, role, parentSessionId, status: task.status, runState: run.state,
      placement: task.mandate?.project ? 'project' : 'ungrouped', promptable });
  }
  return { privateSessionIds, ownedSessionIds: [...owned], sessions: [...sessions, ...remoteSessions] };
}

/** Cold owned sessions stay owned even before their first assembly audit. */
export async function readSessionOwnership({ store, sessionId, readHeader, signal }) {
  signal?.throwIfAborted();
  if (typeof sessionId !== 'string' || !sessionId) return { role: null };
  const database = store.orchestration, saved = database.getSessionRole(sessionId);
  if (saved) return { role: saved };
  const state = await store.getState();
  signal?.throwIfAborted();
  const threadOf = id => state.mainSessionId === id ? 'main' : state.threads?.find(row => row.sessionId === id)?.id
    ?? Object.entries(state.sessionLineage || {}).find(([, ids]) => ids.includes(id))?.[0];
  const pending = identity => ({ sessionId, ...identity, expected: { ...SUPERAGENT_ROLE_PROFILE }, actual: null,
    status: 'pending', reason: { code: 'ROLE_NOT_VERIFIED', message: '自有会话尚未核验实际角色装配' }, updatedAt: null });
  const blocked = (identity, message) => ({ ...pending(identity), status: 'blocked',
    reason: { code: 'OWNED_SESSION_UNAVAILABLE', message } });
  const thread = threadOf(sessionId);
  if (thread) return { role: pending({ role: 'router', threadId: thread }) };
  const chain = [];
  const visited = new Set();
  let cacheable = false;
  for (let id = sessionId; !visited.has(id);) {
    signal?.throwIfAborted();
    visited.add(id);
    const role = id === sessionId ? saved : database.getSessionRole(id);
    const run = findExecutionSessionOwner(database, id);
    const router = role?.role === 'router' || Boolean(threadOf(id));
    const worker = run && (!role || role.role === 'worker' && sameExecution(role, run)) ? run : null;
    const projection = worker ? null : database.getExecutionProjection(id);
    const header = router || worker ? undefined : await readHeader(id, signal);
    signal?.throwIfAborted();
    if (header && header.id !== id) throw new Error('会话头与请求的会话不匹配');
    const parentSessionId = header?.origin === 'subagent' ? header.parentSession : undefined;
    // Local managed roots reserve a new ID before creating the official session.
    // An existing independent session cannot later become a managed root.
    if (id === sessionId && header?.id === sessionId && header.origin !== 'subagent') cacheable = true;
    chain.push({ role, run, worker, projection, router, parentSessionId });
    if (!parentSessionId) break;
    id = parentSessionId;
  }
  let execution = null;
  for (const { role, worker, projection, parentSessionId } of chain.toReversed()) {
    if (worker) {
      execution = { ...worker, role: 'worker' };
    } else if (execution && parentSessionId &&
      (!role || role.role === 'child-worker' && role.parentSessionId === parentSessionId && sameExecution(role, execution)) &&
      (!projection || projection.parentSessionId === parentSessionId && sameExecution(projection, execution))) {
      execution = { ...execution, role: 'child-worker', parentSessionId };
    } else {
      execution = null;
    }
  }
  if (execution) {
    const { role, parentSessionId, task, assignment, run } = execution;
    const identity = { role, taskId: task.id, assignmentId: assignment.id, runId: run.id,
      ...(parentSessionId ? { parentSessionId } : {}) };
    const result = pending(identity);
    if (role === 'child-worker') Object.assign(result, { expected: null, actual: null, status: 'ready', reason: null });
    return { role: result };
  }
  const { projection, parentSessionId } = chain[0];
  if (projection) {
    const root = findExecutionSessionOwner(database, projection.rootSessionId);
    const rootRole = root && database.getSessionRole(projection.rootSessionId);
    if (root && sameExecution(projection, root) && (!rootRole || rootRole.role === 'worker' && sameExecution(rootRole, root)))
      return { role: blocked({ role: sessionId === root.run.sessionId ? 'worker' : 'child-worker', taskId: root.task.id,
        assignmentId: root.assignment.id, runId: root.run.id, ...(projection.parentSessionId ? { parentSessionId: projection.parentSessionId } : {}) },
      '该历史执行会话缺少可核验的原生会话目录记录，请从所属任务查看执行记录。') };
  }
  if (chain.slice(1).some(entry => entry.router)) return { role: { sessionId, role: 'child-worker',
    parentSessionId, expected: null, actual: null, status: 'ready', reason: null } };
  if (!chain.some(entry => entry.role || entry.run || entry.projection)) {
    const current = database.getSessionRole(sessionId);
    return current ? { role: current } : { role: null, cacheable };
  }
  return { role: blocked({ role: 'child-worker' }, '该 SuperAgent 历史会话归属尚无法完整核验，请从 SuperAgent 查看原任务。') };
}

function sameExecution(record, { task, assignment, run }) {
  return record.taskId === task.id && record.assignmentId === assignment.id && record.runId === run.id;
}

/** Resolve only persisted Task/Assignment/Run ownership, never UI input. */
export function findExecutionSessionOwner(database, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  for (const run of database.runsForSession(sessionId)) {
    const assignment = database.getAssignment(run.assignmentId);
    const task = assignment && database.getTask(assignment.taskId);
    if (task && !remotePlacement(database, task, assignment)) return { task, assignment, run };
  }
  return null;
}

export function executionSessionProjection(database, taskId) {
  const task = database.getTask(taskId);
  if (!task) return null;
  const assignments = database.assignments(taskId);
  const latest = assignments.at(-1);
  if (!latest && task.mandate?.execution) return remoteSessionProjection(database, task);
  if (latest && remotePlacement(database, task, latest)) {
    const runs = database.runs(latest.id);
    return remoteSessionProjection(database, task, latest, runs.findLast(run => run.fence === latest.fence) || runs.at(-1));
  }
  const runs = assignments.flatMap(assignment => database.runs(assignment.id).map(run => ({ assignment, run })));
  const current = runs.findLast(({ assignment, run }) => run.fence === assignment.fence) || runs.at(-1);
  if (!current) return { available: false, reason: 'execution-session-unavailable' };
  const model = database.getWorkerExecutionState?.(current.run.id)?.models?.[0];
  const nativeWorker = ['codex', 'claude'].includes(model?.harness);
  return { available: true, taskId, title: task.title || task.target, sessionId: current.run.sessionId,
    assignmentId: current.assignment.id, runId: current.run.id, status: task.status,
    ...(nativeWorker ? { nativeWorker: true, harness: model.harness, promptable: false } : {}),
    placement: task.mandate?.project ? 'project' : 'ungrouped' };
}

export async function readNativeWorkerSession({ ctx, database, taskId, sessionId, after = 0, signal }) {
  const remote = database.remoteExecutionBySession?.(sessionId);
  if (remote) {
    const task = database.getTask(taskId), target = task?.mandate?.execution;
    const assignment = database.getAssignment(remote.assignmentId);
    if (assignment?.taskId !== taskId || !['codex', 'claude'].includes(target?.config?.harness)) throw new Error('无法定位任务的外部执行记录');
    const link = ctx.get?.('benchgoLink');
    if (!link?.callDevice) throw new Error('跨设备连接不可用');
    const reply = await link.callDevice({ deviceId: remote.deviceId, expectedHostId: remote.hostId, expectedAuthorizationId: remote.authorizationId,
      input: { action: 'execution', version: target.protocolVersion, operation: 'get', executionId: remote.executionId, after, limit: 100 }, signal });
    const { execution, events, cursor } = reply;
    if (reply.version !== target.protocolVersion || execution?.executionId !== remote.executionId || execution.sessionId !== sessionId
      || execution.identity?.taskId !== taskId || execution.identity.ownerHostId !== task.ownerHostId
      || execution.identity.assignmentId !== remote.assignmentId || execution.identity.runId !== remote.runId || execution.identity.fence !== remote.fence)
      throw new Error('目标执行记录身份不匹配');
    return { status: execution.phase === 'accepted' ? 'connecting' : execution.phase, cursor, summary: execution.evidence?.summary,
      events: events.filter(event => event.kind === 'progress' && typeof event.data?.text === 'string')
        .map(event => ({ seq: event.seq, text: event.data.text.slice(-12_000) })) };
  }
  const owned = findExecutionSessionOwner(database, sessionId);
  const model = owned && database.getWorkerExecutionState?.(owned.run.id)?.models?.[0];
  const commander = ctx.get?.('commander');
  const session = owned && commander?.executionSession(owned.run.id);
  if (owned?.task.id !== taskId || !['codex', 'claude'].includes(model?.harness) || session?.id !== sessionId) {
    throw new Error('无法定位任务的外部执行记录');
  }
  const page = commander.events(sessionId, after, 200);
  return { status: session.status, cursor: page.cursor, truncated: page.truncated, events: page.events
    .filter(event => event.type === 'text.delta' && typeof event.data?.text === 'string')
    .map(event => ({ seq: event.seq, text: event.data.text.slice(-12_000) })) };
}

/** Official membership validates the bound project's execution cwd against
 * workspace.path; the Run directory separately retains task artifacts. */
export async function attachExecutionSession(ctx, agent, { task, run }) {
  if (task.mandate?.execution) throw new Error('远端执行会话不能绑定到宿主的本机工作区');
  const registry = ctx.get?.('workspaceRegistry') || ctx.workspaceRegistry;
  const project = task.mandate?.project;
  let workspace;
  if (project) {
    if (!registry?.resolveByPath) throw new Error('Official workspace registry is unavailable');
    workspace = await registry.resolveByPath(project.path) || await registry.create(project.path);
    await workspace.attachSession(run.sessionId);
  }
  return workspace;
}

