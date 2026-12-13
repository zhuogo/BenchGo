import { registerHooks } from 'node:module';

// Only root source-host launchers preload this hook. tsx normally resolves
// workspace imports from the host's tsconfig, but installed plugins resolve
// their own npm copy. Scope tags and carriers contain module-local identities:
// both sides must use the same official source module, even at equal versions.
const scopeURL = new URL('../deepseek-harness/packages/core/scope/src/index.ts', import.meta.url).href;
const sessionStoreURL = new URL('../deepseek-harness/packages/core/session-store/src/index.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-scope') return nextResolve(scopeURL, context);
    if (specifier === '@deepseek-ai/dsh-session-store') return nextResolve(sessionStoreURL, context);
    return nextResolve(specifier, context);
  },
});
