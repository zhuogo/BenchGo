import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native';

const routerRoots = new WeakMap();

export function routerToolRegistry(scope, agent) {
  let registry = routerRoots.get(agent);
  if (!registry) {
    registry = new ScopedToolRegistry();
    // An unloaded root masks its parent. Release only the filter on detach.
    agent.ctx.tools.setRoot(registry);
    routerRoots.set(agent, registry);
  }
  scope.effect(() => () => { registry.permits = () => true; });
  return registry;
}

/** Filter callable entries without changing the identity used by ToolStep. */
export class ScopedToolRegistry extends NativeToolRegistry {
  constructor(permits = () => true) {
    super();
    this.permits = permits;
  }

  get(name, scope) {
    const definition = super.get(name, scope);
    return definition && this.permits(definition) ? definition : undefined;
  }

  getAll(scope) {
    return [...new Set(super.getAll(scope).map(tool => tool.name))]
      .map(name => this.get(name, scope)).filter(Boolean);
  }
}
