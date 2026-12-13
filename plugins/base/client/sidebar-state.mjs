export { isSidebarSessionVisible, latestSidebarNativeSessions, sidebarSessionTitle, sidebarSessionUpdatedAt } from '../shared/sidebar-session.mjs';

/** The host supplies the durable default identity; titles and directory spellings are never identity. */
export function isRecentWorkspace(workspace){return workspace?.isDefault===true;}
export const recentWorkspace=projects=>projects.find(isRecentWorkspace);
export const projectWorkspaces=projects=>projects.filter(project=>!isRecentWorkspace(project));
export function recentRows(rows, projects) {
  const defaults = projects.filter(isRecentWorkspace);
  const ids = new Set(defaults.map(project => project.id ?? project.workspaceId));
  const paths = new Set(defaults.map(project => project.path).filter(path => typeof path === 'string' && path.length > 0));
  return rows.filter(row => ids.has(row.projectId) || paths.has(row.cwd));
}

export function indexProjectRows(rows, projects) {
  const byId = new Map(projects.map(project => [project.id, []]));
  const byPath = new Map();
  for (const project of projects) if (project.path) {
    const ids = byPath.get(project.path);
    if (ids) ids.push(project.id);
    else byPath.set(project.path, [project.id]);
  }
  for (const row of rows) {
    byId.get(row.projectId)?.push(row);
    for (const id of byPath.get(row.cwd) ?? []) if (id !== row.projectId) byId.get(id).push(row);
  }
  return byId;
}
/** Completion is an unread notification owned and acknowledged by the official main view. */
export function sidebarSessionStatus(official,ui,native){
  if(ui?.pendingInteraction||native?.status==='waiting')return 'waiting';
  if((ui?.running??official?.running)||native?.status==='running')return 'running';
  if(native?.status==='connecting'||native?.status==='failed')return native.status;
  if(ui?.completionUnread===true)return 'completed';
  if(native)return native.status==='completed'?'idle':native.status;
  return undefined;
}
/** Activity includes official sessions and their native delegates, even without a cwd. */
export function indexWorkspaceActivity(liveSessions) {
  const byProject = new Map(), byPath = new Map(), bySession = new Map();
  const states = [null, 'connecting', 'running', 'waiting'];
  const record = (index, key, priority) => {
    if (key && priority > (index.get(key) ?? 0)) index.set(key, priority);
  };
  for (const session of liveSessions) {
    const priority = states.indexOf(session.status);
    if (session.archived || priority <= 0) continue;
    record(byProject, session.projectId, priority);
    record(byPath, session.cwd, priority);
    record(bySession, session.id, priority);
    record(bySession, session.ownerSessionId, priority);
  }
  return project => {
    if (!project) return null;
    let priority = Math.max(byProject.get(project.id ?? project.workspaceId) ?? 0, byPath.get(project.path) ?? 0);
    for (const id of project.sessionIds ?? []) priority = Math.max(priority, bySession.get(id) ?? 0);
    return states[priority];
  };
}
/** The official stream owns the project list. Link can read newer membership from the same Host registry. */
export function sidebarWorkspaces(snapshot,fallback=[],defaultId,{ preferNewerMembership = false } = {}){
  const items=snapshot?.items;
  const source=snapshot?.phase==='ready'||items?.length>0?items??[]:fallback;
  const previous=new Map(fallback.map(project=>[project.id??project.workspaceId,project]));
  return source.map(project=>{
    const id=project.workspaceId??project.id;
    const polled=previous.get(id);
    const usePolledMembership=preferNewerMembership && polled?.path === project.path
      && Date.parse(polled?.updatedAt) > Date.parse(project.updatedAt);
    const sessionIds=(usePolledMembership ? polled.sessionIds : project.sessionIds) ?? [];
    return {...project,id,sessionIds,isDefault:defaultId!=null?id===defaultId:(polled?.isDefault??project.isDefault)===true};
  });
}
/** Missing active identity must never match an absent owner; delegates remain independent rows. */
export function isSidebarSessionSelected(session,activeSessionId){
  return typeof activeSessionId==='string'&&activeSessionId.length>0&&(session.id===activeSessionId||(session.native===true&&session.ownerSessionId===activeSessionId&&(!session.parentId||session.harnessAdopted===true)));
}
/** Documents discovery is optional when the Profile recovery service can create Recent. */
export async function ensureSidebarWorkspace(host,recover){
  let initial;
  try{initial=await host.workspaces.initializeDefault();}catch{/* Recovery owns a writable Profile fallback. */}
  return recover({workspaceId:initial?.workspaceId});
}
const creatingSessions=new WeakMap(),recentCreation=Symbol('recent');
/** New Chat creates an independent identity; opening a workspace may reuse its old blank/draft. */
export function startSidebarSession(host,projects,projectId,defaultId,ensureRecent){
  let pending=creatingSessions.get(host);
  if(!pending){pending=new Map();creatingSessions.set(host,pending);}
  const key=projectId??recentCreation;
  if(pending.has(key))return pending.get(key);
  const operation=(async()=>{
    let target=projectId;
    if(projectId==null){
      target=ensureRecent
        ? (await ensureRecent())?.workspaceId
        : recentWorkspace(sidebarWorkspaces(host.workspaces.list?.getSnapshot(),projects,defaultId))?.id;
    }
    if(!target){const initialized=await host.workspaces.initializeDefault();target=initialized?.workspaceId;}
    if(!target)throw Error('最近工作区创建失败，请重试');
    const sessionId=await host.sessions.create({workspaceId:target});
    host.uiWorkspace.openSession(sessionId);
    return target;
  })();
  pending.set(key,operation);
  operation.finally(()=>{pending.delete(key);if(!pending.size)creatingSessions.delete(host);}).catch(()=>{});
  return operation;
}

/** Optional startup failures stay visible without hiding conversations. */
export function sidebarCapabilityWarning(capabilities) {
  return [['delegation', '原生委派'], ['fonts', '界面字体']].flatMap(([id, label]) => {
    const value = capabilities?.[id];
    if (value?.available !== false || !value.error) return [];
    const detail = String(value.error).replace(/\s+/g, ' ').trim().slice(0, 200);
    return [label + '暂不可用：' + detail];
  }).join('\n');
}
