export const ASSISTANT_PANEL = 'benchgo-assistant';
const pages = new Map();
const listeners = new Set();

export function isWorkbenchPanel(panel) {
  return panel == null || panel === ASSISTANT_PANEL;
}

export function currentWorkbenchPage() {
  return [...pages.values()].at(-1) ?? null;
}

export function workbenchPageOpen() { return currentWorkbenchPage() !== null; }

export function subscribeWorkbenchPage(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function showWorkbenchPage(destination) {
  const page = Symbol();
  pages.set(page, destination);
  for (const listener of listeners) listener();
  return () => {
    pages.delete(page);
    for (const listener of listeners) listener();
  };
}
